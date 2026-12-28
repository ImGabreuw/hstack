import { describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installedPluginRoot } from '../../../../setup/plugin.ts';
import {
  mergeSettings,
  verifySettings,
  writeSettings,
} from '../../../../setup/claude-settings.ts';
import { linkRules } from '../../../../setup/rules.ts';

function fakePlugin(version: string): string {
  const root = join(mkdtempSync(join(tmpdir(), 'hstack-plugin-')), version);
  mkdirSync(join(root, 'rules', 'workflow'), { recursive: true });
  writeFileSync(join(root, 'rules', 'workflow', 'x.md'), '# rule\n');
  mkdirSync(join(root, 'internal', 'scripts', 'status-line'), {
    recursive: true,
  });
  writeFileSync(
    join(root, 'internal', 'scripts', 'status-line', 'index.ts'),
    '',
  );
  return root;
}

function fakeClaudeHome(settings?: unknown): string {
  const home = mkdtempSync(join(tmpdir(), 'hstack-home-'));
  if (settings !== undefined) {
    writeFileSync(join(home, 'settings.json'), JSON.stringify(settings));
  }
  return home;
}

const readSettings = (home: string) =>
  JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));

// The same sequence as setup/setup.ts, without the parts that need a real Claude Code or collector.
function configure(plugin: string, home: string) {
  const plan = mergeSettings(plugin, home);
  if (plan.conflicts.length > 0) throw new Error(plan.conflicts.join('\n'));
  linkRules(plugin, home);
  writeSettings(plan);
  verifySettings(plugin, home);
}

describe('setup', () => {
  test('configures a fresh machine, and a second run changes nothing', () => {
    const plugin = fakePlugin('0.4.2');
    const home = fakeClaudeHome();

    configure(plugin, home);
    expect(readlinkSync(join(home, 'rules', 'hstack'))).toBe(
      join(plugin, 'rules'),
    );
    expect(readSettings(home).env.CLAUDE_CODE_ENABLE_TELEMETRY).toBe('1');

    const again = mergeSettings(plugin, home);
    expect(again.conflicts).toEqual([]);
    expect(again.after).toBe(again.before);
  });

  test('a conflicting env value stops the write and leaves settings.json as it was', () => {
    const plugin = fakePlugin('0.4.2');
    const home = fakeClaudeHome({ env: { OTEL_METRICS_EXPORTER: 'company' } });
    const before = readFileSync(join(home, 'settings.json'), 'utf8');

    const plan = mergeSettings(plugin, home);
    expect(plan.conflicts.join('\n')).toContain('env.OTEL_METRICS_EXPORTER');
    expect(() => writeSettings(plan)).toThrow(/OTEL_METRICS_EXPORTER/);
    expect(readFileSync(join(home, 'settings.json'), 'utf8')).toBe(before);
    expect(existsSync(join(home, 'settings.json.before-hstack'))).toBe(false);
  });

  test('a status line that is not hstack is a conflict', () => {
    const plan = mergeSettings(
      fakePlugin('0.4.2'),
      fakeClaudeHome({
        statusLine: { type: 'command', command: 'company-status' },
      }),
    );
    expect(plan.conflicts.join('\n')).toContain(
      'statusLine is "company-status"',
    );
  });

  test('a status line from an earlier hstack checkout is replaced', () => {
    const plugin = fakePlugin('0.4.2');
    const home = fakeClaudeHome({
      statusLine: {
        type: 'command',
        command:
          'exec bun "/old/checkout/internal/scripts/status-line/index.ts"',
      },
    });
    configure(plugin, home);
    expect(readSettings(home).statusLine.command).toContain(plugin);
  });

  test('keeps the first original settings.json as a backup', () => {
    const home = fakeClaudeHome({ model: 'sonnet' });
    configure(fakePlugin('0.4.2'), home);
    expect(
      readFileSync(join(home, 'settings.json.before-hstack'), 'utf8'),
    ).toBe(JSON.stringify({ model: 'sonnet' }));
  });

  test('moves the rules link and the status line to a newer plugin copy', () => {
    const home = fakeClaudeHome();
    configure(fakePlugin('0.4.1'), home);
    const current = fakePlugin('0.4.2');
    configure(current, home);
    expect(readlinkSync(join(home, 'rules', 'hstack'))).toBe(
      join(current, 'rules'),
    );
    expect(readSettings(home).statusLine.command).toContain(current);
  });

  test('a real directory where the rules link belongs is an error', () => {
    const home = fakeClaudeHome();
    mkdirSync(join(home, 'rules', 'hstack'), { recursive: true });
    expect(() => linkRules(fakePlugin('0.4.2'), home)).toThrow(/is not a link/);
  });

  test('a link to another copy is replaced', () => {
    const home = fakeClaudeHome();
    mkdirSync(join(home, 'rules'), { recursive: true });
    symlinkSync(fakePlugin('0.3.0'), join(home, 'rules', 'hstack'));
    const plugin = fakePlugin('0.4.2');
    linkRules(plugin, home);
    expect(readlinkSync(join(home, 'rules', 'hstack'))).toBe(
      join(plugin, 'rules'),
    );
  });

  describe('installedPluginRoot', () => {
    function withInstalled(version: string, enabled: boolean, path: string) {
      const home = fakeClaudeHome({
        enabledPlugins: { 'hstack@hstack': enabled },
      });
      mkdirSync(join(home, 'plugins'), { recursive: true });
      writeFileSync(
        join(home, 'plugins', 'installed_plugins.json'),
        JSON.stringify({
          plugins: { 'hstack@hstack': [{ version, installPath: path }] },
        }),
      );
      return home;
    }

    test('returns the installed copy when its version matches and it is enabled', () => {
      const plugin = fakePlugin('0.4.2');
      const home = withInstalled('0.4.2', true, plugin);
      expect(installedPluginRoot(home, '0.4.2')).toBe(plugin);
    });

    test('fails on a different version, telling the user to update', () => {
      const home = withInstalled('0.4.1', true, fakePlugin('0.4.1'));
      expect(() => installedPluginRoot(home, '0.4.2')).toThrow(
        /claude plugin update/,
      );
    });

    test('fails when the plugin is disabled', () => {
      const plugin = fakePlugin('0.4.2');
      const home = withInstalled('0.4.2', false, plugin);
      expect(() => installedPluginRoot(home, '0.4.2')).toThrow(/not enabled/);
    });

    test('fails when the plugin is not installed at all', () => {
      expect(() => installedPluginRoot(fakeClaudeHome({}), '0.4.2')).toThrow(
        /does not exist|not installed/,
      );
    });
  });
});
