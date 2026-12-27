import { join } from 'node:path';
const harnessRoot = join(import.meta.dir, '../..');
const root = join(harnessRoot, '..');
const input = Buffer.from(
  JSON.stringify({
    hook_event_name: 'PreToolUse',
    cwd: root,
    session_id: 'bench',
    tool_name: 'Edit',
    tool_input: { file_path: 'ordinary.ts' },
  }),
);
const legacy = process.argv[2];
const typed = join(
  harnessRoot,
  'scripts/hooks/pre-tool-use/protect-quality-configuration.ts',
);
const candidates = [
  ...(legacy
    ? [
        { name: 'Node legacy', cmd: ['node', legacy] },
        { name: 'Bun legacy', cmd: [process.execPath, legacy] },
      ]
    : []),
  { name: 'Bun TypeScript', cmd: [process.execPath, typed] },
];
const durations = candidates.map(() => [] as number[]);
for (let i = 0; i < 63; i++) {
  for (let j = 0; j < candidates.length; j++) {
    const idx = (i + j) % candidates.length;
    const start = performance.now();
    const result = Bun.spawnSync(candidates[idx]!.cmd, {
      stdin: input,
      stdout: 'ignore',
      stderr: 'pipe',
    });
    if (result.exitCode !== 0)
      throw new Error('benchmark command failed: ' + candidates[idx]!.name);
    if (i >= 3) durations[idx]!.push(performance.now() - start);
  }
}
for (let i = 0; i < candidates.length; i++) {
  const values = durations[i]!.sort((a, b) => a - b);
  const p50 = (values[29]! + values[30]!) / 2;
  console.log(
    candidates[i]!.name +
      ': P50 ' +
      p50.toFixed(2) +
      ' ms; P95 ' +
      values[56]!.toFixed(2) +
      ' ms',
  );
}
