import { test, expect } from 'bun:test';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@harness/storage/bun';
import { emptySummary } from '@harness/utils/memory';
test('SQLite deduplicates observations and checkpoints; project isolation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-test-'));
  const store = new Store(dir);
  try {
    const o = {
      project: '/p',
      session: 'a',
      event: 'PreToolUse' as const,
      invocation: 'tool-1',
      tool: 'Edit',
      paths: ['a.ts'],
    };
    expect(store.observe(o)).toBe(true);
    expect(store.observe(o)).toBe(false);
    expect(store.checkpoint('/p', 'a', 'Stop', emptySummary()).files).toEqual([
      'a.ts',
    ]);
    store.checkpoint('/p', 'a', 'Stop', emptySummary());
    expect(store.db.query('SELECT count(*) n FROM checkpoints').get()).toEqual({
      n: 1,
    });
    expect(store.recent('/p', 'b', false, 30)).toHaveLength(1);
    expect(store.recent('/p', 'a', false, 30)).toHaveLength(0);
    expect(store.recent('/other', 'a', true, 30)).toHaveLength(0);
    store.addMemory('/p', 'curated');
    store.addMemory('/p', 'curated');
    expect(store.notes('/p')).toEqual(['curated']);
    expect(store.notes('/other')).toEqual([]);
    expect(statSync(join(dir, 'state.sqlite')).mode & 0o777).toBe(0o600);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('registered lifecycle process: observe → stop → precompact → restore → end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-cli-'));
  const project = join(dir, 'project'),
    other = join(dir, 'other'),
    state = join(dir, 'state');
  mkdirSync(project);
  mkdirSync(other);
  const transcript = join(dir, 'tx.jsonl');
  writeFileSync(
    transcript,
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'Edit',
            input: { file_path: join(project, 'a.ts') },
          },
        ],
      },
    }) + '\n',
  );
  const env = {
    ...process.env,
    HARNESS_STATE_DIR: state,
    CLAUDE_PROJECT_DIR: project,
    HARNESS_MEMORY: '1',
    HARNESS_SESSION_START_CONTEXT: '1',
  };
  function call(
    file: string,
    event: string,
    extra: Record<string, unknown> = {},
    override: Record<string, string> = {},
  ) {
    const r = Bun.spawnSync(
      [process.execPath, 'scripts/hooks/' + file + '.ts'],
      {
        env: { ...env, ...override },
        stdin: Buffer.from(
          JSON.stringify({
            hook_event_name: event,
            session_id: 's1',
            cwd: project,
            transcript_path: transcript,
            ...extra,
          }),
        ),
        cwd: join(import.meta.dir, '../../..'),
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    expect(r.exitCode).toBe(0);
    return r.stdout.toString();
  }
  try {
    expect(
      call('pre-tool-use/observe-intent', 'PreToolUse', {
        tool_name: 'Edit',
        tool_input: { file_path: join(project, 'a.ts') },
        tool_use_id: 'e1',
      }),
    ).toBe('');
    expect(call('stop/checkpoint', 'Stop')).toBe('');
    expect(call('pre-compact/checkpoint', 'PreCompact')).toBe('');
    const restored = JSON.parse(
      call('session-start/restore-context', 'SessionStart', {
        source: 'compact',
      }),
    );
    expect(restored.hookSpecificOutput.additionalContext).toContain('a.ts');
    expect(
      call(
        'session-start/restore-context',
        'SessionStart',
        { source: 'startup', session_id: 's2', cwd: other },
        { CLAUDE_PROJECT_DIR: other },
      ),
    ).toBe('');
    expect(
      call(
        'session-start/restore-context',
        'SessionStart',
        { source: 'compact' },
        { HARNESS_SESSION_START_CONTEXT: 'off' },
      ),
    ).toBe('');
    expect(call('session-end/checkpoint', 'SessionEnd')).toBe('');
    const store = new Store(state);
    try {
      expect(
        store.db
          .query(
            "SELECT ended_at FROM sessions WHERE session_id='s1' AND project_id=?",
          )
          .get(project),
      ).toEqual({ ended_at: expect.any(Number) });
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('WAL serializes concurrent independent writers without duplicate tool IDs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-concurrency-'));
  const project = join(dir, 'project'),
    state = join(dir, 'state');
  mkdirSync(project);
  const first = new Store(state);
  first.close();
  const env = {
    ...process.env,
    HARNESS_STATE_DIR: state,
    CLAUDE_PROJECT_DIR: project,
    HARNESS_MEMORY: '1',
  };
  const input = Buffer.from(
    JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 's',
      cwd: project,
      tool_use_id: 'same',
      tool_name: 'Write',
      tool_input: {
        file_path: join(project, 'a.ts'),
        content: 'sensitive payload',
      },
    }),
  );
  try {
    const procs = Array.from({ length: 8 }, () =>
      Bun.spawn(
        [process.execPath, 'scripts/hooks/pre-tool-use/observe-intent.ts'],
        {
          cwd: join(import.meta.dir, '../../..'),
          env,
          stdin: input,
          stdout: 'pipe',
          stderr: 'pipe',
        },
      ),
    );
    const results = await Promise.all(
      procs.map(async (p) => ({
        status: await p.exited,
        err: await new Response(p.stderr).text(),
      })),
    );
    expect(results.every((r) => r.status === 0 && !r.err)).toBe(true);
    const store = new Store(state);
    try {
      expect(store.db.query('SELECT count(*) n FROM events').get()).toEqual({
        n: 1,
      });
      expect(
        JSON.stringify(store.db.query('SELECT * FROM events').all()),
      ).not.toContain('sensitive payload');
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
