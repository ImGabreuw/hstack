// Configures this machine for the hstack version in this checkout. Run it after each install or update:
//
//   claude plugin install hstack@hstack     (or: claude plugin update hstack@hstack)
//   bun setup/setup.ts
//
// It does not install or update the plugin. It exits 0 only when every step succeeds.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mergeSettings,
  type SettingsPlan,
  verifySettings,
  writeSettings,
} from './claude-settings.ts';
import { installCollector, waitForCollector } from './collector.ts';
import { installedPluginRoot, PLUGIN } from './plugin.ts';
import { linkRules } from './rules.ts';
import { run } from './run.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));
const internal = join(repo, 'internal');
const claudeHome = resolve(
  process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
);
const version: string = JSON.parse(
  readFileSync(join(repo, '.claude-plugin', 'plugin.json'), 'utf8'),
).version;
const port = process.env.HSTACK_COLLECTOR_PORT ?? '4318';

async function step(
  name: string,
  action: () => void | Promise<void>,
): Promise<void> {
  try {
    await action();
    console.log(`✔ ${name}`);
  } catch (error) {
    console.error(`✘ ${name}\n${(error as Error).message}`);
    process.exit(1);
  }
}

let pluginRoot = '';
let plan: SettingsPlan;

await step(`${PLUGIN} ${version} is installed and enabled`, () => {
  pluginRoot = installedPluginRoot(claudeHome, version);
});
await step('dependencies are installed', () =>
  run('bun', ['install'], internal),
);
await step('settings.json has no conflicting values', () => {
  plan = mergeSettings(pluginRoot, claudeHome);
  if (plan.conflicts.length > 0) throw new Error(plan.conflicts.join('\n'));
});
await step('rules are linked', () => linkRules(pluginRoot, claudeHome));
await step('settings.json is written and verified', () => {
  writeSettings(plan);
  verifySettings(pluginRoot, claudeHome);
});
await step('status line runs', () =>
  run(
    'bun',
    [join(pluginRoot, 'internal/scripts/status-line/index.ts')],
    internal,
    '{}',
  ),
);
await step('collector service is installed', () => installCollector(internal));
await step(`collector answers on port ${port}`, () => waitForCollector(port));

console.log(`hstack ${version} is configured.`);
