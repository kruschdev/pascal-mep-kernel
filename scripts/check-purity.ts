/**
 * INV-MEP-01 Purity Gate:
 * Verifies `@kruschdev/pascal-mep-kernel` bundles with ZERO imports from React, Three.js,
 * `@pascal-app/*`, Next.js, Zod, Zustand, or Node built-ins (`node:*`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BunPlugin } from 'bun'

const root = fs.realpathSync(fileURLToPath(new URL('..', import.meta.url)))
// Reject ALL non-relative imports (bare npm packages, scoped `@pascal-app/*`, `node:*`, `bun:*`, `/abs/path`, etc.)
const nonRelativePattern = /^(?!\.\.?(\/|$))/

const entries = [
  'src/index.ts',
  'src/types.ts',
  'src/anatomy/index.ts',
  'src/router/index.ts',
  'src/rules/index.ts',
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

if (allHits.length > 0) {
  console.error('INV-MEP-01 purity gate FAILED:')
  for (const h of allHits) {
    console.error(`  [${h.entry}] ${h.importer} -> ${h.specifier}`)
  }
  process.exit(1)
}

console.log(`Kernel purity gate PASSED (${entries.length}/${entries.length} entries 100% framework-free & zero-dep).`)
