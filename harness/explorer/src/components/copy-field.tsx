'use client';

import { useState } from 'react';
import { Button } from './ui/button.tsx';
import { Icon } from './ui/icon.tsx';

export function CopyField({ label, value }: { label: string; value: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
    setTimeout(() => setStatus('idle'), 1500);
  }

  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 truncate text-sm">{value}</code>
        <Button
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={copy}
          title={`Copy ${label.toLowerCase()}`}
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
        >
          <Icon className="size-3.5" name="copy" />
        </Button>
        <span aria-live="polite" className="text-xs text-muted-foreground">
          {status === 'copied' ? 'Copied' : status === 'failed' ? 'Failed' : ''}
        </span>
      </div>
    </div>
  );
}
