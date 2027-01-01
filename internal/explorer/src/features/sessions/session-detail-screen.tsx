'use client';

import Link from 'next/link';
import { parseSessionDetail, fmt } from '../../types.ts';
import type { SessionDetail } from '@hstack/contracts/session';
import {
  activityLabels,
  attentionNotes,
  groupTimeline,
  timelineRows,
  type AttentionNote,
} from '../../lib/session-timeline.ts';
import {
  resourceData,
  resourceMessage,
  usePollingResource,
} from '../../hooks/use-polling-resource.ts';
import { Button } from '../../components/ui/button.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import { useExplorer } from '../shell/explorer-context.tsx';
import { activityStyle } from './activity-style.ts';
import { ActivityTable } from './activity-table.tsx';
import { SessionHeader } from './session-header.tsx';

function Totals({ detail }: { detail: SessionDetail }) {
  const metrics = [
    { label: 'Input tokens', value: detail.totals.input },
    { label: 'Output tokens', value: detail.totals.output },
    { label: 'Requests', value: detail.totals.requests },
    { label: 'Prompts', value: detail.prompts.length },
  ];

  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {metrics.map((metric) => (
        <div
          className="flex flex-col gap-1 rounded-lg border border-border bg-card p-4"
          key={metric.label}
        >
          <dt className="text-xs text-muted-foreground">{metric.label}</dt>
          <dd className="text-2xl font-semibold tabular-nums">
            {fmt(metric.value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function AttentionPanel({ notes }: { notes: AttentionNote[] }) {
  if (notes.length === 0)
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Nothing stands out in this session.
      </p>
    );

  return (
    <section
      aria-label="Points to review"
      className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4"
    >
      <h3 className="text-sm font-medium">Points to review</h3>
      <ul className="flex flex-col gap-2">
        {notes.map((note) => (
          <li
            className={`flex items-start gap-2 text-sm ${note.tone === 'warning' ? 'text-chart-3' : 'text-muted-foreground'}`}
            key={note.text}
          >
            <Icon
              className="mt-0.5 size-4 shrink-0"
              name={note.tone === 'warning' ? 'alert' : 'hook'}
            />
            <span className="text-foreground">{note.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
      {Object.entries(activityStyle).map(([kind, style]) => (
        <li className="flex items-center gap-1.5" key={kind}>
          <span style={{ color: style.color }}>
            <Icon className="size-3.5" name={style.icon} />
          </span>
          {activityLabels[kind as keyof typeof activityLabels]}
        </li>
      ))}
    </ul>
  );
}

export function SessionDetailScreen({ sessionId }: { sessionId: string }) {
  const { refreshKey } = useExplorer();
  const state = usePollingResource(
    `/api/session?id=${encodeURIComponent(sessionId)}`,
    10_000,
    parseSessionDetail,
    refreshKey,
    'Session unavailable',
  );
  const detail = resourceData(state);

  if (!detail) {
    const message = resourceMessage(state);

    return (
      <div className="mx-auto max-w-6xl p-6">
        <Button
          nativeButton={false}
          render={<Link href="/sessions" />}
          variant="ghost"
        >
          <Icon className="size-4" name="back" />
          Sessions
        </Button>
        {message ? (
          <p className="mt-4 text-destructive" role="alert">
            {message}
          </p>
        ) : (
          <p className="mt-4 text-muted-foreground" role="status">
            Loading session…
          </p>
        )}
      </div>
    );
  }

  const groups = groupTimeline(detail);
  const notes = attentionNotes(detail, groups);
  // startedAt is null only when there are no prompts or activities, so rows is empty and the fallback is never read.
  const rows = timelineRows(groups, detail.startedAt ?? 0);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 p-4 lg:p-6">
      <SessionHeader detail={detail} />
      <Totals detail={detail} />
      <AttentionPanel notes={notes} />
      <section aria-label="Timeline" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">Timeline</h3>
          <Legend />
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground" role="status">
            No timeline activity was recorded for this session.
          </p>
        ) : (
          <ActivityTable rows={rows} />
        )}
      </section>
    </div>
  );
}
