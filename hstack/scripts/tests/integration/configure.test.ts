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
import {
  applySettings,
  ConfigConflict,
  linkRules,
  planSettings,
  verifyRules,
  verifySettings,
} from '../../../../setup/configure.ts';

function fakePlugin(version: string): string {
  const root = join(
    mkdtempSync(join(tmpdir(), 'hstack-plugin-')),
    'cache',
    version,
  );
  mkdirSync(join(root, 'rules', 'workflow'), { recursive: true });
  writeFileSync(join(root, 'rules', 'workflow', 'x.md'), '# rule\n');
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

function configure(plugin: string, home: string) {
  const plan = planSettings(plugin, home);
  if (plan.conflicts.length > 0)
    throw new ConfigConflict(plan.conflicts.join('\n'));
  linkRules(plugin, home);
  applySettings(plan);
  verifyRules(plugin, home);
  verifySettings(plugin, home);
}

describe('configure', () => {
  test('configures a fresh machine, and a second run changes nothing', () => {
    const plugin = fakePlugin('0.4.1');
    const home = fakeClaudeHome();

    configure(plugin, home);
    expect(readlinkSync(join(home, 'rules', 'hstack'))).toBe(
      join(plugin, 'rules'),
    );
    expect(readSettings(home).statusLine.command).toBe(
      `exec bun "${plugin}/hstack/scripts/status-line/index.ts"`,
    );

    const second = planSettings(plugin, home);
    expect(second.changed).toBe(false);
    expect(second.conflicts).toEqual([]);
    expect(applySettings(second)).toBe('unchanged');
  });

  test('refuses a conflicting env value and writes nothing', () => {
    const plugin = fakePlugin('0.4.1');
    const original = {
      env: { OTEL_METRICS_EXPORTER: 'company-exporter' },
      model: 'sonnet',
    };
    const home = fakeClaudeHome(original);
    const before = readFileSync(join(home, 'settings.json'), 'utf8');

    const plan = planSettings(plugin, home);
    expect(plan.conflicts.join('\n')).toContain('env.OTEL_METRICS_EXPORTER');
    expect(() => applySettings(plan)).toThrow(ConfigConflict);
    expect(readFileSync(join(home, 'settings.json'), 'utf8')).toBe(before);
    expect(existsSync(join(home, 'settings.json.before-hstack'))).toBe(false);
  });

  test('refuses a status line that is not hstack', () => {
    const plugin = fakePlugin('0.4.1');
    const home = fakeClaudeHome({
      statusLine: { type: 'command', command: 'company-status' },
    });

    const plan = planSettings(plugin, home);
    expect(plan.conflicts.join('\n')).toContain(
      'statusLine is "company-status"',
    );
    expect(plan.changed).toBe(true);
  });

  test('replaces a status line that an earlier hstack checkout wrote', () => {
    const plugin = fakePlugin('0.4.1');
    const home = fakeClaudeHome({
      statusLine: {
        type: 'command',
        command: 'exec bun "/old/checkout/hstack/scripts/status-line/index.ts"',
      },
    });

    const plan = planSettings(plugin, home);
    expect(plan.conflicts).toEqual([]);
    applySettings(plan);
    expect(readSettings(home).statusLine.command).toContain(plugin);
  });

  test('keeps a backup of the original settings once', () => {
    const plugin = fakePlugin('0.4.1');
    const home = fakeClaudeHome({ model: 'sonnet' });
    configure(plugin, home);
    expect(
      readFileSync(join(home, 'settings.json.before-hstack'), 'utf8'),
    ).toBe(JSON.stringify({ model: 'sonnet' }));
  });

  test('re-points the rules link and the status line to a newer plugin version', () => {
    const home = fakeClaudeHome();
    configure(fakePlugin('0.4.0'), home);

    const current = fakePlugin('0.4.1');
    configure(current, home);

    expect(readlinkSync(join(home, 'rules', 'hstack'))).toBe(
      join(current, 'rules'),
    );
    expect(readSettings(home).statusLine.command).toContain(current);
  });

  test('a real directory where the link belongs is an error', () => {
    const plugin = fakePlugin('0.4.1');
    const home = fakeClaudeHome();
    mkdirSync(join(home, 'rules', 'hstack'), { recursive: true });

    expect(() => linkRules(plugin, home)).toThrow(/is not a link/);
  });

  test('verification fails when the link points at another copy', () => {
    const plugin = fakePlugin('0.4.1');
    const home = fakeClaudeHome();
    mkdirSync(join(home, 'rules'), { recursive: true });
    symlinkSync(fakePlugin('0.3.0'), join(home, 'rules', 'hstack'));

    expect(() => verifyRules(plugin, home)).toThrow(/points to/);
  });

  test('verification fails when the settings were not written', () => {
    const plugin = fakePlugin('0.4.1');
    const home = fakeClaudeHome({});
    expect(() => verifySettings(plugin, home)).toThrow(/is not/);
  });
});
