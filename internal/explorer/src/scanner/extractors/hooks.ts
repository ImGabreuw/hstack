import { basename } from 'node:path';
import type { GraphBuilder } from '../builder.ts';
import { asArray, asRecord, hash } from '../text.ts';

function hookCondition(
  group: Record<string, unknown>,
  hook: Record<string, unknown>,
): string | undefined {
  const parts = [
    group.matcher,
    hook.if,
    hook.async ? 'async' : null,
    hook.timeout ? `timeout ${hook.timeout}s` : null,
  ];

  return parts.filter(Boolean).join(' · ') || undefined;
}

function handlerNode(graph: GraphBuilder, hook: Record<string, unknown>) {
  const command = typeof hook.command === 'string' ? hook.command : '';
  const script = command.match(/internal\/scripts\/[^"'\s]+\.ts/)?.[0];
  if (script && graph.node(script)) return script;

  return graph.addVirtualNode(
    'hook:' + hash(command || JSON.stringify(hook)).slice(0, 16),
    script ? basename(script) : String(hook.type ?? 'hook'),
    'external',
  );
}

/** Links `owner` to events and events to handlers. Shared by settings and frontmatter. */
export function addHookRegistry(
  graph: GraphBuilder,
  owner: string,
  registry: unknown,
  condition?: string,
): void {
  for (const [event, groups] of Object.entries(asRecord(registry))) {
    const eventId = graph.addVirtualNode('event:' + event, event, 'event');
    graph.addEdge({
      source: owner,
      target: eventId,
      type: 'registers',
      condition,
    });
    for (const group of asArray(groups).map(asRecord)) {
      for (const hook of asArray(group.hooks).map(asRecord)) {
        graph.addEdge({
          source: eventId,
          target: handlerNode(graph, hook),
          type: 'triggers',
          condition: hookCondition(group, hook),
          evidence: owner,
        });
      }
    }
  }
}
