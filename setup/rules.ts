import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';

// Plugins cannot ship rules, so ~/.claude/rules/hstack links to the rules of the installed copy.
export function linkRules(pluginRoot: string, claudeHome: string): void {
  const target = join(pluginRoot, 'rules');
  const link = join(claudeHome, 'rules', 'hstack');
  mkdirSync(join(claudeHome, 'rules'), { recursive: true });

  const found = lstatSync(link, { throwIfNoEntry: false });
  if (found && !found.isSymbolicLink()) {
    throw new Error(
      `${link} is not a link. Move it aside and run setup again.`,
    );
  }
  // A link left by an older version or another checkout points somewhere else.
  if (found && readlinkSync(link) !== target) rmSync(link);
  if (!lstatSync(link, { throwIfNoEntry: false })) symlinkSync(target, link);

  if (readlinkSync(link) !== target) {
    throw new Error(`${link} does not point to ${target}`);
  }
  if (readdirSync(target).length === 0)
    throw new Error(`${target} has no rules`);
}
