import type { ReactNode } from 'react';
import { CopyField } from '../../components/copy-field.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import {
  byEdgeType,
  mostConnected,
  relationsOf,
  type Relation,
} from '../../lib/graph-model.ts';
import type { Graph, GraphNode } from '../../lib/graph-types.ts';
import { fmt } from '../../types.ts';
import { TypeDot } from './node-styles.tsx';

type Props = {
  graph: Graph;
  selected: string | null;
  observations: ReadonlyMap<string, number>;
  onOpen: (node: GraphNode) => void;
  onFocus: (id: string) => void;
  onClose: () => void;
};

function Heading({ children }: { children: ReactNode }) {
  return (
    <h4 className="mb-1 mt-5 text-xs font-semibold uppercase text-muted-foreground">
      {children}
    </h4>
  );
}

function NodeLink({
  node,
  children,
  onOpen,
}: {
  node: GraphNode;
  children?: ReactNode;
  onOpen: (node: GraphNode) => void;
}) {
  return (
    <button
      className="flex w-full items-center gap-2 rounded-sm px-1.5 py-1 text-left text-sm outline-ring hover:bg-muted focus-visible:outline-2"
      onClick={() => onOpen(node)}
      title={node.id}
      type="button"
    >
      <TypeDot type={node.type} />
      <span className="truncate">{node.label}</span>
      {children && (
        <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">
          {children}
        </span>
      )}
    </button>
  );
}

function Relations({
  title,
  relations,
  nodes,
  onOpen,
}: {
  title: string;
  relations: Relation[];
  nodes: ReadonlyMap<string, GraphNode>;
  onOpen: (node: GraphNode) => void;
}) {
  if (relations.length === 0) return null;

  return (
    <>
      <Heading>
        {title} ({relations.length})
      </Heading>
      {byEdgeType(relations).map(([type, group]) => (
        <div key={type}>
          <p className="mt-2 px-1.5 text-xs text-muted-foreground">{type}</p>
          <ul>
            {group.map(({ edge, other, lines }) => {
              const node = nodes.get(other);
              if (!node) return null;

              return (
                <li key={edge.id}>
                  <NodeLink node={node} onOpen={onOpen}>
                    {lines.length > 0 &&
                      `${lines.length > 1 ? 'lines' : 'line'} ${lines.join(', ')}`}
                  </NodeLink>
                  {edge.condition && (
                    <p className="wrap-break-word pl-5.5 text-xs text-muted-foreground">
                      {edge.condition}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </>
  );
}

function Findings({ messages }: { messages: string[] }) {
  if (messages.length === 0) return null;

  return (
    <ul className="mt-3 flex flex-col gap-1">
      {messages.map((message) => (
        <li
          className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs"
          key={message}
        >
          <Icon className="size-3.5 shrink-0 text-amber-600" name="alert" />
          <span className="wrap-break-word min-w-0">{message}</span>
        </li>
      ))}
    </ul>
  );
}

function Overview({ graph, onOpen }: Pick<Props, 'graph' | 'onOpen'>) {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));

  return (
    <>
      <h3 className="font-semibold">Overview</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        {fmt(graph.nodes.length)} files and components,{' '}
        {fmt(graph.edges.length)} relations.
      </p>
      <Heading>Most connected</Heading>
      {mostConnected(graph).map(({ node, count }) => (
        <NodeLink key={node.id} node={node} onOpen={onOpen}>
          {count}
        </NodeLink>
      ))}
      {graph.diagnostics.length > 0 && (
        <>
          <Heading>Findings ({graph.diagnostics.length})</Heading>
          {graph.diagnostics.map((d, i) => {
            // Skipped files (oversized, unreadable, symlinks) have no node.
            // Show their message as text so it stays visible.
            const node = byId.get(d.file);
            return node ? (
              <NodeLink key={i} node={node} onOpen={onOpen} />
            ) : (
              <p className="px-1.5 py-1 text-xs" key={i}>
                <span className="block break-all text-muted-foreground">
                  {d.file}
                </span>
                {d.message}
              </p>
            );
          })}
        </>
      )}
    </>
  );
}

function NodeDetails({ node, ...props }: Props & { node: GraphNode }) {
  const { graph, observations, onOpen, onFocus } = props;
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const { outgoing, incoming } = relationsOf(graph, new Set([node.id]));
  const findings = graph.diagnostics
    .filter((d) => d.file === node.id)
    .map((d) => d.message);
  const metadata = Object.entries(node.metadata ?? {});

  return (
    <>
      <p className="flex items-center gap-2 text-xs uppercase text-muted-foreground">
        <TypeDot type={node.type} />
        {node.type}
      </p>
      <h3 className="wrap-break-word mt-1 text-lg font-semibold">
        {node.label}
      </h3>
      <Button
        className="mt-2"
        onClick={() => onFocus(node.id)}
        size="sm"
        type="button"
        variant="outline"
      >
        <Icon name="focus" />
        Open local graph
      </Button>
      {node.bytes !== undefined && (
        <div className="mt-3">
          <CopyField key={node.id} label="Path" value={node.id} />
        </div>
      )}
      {node.id.startsWith('missing:') && (
        <p className="mt-3 text-sm text-muted-foreground">
          Linked from a memory note but not written yet.
        </p>
      )}
      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm [&_dt]:text-xs [&_dt]:text-muted-foreground">
        <div>
          <dt>Tokens</dt>
          <dd className="tabular-nums">
            {node.tokens === undefined ? '—' : `~${fmt(node.tokens)}`}
          </dd>
        </div>
        <div>
          <dt>Observations</dt>
          <dd className="tabular-nums">
            {fmt(observations.get(node.id) ?? 0)}
          </dd>
        </div>
      </dl>
      <Findings messages={findings} />
      {metadata.length > 0 && (
        <>
          <Heading>Frontmatter</Heading>
          <dl className="text-xs">
            {metadata.map(([key, value]) => (
              <div className="mb-1.5" key={key}>
                <dt className="font-medium">{key}</dt>
                <dd className="wrap-break-word text-muted-foreground">
                  {typeof value === 'string' ? value : JSON.stringify(value)}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <Relations
        nodes={nodes}
        onOpen={onOpen}
        relations={outgoing}
        title="Uses"
      />
      <Relations
        nodes={nodes}
        onOpen={onOpen}
        relations={incoming}
        title="Used by"
      />
      {outgoing.length + incoming.length === 0 && (
        <p className="mt-4 text-sm text-muted-foreground">
          No relations found.
        </p>
      )}
    </>
  );
}

export function GraphInspector(props: Props) {
  const { graph, selected, onOpen, onClose } = props;
  const node = graph.nodes.find((candidate) => candidate.id === selected);

  return (
    <aside
      aria-label="Graph inspector"
      className="absolute inset-x-0 bottom-0 z-10 max-h-1/2 overflow-auto border-t border-border bg-card/95 p-4 md:inset-y-0 md:left-auto md:max-h-none md:w-85 md:border-l md:border-t-0"
    >
      <Button
        aria-label="Close details"
        className="absolute right-2 top-2"
        onClick={onClose}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <Icon name="close" />
      </Button>
      {node ? (
        <NodeDetails {...props} node={node} />
      ) : (
        <Overview graph={graph} onOpen={onOpen} />
      )}
    </aside>
  );
}
