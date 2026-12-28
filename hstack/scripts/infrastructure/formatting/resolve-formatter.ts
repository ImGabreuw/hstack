import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const projectRootCache = new Map();
const formatterCache = new Map();
const binCache = new Map();
const BIOME_CONFIGS = ['biome.json', 'biome.jsonc'];
const PRETTIER_CONFIGS = [
  '.prettierrc',
  '.prettierrc.json',
  '.prettierrc.js',
  '.prettierrc.ts',
  '.prettierrc.mjs',
  '.prettierrc.yml',
  '.prettierrc.yaml',
  '.prettierrc.toml',
  'prettier.config.js',
  'prettier.config.ts',
  'prettier.config.mjs',
  '.prettierrc.json5',
  '.prettierrc.ts',
  '.prettierrc.mts',
  '.prettierrc.cts',
  'prettier.config.ts',
  'prettier.config.mts',
  'prettier.config.cts',
];
const WIN_CMD_SHIMS: Record<string, any> = {
  npx: 'npx.cmd',
  pnpm: 'pnpm.cmd',
  yarn: 'yarn.cmd',
  bunx: 'bunx.cmd',
};
const FORMATTER_PACKAGES: Record<string, any> = {
  biome: { binName: 'biome', pkgName: '@biomejs/biome' },
  prettier: { binName: 'prettier', pkgName: 'prettier' },
};
function findProjectRoot(startDir: string) {
  if (projectRootCache.has(startDir)) return projectRootCache.get(startDir);
  const homeDir = os.homedir();
  let dir = startDir;
  let nearestPackage = null;
  while (dir !== path.dirname(dir)) {
    if (path.relative(homeDir, dir) === '') break;
    if (detectFormatter(dir)) {
      projectRootCache.set(startDir, dir);
      return dir;
    }
    if (
      nearestPackage === null &&
      fs.existsSync(path.join(dir, 'package.json'))
    )
      nearestPackage = dir;
    if (fs.existsSync(path.join(dir, '.git'))) break;
    dir = path.dirname(dir);
  }
  const fallback = nearestPackage || startDir;
  projectRootCache.set(startDir, fallback);
  return fallback;
}
function detectFormatter(projectRoot: string) {
  if (formatterCache.has(projectRoot)) return formatterCache.get(projectRoot);
  for (const cfg of BIOME_CONFIGS) {
    if (fs.existsSync(path.join(projectRoot, cfg))) {
      formatterCache.set(projectRoot, 'biome');
      return 'biome';
    }
  }
  try {
    const pkgPath = path.join(projectRoot, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if ('prettier' in pkg) {
        formatterCache.set(projectRoot, 'prettier');
        return 'prettier';
      }
    }
  } catch {}
  for (const cfg of PRETTIER_CONFIGS) {
    if (fs.existsSync(path.join(projectRoot, cfg))) {
      formatterCache.set(projectRoot, 'prettier');
      return 'prettier';
    }
  }
  formatterCache.set(projectRoot, null);
  return null;
}
function getRunnerFromPackageManager(projectRoot: any) {
  const isWin = process.platform === 'win32';
  const { getPackageManager } =
    require('./package-manager.ts') as typeof import('./package-manager.ts');
  const pm = getPackageManager({ projectDir: projectRoot });
  const execCmd = pm?.config?.execCmd || 'npx';
  const [rawBin = 'npx', ...prefix] = execCmd.split(/\s+/).filter(Boolean);
  const bin = isWin ? WIN_CMD_SHIMS[rawBin] || rawBin : rawBin;
  return { bin, prefix };
}
function resolveFormatterBin(projectRoot: string, formatter: string) {
  const cacheKey = `${projectRoot}:${formatter}`;
  if (binCache.has(cacheKey)) return binCache.get(cacheKey);
  const pkg = FORMATTER_PACKAGES[formatter];
  if (!pkg) {
    binCache.set(cacheKey, null);
    return null;
  }
  const isWin = process.platform === 'win32';
  const localBin = path.join(
    projectRoot,
    'node_modules',
    '.bin',
    isWin ? `${pkg.binName}.cmd` : pkg.binName,
  );
  if (fs.existsSync(localBin)) {
    const result = { bin: localBin, prefix: [] };
    binCache.set(cacheKey, result);
    return result;
  }
  const runner = getRunnerFromPackageManager(projectRoot);
  const result = { bin: runner.bin, prefix: [...runner.prefix, pkg.pkgName] };
  binCache.set(cacheKey, result);
  return result;
}
function clearCaches() {
  projectRootCache.clear();
  formatterCache.clear();
  binCache.clear();
}
export { findProjectRoot, detectFormatter, resolveFormatterBin, clearCaches };
