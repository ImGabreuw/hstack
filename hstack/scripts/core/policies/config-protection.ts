import { basename, resolve } from 'node:path';
import { targetPaths } from '../protocol/events.ts';
import type { PreToolUseEvent } from '../protocol/events.ts';
import { abstain } from '../protocol/results.ts';
import type { PolicyDecision } from '../protocol/results.ts';
const names = new Set([
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.json',
  '.eslintrc.yml',
  '.eslintrc.yaml',
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
  '.prettierrc',
  '.prettierrc.js',
  '.prettierrc.cjs',
  '.prettierrc.json',
  '.prettierrc.yml',
  '.prettierrc.yaml',
  'prettier.config.js',
  'prettier.config.cjs',
  'prettier.config.mjs',
  'biome.json',
  'biome.jsonc',
  '.biome.json',
  '.biome.jsonc',
  '.ruff.toml',
  'ruff.toml',
  '.shellcheckrc',
  '.stylelintrc',
  '.stylelintrc.json',
  '.stylelintrc.yml',
  '.stylelintrc.yaml',
  '.stylelintrc.js',
  '.stylelintrc.cjs',
  '.stylelintrc.mjs',
  'stylelint.config.js',
  'stylelint.config.cjs',
  'stylelint.config.mjs',
  'stylelint.config.ts',
  'stylelint.config.mts',
  'stylelint.config.cts',
  '.markdownlint.json',
  '.markdownlint.jsonc',
  '.markdownlint.yaml',
  '.markdownlint.yml',
  '.markdownlint.cjs',
  '.markdownlint.mjs',
  '.markdownlintrc',
  '.markdownlint-cli2.jsonc',
  '.markdownlint-cli2.yaml',
  '.markdownlint-cli2.cjs',
  '.markdownlint-cli2.mjs',
  '.eslintignore',
  '.prettierignore',
  '.stylelintignore',
  '.markdownlintignore',
]);
const patterns = [
  /^(eslint|prettier|stylelint|commitlint|oxlint)\.config(\.[A-Za-z0-9_-]+)*\.(js|mjs|cjs|ts|mts|cts)$/i,
  /^\.(eslintrc|prettierrc|stylelintrc|markdownlintrc)(\.[A-Za-z0-9_-]+)*\.(js|cjs|mjs|ts|mts|cts|json|jsonc|json5|yml|yaml|toml)$/i,
];
export function protectedName(name: string): boolean {
  return (
    names.has(name.toLowerCase()) ||
    patterns.some((pattern) => pattern.test(name))
  );
}
export function protectConfig(
  event: PreToolUseEvent,
  exists: (path: string) => boolean,
): PolicyDecision {
  for (const target of targetPaths(event.tool_input)) {
    const path = resolve(event.cwd, target);
    const name = basename(path);
    if (protectedName(name) && exists(path))
      return {
        kind: 'deny',
        reason:
          'BLOCKED: Modifying ' +
          name +
          ' is not allowed. Fix source code instead of weakening linter/formatter configuration.',
      };
  }
  return abstain;
}
