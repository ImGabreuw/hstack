import * as React from 'react';
import { cn } from '../../lib/utils.ts';

// Shared by text inputs and native selects: the size, border, padding and focus ring. Each control adds its own colours.
export const controlClass =
  'h-9 rounded-md border border-input px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export const selectClass = `${controlClass} bg-secondary text-secondary-foreground`;

function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      className={cn(
        `${controlClass} bg-background text-foreground placeholder:text-muted-foreground`,
        className,
      )}
      {...props}
    />
  );
}
export { Input };
