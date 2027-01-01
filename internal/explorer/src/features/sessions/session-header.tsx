'use client';

import Link from 'next/link';
import type { SessionDetail } from '@hstack/contracts/session';
import { formatTimestamp } from '../../types.ts';
import { formatDuration } from '../../lib/session-timeline.ts';
import { CopyField } from '../../components/copy-field.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import { pageTitleClass } from '../shared/page.tsx';

function MetaItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function SessionHeader({
  detail,
  project,
}: {
  detail: SessionDetail;
  project: string;
}) {
  const span =
    detail.startedAt !== null && detail.endedAt !== null
      ? formatDuration(detail.endedAt - detail.startedAt)
      : '—';

  return (
    <header className="mb-4 flex flex-col gap-4">
      <div>
        <Button
          className="-ml-2.5"
          nativeButton={false}
          render={<Link href="/sessions" />}
          variant="ghost"
        >
          <Icon className="size-4" name="back" />
          Sessions
        </Button>
      </div>
      <div className="flex flex-col gap-2">
        <h2 className={pageTitleClass}>{detail.title ?? 'Untitled session'}</h2>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <MetaItem label="Project" value={project} />
          <MetaItem label="Started" value={formatTimestamp(detail.startedAt)} />
          <MetaItem label="Duration" value={span} />
        </dl>
      </div>
      <CopyField
        label="Resume this session"
        value={`claude --resume ${detail.sessionId}`}
      />
    </header>
  );
}
