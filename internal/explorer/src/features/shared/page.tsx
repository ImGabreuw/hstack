import type { ReactNode } from 'react';

// The frame every data page shares: width, padding and title style.
export const pageClass = 'mx-auto max-w-350 p-4 lg:p-6';
export const pageTitleClass = 'text-xl font-semibold tracking-tight';

export function PageHeader({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1">
      <h2 className={pageTitleClass}>{title}</h2>
      {children}
    </div>
  );
}

export function PageNotice({ message }: { message: string | null }) {
  if (!message) return null;

  return (
    <p aria-live="polite" className="px-4 pt-3 text-sm text-chart-3 lg:px-6">
      {message}
    </p>
  );
}
