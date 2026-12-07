/**
 * Build compiled ESM JavaScript bundles + TypeScript declarations (`dist/`) for all subpath exports
 * of `@kruschdev/pascal-mep-kernel`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PASCAL_BOM_JSON_SCHEMA } from '../src/bom/schema'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const distDir = path.join(rootDir, 'dist')

fs.rmSync(distDir, { recursive: true, force: true })

const candidateEntrypoints = [
  'src/index.ts',
  'src/types.ts',
  'src/anatomy/index.ts',
  'src/framing/index.ts',
  'src/router/index.ts',
  'src/rules/index.ts',
  'src/bom/index.ts',
]

const missingEntrypoints = candidateEntrypoints.filter((p) => !fs.existsSync(path.join(rootDir, p)))
if (missingEntrypoints.length > 0) {
  console.error('Build failed: missing required entrypoint(s):')
  for (const missing of missingEntrypoints) {
    console.error(`  - ${missing}`)
  }
  process.exit(1)
}

const entrypoints = candidateEntrypoints.map((p) => path.join(rootDir, p))

const result = await Bun.build({
  entrypoints,
  root: path.join(rootDir, 'src'),
  outdir: distDir,
  target: 'browser',
  format: 'esm',
  splitting: true,
  sourcemap: 'none',
  throw: false,
})

if (!result.success) {
  for (const log of result.logs) console.error(log)
  process.exit(1)
}

const localTscBin = path.join(rootDir, 'node_modules', '.bin', 'tsc')
const globalTscBin = Bun.which('tsc')
const tscCmd: string[] | null = fs.existsSync(localTscBin)
  ? [localTscBin]
  : globalTscBin
    ? [globalTscBin]
    : Bun.which('bunx')
      ? [Bun.which('bunx')!, 'tsc']
      : null

if (!tscCmd) {
  console.error('Could not locate tsc binary (checked local node_modules/.bin/tsc, PATH tsc, and bunx).')
  process.exit(1)
}

const tscProc = Bun.spawnSync(
  [...tscCmd, '-p', path.join(rootDir, 'tsconfig.build.json')],
  { cwd: rootDir, stdout: 'inherit', stderr: 'inherit' },
)
if (tscProc.exitCode !== 0) {
  process.exit(tscProc.exitCode ?? 1)
}

// Emit authoritative JSON Schema Draft 2020-12 artifact (`pascal-bom-1.1.schema.json`) into `dist/bom/`
// without mutating tracked `schemas/` (so `bun run check:schema` genuinely detects tracked schema drift),
// and copy immutable `schemas/pascal-bom-1.0.schema.json` into `dist/bom/` (failing hard if absent).
const schemaJson = `${JSON.stringify(PASCAL_BOM_JSON_SCHEMA, null, 2)}\n`
const schemasDir = path.join(rootDir, 'schemas')
fs.mkdirSync(path.join(distDir, 'bom'), { recursive: true })
fs.writeFileSync(path.join(distDir, 'bom', 'pascal-bom-1.1.schema.json'), schemaJson, 'utf8')
const legacyV10 = path.join(schemasDir, 'pascal-bom-1.0.schema.json')
if (!fs.existsSync(legacyV10)) {
  console.error(`Build failed: missing immutable legacy schema snapshot ${legacyV10}`)
  process.exit(1)
}
fs.copyFileSync(legacyV10, path.join(distDir, 'bom', 'pascal-bom-1.0.schema.json'))

console.log(
  `Built ${result.outputs.length} ESM output(s), .d.ts declarations, and pascal-bom-1.1/1.0 schemas into dist/.`,
)
