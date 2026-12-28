import { describe, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureInstallation } from '../../install/ensure.ts';

function fakePlugin(version: string): string {
  const root = join(
    mkdtempSync(join(tmpdir(), 'hstack-plugin-')),
    'cache',
    version,
  );
  mkdirSync(join(root, 'rules', 'workflow'), { recursive: true });
  writeFileSync(join(root, 'rules', 'workflow', 'x.md'), '# rule\n');
  mkdirSync(join(root, 'hstack', 'scripts', 'status-line'), {
    recursive: true,
  });
  writeFileSync(join(root, 'hstack', 'scripts', 'status-line', 'index.ts'), '');
  return root;
}

function fakeClaudeHome(settings?: object): string {
  const home = mkdtempSync(join(tmpdir(), 'hstack-home-'));
  if (settings) {
    writeFileSync(join(home, 'settings.json'), JSON.stringify(settings));
  }
  return home;
}

const readSettings = (home: string) =>
  JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));

describe('ensureInstallation', () => {
  test('creates the rules link and the settings on a fresh machine, then does nothing', () => {
    const plugin = fakePlugin('0.4.0');
    const home = fakeClaudeHome();

    const first = ensureInstallation(plugin, home);
    expect(first.rules).toBe('created');
    expect(first.settings).toBe('created');
    expect(readlinkSync(join(home, 'rules', 'hstack'))).toBe(
      join(plugin, 'rules'),
    );
    const settings = readSettings(home);
    expect(settings.env.CLAUDE_CODE_ENABLE_TELEMETRY).toBe('1');
    expect(settings.statusLine.command).toBe(
      `exec bun "${plugin}/hstack/scripts/status-line/index.ts"`,
    );

    const second = ensureInstallation(plugin, home);
    expect(second.rules).toBe('unchanged');
    expect(second.settings).toBe('unchanged');
  });

  test('keeps the values this machine already has', () => {
    const plugin = fakePlugin('0.4.0');
    const home = fakeClaudeHome({
      env: { OTEL_METRICS_EXPORTER: 'company-exporter' },
      statusLine: { type: 'command', command: 'company-status' },
      model: 'sonnet',
    });

    const result = ensureInstallation(plugin, home);

    const settings = readSettings(home);
    expect(settings.env.OTEL_METRICS_EXPORTER).toBe('company-exporter');
    expect(settings.statusLine.command).toBe('company-status');
    expect(settings.model).toBe('sonnet');
    expect(result.notes).toEqual(
      expect.arrayContaining([
        'kept env.OTEL_METRICS_EXPORTER',
        'kept statusLine',
      ]),
    );
    expect(
      readFileSync(join(home, 'settings.json.before-hstack'), 'utf8'),
    ).toContain('company-status');
  });

  test('points the rules link and the status line at a newer plugin version', () => {
    const home = fakeClaudeHome();
    const old = fakePlugin('0.4.0');
    ensureInstallation(old, home);

    const current = fakePlugin('0.4.1');
    const result = ensureInstallation(current, home);

    expect(result.rules).toBe('updated');
    expect(readlinkSync(join(home, 'rules', 'hstack'))).toBe(
      join(current, 'rules'),
    );
    expect(readSettings(home).statusLine.command).toContain(current);
  });

  test('refuses to replace a real directory where the link belongs', () => {
    const plugin = fakePlugin('0.4.0');
    const home = fakeClaudeHome();
    mkdirSync(join(home, 'rules', 'hstack'), { recursive: true });

    expect(() => ensureInstallation(plugin, home)).toThrow(/is not a link/);
  });

  test('a link created by hand is replaced only when it points elsewhere', () => {
    const plugin = fakePlugin('0.4.0');
    const home = fakeClaudeHome();
    mkdirSync(join(home, 'rules'), { recursive: true });
    const elsewhere = mkdtempSync(join(tmpdir(), 'hstack-other-'));
    symlinkSync(elsewhere, join(home, 'rules', 'hstack'));

    expect(ensureInstallation(plugin, home).rules).toBe('updated');
    rmSync(elsewhere, { recursive: true, force: true });
  });
});
