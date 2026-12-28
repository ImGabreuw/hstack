import fs from 'node:fs';
import path from 'node:path';
import {
  isGitRepo,
  getGitModifiedFiles,
  readFile,
  log,
  runCommand,
} from '../../infrastructure/utils.ts';
const EXCLUDED_PATTERNS = [
  /\.test\.[jt]sx?$/,
  /\.spec\.[jt]sx?$/,
  /\.config\.[jt]s$/,
  /(^|\/)scripts\//,
  /__tests__\//,
  /__mocks__\//,
];
function sessionGitOptions() {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.toUpperCase().startsWith('GIT_')) delete env[name];
  }
  return { env };
}
function run() {
  const warnings = [];
  try {
    const gitOptions = sessionGitOptions();
    if (!isGitRepo(gitOptions)) {
      return;
    }
    const root = runCommand('git rev-parse --show-toplevel', gitOptions).output;
    const files = getGitModifiedFiles(['\\.tsx?$', '\\.jsx?$'], gitOptions)
      .filter((f: any) => fs.existsSync(path.join(root, f)))
      .filter(
        (f: any) => !EXCLUDED_PATTERNS.some((pattern) => pattern.test(f)),
      );
    let hasConsole = false;
    for (const file of files) {
      const content = readFile(path.join(root, file));
      if (content && content.includes('console.log')) {
        warnings.push(`[Hook] WARNING: console.log found in ${file}`);
        hasConsole = true;
      }
    }
    if (hasConsole) {
      warnings.push('[Hook] Remove console.log statements before committing');
    }
  } catch (err) {
    log(
      `[Hook] audit-debug-logging error: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (warnings.length) {
    warnings.forEach(log);
    return JSON.stringify({ systemMessage: warnings.join('\n') });
  }
}
if (import.meta.main) {
  (
    require('../../infrastructure/hook-input.ts') as typeof import('../../infrastructure/hook-input.ts')
  ).runHandlerCli(run);
}
