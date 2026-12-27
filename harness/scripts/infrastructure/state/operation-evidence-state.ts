import type { DeniedCall } from '../../core/context/scan-current-turn.ts';
export interface EvidenceEntry extends DeniedCall {
  at: number;
  first?: string;
  ordinal?: number;
}
export interface EvidenceState {
  checked?: string[];
  last_active?: number;
  fact_force_denials?: number;
  fact_force_credited?: number;
  cap_allows?: number;
  trivial_allows?: number;
  routine_readonly_passes?: number;
  sibling_allows?: number;
  dir_gates?: Record<string, EvidenceEntry>;
  batch_locks?: Record<string, EvidenceEntry>;
  [key: string]: any;
}
function toCount(value: number) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}
function getDenialCount(state: EvidenceState) {
  return toCount(state && state.fact_force_denials!);
}
function getCreditedCount(state: EvidenceState) {
  return toCount(state && state.fact_force_credited!);
}
function getCapAllowCount(state: EvidenceState) {
  return toCount(state && state.cap_allows!);
}
function getTrivialAllowCount(state: EvidenceState) {
  return toCount(state && state.trivial_allows!);
}
function getRoutineReadonlyPassCount(state: EvidenceState) {
  return toCount(state && state.routine_readonly_passes!);
}
const MAX_DIR_GATES = 50;
const DIR_GATE_KEY_SEPARATOR = '\u0000';
const UNSAFE_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function isPlainObject(value: any) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function isSafeKey(key: string) {
  return typeof key === 'string' && key !== '' && !UNSAFE_MAP_KEYS.has(key);
}
function nullMap(entries: any[][]) {
  const map = Object.create(null);
  for (const [key, value] of entries) map[key] = value;
  return map;
}
function withEntry(
  map: ArrayLike<unknown> | { [s: string]: unknown },
  key: string,
  value: {
    batch?: any;
    call?: any;
    seen?: any;
    turn: any;
    at: number;
    first: any;
    ordinal: number;
  },
) {
  return nullMap([...Object.entries(map), [key, value]]);
}
function getClassCounts(state: EvidenceState, field: string) {
  const raw = state && state[field];
  if (!isPlainObject(raw)) return nullMap([]);
  const entries = Object.keys(raw)
    .filter(
      (cls) =>
        isSafeKey(cls) && typeof raw[cls] === 'number' && toCount(raw[cls]) > 0,
    )
    .map((cls) => [cls, toCount(raw[cls])]);
  return nullMap(entries);
}
function mergeClassCounts(
  a: ArrayLike<unknown> | { [s: string]: unknown },
  b: ArrayLike<unknown> | { [s: string]: unknown },
) {
  const merged = nullMap(Object.entries(a));
  for (const [cls, n] of Object.entries(b)) {
    merged[cls] = Math.max(
      Object.hasOwn(merged, cls) ? merged[cls] : 0,
      n as unknown as number,
    );
  }
  return merged;
}
function incrementClassCount(counts: object, cls: string) {
  if (!isSafeKey(cls)) return counts;
  return withEntry(
    counts as unknown as ArrayLike<unknown> | { [s: string]: unknown },
    cls,
    (Object.hasOwn(counts, cls) ? (counts as Record<string, any>)[cls] : 0) + 1,
  );
}
function getSiblingAllowCount(state: EvidenceState) {
  return toCount(state && state.sibling_allows!);
}
function dirGateKey(cls: string, dir: any) {
  return `${cls}${DIR_GATE_KEY_SEPARATOR}${dir}`;
}
function isDirGateKey(key: string) {
  if (!isSafeKey(key)) return false;
  const at = key.indexOf(DIR_GATE_KEY_SEPARATOR);
  return (
    at > 0 &&
    at < key.length - 1 &&
    (
      require('../../core/policies/evidence/classify-operation-target.ts') as typeof import('../../core/policies/evidence/classify-operation-target.ts')
    ).COLLAPSIBLE_CLASSES.has(key.slice(0, at))
  );
}
const MAX_CALL_ID_CHARS = 128;
function isCallId(value: string) {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value.length <= MAX_CALL_ID_CHARS
  );
}
function isDeniedCall(denied: DeniedCall | null) {
  return (
    isPlainObject(denied) &&
    isCallId(denied!.call!) &&
    (isCallId(denied!.turn!) ||
      (denied!.turn === null && isCallId(denied!.batch!))) &&
    (denied!.seen === null || isCallId(denied!.seen!)) &&
    (denied!.batch === undefined || isCallId(denied!.batch))
  );
}
function deniedCallFields(entry: EvidenceEntry) {
  if (!isCallId(entry.call!)) return {};
  return {
    call: entry.call,
    seen: isCallId(entry.seen!) ? entry.seen : null,
    ...(isCallId(entry.batch!) ? { batch: entry.batch } : {}),
    ...(entry.inference_ended === true ? { inference_ended: true } : {}),
  };
}
function isDirGateEntry(entry: EvidenceEntry) {
  return (
    isPlainObject(entry) &&
    typeof entry.at === 'number' &&
    Number.isFinite(entry.at) &&
    typeof entry.first === 'string' &&
    (entry.turn === null ||
      entry.turn === undefined ||
      typeof entry.turn === 'string')
  );
}
function getDirGates(state: EvidenceState) {
  const raw = state && state.dir_gates;
  if (!isPlainObject(raw)) return nullMap([]);
  const entries = Object.keys(raw!)
    .filter((key) => isDirGateKey(key) && isDirGateEntry(raw![key]!))
    .map((key) => {
      const entry = raw![key];
      return [
        key,
        {
          turn: entry!.turn || null,
          at: entry!.at,
          first: entry!.first,
          ordinal: toCount(entry!.ordinal!),
          ...deniedCallFields(entry!),
        },
      ];
    });
  return nullMap(entries);
}
function mergeDeniedEntry(older: any, newer: any) {
  if (!older) return newer;
  const winner = newer.at >= older.at ? newer : older;
  const sameDenial =
    older.call &&
    older.call === newer.call &&
    older.turn === newer.turn &&
    older.at === newer.at;
  if (!sameDenial) return winner;
  const batch = winner.batch || older.batch || newer.batch;
  return {
    ...winner,
    ...(batch ? { batch } : {}),
    ...(older.inference_ended === true || newer.inference_ended === true
      ? { inference_ended: true }
      : {}),
  };
}
function mergeDirGates(older: any, newer: any) {
  const merged = nullMap(Object.entries(older));
  for (const [key, entry] of Object.entries(newer)) {
    merged[key] = mergeDeniedEntry(merged[key], entry);
  }
  return merged;
}
function capDirGates(gates: ArrayLike<unknown> | { [s: string]: unknown }) {
  const entries = Object.entries(gates);
  if (entries.length <= MAX_DIR_GATES) return gates;
  return nullMap(
    entries
      .sort((a, b) => (b[1] as { at: any }).at - (a[1] as { at: any }).at)
      .slice(0, MAX_DIR_GATES),
  );
}
const MAX_BATCH_LOCKS = 50;
function isBatchLockEntry(entry: EvidenceEntry) {
  return (
    isPlainObject(entry) &&
    isCallId(entry.call!) &&
    (isCallId(entry.turn!) ||
      (entry.turn === null && isCallId(entry.batch!))) &&
    typeof entry.at === 'number' &&
    Number.isFinite(entry.at)
  );
}
function getBatchLocks(state: EvidenceState) {
  const raw = state && state.batch_locks;
  if (!isPlainObject(raw)) return nullMap([]);
  const entries = Object.keys(raw!)
    .filter((key) => isSafeKey(key) && isBatchLockEntry(raw![key]!))
    .map((key) => [
      key,
      {
        ...deniedCallFields(raw![key]!),
        turn: raw![key]!.turn,
        at: raw![key]!.at,
      },
    ]);
  return nullMap(entries);
}
function mergeBatchLocks(older: any, newer: any) {
  const merged = nullMap(Object.entries(older));
  for (const [key, entry] of Object.entries(newer)) {
    merged[key] = mergeDeniedEntry(merged[key], entry);
  }
  return merged;
}
function capBatchLocks(locks: ArrayLike<unknown> | { [s: string]: unknown }) {
  const entries = Object.entries(locks);
  if (entries.length <= MAX_BATCH_LOCKS) return locks;
  return nullMap(
    entries
      .sort((a, b) => (b[1] as { at: any }).at - (a[1] as { at: any }).at)
      .slice(0, MAX_BATCH_LOCKS),
  );
}
export {
  getDenialCount,
  getCreditedCount,
  getCapAllowCount,
  getTrivialAllowCount,
  getRoutineReadonlyPassCount,
  getSiblingAllowCount,
  getClassCounts,
  mergeClassCounts,
  incrementClassCount,
  withEntry,
  dirGateKey,
  getDirGates,
  mergeDirGates,
  capDirGates,
  isDeniedCall,
  getBatchLocks,
  mergeBatchLocks,
  capBatchLocks,
};
