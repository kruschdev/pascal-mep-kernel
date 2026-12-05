/**
 * 4D Construction Phasing, Procurement Lead-Time Engine & Timeline Slicer (`pascal-bom/1.1`).
 * Pure zero-dependency TypeScript (`INV-MEP-01`).
 */

import { round2 } from '../types'
import {
  BOM_LIFECYCLE_STATUSES,
  type BomClassification,
  type BomCostScope,
  type BomLifecycleStatus,
  type BomPhaseId,
  type BomTemporalMetadata,
  type PascalBomDocument,
  type PascalBomLine,
} from './types'

export interface PhaseDefinition {
  readonly phaseId: BomPhaseId
  readonly phaseName: string
  readonly phaseOrder: number
  readonly defaultStartDay: number
  readonly defaultEndDay: number
  readonly defaultLeadTimeDays: number
}

/**
 * Canonical 10-phase residential/commercial construction sequence respecting `INV-MEP-07`
 * (Site -> Deep Foundation -> Framing -> Envelope -> MEP Rough-In -> Insulation -> Surfaces -> Finish SKUs -> Furnishings -> Commissioning).
 */
export const CANONICAL_CONSTRUCTION_PHASES: Readonly<Record<BomPhaseId, PhaseDefinition>> = {
  'P00-site': {
    phaseId: 'P00-site',
    phaseName: 'Site Prep, Grading & Excavation',
    phaseOrder: 0,
    defaultStartDay: 0,
    defaultEndDay: 10,
    defaultLeadTimeDays: 7,
  },
  'P01-foundation': {
    phaseId: 'P01-foundation',
    phaseName: 'Foundations, Caissons & Concrete',
    phaseOrder: 1,
    defaultStartDay: 10,
    defaultEndDay: 28,
    defaultLeadTimeDays: 14,
  },
  'P02-framing': {
    phaseId: 'P02-framing',
    phaseName: 'Structural Framing & Steel',
    phaseOrder: 2,
    defaultStartDay: 28,
    defaultEndDay: 52,
    defaultLeadTimeDays: 14,
  },
  'P03-envelope': {
    phaseId: 'P03-envelope',
    phaseName: 'Roofing, Windows, Doors & Exterior Envelope',
    phaseOrder: 3,
    defaultStartDay: 50,
    defaultEndDay: 72,
    defaultLeadTimeDays: 28,
  },
  'P04-mep-rough': {
    phaseId: 'P04-mep-rough',
    phaseName: 'MEP Rough-In (Plumbing, HVAC, Electrical)',
    phaseOrder: 4,
    defaultStartDay: 65,
    defaultEndDay: 92,
    defaultLeadTimeDays: 14,
  },
  'P05-insulation': {
    phaseId: 'P05-insulation',
    phaseName: 'Insulation, Firestopping & Rough Inspections',
    phaseOrder: 5,
    defaultStartDay: 92,
    defaultEndDay: 102,
    defaultLeadTimeDays: 7,
  },
  'P06-surfaces': {
    phaseId: 'P06-surfaces',
    phaseName: 'Drywall, Tile, Flooring & Interior Surfaces',
    phaseOrder: 6,
    defaultStartDay: 102,
    defaultEndDay: 135,
    defaultLeadTimeDays: 14,
  },
  'P07-finish-skus': {
    phaseId: 'P07-finish-skus',
    phaseName: 'Finish SKUs, Fixtures, Cabinets & Trim-Out',
    phaseOrder: 7,
    defaultStartDay: 132,
    defaultEndDay: 155,
    defaultLeadTimeDays: 21,
  },
  'P08-furnishings': {
    phaseId: 'P08-furnishings',
    phaseName: 'Furnishings, FF&E & Landscape Staging',
    phaseOrder: 8,
    defaultStartDay: 155,
    defaultEndDay: 170,
    defaultLeadTimeDays: 21,
  },
  'P09-commissioning': {
    phaseId: 'P09-commissioning',
    phaseName: 'Final Inspection, Testing & Commissioning',
    phaseOrder: 9,
    defaultStartDay: 170,
    defaultEndDay: 180,
    defaultLeadTimeDays: 7,
  },
}

export function inferBomPhaseId(
  classification: Pick<BomClassification, 'csiDivision' | 'csiMasterFormat' | 'trade' | 'category'>,
  costScope: BomCostScope,
): BomPhaseId {
  const div = classification.csiDivision
  const sec = classification.csiMasterFormat.slice(0, 5)
  const catLower = classification.category.toLowerCase()

  if (sec === '01 45') return 'P01-foundation'
  if (sec === '31 63' || div === '03') return 'P01-foundation'
  if (div === '31') return 'P00-site'

  if (div === '05' || (div === '06' && sec !== '06 22' && sec !== '06 42' && sec !== '06 15')) {
    return 'P02-framing'
  }
  if (sec === '07 84') return 'P05-insulation'
  if (sec === '07 21' || catLower.includes('insulation')) return 'P05-insulation'

  if (div === '08' || div === '04' || sec === '07 31' || sec === '07 46' || sec === '07 13' || sec === '09 24') {
    return 'P03-envelope'
  }

  if (div === '22' || div === '23' || div === '26' || div === '48') {
    if (costScope === 'finish-sku' || costScope === 'allowance') return 'P07-finish-skus'
    return 'P04-mep-rough'
  }

  if (div === '09' || sec === '06 22' || sec === '06 42') return 'P06-surfaces'
  if (sec === '12 35' || sec === '12 36' || div === '11') return 'P07-finish-skus'
  if (div === '12' || div === '27' || div === '32' || sec === '06 15') return 'P08-furnishings'

  if (classification.trade === 'structural') return 'P02-framing'
  if (classification.trade === 'fenestration') return 'P03-envelope'
  if (classification.trade === 'plumbing' || classification.trade === 'hvac' || classification.trade === 'electrical') {
    return costScope === 'finish-sku' || costScope === 'allowance' ? 'P07-finish-skus' : 'P04-mep-rough'
  }
  if (classification.trade === 'surfaces') return 'P06-surfaces'
  if (classification.trade === 'fixtures') return 'P07-finish-skus'
  if (classification.trade === 'furnishings' || classification.trade === 'outdoor') return 'P08-furnishings'
  return 'P09-commissioning'
}

export function inferBomTemporalMetadata(
  classification: Pick<BomClassification, 'csiDivision' | 'csiMasterFormat' | 'trade' | 'category'>,
  costScope: BomCostScope,
  overrides?: Partial<BomTemporalMetadata>,
): BomTemporalMetadata {
  const phaseId =
    overrides?.phaseId && Object.prototype.hasOwnProperty.call(CANONICAL_CONSTRUCTION_PHASES, overrides.phaseId)
      ? overrides.phaseId
      : inferBomPhaseId(classification, costScope)
  const def = CANONICAL_CONSTRUCTION_PHASES[phaseId]

  const hasValidStart =
    typeof overrides?.plannedStartDay === 'number' && Number.isFinite(overrides.plannedStartDay)
  const hasValidEnd =
    typeof overrides?.plannedEndDay === 'number' && Number.isFinite(overrides.plannedEndDay)

  const plannedStartDay = hasValidStart
    ? Math.max(0, Math.round(overrides!.plannedStartDay!))
    : def.defaultStartDay
  const plannedEndDay = hasValidEnd
    ? Math.max(plannedStartDay, Math.round(overrides!.plannedEndDay!))
    : Math.max(plannedStartDay, def.defaultEndDay)

  // Stagger MEP trades within P04 according to INV-MEP-07 (plumbing -> hvac -> electrical)
  let adjustedStart = plannedStartDay
  let adjustedEnd = plannedEndDay
  if (phaseId === 'P04-mep-rough' && !hasValidStart) {
    if (classification.trade === 'plumbing') {
      adjustedStart = 65
      if (!hasValidEnd) adjustedEnd = 78
    } else if (classification.trade === 'hvac') {
      adjustedStart = 72
      if (!hasValidEnd) adjustedEnd = 85
    } else if (classification.trade === 'electrical') {
      adjustedStart = 78
      if (!hasValidEnd) adjustedEnd = 92
    }
    adjustedEnd = Math.max(adjustedStart, adjustedEnd)
  }

  const leadTimeDays =
    typeof overrides?.leadTimeDays === 'number' && Number.isFinite(overrides.leadTimeDays) && overrides.leadTimeDays >= 0
      ? Math.round(overrides.leadTimeDays)
      : def.defaultLeadTimeDays

  const orderByDay =
    typeof overrides?.orderByDay === 'number' && Number.isFinite(overrides.orderByDay)
      ? Math.round(overrides.orderByDay)
      : adjustedStart - leadTimeDays

  const actualStartDay =
    typeof overrides?.actualStartDay === 'number' && Number.isFinite(overrides.actualStartDay)
      ? Math.max(0, Math.round(overrides.actualStartDay))
      : undefined
  const actualEndDay =
    typeof overrides?.actualEndDay === 'number' && Number.isFinite(overrides.actualEndDay)
      ? Math.max(actualStartDay ?? 0, Math.round(overrides.actualEndDay))
      : undefined
  const phaseOrder =
    typeof overrides?.phaseOrder === 'number' && Number.isFinite(overrides.phaseOrder) && overrides.phaseOrder >= 0
      ? Math.round(overrides.phaseOrder)
      : def.phaseOrder
  const status: BomLifecycleStatus =
    overrides?.status && (BOM_LIFECYCLE_STATUSES as readonly string[]).includes(overrides.status)
      ? overrides.status
      : 'planned'

  return {
    phaseId,
    phaseName: overrides?.phaseName?.trim() || def.phaseName,
    phaseOrder,
    plannedStartDay: adjustedStart,
    plannedEndDay: adjustedEnd,
    ...(actualStartDay !== undefined ? { actualStartDay } : {}),
    ...(actualEndDay !== undefined ? { actualEndDay } : {}),
    leadTimeDays,
    orderByDay,
    status,
    ...(overrides?.validFrom ? { validFrom: overrides.validFrom } : {}),
    ...(overrides?.validTo ? { validTo: overrides.validTo } : {}),
  }
}

export interface PhaseScheduleSummary {
  readonly phaseId: BomPhaseId
  readonly phaseName: string
  readonly phaseOrder: number
  readonly startDay: number
  readonly endDay: number
  readonly earliestOrderByDay: number
  readonly lineCount: number
  readonly materialUsd: number
  readonly laborUsd: number
  readonly equipmentUsd: number
  readonly subtotalUsd: number
}

export interface ProcurementMilestone {
  readonly orderByDay: number
  readonly lineId: string
  readonly sku: string
  readonly name: string
  readonly phaseId: BomPhaseId
  readonly leadTimeDays: number
  readonly plannedStartDay: number
  readonly materialUsd: number
  readonly status: BomLifecycleStatus
}

export interface Bom4dSchedule {
  readonly totalDurationDays: number
  readonly phases: readonly PhaseScheduleSummary[]
  readonly procurementOrderQueue: readonly ProcurementMilestone[]
  readonly cumulativeCashflowByDay: readonly {
    readonly day: number
    readonly cumulativeDirectUsd: number
    readonly incrementalUsd: number
  }[]
}

/**
 * Compile a 4D construction schedule, procurement order-by queue, and S-curve cashflow
 * directly from any `PascalBomDocument`.
 */
function resolveEffectiveWindow(t: BomTemporalMetadata): {
  readonly effStart: number
  readonly effEnd: number
  readonly safeOrderByDay: number
} {
  const safePlannedStart = Number.isFinite(t.plannedStartDay) ? Math.max(0, Math.round(t.plannedStartDay)) : 0
  const safePlannedEnd = Number.isFinite(t.plannedEndDay) ? Math.max(safePlannedStart, Math.round(t.plannedEndDay)) : safePlannedStart
  const plannedDuration = Math.max(0, safePlannedEnd - safePlannedStart)
  const effStart =
    typeof t.actualStartDay === 'number' && Number.isFinite(t.actualStartDay)
      ? Math.max(0, Math.round(t.actualStartDay))
      : safePlannedStart
  const effEnd =
    typeof t.actualEndDay === 'number' && Number.isFinite(t.actualEndDay)
      ? Math.max(effStart, Math.round(t.actualEndDay))
      : Math.max(effStart + plannedDuration, safePlannedEnd)
  const safeOrderByDay = Number.isFinite(t.orderByDay) ? Math.round(t.orderByDay) : effStart
  return { effStart, effEnd, safeOrderByDay }
}

export function build4dSchedule(doc: PascalBomDocument): Bom4dSchedule {
  const phaseMap = new Map<
    BomPhaseId,
    {
      phaseId: BomPhaseId
      phaseName: string
      phaseOrder: number
      startDay: number
      endDay: number
      earliestOrderByDay: number
      lineCount: number
      materialUsd: number
      laborUsd: number
      equipmentUsd: number
      subtotalUsd: number
    }
  >()
  const procurementOrderQueue: ProcurementMilestone[] = []
  const spendByDay = new Map<number, number>()
  let maxDay = 0

  for (const line of doc.lines) {
    const t = line.temporal ?? inferBomTemporalMetadata(line.classification, line.provenance.costScope)
    const { effStart, effEnd, safeOrderByDay } = resolveEffectiveWindow(t)
    if (effEnd > maxDay) maxDay = effEnd

    const existing = phaseMap.get(t.phaseId)
    if (!existing) {
      phaseMap.set(t.phaseId, {
        phaseId: t.phaseId,
        phaseName: t.phaseName,
        phaseOrder: t.phaseOrder,
        startDay: effStart,
        endDay: effEnd,
        earliestOrderByDay: safeOrderByDay,
        lineCount: 1,
        materialUsd: line.cost.extendedMaterialUsd,
        laborUsd: line.cost.extendedLaborUsd,
        equipmentUsd: line.cost.extendedEquipmentUsd,
        subtotalUsd: line.cost.extendedTotalUsd,
      })
    } else {
      existing.startDay = Math.min(existing.startDay, effStart)
      existing.endDay = Math.max(existing.endDay, effEnd)
      existing.earliestOrderByDay = Math.min(existing.earliestOrderByDay, safeOrderByDay)
      existing.lineCount += 1
      existing.materialUsd = round2(existing.materialUsd + line.cost.extendedMaterialUsd)
      existing.laborUsd = round2(existing.laborUsd + line.cost.extendedLaborUsd)
      existing.equipmentUsd = round2(existing.equipmentUsd + line.cost.extendedEquipmentUsd)
      existing.subtotalUsd = round2(existing.subtotalUsd + line.cost.extendedTotalUsd)
    }

    if (line.cost.extendedMaterialUsd > 0) {
      procurementOrderQueue.push({
        orderByDay: safeOrderByDay,
        lineId: line.lineId,
        sku: line.identity.sku,
        name: line.identity.name,
        phaseId: t.phaseId,
        leadTimeDays: t.leadTimeDays,
        plannedStartDay: effStart,
        materialUsd: line.cost.extendedMaterialUsd,
        status: t.status,
      })
    }

    // Material outlays occur at orderByDay (clamped >= 0); labor/equipment outlays occur at effEnd
    if (line.cost.extendedMaterialUsd > 0) {
      const matDay = Math.max(0, safeOrderByDay)
      spendByDay.set(matDay, round2((spendByDay.get(matDay) ?? 0) + line.cost.extendedMaterialUsd))
    }
    const installOutlay = round2(line.cost.extendedLaborUsd + line.cost.extendedEquipmentUsd)
    if (installOutlay > 0) {
      spendByDay.set(effEnd, round2((spendByDay.get(effEnd) ?? 0) + installOutlay))
    }
  }

  const phases = [...phaseMap.values()].sort((a, b) => a.phaseOrder - b.phaseOrder)
  procurementOrderQueue.sort((a, b) => a.orderByDay - b.orderByDay || b.materialUsd - a.materialUsd)

  const sortedDays = [...spendByDay.keys()].sort((a, b) => a - b)
  let running = 0
  const cumulativeCashflowByDay = sortedDays.map((day) => {
    const inc = round2(spendByDay.get(day) ?? 0)
    running = round2(running + inc)
    return { day, cumulativeDirectUsd: running, incrementalUsd: inc }
  })

  return {
    totalDurationDays: maxDay,
    phases,
    procurementOrderQueue,
    cumulativeCashflowByDay,
  }
}

export type TimelineNodeState = 'installed' | 'in-progress' | 'at-risk-order' | 'ordered' | 'future'

export interface BomTimelineSlice {
  readonly day: number
  readonly installedLines: readonly PascalBomLine[]
  readonly inProgressLines: readonly PascalBomLine[]
  readonly atRiskProcurementLines: readonly PascalBomLine[]
  readonly futureLines: readonly PascalBomLine[]
  readonly visibleNodeIds: readonly string[]
  readonly inProgressNodeIds: readonly string[]
  readonly atRiskNodeIds: readonly string[]
  readonly earnedDirectUsd: number
  readonly percentDirectCostComplete: number
}

/**
 * Slice a `PascalBomDocument` at any construction day `day` to drive a 4D 3D-viewer timeline scrubber
 * and procurement risk highlighter.
 */
export function sliceBomAtDay(doc: PascalBomDocument, day: number): BomTimelineSlice {
  const safeDay = Number.isFinite(day) ? day : 0
  const installedLines: PascalBomLine[] = []
  const inProgressLines: PascalBomLine[] = []
  const atRiskProcurementLines: PascalBomLine[] = []
  const futureLines: PascalBomLine[] = []

  const visibleNodes = new Set<string>()
  const inProgressNodes = new Set<string>()
  const atRiskNodes = new Set<string>()

  let totalDirectUsd = 0
  let completedUsd = 0

  for (const line of doc.lines) {
    const t = line.temporal ?? inferBomTemporalMetadata(line.classification, line.provenance.costScope)
    totalDirectUsd += line.cost.extendedTotalUsd

    const { effStart, effEnd, safeOrderByDay } = resolveEffectiveWindow(t)

    // Strictly time-based scrubber evaluation so scrubbing backwards before effEnd never leaks future installations
    const isInstalled = safeDay >= effEnd
    const isInProgress = !isInstalled && safeDay >= effStart
    const isAtRisk =
      !isInstalled && !isInProgress && t.status === 'planned' && line.cost.extendedMaterialUsd > 0 && safeDay >= safeOrderByDay

    if (isInstalled) {
      installedLines.push(line)
      completedUsd += line.cost.extendedTotalUsd
      for (const id of line.provenance.nodeIds) visibleNodes.add(id)
    } else if (isInProgress) {
      inProgressLines.push(line)
      completedUsd += line.cost.extendedTotalUsd * 0.5
      for (const id of line.provenance.nodeIds) {
        visibleNodes.add(id)
        inProgressNodes.add(id)
      }
    } else {
      futureLines.push(line)
      if (isAtRisk) {
        atRiskProcurementLines.push(line)
        for (const id of line.provenance.nodeIds) atRiskNodes.add(id)
      }
    }
  }

  const earnedDirectUsd = round2(completedUsd)
  return {
    day: safeDay,
    installedLines,
    inProgressLines,
    atRiskProcurementLines,
    futureLines,
    visibleNodeIds: [...visibleNodes].sort(),
    inProgressNodeIds: [...inProgressNodes].sort(),
    atRiskNodeIds: [...atRiskNodes].sort(),
    earnedDirectUsd,
    percentDirectCostComplete: totalDirectUsd > 0 ? round2((earnedDirectUsd / totalDirectUsd) * 100) : 100,
  }
}
