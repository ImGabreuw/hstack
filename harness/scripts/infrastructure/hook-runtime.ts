import { config, type Settings } from '@harness/utils/config';
import { parseEvent } from '../core/protocol/events.ts';
import type { EventName, EventOf } from '../core/protocol/events.ts';
import { render } from '../core/protocol/results.ts';
import type { HookResult } from '../core/protocol/results.ts';
import { warn } from './logger.ts';
export async function readInput(
  limit: number,
  input: AsyncIterable<Buffer | string> = process.stdin,
  idleMs = 3000,
): Promise<unknown> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  const iterator = input[Symbol.asyncIterator]();
  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let item: IteratorResult<Buffer | string>;
      try {
        item =
          idleMs === 0
            ? await iterator.next()
            : await Promise.race([
                iterator.next(),
                new Promise<never>((_, reject) => {
                  timer = setTimeout(
                    () => reject(new Error('stdin idle timeout')),
                    idleMs,
                  );
                }),
              ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (item.done) break;
      const buf = Buffer.isBuffer(item.value)
        ? item.value
        : Buffer.from(item.value);
      bytes += buf.byteLength;
      if (bytes > limit) throw new Error('payload too large');
      chunks.push(buf);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch (error) {
    if (input === process.stdin) process.stdin.destroy();
    throw error;
  }
}
export async function runHook<N extends EventName>(
  id: string,
  eventName: N,
  handler: (
    event: EventOf<N>,
    settings: Settings,
  ) => HookResult | Promise<HookResult>,
  options: {
    critical?: boolean;
  } = {},
): Promise<void> {
  const settings = config();
  let raw: unknown;
  try {
    if (
      [
        process.env.CLAUDE_HOOK_INPUT_TRUNCATED,
        process.env.CLAUDE_HOOK_INPUT_TRUNCATED_UPSTREAM,
      ].some((value) => /^(1|true|yes)$/i.test(value ?? ''))
    )
      throw new Error('incomplete input');
    raw = await readInput(
      settings.maxInput,
      process.stdin,
      settings.inputIdleMs,
    );
    const event = parseEvent(raw, eventName);
    const result = render(eventName, await handler(event, settings));
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exitCode = result.code;
  } catch {
    warn(id, 'could not process hook input or execute handler');
    process.exitCode = options.critical ? 2 : 0;
  }
}
