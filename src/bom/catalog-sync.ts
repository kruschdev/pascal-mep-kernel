/**
 * Bidirectional 4D Parts Catalog <-> Pascal 3D Scene Graph Sync Engine (`pascal-bom/1.1`).
 *
 * - Forward projection: Pascal Scene + `PascalBomDocument` -> Relational Catalog Tables & PostgreSQL SQL
 *   (ready for PostgreSQL + `pgvector` and `NVIDIA/auto-ontology` schema ingestion).
 * - Reverse patch: Catalog SKU / price / phase swap -> Deterministic `ScenePatchOp[]` + affected trade
 *   re-audit list + immutable bitemporal revision diff (`diffBomRevisions`).
 *
 * Pure zero-dependency TypeScript (`INV-MEP-01`).
 */

import { type SceneNodeLike, round2 } from '../types'
import { inferBomTemporalMetadata } from './temporal'
import type {
  BomCostScope,
  BomLifecycleStatus,
  BomPhaseId,
  BomTradeId,
  BomUnit,
  PascalBomDocument,
  PascalBomLine,
} from './types'

export interface CatalogPartRow {
  readonly partId: string
  readonly sku: string
  readonly name: string
  readonly manufacturer: string | null
  readonly series: string | null
  readonly trade: BomTradeId
  readonly csiMasterFormat: string
  readonly uniFormat: string
  readonly unit: BomUnit
  readonly nominalCallout: string | null
  readonly cadSlug: string | null
  readonly pascalSkuId: string | null
  readonly ontologyConcept: string | null
}

export interface PartPriceVersionRow {
  readonly partId: string
  readonly unitMaterialUsd: number
  readonly laborHoursPerUnit: number
  readonly laborRateUsd: number
  readonly unitEquipmentUsd: number
  readonly leadTimeDays: number
  readonly validFrom: string
  readonly validTo: string | null
}

export interface PartEquivalenceRow {
  readonly ontologyConcept: string
  readonly partId: string
  readonly sku: string
  readonly sourcePlugin: string
  readonly costScope: BomCostScope
  readonly csiMasterFormat: string
}

export interface SceneInstanceRow {
  readonly sceneId: string
  readonly revisionId: string
  readonly instanceKey: string
  readonly nodeId: string
  readonly partId: string
  readonly lineId: string
  readonly trade: BomTradeId
  readonly level: string | null
  readonly room: string | null
  readonly phaseId: BomPhaseId
  readonly plannedStartDay: number
  readonly plannedEndDay: number
  readonly orderByDay: number
  readonly status: BomLifecycleStatus
  readonly quantityShare: number
  readonly validFrom: string
  readonly validTo: string | null
}

export interface CatalogRelationalProjection {
  readonly sceneId: string
  readonly revisionId: string
  readonly generatedAt: string
  readonly parts: readonly CatalogPartRow[]
  readonly priceVersions: readonly PartPriceVersionRow[]
  readonly equivalences: readonly PartEquivalenceRow[]
  readonly instances: readonly SceneInstanceRow[]
}

export function buildCanonicalPartId(csiMasterFormat: string, sku: string): string {
  const csi = csiMasterFormat.replace(/\s+/g, '')
  const cleanSku = sku.trim().toUpperCase().replace(/[^A-Z0-9._-]+/g, '-')
  return `part:${csi}:${cleanSku}`
}

/**
 * Forward Projection (3D Scene + Unified BOM -> Queryable Relational Catalog Tables).
 * Compatible with PostgreSQL + `pgvector` and `NVIDIA/auto-ontology` semantic ingestion.
 */
export function projectSceneToCatalogTables(
  doc: PascalBomDocument,
  options: {
    readonly sceneId?: string
    readonly revisionId?: string
    readonly nodes?: Readonly<Record<string, SceneNodeLike>>
  } = {},
): CatalogRelationalProjection {
  const projectSlug = doc.project?.name
    ? doc.project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    : ''
  const sceneId = (options.sceneId?.trim() || projectSlug || 'pascal-scene').replace(/[\r\n\0]+/g, ' ').trim() || 'pascal-scene'
  const revisionId = (options.revisionId?.trim() || doc.project?.revisionId?.trim() || 'rev-1').replace(/[\r\n\0]+/g, ' ').trim() || 'rev-1'
  const validFrom = doc.generatedAt

  const partsMap = new Map<string, CatalogPartRow>()
  const priceMap = new Map<string, PartPriceVersionRow>()
  const equivMap = new Map<string, PartEquivalenceRow>()
  const instances: SceneInstanceRow[] = []

  const allLines = [...doc.lines, ...doc.supersededLines]
  for (const line of allLines) {
    const partId =
      line.partRef?.canonicalPartId ||
      buildCanonicalPartId(line.classification.csiMasterFormat, line.identity.sku)
    const ontologyConcept =
      line.partRef?.ontologyConcept ||
      (line.provenance.dedupeKey ? `concept:${line.provenance.dedupeKey}` : `concept:csi:${line.classification.csiMasterFormat.replace(/\s+/g, '')}`)

    if (!partsMap.has(partId)) {
      partsMap.set(partId, {
        partId,
        sku: line.identity.sku,
        name: line.identity.name,
        manufacturer: line.identity.manufacturer ?? null,
        series: line.identity.series ?? null,
        trade: line.classification.trade,
        csiMasterFormat: line.classification.csiMasterFormat,
        uniFormat: line.classification.uniFormat,
        unit: line.cost.unit,
        nominalCallout: line.identity.nominalCallout ?? null,
        cadSlug: line.identity.cadSlug ?? null,
        pascalSkuId: line.identity.pascalSkuId ?? null,
        ontologyConcept,
      })
    }

    const t = line.temporal ?? inferBomTemporalMetadata(line.classification, line.provenance.costScope)
    const effectiveValidFrom = t.validFrom ?? validFrom
    const priceKey = `${partId}::${effectiveValidFrom}`

    if (!priceMap.has(priceKey)) {
      priceMap.set(priceKey, {
        partId,
        unitMaterialUsd: line.cost.unitMaterialUsd,
        laborHoursPerUnit: line.cost.laborHoursPerUnit,
        laborRateUsd: line.cost.laborRateUsd,
        unitEquipmentUsd: line.cost.unitEquipmentUsd,
        leadTimeDays: t.leadTimeDays,
        validFrom: effectiveValidFrom,
        validTo: t.validTo ?? null,
      })
    }

    const eqKey = `${ontologyConcept}::${partId}::${line.provenance.sourcePlugin}`
    if (!equivMap.has(eqKey)) {
      equivMap.set(eqKey, {
        ontologyConcept,
        partId,
        sku: line.identity.sku,
        sourcePlugin: line.provenance.sourcePlugin,
        costScope: line.provenance.costScope,
        csiMasterFormat: line.classification.csiMasterFormat,
      })
    }
  }

  // Only active lines project into active `scene_instances`
  const usedInstanceKeys = new Set<string>()
  const instanceKeyCounts = new Map<string, number>()
  for (const line of doc.lines) {
    const partId =
      line.partRef?.canonicalPartId ||
      buildCanonicalPartId(line.classification.csiMasterFormat, line.identity.sku)
    const t = line.temporal ?? inferBomTemporalMetadata(line.classification, line.provenance.costScope)
    const rawNodeIds = line.provenance.nodeIds.length > 0 ? line.provenance.nodeIds : [`aggregate:${line.lineId}`]
    const nodeCounts = new Map<string, number>()
    for (const id of rawNodeIds) {
      nodeCounts.set(id, (nodeCounts.get(id) ?? 0) + 1)
    }
    const uniqueNodeIds = [...nodeCounts.keys()]
    const totalWeight = rawNodeIds.length

    for (let i = 0; i < uniqueNodeIds.length; i++) {
      const nodeId = uniqueNodeIds[i]!
      const weight = nodeCounts.get(nodeId) ?? 1
      const qtyShare = Math.round(((line.cost.quantity * weight) / totalWeight) * 1000) / 1000
      const node = options.nodes?.[nodeId]
      const room =
        (typeof node?.roomName === 'string' && node.roomName.trim()) ||
        line.provenance.rooms[Math.min(i, Math.max(0, line.provenance.rooms.length - 1))] ||
        null
      const level =
        line.provenance.levels[Math.min(i, Math.max(0, line.provenance.levels.length - 1))] ||
        (typeof node?.parentId === 'string' ? node.parentId : null)

      const baseInstanceKey = `${sceneId}:${revisionId}:${nodeId}:${line.lineId}`
      let suffix = (instanceKeyCounts.get(baseInstanceKey) ?? 0) + 1
      let instanceKey = suffix === 1 ? baseInstanceKey : `${baseInstanceKey}#${suffix}`
      while (usedInstanceKeys.has(instanceKey)) {
        suffix += 1
        instanceKey = `${baseInstanceKey}#${suffix}`
      }
      instanceKeyCounts.set(baseInstanceKey, suffix)
      usedInstanceKeys.add(instanceKey)

      instances.push({
        sceneId,
        revisionId,
        instanceKey,
        nodeId,
        partId,
        lineId: line.lineId,
        trade: line.classification.trade,
        level,
        room,
        phaseId: t.phaseId,
        plannedStartDay: t.plannedStartDay,
        plannedEndDay: t.plannedEndDay,
        orderByDay: t.orderByDay,
        status: t.status,
        quantityShare: qtyShare,
        validFrom: t.validFrom ?? validFrom,
        validTo: t.validTo ?? null,
      })
    }
  }

  return {
    sceneId,
    revisionId,
    generatedAt: doc.generatedAt,
    parts: [...partsMap.values()].sort((a, b) => a.partId.localeCompare(b.partId)),
    priceVersions: [...priceMap.values()].sort(
      (a, b) => a.partId.localeCompare(b.partId) || a.validFrom.localeCompare(b.validFrom),
    ),
    equivalences: [...equivMap.values()].sort((a, b) => a.ontologyConcept.localeCompare(b.ontologyConcept)),
    instances,
  }
}

function sqlCommentToken(v: string): string {
  return String(v).replace(/[\r\n\0]+/g, ' ').trim()
}

function sqlStr(v: string | null | undefined): string {
  if (v === null || v === undefined) return 'NULL'
  return `'${String(v).replace(/\0/g, '').replace(/'/g, "''")}'`
}

function sqlInt(v: number, col: string): string {
  if (!Number.isFinite(v) || !Number.isInteger(v)) {
    throw new RangeError(`Invalid SQL integer for ${col}: ${String(v)}`)
  }
  return String(v)
}

function sqlNum(v: number, digits: number, col: string): string {
  if (!Number.isFinite(v)) {
    throw new RangeError(`Invalid SQL numeric for ${col}: ${String(v)}`)
  }
  return v.toFixed(digits)
}

export interface ExportCatalogSqlOptions {
  /**
   * When `true` (default), emits `CREATE TABLE IF NOT EXISTS ...` DDL before the `BEGIN;` transaction.
   * Pass `{ includeDdl: false }` on subsequent projections when concatenating multiple scenes into one SQL file.
   */
  includeDdl?: boolean
}

/**
 * Emit PostgreSQL DDL + idempotent `INSERT ... ON CONFLICT` SQL for PostgreSQL 15+ and
 * `NVIDIA/auto-ontology` schema ingestion.
 */
export function exportCatalogToPostgresSql(
  proj: CatalogRelationalProjection,
  options: ExportCatalogSqlOptions = {},
): string {
  const includeDdl = options.includeDdl ?? true
  const out: string[] = [
    `-- Pascal 4D Cross-Trade Parts Catalog Projection (schema: pascal-bom/1.1)`,
    `-- Scene: ${sqlCommentToken(proj.sceneId)} | Revision: ${sqlCommentToken(proj.revisionId)} | Generated: ${sqlCommentToken(proj.generatedAt)}`,
    `-- Compatible with PostgreSQL 15+ and NVIDIA/auto-ontology schema ingestion.`,
    '',
  ]

  if (includeDdl) {
    out.push(
      'CREATE TABLE IF NOT EXISTS pascal_catalog_parts (',
      '  part_id TEXT PRIMARY KEY,',
      '  sku TEXT NOT NULL,',
      '  name TEXT NOT NULL,',
      '  manufacturer TEXT,',
      '  series TEXT,',
      '  trade TEXT NOT NULL,',
      '  csi_masterformat TEXT NOT NULL,',
      '  uniformat TEXT NOT NULL,',
      '  unit TEXT NOT NULL,',
      '  nominal_callout TEXT,',
      '  cad_slug TEXT,',
      '  pascal_sku_id TEXT,',
      '  ontology_concept TEXT',
      ');',
      '',
      'CREATE TABLE IF NOT EXISTS pascal_part_price_versions (',
      '  part_id TEXT NOT NULL REFERENCES pascal_catalog_parts(part_id),',
      '  unit_material_usd NUMERIC(12,2) NOT NULL,',
      '  labor_hours_per_unit NUMERIC(10,3) NOT NULL,',
      '  labor_rate_usd NUMERIC(10,2) NOT NULL,',
      '  unit_equipment_usd NUMERIC(12,2) NOT NULL,',
      '  lead_time_days INTEGER NOT NULL,',
      '  valid_from TIMESTAMPTZ NOT NULL,',
      '  valid_to TIMESTAMPTZ,',
      '  PRIMARY KEY (part_id, valid_from)',
      ');',
      '',
      'CREATE TABLE IF NOT EXISTS pascal_part_equivalences (',
      '  ontology_concept TEXT NOT NULL,',
      '  part_id TEXT NOT NULL REFERENCES pascal_catalog_parts(part_id),',
      '  sku TEXT NOT NULL,',
      '  source_plugin TEXT NOT NULL,',
      '  cost_scope TEXT NOT NULL,',
      '  csi_masterformat TEXT NOT NULL,',
      '  PRIMARY KEY (ontology_concept, part_id, source_plugin)',
      ');',
      '',
      'CREATE TABLE IF NOT EXISTS pascal_scene_instances (',
      '  instance_key TEXT PRIMARY KEY,',
      '  scene_id TEXT NOT NULL,',
      '  revision_id TEXT NOT NULL,',
      '  node_id TEXT NOT NULL,',
      '  part_id TEXT NOT NULL REFERENCES pascal_catalog_parts(part_id),',
      '  line_id TEXT NOT NULL,',
      '  trade TEXT NOT NULL,',
      '  level_name TEXT,',
      '  room_name TEXT,',
      '  phase_id TEXT NOT NULL,',
      '  planned_start_day INTEGER NOT NULL,',
      '  planned_end_day INTEGER NOT NULL,',
      '  order_by_day INTEGER NOT NULL,',
      '  status TEXT NOT NULL,',
      '  quantity_share NUMERIC(12,3) NOT NULL,',
      '  valid_from TIMESTAMPTZ NOT NULL,',
      '  valid_to TIMESTAMPTZ',
      ');',
      '',
    )
  }

  out.push('BEGIN;')

  for (const p of proj.parts) {
    out.push(
      `INSERT INTO pascal_catalog_parts (part_id, sku, name, manufacturer, series, trade, csi_masterformat, uniformat, unit, nominal_callout, cad_slug, pascal_sku_id, ontology_concept) VALUES (${sqlStr(p.partId)}, ${sqlStr(p.sku)}, ${sqlStr(p.name)}, ${sqlStr(p.manufacturer)}, ${sqlStr(p.series)}, ${sqlStr(p.trade)}, ${sqlStr(p.csiMasterFormat)}, ${sqlStr(p.uniFormat)}, ${sqlStr(p.unit)}, ${sqlStr(p.nominalCallout)}, ${sqlStr(p.cadSlug)}, ${sqlStr(p.pascalSkuId)}, ${sqlStr(p.ontologyConcept)}) ON CONFLICT (part_id) DO UPDATE SET sku = EXCLUDED.sku, name = EXCLUDED.name, manufacturer = EXCLUDED.manufacturer, series = EXCLUDED.series, trade = EXCLUDED.trade, csi_masterformat = EXCLUDED.csi_masterformat, uniformat = EXCLUDED.uniformat, unit = EXCLUDED.unit, nominal_callout = EXCLUDED.nominal_callout, cad_slug = EXCLUDED.cad_slug, pascal_sku_id = EXCLUDED.pascal_sku_id, ontology_concept = EXCLUDED.ontology_concept;`,
    )
  }

  for (const pv of proj.priceVersions) {
    out.push(
      `INSERT INTO pascal_part_price_versions (part_id, unit_material_usd, labor_hours_per_unit, labor_rate_usd, unit_equipment_usd, lead_time_days, valid_from, valid_to) VALUES (${sqlStr(pv.partId)}, ${sqlNum(pv.unitMaterialUsd, 2, 'unit_material_usd')}, ${sqlNum(pv.laborHoursPerUnit, 3, 'labor_hours_per_unit')}, ${sqlNum(pv.laborRateUsd, 2, 'labor_rate_usd')}, ${sqlNum(pv.unitEquipmentUsd, 2, 'unit_equipment_usd')}, ${sqlInt(pv.leadTimeDays, 'lead_time_days')}, ${sqlStr(pv.validFrom)}, ${sqlStr(pv.validTo)}) ON CONFLICT (part_id, valid_from) DO NOTHING;`,
    )
  }

  for (const eq of proj.equivalences) {
    out.push(
      `INSERT INTO pascal_part_equivalences (ontology_concept, part_id, sku, source_plugin, cost_scope, csi_masterformat) VALUES (${sqlStr(eq.ontologyConcept)}, ${sqlStr(eq.partId)}, ${sqlStr(eq.sku)}, ${sqlStr(eq.sourcePlugin)}, ${sqlStr(eq.costScope)}, ${sqlStr(eq.csiMasterFormat)}) ON CONFLICT DO NOTHING;`,
    )
  }

  for (const inst of proj.instances) {
    out.push(
      `INSERT INTO pascal_scene_instances (instance_key, scene_id, revision_id, node_id, part_id, line_id, trade, level_name, room_name, phase_id, planned_start_day, planned_end_day, order_by_day, status, quantity_share, valid_from, valid_to) VALUES (${sqlStr(inst.instanceKey)}, ${sqlStr(inst.sceneId)}, ${sqlStr(inst.revisionId)}, ${sqlStr(inst.nodeId)}, ${sqlStr(inst.partId)}, ${sqlStr(inst.lineId)}, ${sqlStr(inst.trade)}, ${sqlStr(inst.level)}, ${sqlStr(inst.room)}, ${sqlStr(inst.phaseId)}, ${sqlInt(inst.plannedStartDay, 'planned_start_day')}, ${sqlInt(inst.plannedEndDay, 'planned_end_day')}, ${sqlInt(inst.orderByDay, 'order_by_day')}, ${sqlStr(inst.status)}, ${sqlNum(inst.quantityShare, 3, 'quantity_share')}, ${sqlStr(inst.validFrom)}, ${sqlStr(inst.validTo)}) ON CONFLICT (instance_key) DO UPDATE SET part_id = EXCLUDED.part_id, trade = EXCLUDED.trade, level_name = EXCLUDED.level_name, room_name = EXCLUDED.room_name, phase_id = EXCLUDED.phase_id, planned_start_day = EXCLUDED.planned_start_day, planned_end_day = EXCLUDED.planned_end_day, order_by_day = EXCLUDED.order_by_day, status = EXCLUDED.status, quantity_share = EXCLUDED.quantity_share, valid_from = EXCLUDED.valid_from, valid_to = EXCLUDED.valid_to;`,
    )
  }

  out.push('COMMIT;', '')
  return out.join('\n')
}

export interface CatalogSwapSelector {
  readonly sku?: string
  readonly csiPrefix?: string
  readonly roomName?: string
  readonly nodeIds?: readonly string[]
}

export interface CatalogSwapReplacement {
  readonly sku: string
  readonly name?: string
  readonly manufacturer?: string
  readonly unitPriceOverrideUsd?: number
  readonly dimensionsMm?: readonly [number, number, number]
  readonly modelPath?: string
  readonly phaseId?: BomPhaseId
  readonly status?: BomLifecycleStatus
}

export interface ScenePatchOp {
  readonly op: 'update-node'
  readonly nodeId: string
  readonly before: Readonly<Record<string, unknown>>
  readonly after: Readonly<Record<string, unknown>>
  readonly requiresBrepReforge: boolean
  readonly affectedTrades: readonly BomTradeId[]
}

export interface CatalogSwapPatchPlan {
  readonly revisionId: string
  readonly matchedNodeIds: readonly string[]
  readonly ops: readonly ScenePatchOp[]
  readonly affectedTrades: readonly BomTradeId[]
  readonly requiresBrepReforge: boolean
}

function inferAffectedTradesForNode(node: SceneNodeLike): BomTradeId[] {
  const trades = new Set<BomTradeId>()
  const t = String(node.type ?? '')
  const csi = String(node.customCsiDivision ?? node.csiDivision ?? '').replace(/\s+/g, '')
  const text = `${node.name ?? ''} ${node.sku ?? ''} ${node.customRecipeId ?? ''}`.toLowerCase()

  if (t.startsWith('structural:') || csi.startsWith('05') || csi.startsWith('06')) trades.add('structural')
  if (t.startsWith('plumbing:') || csi.startsWith('22') || /\b(?:toilet|sink|vanity|shower|tub|water\s*heater)\b/.test(text)) {
    trades.add('plumbing')
  }
  if (t.startsWith('hvac:') || csi.startsWith('23') || /\b(?:furnace|heat\s*pump|condenser|erv|dehumidifier)\b/.test(text)) {
    trades.add('hvac')
  }
  if (t.startsWith('electrical:') || csi.startsWith('26') || /\b(?:evse|panel|breaker|charger|inverter|light|fan)\b/.test(text)) {
    trades.add('electrical')
  }
  if (t.startsWith('surfaces:') || csi.startsWith('07') || csi.startsWith('09')) trades.add('surfaces')
  if (t.startsWith('furnishings:') || csi.startsWith('12')) trades.add('furnishings')
  if (csi.startsWith('08') || /\b(?:window|door)\b/.test(text)) trades.add('fenestration')
  if (trades.size === 0) trades.add('fixtures')
  return [...trades].sort()
}

/**
 * Reverse Sync (Queryable Catalog -> Deterministic Pascal 3D Scene Patch).
 * Plans reversible `ScenePatchOp[]` and flags which trade code audits & B-Rep reforges must re-run.
 */
export function planCatalogSwapPatch(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  selector: CatalogSwapSelector,
  replacement: CatalogSwapReplacement,
  options: { readonly revisionId?: string } = {},
): CatalogSwapPatchPlan {
  const revisionId = options.revisionId?.trim() || `rev-${Date.now()}`
  const nodeIdSet = selector.nodeIds && selector.nodeIds.length > 0 ? new Set(selector.nodeIds) : null
  const targetSku = selector.sku?.trim().toUpperCase() || ''
  const targetCsi = selector.csiPrefix?.replace(/\s+/g, '') || ''
  const targetRoom = selector.roomName?.trim().toLowerCase() || ''
  const hasCriterion = Boolean(nodeIdSet || targetSku || targetCsi || targetRoom)
  if (!hasCriterion) {
    return { revisionId, matchedNodeIds: [], ops: [], affectedTrades: [], requiresBrepReforge: false }
  }

  const ops: ScenePatchOp[] = []
  const allAffectedTrades = new Set<BomTradeId>()
  let anyReforge = false

  for (const node of Object.values(nodes)) {
    if (nodeIdSet && !nodeIdSet.has(node.id)) continue
    if (targetSku && String(node.sku ?? '').trim().toUpperCase() !== targetSku) continue
    if (targetCsi) {
      const nodeCsi = String(node.customCsiDivision ?? node.csiDivision ?? '').replace(/\s+/g, '')
      if (!nodeCsi.startsWith(targetCsi)) continue
    }
    if (targetRoom && String(node.roomName ?? '').trim().toLowerCase() !== targetRoom) continue

    const before: Record<string, unknown> = {}
    const after: Record<string, unknown> = {}

    const setField = (key: string, nextVal: unknown) => {
      if (nextVal === undefined) return
      before[key] = node[key]
      after[key] = nextVal
    }

    setField('sku', replacement.sku)
    if (replacement.name !== undefined) setField('name', replacement.name)
    if (replacement.manufacturer !== undefined) setField('customManufacturer', replacement.manufacturer)
    if (replacement.unitPriceOverrideUsd !== undefined) setField('unitPriceOverrideUsd', replacement.unitPriceOverrideUsd)
    if (replacement.modelPath !== undefined) setField('modelPath', replacement.modelPath)
    if (replacement.phaseId !== undefined) setField('phaseId', replacement.phaseId)
    if (replacement.status !== undefined) setField('lifecycleStatus', replacement.status)

    let dimsChanged = false
    if (replacement.dimensionsMm) {
      const prevDims = Array.isArray(node.dimensionsMm) ? node.dimensionsMm : node.customDimensionsMm
      dimsChanged =
        !Array.isArray(prevDims) ||
        prevDims.length !== 3 ||
        prevDims[0] !== replacement.dimensionsMm[0] ||
        prevDims[1] !== replacement.dimensionsMm[1] ||
        prevDims[2] !== replacement.dimensionsMm[2]
      setField('dimensionsMm', [...replacement.dimensionsMm])
      setField('customDimensionsMm', [...replacement.dimensionsMm])
    }

    const trades = inferAffectedTradesForNode(node)
    for (const tr of trades) allAffectedTrades.add(tr)
    if (dimsChanged) anyReforge = true

    ops.push({
      op: 'update-node',
      nodeId: node.id,
      before,
      after,
      requiresBrepReforge: dimsChanged,
      affectedTrades: trades,
    })
  }

  return {
    revisionId,
    matchedNodeIds: ops.map((o) => o.nodeId),
    ops,
    affectedTrades: [...allAffectedTrades].sort(),
    requiresBrepReforge: anyReforge,
  }
}

/**
 * Pure immutable application of a `CatalogSwapPatchPlan` to a Pascal scene graph.
 */
export function applyScenePatch(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  plan: CatalogSwapPatchPlan,
): Record<string, SceneNodeLike> {
  const next: Record<string, SceneNodeLike> = { ...nodes }
  for (const op of plan.ops) {
    if (!Object.hasOwn(next, op.nodeId)) continue
    const cur = next[op.nodeId]!
    next[op.nodeId] = { ...cur, ...op.after }
  }
  return next
}

export interface BomRevisionDelta {
  readonly fromRevision: string
  readonly toRevision: string
  readonly addedLines: readonly PascalBomLine[]
  readonly removedLines: readonly PascalBomLine[]
  readonly changedLines: readonly {
    readonly lineId: string
    readonly sku: string
    readonly name: string
    readonly deltaQuantity: number
    readonly deltaUnitMaterialUsd: number
    readonly deltaTotalUsd: number
    readonly phaseChanged: boolean
  }[]
  readonly deltaMaterialUsd: number
  readonly deltaLaborUsd: number
  readonly deltaEquipmentUsd: number
  readonly deltaGrandTotalUsd: number
}

/**
 * Bitemporal BOM Time-Travel Diff (compare Permit Set vs. Value-Engineered Rev B,
 * or same geometry re-priced across two supplier price books).
 */
export function diffBomRevisions(
  fromDoc: PascalBomDocument,
  toDoc: PascalBomDocument,
): BomRevisionDelta {
  const fromMap = new Map(fromDoc.lines.map((l) => [l.lineId, l]))
  const toMap = new Map(toDoc.lines.map((l) => [l.lineId, l]))

  const addedLines: PascalBomLine[] = []
  const removedLines: PascalBomLine[] = []
  const changedLines: {
    readonly lineId: string
    readonly sku: string
    readonly name: string
    readonly deltaQuantity: number
    readonly deltaUnitMaterialUsd: number
    readonly deltaTotalUsd: number
    readonly phaseChanged: boolean
  }[] = []

  for (const [id, toLine] of toMap.entries()) {
    const fromLine = fromMap.get(id)
    if (!fromLine) {
      addedLines.push(toLine)
      continue
    }
    const dq = round2(toLine.cost.quantity - fromLine.cost.quantity)
    const dUnit = round2(toLine.cost.unitMaterialUsd - fromLine.cost.unitMaterialUsd)
    const dTot = round2(toLine.cost.extendedTotalUsd - fromLine.cost.extendedTotalUsd)
    const fromPhase = (fromLine.temporal ?? inferBomTemporalMetadata(fromLine.classification, fromLine.provenance.costScope)).phaseId
    const toPhase = (toLine.temporal ?? inferBomTemporalMetadata(toLine.classification, toLine.provenance.costScope)).phaseId
    const phaseChanged = toPhase !== fromPhase
    const skuChanged = toLine.identity.sku !== fromLine.identity.sku
    if (dq !== 0 || dUnit !== 0 || dTot !== 0 || phaseChanged || skuChanged) {
      changedLines.push({
        lineId: id,
        sku: toLine.identity.sku,
        name: toLine.identity.name,
        deltaQuantity: dq,
        deltaUnitMaterialUsd: dUnit,
        deltaTotalUsd: dTot,
        phaseChanged,
      })
    }
  }

  for (const [id, fromLine] of fromMap.entries()) {
    if (!toMap.has(id)) removedLines.push(fromLine)
  }

  return {
    fromRevision: fromDoc.project?.revisionId ?? fromDoc.generatedAt,
    toRevision: toDoc.project?.revisionId ?? toDoc.generatedAt,
    addedLines,
    removedLines,
    changedLines,
    deltaMaterialUsd: round2(toDoc.summary.materialSubtotalUsd - fromDoc.summary.materialSubtotalUsd),
    deltaLaborUsd: round2(toDoc.summary.laborSubtotalUsd - fromDoc.summary.laborSubtotalUsd),
    deltaEquipmentUsd: round2(toDoc.summary.equipmentSubtotalUsd - fromDoc.summary.equipmentSubtotalUsd),
    deltaGrandTotalUsd: round2(toDoc.summary.grandTotalUsd - fromDoc.summary.grandTotalUsd),
  }
}
