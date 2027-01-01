import { readFileSync } from 'node:fs';
// telemetry.sql is a copy of docs/schema.sql. A test keeps them identical.
// Runtime adds IF NOT EXISTS, so the schema applies again on every open.
const telemetrySql = readFileSync(
  new URL('./telemetry.sql', import.meta.url),
  'utf8',
);
export const telemetryDdl = telemetrySql.replace(
  /^CREATE (TABLE|INDEX|VIEW) /gm,
  'CREATE $1 IF NOT EXISTS ',
);
