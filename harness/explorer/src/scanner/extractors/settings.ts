import { asRecord } from '../text.ts';
import { addHookRegistry } from './hooks.ts';
import type { Extractor } from './types.ts';

export const settingsExtractor: Extractor = {
  matches: (id) => id === 'settings.json' || id === 'hooks/hooks.json',
  extract({ id, source }, _node, { graph }) {
    let settings: unknown;
    try {
      settings = JSON.parse(source);
    } catch {
      return graph.report(id, 'Invalid JSON');
    }
    addHookRegistry(graph, id, asRecord(settings).hooks);
  },
};
