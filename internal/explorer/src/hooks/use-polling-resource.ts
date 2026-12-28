'use client';

import { useEffect, useState } from 'react';

export type ResourceState<T> =
  | { status: 'loading' }
  | { status: 'refreshing'; data: T }
  | { status: 'ready'; data: T }
  | { status: 'stale'; data: T; message: string }
  | { status: 'error'; message: string };

export function resourceData<T>(resource: ResourceState<T>): T | null {
  if ('data' in resource) return resource.data;

  return null;
}

export function resourceMessage<T>(resource: ResourceState<T>): string | null {
  if (resource.status === 'error' || resource.status === 'stale') {
    return resource.message;
  }

  return null;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;

  return fallback;
}

export function usePollingResource<T>(
  url: string,
  intervalMs: number,
  parse: (value: unknown) => T,
  refreshKey: number,
  unavailableMessage: string,
): ResourceState<T> {
  const [resource, setResource] = useState<ResourceState<T>>({
    status: 'loading',
  });

  useEffect(() => {
    let active = true;
    let controller: AbortController | null = null;

    async function update() {
      controller?.abort();
      const currentController = new AbortController();
      controller = currentController;

      setResource((previous) => {
        const data = resourceData(previous);
        if (data === null) return { status: 'loading' };

        return { status: 'refreshing', data };
      });

      try {
        const response = await fetch(url, { signal: currentController.signal });
        if (!response.ok) throw new Error(unavailableMessage);

        const payload: unknown = await response.json();
        if (active) setResource({ status: 'ready', data: parse(payload) });
      } catch (error) {
        if (!active || isAbortError(error)) return;

        setResource((previous) => {
          const data = resourceData(previous);
          if (data !== null) {
            return {
              status: 'stale',
              data,
              message: errorMessage(error, unavailableMessage),
            };
          }

          return {
            status: 'error',
            message: errorMessage(error, unavailableMessage),
          };
        });
      }
    }

    void update();
    const timer = setInterval(() => void update(), intervalMs);

    return () => {
      active = false;
      controller?.abort();
      clearInterval(timer);
    };
  }, [intervalMs, parse, refreshKey, unavailableMessage, url]);

  return resource;
}
