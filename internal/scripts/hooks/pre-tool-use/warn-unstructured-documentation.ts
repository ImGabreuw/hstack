import { warnDocumentation } from '../../core/policies/doc-warning.ts';
import { runHook } from '../../infrastructure/hook-runtime.ts';
await runHook(
  'warn-unstructured-documentation',
  'PreToolUse',
  warnDocumentation,
);
