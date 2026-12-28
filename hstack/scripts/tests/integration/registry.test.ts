import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  readLatestContextTokens,
  resolveContextWindow,
} from '../../core/context/transcript-context.ts';
import { scanCurrentTurn } from '../../core/context/scan-current-turn.ts';
import { isSensitiveTargetFor } from '../../core/policies/evidence/classify-operation-target.ts';
const root = path.resolve(import.meta.dir, '../../../..');
import config from '../../../../hooks/hooks.json';
function fixture(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hook-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const claude = path.join(home, '.claude');
  fs.mkdirSync(claude);
  fs.symlinkSync(
    path.join(root, 'hstack'),
    path.join(claude, 'hstack'),
    'junction',
  );
  const env = {
    ...process.env,
    HOME: home,
    CLAUDE_CONFIG_DIR: claude,
    CLAUDE_PLUGIN_ROOT: root,
    CLAUDE_PROJECT_DIR: project,
    CLAUDE_OPERATION_EVIDENCE: 'off',
    CLAUDE_PLAN_CANVAS_STATE_DIR: path.join(home, 'canvas'),
    HSTACK_STATE_DIR: path.join(home, 'hstack-state'),
  };
  const session_id = (
    require('node:crypto') as typeof import('node:crypto')
  ).randomUUID();
  function execute(command: string, event: any, extra = {}, moreEnv = {}) {
    const input = {
      hook_event_name: event,
      cwd: project,
      session_id,
      model: 'claude-sonnet-4-6',
      transcript_path: null,
      ...extra,
    };
    const r = spawnSync(command, {
      shell: true,
      input: JSON.stringify(input),
      encoding: 'utf8',
      cwd: project,
      env: { ...env, ...moreEnv },
      timeout: 30000,
    });
    assert.ok([0, 2].includes(r.status!), r.stderr);
    const output = r.stdout.trim() ? JSON.parse(r.stdout) : {};
    assert.ok(
      Object.keys(output).every((k) =>
        [
          'hookSpecificOutput',
          'decision',
          'reason',
          'systemMessage',
          'continue',
          'stopReason',
          'suppressOutput',
        ].includes(k),
      ),
      r.stdout,
    );
    return { status: r.status, stderr: r.stderr, output };
  }
  function call(
    file: string,
    event: string | number,
    extra = {},
    moreEnv = {},
    args = '',
  ) {
    const command = config.hooks[event as keyof typeof config.hooks]
      .flatMap((group: { hooks: any }) => group.hooks)
      .find((h: { command: string | string[] }) =>
        ['.ts'].some((ext) =>
          h.command.includes('/' + file + ext + '"' + (args ? ' ' + args : '')),
        ),
      )?.command;
    assert.ok(command, 'handler must be registered: ' + file);
    return execute(command, event, extra, moreEnv);
  }
  return { home, project, claude, env, session_id, call, execute };
}
test('native registry contains only selected events and proper command keys', () => {
  assert.equal(fs.existsSync(path.join(root, 'scripts')), false);
  assert.deepEqual(Object.keys(config.hooks).sort(), [
    'PostToolUse',
    'PostToolUseFailure',
    'PreCompact',
    'PreToolUse',
    'SessionEnd',
    'SessionStart',
    'Stop',
    'UserPromptSubmit',
  ]);
  for (const groups of Object.values(config.hooks))
    for (const group of groups)
      for (const h of group.hooks) {
        assert.equal(h.type, 'command');
        assert.ok(
          fs.existsSync(
            path.join(
              root,
              h.command
                .match(
                  /\/hstack\/scripts\/(?:hooks\/[\w-]+\/|install\/)[\w-]+\.ts/,
                )![0]
                .slice(1),
            ),
          ),
        );
        assert.match(
          h.command,
          /hstack\/scripts\/(?:hooks\/[\w-]+\/|install\/)[\w-]+\.ts/,
        );
        assert.doesNotMatch(h.command, /\/dispatch\.js/);
        assert.ok(h.timeout > 0);
        assert.ok(
          Object.keys(h).every((k) =>
            ['type', 'command', 'timeout', 'async'].includes(k),
          ),
        );
      }
});
test('PreToolUse matchers are explicit and point to the original policy groups', () => {
  const groups = config.hooks.PreToolUse;
  const registry = Object.fromEntries(
    groups.map((g) => [
      g.matcher,
      g.hooks.map((h) => h.command.match(/\/([\w-]+)\.ts\x22/)![1]),
    ]),
  );
  assert.deepEqual(registry, {
    Bash: ['dispatch-shell-command-hooks'],
    Write: ['warn-unstructured-documentation'],
    'Edit|Write': ['suggest-context-compaction'],
    'Bash|Write|Edit|MultiEdit': ['record-governance-events'],
    'Write|Edit|MultiEdit': ['protect-quality-configuration'],
    'Edit|Write|MultiEdit|NotebookEdit': ['require-operation-evidence'],
    '^(?!mcp__).*$': ['evaluate-local-hook-rules'],
    '.*': ['observe-intent'],
  });
});
test('Bash dispatcher preserves complete rewritten inputs without granting permission', (t: any) => {
  const f = fixture(t);
  if (process.platform === 'win32') return;
  const bin = path.join(f.home, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\nexit 0\n', {
    mode: 0o755,
  });
  const result = f.call(
    'dispatch-shell-command-hooks',
    'PreToolUse',
    {
      tool_name: 'Bash',
      tool_input: {
        command: 'npm run dev',
        description: 'Start dev',
        timeout: 1000,
      },
    },
    { PATH: bin + path.delimiter + process.env.PATH },
    'pre',
  );
  assert.equal(result.status, 0);
  const h = result.output.hookSpecificOutput;
  assert.match(h.updatedInput.command, /tmux new-session/);
  assert.equal(h.updatedInput.description, 'Start dev');
  assert.equal(h.updatedInput.timeout, 1000);
  assert.equal(h.permissionDecision, undefined);
});
test('existing protected config is blocked, ordinary file allowed', (t: any) => {
  const f = fixture(t);
  fs.writeFileSync(
    path.join(f.project, 'eslint.config.js'),
    'export default [];\n',
  );
  const patch = (name: string) => ({
    tool_name: 'Edit',
    tool_input: {
      file_path: path.join(f.project, name),
      old_string: 'old',
      new_string: 'new',
    },
  });
  const denied = f.call(
    'protect-quality-configuration',
    'PreToolUse',
    patch('eslint.config.js'),
  );
  assert.equal(denied.status, 2);
  const ok = f.call(
    'protect-quality-configuration',
    'PreToolUse',
    patch('ordinary.txt'),
  );
  assert.equal(ok.status, 0);
});
test('Bash destructive blocker retains opt-in behavior', (t: any) => {
  const f = fixture(t);
  const input = {
    tool_name: 'Bash',
    tool_input: { command: 'git reset --hard HEAD' },
  };
  assert.equal(
    f.call(
      'dispatch-shell-command-hooks',
      'PreToolUse',
      input,
      { CLAUDE_BLOCK_DESTRUCTIVE: '1' },
      'pre',
    ).status,
    2,
  );
  assert.equal(
    f.call(
      'dispatch-shell-command-hooks',
      'PreToolUse',
      input,
      { CLAUDE_BLOCK_DESTRUCTIVE: '0' },
      'pre',
    ).status,
    0,
  );
});
test('native Claude transcript usage deduplicates assistant messages and accounts for cache', (t: any) => {
  const f = fixture(t);
  const tx = path.join(f.project, 'transcript.jsonl');
  const record = {
    type: 'assistant',
    message: {
      id: 'msg1',
      model: 'claude-sonnet-4-6',
      usage: {
        input_tokens: 800,
        output_tokens: 12,
        cache_read_input_tokens: 300,
        cache_creation_input_tokens: 100,
      },
    },
  };
  fs.writeFileSync(
    tx,
    [record, record].map((x) => JSON.stringify(x)).join('\n') + '\n',
  );
  assert.equal(readLatestContextTokens(tx)!.tokens, 1200);
  assert.equal(
    resolveContextWindow(1200, 'claude-sonnet-4-6', {}).windowTokens,
    200000,
  );
});
test('native transcript tool result evidence requires successful completion', (t: any) => {
  const f = fixture(t);
  const tx = path.join(f.project, 'transcript.jsonl');
  const records = [
    {
      type: 'user',
      uuid: 'user1',
      message: { role: 'user', content: 'inspect' },
    },
    {
      type: 'assistant',
      message: {
        id: 'msg1',
        content: [
          {
            type: 'tool_use',
            id: 'call1',
            name: 'Bash',
            input: { command: 'rg x' },
          },
          {
            type: 'tool_use',
            id: 'call2',
            name: 'Grep',
            input: { pattern: 'y' },
          },
        ],
      },
    },
    {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call1',
            is_error: false,
            content: 'match',
          },
          {
            type: 'tool_result',
            tool_use_id: 'call2',
            is_error: true,
            content: 'error',
          },
        ],
      },
    },
  ];
  fs.writeFileSync(tx, records.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const scan = scanCurrentTurn(tx);
  assert.deepEqual(
    scan!.searches.map((x: { input: { command: any } }) => x.input.command),
    ['rg x'],
  );
  assert.ok(scan!.resultIds.has('call2'));
});
test('every registered command accepts native event input and never echoes it', (t: any) => {
  const f = fixture(t);
  for (const [event, groups] of Object.entries(config.hooks))
    for (const group of groups)
      for (const h of group.hooks) {
        const tool = (group as { matcher: any }).matcher?.includes('^(?!')
          ? 'Read'
          : (group as { matcher: any }).matcher?.split('|')[0] || 'Read';
        const result = f.execute(h.command, event, {
          tool_name: tool,
          tool_input: {},
          tool_response: 'ok',
          source: 'startup',
        });
        assert.equal(result.status, 0, result.stderr);
      }
});
test('OperationEvidence still imposes a first-touch investigation on native edits', (t: any) => {
  const f = fixture(t);
  fs.writeFileSync(
    path.join(f.project, 'feature.js'),
    'export const value = 1;\n',
  );
  const result = f.call(
    'require-operation-evidence',
    'PreToolUse',
    {
      tool_name: 'Edit',
      tool_use_id: 'call-edit',
      tool_input: {
        file_path: path.join(f.project, 'feature.js'),
        old_string: 'export const value = 1;',
        new_string: 'export const value = 2;',
      },
    },
    {
      CLAUDE_OPERATION_EVIDENCE: 'on',
      OPERATION_EVIDENCE_STATE_DIR: path.join(f.home, 'operation-evidence'),
    },
  );
  assert.equal(
    result.output.hookSpecificOutput?.permissionDecision,
    'deny',
    JSON.stringify(result),
  );
});
test('HookRules local prompt rules block using a native payload', (t: any) => {
  const f = fixture(t);
  assert.equal(
    spawnSync('git', ['init', '-q', f.project], { env: f.env }).status,
    0,
  );
  fs.mkdirSync(path.join(f.project, '.claude'));
  fs.writeFileSync(
    path.join(f.project, '.claude', 'hook-rule.local-test.local.md'),
    '---\nname: local-test\nenabled: true\nevent: prompt\naction: block\npattern: forbid-this\n---\nUse a different prompt.\n',
  );
  const result = f.call('evaluate-local-hook-rules', 'UserPromptSubmit', {
    prompt: 'forbid-this',
  });
  assert.equal(result.output.decision, 'block', JSON.stringify(result));
});
test('native multi-file PostToolUse accumulator retains both paths', (t: any) => {
  const f = fixture(t);
  const a = path.join(f.project, 'a.ts'),
    b = path.join(f.project, 'b.ts');
  fs.writeFileSync(a, 'const a = 1;\n');
  fs.writeFileSync(b, 'const b = 2;\n');
  f.call('dispatch-post-tool-use', 'PostToolUse', {
    tool_name: 'MultiEdit',
    tool_input: {
      edits: [
        { file_path: a, old_string: '0', new_string: '1' },
        { file_path: b, old_string: '0', new_string: '2' },
      ],
    },
    tool_response: 'Success',
  });
  const acc = path.join(os.tmpdir(), 'claude-edited-' + f.session_id + '.txt');
  t.after(() => fs.rmSync(acc, { force: true }));
  const paths = fs.readFileSync(acc, 'utf8');
  assert.ok(paths.includes(a));
  assert.ok(paths.includes(b));
});
test('formerly strict shell reminders execute without selecting a profile', (t: any) => {
  const f = fixture(t);
  const push = f.call('dispatch-shell-command-hooks', 'PreToolUse', {
    tool_name: 'Bash',
    tool_input: { command: 'git push origin HEAD' },
  });
  assert.match(
    push.output.hookSpecificOutput?.additionalContext || '',
    /Review changes before push/,
  );
  if (process.platform !== 'win32') {
    const tmux = f.call(
      'dispatch-shell-command-hooks',
      'PreToolUse',
      { tool_name: 'Bash', tool_input: { command: 'npm test' } },
      { TMUX: '' },
    );
    assert.match(
      tmux.output.hookSpecificOutput?.additionalContext || '',
      /Consider running in tmux/,
    );
  }
});
test('previous generic control variables cannot skip registered safety policies', (t: any) => {
  const f = fixture(t);
  const result = f.call(
    'dispatch-shell-command-hooks',
    'PreToolUse',
    { tool_name: 'Bash', tool_input: { command: 'git reset --hard HEAD' } },
    {
      CLAUDE_HOOK_PROFILE: 'minimal',
      CLAUDE_HOOKS_ENABLED: 'false',
      CLAUDE_DISABLED_HOOKS: 'pre:bash:block-destructive-operations',
      CLAUDE_DRY_RUN: '1',
      CLAUDE_BLOCK_DESTRUCTIVE: '1',
    },
  );
  assert.equal(result.status, 2);
});
test('direct lifecycle handlers report and drain pending local plan feedback', (t: any) => {
  const f = fixture(t);
  const dir = f.env.CLAUDE_PLAN_CANVAS_STATE_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const key = 'abcdef123456';
  const file = path.join(f.project, 'plan.md');
  const statePath = path.join(dir, 'sessions.json');
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      sessions: {
        [key]: {
          key,
          file,
          status: 'open',
          pendingFeedback: [{ kind: 'chat', text: 'Review this change' }],
        },
      },
    }),
  );
  const start = f.call('register-plan-session', 'SessionStart');
  assert.match(
    start.output.hookSpecificOutput?.additionalContext || '',
    /plan\.md/,
  );
  const stop = f.call('deliver-pending-plan-feedback', 'Stop');
  assert.equal(stop.output.decision, 'block');
  assert.match(stop.output.reason, /Review this change/);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(statePath, 'utf8')).sessions[key]
      .pendingFeedback,
    [],
  );
});
test('Claude settings are sensitive, including local settings and symlink aliases', (t: any) => {
  const f = fixture(t);
  const file = path.join(f.claude, 'settings.local.json');
  fs.writeFileSync(file, '{}');
  assert.equal(isSensitiveTargetFor(file, { cwd: f.project }), true);
  if (process.platform !== 'win32') {
    const alias = path.join(f.project, 'alias.json');
    fs.symlinkSync(file, alias);
    assert.equal(isSensitiveTargetFor(alias, { cwd: f.project }), true);
  }
});
test('Skill success and failure telemetry uses native Claude events', (t: any) => {
  const f = fixture(t);
  f.call(
    'dispatch-post-tool-use',
    'PostToolUse',
    {
      tool_name: 'Skill',
      tool_input: { skill: 'review', args: 'private argument' },
      tool_response: 'ok',
    },
    {},
    'async',
  );
  f.call('record-skill-execution', 'PostToolUseFailure', {
    tool_name: 'Skill',
    tool_input: { skill: 'review' },
    error: 'failure',
  });
  const raw = fs
    .readFileSync(path.join(f.claude, 'state', 'skill-runs.jsonl'), 'utf8')
    .trim();
  const rows = raw.split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(
    rows.map((x: any) => [x.skill_id, x.outcome]),
    [
      ['review', 'success'],
      ['review', 'failure'],
    ],
  );
  assert.ok(!raw.includes('private argument'));
});
test('plugin hook command runs from the plugin root', (t: any) => {
  const f = fixture(t);
  const command = config.hooks.PreToolUse[0]!.hooks[0]!.command;
  const result = spawnSync(command, {
    shell: true,
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      cwd: f.project,
      session_id: f.session_id,
      tool_name: 'Bash',
      tool_input: { command: 'git reset --hard HEAD' },
    }),
    encoding: 'utf8',
    cwd: f.project,
    env: { ...f.env, CLAUDE_BLOCK_DESTRUCTIVE: '1' },
    timeout: 30000,
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /BLOCKED/);
});
test('direct safety handlers fail closed on incomplete input', (t: any) => {
  const f = fixture(t);
  for (const file of [
    'protect-quality-configuration',
    'require-operation-evidence',
    'dispatch-shell-command-hooks',
  ]) {
    const h = config.hooks.PreToolUse.flatMap((g) => g.hooks).find((h) =>
      ['.ts'].some((ext) => h.command.includes('/' + file + ext)),
    );
    const r = spawnSync(h!.command, {
      shell: true,
      input: ' '.repeat(2000000),
      encoding: 'utf8',
      cwd: f.project,
      env: f.env,
      timeout: 10000,
    });
    assert.equal(r.status, 2, file + ': ' + r.stderr);
  }
});
test('direct Write hook provides additional context rather than raw input', (t: any) => {
  const f = fixture(t);
  const r = f.call('warn-unstructured-documentation', 'PreToolUse', {
    tool_name: 'Write',
    tool_input: {
      file_path: path.join(f.project, 'NOTES.md'),
      content: 'notes',
    },
  });
  assert.equal(r.status, 0);
  assert.match(
    r.output.hookSpecificOutput?.additionalContext || '',
    /documentation filename/,
  );
});
test('Stop audit exposes warnings as a native systemMessage', (t: any) => {
  const f = fixture(t);
  assert.equal(
    spawnSync('git', ['init', '-q', f.project], { env: f.env }).status,
    0,
  );
  fs.writeFileSync(path.join(f.project, 'feature.js'), 'const value = 1;\n');
  assert.equal(
    spawnSync('git', ['add', 'feature.js'], { cwd: f.project, env: f.env })
      .status,
    0,
  );
  assert.equal(
    spawnSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-qm',
        'fixture',
      ],
      { cwd: f.project, env: f.env },
    ).status,
    0,
  );
  fs.appendFileSync(
    path.join(f.project, 'feature.js'),
    'console.log("debug");\n',
  );
  const result = f.call('audit-debug-logging', 'Stop');
  assert.match(
    result.output.systemMessage || '',
    /console.log found in feature.js/,
  );
});
test('governance correlates the native session without a dispatcher-provided env variable', (t: any) => {
  const f = fixture(t);
  const result = f.call(
    'record-governance-events',
    'PreToolUse',
    { tool_name: 'Bash', tool_input: { command: 'git reset --hard HEAD' } },
    { CLAUDE_GOVERNANCE_CAPTURE: '1', CLAUDE_SESSION_ID: '' },
  );
  const records = result.stderr
    .split('\n')
    .filter((line: string) => line.startsWith('[governance] '))
    .map((line: string) => JSON.parse(line.slice(13)));
  assert.ok(records.length);
  assert.ok(records.every((row: any) => row.sessionId === f.session_id));
  assert.deepEqual(result.output, {});
});
test('Bash safety classification remains intact without PowerShell support', () => {
  const { classifyDestructiveCommand, isReadOnlyShellCommand } =
    require('../../hooks/pre-tool-use/require-operation-evidence.ts') as typeof import('../../hooks/pre-tool-use/require-operation-evidence.ts');
  assert.ok(classifyDestructiveCommand('Bash', 'git reset --hard HEAD').length);
  assert.equal(
    classifyDestructiveCommand('Bash', 'rg "drop table" src').length,
    0,
  );
  assert.equal(isReadOnlyShellCommand('Bash', 'rg "value" src'), true);
  assert.equal(isReadOnlyShellCommand('Bash', 'rg --pre exec src'), false);
  assert.equal(isReadOnlyShellCommand('PowerShell', 'Get-ChildItem'), false);
  assert.deepEqual(
    classifyDestructiveCommand('PowerShell', 'git reset --hard HEAD'),
    [],
  );
});
test('Linux notifications use notify-send directly and skip missing services', (t: any) => {
  if (process.platform !== 'linux') return;
  const f = fixture(t),
    bin = path.join(f.home, 'notification-bin'),
    capture = path.join(f.home, 'notification-args');
  fs.mkdirSync(bin);
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  const bunPath = spawnSync('which', ['bun'], {
    encoding: 'utf8',
  }).stdout.trim();
  fs.symlinkSync(bunPath, path.join(bin, 'bun'));
  const executable = path.join(bin, 'notify-send');
  fs.writeFileSync(
    executable,
    '#!/bin/sh\nprintf "%s\\n" "$@" > "$NOTIFICATION_CAPTURE"\n',
    {
      mode: 0o755,
    },
  );
  const result = f.call(
    'notify-desktop',
    'Stop',
    {
      last_assistant_message:
        'Done with "quotes"; $(echo ignored)\nSecond line',
    },
    { PATH: bin, NOTIFICATION_CAPTURE: capture },
  );
  assert.equal(result.status, 0);
  assert.deepEqual(result.output, {});
  assert.deepEqual(fs.readFileSync(capture, 'utf8').trim().split('\n'), [
    '--',
    'Claude Code',
    'Done with "quotes"; $(echo ignored)',
  ]);
  fs.unlinkSync(executable);
  const missing = f.call(
    'notify-desktop',
    'Stop',
    { last_assistant_message: 'Done' },
    { PATH: bin },
  );
  assert.equal(missing.status, 0);
  assert.deepEqual(missing.output, {});
  assert.match(missing.stderr, /notify-send unavailable/);
});
