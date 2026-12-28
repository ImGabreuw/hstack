import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PLUGIN = 'hstack@hstack';

function readJson(path: string): any {
  if (!existsSync(path)) throw new Error(`${path} does not exist`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

// Returns the directory of the installed copy. Installing and updating the plugin is the user's job;
// this only checks that the copy matches this checkout and is complete.
export function installedPluginRoot(
  claudeHome: string,
  version: string,
): string {
  const installed = readJson(
    join(claudeHome, 'plugins', 'installed_plugins.json'),
  );
  const entry = installed.plugins?.[PLUGIN]?.[0];
  if (!entry) throw new Error(`${PLUGIN} is not installed`);
  if (entry.version !== version) {
    throw new Error(
      `installed version is ${entry.version}, this checkout is ${version}. Run: claude plugin update ${PLUGIN}`,
    );
  }
  const settings = readJson(join(claudeHome, 'settings.json'));
  if (settings.enabledPlugins?.[PLUGIN] !== true) {
    throw new Error(`${PLUGIN} is installed but not enabled`);
  }
  for (const part of [
    'rules',
    join('internal', 'scripts', 'status-line', 'index.ts'),
  ]) {
    if (!existsSync(join(entry.installPath, part))) {
      throw new Error(`${entry.installPath} has no ${part}`);
    }
  }
  return entry.installPath;
}
