// Configures this machine for the hstack version in this checkout. Run it after every install or update:
//
//   claude plugin install hstack@hstack        (first time, or after `claude plugin marketplace add`)
//   claude plugin update hstack@hstack         (after a `git pull` that changed the plugin)
//   bun setup/setup.ts
//
// The script does not install or update the plugin. It checks that the installed plugin matches this checkout,
// then configures what a manifest cannot declare and verifies each part. It exits 0 only when every step succeeds.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applySettings,
  claudeHomeDir,
  ConfigConflict,
  linkRules,
  planSettings,
  type SettingsPlan,
  verifyRules,
  verifySettings,
} from './configure.ts';

const PLUGIN = 'hstack@hstack';
const repo = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const hstack = join(repo, 'hstack');
const claudeHome = claudeHomeDir();
const collectorPort = process.env.HSTACK_COLLECTOR_PORT ?? '4318';
const collectorHealth = `http://127.0.0.1:${collectorPort}/health`;

function readJson(path: string): any {
  if (!existsSync(path)) throw new Error(`${path} does not exist`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

function run(
  command: string,
  args: string[],
  options: { input?: string } = {},
) {
  const result = spawnSync(command, args, {
    cwd: hstack,
    input: options.input,
    stdio:
      options.input === undefined ? 'inherit' : ['pipe', 'pipe', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `\`${command} ${args.join(' ')}\` exited with ${result.status}`,
    );
  }
  return result;
}

function installedPluginRoot(version: string): string {
  const installed = readJson(
    join(claudeHome, 'plugins', 'installed_plugins.json'),
  );
  const entry = installed.plugins?.[PLUGIN]?.[0];
  if (!entry) throw new Error(`${PLUGIN} is not installed for this user`);
  if (entry.version !== version) {
    throw new Error(
      `installed version is ${entry.version}, this checkout is ${version}. Run: claude plugin update ${PLUGIN}`,
    );
  }
  const enabled = readJson(join(claudeHome, 'settings.json')).enabledPlugins?.[
    PLUGIN
  ];
  if (enabled !== true)
    throw new Error(`${PLUGIN} is installed but not enabled`);
  const root = entry.installPath as string;
  for (const required of [
    'rules',
    join('hstack', 'scripts', 'status-line', 'index.ts'),
  ]) {
    if (!existsSync(join(root, required))) {
      throw new Error(`installed copy at ${root} has no ${required}`);
    }
  }
  return root;
}

async function collectorResponds(): Promise<void> {
  const deadline = Date.now() + 15_000;
  let last = 'no response';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(collectorHealth, {
        signal: AbortSignal.timeout(1000),
      });
      const body = (await response.json()) as { ok?: boolean };
      if (response.ok && body.ok === true) return;
      last = `HTTP ${response.status}, ok=${body.ok}`;
    } catch (error) {
      last = (error as Error).message;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `collector did not report healthy at ${collectorHealth} (${last}). Logs: journalctl --user -u hstack-collector.service, or ~/.local/state/hstack-bun/collector.log on macOS`,
  );
}

async function step(
  name: string,
  action: () => void | Promise<void>,
): Promise<void> {
  try {
    await action();
    process.stdout.write(`✔ ${name}\n`);
  } catch (error) {
    process.stderr.write(
      `✘ ${name}\n  ${(error as Error).message.replace(/\n/g, '\n  ')}\n`,
    );
    process.exit(1);
  }
}

const version: string = readJson(
  join(repo, '.claude-plugin', 'plugin.json'),
).version;
let pluginRoot = '';

await step(`plugin ${PLUGIN} ${version} is installed and enabled`, () => {
  pluginRoot = installedPluginRoot(version);
});

await step('dependencies of the collector and the Explorer', () => {
  run('bun', ['install']);
});

let plan: SettingsPlan;
await step('settings.json has no conflicting values', () => {
  plan = planSettings(pluginRoot, claudeHome);
  if (plan.conflicts.length > 0)
    throw new ConfigConflict(plan.conflicts.join('\n'));
});

await step('rules are linked from the installed plugin', () => {
  linkRules(pluginRoot, claudeHome);
  verifyRules(pluginRoot, claudeHome);
});

await step(
  'OTEL variables and status line are written to settings.json',
  () => {
    applySettings(plan);
    verifySettings(pluginRoot, claudeHome);
  },
);

await step('status line runs', () => {
  run(
    'bun',
    [join(pluginRoot, 'hstack', 'scripts', 'status-line', 'index.ts')],
    {
      input: '{}',
    },
  );
});

await step('collector service is installed', () => {
  run('bun', ['collector/service/install.ts']);
});

await step(`collector answers on port ${collectorPort}`, collectorResponds);

process.stdout.write(`hstack ${version} is configured.\n`);
