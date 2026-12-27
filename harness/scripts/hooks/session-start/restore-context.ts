import { recover } from '../../infrastructure/memory-service.ts';
import { runHook } from '../../infrastructure/hook-runtime.ts';
await runHook('restore-context', 'SessionStart', recover);
