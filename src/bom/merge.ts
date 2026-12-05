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
  type CallerInjectedPart,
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
  const replacesLineIds = dedupeStrings(input.replacesLineIds)
  const dedupeKey = input.dedupeKey?.trim() ? input.dedupeKey.trim().toLowerCase() : undefined
  const temporal = inferBomTemporalMetadata(classification, input.costScope, input.temporal)
  const externalPartId = input.partRef?.externalPartId?.trim() || undefined
  const externalProductId = input.partRef?.externalProductId?.trim() || undefined
  const productSource = input.partRef?.productSource?.trim() || undefined
  const canonicalPartId =
    input.partRef?.canonicalPartId?.trim() ||
    externalPartId ||
    buildCanonicalPartId(classification.csiMasterFormat, sku)
  const ontologyConcept =
    input.partRef?.ontologyConcept?.trim() ||
    (dedupeKey ? `concept:${dedupeKey}` : `concept:csi:${classification.csiMasterFormat.replace(/\s+/g, '')}`)

  return {
    lineId: externalPartId
      ? `${input.sourcePlugin}:${input.costScope}:${externalPartId}`
      : buildBomLineId(input.sourcePlugin, input.costScope, sku, classification.csiMasterFormat),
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
      ...(replacesLineIds.length > 0 ? { replacesLineIds } : {}),
    },
    temporal,
    partRef: {
      canonicalPartId,
      ...(externalPartId ? { externalPartId } : {}),
      ...(externalProductId ? { externalProductId } : {}),
      ...(productSource ? { productSource } : {}),
      ontologyConcept,
      ...(input.partRef?.revisionId ? { revisionId: input.partRef.revisionId } : {}),
      ...(input.partRef?.equivalentSkus ? { equivalentSkus: input.partRef.equivalentSkus } : {}),
    },
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
  }
}

interface CallerQuotedPriceFlags {
  readonly material: boolean
  readonly laborRate: boolean
  readonly equipment: boolean
}

const CALLER_QUOTED_PRICE_FLAGS = new WeakMap<PascalBomLine, CallerQuotedPriceFlags>()

const INJECTION_SCOPE_PRIORITY: Readonly<Record<BomCostScope, number>> = {
  'finish-sku': 7,
  'site-built': 6,
  assembly: 5,
  'rough-in': 4,
  service: 3,
  consumable: 2,
  allowance: 1,
}

function applyPricingContextToLine(
  line: PascalBomLine,
  ctx: BomPricingContext,
  quoted?: CallerQuotedPriceFlags,
): PascalBomLine {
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
  const unitMaterialUsd = quoted?.material
    ? line.cost.unitMaterialUsd
    : round2((hasSkuOverride ? overridePrice : line.cost.unitMaterialUsd) * ctx.regionCostFactor)
  const extendedMaterialUsd = quoted?.material
    ? line.cost.extendedMaterialUsd
    : hasSkuOverride
      ? round2(qty * unitMaterialUsd)
      : round2(line.cost.extendedMaterialUsd * ctx.regionCostFactor)

  const tradeRates = ctx.laborRateByTradeUsd
  const tradeRateOverride =
    tradeRates && Object.prototype.hasOwnProperty.call(tradeRates, line.classification.trade)
      ? tradeRates[line.classification.trade]
      : undefined
  const hasTradeOverride =
    typeof tradeRateOverride === 'number' && Number.isFinite(tradeRateOverride) && tradeRateOverride >= 0
  const effectiveLaborRate = quoted?.laborRate
    ? line.cost.laborRateUsd
    : hasTradeOverride
      ? round2(tradeRateOverride * ctx.regionCostFactor)
      : line.cost.laborRateUsd > 0
        ? round2(line.cost.laborRateUsd * ctx.regionCostFactor)
        : line.cost.extendedLaborHours > 0
          ? round2(ctx.defaultLaborRateUsd * ctx.regionCostFactor)
          : 0
  const extendedLaborUsd = quoted?.laborRate
    ? line.cost.extendedLaborUsd
    : line.cost.extendedLaborHours > 0
      ? round2(line.cost.extendedLaborHours * effectiveLaborRate)
      : round2(line.cost.extendedLaborUsd * ctx.regionCostFactor)

  const unitEquipmentUsd = quoted?.equipment
    ? line.cost.unitEquipmentUsd
    : round2(line.cost.unitEquipmentUsd * ctx.regionCostFactor)
  const extendedEquipmentUsd = quoted?.equipment
    ? line.cost.extendedEquipmentUsd
    : round2(line.cost.extendedEquipmentUsd * ctx.regionCostFactor)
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

function scoreInjectedPartMatch(line: PascalBomLine, part: CallerInjectedPart): number {
  const m = part.match
  if (!m) return 0
  let score = 0
  let hasAnySelector = false

  if (m.nodeIds !== undefined) {
    const wantedNodes = m.nodeIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
    if (wantedNodes.length === 0) return 0
    hasAnySelector = true
    const primaryNodes = new Set(line.provenance.nodeIds)
    const matchedPrimary = wantedNodes.some((id) => primaryNodes.has(id))
    if (matchedPrimary) {
      score += 200
    } else if (m.includeLinkedNodeIds && line.provenance.linkedNodeIds?.length) {
      const linkedNodes = new Set(line.provenance.linkedNodeIds)
      if (!wantedNodes.some((id) => linkedNodes.has(id))) return 0
      score += 50
    } else {
      return 0
    }
  }

  if (m.sku !== undefined) {
    const wantedSku = m.sku.trim().toLowerCase()
    if (!wantedSku) return 0
    hasAnySelector = true
    if (line.identity.sku.trim().toLowerCase() !== wantedSku) return 0
    score += 40
  }

  if (m.dedupeKey !== undefined) {
    const wantedDedupe = m.dedupeKey.trim().toLowerCase()
    if (!wantedDedupe) return 0
    hasAnySelector = true
    if ((line.provenance.dedupeKey ?? '').trim().toLowerCase() !== wantedDedupe) return 0
    score += 20
  }

  if (m.costScope !== undefined) {
    hasAnySelector = true
    if (line.provenance.costScope !== m.costScope) return 0
    score += 15
  }

  if (m.csiMasterFormat !== undefined) {
    const wantedCsi = m.csiMasterFormat.trim()
    if (!wantedCsi) return 0
    hasAnySelector = true
    if (line.classification.csiMasterFormat.trim() !== wantedCsi) return 0
    score += 10
  }

  if (m.trade !== undefined) {
    hasAnySelector = true
    if (line.classification.trade !== m.trade) return 0
    score += 5
  }

  if (m.category !== undefined) {
    const wantedCat = m.category.trim().toLowerCase()
    if (!wantedCat) return 0
    hasAnySelector = true
    if (line.classification.category.trim().toLowerCase() !== wantedCat) return 0
    score += 5
  }

  return hasAnySelector ? score : 0
}

function bindCallerPartToLine(
  line: PascalBomLine,
  bestPart: CallerInjectedPart,
  diagnostics?: BomDiagnostic[],
): PascalBomLine {
  const externalPartId = bestPart.partId.trim()
  const prod = bestPart.product
  const nextSku = prod?.sku?.trim() || line.identity.sku
  const nextName = prod?.name?.trim() || line.identity.name
  const skuChanged = Boolean(prod && nextSku.toLowerCase() !== line.identity.sku.toLowerCase())
  const qty = line.cost.quantity

  const hasProdMat =
    prod?.unitMaterialUsd !== undefined && Number.isFinite(prod.unitMaterialUsd) && prod.unitMaterialUsd >= 0
  const unitMaterialUsd = hasProdMat ? round2(prod!.unitMaterialUsd!) : line.cost.unitMaterialUsd
  const extendedMaterialUsd = hasProdMat ? round2(qty * unitMaterialUsd) : line.cost.extendedMaterialUsd

  const hasProdLaborHrs =
    prod?.laborHoursPerUnit !== undefined && Number.isFinite(prod.laborHoursPerUnit) && prod.laborHoursPerUnit >= 0
  const laborHoursPerUnit = hasProdLaborHrs ? round3(prod!.laborHoursPerUnit!) : line.cost.laborHoursPerUnit
  const extendedLaborHours = hasProdLaborHrs ? round2(qty * laborHoursPerUnit) : line.cost.extendedLaborHours

  const hasProdLaborRate =
    prod?.laborRateUsd !== undefined && Number.isFinite(prod.laborRateUsd) && prod.laborRateUsd >= 0
  const laborRateUsd = hasProdLaborRate ? round2(prod!.laborRateUsd!) : line.cost.laborRateUsd
  const extendedLaborUsd =
    hasProdLaborHrs || hasProdLaborRate ? round2(extendedLaborHours * laborRateUsd) : line.cost.extendedLaborUsd

  const hasProdEquip =
    prod?.unitEquipmentUsd !== undefined && Number.isFinite(prod.unitEquipmentUsd) && prod.unitEquipmentUsd >= 0
  const unitEquipmentUsd = hasProdEquip ? round2(prod!.unitEquipmentUsd!) : line.cost.unitEquipmentUsd
  const extendedEquipmentUsd = hasProdEquip ? round2(qty * unitEquipmentUsd) : line.cost.extendedEquipmentUsd

  const extendedTotalUsd = round2(extendedMaterialUsd + extendedLaborUsd + extendedEquipmentUsd)

  const baseTemporal = line.temporal ?? inferBomTemporalMetadata(line.classification, line.provenance.costScope)
  const nextLeadTimeDays =
    prod?.leadTimeDays !== undefined && Number.isInteger(prod.leadTimeDays) && prod.leadTimeDays >= 0
      ? prod.leadTimeDays
      : baseTemporal.leadTimeDays
  const trimmedValidFrom = bestPart.validFrom?.trim()
  const nextTemporal = {
    ...baseTemporal,
    leadTimeDays: nextLeadTimeDays,
    orderByDay: baseTemporal.plannedStartDay - nextLeadTimeDays,
    ...(trimmedValidFrom ? { validFrom: trimmedValidFrom } : {}),
  }

  const mergedNotes = dedupeStrings([
    ...(line.notes ? [line.notes] : []),
    ...(bestPart.notes?.trim() ? [bestPart.notes.trim()] : []),
  ]).join('; ')

  const nextIdentity = skuChanged
    ? {
        sku: nextSku,
        name: nextName,
        ...(prod?.manufacturer?.trim() ? { manufacturer: prod.manufacturer.trim() } : {}),
        ...(prod?.series?.trim() ? { series: prod.series.trim() } : {}),
        ...(prod?.nominalCallout?.trim()
          ? { nominalCallout: prod.nominalCallout.trim() }
          : line.identity.nominalCallout
            ? { nominalCallout: line.identity.nominalCallout }
            : {}),
        ...(prod?.cadSlug?.trim() ? { cadSlug: prod.cadSlug.trim() } : {}),
        ...(prod?.pascalSkuId?.trim() ? { pascalSkuId: prod.pascalSkuId.trim() } : {}),
        ...(line.identity.codeRef ? { codeRef: line.identity.codeRef } : {}),
        ...(prod?.specUrl?.trim() ? { specUrl: prod.specUrl.trim() } : {}),
      }
    : {
        ...line.identity,
        sku: nextSku,
        name: nextName,
        ...(prod?.manufacturer?.trim() ? { manufacturer: prod.manufacturer.trim() } : {}),
        ...(prod?.series?.trim() ? { series: prod.series.trim() } : {}),
        ...(prod?.nominalCallout?.trim() ? { nominalCallout: prod.nominalCallout.trim() } : {}),
        ...(prod?.cadSlug?.trim() ? { cadSlug: prod.cadSlug.trim() } : {}),
        ...(prod?.pascalSkuId?.trim() ? { pascalSkuId: prod.pascalSkuId.trim() } : {}),
        ...(prod?.specUrl?.trim() ? { specUrl: prod.specUrl.trim() } : {}),
      }

  const nextPartRef = skuChanged
    ? {
        canonicalPartId: externalPartId,
        externalPartId,
        ...(line.partRef?.ontologyConcept ? { ontologyConcept: line.partRef.ontologyConcept } : {}),
        ...(prod?.externalProductId?.trim() ? { externalProductId: prod.externalProductId.trim() } : {}),
        ...(prod?.productSource?.trim() ? { productSource: prod.productSource.trim() } : {}),
        ...(bestPart.revisionId?.trim()
          ? { revisionId: bestPart.revisionId.trim() }
          : line.partRef?.revisionId
            ? { revisionId: line.partRef.revisionId }
            : {}),
      }
    : {
        ...line.partRef,
        canonicalPartId: externalPartId,
        externalPartId,
        ...(prod?.externalProductId?.trim() ? { externalProductId: prod.externalProductId.trim() } : {}),
        ...(prod?.productSource?.trim() ? { productSource: prod.productSource.trim() } : {}),
        ...(bestPart.revisionId?.trim() ? { revisionId: bestPart.revisionId.trim() } : {}),
      }

  const nextLineId = `${line.provenance.sourcePlugin}:${line.provenance.costScope}:${externalPartId}`
  const nextReplacesLineIds = dedupeStrings([
    ...(line.provenance.replacesLineIds ?? []),
    ...(line.lineId !== nextLineId ? [line.lineId] : []),
  ])

  const boundLine: PascalBomLine = {
    ...line,
    lineId: nextLineId,
    identity: nextIdentity,
    cost: {
      ...line.cost,
      unitMaterialUsd,
      extendedMaterialUsd,
      laborHoursPerUnit,
      extendedLaborHours,
      laborRateUsd,
      extendedLaborUsd,
      unitEquipmentUsd,
      extendedEquipmentUsd,
      extendedTotalUsd,
    },
    provenance: {
      ...line.provenance,
      ...(nextReplacesLineIds.length > 0 ? { replacesLineIds: nextReplacesLineIds } : {}),
    },
    temporal: nextTemporal,
    partRef: nextPartRef,
    ...(mergedNotes ? { notes: mergedNotes } : {}),
  }

  if (hasProdMat || hasProdLaborRate || hasProdEquip) {
    CALLER_QUOTED_PRICE_FLAGS.set(boundLine, {
      material: hasProdMat,
      laborRate: hasProdLaborRate,
      equipment: hasProdEquip,
    })
  }

  if (diagnostics) {
    diagnostics.push({
      severity: 'info',
      code: 'EXTERNAL_PART_BOUND',
      plugin: line.provenance.sourcePlugin,
      message: `Bound caller part "${externalPartId}" (${nextSku}: ${nextName}) onto ${line.provenance.sourcePlugin} line.`,
      nodeIds: line.provenance.nodeIds,
    })
  }

  return boundLine
}

function sliceLineToNodeSubset(
  line: PascalBomLine,
  subsetNodes: readonly string[],
  shareQty: number,
  shareMatUsd: number,
  shareLaborHrs: number,
  shareLaborUsd: number,
  shareEquipUsd: number,
): PascalBomLine {
  return {
    ...line,
    cost: {
      ...line.cost,
      quantity: shareQty,
      extendedMaterialUsd: shareMatUsd,
      extendedLaborHours: shareLaborHrs,
      extendedLaborUsd: shareLaborUsd,
      extendedEquipmentUsd: shareEquipUsd,
      extendedTotalUsd: round2(shareMatUsd + shareLaborUsd + shareEquipUsd),
    },
    provenance: {
      ...line.provenance,
      nodeIds: [...subsetNodes],
    },
  }
}

function applyCallerInjectedPartsPerLine(
  lines: readonly PascalBomLine[],
  injectedParts: readonly CallerInjectedPart[],
  diagnostics?: BomDiagnostic[],
): PascalBomLine[][] {
  const validParts = injectedParts.filter((p) => typeof p.partId === 'string' && p.partId.trim().length > 0)
  if (validParts.length === 0) return lines.map((l) => [l])

  // Greedy highest-score-first assignment (tie-breaking by costScope priority before index)
  const candidates: { lineIdx: number; partIdx: number; score: number; scopePriority: number }[] = []
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!
    if (line.cost.quantity <= 0) continue
    const scopePriority = INJECTION_SCOPE_PRIORITY[line.provenance.costScope] ?? 0
    for (let partIdx = 0; partIdx < validParts.length; partIdx++) {
      const score = scoreInjectedPartMatch(line, validParts[partIdx]!)
      if (score > 0) {
        candidates.push({ lineIdx, partIdx, score, scopePriority })
      }
    }
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      b.scopePriority - a.scopePriority ||
      a.lineIdx - b.lineIdx ||
      a.partIdx - b.partIdx,
  )

  const wholeLinePart = new Map<number, CallerInjectedPart>()
  const remainderPartByLine = new Map<number, CallerInjectedPart>()
  const nodeSplitsByLine = new Map<number, { readonly part: CallerInjectedPart; readonly nodes: readonly string[] }[]>()
  const claimedNodesByLine = new Map<number, Set<string>>()
  const consumedPartIds = new Set<string>()

  for (const c of candidates) {
    if (wholeLinePart.has(c.lineIdx)) continue
    const part = validParts[c.partIdx]!
    const partId = part.partId.trim()
    if (!part.allowMultipleMatches && consumedPartIds.has(partId)) continue

    const line = lines[c.lineIdx]!
    const wantedNodes = part.match?.nodeIds
      ?.map((id) => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean)

    if (wantedNodes && wantedNodes.length > 0 && line.provenance.nodeIds.length > 1) {
      const wantedSet = new Set(wantedNodes)
      let claimed = claimedNodesByLine.get(c.lineIdx)
      const availablePrimary = line.provenance.nodeIds.filter((id) => !claimed?.has(id) && wantedSet.has(id))
      if (availablePrimary.length > 0) {
        if (!claimed) {
          claimed = new Set<string>()
          claimedNodesByLine.set(c.lineIdx, claimed)
        }
        for (const id of availablePrimary) claimed.add(id)
        const splits = nodeSplitsByLine.get(c.lineIdx) ?? []
        splits.push({ part, nodes: availablePrimary })
        nodeSplitsByLine.set(c.lineIdx, splits)
        if (!part.allowMultipleMatches) consumedPartIds.add(partId)
        continue
      }
      // Primary nodes did not match; only proceed if `includeLinkedNodeIds` matched
      if (!part.match?.includeLinkedNodeIds) continue
    }

    // If line already has partial primary-node splits, a lower-specificity match (e.g. linkedNodeIds or trade/sku)
    // can still bind to the unclaimed remainder nodes (if any remain).
    if (nodeSplitsByLine.has(c.lineIdx)) {
      const claimed = claimedNodesByLine.get(c.lineIdx)!
      if (claimed.size < line.provenance.nodeIds.length && !remainderPartByLine.has(c.lineIdx)) {
        remainderPartByLine.set(c.lineIdx, part)
        if (!part.allowMultipleMatches) consumedPartIds.add(partId)
      }
      continue
    }

    wholeLinePart.set(c.lineIdx, part)
    if (!part.allowMultipleMatches) consumedPartIds.add(partId)
  }

  return lines.map((line, idx) => {
    const wholePart = wholeLinePart.get(idx)
    if (wholePart) return [bindCallerPartToLine(line, wholePart, diagnostics)]

    const splits = nodeSplitsByLine.get(idx)
    if (!splits || splits.length === 0) return [line]

    const totalNodes = line.provenance.nodeIds.length
    // Single split covering 100% of primary nodes -> whole-line bind without slicing
    if (splits.length === 1 && splits[0]!.nodes.length === totalNodes) {
      return [bindCallerPartToLine(line, splits[0]!.part, diagnostics)]
    }

    const claimed = claimedNodesByLine.get(idx)!
    const remainderNodes = line.provenance.nodeIds.filter((id) => !claimed.has(id))
    const remainderPart = remainderPartByLine.get(idx) ?? null
    const segments: { readonly part: CallerInjectedPart | null; readonly nodes: readonly string[] }[] = [
      ...splits.map((s) => ({ part: s.part, nodes: s.nodes })),
      ...(remainderNodes.length > 0 ? [{ part: remainderPart, nodes: remainderNodes }] : []),
    ]

    let usedQty = 0
    let usedMat = 0
    let usedHrs = 0
    let usedLab = 0
    let usedEq = 0
    const out: PascalBomLine[] = []

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!
      const isLast = i === segments.length - 1
      const ratio = seg.nodes.length / totalNodes
      const shareQty = isLast
        ? round3(Math.max(0, line.cost.quantity - usedQty))
        : line.cost.unit === 'ea' && line.cost.quantity === totalNodes
          ? seg.nodes.length
          : round3(line.cost.quantity * ratio)
      const shareMat = isLast
        ? round2(Math.max(0, line.cost.extendedMaterialUsd - usedMat))
        : round2(line.cost.extendedMaterialUsd * ratio)
      const shareHrs = isLast
        ? round2(Math.max(0, line.cost.extendedLaborHours - usedHrs))
        : round2(line.cost.extendedLaborHours * ratio)
      const shareLab = isLast
        ? round2(Math.max(0, line.cost.extendedLaborUsd - usedLab))
        : round2(line.cost.extendedLaborUsd * ratio)
      const shareEq = isLast
        ? round2(Math.max(0, line.cost.extendedEquipmentUsd - usedEq))
        : round2(line.cost.extendedEquipmentUsd * ratio)

      usedQty = round3(usedQty + shareQty)
      usedMat = round2(usedMat + shareMat)
      usedHrs = round2(usedHrs + shareHrs)
      usedLab = round2(usedLab + shareLab)
      usedEq = round2(usedEq + shareEq)

      if (shareQty <= 0) continue
      const sliced = sliceLineToNodeSubset(line, seg.nodes, shareQty, shareMat, shareHrs, shareLab, shareEq)
      out.push(seg.part ? bindCallerPartToLine(sliced, seg.part, diagnostics) : sliced)
    }

    return out.length > 0 ? out : [line]
  })
}

/**
 * Bind caller-owned part IDs and chosen products (e.g., from a 3rd-party estimate workflow)
 * onto generated trade BOM lines instead of relying on plugin-minted part IDs / default SKUs.
 */
export function applyCallerInjectedParts(
  lines: readonly PascalBomLine[],
  injectedParts: readonly CallerInjectedPart[],
  diagnostics?: BomDiagnostic[],
): PascalBomLine[] {
  return applyCallerInjectedPartsPerLine(lines, injectedParts, diagnostics).flat()
}

/**
 * Convenience wrapper for single-trade plugin consumers: bind caller-owned part IDs
 * and chosen products directly onto a `PascalBomFragment`.
 */
export function applyCallerInjectedPartsToFragment(
  fragment: PascalBomFragment,
  injectedParts: readonly CallerInjectedPart[],
): PascalBomFragment {
  const nextDiagnostics: BomDiagnostic[] = [...(fragment.diagnostics ?? [])]
  const boundLines = applyCallerInjectedParts(fragment.lines, injectedParts, nextDiagnostics)
  const effectiveLaborIncluded =
    fragment.laborIncluded || boundLines.some((l) => l.cost.extendedLaborHours > 0 || l.cost.extendedLaborUsd > 0)
  return {
    ...fragment,
    laborIncluded: effectiveLaborIncluded,
    lines: boundLines,
    diagnostics: nextDiagnostics,
  }
}

function resolvePartTrackingKey(line: PascalBomLine): string {
  const ext = line.partRef?.externalPartId?.trim()
  if (ext) return `ext:${ext}`
  const canon = line.partRef?.canonicalPartId?.trim()
  if (canon) return `part:${line.provenance.sourcePlugin}:${line.provenance.costScope}:${canon}:${line.cost.unit}`
  return `line:${line.lineId}`
}

/**
 * Reconcile a new set of active BOM lines against a previous BOM snapshot without deleting
 * removed parts. Any previously active part absent from `nextActiveLines` is preserved in
 * `supersededLines` with `temporal.status = 'superseded'`, `temporal.validTo = supersededAt`,
 * and `provenance.supersededAt = supersededAt`. Previously superseded history is retained.
 */
export function reconcileSupersededParts(
  previous: Pick<PascalBomDocument, 'lines' | 'supersededLines'>,
  nextActiveLines: readonly PascalBomLine[],
  currentSupersededLines: readonly PascalBomLine[],
  options: {
    readonly supersededAt: string
    readonly diagnostics?: BomDiagnostic[]
  },
): PascalBomLine[] {
  const { supersededAt, diagnostics } = options
  const prevNodesByKey = new Map<string, Set<string>>()
  for (const pl of previous.lines) {
    const pk = resolvePartTrackingKey(pl)
    let set = prevNodesByKey.get(pk)
    if (!set) {
      set = new Set<string>()
      prevNodesByKey.set(pk, set)
    }
    for (const nid of pl.provenance.nodeIds) set.add(nid)
  }
  const prevActiveKeys = new Set(prevNodesByKey.keys())
  const prevSupersededKeys = new Set(previous.supersededLines.map(resolvePartTrackingKey))
  const activeKeys = new Set(nextActiveLines.map(resolvePartTrackingKey))
  const currentSupersededKeys = new Set(currentSupersededLines.map(resolvePartTrackingKey))

  const result: PascalBomLine[] = []
  const seenHistorical = new Set<string>()

  const pushUnique = (line: PascalBomLine) => {
    const key = `${resolvePartTrackingKey(line)}::${line.provenance.supersededAt ?? line.temporal?.validTo ?? ''}`
    if (seenHistorical.has(key)) return
    seenHistorical.add(key)
    result.push(line)
  }

  // 1. Carry forward previously superseded history (append-only audit trail)
  for (const prevSup of previous.supersededLines) {
    pushUnique(prevSup)
  }

  // 2. Include newly superseded lines from the current merge (skip allowances that remained
  //    continuously superseded since an earlier revision to prevent unbounded duplicate growth)
  for (const curSup of currentSupersededLines) {
    const partKey = resolvePartTrackingKey(curSup)
    if (!prevActiveKeys.has(partKey) && prevSupersededKeys.has(partKey)) continue
    pushUnique(curSup)
  }

  // 3. Soft-mark any previously active part that was removed or replaced in this revision
  for (const prevLine of previous.lines) {
    const key = resolvePartTrackingKey(prevLine)
    if (activeKeys.has(key) || currentSupersededKeys.has(key)) continue

    // Only attribute replacement to a *newly added* active line (never an already-existing survivor),
    // and never match dedupeKey across disjoint non-empty nodeIds.
    const prevNodeSet = new Set(prevLine.provenance.nodeIds)
    const prevSlotIds = new Set([prevLine.lineId, ...(prevLine.provenance.replacesLineIds ?? [])])
    const replacement = nextActiveLines.find((candidate) => {
      const candKey = resolvePartTrackingKey(candidate)
      const isNewLine = !prevActiveKeys.has(candKey)
      const candNodeIds = candidate.provenance.nodeIds
      if (prevNodeSet.size > 0 && candidate.provenance.costScope === prevLine.provenance.costScope) {
        const priorCandNodes = prevNodesByKey.get(candKey)
        // Matches either a brand-new same-scope line on the same node, or a pre-existing same-scope bucket that newly absorbed prevLine's node
        if (candNodeIds.some((id) => prevNodeSet.has(id) && (isNewLine || !priorCandNodes?.has(id)))) {
          return true
        }
      }
      if (!isNewLine) return false
      const hasDisjointNodes = prevNodeSet.size > 0 && candNodeIds.length > 0
      if (!hasDisjointNodes) {
        const candSlotIds = [candidate.lineId, ...(candidate.provenance.replacesLineIds ?? [])]
        if (candSlotIds.some((id) => prevSlotIds.has(id))) {
          return true
        }
        if (
          prevLine.provenance.dedupeKey &&
          candidate.provenance.dedupeKey &&
          prevLine.provenance.dedupeKey === candidate.provenance.dedupeKey
        ) {
          return true
        }
      }
      return false
    })

    const baseTemporal =
      prevLine.temporal ?? inferBomTemporalMetadata(prevLine.classification, prevLine.provenance.costScope)
    const reason = replacement
      ? `Replaced by ${replacement.partRef?.externalPartId ?? replacement.identity.sku} (${replacement.identity.name}) at ${supersededAt}`
      : `Removed from active BOM at ${supersededAt}`

    const archived: PascalBomLine = {
      ...prevLine,
      provenance: {
        ...prevLine.provenance,
        ...(replacement ? { supersededByLineId: replacement.lineId } : {}),
        supersededReason: reason,
        supersededAt,
      },
      temporal: {
        ...baseTemporal,
        status: 'superseded',
        validTo: supersededAt,
      },
    }

    pushUnique(archived)

    if (diagnostics) {
      diagnostics.push({
        severity: 'info',
        code: 'PART_REMOVED_SUPERSEDED',
        plugin: prevLine.provenance.sourcePlugin,
        message: `${prevLine.partRef?.externalPartId ?? prevLine.identity.sku} (${prevLine.identity.name}): ${reason}.`,
        nodeIds: prevLine.provenance.nodeIds,
      })
    }
  }

  return result
}

/**
 * Merge BOM fragments from any combination of Pascal plugins into a single canonical
 * `PascalBomDocument` with scope-aware deduplication, single-pass markup/tax, and 6-facet rollups.
 */
export function mergePascalBoms(
  fragments: readonly PascalBomFragment[],
  options: MergeBomOptions = {},
): PascalBomDocument {
  const generatedAt = options.generatedAt ?? new Date().toISOString()
  const supersededAt = options.supersededAt ?? generatedAt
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

  const fragSlices: { readonly frag: PascalBomFragment; readonly start: number; readonly count: number }[] = []
  const allValidLines: PascalBomLine[] = []
  for (const frag of fragments) {
    if (frag.diagnostics) {
      for (const d of frag.diagnostics) diagnostics.push(d)
    }
    const validFragLines = frag.lines.filter((l) => l.cost.quantity > 0)
    fragSlices.push({ frag, start: allValidLines.length, count: validFragLines.length })
    for (const l of validFragLines) allValidLines.push(l)
  }

  const globallyBoundPerLine =
    options.injectedParts && options.injectedParts.length > 0
      ? applyCallerInjectedPartsPerLine(allValidLines, options.injectedParts, diagnostics)
      : allValidLines.map((l) => [l])

  for (const slice of fragSlices) {
    const { frag, start, count } = slice
    const boundFragLines = globallyBoundPerLine.slice(start, start + count).flat()
    const effectiveLaborIncluded =
      frag.laborIncluded || boundFragLines.some((l) => l.cost.extendedLaborHours > 0 || l.cost.extendedLaborUsd > 0)
    pluginsIncluded.push({
      plugin: frag.plugin,
      ...(frag.pluginVersion ? { pluginVersion: frag.pluginVersion } : {}),
      laborIncluded: effectiveLaborIncluded,
      lineCount: boundFragLines.length,
    })
    if (!effectiveLaborIncluded && boundFragLines.length > 0) {
      diagnostics.push({
        severity: 'info',
        code: 'LABOR_EXCLUDED_PLUGIN',
        plugin: frag.plugin,
        message: `${frag.plugin} emits material-only costs (laborHours=0).`,
      })
    }
    for (const line of boundFragLines) {
      const priced = applyPricingContextToLine(line, pricingContext, CALLER_QUOTED_PRICE_FLAGS.get(line))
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
        // Never allow an unbound default finish-sku to wipe out a caller-bound external part
        if (line.partRef?.externalPartId && !entry.line.partRef?.externalPartId) return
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
      const baseSupersededTemporal =
        line.temporal ?? inferBomTemporalMetadata(line.classification, line.provenance.costScope)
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
          supersededAt,
        },
        temporal: {
          ...baseSupersededTemporal,
          status: 'superseded',
          validTo: supersededAt,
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
      line.partRef?.externalPartId ?? '',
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
          ...(existing.provenance.replacesLineIds || line.provenance.replacesLineIds
            ? {
                replacesLineIds: dedupeStrings([
                  ...(existing.provenance.replacesLineIds ?? []),
                  ...(line.provenance.replacesLineIds ?? []),
                ]),
              }
            : {}),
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
  const reconciledSuperseded = options.previousDocument
    ? reconcileSupersededParts(options.previousDocument, lines, remappedSuperseded, {
        supersededAt,
        diagnostics,
      })
    : remappedSuperseded
  const uniqueSupersededLines = disambiguateLineIds(reconciledSuperseded)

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
    generatedAt,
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
