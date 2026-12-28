import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { run } from '../../hooks/pre-tool-use/run-development-server-in-tmux.ts';

test('development server preserves existing tmux sessions', () => {
  const root = mkdtempSync(join(tmpdir(), 'tmux-hook-'));
  const originalPath = process.env.PATH;
  try {
    const bin = join(root, 'bin');
    const log = join(root, 'calls');
    mkdirSync(bin);
    writeFileSync(join(bin, 'tmux'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TMUX_TEST_LOG"\n[ "$1" != has-session ] || [ "$TMUX_TEST_EXISTS" = 1 ]\n', { mode: 0o755 });
    process.env.PATH = bin + ':' + originalPath;
    const result = JSON.parse(run(JSON.stringify({ tool_input: { command: 'npm run dev' } })));
    for (const exists of ['1', '0']) {
      const execution = spawnSync('bash', ['-c', result.tool_input.command], {
        env: { ...process.env, TMUX_TEST_LOG: log, TMUX_TEST_EXISTS: exists },
        encoding: 'utf8',
      });
      assert.equal(execution.status, exists === '1' ? 1 : 0);
      if (exists === '1') assert.match(execution.stderr, /already exists/);
    }
    const calls = readFileSync(log, 'utf8');
    assert.doesNotMatch(calls, /kill-session/);
    assert.equal((calls.match(/new-session/g) || []).length, 1);
  } finally {
    process.env.PATH = originalPath;
    rmSync(root, { recursive: true, force: true });
  }
});
