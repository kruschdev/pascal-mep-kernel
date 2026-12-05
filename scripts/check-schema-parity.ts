/**
 * Schema Governance Parity Gate (`bun run check:schema`):
 * 1. Verifies `schemas/pascal-bom-1.1.schema.json` & `dist/bom/pascal-bom-1.1.schema.json`
 *    match `PASCAL_BOM_JSON_SCHEMA` byte-for-byte (zero hand-edited drift), and that
 *    `schemas/pascal-bom-1.0.schema.json` & `dist/bom/pascal-bom-1.0.schema.json` match identically.
 * 2. Verifies JSON Schema enums match TypeScript const tuples 1:1 across all `$defs`.
 * 3. Verifies a live `mergePascalBoms()` document satisfies every `required` property
 *    declared across the JSON Schema root and `$defs` AND passes `validatePascalBomDocument()`.
 *
 * Pass `--write` (`bun run generate:schema`) to regenerate `schemas/pascal-bom-1.1.schema.json` from SSOT.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BOM_COST_SCOPES,
  BOM_LIFECYCLE_STATUSES,
  BOM_PHASE_IDS,
  BOM_PLUGIN_IDS,
  BOM_TRADE_IDS,
  BOM_UNITS,
  PASCAL_BOM_JSON_SCHEMA,
  createBomLine,
  mergePascalBoms,
  validatePascalBomDocument,
} from '../src/bom/index'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const expectedJson = `${JSON.stringify(PASCAL_BOM_JSON_SCHEMA, null, 2)}\n`

if (process.argv.includes('--write')) {
  const schemasDir = path.join(rootDir, 'schemas')
  fs.mkdirSync(schemasDir, { recursive: true })
  fs.writeFileSync(path.join(schemasDir, 'pascal-bom-1.1.schema.json'), expectedJson, 'utf8')
  console.log('Regenerated schemas/pascal-bom-1.1.schema.json from SSOT.')
  process.exit(0)
}

const failures: string[] = []

// 1. Byte-for-byte emitted schema artifact check (1.1 current + 1.0 historical snapshot preserved)
for (const rel of ['schemas/pascal-bom-1.1.schema.json', 'dist/bom/pascal-bom-1.1.schema.json']) {
  const full = path.join(rootDir, rel)
  if (!fs.existsSync(full)) {
    failures.push(`Missing emitted schema artifact: ${rel} (run \`bun run generate:schema\` / \`bun run build\`).`)
    continue
  }
  const actual = fs.readFileSync(full, 'utf8')
  if (actual !== expectedJson) {
    failures.push(`Schema artifact drift detected in ${rel} — run \`bun run generate:schema && bun run build\`.`)
  }
}
const legacyTrackedPath = path.join(rootDir, 'schemas/pascal-bom-1.0.schema.json')
const legacyDistPath = path.join(rootDir, 'dist/bom/pascal-bom-1.0.schema.json')
if (!fs.existsSync(legacyTrackedPath)) {
  failures.push('Missing immutable historical schema snapshot: schemas/pascal-bom-1.0.schema.json.')
} else if (!fs.existsSync(legacyDistPath)) {
  failures.push('Missing dist historical schema snapshot: dist/bom/pascal-bom-1.0.schema.json (run `bun run build`).')
} else if (fs.readFileSync(legacyTrackedPath, 'utf8') !== fs.readFileSync(legacyDistPath, 'utf8')) {
  failures.push('dist/bom/pascal-bom-1.0.schema.json does not match schemas/pascal-bom-1.0.schema.json byte-for-byte.')
}

// 2. Enum 1:1 parity check between TS tuples and JSON Schema `$defs`
const eqArrays = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i])

const lineDef = PASCAL_BOM_JSON_SCHEMA.$defs.PascalBomLine.properties
if (!eqArrays(lineDef.classification.properties.trade.enum, BOM_TRADE_IDS)) {
  failures.push('JSON Schema trade enum drifted from BOM_TRADE_IDS.')
}
if (!eqArrays(lineDef.cost.properties.unit.enum, BOM_UNITS)) {
  failures.push('JSON Schema unit enum drifted from BOM_UNITS.')
}
if (!eqArrays(lineDef.provenance.properties.sourcePlugin.enum, BOM_PLUGIN_IDS)) {
  failures.push('JSON Schema sourcePlugin enum drifted from BOM_PLUGIN_IDS.')
}
if (!eqArrays(PASCAL_BOM_JSON_SCHEMA.properties.pluginsIncluded.items.properties.plugin.enum, BOM_PLUGIN_IDS)) {
  failures.push('JSON Schema pluginsIncluded[].plugin enum drifted from BOM_PLUGIN_IDS.')
}
if (!eqArrays(PASCAL_BOM_JSON_SCHEMA.$defs.BomDiagnostic.properties.plugin.enum, BOM_PLUGIN_IDS)) {
  failures.push('JSON Schema BomDiagnostic.plugin enum drifted from BOM_PLUGIN_IDS.')
}
if (!eqArrays(PASCAL_BOM_JSON_SCHEMA.$defs.BomDiagnostic.properties.severity.enum, ['info', 'warning'])) {
  failures.push('JSON Schema BomDiagnostic.severity enum drifted.')
}
if (
  !eqArrays(PASCAL_BOM_JSON_SCHEMA.$defs.BomDiagnostic.properties.code.enum, [
    'UNKNOWN_SKU_NODE',
    'ZERO_UNIT_PRICE',
    'ALLOWANCE_SUPERSEDED',
    'UNMAPPED_CSI_FALLBACK',
    'LABOR_EXCLUDED_PLUGIN',
    'EXTERNAL_PART_BOUND',
    'PART_REMOVED_SUPERSEDED',
  ])
) {
  failures.push('JSON Schema BomDiagnostic.code enum drifted.')
}
if (!eqArrays(lineDef.provenance.properties.costScope.enum, BOM_COST_SCOPES)) {
  failures.push('JSON Schema costScope enum drifted from BOM_COST_SCOPES.')
}
const temporalDef = PASCAL_BOM_JSON_SCHEMA.$defs.BomTemporalMetadata.properties
if (!eqArrays(temporalDef.phaseId.enum, BOM_PHASE_IDS)) {
  failures.push('JSON Schema phaseId enum drifted from BOM_PHASE_IDS.')
}
if (!eqArrays(temporalDef.status.enum, BOM_LIFECYCLE_STATUSES)) {
  failures.push('JSON Schema status enum drifted from BOM_LIFECYCLE_STATUSES.')
}

// 3. Live merged document satisfies all required keys at root, summary, and line levels
const sampleDoc = mergePascalBoms(
  [
    {
      plugin: 'pascal-plugin-catalog',
      laborIncluded: false,
      lines: [
        createBomLine({
          sourcePlugin: 'pascal-plugin-catalog',
          trade: 'fixtures',
          category: 'Bath Fixtures',
          costScope: 'finish-sku',
          csiMasterFormat: '22 41 13',
          sku: 'KOH-K3999-EL',
          name: 'Kohler Highline Toilet',
          quantity: 1,
          unit: 'ea',
          unitMaterialUsd: 249,
          nodeIds: ['sku_1'],
          rooms: ['Bath'],
          dedupeKey: 'fixture:water-closet',
          partRef: {
            canonicalPartId: 'part:224113:KOH-K3999-EL',
            ontologyConcept: 'concept:fixture:water-closet',
            revisionId: 'rev-1',
          },
        }),
      ],
    },
    {
      plugin: 'pascal-plugin-plumbing',
      laborIncluded: true,
      lines: [
        createBomLine({
          sourcePlugin: 'pascal-plugin-plumbing',
          trade: 'plumbing',
          category: 'Fixtures',
          costScope: 'allowance',
          csiMasterFormat: '22 41 13',
          sku: 'PLB-WC',
          name: 'Water Closet Allowance',
          quantity: 1,
          unit: 'ea',
          unitMaterialUsd: 290,
          laborHoursPerUnit: 2.5,
          laborRateUsd: 120,
          nodeIds: ['plb_1'],
          rooms: ['Bath'],
          dedupeKey: 'fixture:water-closet',
        }),
      ],
    },
  ],
  { project: { name: 'Parity Probe' }, materialMarkupPct: 10, salesTaxPct: 8 },
)

const val = validatePascalBomDocument(sampleDoc, { strictMinorVersion: true })
if (!val.valid) {
  failures.push(`Sample document failed strict validation: ${val.errors.join('; ')}`)
}

const checkRequired = (obj: Record<string, unknown>, req: readonly string[], label: string) => {
  for (const key of req) {
    if (!Object.hasOwn(obj, key) || obj[key] === undefined) {
      failures.push(`Sample ${label} missing JSON Schema required key "${key}".`)
    }
  }
}

checkRequired(sampleDoc as unknown as Record<string, unknown>, PASCAL_BOM_JSON_SCHEMA.required, 'root')
for (const pi of sampleDoc.pluginsIncluded) {
  checkRequired(
    pi as unknown as Record<string, unknown>,
    PASCAL_BOM_JSON_SCHEMA.properties.pluginsIncluded.items.required,
    'pluginsIncluded[]',
  )
}
checkRequired(
  sampleDoc.pricingContext as unknown as Record<string, unknown>,
  PASCAL_BOM_JSON_SCHEMA.properties.pricingContext.required,
  'pricingContext',
)
checkRequired(
  sampleDoc.summary as unknown as Record<string, unknown>,
  PASCAL_BOM_JSON_SCHEMA.$defs.PascalBomSummary.required,
  'summary',
)
let checkedPartRef = false
for (const line of [...sampleDoc.lines, ...sampleDoc.supersededLines]) {
  checkRequired(line as unknown as Record<string, unknown>, PASCAL_BOM_JSON_SCHEMA.$defs.PascalBomLine.required, 'line')
  checkRequired(
    line.classification as unknown as Record<string, unknown>,
    lineDef.classification.required,
    'line.classification',
  )
  checkRequired(line.identity as unknown as Record<string, unknown>, lineDef.identity.required, 'line.identity')
  checkRequired(line.cost as unknown as Record<string, unknown>, lineDef.cost.required, 'line.cost')
  checkRequired(line.provenance as unknown as Record<string, unknown>, lineDef.provenance.required, 'line.provenance')
  if (line.temporal) {
    checkRequired(
      line.temporal as unknown as Record<string, unknown>,
      PASCAL_BOM_JSON_SCHEMA.$defs.BomTemporalMetadata.required,
      'line.temporal',
    )
  }
  if (line.partRef) {
    checkedPartRef = true
    checkRequired(
      line.partRef as unknown as Record<string, unknown>,
      PASCAL_BOM_JSON_SCHEMA.$defs.BomPartReference.required,
      'line.partRef',
    )
  }
}
if (!checkedPartRef) {
  failures.push('Sample document did not exercise line.partRef schema validation.')
}
for (const bucket of sampleDoc.summary.byCsiDivision) {
  checkRequired(
    bucket as unknown as Record<string, unknown>,
    PASCAL_BOM_JSON_SCHEMA.$defs.BomRollupBucket.required,
    'summary.byCsiDivision[]',
  )
}
for (const diag of sampleDoc.diagnostics) {
  checkRequired(
    diag as unknown as Record<string, unknown>,
    PASCAL_BOM_JSON_SCHEMA.$defs.BomDiagnostic.required,
    'diagnostics[]',
  )
}

if (failures.length > 0) {
  console.error('Schema parity gate FAILED:')
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}

console.log(
  'Schema parity gate PASSED (SSOT JSON Schema, emitted schemas/*.json + dist/bom/*.json, TS enums, and live merged document 100% aligned).',
)
