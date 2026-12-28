import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { scan } from '../src/scanner/index.ts';

test('scanner identifies reciprocal links, path conditions and imports without executing code', () => {
  const root = mkdtempSync(join(tmpdir(), 'explorer-'));
  try {
    mkdirSync(join(root, 'rules'));
    mkdirSync(join(root, 'skills', 'foo'), { recursive: true });
    writeFileSync(join(root, 'CLAUDE.md'), '@rules/a.md\n');
    writeFileSync(
      join(root, 'rules', 'a.md'),
      '---\npaths: ["src/**/*.ts"]\n---\n[foo](../skills/foo/SKILL.md)',
    );
    writeFileSync(
      join(root, 'skills', 'foo', 'SKILL.md'),
      '[[a]]\n`[ignored](missing.md)`',
    );
    const graph = scan(root);
    expect(
      graph.edges.some(
        (e) => e.source === 'rules/a.md' && e.target === 'skills/foo/SKILL.md',
      ),
    ).toBe(true);
    expect(
      graph.edges.some(
        (e) => e.source === 'skills/foo/SKILL.md' && e.target === 'rules/a.md',
      ),
    ).toBe(true);
    expect(
      graph.edges.some(
        (e) => e.type === 'loads' && e.condition?.includes('src/**/*.ts'),
      ),
    ).toBe(true);
    expect(
      graph.edges.some(
        (e) => e.type === 'includes' && e.target === 'rules/a.md',
      ),
    ).toBe(true);
    expect(
      graph.diagnostics.every((d) => d.message.includes('Reference cycle')),
    ).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'explorer-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }

  return root;
}

test('scanner reports missing targets but not files that exist outside the scope', () => {
  const root = fixture({
    'rules/a.md': '[out](../docs/b.md)\n[gone](missing.md)',
    'docs/b.md': 'not scanned',
  });
  try {
    expect(scan(root).diagnostics).toEqual([
      { file: 'rules/a.md', message: 'Unresolved references: missing.md' },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scanner links hooks, dispatch calls and frontmatter behind a BOM', () => {
  const hooks = 'internal/scripts/hooks/stop';
  const root = fixture({
    'settings.json': JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ command: `bun ${hooks}/dispatch-stop.ts` }] }],
      },
    }),
    [`${hooks}/dispatch-stop.ts`]:
      "export const list = [{ matcher: 'Bash', run: (i) => handle(i) }];\nimport { handle } from './handle.ts';",
    [`${hooks}/handle.ts`]: 'export const handle = () => {};',
    'rules/bom.md': '\uFEFF---\npaths: ["src/**"]\n---\nbody',
  });
  try {
    const { edges } = scan(root);
    expect(edges.find((e) => e.type === 'triggers')?.target).toBe(
      `${hooks}/dispatch-stop.ts`,
    );
    expect(edges.find((e) => e.type === 'dispatches')).toMatchObject({
      target: `${hooks}/handle.ts`,
      condition: 'Bash',
    });
    expect(edges.find((e) => e.type === 'loads')?.condition).toContain(
      'src/**',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scanner reports oversized files and keeps the rest of the graph', () => {
  const root = fixture({ 'rules/big.md': 'x'.repeat(40), 'rules/ok.md': 'ok' });
  try {
    const graph = scan(root, { maxFileBytes: 10 });
    expect(graph.nodes.some((n) => n.id === 'rules/ok.md')).toBe(true);
    expect(graph.diagnostics).toEqual([
      { file: 'rules/big.md', message: 'Skipped: file exceeds the size limit' },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scanner reads project memory, links notes by name and bundles skill files', () => {
  const memory = 'projects/-home-a/memory';
  const root = fixture({
    [`${memory}/MEMORY.md`]: '- [Role](user_role.md)\n',
    [`${memory}/user_role.md`]: '---\nname: user-role\n---\n[[later]]',
    [`${memory}/other.md`]: '[[user-role]]',
    'projects/-home-a/session.jsonl.md': 'transcript',
    'skills/s/SKILL.md': 'body',
    'skills/s/reference.md': 'body',
  });
  try {
    const { nodes, edges, diagnostics } = scan(root);
    const pairs = edges.map((e) => `${e.source} ${e.type} ${e.target}`);
    expect(pairs).toContain(
      `${memory}/other.md references ${memory}/user_role.md`,
    );
    expect(pairs).toContain('skills/s/SKILL.md bundles skills/s/reference.md');
    expect(nodes.filter((n) => n.type === 'memory')).toHaveLength(4);
    expect(nodes.some((n) => n.id.endsWith('session.jsonl.md'))).toBe(false);
    expect(diagnostics).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
