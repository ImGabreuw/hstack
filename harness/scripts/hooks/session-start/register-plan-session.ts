import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
function claudeConfigDir() {
  return (
    require('../../infrastructure/claude-home.ts') as typeof import('../../infrastructure/claude-home.ts')
  ).resolveClaudeHome();
}
function stateDir() {
  const override = process.env.CLAUDE_PLAN_CANVAS_STATE_DIR;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(claudeConfigDir(), 'plan-canvas');
}
function openSessions() {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(stateDir(), 'sessions.json'), 'utf8'),
    );
    return Object.values(parsed.sessions || {}).filter(
      (session) => (session as { status: any }).status !== 'ended',
    );
  } catch {
    return [];
  }
}
function buildContext(sessions: any[]) {
  const lines = [
    '[PlanCanvas] Open browser review sessions from a previous run:',
  ];
  for (const session of sessions.slice(0, 5)) {
    const pending = session.pendingFeedback && session.pendingFeedback.length;
    const tag = session.mode === 'ui' ? ' [ui canvas]' : '';
    lines.push(
      `  - ${session.file}${tag}${pending ? ` (${pending} undelivered feedback item${pending === 1 ? '' : 's'})` : ''}`,
    );
  }
  lines.push(
    'Resume with `node scripts/plan-canvas.js await <file>` (plan-canvas skill), or `end <file>` if the review is obsolete.',
  );
  if (sessions.some((session: { mode: string }) => session.mode === 'ui')) {
    lines.push(
      'Sessions tagged [ui canvas] resume with `node scripts/ui-canvas.js await <file>` (ui-canvas skill) instead.',
    );
  }
  return lines.join('\n');
}
function run() {
  const sessions = openSessions();
  if (sessions.length > 0) {
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: buildContext(sessions),
      },
    });
  }
  return '';
}
if (import.meta.main) {
  (
    require('../../infrastructure/hook-input.ts') as typeof import('../../infrastructure/hook-input.ts')
  ).runHandlerCli(run);
}
export { run, openSessions, buildContext };
