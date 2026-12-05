/**
 * Schema Governance for `pascal-bom/1.x`:
 * - Static JSON Schema Draft 2020-12 (`PASCAL_BOM_JSON_SCHEMA`)
 * - Semver Compatibility & Upgrade Migrator (`parseBomSchemaVersion`, `migratePascalBomDocument`)
 * - Zero-Dependency Runtime Validator & Assertion Gate (`validatePascalBomDocument`, `assertValidPascalBomDocument`)
 *
 * Pure TypeScript (`INV-MEP-01` / `INV-BOM-01`).
 */

import {
  BOM_COST_SCOPES,
  BOM_LIFECYCLE_STATUSES,
  BOM_PHASE_IDS,
  BOM_PLUGIN_IDS,
  BOM_TRADE_IDS,
  BOM_UNITS,
  PASCAL_BOM_SCHEMA_MAJOR,
  PASCAL_BOM_SCHEMA_MINOR,
  PASCAL_BOM_SCHEMA_URI,
  PASCAL_BOM_SCHEMA_VERSION,
  type PascalBomDocument,
} from './types'

const CSI_6_DIGIT_RE = /^\d{2} \d{2} \d{2}$/
const CSI_2_DIGIT_RE = /^\d{2}$/
const SCHEMA_VERSION_RE = /^pascal-bom\/(\d+)\.(\d+)$/
const PLUGIN_SET = new Set<string>(BOM_PLUGIN_IDS)
const TRADE_SET = new Set<string>(BOM_TRADE_IDS)
const UNIT_SET = new Set<string>(BOM_UNITS)
const SCOPE_SET = new Set<string>(BOM_COST_SCOPES)
const PHASE_SET = new Set<string>(BOM_PHASE_IDS)
const STATUS_SET = new Set<string>(BOM_LIFECYCLE_STATUSES)
const DIAGNOSTIC_CODES = [
  'UNKNOWN_SKU_NODE',
  'ZERO_UNIT_PRICE',
  'ALLOWANCE_SUPERSEDED',
  'UNMAPPED_CSI_FALLBACK',
  'LABOR_EXCLUDED_PLUGIN',
  'EXTERNAL_PART_BOUND',
  'PART_REMOVED_SUPERSEDED',
] as const
const DIAGNOSTIC_CODE_SET = new Set<string>(DIAGNOSTIC_CODES)

export interface ParsedBomSchemaVersion {
  readonly major: number
  readonly minor: number
}

export function parseBomSchemaVersion(raw: unknown): ParsedBomSchemaVersion | null {
  if (typeof raw !== 'string') return null
  const m = SCHEMA_VERSION_RE.exec(raw.trim())
  if (!m) return null
  return { major: Number(m[1]), minor: Number(m[2]) }
}

/**
 * Forward/backward compatibility policy:
 * - Major version must equal `PASCAL_BOM_SCHEMA_MAJOR` (`1`).
 * - Any `1.x` minor version is accepted by default (additive-only minor guarantee);
 *   pass `strictMinorVersion: true` to require exact `PASCAL_BOM_SCHEMA_VERSION` (`pascal-bom/1.1`).
 */
export function isCompatibleBomSchemaVersion(
  raw: unknown,
  options: { readonly strictMinorVersion?: boolean } = {},
): boolean {
  const parsed = parseBomSchemaVersion(raw)
  if (!parsed) return false
  if (parsed.major !== PASCAL_BOM_SCHEMA_MAJOR) return false
  if (options.strictMinorVersion && parsed.minor !== PASCAL_BOM_SCHEMA_MINOR) return false
  return true
}

export const PASCAL_BOM_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: PASCAL_BOM_SCHEMA_URI,
  title: 'Pascal Unified Bill of Materials (pascal-bom/1.1)',
  description:
    'Canonical multi-trade 4D construction & procurement BOM schema shared across Pascal Editor plugins, keyed by CSI MasterFormat 2020, ASTM UniFormat II, 4D construction phases, and cross-trade parts catalog references.',
  type: 'object',
  additionalProperties: true,
  required: [
    'schemaVersion',
    'generatedAt',
    'pricingContext',
    'pluginsIncluded',
    'lines',
    'supersededLines',
    'summary',
    'diagnostics',
    'disclaimer',
  ],
  properties: {
    $schema: { type: 'string', format: 'uri' },
    schemaVersion: { type: 'string', pattern: '^pascal-bom/1\\.\\d+$' },
    generatedAt: { type: 'string', format: 'date-time' },
    project: {
      type: 'object',
      additionalProperties: true,
      properties: {
        name: { type: 'string' },
        address: { type: 'string' },
        sceneHash: { type: 'string' },
        revisionId: { type: 'string' },
        projectStartIso: { type: 'string', format: 'date-time' },
      },
    },
    pricingContext: {
      type: 'object',
      additionalProperties: true,
      required: [
        'currency',
        'defaultLaborRateUsd',
        'materialMarkupPct',
        'salesTaxPct',
        'taxOnMarkup',
        'regionCostFactor',
      ],
      properties: {
        currency: { const: 'USD' },
        defaultLaborRateUsd: { type: 'number', minimum: 0 },
        laborRateByTradeUsd: {
          type: 'object',
          additionalProperties: { type: 'number', minimum: 0 },
        },
        materialMarkupPct: { type: 'number', minimum: 0, maximum: 200 },
        salesTaxPct: { type: 'number', minimum: 0, maximum: 30 },
        taxOnMarkup: { type: 'boolean' },
        regionCostFactor: { type: 'number', exclusiveMinimum: 0 },
        priceOverridesBySku: {
          type: 'object',
          additionalProperties: { type: 'number', minimum: 0 },
        },
        codeEditions: {
          type: 'object',
          additionalProperties: { type: 'string' },
        },
        climateZone: { type: 'string' },
      },
    },
    pluginsIncluded: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        required: ['plugin', 'laborIncluded', 'lineCount'],
        properties: {
          plugin: { enum: [...BOM_PLUGIN_IDS] },
          pluginVersion: { type: 'string' },
          laborIncluded: { type: 'boolean' },
          lineCount: { type: 'integer', minimum: 0 },
        },
      },
    },
    lines: {
      type: 'array',
      items: { $ref: '#/$defs/PascalBomLine' },
    },
    supersededLines: {
      type: 'array',
      items: { $ref: '#/$defs/PascalBomLine' },
    },
    summary: { $ref: '#/$defs/PascalBomSummary' },
    diagnostics: {
      type: 'array',
      items: { $ref: '#/$defs/BomDiagnostic' },
    },
    disclaimer: { type: 'string' },
  },
  $defs: {
    BomRollupBucket: {
      type: 'object',
      additionalProperties: true,
      required: ['key', 'label', 'lineCount', 'materialUsd', 'laborHours', 'laborUsd', 'equipmentUsd', 'subtotalUsd'],
      properties: {
        key: { type: 'string', minLength: 1 },
        label: { type: 'string', minLength: 1 },
        lineCount: { type: 'integer', minimum: 0 },
        materialUsd: { type: 'number', minimum: 0 },
        laborHours: { type: 'number', minimum: 0 },
        laborUsd: { type: 'number', minimum: 0 },
        equipmentUsd: { type: 'number', minimum: 0 },
        subtotalUsd: { type: 'number', minimum: 0 },
      },
    },
    BomDiagnostic: {
      type: 'object',
      additionalProperties: true,
      required: ['severity', 'code', 'plugin', 'message'],
      properties: {
        severity: { enum: ['info', 'warning'] },
        code: { enum: [...DIAGNOSTIC_CODES] },
        plugin: { enum: [...BOM_PLUGIN_IDS] },
        message: { type: 'string', minLength: 1 },
        nodeIds: { type: 'array', items: { type: 'string' } },
      },
    },
    PascalBomSummary: {
      type: 'object',
      additionalProperties: true,
      required: [
        'lineCount',
        'uniqueSkuCount',
        'supersededLineCount',
        'materialSubtotalUsd',
        'markupPct',
        'markupUsd',
        'salesTaxPct',
        'salesTaxUsd',
        'laborHoursTotal',
        'laborSubtotalUsd',
        'equipmentSubtotalUsd',
        'grandTotalUsd',
        'byTrade',
        'byCsiDivision',
        'byUniFormat',
        'byCostScope',
        'byLevel',
        'byRoom',
      ],
      properties: {
        lineCount: { type: 'integer', minimum: 0 },
        uniqueSkuCount: { type: 'integer', minimum: 0 },
        supersededLineCount: { type: 'integer', minimum: 0 },
        materialSubtotalUsd: { type: 'number', minimum: 0 },
        markupPct: { type: 'number', minimum: 0 },
        markupUsd: { type: 'number', minimum: 0 },
        salesTaxPct: { type: 'number', minimum: 0 },
        salesTaxUsd: { type: 'number', minimum: 0 },
        laborHoursTotal: { type: 'number', minimum: 0 },
        laborSubtotalUsd: { type: 'number', minimum: 0 },
        equipmentSubtotalUsd: { type: 'number', minimum: 0 },
        grandTotalUsd: { type: 'number', minimum: 0 },
        byTrade: { type: 'array', items: { $ref: '#/$defs/BomRollupBucket' } },
        byCsiDivision: { type: 'array', items: { $ref: '#/$defs/BomRollupBucket' } },
        byUniFormat: { type: 'array', items: { $ref: '#/$defs/BomRollupBucket' } },
        byCostScope: { type: 'array', items: { $ref: '#/$defs/BomRollupBucket' } },
        byLevel: { type: 'array', items: { $ref: '#/$defs/BomRollupBucket' } },
        byRoom: { type: 'array', items: { $ref: '#/$defs/BomRollupBucket' } },
        byPhase: { type: 'array', items: { $ref: '#/$defs/BomRollupBucket' } },
      },
    },
    BomTemporalMetadata: {
      type: 'object',
      additionalProperties: true,
      required: ['phaseId', 'phaseName', 'phaseOrder', 'plannedStartDay', 'plannedEndDay', 'leadTimeDays', 'orderByDay', 'status'],
      properties: {
        phaseId: { enum: [...BOM_PHASE_IDS] },
        phaseName: { type: 'string', minLength: 1 },
        phaseOrder: { type: 'integer', minimum: 0 },
        plannedStartDay: { type: 'integer', minimum: 0 },
        plannedEndDay: { type: 'integer', minimum: 0 },
        actualStartDay: { type: 'integer', minimum: 0 },
        actualEndDay: { type: 'integer', minimum: 0 },
        leadTimeDays: { type: 'integer', minimum: 0 },
        orderByDay: { type: 'integer' },
        status: { enum: [...BOM_LIFECYCLE_STATUSES] },
        validFrom: { type: 'string', format: 'date-time' },
        validTo: { type: 'string', format: 'date-time' },
      },
    },
    BomPartReference: {
      type: 'object',
      additionalProperties: true,
      required: ['canonicalPartId'],
      properties: {
        canonicalPartId: { type: 'string', minLength: 1 },
        externalPartId: { type: 'string', minLength: 1 },
        externalProductId: { type: 'string', minLength: 1 },
        productSource: { type: 'string', minLength: 1 },
        ontologyConcept: { type: 'string' },
        revisionId: { type: 'string' },
        equivalentSkus: { type: 'array', items: { type: 'string' } },
      },
    },
    PascalBomLine: {
      type: 'object',
      additionalProperties: true,
      required: ['lineId', 'classification', 'identity', 'cost', 'provenance'],
      properties: {
        lineId: { type: 'string', minLength: 1 },
        classification: {
          type: 'object',
          additionalProperties: true,
          required: ['csiMasterFormat', 'csiDivision', 'csiDivisionTitle', 'uniFormat', 'trade', 'category'],
          properties: {
            csiMasterFormat: { type: 'string', pattern: '^\\d{2} \\d{2} \\d{2}$' },
            csiDivision: { type: 'string', pattern: '^\\d{2}$' },
            csiDivisionTitle: { type: 'string', minLength: 1 },
            uniFormat: { type: 'string', minLength: 4 },
            trade: { enum: [...BOM_TRADE_IDS] },
            category: { type: 'string', minLength: 1 },
            retailCategory: { type: 'string' },
          },
        },
        identity: {
          type: 'object',
          additionalProperties: true,
          required: ['sku', 'name'],
          properties: {
            sku: { type: 'string', minLength: 1 },
            name: { type: 'string', minLength: 1 },
            manufacturer: { type: 'string' },
            series: { type: 'string' },
            nominalCallout: { type: 'string' },
            cadSlug: { type: 'string' },
            pascalSkuId: { type: 'string' },
            codeRef: { type: 'string' },
            specUrl: { type: 'string' },
          },
        },
        cost: {
          type: 'object',
          additionalProperties: true,
          required: [
            'quantity',
            'wastePct',
            'unit',
            'unitMaterialUsd',
            'extendedMaterialUsd',
            'laborHoursPerUnit',
            'extendedLaborHours',
            'laborRateUsd',
            'extendedLaborUsd',
            'unitEquipmentUsd',
            'extendedEquipmentUsd',
            'extendedTotalUsd',
          ],
          properties: {
            quantity: { type: 'number', minimum: 0 },
            wastePct: { type: 'number', minimum: 0, maximum: 100 },
            unit: { enum: [...BOM_UNITS] },
            unitLabel: { type: 'string' },
            unitMaterialUsd: { type: 'number', minimum: 0 },
            extendedMaterialUsd: { type: 'number', minimum: 0 },
            laborHoursPerUnit: { type: 'number', minimum: 0 },
            extendedLaborHours: { type: 'number', minimum: 0 },
            laborRateUsd: { type: 'number', minimum: 0 },
            extendedLaborUsd: { type: 'number', minimum: 0 },
            unitEquipmentUsd: { type: 'number', minimum: 0 },
            extendedEquipmentUsd: { type: 'number', minimum: 0 },
            extendedTotalUsd: { type: 'number', minimum: 0 },
          },
        },
        provenance: {
          type: 'object',
          additionalProperties: true,
          required: ['sourcePlugin', 'costScope', 'nodeIds', 'levels', 'rooms'],
          properties: {
            sourcePlugin: { enum: [...BOM_PLUGIN_IDS] },
            costScope: { enum: [...BOM_COST_SCOPES] },
            nodeIds: { type: 'array', items: { type: 'string' } },
            linkedNodeIds: { type: 'array', items: { type: 'string' } },
            levels: { type: 'array', items: { type: 'string' } },
            rooms: { type: 'array', items: { type: 'string' } },
            dedupeKey: { type: 'string' },
            replacesLineIds: { type: 'array', items: { type: 'string', minLength: 1, pattern: '\\S' } },
            supersededByLineId: { type: 'string' },
            supersededReason: { type: 'string' },
            supersededAt: { type: 'string', format: 'date-time' },
          },
        },
        temporal: { $ref: '#/$defs/BomTemporalMetadata' },
        partRef: { $ref: '#/$defs/BomPartReference' },
        notes: { type: 'string' },
      },
    },
  },
} as const

export interface BomValidationOptions {
  /** Require exact `PASCAL_BOM_SCHEMA_VERSION` (`pascal-bom/1.1`) instead of any compatible `pascal-bom/1.x` (default: false). */
  readonly strictMinorVersion?: boolean
}

export interface BomValidationResult {
  readonly valid: boolean
  readonly errors: readonly string[]
}

const ISO_8601_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function isValidIsoTimestamp(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const m = ISO_8601_DATETIME_RE.exec(v)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const min = Number(m[5])
  const sec = Number(m[6])
  const tz = m[7]!
  if (month < 1 || month > 12 || day < 1 || hour > 23 || min > 59 || sec > 59) return false
  if (tz !== 'Z') {
    const [oh, om] = tz.slice(1).split(':').map(Number)
    if ((oh ?? 99) > 23 || (om ?? 99) > 59) return false
  }
  const utcCheck = new Date(Date.UTC(year, month - 1, day))
  return (
    utcCheck.getUTCFullYear() === year &&
    utcCheck.getUTCMonth() === month - 1 &&
    utcCheck.getUTCDate() === day &&
    !Number.isNaN(Date.parse(v))
  )
}

function isFiniteNonNeg(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0
}

function isStringArray(v: unknown): boolean {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

/**
 * Zero-dependency runtime validator for `PascalBomDocument` payloads (`pascal-bom/1.x`).
 * Enforces structural types, enum domains, CSI MasterFormat regexes, and financial reconciliation.
 */
export function validatePascalBomDocument(
  value: unknown,
  options: BomValidationOptions = {},
): BomValidationResult {
  const errors: string[] = []
  if (!isPlainObject(value)) {
    return { valid: false, errors: ['Document must be a non-null object.'] }
  }
  const doc = value as Partial<PascalBomDocument>

  if (!isCompatibleBomSchemaVersion(doc.schemaVersion, options)) {
    errors.push(
      options.strictMinorVersion
        ? `schemaVersion must be "${PASCAL_BOM_SCHEMA_VERSION}" (got ${String(doc.schemaVersion)}).`
        : `schemaVersion must be compatible with "pascal-bom/${PASCAL_BOM_SCHEMA_MAJOR}.x" (got ${String(doc.schemaVersion)}).`,
    )
  }
  if (!isValidIsoTimestamp(doc.generatedAt)) {
    errors.push('generatedAt must be a valid single-line ISO-8601 timestamp string.')
  }
  if (doc.project !== undefined) {
    if (!isPlainObject(doc.project)) {
      errors.push('project must be an object.')
    } else if (doc.project.projectStartIso !== undefined && !isValidIsoTimestamp(doc.project.projectStartIso)) {
      errors.push('project.projectStartIso must be a valid ISO-8601 timestamp string.')
    }
  }
  if (typeof doc.disclaimer !== 'string') {
    errors.push('disclaimer must be a string.')
  }

  if (!isPlainObject(doc.pricingContext)) {
    errors.push('pricingContext must be an object.')
  } else {
    const pc = doc.pricingContext
    if (pc.currency !== 'USD') errors.push('pricingContext.currency must be "USD".')
    if (!isFiniteNonNeg(pc.defaultLaborRateUsd)) errors.push('pricingContext.defaultLaborRateUsd must be finite >= 0.')
    if (!isFiniteNonNeg(pc.materialMarkupPct) || pc.materialMarkupPct > 200) {
      errors.push('pricingContext.materialMarkupPct must be finite between 0 and 200.')
    }
    if (!isFiniteNonNeg(pc.salesTaxPct) || pc.salesTaxPct > 30) {
      errors.push('pricingContext.salesTaxPct must be finite between 0 and 30.')
    }
    if (typeof pc.taxOnMarkup !== 'boolean') errors.push('pricingContext.taxOnMarkup must be a boolean.')
    if (typeof pc.regionCostFactor !== 'number' || !Number.isFinite(pc.regionCostFactor) || pc.regionCostFactor <= 0) {
      errors.push('pricingContext.regionCostFactor must be finite > 0.')
    }
  }

  if (!Array.isArray(doc.pluginsIncluded)) {
    errors.push('pluginsIncluded must be an array.')
  } else {
    doc.pluginsIncluded.forEach((p, idx) => {
      if (!isPlainObject(p)) {
        errors.push(`pluginsIncluded[${idx}] must be an object.`)
        return
      }
      if (typeof p.plugin !== 'string' || !PLUGIN_SET.has(p.plugin)) {
        errors.push(`pluginsIncluded[${idx}].plugin invalid: ${String(p.plugin)}.`)
      }
      if (typeof p.laborIncluded !== 'boolean') {
        errors.push(`pluginsIncluded[${idx}].laborIncluded must be a boolean.`)
      }
      if (!Number.isInteger(p.lineCount) || (p.lineCount as number) < 0) {
        errors.push(`pluginsIncluded[${idx}].lineCount must be a non-negative integer.`)
      }
    })
  }

  if (!Array.isArray(doc.lines)) errors.push('lines must be an array.')
  if (!Array.isArray(doc.supersededLines)) errors.push('supersededLines must be an array.')
  if (!Array.isArray(doc.diagnostics)) {
    errors.push('diagnostics must be an array.')
  } else {
    doc.diagnostics.forEach((d, idx) => {
      if (!isPlainObject(d)) {
        errors.push(`diagnostics[${idx}] must be an object.`)
        return
      }
      if (d.severity !== 'info' && d.severity !== 'warning') {
        errors.push(`diagnostics[${idx}].severity must be "info" or "warning".`)
      }
      if (typeof d.code !== 'string' || !DIAGNOSTIC_CODE_SET.has(d.code)) {
        errors.push(`diagnostics[${idx}].code invalid: ${String(d.code)}.`)
      }
      if (typeof d.plugin !== 'string' || !PLUGIN_SET.has(d.plugin)) {
        errors.push(`diagnostics[${idx}].plugin invalid: ${String(d.plugin)}.`)
      }
      if (typeof d.message !== 'string' || !d.message) {
        errors.push(`diagnostics[${idx}].message must be a non-empty string.`)
      }
    })
  }

  if (!isPlainObject(doc.summary)) {
    errors.push('summary must be an object.')
  } else {
    const s = doc.summary
    const numericSummaryFields = [
      'materialSubtotalUsd',
      'markupPct',
      'markupUsd',
      'salesTaxPct',
      'salesTaxUsd',
      'laborHoursTotal',
      'laborSubtotalUsd',
      'equipmentSubtotalUsd',
      'grandTotalUsd',
    ] as const
    for (const f of numericSummaryFields) {
      if (!isFiniteNonNeg(s[f])) errors.push(`summary.${f} must be a finite non-negative number.`)
    }
    if (!Number.isInteger(s.uniqueSkuCount) || (s.uniqueSkuCount as number) < 0) {
      errors.push('summary.uniqueSkuCount must be a non-negative integer.')
    }
    if (Array.isArray(doc.lines) && s.lineCount !== doc.lines.length) {
      errors.push(`summary.lineCount (${s.lineCount}) does not match lines.length (${doc.lines.length}).`)
    }
    if (Array.isArray(doc.supersededLines) && s.supersededLineCount !== doc.supersededLines.length) {
      errors.push(
        `summary.supersededLineCount (${s.supersededLineCount}) does not match supersededLines.length (${doc.supersededLines.length}).`,
      )
    }
    const checkRollupArray = (arr: unknown, name: string) => {
      if (!Array.isArray(arr)) {
        errors.push(`summary.${name} must be an array.`)
        return
      }
      arr.forEach((b, idx) => {
        if (!isPlainObject(b)) {
          errors.push(`summary.${name}[${idx}] must be an object.`)
          return
        }
        const rec = b
        if (typeof rec.key !== 'string' || !rec.key) errors.push(`summary.${name}[${idx}].key must be non-empty.`)
        if (typeof rec.label !== 'string' || !rec.label) errors.push(`summary.${name}[${idx}].label must be non-empty.`)
        if (!Number.isInteger(rec.lineCount) || (rec.lineCount as number) < 0) {
          errors.push(`summary.${name}[${idx}].lineCount must be a non-negative integer.`)
        }
        for (const mf of ['materialUsd', 'laborHours', 'laborUsd', 'equipmentUsd', 'subtotalUsd'] as const) {
          if (!isFiniteNonNeg(rec[mf])) errors.push(`summary.${name}[${idx}].${mf} must be finite >= 0.`)
        }
      })
    }
    const rollupArrays = ['byTrade', 'byCsiDivision', 'byUniFormat', 'byCostScope', 'byLevel', 'byRoom'] as const
    for (const key of rollupArrays) {
      checkRollupArray(s[key], key)
    }
    if (s.byPhase !== undefined) {
      checkRollupArray(s.byPhase, 'byPhase')
    }
    if (
      isFiniteNonNeg(s.materialSubtotalUsd) &&
      isFiniteNonNeg(s.markupUsd) &&
      isFiniteNonNeg(s.salesTaxUsd) &&
      isFiniteNonNeg(s.laborSubtotalUsd) &&
      isFiniteNonNeg(s.equipmentSubtotalUsd) &&
      isFiniteNonNeg(s.grandTotalUsd)
    ) {
      const expectedGrand =
        s.materialSubtotalUsd + s.markupUsd + s.salesTaxUsd + s.laborSubtotalUsd + s.equipmentSubtotalUsd
      if (Math.abs(expectedGrand - s.grandTotalUsd) > 0.02) {
        errors.push(
          `summary.grandTotalUsd (${s.grandTotalUsd.toFixed(2)}) does not reconcile with component subtotals (${expectedGrand.toFixed(2)}).`,
        )
      }
    }
  }

  const checkLine = (line: unknown, label: string) => {
    if (!isPlainObject(line)) {
      errors.push(`${label} must be an object.`)
      return
    }
    const l = line
    if (typeof l.lineId !== 'string' || !l.lineId) errors.push(`${label}.lineId must be a non-empty string.`)
    const cls = l.classification
    if (!isPlainObject(cls)) {
      errors.push(`${label}.classification is required.`)
    } else {
      if (typeof cls.csiMasterFormat !== 'string' || !CSI_6_DIGIT_RE.test(cls.csiMasterFormat)) {
        errors.push(`${label}.classification.csiMasterFormat must match "XX XX XX" (got ${String(cls.csiMasterFormat)}).`)
      }
      if (typeof cls.csiDivision !== 'string' || !CSI_2_DIGIT_RE.test(cls.csiDivision)) {
        errors.push(`${label}.classification.csiDivision must match "XX" (got ${String(cls.csiDivision)}).`)
      }
      if (typeof cls.csiDivisionTitle !== 'string' || !cls.csiDivisionTitle) {
        errors.push(`${label}.classification.csiDivisionTitle must be a non-empty string.`)
      }
      if (typeof cls.uniFormat !== 'string' || cls.uniFormat.length < 4) {
        errors.push(`${label}.classification.uniFormat must be a valid UniFormat code.`)
      }
      if (typeof cls.trade !== 'string' || !TRADE_SET.has(cls.trade)) {
        errors.push(`${label}.classification.trade invalid: ${String(cls.trade)}.`)
      }
      if (typeof cls.category !== 'string' || !cls.category) {
        errors.push(`${label}.classification.category must be a non-empty string.`)
      }
    }
    const id = l.identity
    if (!isPlainObject(id) || typeof id.sku !== 'string' || !id.sku || typeof id.name !== 'string' || !id.name) {
      errors.push(`${label}.identity must include non-empty sku and name.`)
    }
    const cost = l.cost
    if (!isPlainObject(cost)) {
      errors.push(`${label}.cost is required.`)
    } else {
      const numericCostFields = [
        'quantity',
        'wastePct',
        'unitMaterialUsd',
        'extendedMaterialUsd',
        'laborHoursPerUnit',
        'extendedLaborHours',
        'laborRateUsd',
        'extendedLaborUsd',
        'unitEquipmentUsd',
        'extendedEquipmentUsd',
        'extendedTotalUsd',
      ] as const
      for (const f of numericCostFields) {
        if (!isFiniteNonNeg(cost[f])) errors.push(`${label}.cost.${f} must be finite non-negative.`)
      }
      if (isFiniteNonNeg(cost.wastePct) && cost.wastePct > 100) {
        errors.push(`${label}.cost.wastePct must be <= 100.`)
      }
      if (typeof cost.unit !== 'string' || !UNIT_SET.has(cost.unit)) {
        errors.push(`${label}.cost.unit invalid: ${String(cost.unit)}.`)
      }
    }
    const prov = l.provenance
    if (!isPlainObject(prov)) {
      errors.push(`${label}.provenance is required.`)
    } else {
      if (typeof prov.sourcePlugin !== 'string' || !PLUGIN_SET.has(prov.sourcePlugin)) {
        errors.push(`${label}.provenance.sourcePlugin invalid: ${String(prov.sourcePlugin)}.`)
      }
      if (typeof prov.costScope !== 'string' || !SCOPE_SET.has(prov.costScope)) {
        errors.push(`${label}.provenance.costScope invalid: ${String(prov.costScope)}.`)
      }
      if (!isStringArray(prov.nodeIds)) errors.push(`${label}.provenance.nodeIds must be a string[].`)
      if (!isStringArray(prov.levels)) errors.push(`${label}.provenance.levels must be a string[].`)
      if (!isStringArray(prov.rooms)) errors.push(`${label}.provenance.rooms must be a string[].`)
      if (
        prov.replacesLineIds !== undefined &&
        (!Array.isArray(prov.replacesLineIds) || prov.replacesLineIds.some((x) => typeof x !== 'string' || !x.trim()))
      ) {
        errors.push(`${label}.provenance.replacesLineIds must be an array of non-empty strings.`)
      }
      if (prov.supersededAt !== undefined && !isValidIsoTimestamp(prov.supersededAt)) {
        errors.push(`${label}.provenance.supersededAt must be a valid ISO-8601 timestamp string.`)
      }
    }
    if (l.temporal !== undefined) {
      if (!isPlainObject(l.temporal)) {
        errors.push(`${label}.temporal must be an object.`)
      } else {
        const tm = l.temporal
        if (typeof tm.phaseId !== 'string' || !PHASE_SET.has(tm.phaseId)) {
          errors.push(`${label}.temporal.phaseId invalid: ${String(tm.phaseId)}.`)
        }
        if (typeof tm.phaseName !== 'string' || !tm.phaseName) {
          errors.push(`${label}.temporal.phaseName must be a non-empty string.`)
        }
        if (!Number.isInteger(tm.phaseOrder) || (tm.phaseOrder as number) < 0) {
          errors.push(`${label}.temporal.phaseOrder must be a non-negative integer.`)
        }
        if (!Number.isInteger(tm.plannedStartDay) || (tm.plannedStartDay as number) < 0) {
          errors.push(`${label}.temporal.plannedStartDay must be a non-negative integer.`)
        }
        if (!Number.isInteger(tm.plannedEndDay) || (tm.plannedEndDay as number) < 0) {
          errors.push(`${label}.temporal.plannedEndDay must be a non-negative integer.`)
        }
        if (!Number.isInteger(tm.leadTimeDays) || (tm.leadTimeDays as number) < 0) {
          errors.push(`${label}.temporal.leadTimeDays must be a non-negative integer.`)
        }
        if (!Number.isInteger(tm.orderByDay)) {
          errors.push(`${label}.temporal.orderByDay must be a finite integer.`)
        }
        if (typeof tm.status !== 'string' || !STATUS_SET.has(tm.status)) {
          errors.push(`${label}.temporal.status invalid: ${String(tm.status)}.`)
        }
        if (tm.validFrom !== undefined && !isValidIsoTimestamp(tm.validFrom)) {
          errors.push(`${label}.temporal.validFrom must be a valid ISO-8601 timestamp string.`)
        }
        if (tm.validTo !== undefined && !isValidIsoTimestamp(tm.validTo)) {
          errors.push(`${label}.temporal.validTo must be a valid ISO-8601 timestamp string.`)
        }
      }
    }
    if (l.partRef !== undefined) {
      if (!isPlainObject(l.partRef)) {
        errors.push(`${label}.partRef must be an object.`)
      } else {
        const pr = l.partRef
        if (typeof pr.canonicalPartId !== 'string' || !pr.canonicalPartId) {
          errors.push(`${label}.partRef.canonicalPartId must be a non-empty string.`)
        }
        if (pr.externalPartId !== undefined && (typeof pr.externalPartId !== 'string' || !pr.externalPartId)) {
          errors.push(`${label}.partRef.externalPartId must be a non-empty string.`)
        }
        if (pr.externalProductId !== undefined && (typeof pr.externalProductId !== 'string' || !pr.externalProductId)) {
          errors.push(`${label}.partRef.externalProductId must be a non-empty string.`)
        }
        if (pr.productSource !== undefined && (typeof pr.productSource !== 'string' || !pr.productSource)) {
          errors.push(`${label}.partRef.productSource must be a non-empty string.`)
        }
        if (pr.equivalentSkus !== undefined && !isStringArray(pr.equivalentSkus)) {
          errors.push(`${label}.partRef.equivalentSkus must be a string[].`)
        }
      }
    }
  }

  if (Array.isArray(doc.lines)) {
    const seenLineIds = new Set<string>()
    doc.lines.forEach((l, i) => {
      checkLine(l, `lines[${i}]`)
      if (isPlainObject(l) && typeof l.lineId === 'string') {
        const normalizedId = l.lineId.trim()
        if (normalizedId) {
          if (seenLineIds.has(normalizedId)) {
            errors.push(`lines[${i}].lineId duplicate: "${l.lineId}".`)
          } else {
            seenLineIds.add(normalizedId)
          }
        }
      }
    })
  }
  if (Array.isArray(doc.supersededLines)) {
    const seenSupersededIds = new Set<string>()
    doc.supersededLines.forEach((l, i) => {
      checkLine(l, `supersededLines[${i}]`)
      if (isPlainObject(l) && typeof l.lineId === 'string') {
        const normalizedId = l.lineId.trim()
        if (normalizedId) {
          if (seenSupersededIds.has(normalizedId)) {
            errors.push(`supersededLines[${i}].lineId duplicate: "${l.lineId}".`)
          } else {
            seenSupersededIds.add(normalizedId)
          }
        }
      }
    })
  }

  return { valid: errors.length === 0, errors }
}

/**
 * Validate and narrow a `PascalBomDocument`, throwing an Error with all violations on failure.
 */
export function assertValidPascalBomDocument(
  value: unknown,
  options: BomValidationOptions = {},
): PascalBomDocument {
  const res = validatePascalBomDocument(value, options)
  if (!res.valid) {
    throw new Error(`Invalid PascalBomDocument (${res.errors.length} error(s)):\n  - ${res.errors.join('\n  - ')}`)
  }
  return value as PascalBomDocument
}

export type BomMigrationResult =
  | {
      readonly ok: true
      readonly document: PascalBomDocument
      readonly migratedFrom: string
      readonly notes: readonly string[]
    }
  | {
      readonly ok: false
      readonly errors: readonly string[]
    }

/**
 * Upgrade / normalize any compatible `pascal-bom/1.x` document (including early drafts missing
 * additive optional fields like `$schema`, `taxOnMarkup`, `regionCostFactor`, `supersededLines`,
 * or `diagnostics`) into a strictly validated `PascalBomDocument`.
 */
export function migratePascalBomDocument(raw: unknown): BomMigrationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['Input BOM payload must be a non-null JSON object.'] }
  }
  const obj = raw as Record<string, unknown>
  const rawVer = typeof obj.schemaVersion === 'string' ? obj.schemaVersion.trim() : ''
  const parsed = parseBomSchemaVersion(rawVer)
  if (!parsed) {
    return {
      ok: false,
      errors: [`Unsupported or malformed schemaVersion "${rawVer}". Expected "pascal-bom/1.x".`],
    }
  }
  if (parsed.major !== PASCAL_BOM_SCHEMA_MAJOR) {
    return {
      ok: false,
      errors: [
        `Incompatible major schemaVersion "${rawVer}" (runtime supports major ${PASCAL_BOM_SCHEMA_MAJOR}.x).`,
      ],
    }
  }

  const notes: string[] = []
  if (obj.pricingContext !== undefined && !isPlainObject(obj.pricingContext)) {
    return { ok: false, errors: ['pricingContext must be a plain JSON object.'] }
  }
  if (obj.summary !== undefined && !isPlainObject(obj.summary)) {
    return { ok: false, errors: ['summary must be a plain JSON object.'] }
  }
  const pcRaw = (isPlainObject(obj.pricingContext) ? obj.pricingContext : {}) as Record<string, unknown>

  const normalizedPc: Record<string, unknown> = {
    ...pcRaw,
    currency: pcRaw.currency ?? 'USD',
    defaultLaborRateUsd: typeof pcRaw.defaultLaborRateUsd === 'number' ? pcRaw.defaultLaborRateUsd : 110,
    materialMarkupPct: typeof pcRaw.materialMarkupPct === 'number' ? pcRaw.materialMarkupPct : 0,
    salesTaxPct: typeof pcRaw.salesTaxPct === 'number' ? pcRaw.salesTaxPct : 0,
    taxOnMarkup: pcRaw.taxOnMarkup === undefined ? false : pcRaw.taxOnMarkup,
    regionCostFactor: pcRaw.regionCostFactor === undefined ? 1 : pcRaw.regionCostFactor,
  }
  if (pcRaw.taxOnMarkup === undefined) notes.push('Defaulted missing pricingContext.taxOnMarkup to false.')
  if (pcRaw.regionCostFactor === undefined) notes.push('Defaulted missing pricingContext.regionCostFactor to 1.')

  const supersededLines = Array.isArray(obj.supersededLines) ? obj.supersededLines : []
  if (!Array.isArray(obj.supersededLines)) notes.push('Initialized missing supersededLines to [].')

  const diagnostics = Array.isArray(obj.diagnostics) ? obj.diagnostics : []
  if (!Array.isArray(obj.diagnostics)) notes.push('Initialized missing diagnostics to [].')

  const summaryRaw = (isPlainObject(obj.summary) ? obj.summary : {}) as Record<string, unknown>
  const normalizedSummary: Record<string, unknown> = {
    ...summaryRaw,
    supersededLineCount:
      typeof summaryRaw.supersededLineCount === 'number' ? summaryRaw.supersededLineCount : supersededLines.length,
    equipmentSubtotalUsd:
      typeof summaryRaw.equipmentSubtotalUsd === 'number' ? summaryRaw.equipmentSubtotalUsd : 0,
  }

  const upgraded: Record<string, unknown> = {
    $schema: typeof obj.$schema === 'string' && obj.$schema ? obj.$schema : PASCAL_BOM_SCHEMA_URI,
    ...obj,
    schemaVersion: rawVer,
    pricingContext: normalizedPc,
    supersededLines,
    diagnostics,
    summary: normalizedSummary,
    disclaimer: typeof obj.disclaimer === 'string' ? obj.disclaimer : '',
  }
  if (typeof obj.$schema !== 'string') notes.push(`Attached $schema URI (${PASCAL_BOM_SCHEMA_URI}).`)

  const validation = validatePascalBomDocument(upgraded)
  if (!validation.valid) {
    return { ok: false, errors: validation.errors }
  }
  return {
    ok: true,
    document: upgraded as unknown as PascalBomDocument,
    migratedFrom: rawVer,
    notes,
  }
}
