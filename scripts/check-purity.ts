/**
 * INV-MEP-01 Purity Gate:
 * Verifies `@kruschdev/pascal-mep-kernel` bundles with ZERO imports from React, Three.js,
 * `@pascal-app/*`, Next.js, Zod, Zustand, or Node built-ins (`node:*`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BunPlugin } from 'bun'
import ts from 'typescript'

const root = fs.realpathSync(fileURLToPath(new URL('..', import.meta.url)))
// Reject ALL non-relative imports (bare npm packages, scoped `@pascal-app/*`, `node:*`, `bun:*`, `/abs/path`, etc.)
const nonRelativePattern = /^(?!\.\.?(\/|$))/

const entries = [
  'src/index.ts',
  'src/types.ts',
  'src/anatomy/index.ts',
  'src/framing/index.ts',
  'src/router/index.ts',
  'src/rules/index.ts',
  'src/bom/index.ts',
]

const missingEntries = entries.filter((e) => !fs.existsSync(path.join(root, e)))
if (missingEntries.length > 0) {
  console.error('INV-MEP-01 purity gate FAILED: missing required entrypoint(s):')
  for (const m of missingEntries) {
    console.error(`  - ${m}`)
  }
  process.exit(1)
}

type Hit = { entry: string; specifier: string; importer: string }
const allHits: Hit[] = []

for (const entry of entries) {
  const hits: Hit[] = []
  const gate: BunPlugin = {
    name: 'kernel-purity-gate',
    setup(build) {
      build.onResolve({ filter: nonRelativePattern }, (args) => {
        if (!args.importer || args.kind === 'entry-point-build') return null
        hits.push({
          entry,
          specifier: args.path,
          importer: path.relative(root, args.importer),
        })
        return { path: args.path, external: true }
      })
    },
  }

  const res = await Bun.build({
    entrypoints: [path.join(root, entry)],
    target: 'browser',
    format: 'esm',
    splitting: false,
    plugins: [gate],
    throw: false,
  })
  if (!res.success) {
    for (const log of res.logs) console.error(log)
    process.exit(1)
  }
  allHits.push(...hits)
}

// Static TypeScript AST scan to catch type-only imports (`import type ... from 'node:fs' | 'bun'`
// and `type X = import('node:fs').Stats`) that Bun.build elides before onResolve executes and
// that would otherwise leak into emitted .d.ts declaration files.
function walkTsFiles(dir: string, acc: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '__tests__' || ent.name === 'node_modules') continue
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walkTsFiles(full, acc)
    else if (ent.isFile() && /\.[mc]?tsx?$/.test(ent.name) && !/\.test\.[mc]?tsx?$/.test(ent.name)) acc.push(full)
  }
  return acc
}

for (const file of walkTsFiles(path.join(root, 'src'))) {
  const src = fs.readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  const rel = path.relative(root, file)
  const checkSpec = (spec: string) => {
    if (spec && nonRelativePattern.test(spec)) {
      allHits.push({ entry: 'static-ast-scan', specifier: spec, importer: rel })
    }
  }
  for (const ref of sf.typeReferenceDirectives) {
    allHits.push({ entry: 'static-ast-scan', specifier: `/// <reference types="${ref.fileName}" />`, importer: rel })
  }
  for (const ref of sf.referencedFiles) {
    checkSpec(ref.fileName)
  }
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      checkSpec(node.moduleSpecifier.text)
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      checkSpec(node.argument.literal.text)
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const firstArg = node.arguments[0]
      if (firstArg && ts.isStringLiteralLike(firstArg)) {
        checkSpec(firstArg.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
}

if (allHits.length > 0) {
  console.error('INV-MEP-01 purity gate FAILED:')
  for (const h of allHits) {
    console.error(`  [${h.entry}] ${h.importer} -> ${h.specifier}`)
  }
  process.exit(1)
}

console.log(`Kernel purity gate PASSED (${entries.length}/${entries.length} entries 100% framework-free & zero-dep).`)
