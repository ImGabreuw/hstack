import { observe } from '../../infrastructure/memory-service.ts';
import { runHook } from '../../infrastructure/hook-runtime.ts';
await runHook('observe-intent', 'PreToolUse', observe);
