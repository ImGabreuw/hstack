import os from 'node:os';
import path from 'node:path';
export function resolveClaudeHome() {
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const configured = (process.env.CLAUDE_CONFIG_DIR || '').trim();
  if (!configured) return path.join(home, '.claude');
  if (configured === '~') return path.resolve(home);
  if (/^~[/\\]/.test(configured))
    return path.resolve(home, configured.slice(2));
  return path.resolve(configured);
}
