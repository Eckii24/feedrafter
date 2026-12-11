import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// Dependency rules of the feature-module layout (.ai/architecture-refactor-plan.md):
// kernel imports no module; a module reaches another module only through its index.ts facade.
const root = resolve('src');
const server = join(root, 'server');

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
  if (!from || !to || to[0] !== 'modules') return undefined;
  if (from[0] === 'kernel') return 'kernel must not import a module';
  if (from[0] !== 'modules' || from[1] === to[1]) return undefined;
  return to.length === 3 && to[2] === 'index.js' ? undefined : `modules/${from[1]} must import modules/${to[1]} through modules/${to[1]}/index.js`;
}

describe('architecture import rules', () => {
  it('classifies kernel and cross-module imports', () => {
    const at = (path: string) => join(server, path);
    expect(violation(at('kernel/db/client.ts'), at('modules/reader/index.js'))).toBe('kernel must not import a module');
    expect(violation(at('modules/mail/http/routes.ts'), at('modules/reader/index.js'))).toBeUndefined();
    expect(violation(at('modules/mail/http/routes.ts'), at('modules/reader/postgres/reader-store.js'))).toMatch('through modules/reader/index.js');
    expect(violation(at('modules/reader/http/routes.ts'), at('modules/reader/postgres/reader-store.js'))).toBeUndefined();
    expect(violation(at('modules/reader/index.ts'), at('kernel/db/client.js'))).toBeUndefined();
    expect(violation(at('http/app.ts'), at('modules/reader/postgres/reader-store.js'))).toBeUndefined();
    expect(importSpecifiers("import type {\n  A,\n} from './a.js';\nexport { b } from \"../b.js\";\nimport './c.js';\nawait import('./d.js');\nnew URL('./e.js', import.meta.url);")).toEqual(['./a.js', '../b.js', './c.js', './d.js', './e.js']);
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
