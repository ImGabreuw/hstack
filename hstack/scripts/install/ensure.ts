// Runs at every session start (SessionStart hook). Plugin manifests cannot declare the rules link,
// the OTEL variables or the status line, so this script makes the user's Claude Code configuration match
// the installed plugin version. Each step changes only what is missing or points at an older plugin version.
// Values this machine already has, such as company telemetry settings, are kept.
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
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type Change = 'created' | 'updated' | 'unchanged';

export type InstallResult = {
  rules: Change;
  settings: Change;
  notes: string[];
};

const RULES_LINK = 'hstack';
const STATUS_LINE_SCRIPT = /scripts\/status-line\/index\.ts"?$/;

export function claudeHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
}

export function linkRules(pluginRoot: string, claudeHome: string): Change {
  const target = join(pluginRoot, 'rules');
  const link = join(claudeHome, 'rules', RULES_LINK);
  mkdirSync(join(claudeHome, 'rules'), { recursive: true });

  const found = lstatSync(link, { throwIfNoEntry: false });
  if (!found) {
    symlinkSync(target, link);
    return 'created';
  }
  if (!found.isSymbolicLink()) {
    throw new Error(
      `${link} is not a link. Move it aside so hstack can link the rules.`,
    );
  }
  if (readlinkSync(link) === target) return 'unchanged';
  // The plugin moved to another version directory, so the old link is stale.
  rmSync(link);
  symlinkSync(target, link);
  return 'updated';
}

export function mergeSettings(
  pluginRoot: string,
  claudeHome: string,
  notes: string[],
): Change {
  const path = join(claudeHome, 'settings.json');
  const existed = existsSync(path);
  const before = existed ? readFileSync(path, 'utf8') : '{}\n';
  const settings = JSON.parse(before) as Record<string, any>;
  const template = JSON.parse(
    readFileSync(join(import.meta.dir, 'user-settings.json'), 'utf8'),
  ) as { env: Record<string, string>; statusLine: Record<string, unknown> };

  settings.env ??= {};
  for (const [key, value] of Object.entries(template.env)) {
    if (settings.env[key] === undefined) settings.env[key] = value;
    else if (settings.env[key] !== value) notes.push(`kept env.${key}`);
  }

  const command = `exec bun "${pluginRoot}/hstack/scripts/status-line/index.ts"`;
  const current: string | undefined = settings.statusLine?.command;
  if (current === undefined || STATUS_LINE_SCRIPT.test(current)) {
    settings.statusLine = { ...template.statusLine, command };
  } else {
    notes.push('kept statusLine');
  }

  const after = JSON.stringify(settings, null, 2) + '\n';
  if (after === before) return 'unchanged';
  if (existed && !existsSync(`${path}.before-hstack`)) {
    copyFileSync(path, `${path}.before-hstack`);
  }
  writeFileSync(path, after);
  return existed ? 'updated' : 'created';
}

export function ensureInstallation(
  pluginRoot: string,
  claudeHome: string,
): InstallResult {
  const notes: string[] = [];
  const rules = linkRules(pluginRoot, claudeHome);
  const settings = mergeSettings(pluginRoot, claudeHome, notes);
  return { rules, settings, notes };
}

if (import.meta.main) {
  const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT;
  if (!pluginRoot) {
    process.stderr.write('hstack: CLAUDE_PLUGIN_ROOT is not set\n');
  } else {
    try {
      const result = ensureInstallation(pluginRoot, claudeHomeDir());
      // stdout of a SessionStart hook becomes context for Claude, so only stderr carries messages.
      for (const note of result.notes)
        process.stderr.write(`hstack: ${note}\n`);
      if (result.rules !== 'unchanged' || result.settings !== 'unchanged') {
        process.stderr.write(
          `hstack: rules ${result.rules}, settings ${result.settings}\n`,
        );
      }
    } catch (error) {
      // A broken setup must not block the session it runs in.
      process.stderr.write(`hstack: ${(error as Error).message}\n`);
    }
  }
  process.exit(0);
}
