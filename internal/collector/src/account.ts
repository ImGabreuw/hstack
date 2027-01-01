import { list, obj, str } from '@hstack/utils/telemetry';

// Claude Code exports account identity as user.*, organization.* and account keys, in OTLP and in transcript lines. These never reach storage.
const accountKey = /organization|account|email|^user[._]/i;

export function dropAccountAttributes(attributes: unknown): unknown[] {
  return list(attributes).filter((entry) => {
    const key = str(obj(entry).key);
    return key !== null && !accountKey.test(key);
  });
}

// Transcript lines repeat account keys at any depth, for example inside attachment.organizationUuid.
export function dropAccountKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropAccountKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !accountKey.test(key))
      .map(([key, child]) => [key, dropAccountKeys(child)]),
  );
}
