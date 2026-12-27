// One command per machine, safe to re-run: `bun setup/setup.ts`.
// Adds what a plugin cannot ship (OTEL env, status line, user rules, collector service) and installs the plugin.
// It never overwrites a value this machine already has, such as company telemetry settings.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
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
  // Hooks copied into settings.json before the plugin existed would run twice.
  const legacy = /harness\/scripts\//;
  for (const [event, groups] of Object.entries<any[]>(settings.hooks ?? {})) {
    const kept = groups
      .map((group) => ({
        ...group,
        hooks: group.hooks.filter((hook: any) => !legacy.test(hook.command)),
      }))
      .filter((group) => group.hooks.length > 0);
    if (kept.length > 0) settings.hooks[event] = kept;
    else delete settings.hooks[event];
  }
  if (settings.hooks && Object.keys(settings.hooks).length === 0)
    delete settings.hooks;

  settings.env ??= {};
  for (const [key, value] of Object.entries(wanted.env)) {
    if (settings.env[key] === undefined) settings.env[key] = value;
    else if (settings.env[key] !== value)
      process.stdout.write(`Kept this machine's env.${key}\n`);
  }

  const command = `exec bun "${repo}/harness/scripts/status-line/index.ts"`;
  const current = settings.statusLine?.command;
  if (!current || legacy.test(current))
    settings.statusLine = { ...wanted.statusLine, command };
  else if (current !== command)
    process.stdout.write("Kept this machine's statusLine\n");

  const after = JSON.stringify(settings, null, 2) + "\n";
  if (after === before) return;
  if (existsSync(path)) copyFileSync(path, `${path}.before-harness`);
  writeFileSync(path, after);
  process.stdout.write(`Updated ${path}\n`);
}

// Plugins cannot ship rules. A subdirectory link leaves room for rules that exist only on this machine.
function linkRules(): void {
  const link = join(claudeHome, "rules", "harness");
  const target = join(repo, "rules");
  mkdirSync(join(claudeHome, "rules"), { recursive: true });
  const found = lstatSync(link, { throwIfNoEntry: false });
  if (!found) symlinkSync(target, link);
  else if (!found.isSymbolicLink() || readlinkSync(link) !== target) {
    process.stderr.write(`${link} exists and is not a link to ${target}\n`);
    process.exit(1);
  }
}

// The plugin was called "harness" before it became "hstack". Failures are ignored: on a fresh machine nothing is installed.
function removeLegacyPlugin(): void {
  for (const args of [
    ["plugin", "uninstall", "--keep-data", "harness@claude-harness"],
    ["plugin", "marketplace", "remove", "claude-harness"],
  ]) {
    spawnSync("claude", args, { stdio: "ignore" });
  }
}

mkdirSync(claudeHome, { recursive: true });
mergeSettings();
linkRules();
if (!settingsOnly) {
  run("bun", ["install"], join(repo, "harness"));
  removeLegacyPlugin();
  run("claude", ["plugin", "marketplace", "add", repo]);
  run("claude", ["plugin", "install", "hstack@hstack"]);
  run("bun", ["collector/service/install.ts"], join(repo, "harness"));
}
