const localHosts = new Set(['127.0.0.1', 'localhost']);

export function isLocalRequest(request: Request): boolean {
  return localHosts.has(new URL(request.url).hostname);
}
