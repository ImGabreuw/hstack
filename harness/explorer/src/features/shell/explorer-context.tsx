'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import {
  useCollectorMonitor,
  type CollectorMonitor,
} from '../../hooks/use-collector-monitor.ts';

type ExplorerContextValue = {
  refreshKey: number;
  refresh: () => void;
  // Mounted once in the shell so collector alerts fire on every page, not only on Diagnostics.
  collector: CollectorMonitor;
};

const ExplorerContext = createContext<ExplorerContextValue | null>(null);

export function ExplorerProvider({ children }: { children: ReactNode }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const collector = useCollectorMonitor();

  return (
    <ExplorerContext
      value={{
        refreshKey,
        refresh: () => setRefreshKey((key) => key + 1),
        collector,
      }}
    >
      {children}
    </ExplorerContext>
  );
}

export function useExplorer(): ExplorerContextValue {
  const value = useContext(ExplorerContext);
  if (!value)
    throw new Error('useExplorer must be used inside ExplorerProvider');

  return value;
}
