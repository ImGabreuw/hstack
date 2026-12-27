import { protectConfig } from '../../core/policies/config-protection.ts';
import { existsOrUncertain } from '../../infrastructure/filesystem.ts';
import { runHook } from '../../infrastructure/hook-runtime.ts';
await runHook(
  'protect-quality-configuration',
  'PreToolUse',
  (event) => protectConfig(event, existsOrUncertain),
  { critical: true },
);
