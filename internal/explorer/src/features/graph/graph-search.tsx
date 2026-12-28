import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../../components/ui/icon.tsx';
import { Input } from '../../components/ui/input.tsx';
import { searchNodes } from '../../lib/graph-model.ts';
import type { GraphNode } from '../../lib/graph-types.ts';
import { cn } from '../../lib/utils.ts';
import { TypeDot } from './node-styles.tsx';

/** Jumps to a file. Searching does not filter the graph, so context stays. */
export function GraphSearch({
  nodes,
  onPick,
}: {
  nodes: readonly GraphNode[];
  onPick: (node: GraphNode) => void;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const results = searchNodes(nodes, query);
  const expanded = open && query.trim() !== '';

  useEffect(() => {
    function focusOnSlash(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (event.key !== '/' || target.closest('input, select, textarea'))
        return;

      event.preventDefault();
      input.current?.focus();
    }
    window.addEventListener('keydown', focusOnSlash);

    return () => window.removeEventListener('keydown', focusOnSlash);
  }, []);

  function pick(node: GraphNode) {
    onPick(node);
    setQuery('');
    setOpen(false);
    input.current?.blur();
  }

  return (
    <div className="relative w-full">
      <Icon
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        name="search"
      />
      <Input
        aria-activedescendant={
          expanded && results[index] ? `${listId}-${index}` : undefined
        }
        aria-autocomplete="list"
        aria-controls={listId}
        aria-expanded={expanded}
        aria-label="Find a file"
        className="w-full pl-9"
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            setQuery('');
          }
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (step && results.length) {
            event.preventDefault();
            setIndex((index + step + results.length) % results.length);
          }
          const picked = results[index];
          if (event.key === 'Enter' && picked) pick(picked);
        }}
        placeholder="Find a file…  ( / )"
        ref={input}
        role="combobox"
        spellCheck={false}
        value={query}
      />
      <ul
        className={cn(
          'absolute left-0 top-full z-20 mt-1 max-h-80 w-96 max-w-[90vw] overflow-auto rounded-md border border-border bg-popover p-1 shadow-md',
          !expanded && 'hidden',
        )}
        id={listId}
        role="listbox"
      >
        {results.map((node, position) => (
          <li
            aria-selected={position === index}
            className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 aria-selected:bg-accent aria-selected:text-accent-foreground"
            id={`${listId}-${position}`}
            key={node.id}
            // Keeps focus on the input so the click lands before blur closes the list.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => pick(node)}
            onMouseEnter={() => setIndex(position)}
            role="option"
          >
            <TypeDot type={node.type} />
            <span className="shrink-0 text-sm">{node.label}</span>
            <span className="truncate text-xs text-muted-foreground">
              {node.id}
            </span>
          </li>
        ))}
        {results.length === 0 && (
          <li className="px-2 py-1.5 text-sm text-muted-foreground">
            No file matches.
          </li>
        )}
      </ul>
    </div>
  );
}
