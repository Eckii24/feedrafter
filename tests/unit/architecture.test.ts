import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// Dependency rules of the feature-module layout (.ai/architecture-refactor-plan.md, docs/architecture.md "Code-Struktur"):
// kernel imports no module; a module reaches another module only through its index.ts facade,
// and only along the documented, cycle-free module order below.
const root = resolve('src');
const server = join(root, 'server');

/** Direct module dependencies, mirrored in docs/architecture.md. */
const moduleDependencies: Record<string, readonly string[]> = {
  catalog: [],
  content: ['catalog'],
  feeds: ['catalog', 'content'],
  preferences: [],
  summaries: ['catalog'],
  enrichment: ['catalog', 'content', 'preferences', 'summaries'],
  reader: [],
  'reading-list': ['reader', 'content'],
  outbox: ['reader', 'catalog', 'summaries'],
  system: ['catalog'],
};

/** Modules reachable from `module` along documented dependencies. */
function reachable(module: string, seen = new Set<string>()): Set<string> {
  for (const next of moduleDependencies[module] ?? []) if (!seen.has(next)) { seen.add(next); reachable(next, seen); }
  return seen;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name));
}

/** Specifiers of static imports/re-exports, dynamic imports and worker URLs. */
function importSpecifiers(source: string): string[] {
  const patterns = [/\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g, /\bimport\s*['"]([^'"]+)['"]/g, /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, /\bnew\s+URL\s*\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url/g];
  return patterns.flatMap(pattern => [...source.matchAll(pattern)].map(match => match[1]!));
}

/** Path below src/server split into segments, or undefined outside it. */
const serverPath = (file: string) => { const path = relative(server, file); return path.startsWith('..') ? undefined : path.split(sep); };

/** Why importing `target` (an absolute path) from `file` breaks a rule, or undefined when allowed. */
function violation(file: string, target: string): string | undefined {
  const from = serverPath(file); const to = serverPath(target);
  if (!from) return undefined;
  const shared = relative(join(root, 'shared'), target).split(sep)[0] !== '..';
  if (from[0] === 'kernel' && !(to?.[0] === 'kernel' || shared)) return 'kernel imports only kernel and src/shared';
  if (from[0] === 'modules') {
    if (!(from[1]! in moduleDependencies)) return `modules/${from[1]} is not a documented module`;
    if (!(to?.[0] === 'kernel' || to?.[0] === 'modules' || shared)) return 'modules do not import composition or web files';
  }
  if (to?.[0] !== 'modules' || (from[0] === 'modules' && from[1] === to[1])) return undefined;
  if (!(to.length === 3 && to[2] === 'index.js')) return `import modules/${to[1]} through modules/${to[1]}/index.js`;
  if (from[0] !== 'modules') return undefined;
  return moduleDependencies[from[1]!]!.includes(to[1]!) ? undefined : `modules/${from[1]} must not depend on modules/${to[1]} (module order)`;
}

describe('architecture import rules', () => {
  it('classifies kernel and cross-module imports', () => {
    const at = (path: string) => join(server, path);
    expect(violation(at('kernel/db/client.ts'), at('modules/reader/index.js'))).toBe('kernel imports only kernel and src/shared');
    expect(violation(at('kernel/db/client.ts'), at('worker.js'))).toBe('kernel imports only kernel and src/shared');
    expect(violation(at('kernel/db/schema/import.ts'), join(root, 'shared/summaries.js'))).toBeUndefined();
    expect(violation(at('kernel/http/plumbing.ts'), at('kernel/http/errors.js'))).toBeUndefined();
    expect(violation(at('modules/outbox/http/routes.ts'), at('modules/reader/index.js'))).toBeUndefined();
    expect(violation(at('modules/outbox/http/routes.ts'), at('modules/enrichment/index.js'))).toBe('modules/outbox must not depend on modules/enrichment (module order)');
    expect(violation(at('modules/reader/http/routes.ts'), at('http/app.js'))).toBe('modules do not import composition or web files');
    expect(violation(at('modules/outbox/http/routes.ts'), at('modules/reader/infra/reader-store.js'))).toMatch('through modules/reader/index.js');
    expect(violation(at('modules/reader/http/routes.ts'), at('modules/reader/infra/reader-store.js'))).toBeUndefined();
    expect(violation(at('modules/reader/index.ts'), at('kernel/db/client.js'))).toBeUndefined();
    expect(violation(at('modules/catalog/infra/catalog-store.ts'), at('modules/content/index.js'))).toBe('modules/catalog must not depend on modules/content (module order)');
    expect(violation(at('modules/preferences/http/routes.ts'), at('modules/reader/index.js'))).toBe('modules/preferences must not depend on modules/reader (module order)');
    expect(violation(at('modules/unknown/index.ts'), at('kernel/db/client.js'))).toBe('modules/unknown is not a documented module');
    expect(violation(at('serve.ts'), at('modules/reader/infra/reader-store.js'))).toMatch('through modules/reader/index.js');
    expect(violation(at('serve.ts'), at('modules/reader/index.js'))).toBeUndefined();
    expect(importSpecifiers("import type {\n  A,\n} from './a.js';\nexport { b } from \"../b.js\";\nimport './c.js';\nawait import('./d.js');\nnew URL('./e.js', import.meta.url);")).toEqual(['./a.js', '../b.js', './c.js', './d.js', './e.js']);
  });

  it('documents a cycle-free module order', () => {
    for (const module of Object.keys(moduleDependencies)) expect(reachable(module).has(module), module).toBe(false);
  });

  it('holds for src/server and src/web', () => {
    const files = [...sourceFiles(server), ...sourceFiles(join(root, 'web'))];
    expect(files.length).toBeGreaterThan(100);
    const problems = files.flatMap(file => importSpecifiers(readFileSync(file, 'utf8'))
      .filter(specifier => specifier.startsWith('.'))
      .map(specifier => ({ specifier, reason: violation(file, resolve(dirname(file), specifier)) }))
      .filter(item => item.reason)
      .map(item => `${relative(root, file)} -> ${item.specifier}: ${item.reason}`));
    expect(problems).toEqual([]);
  });
});
