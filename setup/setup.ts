// One command per machine, safe to re-run: `bun setup/setup.ts`.
// Adds what a plugin cannot ship (OTEL env, status line, user rules, collector service) and installs the plugin.
// It never overwrites an env value this machine already has, such as company telemetry settings.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const claudeHome = resolve(
  process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
);
const settingsOnly = process.argv.includes("--settings-only");

function run(command: string, args: string[], cwd = repo): void {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) {
    process.stderr.write(`${command} ${args.join(" ")} failed\n`);
    process.exit(1);
  }
}

function mergeSettings(): void {
  const path = join(claudeHome, "settings.json");
  const before = existsSync(path) ? readFileSync(path, "utf8") : "{}\n";
  const settings = JSON.parse(before);
  const wanted = JSON.parse(
    readFileSync(join(repo, "setup/user-settings.json"), "utf8"),
  );

  settings.env ??= {};
  for (const [key, value] of Object.entries(wanted.env)) {
    if (settings.env[key] === undefined) settings.env[key] = value;
    else if (settings.env[key] !== value)
      process.stdout.write(`Kept this machine's env.${key}\n`);
  }

  // A status line that ends with this script was written by an earlier checkout path, so it is replaced.
  const command = `exec bun "${repo}/hstack/scripts/status-line/index.ts"`;
  const current: string | undefined = settings.statusLine?.command;
  const ours =
    current === undefined || /scripts\/status-line\/index\.ts"?$/.test(current);
  if (ours) settings.statusLine = { ...wanted.statusLine, command };
  else process.stdout.write("Kept this machine's statusLine\n");

  const after = JSON.stringify(settings, null, 2) + "\n";
  if (after === before) return;
  if (existsSync(path)) copyFileSync(path, `${path}.before-hstack`);
  writeFileSync(path, after);
  process.stdout.write(`Updated ${path}\n`);
}

// Plugins cannot ship rules. A subdirectory link leaves room for rules that exist only on this machine.
function linkRules(): void {
  const link = join(claudeHome, "rules", "hstack");
  const target = join(repo, "rules");
  mkdirSync(join(claudeHome, "rules"), { recursive: true });
  const found = lstatSync(link, { throwIfNoEntry: false });
  if (!found) symlinkSync(target, link);
  else if (!found.isSymbolicLink()) {
    process.stderr.write(`${link} exists and is not a link\n`);
    process.exit(1);
  } else if (readlinkSync(link) !== target) {
    // The repository moved, so the old link points at a path that no longer exists.
    rmSync(link);
    symlinkSync(target, link);
  }
}

mkdirSync(claudeHome, { recursive: true });
mergeSettings();
linkRules();
if (!settingsOnly) {
  run("bun", ["install"], join(repo, "hstack"));
  // Removing a marketplace that is not there fails harmlessly. A re-run after the repository moved needs the new path.
  spawnSync("claude", ["plugin", "marketplace", "remove", "hstack"], {
    stdio: "ignore",
  });
  run("claude", ["plugin", "marketplace", "add", repo]);
  run("claude", ["plugin", "install", "hstack@hstack"]);
  run("bun", ["collector/service/install.ts"], join(repo, "hstack"));
}
