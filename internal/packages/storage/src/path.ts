import { join } from 'node:path';

export function stateDatabasePath(directory: string): string {
  return join(directory, 'state.sqlite');
}

export function telemetryDatabasePath(directory: string): string {
  return join(directory, 'telemetry.sqlite');
}
