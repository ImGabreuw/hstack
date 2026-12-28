// Run after `claude plugin install hstack@hstack`, and again after a `git pull`: `bun setup/setup.ts`.
// The plugin configures every Claude Code session itself (rules, OTEL variables, status line). This script
// covers what runs outside a session: the dependencies of the collector and the Explorer, and the collector service.
// It runs from this checkout because those need node_modules, which the plugin copy does not contain.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  claudeHomeDir,
  ensureInstallation,
} from '../hstack/scripts/install/ensure.ts';

const repo = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const hstack = join(repo, 'hstack');
const claudeHome = claudeHomeDir();

function run(command: string, args: string[], cwd: string): void {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) {
    process.stderr.write(`${command} ${args.join(' ')} failed\n`);
    process.exit(1);
  }
}

function installedPluginRoot(): string | undefined {
  const file = join(claudeHome, 'plugins', 'installed_plugins.json');
  if (!existsSync(file)) return undefined;
  const entries = JSON.parse(readFileSync(file, 'utf8')).plugins?.[
    'hstack@hstack'
  ];
  return entries?.[0]?.installPath;
}

const pluginRoot = installedPluginRoot();
if (!pluginRoot) {
  process.stderr.write(
    [
      'hstack@hstack is not installed. Install it, then run this script again:',
      '  claude plugin marketplace add <this repository or its URL>',
      '  claude plugin install hstack@hstack',
      '',
    ].join('\n'),
  );
  process.exit(1);
}

run('bun', ['install'], hstack);

const result = ensureInstallation(pluginRoot, claudeHome);
process.stdout.write(
  `Rules ${result.rules}, settings ${result.settings} (${pluginRoot})\n`,
);
for (const note of result.notes) process.stdout.write(`${note}\n`);

run('bun', ['collector/service/install.ts'], hstack);
