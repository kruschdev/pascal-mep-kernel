/**
 * Build compiled ESM JavaScript bundles + TypeScript declarations (`dist/`) for all subpath exports
 * of `@kruschdev/pascal-mep-kernel`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const distDir = path.join(rootDir, 'dist')

fs.rmSync(distDir, { recursive: true, force: true })

const candidateEntrypoints = [
  'src/index.ts',
  'src/types.ts',
  'src/anatomy/index.ts',
  'src/router/index.ts',
  'src/rules/index.ts',
]

const entrypoints = candidateEntrypoints
  .map((p) => path.join(rootDir, p))
  .filter((p) => fs.existsSync(p))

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

const tscBin = [
  path.join(rootDir, 'node_modules', '.bin', 'tsc'),
  path.join(rootDir, '..', 'pascal-plugin-hvac', 'node_modules', '.bin', 'tsc'),
].find((p) => fs.existsSync(p))

if (!tscBin) {
  console.error('Could not locate tsc binary for declaration emit.')
  process.exit(1)
}

const tscProc = Bun.spawnSync(
  [tscBin, '-p', path.join(rootDir, 'tsconfig.build.json')],
  { cwd: rootDir, stdout: 'inherit', stderr: 'inherit' },
)
if (tscProc.exitCode !== 0) {
  process.exit(tscProc.exitCode ?? 1)
}

console.log(`Built ${result.outputs.length} ESM output(s) + .d.ts declarations into dist/.`)
