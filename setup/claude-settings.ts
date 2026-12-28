import {
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export type SettingsPlan = {
  path: string;
  existed: boolean;
  before: string;
  after: string;
  conflicts: string[];
};

type Template = {
  env: Record<string, string>;
  statusLine: Record<string, unknown>;
};

const template: Template = JSON.parse(
  readFileSync(new URL('./user-settings.json', import.meta.url), 'utf8'),
);
// A status line that ends like this was written by an hstack checkout, possibly at another path.
const hstackStatusLine = /scripts\/status-line\/index\.ts"?$/;

export function statusLineCommand(pluginRoot: string): string {
  return `exec bun "${pluginRoot}/internal/scripts/status-line/index.ts"`;
}

// Computes the new settings.json and lists what conflicts with it. Writes nothing.
// A value this machine already has is a conflict, never an overwrite.
export function mergeSettings(
  pluginRoot: string,
  claudeHome: string,
): SettingsPlan {
  const path = join(claudeHome, 'settings.json');
  const existed = existsSync(path);
  const before = existed ? readFileSync(path, 'utf8') : '{}\n';
  const settings = JSON.parse(before);
  const conflicts: string[] = [];

  settings.env ??= {};
  for (const [key, value] of Object.entries(template.env)) {
    const current = settings.env[key];
    if (current === undefined) settings.env[key] = value;
    else if (current !== value) {
      conflicts.push(`env.${key} is "${current}", hstack needs "${value}"`);
    }
  }

  const command = statusLineCommand(pluginRoot);
  const current: string | undefined = settings.statusLine?.command;
  if (current === undefined || hstackStatusLine.test(current)) {
    settings.statusLine = { ...template.statusLine, command };
  } else {
    conflicts.push(`statusLine is "${current}", not hstack's`);
  }

  return {
    path,
    existed,
    before,
    after: JSON.stringify(settings, null, 2) + '\n',
    conflicts,
  };
}

// Writes the plan through a temporary file, so a crash cannot leave settings.json half written.
// The first original is kept as settings.json.before-hstack.
export function writeSettings(plan: SettingsPlan): void {
  if (plan.conflicts.length > 0) throw new Error(plan.conflicts.join('\n'));
  if (plan.after === plan.before) return;
  if (plan.existed && !existsSync(`${plan.path}.before-hstack`)) {
    copyFileSync(plan.path, `${plan.path}.before-hstack`);
  }
  const temporary = `${plan.path}.tmp`;
  writeFileSync(temporary, plan.after);
  renameSync(temporary, plan.path);
}

// Reads settings.json back and checks what hstack needs from it.
export function verifySettings(pluginRoot: string, claudeHome: string): void {
  const path = join(claudeHome, 'settings.json');
  const settings = JSON.parse(readFileSync(path, 'utf8'));
  for (const [key, value] of Object.entries(template.env)) {
    if (settings.env?.[key] !== value) {
      throw new Error(`env.${key} in ${path} is not "${value}"`);
    }
  }
  if (settings.statusLine?.command !== statusLineCommand(pluginRoot)) {
    throw new Error(`statusLine in ${path} does not run this plugin copy`);
  }
}
