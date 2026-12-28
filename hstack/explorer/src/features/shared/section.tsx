import type { ReactNode } from 'react';

export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="mb-4 rounded-lg border border-border bg-card p-4">
      <h3 className="mb-1 text-base font-semibold">{title}</h3>
      {description && (
        <p className="mb-3 text-sm text-muted-foreground">{description}</p>
      )}
      {children}
    </section>
  );
}
