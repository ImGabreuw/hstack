/** What the scanner reads and when it warns. Every limit lives here. */
export type ScanOptions = {
  /** Root-relative files and directories that are walked. */
  scope: readonly string[];
  /** Each child of this directory may hold a `memory/` folder with persistent notes. */
  memoryRoot: string;
  /** Basenames that are never entered or read. Hidden names are always skipped. */
  excluded: ReadonlySet<string>;
  extensions: ReadonlySet<string>;
  maxFileBytes: number;
  largeRuleTokens: number;
  allowExternalSymlinks: boolean;
};

export const defaultOptions: ScanOptions = {
  scope: [
    'CLAUDE.md',
    'settings.json',
    'hooks/hooks.json',
    'rules',
    'skills',
    'agents',
    'commands',
    'internal/scripts',
  ],
  memoryRoot: 'projects',
  excluded: new Set([
    'node_modules',
    '.git',
    'explorer',
    'app',
    'collector',
    'tests',
    'cache',
    'credentials',
    'history',
    'projects',
    'plugins',
    'metrics',
  ]),
  extensions: new Set([
    '.md',
    '.ts',
    '.tsx',
    '.json',
    '.yaml',
    '.yml',
    '.txt',
    '.sh',
  ]),
  maxFileBytes: 1024 * 1024,
  largeRuleTokens: 2000,
  allowExternalSymlinks: false,
};
