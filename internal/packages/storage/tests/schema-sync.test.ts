import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// docs/schema.sql is the spec. The runtime copy must match it byte for byte.
test('the runtime schema is the documented schema', () => {
  const documented = readFileSync(
    join(import.meta.dir, '..', '..', '..', '..', 'docs', 'schema.sql'),
    'utf8',
  );
  const runtime = readFileSync(
    join(import.meta.dir, '..', 'src', 'telemetry.sql'),
    'utf8',
  );
  expect(runtime).toBe(documented);
});
