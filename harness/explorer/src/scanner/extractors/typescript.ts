import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';
import type { ExtractContext, Extractor } from './types.ts';

function visit(node: ts.Node, onNode: (node: ts.Node) => void): void {
  onNode(node);
  ts.forEachChild(node, (child) => visit(child, onNode));
}

function relativeSpecifier(node: ts.Node): string | undefined {
  let specifier: ts.Node | undefined;
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    specifier = node.moduleSpecifier;
  else if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword
  )
    specifier = node.arguments[0];

  if (!specifier || !ts.isStringLiteral(specifier)) return undefined;

  return specifier.text.startsWith('.') ? specifier.text : undefined;
}

/** Local names bound by relative named imports, mapped to their module. */
function namedImports(source: ts.SourceFile): Map<string, string> {
  const imports = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;

    const module = relativeSpecifier(statement);
    const bindings = statement.importClause?.namedBindings;
    if (!module || !bindings || !ts.isNamedImports(bindings)) continue;

    for (const element of bindings.elements)
      imports.set(element.name.text, module);
  }

  return imports;
}

/** Imported functions that an object literal's `run` member calls. */
function calledByRun(
  object: ts.ObjectLiteralExpression,
  source: ts.SourceFile,
  imports: ReadonlyMap<string, string>,
): Set<string> {
  const run = object.properties.find(
    (property) =>
      (ts.isPropertyAssignment(property) || ts.isMethodDeclaration(property)) &&
      property.name.getText(source) === 'run',
  );
  const calls = new Set<string>();
  if (!run) return calls;

  const body = ts.isPropertyAssignment(run) ? run.initializer : run;
  if (ts.isIdentifier(body)) {
    if (imports.has(body.text)) calls.add(body.text);
    return calls;
  }
  visit(body, (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      imports.has(node.expression.text)
    )
      calls.add(node.expression.text);
  });

  return calls;
}

function matcherOf(
  object: ts.ObjectLiteralExpression,
  source: ts.SourceFile,
): string | undefined {
  for (const property of object.properties)
    if (
      ts.isPropertyAssignment(property) &&
      property.name.getText(source) === 'matcher' &&
      ts.isStringLiteral(property.initializer)
    )
      return property.initializer.text;

  return undefined;
}

function addDispatches(
  id: string,
  object: ts.ObjectLiteralExpression,
  source: ts.SourceFile,
  imports: ReadonlyMap<string, string>,
  line: number,
  { root, graph }: ExtractContext,
) {
  for (const call of calledByRun(object, source, imports)) {
    const module = imports.get(call)!;
    const target = relative(root, resolve(root, dirname(id), module));
    if (graph.node(target))
      graph.addEdge({
        source: id,
        target,
        type: 'dispatches',
        condition: matcherOf(object, source),
        line,
      });
  }
}

export const typescriptExtractor: Extractor = {
  matches: (id) => /\.tsx?$/.test(id),
  extract({ id, source }, node, context) {
    const ast = ts.createSourceFile(id, source, ts.ScriptTarget.Latest, true);
    const imports = namedImports(ast);
    visit(ast, (child) => {
      const line =
        ast.getLineAndCharacterOfPosition(child.getStart(ast)).line + 1;
      const module = relativeSpecifier(child);
      if (module)
        context.link({ from: id, raw: module, type: 'imports', line });
      if (node.type === 'dispatcher' && ts.isObjectLiteralExpression(child))
        addDispatches(id, child, ast, imports, line, context);
    });
  },
};
