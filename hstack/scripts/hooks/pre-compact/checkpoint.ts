import { checkpoint } from '../../infrastructure/memory-service.ts';
import { runHook } from '../../infrastructure/hook-runtime.ts';
await runHook('pre-compact', 'PreCompact', checkpoint);
