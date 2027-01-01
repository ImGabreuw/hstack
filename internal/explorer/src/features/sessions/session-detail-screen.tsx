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
import { MetricGrid } from '../shared/metric-cards.tsx';
import { pageClass } from '../shared/page.tsx';
import { Section } from '../shared/section.tsx';
import { useExplorer } from '../shell/explorer-context.tsx';
import { projectLabel, useUsage } from '../usage/use-usage.ts';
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
    <MetricGrid
      metrics={metrics.map(({ label, value }) => ({
        label,
        value: fmt(value),
      }))}
    />
  );
}

function AttentionPanel({ notes }: { notes: AttentionNote[] }) {
  if (notes.length === 0)
    return (
      <p className="mb-4 text-sm text-muted-foreground" role="status">
        Nothing stands out in this session.
      </p>
    );

  return (
    <Section title="Points to review">
      <ul className="flex flex-col gap-2">
        {notes.map((note) => (
          <li
            className={`flex items-start gap-2 text-sm ${note.tone === 'warning' ? 'text-primary' : 'text-muted-foreground'}`}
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
    </Section>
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
  // Only for the project's name: the session payload carries its id.
  const { usage } = useUsage({ days: '90', project: '' });

  if (!detail) {
    const message = resourceMessage(state);

    return (
      <div className={pageClass}>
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
    <div className={pageClass}>
      <SessionHeader
        detail={detail}
        project={
          detail.projectId === null
            ? 'Unknown project'
            : projectLabel(usage, detail.projectId)
        }
      />
      <Totals detail={detail} />
      <AttentionPanel notes={notes} />
      <Section title="Timeline" aside={<Legend />}>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground" role="status">
            No timeline activity was recorded for this session.
          </p>
        ) : (
          <ActivityTable rows={rows} />
        )}
      </Section>
    </div>
  );
}
