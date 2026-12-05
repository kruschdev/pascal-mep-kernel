/**
 * Deterministic Unified BOM Builder, Cross-Plugin Deduplication & 6-Facet Rollup Engine.
 * Pure zero-dependency TypeScript (`INV-MEP-01`, `INV-BOM-03..07`).
 */

import { round2, round3 } from '../types'
import { buildCanonicalPartId } from './catalog-sync'
import { assertValidPascalBomDocument } from './schema'
import { inferBomTemporalMetadata } from './temporal'
import {
  BOM_TRADE_LABELS,
  CSI_DIVISION_TITLES,
  UNIFORMAT_TITLES,
  normalizeBomUnit,
  resolveClassification,
} from './taxonomy'
import {
  type BomCostScope,
  type BomDiagnostic,
  type BomPluginId,
  type BomPricingContext,
  type BomRollupBucket,
  type BomTradeId,
  type MergeBomOptions,
  PASCAL_BOM_SCHEMA_URI,
  PASCAL_BOM_SCHEMA_VERSION,
  type PascalBomDocument,
  type PascalBomFragment,
  type PascalBomLine,
  type PascalBomLineInput,
  type PascalBomSummary,
} from './types'

export const DEFAULT_BOM_DISCLAIMER =
  'Planning-level multi-trade material & labor takeoff compiled from Pascal 3D scene graph. Verify local supplier pricing, regional labor rates, permit fees, and site conditions before bidding.'

export function safeNonNeg(n: unknown, fallback = 0): number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : fallback
}

export function slugifyBomSku(prefix: string, label: string): string {
  const cleanPrefix = prefix
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, 6)
  const cleanBody = label
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
  return cleanPrefix ? `${cleanPrefix}-${cleanBody || 'ITEM'}` : cleanBody || 'ITEM'
}

function dedupeStrings(values?: readonly string[]): string[] {
  if (!values || values.length === 0) return []
  const out = new Set<string>()
  for (const v of values) {
    const trimmed = String(v ?? '').trim()
    if (trimmed) out.add(trimmed)
  }
  return [...out].sort()
}

export function buildBomLineId(
  sourcePlugin: BomPluginId,
  costScope: BomCostScope,
  sku: string,
  csiMasterFormat: string,
): string {
  const csiCompact = csiMasterFormat.replace(/\s+/g, '')
  return `${sourcePlugin}:${costScope}:${sku.trim().toUpperCase()}:${csiCompact}`
}

/**
 * Construct a normalized, strictly validated `PascalBomLine` from plugin data.
 */
export function createBomLine(input: PascalBomLineInput): PascalBomLine {
  const qty = round3(safeNonNeg(input.quantity, 0))
  const wastePct = round2(Math.min(100, safeNonNeg(input.wastePct, 0)))
  const { unit, unitLabel } = normalizeBomUnit(input.unit, input.unitLabel)
  const { classification } = resolveClassification({
    trade: input.trade,
    category: input.category,
    csiMasterFormat: input.csiMasterFormat,
    uniFormat: input.uniFormat,
    retailCategory: input.retailCategory,
  })

  const cleanName = (input.name ?? '').trim()
  const sku = (input.sku ?? '').trim() || slugifyBomSku(String(input.trade ?? '').slice(0, 3), cleanName)
  const name = cleanName || sku

  // Compute material costs cleanly (accept either unit or extended)
  let unitMaterialUsd: number
  let extendedMaterialUsd: number
  if (typeof input.unitMaterialUsd === 'number' && Number.isFinite(input.unitMaterialUsd) && input.unitMaterialUsd >= 0) {
    unitMaterialUsd = round2(input.unitMaterialUsd)
    extendedMaterialUsd =
      typeof input.extendedMaterialUsd === 'number' &&
      Number.isFinite(input.extendedMaterialUsd) &&
      input.extendedMaterialUsd >= 0
        ? round2(input.extendedMaterialUsd)
        : round2(qty * unitMaterialUsd)
  } else if (
    typeof input.extendedMaterialUsd === 'number' &&
    Number.isFinite(input.extendedMaterialUsd) &&
    input.extendedMaterialUsd >= 0
  ) {
    extendedMaterialUsd = round2(input.extendedMaterialUsd)
    unitMaterialUsd = qty > 0 ? round2(extendedMaterialUsd / qty) : 0
  } else {
    unitMaterialUsd = 0
    extendedMaterialUsd = 0
  }

  // Compute labor hours & cost
  let laborHoursPerUnit: number
  let extendedLaborHours: number
  if (
    typeof input.laborHoursPerUnit === 'number' &&
    Number.isFinite(input.laborHoursPerUnit) &&
    input.laborHoursPerUnit >= 0
  ) {
    laborHoursPerUnit = round3(input.laborHoursPerUnit)
    extendedLaborHours =
      typeof input.extendedLaborHours === 'number' &&
      Number.isFinite(input.extendedLaborHours) &&
      input.extendedLaborHours >= 0
        ? round2(input.extendedLaborHours)
        : round2(qty * laborHoursPerUnit)
  } else if (
    typeof input.extendedLaborHours === 'number' &&
    Number.isFinite(input.extendedLaborHours) &&
    input.extendedLaborHours >= 0
  ) {
    extendedLaborHours = round2(input.extendedLaborHours)
    laborHoursPerUnit = qty > 0 ? round3(extendedLaborHours / qty) : 0
  } else {
    laborHoursPerUnit = 0
    extendedLaborHours = 0
  }

  let laborRateUsd = safeNonNeg(input.laborRateUsd, 0)
  let extendedLaborUsd: number
  if (
    typeof input.extendedLaborUsd === 'number' &&
    Number.isFinite(input.extendedLaborUsd) &&
    input.extendedLaborUsd >= 0
  ) {
    extendedLaborUsd = round2(input.extendedLaborUsd)
    if (laborRateUsd === 0 && extendedLaborHours > 0) {
      laborRateUsd = round2(extendedLaborUsd / extendedLaborHours)
    }
  } else {
    extendedLaborUsd = round2(extendedLaborHours * laborRateUsd)
  }

  // Equipment cost
  let unitEquipmentUsd: number
  let extendedEquipmentUsd: number
  if (
    typeof input.unitEquipmentUsd === 'number' &&
    Number.isFinite(input.unitEquipmentUsd) &&
    input.unitEquipmentUsd >= 0
  ) {
    unitEquipmentUsd = round2(input.unitEquipmentUsd)
    extendedEquipmentUsd =
      typeof input.extendedEquipmentUsd === 'number' &&
      Number.isFinite(input.extendedEquipmentUsd) &&
      input.extendedEquipmentUsd >= 0
        ? round2(input.extendedEquipmentUsd)
        : round2(qty * unitEquipmentUsd)
  } else if (
    typeof input.extendedEquipmentUsd === 'number' &&
    Number.isFinite(input.extendedEquipmentUsd) &&
    input.extendedEquipmentUsd >= 0
  ) {
    extendedEquipmentUsd = round2(input.extendedEquipmentUsd)
    unitEquipmentUsd = qty > 0 ? round2(extendedEquipmentUsd / qty) : 0
  } else {
    unitEquipmentUsd = 0
    extendedEquipmentUsd = 0
  }

  const extendedTotalUsd = round2(extendedMaterialUsd + extendedLaborUsd + extendedEquipmentUsd)

  const nodeIds = dedupeStrings(input.nodeIds)
  const linkedNodeIds = dedupeStrings(input.linkedNodeIds)
  const levels = dedupeStrings(input.levels)
  const rooms = dedupeStrings(input.rooms)
  const dedupeKey = input.dedupeKey?.trim() ? input.dedupeKey.trim().toLowerCase() : undefined
  const temporal = inferBomTemporalMetadata(classification, input.costScope, input.temporal)
  const canonicalPartId =
    input.partRef?.canonicalPartId?.trim() || buildCanonicalPartId(classification.csiMasterFormat, sku)
  const ontologyConcept =
    input.partRef?.ontologyConcept?.trim() ||
    (dedupeKey ? `concept:${dedupeKey}` : `concept:csi:${classification.csiMasterFormat.replace(/\s+/g, '')}`)

  return {
    lineId: buildBomLineId(input.sourcePlugin, input.costScope, sku, classification.csiMasterFormat),
    classification,
    identity: {
      sku,
      name,
      ...(input.manufacturer?.trim() ? { manufacturer: input.manufacturer.trim() } : {}),
      ...(input.series?.trim() ? { series: input.series.trim() } : {}),
      ...(input.nominalCallout?.trim() ? { nominalCallout: input.nominalCallout.trim() } : {}),
      ...(input.cadSlug?.trim() ? { cadSlug: input.cadSlug.trim() } : {}),
      ...(input.pascalSkuId?.trim() ? { pascalSkuId: input.pascalSkuId.trim() } : {}),
      ...(input.codeRef?.trim() ? { codeRef: input.codeRef.trim() } : {}),
      ...(input.specUrl?.trim() ? { specUrl: input.specUrl.trim() } : {}),
    },
    cost: {
      quantity: qty,
      wastePct,
      unit,
      ...(unitLabel ? { unitLabel } : {}),
      unitMaterialUsd,
      extendedMaterialUsd,
      laborHoursPerUnit,
      extendedLaborHours,
      laborRateUsd: round2(laborRateUsd),
      extendedLaborUsd,
      unitEquipmentUsd,
      extendedEquipmentUsd,
      extendedTotalUsd,
    },
    provenance: {
      sourcePlugin: input.sourcePlugin,
      costScope: input.costScope,
      nodeIds,
      ...(linkedNodeIds.length > 0 ? { linkedNodeIds } : {}),
      levels,
      rooms,
      ...(dedupeKey ? { dedupeKey } : {}),
    },
    temporal,
    partRef: {
      canonicalPartId,
      ontologyConcept,
      ...(input.partRef?.revisionId ? { revisionId: input.partRef.revisionId } : {}),
      ...(input.partRef?.equivalentSkus ? { equivalentSkus: input.partRef.equivalentSkus } : {}),
    },
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
  }
}

function applyPricingContextToLine(line: PascalBomLine, ctx: BomPricingContext): PascalBomLine {
  const qty = line.cost.quantity
  const skuUpper = line.identity.sku.toUpperCase()
  const overrides = ctx.priceOverridesBySku
  const overridePrice =
    overrides && Object.prototype.hasOwnProperty.call(overrides, line.identity.sku)
      ? overrides[line.identity.sku]
      : overrides && Object.prototype.hasOwnProperty.call(overrides, skuUpper)
        ? overrides[skuUpper]
        : undefined

  const hasSkuOverride =
    typeof overridePrice === 'number' && Number.isFinite(overridePrice) && overridePrice >= 0
  const unitMaterialUsd = round2((hasSkuOverride ? overridePrice : line.cost.unitMaterialUsd) * ctx.regionCostFactor)
  const extendedMaterialUsd = hasSkuOverride
    ? round2(qty * unitMaterialUsd)
    : round2(line.cost.extendedMaterialUsd * ctx.regionCostFactor)

  const tradeRates = ctx.laborRateByTradeUsd
  const tradeRateOverride =
    tradeRates && Object.prototype.hasOwnProperty.call(tradeRates, line.classification.trade)
      ? tradeRates[line.classification.trade]
      : undefined
  const hasTradeOverride =
    typeof tradeRateOverride === 'number' && Number.isFinite(tradeRateOverride) && tradeRateOverride >= 0
  const effectiveLaborRate = hasTradeOverride
    ? round2(tradeRateOverride * ctx.regionCostFactor)
    : line.cost.laborRateUsd > 0
      ? round2(line.cost.laborRateUsd * ctx.regionCostFactor)
      : line.cost.extendedLaborHours > 0
        ? round2(ctx.defaultLaborRateUsd * ctx.regionCostFactor)
        : 0
  const extendedLaborUsd =
    line.cost.extendedLaborHours > 0
      ? round2(line.cost.extendedLaborHours * effectiveLaborRate)
      : round2(line.cost.extendedLaborUsd * ctx.regionCostFactor)

  const unitEquipmentUsd = round2(line.cost.unitEquipmentUsd * ctx.regionCostFactor)
  const extendedEquipmentUsd = round2(line.cost.extendedEquipmentUsd * ctx.regionCostFactor)
  const extendedTotalUsd = round2(extendedMaterialUsd + extendedLaborUsd + extendedEquipmentUsd)

  return {
    ...line,
    cost: {
      ...line.cost,
      unitMaterialUsd,
      extendedMaterialUsd,
      laborRateUsd: effectiveLaborRate,
      extendedLaborUsd,
      unitEquipmentUsd,
      extendedEquipmentUsd,
      extendedTotalUsd,
    },
  }
}

type MutableRollup = {
  key: string
  label: string
  lineCount: number
  materialUsd: number
  laborHours: number
  laborUsd: number
  equipmentUsd: number
  subtotalUsd: number
}

function addRollup(
  map: Record<string, MutableRollup>,
  key: string,
  label: string,
  cost: { materialUsd: number; laborHours: number; laborUsd: number; equipmentUsd: number; subtotalUsd: number },
): void {
  const existing = map[key]
  if (existing) {
    existing.lineCount += 1
    existing.materialUsd = round2(existing.materialUsd + cost.materialUsd)
    existing.laborHours = round2(existing.laborHours + cost.laborHours)
    existing.laborUsd = round2(existing.laborUsd + cost.laborUsd)
    existing.equipmentUsd = round2(existing.equipmentUsd + cost.equipmentUsd)
    existing.subtotalUsd = round2(existing.subtotalUsd + cost.subtotalUsd)
  } else {
    map[key] = {
      key,
      label,
      lineCount: 1,
      materialUsd: round2(cost.materialUsd),
      laborHours: round2(cost.laborHours),
      laborUsd: round2(cost.laborUsd),
      equipmentUsd: round2(cost.equipmentUsd),
      subtotalUsd: round2(cost.subtotalUsd),
    }
  }
}

function finalizeRollups(map: Record<string, MutableRollup>): BomRollupBucket[] {
  return Object.values(map).sort((a, b) => a.key.localeCompare(b.key))
}

const SCOPE_LABELS: Readonly<Record<BomCostScope, string>> = {
  'finish-sku': 'Finish SKUs (Real Products)',
  'rough-in': 'Rough-In (In-Wall / Structural)',
  'site-built': 'Site-Built Materials',
  assembly: 'Engineered Assemblies & Gear',
  allowance: 'Generic Trade Allowances',
  consumable: 'Consumables & Fasteners',
  service: 'Services & Inspections',
}

/**
 * Merge BOM fragments from any combination of Pascal plugins into a single canonical
 * `PascalBomDocument` with scope-aware deduplication, single-pass markup/tax, and 6-facet rollups.
 */
export function mergePascalBoms(
  fragments: readonly PascalBomFragment[],
  options: MergeBomOptions = {},
): PascalBomDocument {
  const dedupePolicy = options.dedupePolicy ?? 'supersede-allowances'
  const regionCostFactor =
    typeof options.regionCostFactor === 'number' && Number.isFinite(options.regionCostFactor) && options.regionCostFactor > 0
      ? options.regionCostFactor
      : 1
  const pricingContext: BomPricingContext = {
    currency: 'USD',
    defaultLaborRateUsd: round2(safeNonNeg(options.defaultLaborRateUsd, 110)),
    ...(options.laborRateByTradeUsd ? { laborRateByTradeUsd: options.laborRateByTradeUsd } : {}),
    materialMarkupPct: round2(Math.min(200, safeNonNeg(options.materialMarkupPct, 0))),
    salesTaxPct: round2(Math.min(30, safeNonNeg(options.salesTaxPct, 0))),
    taxOnMarkup: Boolean(options.taxOnMarkup),
    regionCostFactor,
    ...(options.priceOverridesBySku ? { priceOverridesBySku: options.priceOverridesBySku } : {}),
    ...(options.codeEditions ? { codeEditions: options.codeEditions } : {}),
    ...(options.climateZone ? { climateZone: options.climateZone } : {}),
  }

  const diagnostics: BomDiagnostic[] = []
  const rawLines: PascalBomLine[] = []
  const pluginsIncluded: {
    readonly plugin: BomPluginId
    readonly pluginVersion?: string
    readonly laborIncluded: boolean
    readonly lineCount: number
  }[] = []

  for (const frag of fragments) {
    if (frag.diagnostics) {
      for (const d of frag.diagnostics) diagnostics.push(d)
    }
    const validFragLines = frag.lines.filter((l) => l.cost.quantity > 0)
    pluginsIncluded.push({
      plugin: frag.plugin,
      ...(frag.pluginVersion ? { pluginVersion: frag.pluginVersion } : {}),
      laborIncluded: frag.laborIncluded,
      lineCount: validFragLines.length,
    })
    if (!frag.laborIncluded && validFragLines.length > 0) {
      diagnostics.push({
        severity: 'info',
        code: 'LABOR_EXCLUDED_PLUGIN',
        plugin: frag.plugin,
        message: `${frag.plugin} emits material-only costs (laborHours=0).`,
      })
    }
    for (const line of validFragLines) {
      const priced = applyPricingContextToLine(line, pricingContext)
      if (priced.cost.extendedTotalUsd === 0) {
        diagnostics.push({
          severity: 'warning',
          code: 'ZERO_UNIT_PRICE',
          plugin: priced.provenance.sourcePlugin,
          message: `Line ${priced.identity.sku} (${priced.identity.name}) has $0.00 extended cost.`,
          nodeIds: priced.provenance.nodeIds,
        })
      }
      rawLines.push(priced)
    }
  }

  // Stage 2: Scope-aware cross-plugin deduplication (`finish-sku` supersedes `allowance` material)
  const activeLines: PascalBomLine[] = []
  const supersededLines: PascalBomLine[] = []
  const supersededByRef = new WeakMap<PascalBomLine, PascalBomLine>()

  if (dedupePolicy === 'none') {
    activeLines.push(...rawLines)
  } else {
    // Shared mutable quantity pool per `finish-sku` line so nodeId and dedupeKey lookups never double-spend
    type FinishEntry = { readonly line: PascalBomLine; remainingQty: number }
    const finishByPrimaryNodeId = new Map<string, FinishEntry[]>()
    const finishByLinkedNodeId = new Map<string, FinishEntry[]>()
    const finishByDedupeKey = new Map<string, FinishEntry[]>()

    const pushEntry = (map: Map<string, FinishEntry[]>, key: string, entry: FinishEntry) => {
      const arr = map.get(key)
      if (arr) arr.push(entry)
      else map.set(key, [entry])
    }

    for (const line of rawLines) {
      if (line.provenance.costScope !== 'finish-sku') continue
      const entry: FinishEntry = { line, remainingQty: line.cost.quantity }
      for (const id of line.provenance.nodeIds) {
        pushEntry(finishByPrimaryNodeId, id, entry)
      }
      if (line.provenance.linkedNodeIds) {
        for (const id of line.provenance.linkedNodeIds) {
          pushEntry(finishByLinkedNodeId, id, entry)
        }
      }
      if (dedupePolicy === 'supersede-allowances' && line.provenance.dedupeKey) {
        pushEntry(finishByDedupeKey, line.provenance.dedupeKey, entry)
      }
    }

    const compatibleLinkedMatch = (finish: PascalBomLine, allowance: PascalBomLine): boolean => {
      if (finish.provenance.dedupeKey && allowance.provenance.dedupeKey) {
        return finish.provenance.dedupeKey === allowance.provenance.dedupeKey
      }
      return (
        finish.classification.csiDivision === allowance.classification.csiDivision ||
        finish.classification.trade === allowance.classification.trade
      )
    }

    for (const line of rawLines) {
      if (line.provenance.costScope !== 'allowance') {
        activeLines.push(line)
        continue
      }

      let uncoveredQty = line.cost.quantity
      let totalCoveredQty = 0
      const matchedNodeIds: string[] = []
      const supersedingSkus: string[] = []
      let firstSupersedingLineRef: PascalBomLine | undefined
      let firstSupersedingLineId: string | undefined
      let firstReason: string | undefined

      const consumeFromEntry = (entry: FinishEntry, maxQty: number, reason: string) => {
        if (uncoveredQty <= 0 || entry.remainingQty <= 0 || maxQty <= 0) return
        if (entry.line.cost.unit !== line.cost.unit) return
        const take = round3(Math.min(uncoveredQty, entry.remainingQty, maxQty))
        if (take <= 0) return
        entry.remainingQty = round3(entry.remainingQty - take)
        uncoveredQty = round3(uncoveredQty - take)
        totalCoveredQty = round3(totalCoveredQty + take)
        if (!firstSupersedingLineId) {
          firstSupersedingLineRef = entry.line
          firstSupersedingLineId = entry.line.lineId
          firstReason = reason
        }
        if (!supersedingSkus.includes(entry.line.identity.sku)) {
          supersedingSkus.push(entry.line.identity.sku)
        }
      }

      // 1. Direct primary nodeId / explicit linkedNodeId matches (capped per matched node!)
      const primaryIds = line.provenance.nodeIds
      const linkedIds = line.provenance.linkedNodeIds ?? []
      const qtyPerNode = primaryIds.length > 0 ? line.cost.quantity / primaryIds.length : line.cost.quantity

      for (const id of primaryIds) {
        if (uncoveredQty <= 0) break
        const hits = [
          ...(finishByPrimaryNodeId.get(id) ?? []),
          ...(finishByLinkedNodeId.get(id) ?? []).filter((e) => compatibleLinkedMatch(e.line, line)),
        ]
        let nodeRemaining = qtyPerNode
        for (const entry of hits) {
          if (uncoveredQty <= 0 || nodeRemaining <= 0) break
          if (entry.line.provenance.sourcePlugin === line.provenance.sourcePlugin || entry.remainingQty <= 0) continue
          const before = uncoveredQty
          consumeFromEntry(entry, nodeRemaining, `Superseded by finish SKU ${entry.line.identity.sku} on node ${id}`)
          const taken = round3(before - uncoveredQty)
          if (taken > 0) {
            nodeRemaining = round3(nodeRemaining - taken)
            if (!matchedNodeIds.includes(id)) matchedNodeIds.push(id)
          }
        }
      }

      const primarySet = new Set(primaryIds)
      const qtyPerLinkedNode = linkedIds.length > 0 ? line.cost.quantity / linkedIds.length : line.cost.quantity
      for (const id of linkedIds) {
        if (uncoveredQty <= 0) break
        if (primarySet.has(id)) continue
        const hits = [
          ...(finishByPrimaryNodeId.get(id) ?? []),
          ...(finishByLinkedNodeId.get(id) ?? []).filter((e) => compatibleLinkedMatch(e.line, line)),
        ]
        let nodeRemaining = qtyPerLinkedNode
        for (const entry of hits) {
          if (uncoveredQty <= 0 || nodeRemaining <= 0) break
          if (entry.line.provenance.sourcePlugin === line.provenance.sourcePlugin || entry.remainingQty <= 0) continue
          const before = uncoveredQty
          consumeFromEntry(
            entry,
            nodeRemaining,
            `Superseded by finish SKU ${entry.line.identity.sku} on linked node ${id}`,
          )
          const taken = round3(before - uncoveredQty)
          if (taken > 0) {
            nodeRemaining = round3(nodeRemaining - taken)
            if (!matchedNodeIds.includes(id)) matchedNodeIds.push(id)
          }
        }
      }

      // 2. Semantic `dedupeKey` matches consume from the SAME remainingQty pool
      if (uncoveredQty > 0 && dedupePolicy === 'supersede-allowances' && line.provenance.dedupeKey) {
        const entries = finishByDedupeKey.get(line.provenance.dedupeKey) ?? []
        for (const entry of entries) {
          if (uncoveredQty <= 0) break
          if (entry.line.provenance.sourcePlugin === line.provenance.sourcePlugin || entry.remainingQty <= 0) continue
          const before = uncoveredQty
          consumeFromEntry(
            entry,
            uncoveredQty,
            `Superseded via dedupeKey "${line.provenance.dedupeKey}" by finish SKU ${entry.line.identity.sku}`,
          )
          if (uncoveredQty < before && firstReason && totalCoveredQty > 0) {
            firstReason = `Superseded ${totalCoveredQty} of ${line.cost.quantity} via dedupeKey "${line.provenance.dedupeKey}" by finish SKU ${supersedingSkus.join(', ')}`
          }
        }
      }

      if (totalCoveredQty <= 0 || !firstSupersedingLineId) {
        activeLines.push(line)
        continue
      }

      const coveredQty = Math.min(line.cost.quantity, totalCoveredQty)
      const remainingQty = round3(line.cost.quantity - coveredQty)
      const ratio = line.cost.quantity > 0 ? coveredQty / line.cost.quantity : 0
      const coveredMatUsd = round2(line.cost.extendedMaterialUsd * ratio)
      const coveredLaborHrs = round2(line.cost.extendedLaborHours * ratio)
      const coveredLaborUsd = round2(line.cost.extendedLaborUsd * ratio)
      const coveredEquipUsd = round2(line.cost.extendedEquipmentUsd * ratio)
      const reason = firstReason ?? `Superseded by finish SKU ${supersedingSkus.join(', ')}`

      // 1. Archive the superseded material allowance for full auditability
      const archivedSuperseded: PascalBomLine = {
        ...line,
        cost: {
          ...line.cost,
          quantity: coveredQty,
          extendedMaterialUsd: coveredMatUsd,
          laborHoursPerUnit: 0,
          extendedLaborHours: 0,
          extendedLaborUsd: 0,
          unitEquipmentUsd: 0,
          extendedEquipmentUsd: 0,
          extendedTotalUsd: coveredMatUsd,
        },
        provenance: {
          ...line.provenance,
          supersededByLineId: firstSupersedingLineId,
          supersededReason: reason,
        },
      }
      if (firstSupersedingLineRef) {
        supersededByRef.set(archivedSuperseded, firstSupersedingLineRef)
      }
      supersededLines.push(archivedSuperseded)

      diagnostics.push({
        severity: 'info',
        code: 'ALLOWANCE_SUPERSEDED',
        plugin: line.provenance.sourcePlugin,
        message: `${line.identity.sku} (${line.identity.name}): ${reason} (-$${coveredMatUsd.toFixed(2)} material allowance; rough-in labor preserved).`,
        nodeIds: matchedNodeIds.length > 0 ? matchedNodeIds : line.provenance.nodeIds,
      })

      // 2. Preserve rough-in labor (and any equipment) with recomputed `rough-in` 4D temporal phase!
      if (coveredLaborHrs > 0 || coveredLaborUsd > 0 || coveredEquipUsd > 0) {
        activeLines.push({
          ...line,
          lineId: buildBomLineId(
            line.provenance.sourcePlugin,
            'rough-in',
            `${line.identity.sku}-LABOR`,
            line.classification.csiMasterFormat,
          ),
          identity: {
            ...line.identity,
            sku: `${line.identity.sku}-LABOR`,
            name: `${line.identity.name} (Rough-In & Install Labor Only)`,
          },
          cost: {
            ...line.cost,
            quantity: coveredQty,
            unitMaterialUsd: 0,
            extendedMaterialUsd: 0,
            extendedLaborHours: coveredLaborHrs,
            extendedLaborUsd: coveredLaborUsd,
            extendedEquipmentUsd: coveredEquipUsd,
            extendedTotalUsd: round2(coveredLaborUsd + coveredEquipUsd),
          },
          provenance: {
            ...line.provenance,
            costScope: 'rough-in',
          },
          temporal: inferBomTemporalMetadata(line.classification, 'rough-in', {
            status: line.temporal?.status,
            validFrom: line.temporal?.validFrom,
            validTo: line.temporal?.validTo,
          }),
          notes: `Material supplied by ${supersedingSkus.join(', ')}; trade rough-in labor retained.`,
        })
      }

      // 3. Keep any uncovered allowance remainder active
      if (remainingQty > 0) {
        const remMatUsd = round2(line.cost.extendedMaterialUsd - coveredMatUsd)
        const remLaborHrs = round2(line.cost.extendedLaborHours - coveredLaborHrs)
        const remLaborUsd = round2(line.cost.extendedLaborUsd - coveredLaborUsd)
        const remEquipUsd = round2(line.cost.extendedEquipmentUsd - coveredEquipUsd)
        activeLines.push({
          ...line,
          cost: {
            ...line.cost,
            quantity: remainingQty,
            extendedMaterialUsd: remMatUsd,
            extendedLaborHours: remLaborHrs,
            extendedLaborUsd: remLaborUsd,
            extendedEquipmentUsd: remEquipUsd,
            extendedTotalUsd: round2(remMatUsd + remLaborUsd + remEquipUsd),
          },
        })
      }
    }
  }

  // Stage 3: Bucket identical active lines deterministically
  const buckets = new Map<string, PascalBomLine>()
  const bucketKeyByLineRef = new WeakMap<PascalBomLine, string>()
  for (const line of activeLines) {
    const key = [
      line.provenance.sourcePlugin,
      line.provenance.costScope,
      line.identity.sku.toUpperCase(),
      line.classification.csiMasterFormat,
      line.cost.unit,
      line.cost.unitLabel ?? '',
      line.cost.unitMaterialUsd.toFixed(2),
      line.cost.laborRateUsd.toFixed(2),
      line.cost.unitEquipmentUsd.toFixed(2),
    ].join('::')
    bucketKeyByLineRef.set(line, key)

    const existing = buckets.get(key)
    if (!existing) {
      buckets.set(key, line)
    } else {
      const mergedQty = round3(existing.cost.quantity + line.cost.quantity)
      const mergedMat = round2(existing.cost.extendedMaterialUsd + line.cost.extendedMaterialUsd)
      const mergedHrs = round2(existing.cost.extendedLaborHours + line.cost.extendedLaborHours)
      const mergedLabor = round2(existing.cost.extendedLaborUsd + line.cost.extendedLaborUsd)
      const mergedEquip = round2(existing.cost.extendedEquipmentUsd + line.cost.extendedEquipmentUsd)
      const mergedTotal = round2(mergedMat + mergedLabor + mergedEquip)

      const mergedNotes = dedupeStrings([
        ...(existing.notes ? [existing.notes] : []),
        ...(line.notes ? [line.notes] : []),
      ]).join('; ')
      const mergedEquivSkus = dedupeStrings([
        ...(existing.partRef?.equivalentSkus ?? []),
        ...(line.partRef?.equivalentSkus ?? []),
      ])
      const mergedPartRef = existing.partRef
        ? {
            ...existing.partRef,
            ...(mergedEquivSkus.length > 0 ? { equivalentSkus: mergedEquivSkus } : {}),
          }
        : line.partRef

      buckets.set(key, {
        ...existing,
        cost: {
          ...existing.cost,
          quantity: mergedQty,
          extendedMaterialUsd: mergedMat,
          laborHoursPerUnit: mergedQty > 0 ? round3(mergedHrs / mergedQty) : existing.cost.laborHoursPerUnit,
          extendedLaborHours: mergedHrs,
          extendedLaborUsd: mergedLabor,
          extendedEquipmentUsd: mergedEquip,
          extendedTotalUsd: mergedTotal,
        },
        provenance: {
          ...existing.provenance,
          nodeIds: dedupeStrings([...existing.provenance.nodeIds, ...line.provenance.nodeIds]),
          ...(existing.provenance.linkedNodeIds || line.provenance.linkedNodeIds
            ? {
                linkedNodeIds: dedupeStrings([
                  ...(existing.provenance.linkedNodeIds ?? []),
                  ...(line.provenance.linkedNodeIds ?? []),
                ]),
              }
            : {}),
          levels: dedupeStrings([...existing.provenance.levels, ...line.provenance.levels]),
          rooms: dedupeStrings([...existing.provenance.rooms, ...line.provenance.rooms]),
        },
        ...(mergedPartRef ? { partRef: mergedPartRef } : {}),
        ...(mergedNotes ? { notes: mergedNotes } : {}),
      })
    }
  }

  const disambiguateLineIds = (arr: readonly PascalBomLine[]): PascalBomLine[] => {
    const used = new Set<string>()
    const seen = new Map<string, number>()
    return arr.map((item) => {
      let candidate = item.lineId
      let count = (seen.get(item.lineId) ?? 0) + 1
      if (count > 1 || used.has(candidate)) {
        while (used.has(`${item.lineId}#${count}`)) count += 1
        candidate = `${item.lineId}#${count}`
      }
      seen.set(item.lineId, count)
      used.add(candidate)
      return candidate === item.lineId ? item : { ...item, lineId: candidate }
    })
  }

  const sortedEntries = [...buckets.entries()].sort(
    ([, a], [, b]) =>
      a.classification.csiMasterFormat.localeCompare(b.classification.csiMasterFormat) ||
      a.classification.trade.localeCompare(b.classification.trade) ||
      a.identity.sku.localeCompare(b.identity.sku),
  )
  const finalLineIdByBucketKey = new Map<string, string>()
  const usedActiveIds = new Set<string>()
  const seenActiveIds = new Map<string, number>()
  const lines = sortedEntries.map(([bucketKey, item]) => {
    let candidate = item.lineId
    let count = (seenActiveIds.get(item.lineId) ?? 0) + 1
    if (count > 1 || usedActiveIds.has(candidate)) {
      while (usedActiveIds.has(`${item.lineId}#${count}`)) count += 1
      candidate = `${item.lineId}#${count}`
    }
    seenActiveIds.set(item.lineId, count)
    usedActiveIds.add(candidate)
    const finalLine = candidate === item.lineId ? item : { ...item, lineId: candidate }
    finalLineIdByBucketKey.set(bucketKey, finalLine.lineId)
    return finalLine
  })
  const remappedSuperseded = supersededLines.map((s) => {
    const targetRef = supersededByRef.get(s)
    const targetBucketKey = targetRef ? bucketKeyByLineRef.get(targetRef) : undefined
    const resolvedFinalId = targetBucketKey ? finalLineIdByBucketKey.get(targetBucketKey) : undefined
    return resolvedFinalId && resolvedFinalId !== s.provenance.supersededByLineId
      ? { ...s, provenance: { ...s.provenance, supersededByLineId: resolvedFinalId } }
      : s
  })
  const uniqueSupersededLines = disambiguateLineIds(remappedSuperseded)

  // Stage 4 & 5: Single-pass totals + 6-facet rollups (null-prototype maps)
  const byTradeMap: Record<string, MutableRollup> = Object.create(null)
  const byCsiMap: Record<string, MutableRollup> = Object.create(null)
  const byUniMap: Record<string, MutableRollup> = Object.create(null)
  const byScopeMap: Record<string, MutableRollup> = Object.create(null)
  const byLevelMap: Record<string, MutableRollup> = Object.create(null)
  const byRoomMap: Record<string, MutableRollup> = Object.create(null)
  const byPhaseMap: Record<string, MutableRollup> = Object.create(null)

  let materialSubtotalUsd = 0
  let laborHoursTotal = 0
  let laborSubtotalUsd = 0
  let equipmentSubtotalUsd = 0
  const uniqueSkus = new Set<string>()

  for (const line of lines) {
    uniqueSkus.add(line.identity.sku.toUpperCase())
    materialSubtotalUsd += line.cost.extendedMaterialUsd
    laborHoursTotal += line.cost.extendedLaborHours
    laborSubtotalUsd += line.cost.extendedLaborUsd
    equipmentSubtotalUsd += line.cost.extendedEquipmentUsd

    const slice = {
      materialUsd: line.cost.extendedMaterialUsd,
      laborHours: line.cost.extendedLaborHours,
      laborUsd: line.cost.extendedLaborUsd,
      equipmentUsd: line.cost.extendedEquipmentUsd,
      subtotalUsd: line.cost.extendedTotalUsd,
    }

    const trade = line.classification.trade
    addRollup(byTradeMap, trade, BOM_TRADE_LABELS[trade], slice)

    const csiDiv = line.classification.csiDivision
    addRollup(
      byCsiMap,
      csiDiv,
      `${csiDiv} — ${CSI_DIVISION_TITLES[csiDiv] ?? line.classification.csiDivisionTitle}`,
      slice,
    )

    const uni = line.classification.uniFormat
    addRollup(byUniMap, uni, `${uni} — ${UNIFORMAT_TITLES[uni] ?? 'Assembly'}`, slice)

    const scope = line.provenance.costScope
    addRollup(byScopeMap, scope, SCOPE_LABELS[scope], slice)

    const t = line.temporal ?? inferBomTemporalMetadata(line.classification, scope)
    addRollup(byPhaseMap, t.phaseId, `${t.phaseId} — ${t.phaseName}`, slice)

    const allocateShares = (
      map: Record<string, MutableRollup>,
      keys: readonly string[],
    ) => {
      const n = keys.length
      let sumMat = 0
      let sumHrs = 0
      let sumLab = 0
      let sumEq = 0
      for (let i = 0; i < n; i++) {
        const k = keys[i]!
        const isLast = i === n - 1
        const mat = isLast ? round2(slice.materialUsd - sumMat) : round2(slice.materialUsd / n)
        const hrs = isLast ? round2(slice.laborHours - sumHrs) : round2(slice.laborHours / n)
        const lab = isLast ? round2(slice.laborUsd - sumLab) : round2(slice.laborUsd / n)
        const eq = isLast ? round2(slice.equipmentUsd - sumEq) : round2(slice.equipmentUsd / n)
        sumMat = round2(sumMat + mat)
        sumHrs = round2(sumHrs + hrs)
        sumLab = round2(sumLab + lab)
        sumEq = round2(sumEq + eq)
        addRollup(map, k, k, {
          materialUsd: mat,
          laborHours: hrs,
          laborUsd: lab,
          equipmentUsd: eq,
          subtotalUsd: round2(mat + lab + eq),
        })
      }
    }

    const levels = line.provenance.levels.length > 0 ? line.provenance.levels : ['Unassigned']
    allocateShares(byLevelMap, levels)

    const rooms = line.provenance.rooms.length > 0 ? line.provenance.rooms : ['Whole Building / Unassigned']
    allocateShares(byRoomMap, rooms)
  }

  materialSubtotalUsd = round2(materialSubtotalUsd)
  laborHoursTotal = round2(laborHoursTotal)
  laborSubtotalUsd = round2(laborSubtotalUsd)
  equipmentSubtotalUsd = round2(equipmentSubtotalUsd)

  const markupUsd = round2(materialSubtotalUsd * (pricingContext.materialMarkupPct / 100))
  const taxableBase = pricingContext.taxOnMarkup ? round2(materialSubtotalUsd + markupUsd) : materialSubtotalUsd
  const salesTaxUsd = round2(taxableBase * (pricingContext.salesTaxPct / 100))
  const grandTotalUsd = round2(
    materialSubtotalUsd + markupUsd + salesTaxUsd + laborSubtotalUsd + equipmentSubtotalUsd,
  )

  const summary: PascalBomSummary = {
    lineCount: lines.length,
    uniqueSkuCount: uniqueSkus.size,
    supersededLineCount: uniqueSupersededLines.length,
    materialSubtotalUsd,
    markupPct: pricingContext.materialMarkupPct,
    markupUsd,
    salesTaxPct: pricingContext.salesTaxPct,
    salesTaxUsd,
    laborHoursTotal,
    laborSubtotalUsd,
    equipmentSubtotalUsd,
    grandTotalUsd,
    byTrade: finalizeRollups(byTradeMap),
    byCsiDivision: finalizeRollups(byCsiMap),
    byUniFormat: finalizeRollups(byUniMap),
    byCostScope: finalizeRollups(byScopeMap),
    byLevel: finalizeRollups(byLevelMap),
    byRoom: finalizeRollups(byRoomMap),
    byPhase: finalizeRollups(byPhaseMap),
  }

  const document: PascalBomDocument = {
    $schema: PASCAL_BOM_SCHEMA_URI,
    schemaVersion: PASCAL_BOM_SCHEMA_VERSION,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    ...(options.project ? { project: options.project } : {}),
    pricingContext,
    pluginsIncluded,
    lines,
    supersededLines: uniqueSupersededLines,
    summary,
    diagnostics,
    disclaimer: options.disclaimer ?? DEFAULT_BOM_DISCLAIMER,
  }

  return options.validate === false ? document : assertValidPascalBomDocument(document)
}
