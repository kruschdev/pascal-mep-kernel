/**
 * Canonical Unified Bill of Materials Types (`pascal-bom/1.0`) for `@kruschdev/pascal-mep-kernel/bom`.
 * Pure zero-dependency TypeScript (`INV-MEP-01` / `INV-BOM-01`).
 */

export const PASCAL_BOM_SCHEMA_MAJOR = 1 as const
export const PASCAL_BOM_SCHEMA_MINOR = 1 as const
export const PASCAL_BOM_SCHEMA_VERSION = 'pascal-bom/1.1' as const
export const PASCAL_BOM_SCHEMA_URI = 'https://krusch.dev/schemas/pascal-bom/1.1.json' as const

export const BOM_LIFECYCLE_STATUSES = [
  'planned',
  'ordered',
  'on-site',
  'installed',
  'inspected',
  'superseded',
] as const

export type BomLifecycleStatus = (typeof BOM_LIFECYCLE_STATUSES)[number]

export const BOM_PHASE_IDS = [
  'P00-site',
  'P01-foundation',
  'P02-framing',
  'P03-envelope',
  'P04-mep-rough',
  'P05-insulation',
  'P06-surfaces',
  'P07-finish-skus',
  'P08-furnishings',
  'P09-commissioning',
] as const

export type BomPhaseId = (typeof BOM_PHASE_IDS)[number]

export interface BomTemporalMetadata {
  readonly phaseId: BomPhaseId
  readonly phaseName: string
  readonly phaseOrder: number
  /** Project-relative construction day (0-indexed) when installation starts. */
  readonly plannedStartDay: number
  /** Project-relative construction day when installation finishes. */
  readonly plannedEndDay: number
  readonly actualStartDay?: number
  readonly actualEndDay?: number
  /** Supplier procurement lead time in calendar days before `plannedStartDay`. */
  readonly leadTimeDays: number
  /** Latest day to place purchase order (`plannedStartDay - leadTimeDays`). */
  readonly orderByDay: number
  readonly status: BomLifecycleStatus
  /** Optional bitemporal valid-time bounds (ISO-8601) for price/spec/model time-travel. */
  readonly validFrom?: string
  readonly validTo?: string
}

export interface BomPartReference {
  /** Canonical cross-trade catalog part ID (e.g., `"part:224113:KOH-K3999-EL"`, or caller-owned `externalPartId`). */
  readonly canonicalPartId: string
  /** Caller-owned part ID injected from an external estimate/procurement workflow (preserved verbatim, never minted by trades). */
  readonly externalPartId?: string
  /** Caller-owned chosen product ID (e.g., supplier/ERP/estimate product key). */
  readonly externalProductId?: string
  /** Origin system that supplied the injected part/product (e.g., `"estimate-workflow"`, `"3rd-party-erp"`). */
  readonly productSource?: string
  /** Cross-trade ontology concept (e.g., `"concept:fixture:water-closet"`). */
  readonly ontologyConcept?: string
  /** Scene or price-book revision tag (e.g., `"rev-1"`). */
  readonly revisionId?: string
  readonly equivalentSkus?: readonly string[]
}

/**
 * Chosen product metadata supplied by a caller / 3rd-party estimate workflow.
 * When bound to a trade line, overrides plugin-generated product identity and unit pricing.
 */
export interface InjectedPartProduct {
  readonly sku: string
  readonly name: string
  readonly manufacturer?: string
  readonly series?: string
  readonly nominalCallout?: string
  readonly cadSlug?: string
  readonly pascalSkuId?: string
  readonly specUrl?: string
  readonly unitMaterialUsd?: number
  readonly laborHoursPerUnit?: number
  readonly laborRateUsd?: number
  readonly unitEquipmentUsd?: number
  readonly leadTimeDays?: number
  readonly externalProductId?: string
  readonly productSource?: string
}

/**
 * Caller-owned part specification injected into trade plugins / `mergePascalBoms()`.
 * Preserves caller-assigned `partId` and chosen `product` instead of minting plugin-internal IDs.
 */
export interface CallerInjectedPart {
  /** Caller-owned stable part ID (preserved verbatim as `partRef.externalPartId` & `partRef.canonicalPartId`). */
  readonly partId: string
  /** Optional chosen product from the caller's catalog or estimate workflow. */
  readonly product?: InjectedPartProduct
  /** Deterministic selectors matching this caller part to generated trade lines. */
  readonly match?: {
    readonly nodeIds?: readonly string[]
    /** Opt-in to also match `provenance.linkedNodeIds` (default false — primary `nodeIds` only). */
    readonly includeLinkedNodeIds?: boolean
    readonly sku?: string
    readonly dedupeKey?: string
    readonly trade?: BomTradeId
    readonly costScope?: BomCostScope
    readonly category?: string
    readonly csiMasterFormat?: string
  }
  /** Allow this caller part to bind to multiple matching lines (default false — strict 1:1 binding). */
  readonly allowMultipleMatches?: boolean
  readonly revisionId?: string
  readonly validFrom?: string
  readonly notes?: string
}

export const BOM_PLUGIN_IDS = [
  'pascal-plugin-structural',
  'pascal-plugin-plumbing',
  'pascal-plugin-hvac',
  'pascal-plugin-electrical',
  'pascal-plugin-surfaces',
  'pascal-plugin-furnishings',
  'pascal-plugin-catalog',
  'custom',
] as const

export type BomPluginId = (typeof BOM_PLUGIN_IDS)[number]

export const BOM_TRADE_IDS = [
  'structural',
  'plumbing',
  'hvac',
  'electrical',
  'surfaces',
  'fenestration',
  'fixtures',
  'furnishings',
  'outdoor',
] as const

export type BomTradeId = (typeof BOM_TRADE_IDS)[number]

/**
 * Normalized construction Units of Measure (AEC / UCUM-aligned).
 * Stock-length or pack specifics (e.g., `"10ft stick"`, `"25 ft coil"`) go in `unitLabel`.
 */
export const BOM_UNITS = [
  'ea',
  'lf',
  'sf',
  'sy',
  'cy',
  'cf',
  'lb',
  'gal',
  'box',
  'bag',
  'roll',
  'stick',
  'sheet',
  'panel',
  'bundle',
  'sq',
  'coil',
  'ls',
  'hr',
] as const

export type BomUnit = (typeof BOM_UNITS)[number]

/**
 * Governs cross-plugin deduplication precedence during `mergePascalBoms()`.
 * On overlapping physical nodes: `finish-sku` > `site-built` > `assembly` > `allowance`.
 * `rough-in`, `consumable`, and `service` never conflict with `finish-sku`.
 */
export const BOM_COST_SCOPES = [
  'finish-sku',
  'rough-in',
  'site-built',
  'assembly',
  'allowance',
  'consumable',
  'service',
] as const

export type BomCostScope = (typeof BOM_COST_SCOPES)[number]

export type BomDedupePolicy = 'supersede-allowances' | 'strict-node-id-only' | 'none'

export interface BomClassification {
  /** 6-digit CSI MasterFormat 2020 code, e.g. `"22 41 13"`. */
  readonly csiMasterFormat: string
  /** 2-digit CSI Division derived from `csiMasterFormat`, e.g. `"22"`. */
  readonly csiDivision: string
  /** Human-readable CSI division title, e.g. `"Plumbing"`. */
  readonly csiDivisionTitle: string
  /** ASTM UniFormat II Level-3 assembly code, e.g. `"D2010"`. */
  readonly uniFormat: string
  readonly trade: BomTradeId
  /** Plugin-native grouping category (e.g., `"Fixtures"`, `"Framing Lumber"`). */
  readonly category: string
  /** Optional retail hierarchy (e.g., `"Bath > Toilets > Two-Piece Toilets"`). */
  readonly retailCategory?: string
}

export interface BomItemIdentity {
  /** Stable SKU or deterministic trade part code (e.g., `"KOH-K3999-EL"`, `"ELC-BOX-1G-STD"`). */
  readonly sku: string
  readonly name: string
  readonly manufacturer?: string
  readonly series?: string
  /** Architectural/trade callout, e.g. `"3050 (3'-0\" x 5'-0\")"` or `"2x6 DF#2 9ft"`. */
  readonly nominalCallout?: string
  /** Linked SolidCraft or plugin B-Rep CAD asset slug. */
  readonly cadSlug?: string
  /** Cross-plugin bridge SKU key (e.g., `"sv-clay-brick"`). */
  readonly pascalSkuId?: string
  /** Applicable building code citation, e.g. `"IRC R302.11"`, `"NEC 210.8"`. */
  readonly codeRef?: string
  readonly specUrl?: string
}

export interface BomCostBreakdown {
  readonly quantity: number
  /** Waste/overage percentage already baked into `quantity` (0 if none). */
  readonly wastePct: number
  readonly unit: BomUnit
  /** Optional display unit when stock sizing matters, e.g. `"stick (10ft)"`, `"25 ft coil"`. */
  readonly unitLabel?: string
  readonly unitMaterialUsd: number
  readonly extendedMaterialUsd: number
  readonly laborHoursPerUnit: number
  readonly extendedLaborHours: number
  readonly laborRateUsd: number
  readonly extendedLaborUsd: number
  /** Heavy equipment / drilling / special-inspection unit cost (default 0). */
  readonly unitEquipmentUsd: number
  readonly extendedEquipmentUsd: number
  /** `extendedMaterialUsd + extendedLaborUsd + extendedEquipmentUsd` (pre-markup, pre-tax). */
  readonly extendedTotalUsd: number
}

export interface BomProvenance {
  readonly sourcePlugin: BomPluginId
  readonly costScope: BomCostScope
  /** Scene graph node IDs that generated this line. */
  readonly nodeIds: readonly string[]
  /** Optional cross-plugin node IDs this line coordinates with (e.g., catalog SKU <-> plumbing fixture). */
  readonly linkedNodeIds?: readonly string[]
  readonly levels: readonly string[]
  readonly rooms: readonly string[]
  /** Deterministic key used to detect finish-sku vs allowance overlap across plugins. */
  readonly dedupeKey?: string
  /** Underlying plugin-generated `lineId`s replaced when a caller-injected part binds onto a trade line. */
  readonly replacesLineIds?: readonly string[]
  /** Populated only on entries moved to `supersededLines`. */
  readonly supersededByLineId?: string
  readonly supersededReason?: string
  /** ISO-8601 timestamp recorded when this line was superseded or removed. */
  readonly supersededAt?: string
}

export interface PascalBomLine {
  /** Deterministic stable ID (`${sourcePlugin}:${costScope}:${sku}:${csiMasterFormat}`). */
  readonly lineId: string
  readonly classification: BomClassification
  readonly identity: BomItemIdentity
  readonly cost: BomCostBreakdown
  readonly provenance: BomProvenance
  /** 4D construction phasing, procurement lead time, and bitemporal validity (`pascal-bom/1.1`). */
  readonly temporal?: BomTemporalMetadata
  /** Bidirectional cross-trade catalog & ontology linkage (`pascal-bom/1.1`). */
  readonly partRef?: BomPartReference
  readonly notes?: string
}

/**
 * Ergonomic input accepted by `createBomLine()` — derived classification and extended
 * cost totals are calculated deterministically and sanitized against `NaN`/`Infinity`.
 */
export interface PascalBomLineInput {
  readonly sourcePlugin: BomPluginId
  readonly trade: BomTradeId
  readonly category: string
  readonly costScope: BomCostScope
  readonly sku: string
  readonly name: string
  readonly quantity: number
  readonly unit: BomUnit | string
  readonly unitLabel?: string
  readonly wastePct?: number
  readonly unitMaterialUsd?: number
  readonly extendedMaterialUsd?: number
  readonly laborHoursPerUnit?: number
  readonly extendedLaborHours?: number
  readonly laborRateUsd?: number
  readonly extendedLaborUsd?: number
  readonly unitEquipmentUsd?: number
  readonly extendedEquipmentUsd?: number
  readonly csiMasterFormat?: string
  readonly uniFormat?: string
  readonly retailCategory?: string
  readonly manufacturer?: string
  readonly series?: string
  readonly nominalCallout?: string
  readonly cadSlug?: string
  readonly pascalSkuId?: string
  readonly codeRef?: string
  readonly specUrl?: string
  readonly nodeIds?: readonly string[]
  readonly linkedNodeIds?: readonly string[]
  readonly levels?: readonly string[]
  readonly rooms?: readonly string[]
  readonly dedupeKey?: string
  readonly replacesLineIds?: readonly string[]
  readonly temporal?: Partial<BomTemporalMetadata>
  readonly partRef?: Partial<BomPartReference>
  readonly notes?: string
}

export interface BomDiagnostic {
  readonly severity: 'info' | 'warning'
  readonly code:
    | 'UNKNOWN_SKU_NODE'
    | 'ZERO_UNIT_PRICE'
    | 'ALLOWANCE_SUPERSEDED'
    | 'UNMAPPED_CSI_FALLBACK'
    | 'LABOR_EXCLUDED_PLUGIN'
    | 'EXTERNAL_PART_BOUND'
    | 'PART_REMOVED_SUPERSEDED'
  readonly plugin: BomPluginId
  readonly message: string
  readonly nodeIds?: readonly string[]
}

/**
 * Plugin-level BOM output consumed by `mergePascalBoms()`.
 */
export interface PascalBomFragment {
  readonly plugin: BomPluginId
  readonly pluginVersion?: string
  readonly laborIncluded: boolean
  readonly lines: readonly PascalBomLine[]
  readonly diagnostics?: readonly BomDiagnostic[]
}

export interface BomPricingContext {
  readonly currency: 'USD'
  readonly defaultLaborRateUsd: number
  readonly laborRateByTradeUsd?: Readonly<Partial<Record<BomTradeId, number>>>
  readonly materialMarkupPct: number
  readonly salesTaxPct: number
  /** When true, sales tax applies to `material + markup`; default false (material only). */
  readonly taxOnMarkup: boolean
  /** Regional cost multiplier (default 1.0). */
  readonly regionCostFactor: number
  readonly priceOverridesBySku?: Readonly<Record<string, number>>
  readonly codeEditions?: Readonly<Partial<Record<'irc' | 'ipc' | 'imc' | 'nec' | 'iecc', string>>>
  readonly climateZone?: string
}

export interface BomProjectMeta {
  readonly name?: string
  readonly address?: string
  readonly sceneHash?: string
  readonly revisionId?: string
  readonly projectStartIso?: string
}

export interface MergeBomOptions {
  readonly project?: BomProjectMeta
  readonly generatedAt?: string
  readonly dedupePolicy?: BomDedupePolicy
  readonly defaultLaborRateUsd?: number
  readonly laborRateByTradeUsd?: Readonly<Partial<Record<BomTradeId, number>>>
  readonly materialMarkupPct?: number
  readonly salesTaxPct?: number
  readonly taxOnMarkup?: boolean
  readonly regionCostFactor?: number
  readonly priceOverridesBySku?: Readonly<Record<string, number>>
  readonly codeEditions?: Readonly<Partial<Record<'irc' | 'ipc' | 'imc' | 'nec' | 'iecc', string>>>
  readonly climateZone?: string
  readonly disclaimer?: string
  /** Caller-supplied part IDs & chosen products injected from an external estimate workflow. */
  readonly injectedParts?: readonly CallerInjectedPart[]
  /**
   * Previous BOM snapshot to reconcile against. Removed parts are retained in `supersededLines`
   * with `temporal.status = 'superseded'`, `temporal.validTo`, and `provenance.supersededAt`
   * timestamps rather than being deleted.
   */
  readonly previousDocument?: Pick<PascalBomDocument, 'lines' | 'supersededLines'>
  /** Explicit ISO-8601 timestamp applied to newly superseded/removed parts (defaults to `generatedAt`). */
  readonly supersededAt?: string
  /** Assert `validatePascalBomDocument` on the merged output before returning (default: true). */
  readonly validate?: boolean
}

export interface BomRollupBucket {
  readonly key: string
  readonly label: string
  readonly lineCount: number
  readonly materialUsd: number
  readonly laborHours: number
  readonly laborUsd: number
  readonly equipmentUsd: number
  readonly subtotalUsd: number
}

export interface PascalBomSummary {
  readonly lineCount: number
  readonly uniqueSkuCount: number
  readonly supersededLineCount: number
  readonly materialSubtotalUsd: number
  readonly markupPct: number
  readonly markupUsd: number
  readonly salesTaxPct: number
  readonly salesTaxUsd: number
  readonly laborHoursTotal: number
  readonly laborSubtotalUsd: number
  readonly equipmentSubtotalUsd: number
  /** `materialSubtotalUsd + markupUsd + salesTaxUsd + laborSubtotalUsd + equipmentSubtotalUsd`. */
  readonly grandTotalUsd: number
  readonly byTrade: readonly BomRollupBucket[]
  readonly byCsiDivision: readonly BomRollupBucket[]
  readonly byUniFormat: readonly BomRollupBucket[]
  readonly byCostScope: readonly BomRollupBucket[]
  readonly byLevel: readonly BomRollupBucket[]
  readonly byRoom: readonly BomRollupBucket[]
  /** 4D construction phase rollup (`pascal-bom/1.1`). */
  readonly byPhase?: readonly BomRollupBucket[]
}

export interface PascalBomDocument {
  readonly $schema?: string
  readonly schemaVersion: typeof PASCAL_BOM_SCHEMA_VERSION | `pascal-bom/1.${number}`
  readonly generatedAt: string
  readonly project?: BomProjectMeta
  readonly pricingContext: BomPricingContext
  readonly pluginsIncluded: readonly {
    readonly plugin: BomPluginId
    readonly pluginVersion?: string
    readonly laborIncluded: boolean
    readonly lineCount: number
  }[]
  readonly lines: readonly PascalBomLine[]
  readonly supersededLines: readonly PascalBomLine[]
  readonly summary: PascalBomSummary
  readonly diagnostics: readonly BomDiagnostic[]
  readonly disclaimer: string
}

export type BomCsvView = 'contractor' | 'procurement' | 'summary-by-csi'

/**
 * Pure intermediate IFC4 `IfcCostSchedule` / `IfcCostItem` tree for openBIM STEP exporters.
 */
export interface IfcCostValueSpec {
  readonly name: 'Material' | 'Labor' | 'Equipment' | 'Markup' | 'SalesTax' | 'Total'
  readonly appliedValueUsd: number
  readonly unitBasis?: {
    readonly quantity: number
    readonly unit: BomUnit
  }
}

export interface IfcCostItemSpec {
  readonly identification: string
  readonly name: string
  readonly description?: string
  readonly csiMasterFormat: string
  readonly uniFormat?: string
  readonly quantity?: number
  readonly unit?: BomUnit
  readonly quantityKind?: 'IfcQuantityCount' | 'IfcQuantityLength' | 'IfcQuantityArea' | 'IfcQuantityVolume' | 'IfcQuantityWeight' | 'IfcQuantityTime'
  readonly costValues: readonly IfcCostValueSpec[]
  readonly linkedNodeIds?: readonly string[]
  readonly children: readonly IfcCostItemSpec[]
}

export interface IfcCostScheduleSpec {
  readonly predefinedType: 'BUDGET' | 'ESTIMATE' | 'PRICEDBILLOFQUANTITIES'
  readonly name: string
  readonly status: string
  readonly updateDate: string
  readonly currency: 'USD'
  readonly grandTotalUsd: number
  readonly rootItems: readonly IfcCostItemSpec[]
}
