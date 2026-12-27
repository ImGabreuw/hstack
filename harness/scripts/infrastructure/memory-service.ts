import type {
  HookEvent,
  PreToolUseEvent,
  PostToolUseEvent,
  PostToolUseFailureEvent,
  SessionStartEvent,
} from '../core/protocol/events.ts';
import { targetPaths } from '../core/protocol/events.ts';
import { abstain } from '../core/protocol/results.ts';
import type { HookResult } from '../core/protocol/results.ts';
import {
  summarizeTranscript,
  withinProject,
  safeText,
} from '../core/memory/summary.ts';
import { emptySummary } from '@harness/utils/memory';
import { lastAiTitle } from '../core/memory/ai-title.ts';
import { selectContext } from '../core/context/selection.ts';
import type { Settings } from '@harness/utils/config';
import { projectIdentity, tail } from './filesystem.ts';
import { Store } from '@harness/storage/bun';
type Observed = PreToolUseEvent | PostToolUseEvent | PostToolUseFailureEvent;
export function observe(event: Observed, settings: Settings): HookResult {
  if (!settings.memoryEnabled) return abstain;
  const project = projectIdentity(event.cwd);
  const store = new Store(settings.stateDir);
  try {
    const editing = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(
      event.tool_name,
    );
    const paths = editing
      ? targetPaths(event.tool_input)
          .map((p) => withinProject(event.cwd, project, p))
          .filter((p): p is string => Boolean(p))
          .slice(0, 30)
      : [];
    store.observe({
      project,
      session: event.session_id,
      event: event.hook_event_name,
      tool: safeText(event.tool_name, 80),
      paths,
      ...(event.tool_use_id ? { invocation: event.tool_use_id } : {}),
    });
    return abstain;
  } finally {
    store.close();
  }
}
export function recover(
  event: SessionStartEvent,
  settings: Settings,
): HookResult {
  if (!settings.memoryEnabled) return abstain;
  const project = projectIdentity(event.cwd),
    store = new Store(settings.stateDir);
  try {
    store.touch(project, event.session_id);
    if (!settings.contextEnabled || settings.maxContext === 0) return abstain;
    const context = selectContext(
      store.notes(project),
      store.recent(
        project,
        event.session_id,
        event.source === 'compact' || event.source === 'resume',
        settings.retentionDays,
      ),
      settings.maxContext,
    );
    return context ? { kind: 'context', text: context } : abstain;
  } finally {
    store.close();
  }
}
export function checkpoint(event: HookEvent, settings: Settings): HookResult {
  if (!settings.memoryEnabled) return abstain;
  const project = projectIdentity(event.cwd),
    store = new Store(settings.stateDir);
  try {
    let summary = emptySummary();
    if (event.transcript_path && event.hook_event_name !== 'SessionEnd') {
      try {
        const window = tail(event.transcript_path);
        summary = summarizeTranscript(
          window.text,
          project,
          event.cwd,
          settings.recordPrompts,
          window.size,
          window.truncated,
        );
        const title = lastAiTitle(window.text);
        if (title) store.title(event.session_id, title);
      } catch {}
    }
    store.checkpoint(project, event.session_id, event.hook_event_name, summary);
    return abstain;
  } finally {
    store.close();
  }
}
