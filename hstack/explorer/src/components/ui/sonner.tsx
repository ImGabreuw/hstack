'use client';

import { Toaster as Sonner } from 'sonner';

// shadcn/ui toast: sonner, styled to the Explorer's tokens.
export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      richColors
      closeButton
      toastOptions={{
        classNames: {
          toast: 'border border-border bg-card text-card-foreground shadow-lg',
          description: 'text-muted-foreground',
        },
      }}
    />
  );
}
