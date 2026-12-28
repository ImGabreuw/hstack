// The configuration a plugin manifest cannot declare: the rules link, the OTEL variables and the status line in
// the user's settings.json. Used only by setup/setup.ts. Each function either completes or throws. Conflicts are
// found before anything is written, so a refused run leaves the files as they were.
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type Change = 'created' | 'updated' | 'unchanged';

type Template = {
  env: Record<string, string>;
  statusLine: Record<string, unknown>;
};

export type SettingsPlan = {
  path: string;
  existed: boolean;
  before: string;
  after: string;
  changed: boolean;
  conflicts: string[];
};

export class ConfigConflict extends Error {}

const RULES_LINK = 'hstack';
const STATUS_LINE_SCRIPT = /scripts\/status-line\/index\.ts"?$/;

const template = JSON.parse(
  readFileSync(join(import.meta.dir, 'user-settings.json'), 'utf8'),
) as Template;

export function claudeHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
}

export function statusLineCommand(pluginRoot: string): string {
  return `exec bun "${pluginRoot}/hstack/scripts/status-line/index.ts"`;
}

function rulesPaths(pluginRoot: string, claudeHome: string) {
  return {
    target: join(pluginRoot, 'rules'),
    link: join(claudeHome, 'rules', RULES_LINK),
  };
}

export function linkRules(pluginRoot: string, claudeHome: string): Change {
  const { target, link } = rulesPaths(pluginRoot, claudeHome);
  mkdirSync(join(claudeHome, 'rules'), { recursive: true });

  const found = lstatSync(link, { throwIfNoEntry: false });
  if (!found) {
    symlinkSync(target, link);
    return 'created';
  }
  if (!found.isSymbolicLink()) {
    throw new Error(
      `${link} exists and is not a link. Move it aside, then run setup again.`,
    );
  }
  if (readlinkSync(link) === target) return 'unchanged';
  // An older plugin version or another checkout: the link is stale.
  rmSync(link);
  symlinkSync(target, link);
  return 'updated';
}

export function verifyRules(pluginRoot: string, claudeHome: string): void {
  const { target, link } = rulesPaths(pluginRoot, claudeHome);
  const found = lstatSync(link, { throwIfNoEntry: false });
  if (!found?.isSymbolicLink()) throw new Error(`${link} is not a link`);
  if (readlinkSync(link) !== target) {
    throw new Error(`${link} points to ${readlinkSync(link)}, not ${target}`);
  }
  if (readdirSync(target).length === 0) throw new Error(`${target} is empty`);
}

export function planSettings(
  pluginRoot: string,
  claudeHome: string,
): SettingsPlan {
  const path = join(claudeHome, 'settings.json');
  const existed = existsSync(path);
  const before = existed ? readFileSync(path, 'utf8') : '{}\n';
  const settings = JSON.parse(before) as Record<string, any>;
  const conflicts: string[] = [];

  settings.env ??= {};
  for (const [key, value] of Object.entries(template.env)) {
    const current = settings.env[key];
    if (current === undefined) settings.env[key] = value;
    else if (current !== value) {
      conflicts.push(
        `env.${key} is "${current}"; hstack needs "${value}". Change it in settings.json.`,
      );
    }
  }

  const command = statusLineCommand(pluginRoot);
  const current: string | undefined = settings.statusLine?.command;
  if (current === undefined || STATUS_LINE_SCRIPT.test(current)) {
    // Missing, or an earlier checkout's hstack status line: replace it.
    settings.statusLine = { ...template.statusLine, command };
  } else if (current !== command) {
    conflicts.push(
      `statusLine is "${current}", not hstack's. Remove it from settings.json, or keep it and accept that hstack has no status line.`,
    );
  }

  const after = JSON.stringify(settings, null, 2) + '\n';
  return {
    path,
    existed,
    before,
    after,
    changed: after !== before,
    conflicts,
  };
}

export function applySettings(plan: SettingsPlan): Change {
  if (plan.conflicts.length > 0) {
    throw new ConfigConflict(plan.conflicts.join('\n'));
  }
  if (!plan.changed) return 'unchanged';
  if (plan.existed && !existsSync(`${plan.path}.before-hstack`)) {
    copyFileSync(plan.path, `${plan.path}.before-hstack`);
  }
  // Write beside the file and rename, so a crash never leaves a half-written settings.json.
  const temporary = `${plan.path}.tmp-${process.pid}`;
  writeFileSync(temporary, plan.after);
  renameSync(temporary, plan.path);
  return plan.existed ? 'updated' : 'created';
}

export function verifySettings(pluginRoot: string, claudeHome: string): void {
  const path = join(claudeHome, 'settings.json');
  const settings = JSON.parse(readFileSync(path, 'utf8')) as Record<
    string,
    any
  >;
  for (const [key, value] of Object.entries(template.env)) {
    if (settings.env?.[key] !== value) {
      throw new Error(`env.${key} in ${path} is not "${value}"`);
    }
  }
  const command = statusLineCommand(pluginRoot);
  if (settings.statusLine?.command !== command) {
    throw new Error(`statusLine in ${path} does not run ${command}`);
  }
}
