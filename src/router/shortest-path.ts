/**
 * Layer 2 — Constrained Shortest-Path Solver Over Legal Building Cavities (`@kruschdev/pascal-mep-kernel/router`).
 *
 * Implements `routeInLegalCavities` (`INV-MEP-01`, `INV-MEP-06`, `INV-MEP-07`):
 *   1. Zero-mutation dynamic endpoint port splicing (`from` / `to` -> allowed `LegalCavityGraph` vertices)
 *      plus legal direct same-cavity shortcuts.
 *   2. Two-pass constrained A* with a deterministic binary min-heap and direction-bucket bend tracking:
 *      - Pass 1 (Hard-Free): strictly rejects obstacle clashes, opening-prism hits, roof violations,
 *        outdoor-void excursions, physics-mode violations, and `maxBendDegrees` overruns.
 *      - Pass 2 (Degraded Diagnostic Fallback): invoked ONLY if Pass 1 finds no path (e.g., an
 *        irreducible blocker around an endpoint), allowing penalized transitions (`+5000` per clash)
 *        so the solver never returns empty/NaN and always reports exact `clashObstacleIds` & `ok: false`.
 *   3. Physics-mode post-shaping & strict enforcement:
 *      - `'orthogonal'`: collinear compaction, orthogonal/wall-aligned legs, optional `lateralStaggerM`.
 *      - `'euclidean-cavity'`: line-of-sight string-pulling inside unobstructed open cavities.
 *      - `'gravity-slope'`: strict monotonic downward fall (`y(i) = y(i-1) - horizDist * (minSlopeInPerFt / 12)`),
 *        zero uphill segments (`dy <= 0.002`), and exact `slopeInPerFt`.
 *      - `'non-descending-vent'`: IPC 905.5 horizontal floor (`>= minHorizontalElevationM`) and
 *        IPC 905.2 inverted-U prevention (`<= tieInY`, non-descending).
 *   4. Optional `INV-MEP-07` run reservation on `TradeOccupancyGrid` when `reserveOnCommit === true`.
 *
 * Pure framework-free TypeScript (`INV-MEP-01`): zero React, Three.js, `@pascal-app/*`, Next, Zod, or `node:*`.
 */

import { pathClearOfCeilingJoists, pathClearOfVaultedCeilings } from '../framing/guards'
import type { CeilingJoistPlaneEnvelope, VaultedCeilingVolumeSpec } from '../framing/types'
import {
  type BuildingAnatomy,
  type CanonicalWall,
  type FootprintPointOptions,
  type FootprintSegmentOptions,
  type LevelFootprintModel,
  type LevelRoofShell,
  type SegmentClashParams,
  type TaggedOpeningPrism,
  type TradeOccupancyGrid,
  countPathOpeningPrismHits,
  findNearestWallToPoint,
} from '../anatomy'
import {
  type Vec3,
  countPathBendDegrees,
  countPathElbows,
  polylineHorizontalLengthM,
  polylineLengthM,
  round2,
  round4,
  segmentIntersectsOrientedPrismY,
} from '../types'
import type {
  CavityBand,
  CavityRouteRequest,
  CavityRouteResult,
  CavityVertex,
  LegalCavityGraph,
  RoutingPhysicsMode,
} from './types'

export type RouteInLegalCavitiesParams = {
  readonly anatomy: BuildingAnatomy
  readonly graph: LegalCavityGraph
  readonly occupancy: TradeOccupancyGrid
  readonly request: CavityRouteRequest
}

const DEFAULT_ROOF_CLEARANCE_M = 0.14
const DEFAULT_MIN_SLOPE_IN_PER_FT = 0.25
const UPHILL_TOL_M = 0.002
const DIR_BUCKETS = 19

const CLASH_PENALTY = 5000
const OPENING_PENALTY = 2000
const ROOF_PENALTY = 2000
const OUTDOOR_PENALTY = 2000
const PHYSICS_PENALTY = 1000
const BEND_COST_PER_DEG = 0.0025

const WALL_BANDS: ReadonlySet<CavityBand> = new Set<CavityBand>([
  'under-sill',
  'mid-wall',
  'top-plate',
])

const OPEN_CAVITY_BANDS: ReadonlySet<CavityBand> = new Set<CavityBand>([
  'attic',
  'crawlspace',
  'overhead-plenum',
  'under-slab',
])

// ─── Binary Min-Heap Priority Queue ──────────────────────────────────────────

type HeapEntry = {
  readonly f: number
  readonly g: number
  readonly seq: number
  readonly nodeId: number
  readonly dirBucket: number
  readonly dir: Vec3 | null
  readonly bendDeg: number
  readonly stateKey: number
}

class BinaryMinHeap {
  private readonly items: HeapEntry[] = []

  get size(): number {
    return this.items.length
  }

  push(entry: HeapEntry): void {
    const items = this.items
    items.push(entry)
    let idx = items.length - 1
    while (idx > 0) {
      const parentIdx = (idx - 1) >> 1
      const parent = items[parentIdx]!
      if (this.compare(entry, parent) >= 0) break
      items[idx] = parent
      idx = parentIdx
    }
    items[idx] = entry
  }

  pop(): HeapEntry | undefined {
    const items = this.items
    const n = items.length
    if (n === 0) return undefined
    const top = items[0]!
    const last = items.pop()!
    if (n > 1) {
      let idx = 0
      const half = (n - 1) >> 1
      while (idx < half) {
        let leftIdx = (idx << 1) + 1
        const rightIdx = leftIdx + 1
        let smallest = items[leftIdx]!
        if (rightIdx < n - 1) {
          const right = items[rightIdx]!
          if (this.compare(right, smallest) < 0) {
            leftIdx = rightIdx
            smallest = right
          }
        }
        if (this.compare(last, smallest) <= 0) break
        items[idx] = smallest
        idx = leftIdx
      }
      items[idx] = last
    }
    return top
  }

  private compare(a: HeapEntry, b: HeapEntry): number {
    if (a.f !== b.f) return a.f - b.f
    if (a.g !== b.g) return a.g - b.g
    return a.seq - b.seq
  }
}

// ─── Geometry & Direction Helpers ────────────────────────────────────────────

function sanitizeVec3(v: Vec3): Vec3 {
  const x = typeof v[0] === 'number' && Number.isFinite(v[0]) ? v[0] : 0
  const y = typeof v[1] === 'number' && Number.isFinite(v[1]) ? v[1] : 0
  const z = typeof v[2] === 'number' && Number.isFinite(v[2]) ? v[2] : 0
  return [x, y, z]
}

function roundVec3(v: Vec3): Vec3 {
  return [round4(v[0]), round4(v[1]), round4(v[2])]
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

function distXZ(a: Vec3, b: Vec3): number {
  return Math.hypot(b[0] - a[0], b[2] - a[2])
}

function unitDir(a: Vec3, b: Vec3): Vec3 | null {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const dz = b[2] - a[2]
  const len = Math.hypot(dx, dy, dz)
  if (len < 1e-5) return null
  return [dx / len, dy / len, dz / len]
}

function turnAngleDeg(d1: Vec3 | null, d2: Vec3 | null): number {
  if (!d1 || !d2) return 0
  const dot = Math.max(-1, Math.min(1, d1[0] * d2[0] + d1[1] * d2[1] + d1[2] * d2[2]))
  const deg = (Math.acos(dot) * 180) / Math.PI
  return deg > 2 ? deg : 0
}

function dirToBucket(d: Vec3 | null): number {
  if (!d) return 0
  const [x, y, z] = d
  const ax = Math.abs(x)
  const ay = Math.abs(y)
  const az = Math.abs(z)
  if (ay >= 0.85) return y >= 0 ? 5 : 6
  if (ay > 0.25) {
    const quad = x >= 0 ? (z >= 0 ? 0 : 1) : z >= 0 ? 2 : 3
    return (y >= 0 ? 11 : 15) + quad
  }
  if (ax >= 0.85) return x >= 0 ? 1 : 2
  if (az >= 0.85) return z >= 0 ? 3 : 4
  if (x >= 0 && z >= 0) return 7
  if (x >= 0 && z < 0) return 8
  if (x < 0 && z >= 0) return 9
  return 10
}

function segmentHitsAnyOpening(
  a: Vec3,
  b: Vec3,
  prisms: readonly TaggedOpeningPrism[],
  padM: number | Vec3 = 0,
): boolean {
  for (let i = 0; i < prisms.length; i++) {
    if (segmentIntersectsOrientedPrismY(a, b, prisms[i]!, padM)) return true
  }
  return false
}

function compactPolyline(points: readonly Vec3[], eps = 1e-4): Vec3[] {
  const deduped: Vec3[] = []
  for (const pt of points) {
    const clean = sanitizeVec3(pt)
    if (deduped.length === 0 || dist3(deduped[deduped.length - 1]!, clean) > eps) {
      deduped.push(clean)
    }
  }
  if (deduped.length <= 2) return deduped

  const out: Vec3[] = [deduped[0]!]
  for (let i = 1; i < deduped.length - 1; i++) {
    const prev = out[out.length - 1]!
    const cur = deduped[i]!
    const next = deduped[i + 1]!
    const d1 = unitDir(prev, cur)
    const d2 = unitDir(cur, next)
    if (d1 && d2) {
      const dot = d1[0] * d2[0] + d1[1] * d2[1] + d1[2] * d2[2]
      if (dot > 0.9998) continue
    }
    out.push(cur)
  }
  out.push(deduped[deduped.length - 1]!)
  return out
}

// ─── Polyline Evaluation Helper ──────────────────────────────────────────────

type SegmentEvalContext = {
  readonly occupancy: TradeOccupancyGrid
  readonly clashParams: SegmentClashParams
  readonly openingPrisms: readonly TaggedOpeningPrism[]
  readonly openingPad: Vec3
  readonly roofShell: LevelRoofShell
  readonly footprint: LevelFootprintModel
  readonly fpPointOpts: FootprintPointOptions | undefined
  readonly halfXZ: number
  readonly halfY: number
  readonly roofClearanceM: number
  readonly vaultedCeilings?: readonly VaultedCeilingVolumeSpec[]
  readonly joistPlanes?: readonly CeilingJoistPlaneEnvelope[]
  readonly vaultedPolygons?: readonly (readonly (readonly [number, number])[])[]
  readonly mode: RoutingPhysicsMode
  readonly minHorizY: number | undefined
  readonly tieInY: number
  readonly encounteredObstacleIds: Set<string>
}

type PolylineEval = {
  readonly points: readonly Vec3[]
  readonly lengthM: number
  readonly internalBendDeg: number
  readonly firstDir: Vec3 | null
  readonly lastDir: Vec3 | null
  readonly clashNodeIds: readonly string[]
  readonly openingHits: number
  readonly roofOk: boolean
  readonly footprintOk: boolean
  readonly physicsHardOk: boolean
}

function checkSegmentPhysicsOk(
  a: Vec3,
  b: Vec3,
  ctx: SegmentEvalContext,
): boolean {
  const hDist = distXZ(a, b)
  const dy = b[1] - a[1]

  if (ctx.mode === 'gravity-slope') {
    if (dy > UPHILL_TOL_M) return false
    return true
  }

  if (ctx.mode === 'non-descending-vent') {
    if (dy < -UPHILL_TOL_M) return false
    const floorY = ctx.minHorizY
    if (floorY !== undefined && hDist > 0.01) {
      if (a[1] < floorY - 1e-4 || b[1] < floorY - 1e-4) return false
    }
    const ceilingEnforced = floorY === undefined || ctx.tieInY >= floorY - 1e-4
    if (ceilingEnforced) {
      if (a[1] > ctx.tieInY + 1e-4 || b[1] > ctx.tieInY + 1e-4) return false
    }
    return true
  }

  if (ctx.minHorizY !== undefined && hDist > 0.01) {
    if (a[1] < ctx.minHorizY - 1e-4 || b[1] < ctx.minHorizY - 1e-4) return false
  }
  return true
}

function evaluatePolyline(
  rawPoints: readonly Vec3[],
  ctx: SegmentEvalContext,
  allowStartExteriorMargin: boolean,
  allowEndExteriorMargin: boolean = allowStartExteriorMargin,
): PolylineEval {
  const points = compactPolyline(rawPoints)
  const clashSet = new Set<string>()
  let openingHits = 0
  let footprintOk = true
  let physicsHardOk = true
  let lengthM = 0
  let internalBendDeg = 0
  let firstDir: Vec3 | null = null
  let lastDir: Vec3 | null = null

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!
    const b = points[i]!
    const segLen = dist3(a, b)
    lengthM += segLen

    const d = unitDir(a, b)
    if (d) {
      if (!firstDir) firstDir = d
      if (lastDir) internalBendDeg += turnAngleDeg(lastDir, d)
      lastDir = d
    }

    const hits = ctx.occupancy.segmentClashes(a, b, ctx.clashParams)
    for (const obs of hits) {
      clashSet.add(obs.nodeId)
      ctx.encounteredObstacleIds.add(obs.nodeId)
    }

    if (segmentHitsAnyOpening(a, b, ctx.openingPrisms, ctx.openingPad)) {
      openingHits += 1
    }

    if (footprintOk) {
      const segStartSkip = i === 1 && allowStartExteriorMargin
      const segEndSkip = i === points.length - 1 && allowEndExteriorMargin
      const segFpOpts: FootprintSegmentOptions | undefined =
        segStartSkip || segEndSkip
          ? {
              ...ctx.fpPointOpts,
              skipExteriorEndpointMarginM: 0.35,
              allowStartExteriorSkip: segStartSkip,
              allowEndExteriorSkip: segEndSkip,
            }
          : ctx.fpPointOpts
      if (!ctx.footprint.isSegmentInside(a, b, segFpOpts)) {
        footprintOk = false
      }
    }

    if (physicsHardOk && !checkSegmentPhysicsOk(a, b, ctx)) {
      physicsHardOk = false
    }
  }

  const roofOk =
    ctx.roofShell.isPathClearOfRoof(points, ctx.halfY, ctx.roofClearanceM) &&
    pathClearOfVaultedCeilings(points, ctx.vaultedCeilings, ctx.halfY) &&
    pathClearOfCeilingJoists(points, ctx.joistPlanes, ctx.halfY, ctx.halfXZ, ctx.vaultedPolygons)

  return {
    points,
    lengthM,
    internalBendDeg,
    firstDir,
    lastDir,
    clashNodeIds: [...clashSet],
    openingHits,
    roofOk,
    footprintOk,
    physicsHardOk,
  }
}

function evalPenalty(ev: PolylineEval): number {
  let pen = 0
  pen += ev.clashNodeIds.length * CLASH_PENALTY
  pen += ev.openingHits * OPENING_PENALTY
  if (!ev.roofOk) pen += ROOF_PENALTY
  if (!ev.footprintOk) pen += OUTDOOR_PENALTY
  if (!ev.physicsHardOk) pen += PHYSICS_PENALTY
  return pen
}

function isHardClean(ev: PolylineEval): boolean {
  return (
    ev.clashNodeIds.length === 0 &&
    ev.openingHits === 0 &&
    ev.roofOk &&
    ev.footprintOk &&
    ev.physicsHardOk
  )
}

// ─── Dynamic Endpoint Splice Generation (Zero Graph Mutation) ────────────────

type ScoredVertex = {
  readonly v: CavityVertex
  readonly dXZSq: number
  readonly d3Sq: number
}

function selectCandidateSpliceVertices(
  pt: Vec3,
  graph: LegalCavityGraph,
  allowedBandSet: ReadonlySet<CavityBand>,
  expanded = false,
): readonly CavityVertex[] {
  const scored: ScoredVertex[] = []
  for (let i = 0; i < graph.vertices.length; i++) {
    const v = graph.vertices[i]!
    if (!allowedBandSet.has(v.band)) continue
    const dx = v.pos[0] - pt[0]
    const dy = v.pos[1] - pt[1]
    const dz = v.pos[2] - pt[2]
    const dXZSq = dx * dx + dz * dz
    scored.push({ v, dXZSq, d3Sq: dXZSq + dy * dy })
  }
  if (scored.length === 0) return []

  const byXZ = [...scored].sort(
    (a, b) => a.dXZSq - b.dXZSq || a.d3Sq - b.d3Sq || a.v.id - b.v.id,
  )
  const by3D = [...scored].sort((a, b) => a.d3Sq - b.d3Sq || a.v.id - b.v.id)

  const minDistXZ = Math.sqrt(byXZ[0]!.dXZSq)
  const localRadiusXZ = expanded ? Number.POSITIVE_INFINITY : Math.max(2.0, minDistXZ + 1.5)
  const localRadiusXZSq = Number.isFinite(localRadiusXZ)
    ? localRadiusXZ * localRadiusXZ
    : Number.POSITIVE_INFINITY
  const maxXZCount = expanded ? 16 : 8
  const max3DCount = expanded ? 12 : 6

  const selectedIds = new Set<number>()
  const picked: CavityVertex[] = []
  const addVertex = (v: CavityVertex): void => {
    if (!selectedIds.has(v.id)) {
      selectedIds.add(v.id)
      picked.push(v)
    }
  }

  for (let i = 0; i < byXZ.length; i++) {
    if (picked.length >= maxXZCount) break
    const s = byXZ[i]!
    if (s.dXZSq <= localRadiusXZSq || picked.length < 2) addVertex(s.v)
  }

  let added3D = 0
  for (let i = 0; i < by3D.length; i++) {
    if (added3D >= max3DCount) break
    const s = by3D[i]!
    if (s.dXZSq <= localRadiusXZSq || picked.length < 2) {
      addVertex(s.v)
      added3D++
    }
  }

  let addedPiers = 0
  for (let i = 0; i < byXZ.length && addedPiers < 4; i++) {
    const s = byXZ[i]!
    if (s.v.isRiserPier && s.dXZSq <= localRadiusXZSq) {
      addVertex(s.v)
      addedPiers++
    }
  }

  // Ensure every allowed band present in the graph has its nearest vertex represented
  const perBandCounts = new Map<CavityBand, number>()
  for (let i = 0; i < byXZ.length; i++) {
    const v = byXZ[i]!.v
    const c = perBandCounts.get(v.band) ?? 0
    if (c < 1) {
      perBandCounts.set(v.band, 1)
      addVertex(v)
    }
  }

  return picked
}

function buildHorizontalCandidates(
  a: Vec3,
  b: Vec3,
  mode: RoutingPhysicsMode,
  wall: CanonicalWall | undefined,
): Vec3[][] {
  const dx = Math.abs(b[0] - a[0])
  const dz = Math.abs(b[2] - a[2])
  const y = a[1]
  if (dx < 0.03 || dz < 0.03) {
    return [[a, [b[0], y, b[2]]]]
  }
  if (mode === 'euclidean-cavity') {
    return [
      [a, [b[0], y, b[2]]],
      [a, [b[0], y, a[2]], [b[0], y, b[2]]],
      [a, [a[0], y, b[2]], [b[0], y, b[2]]],
    ]
  }
  const cands: Vec3[][] = []
  if (wall && Math.abs(wall.ux) > 0.05 && Math.abs(wall.uz) > 0.05) {
    // Project `a` orthogonally onto the diagonal wall line so the stub is perpendicular + wall-aligned
    const t = (a[0] - wall.start[0]) * wall.ux + (a[2] - wall.start[1]) * wall.uz
    const clampedT = Math.max(0, Math.min(wall.lengthM, t))
    const px = wall.start[0] + wall.ux * clampedT
    const pz = wall.start[1] + wall.uz * clampedT
    cands.push([a, [px, y, pz], [b[0], y, b[2]]])
  }
  cands.push([a, [b[0], y, a[2]], [b[0], y, b[2]]])
  cands.push([a, [a[0], y, b[2]], [b[0], y, b[2]]])
  return cands
}

function buildSpliceCandidatePolylines(
  a: Vec3,
  b: Vec3,
  role: 'enter' | 'exit',
  mode: RoutingPhysicsMode,
  wall: CanonicalWall | undefined,
): Vec3[][] {
  const hDist = distXZ(a, b)
  const dy = Math.abs(b[1] - a[1])

  if (dist3(a, b) < 1e-4) return [[a, b]]
  if (hDist < 0.03) return [[a, b]]
  if (dy < 0.03) {
    return buildHorizontalCandidates(a, b, mode, wall).map((pts) => {
      const copy = [...pts]
      copy[copy.length - 1] = b
      return copy
    })
  }

  const candidates: Vec3[][] = []
  const verticalFirst = (): void => {
    const mid: Vec3 = [a[0], b[1], a[2]]
    for (const hLeg of buildHorizontalCandidates(mid, b, mode, wall)) {
      candidates.push([a, ...hLeg])
    }
  }
  const horizontalFirst = (): void => {
    const endAtAY: Vec3 = [b[0], a[1], b[2]]
    for (const hLeg of buildHorizontalCandidates(a, endAtAY, mode, wall)) {
      candidates.push([...hLeg, b])
    }
  }

  if (role === 'enter') {
    verticalFirst()
    horizontalFirst()
  } else {
    horizontalFirst()
    verticalFirst()
  }

  if (mode === 'euclidean-cavity' && (dy < 0.35 || hDist < 0.35)) {
    candidates.push([a, b])
  }
  return candidates
}

type SpliceConnection = {
  readonly vertexId: number
  readonly band: CavityBand
  readonly isWallEdge: boolean
  readonly hardClean: PolylineEval | null
  readonly hardCleanByDir: readonly PolylineEval[]
  readonly bestFallback: PolylineEval
}

function evaluateSpliceBatch(
  endpoint: Vec3,
  role: 'enter' | 'exit',
  candidates: readonly CavityVertex[],
  wallMap: ReadonlyMap<string, CanonicalWall>,
  ctx: SegmentEvalContext,
  endpointExterior: boolean,
  maxBendDegrees?: number,
): SpliceConnection[] {
  const results: SpliceConnection[] = []
  const validMaxBend =
    typeof maxBendDegrees === 'number' && Number.isFinite(maxBendDegrees)
      ? Math.max(0, maxBendDegrees)
      : undefined

  for (const v of candidates) {
    const a = role === 'enter' ? endpoint : v.pos
    const b = role === 'enter' ? v.pos : endpoint
    const wall = v.wallId ? wallMap.get(v.wallId) : undefined
    const polylines = buildSpliceCandidatePolylines(a, b, role, ctx.mode, wall)
    const seenKeys = new Set<string>()
    const ranked: Array<{ readonly pts: Vec3[]; readonly rawLen: number }> = []
    for (let pi = 0; pi < polylines.length; pi++) {
      const compacted = compactPolyline(polylines[pi]!)
      let key = ''
      for (let qi = 0; qi < compacted.length; qi++) {
        const p = compacted[qi]!
        if (qi > 0) key += '|'
        key += `${round4(p[0])},${round4(p[1])},${round4(p[2])}`
      }
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      ranked.push({ pts: compacted, rawLen: polylineLengthM(compacted) })
    }
    ranked.sort((x, y) => x.rawLen - y.rawLen)

    let bestClean: PolylineEval | null = null
    let bestCleanScore = Number.POSITIVE_INFINITY
    const bestCleanByDir = new Map<number, { readonly ev: PolylineEval; readonly score: number }>()
    let bestAny: PolylineEval | null = null
    let bestAnyScore = Number.POSITIVE_INFINITY

    for (let ri = 0; ri < ranked.length; ri++) {
      const cand = ranked[ri]!
      const ev = evaluatePolyline(
        cand.pts,
        ctx,
        role === 'enter' && endpointExterior,
        role === 'exit' && endpointExterior,
      )
      const baseScore = ev.lengthM + ev.internalBendDeg * BEND_COST_PER_DEG
      const bendExcessPen =
        validMaxBend !== undefined && ev.internalBendDeg > validMaxBend + 1e-3
          ? (200 * (ev.internalBendDeg - validMaxBend)) / 90
          : 0
      const totalScore = baseScore + bendExcessPen + evalPenalty(ev)
      const bendOk = validMaxBend === undefined || ev.internalBendDeg <= validMaxBend + 1e-3

      if (isHardClean(ev) && bendOk) {
        if (baseScore < bestCleanScore) {
          bestClean = ev
          bestCleanScore = baseScore
        }
        // Preserve best clean splice per distinct join direction so alternate L-orientations
        // that align with incident graph edges are never discarded under tight `maxBendDegrees`.
        const joinBucket = dirToBucket(role === 'enter' ? ev.lastDir : ev.firstDir)
        const existingDir = bestCleanByDir.get(joinBucket)
        if (!existingDir || baseScore < existingDir.score) {
          bestCleanByDir.set(joinBucket, { ev, score: baseScore })
        }
      }
      if (totalScore < bestAnyScore) {
        bestAny = ev
        bestAnyScore = totalScore
      }
    }

    if (bestAny) {
      const hardCleanByDir = [...bestCleanByDir.values()]
        .sort((x, y) => x.score - y.score)
        .map((x) => x.ev)
      results.push({
        vertexId: v.id,
        band: v.band,
        isWallEdge: WALL_BANDS.has(v.band),
        hardClean: bestClean,
        hardCleanByDir,
        bestFallback: bestAny,
      })
    }
  }

  return results
}

function buildSpliceConnections(
  endpoint: Vec3,
  role: 'enter' | 'exit',
  graph: LegalCavityGraph,
  allowedBandSet: ReadonlySet<CavityBand>,
  wallMap: ReadonlyMap<string, CanonicalWall>,
  ctx: SegmentEvalContext,
  maxBendDegrees?: number,
): SpliceConnection[] {
  const endpointExterior = !ctx.footprint.isPointInside(endpoint[0], endpoint[2], ctx.fpPointOpts)
  const localCandidates = selectCandidateSpliceVertices(endpoint, graph, allowedBandSet, false)
  const localResults = evaluateSpliceBatch(
    endpoint,
    role,
    localCandidates,
    wallMap,
    ctx,
    endpointExterior,
    maxBendDegrees,
  )

  // If all local ports are occupied/blocked (e.g., by higher-priority trades or beams),
  // adaptively expand splice radius to find the next unobstructed cavity corridor.
  if (localResults.some((s) => s.hardClean !== null)) {
    return localResults
  }

  const seenIds = new Set(localCandidates.map((v) => v.id))
  const expandedCandidates = selectCandidateSpliceVertices(endpoint, graph, allowedBandSet, true).filter(
    (v) => !seenIds.has(v.id),
  )
  if (expandedCandidates.length === 0) return localResults

  return [
    ...localResults,
    ...evaluateSpliceBatch(
      endpoint,
      role,
      expandedCandidates,
      wallMap,
      ctx,
      endpointExterior,
      maxBendDegrees,
    ),
  ]
}

// ─── Direct Same-Cavity Legal Shortcut Detection ─────────────────────────────

function resolveSharedDirectBand(
  from: Vec3,
  to: Vec3,
  graph: LegalCavityGraph,
  walls: readonly CanonicalWall[],
  allowedBandSet: ReadonlySet<CavityBand>,
  mode: RoutingPhysicsMode,
): { readonly band: CavityBand; readonly isWall: boolean } | null {
  const hDist = distXZ(from, to)
  const dy = Math.abs(to[1] - from[1])
  const isOrthogonalCompatible =
    mode !== 'orthogonal' ||
    hDist < 0.03 ||
    (dy < 0.03 && (Math.abs(to[0] - from[0]) < 0.03 || Math.abs(to[2] - from[2]) < 0.03))

  if (
    allowedBandSet.has('attic') &&
    graph.atticY !== null &&
    Math.abs(from[1] - graph.atticY) <= 0.45 &&
    Math.abs(to[1] - graph.atticY) <= 0.45 &&
    isOrthogonalCompatible
  ) {
    return { band: 'attic', isWall: false }
  }

  if (
    allowedBandSet.has('crawlspace') &&
    graph.subFloorY !== null &&
    Math.abs(from[1] - graph.subFloorY) <= 0.5 &&
    Math.abs(to[1] - graph.subFloorY) <= 0.5 &&
    isOrthogonalCompatible
  ) {
    return { band: 'crawlspace', isWall: false }
  }

  if (
    allowedBandSet.has('under-slab') &&
    graph.subFloorY !== null &&
    Math.abs(from[1] - graph.subFloorY) <= 0.5 &&
    Math.abs(to[1] - graph.subFloorY) <= 0.5 &&
    isOrthogonalCompatible
  ) {
    return { band: 'under-slab', isWall: false }
  }

  if (
    allowedBandSet.has('overhead-plenum') &&
    Math.abs(from[1] - graph.ceilingPlenumY) <= 0.35 &&
    Math.abs(to[1] - graph.ceilingPlenumY) <= 0.35 &&
    isOrthogonalCompatible
  ) {
    return { band: 'overhead-plenum', isWall: false }
  }

  // Same-wall direct chase shortcut (works for diagonal walls too)
  if (walls.length > 0) {
    const pFrom = findNearestWallToPoint(from[0], from[2], walls)
    const pTo = findNearestWallToPoint(to[0], to[2], walls)
    if (
      pFrom &&
      pTo &&
      pFrom.wall.id === pTo.wall.id &&
      pFrom.distM <= pFrom.wall.thicknessM / 2 + 0.2 &&
      pTo.distM <= pTo.wall.thicknessM / 2 + 0.2
    ) {
      const dy = Math.abs(to[1] - from[1])
      if (mode !== 'orthogonal' || hDist < 0.03 || dy < 0.03) {
        const avgY = (from[1] + to[1]) * 0.5
        const wallH = pFrom.wall.heightM
        const inferredBand: CavityBand =
          avgY >= wallH - 0.35 ? 'top-plate' : avgY <= 0.65 ? 'under-sill' : 'mid-wall'
        if (allowedBandSet.has(inferredBand)) {
          return { band: inferredBand, isWall: true }
        }
        for (const wb of ['mid-wall', 'under-sill', 'top-plate'] as const) {
          if (allowedBandSet.has(wb)) return { band: wb, isWall: true }
        }
      }
    }
  }

  return null
}

// ─── Two-Pass Constrained A* Search ──────────────────────────────────────────

const MAX_PARETO_LABELS_PER_STATE = 16

type UndirectedEdgeEval = {
  readonly clashNodeIds: readonly string[]
  readonly openingHit: boolean
  readonly roofOk: boolean
  readonly footprintOk: boolean
  readonly undirectedPenalty: number
  readonly undirectedHardClean: boolean
  readonly fullEvaluated: boolean
}

type DirectedEdgeEval = {
  readonly dir: Vec3 | null
  readonly penalty: number
  readonly hardClean: boolean
}

type ParetoLabel = {
  readonly g: number
  readonly bendDeg: number
  readonly seq: number
}

type SearchResult = {
  readonly waypoints: readonly Vec3[]
  readonly vertexBands: readonly (CavityBand | null)[]
  readonly bandsUsed: readonly CavityBand[]
  readonly wallIdsByPoint: readonly (string | undefined)[]
}

function runConstrainedAStar(params: {
  readonly graph: LegalCavityGraph
  readonly from: Vec3
  readonly to: Vec3
  readonly allowedBandSet: ReadonlySet<CavityBand>
  readonly request: CavityRouteRequest
  readonly startSplices: readonly SpliceConnection[]
  readonly goalSplicesByVertex: ReadonlyMap<number, SpliceConnection>
  readonly directShortcut: { readonly eval: PolylineEval; readonly band: CavityBand; readonly isWall: boolean } | null
  readonly edgeCache: Map<number, UndirectedEdgeEval>
  readonly ctx: SegmentEvalContext
  readonly minWeightScale: number
  readonly allowDegraded: boolean
}): SearchResult | null {
  const {
    graph,
    from,
    to,
    allowedBandSet,
    request,
    startSplices,
    goalSplicesByVertex,
    directShortcut,
    edgeCache,
    ctx,
    minWeightScale,
    allowDegraded,
  } = params

  const nVerts = graph.vertices.length
  const START_ID = nVerts
  const GOAL_ID = nVerts + 1
  const preferWall = request.preferWallFollowing === true
  const maxBendDeg =
    typeof request.maxBendDegrees === 'number' && Number.isFinite(request.maxBendDegrees)
      ? Math.max(0, request.maxBendDegrees)
      : undefined
  const usePareto = maxBendDeg !== undefined

  // Skip redundant static opening/roof checks on compiled graph edges ONLY when
  // `compileLegalCavityGraph` provably enforced an equal-or-stricter check on that edge kind (`OPT-K23-01` / `DEF-P4-01`).
  const compiledWithinOpeningEnvelope =
    typeof graph.compiledHalfXZ === 'number' &&
    typeof graph.compiledHalfY === 'number' &&
    ctx.clashParams.halfXZ <= graph.compiledHalfXZ + 1e-9 &&
    ctx.halfY <= graph.compiledHalfY + 1e-9
  const compiledWithinRoofEnvelope =
    typeof graph.compiledHalfY === 'number' &&
    typeof graph.compiledRoofClearanceM === 'number' &&
    ctx.halfY <= graph.compiledHalfY + 1e-9 &&
    ctx.roofClearanceM <= graph.compiledRoofClearanceM + 1e-9

  const wallFactorFor = (isWall: boolean): number =>
    preferWall ? (isWall ? 0.85 : 1.15) : 1.0

  const getEdgeEval = (
    uId: number,
    vId: number,
    uPos: Vec3,
    vPos: Vec3,
    isWallEdge: boolean,
    uBand: CavityBand,
    vBand: CavityBand,
  ): DirectedEdgeEval => {
    const physicsHardOk = checkSegmentPhysicsOk(uPos, vPos, ctx)
    if (!allowDegraded && !physicsHardOk) {
      return { dir: null, penalty: PHYSICS_PENALTY, hardClean: false }
    }

    const cacheKey = uId < vId ? uId * nVerts + vId : vId * nVerts + uId
    let uEval = edgeCache.get(cacheKey)

    if (!uEval || (allowDegraded && !uEval.fullEvaluated)) {
      const hits = ctx.occupancy.segmentClashes(uPos, vPos, ctx.clashParams)
      const clashSet = new Set<string>()
      for (let i = 0; i < hits.length; i++) {
        const obs = hits[i]!
        clashSet.add(obs.nodeId)
        ctx.encounteredObstacleIds.add(obs.nodeId)
      }

      if (!allowDegraded && clashSet.size > 0) {
        uEval = {
          clashNodeIds: [...clashSet],
          openingHit: false,
          roofOk: true,
          footprintOk: true,
          undirectedPenalty: clashSet.size * CLASH_PENALTY,
          undirectedHardClean: false,
          fullEvaluated: false,
        }
        edgeCache.set(cacheKey, uEval)
      } else {
        const isSubFloorEdge =
          uBand === 'under-slab' ||
          uBand === 'crawlspace' ||
          vBand === 'under-slab' ||
          vBand === 'crawlspace'
        const skipOpeningCheck = compiledWithinOpeningEnvelope && isWallEdge
        const skipRoofCheck = compiledWithinRoofEnvelope && !isSubFloorEdge

        let openingHit = false
        let roofOk = true
        let footprintOk = true
        let fullEvaluated = true

        if (!skipOpeningCheck) {
          openingHit = segmentHitsAnyOpening(uPos, vPos, ctx.openingPrisms, ctx.openingPad)
        }
        if (!allowDegraded && openingHit) {
          fullEvaluated = false
        } else {
          if (!skipRoofCheck) {
            roofOk = ctx.roofShell.isPathClearOfRoof([uPos, vPos], ctx.halfY, ctx.roofClearanceM)
          }
          if (!allowDegraded && !roofOk) {
            fullEvaluated = false
          } else {
            footprintOk = ctx.footprint.isSegmentInside(uPos, vPos, ctx.fpPointOpts)
          }
        }

        let undirectedPenalty = clashSet.size * CLASH_PENALTY
        if (openingHit) undirectedPenalty += OPENING_PENALTY
        if (!roofOk) undirectedPenalty += ROOF_PENALTY
        if (!footprintOk) undirectedPenalty += OUTDOOR_PENALTY

        uEval = {
          clashNodeIds: [...clashSet],
          openingHit,
          roofOk,
          footprintOk,
          undirectedPenalty,
          undirectedHardClean: clashSet.size === 0 && !openingHit && roofOk && footprintOk,
          fullEvaluated,
        }
        edgeCache.set(cacheKey, uEval)
      }
    }

    const hardClean = uEval.undirectedHardClean && physicsHardOk
    if (!allowDegraded && !hardClean) {
      return { dir: null, penalty: uEval.undirectedPenalty, hardClean: false }
    }

    return {
      dir: unitDir(uPos, vPos),
      penalty: uEval.undirectedPenalty + (physicsHardOk ? 0 : PHYSICS_PENALTY),
      hardClean,
    }
  }

  const heap = new BinaryMinHeap()
  const bestG = new Map<number, number>()
  const paretoLabels = new Map<number, ParetoLabel[]>()
  const parentState = new Map<
    number,
    {
      readonly prevSeq: number
      readonly prevNode: number
      readonly points: readonly Vec3[]
      readonly band: CavityBand | null
      readonly wallId?: string
    }
  >()

  const tryAcceptLabel = (
    stateKey: number,
    gNext: number,
    nextBend: number,
    entrySeq: number,
  ): boolean => {
    if (!usePareto) {
      const prevBest = bestG.get(stateKey)
      if (prevBest !== undefined && gNext >= prevBest - 1e-9) return false
      bestG.set(stateKey, gNext)
      return true
    }

    let labels = paretoLabels.get(stateKey)
    if (!labels) {
      paretoLabels.set(stateKey, [{ g: gNext, bendDeg: nextBend, seq: entrySeq }])
      return true
    }

    for (let i = 0; i < labels.length; i++) {
      const L = labels[i]!
      if (L.g <= gNext + 1e-9 && L.bendDeg <= nextBend + 1e-3) {
        return false
      }
    }

    const filtered: ParetoLabel[] = []
    for (let i = 0; i < labels.length; i++) {
      const L = labels[i]!
      if (gNext <= L.g + 1e-9 && nextBend <= L.bendDeg + 1e-3) continue
      filtered.push(L)
    }

    // Insert keeping ascending `g` (which implies strictly descending `bendDeg` on the Pareto frontier)
    let insertIdx = filtered.length
    for (let i = 0; i < filtered.length; i++) {
      if (gNext < filtered[i]!.g) {
        insertIdx = i
        break
      }
    }
    const candidate: ParetoLabel = { g: gNext, bendDeg: nextBend, seq: entrySeq }
    filtered.splice(insertIdx, 0, candidate)

    if (filtered.length > MAX_PARETO_LABELS_PER_STATE) {
      const isExtreme = insertIdx === 0 || insertIdx === filtered.length - 1
      if (!isExtreme) {
        filtered.splice(insertIdx, 1)
        paretoLabels.set(stateKey, filtered)
        return false
      }
      // Preserve both lowest-g (0) and lowest-bend (last) extremes by evicting an interior label
      filtered.splice(filtered.length - 2, 1)
    }

    paretoLabels.set(stateKey, filtered)
    return true
  }

  let nextSeq = 1
  const startSeq = 0
  const startKey = START_ID * DIR_BUCKETS
  tryAcceptLabel(startKey, 0, 0, startSeq)
  heap.push({
    f: dist3(from, to) * minWeightScale,
    g: 0,
    seq: startSeq,
    nodeId: START_ID,
    dirBucket: 0,
    dir: null,
    bendDeg: 0,
    stateKey: startKey,
  })

  let winningGoalSeq: number | null = null

  while (heap.size > 0) {
    const cur = heap.pop()!
    if (!usePareto) {
      const recordedBest = bestG.get(cur.stateKey)
      if (recordedBest !== undefined && cur.g > recordedBest + 1e-9) continue
    } else {
      const labels = paretoLabels.get(cur.stateKey)
      let active = false
      if (labels) {
        for (let i = 0; i < labels.length; i++) {
          if (labels[i]!.seq === cur.seq) {
            active = true
            break
          }
        }
      }
      if (!active) continue
    }

    if (cur.nodeId === GOAL_ID) {
      winningGoalSeq = cur.seq
      break
    }

    if (cur.nodeId === START_ID) {
      // Optional legal direct same-cavity shortcut (also usable as penalized fallback in Pass 2)
      if (directShortcut && (allowDegraded || isHardClean(directShortcut.eval))) {
        const ev = directShortcut.eval
        const bend = ev.internalBendDeg
        if (maxBendDeg === undefined || bend <= maxBendDeg + 1e-3 || allowDegraded) {
          const bendExcessPen =
            maxBendDeg !== undefined && bend > maxBendDeg + 1e-3
              ? (200 * (bend - maxBendDeg)) / 90
              : 0
          const penalty = allowDegraded ? evalPenalty(ev) : 0
          const gNext =
            ev.lengthM * wallFactorFor(directShortcut.isWall) +
            bend * BEND_COST_PER_DEG +
            bendExcessPen +
            penalty
          const bucket = dirToBucket(ev.lastDir)
          const nextKey = GOAL_ID * DIR_BUCKETS + bucket
          const entrySeq = nextSeq++
          if (tryAcceptLabel(nextKey, gNext, bend, entrySeq)) {
            parentState.set(entrySeq, {
              prevSeq: cur.seq,
              prevNode: START_ID,
              points: ev.points,
              band: directShortcut.band,
            })
            heap.push({
              f: gNext,
              g: gNext,
              seq: entrySeq,
              nodeId: GOAL_ID,
              dirBucket: bucket,
              dir: ev.lastDir,
              bendDeg: bend,
              stateKey: nextKey,
            })
          }
        }
      }

      // Dynamic start splices into legal cavity vertices
      for (const splice of startSplices) {
        const spliceVariants =
          splice.hardCleanByDir.length > 0
            ? splice.hardCleanByDir
            : allowDegraded
              ? [splice.bestFallback]
              : []
        for (let si = 0; si < spliceVariants.length; si++) {
          const ev = spliceVariants[si]!
          const bend = ev.internalBendDeg
          if (!allowDegraded && maxBendDeg !== undefined && bend > maxBendDeg + 1e-3) continue

          const bendExcessPen =
            maxBendDeg !== undefined && bend > maxBendDeg + 1e-3
              ? (200 * (bend - maxBendDeg)) / 90
              : 0
          const penalty = allowDegraded ? evalPenalty(ev) : 0
          const gNext =
            ev.lengthM * wallFactorFor(splice.isWallEdge) +
            bend * BEND_COST_PER_DEG +
            bendExcessPen +
            penalty

          const bucket = dirToBucket(ev.lastDir)
          const nextKey = splice.vertexId * DIR_BUCKETS + bucket
          const entrySeq = nextSeq++
          if (tryAcceptLabel(nextKey, gNext, bend, entrySeq)) {
            const v = graph.vertices[splice.vertexId]!
            parentState.set(entrySeq, {
              prevSeq: cur.seq,
              prevNode: START_ID,
              points: ev.points,
              band: splice.band,
              wallId: v.wallId,
            })
            const h = dist3(v.pos, to) * minWeightScale
            heap.push({
              f: gNext + h,
              g: gNext,
              seq: entrySeq,
              nodeId: splice.vertexId,
              dirBucket: bucket,
              dir: ev.lastDir,
              bendDeg: bend,
              stateKey: nextKey,
            })
          }
        }
      }
      continue
    }

    // Standard cavity graph vertex `u`
    const uVertex = graph.vertices[cur.nodeId]!

    // 1. Try exiting to `GOAL_ID` via dynamic goal splice
    const goalSplice = goalSplicesByVertex.get(cur.nodeId)
    if (goalSplice) {
      const goalVariants =
        goalSplice.hardCleanByDir.length > 0
          ? goalSplice.hardCleanByDir
          : allowDegraded
            ? [goalSplice.bestFallback]
            : []
      for (let gi = 0; gi < goalVariants.length; gi++) {
        const ev = goalVariants[gi]!
        const joinTurn = turnAngleDeg(cur.dir, ev.firstDir)
        const nextBend = cur.bendDeg + joinTurn + ev.internalBendDeg
        if (allowDegraded || maxBendDeg === undefined || nextBend <= maxBendDeg + 1e-3) {
          const incBendExcess =
            maxBendDeg !== undefined && nextBend > maxBendDeg + 1e-3
              ? Math.max(0, nextBend - Math.max(maxBendDeg, cur.bendDeg))
              : 0
          const bendExcessPen = incBendExcess > 0 ? (200 * incBendExcess) / 90 : 0
          const penalty = allowDegraded ? evalPenalty(ev) : 0
          const gNext =
            cur.g +
            ev.lengthM * wallFactorFor(goalSplice.isWallEdge) +
            (joinTurn + ev.internalBendDeg) * BEND_COST_PER_DEG +
            bendExcessPen +
            penalty
          const bucket = dirToBucket(ev.lastDir ?? cur.dir)
          const nextKey = GOAL_ID * DIR_BUCKETS + bucket
          const entrySeq = nextSeq++
          if (tryAcceptLabel(nextKey, gNext, nextBend, entrySeq)) {
            parentState.set(entrySeq, {
              prevSeq: cur.seq,
              prevNode: cur.nodeId,
              points: ev.points,
              band: goalSplice.band,
              wallId: uVertex.wallId,
            })
            heap.push({
              f: gNext,
              g: gNext,
              seq: entrySeq,
              nodeId: GOAL_ID,
              dirBucket: bucket,
              dir: ev.lastDir ?? cur.dir,
              bendDeg: nextBend,
              stateKey: nextKey,
            })
          }
        }
      }
    }

    // 2. Expand outgoing legal cavity edges
    const edges = graph.adjacency[cur.nodeId] ?? []
    for (let ei = 0; ei < edges.length; ei++) {
      const edge = edges[ei]!
      if (!allowedBandSet.has(edge.band)) continue
      const vVertex = graph.vertices[edge.to]
      if (!vVertex || !allowedBandSet.has(vVertex.band)) continue

      const ev = getEdgeEval(
        cur.nodeId,
        edge.to,
        uVertex.pos,
        vVertex.pos,
        edge.isWallEdge,
        uVertex.band,
        vVertex.band,
      )
      if (!allowDegraded && !ev.hardClean) continue

      const turn = turnAngleDeg(cur.dir, ev.dir)
      const nextBend = cur.bendDeg + turn
      if (!allowDegraded && maxBendDeg !== undefined && nextBend > maxBendDeg + 1e-3) continue

      const incBendExcess =
        maxBendDeg !== undefined && nextBend > maxBendDeg + 1e-3
          ? Math.max(0, nextBend - Math.max(maxBendDeg, cur.bendDeg))
          : 0
      const bendExcessPen = incBendExcess > 0 ? (200 * incBendExcess) / 90 : 0
      const baseW = Number.isFinite(edge.baseCostWeight) && edge.baseCostWeight > 0 ? edge.baseCostWeight : 1
      const stepLen = Number.isFinite(edge.lengthM) && edge.lengthM >= 0 ? edge.lengthM : dist3(uVertex.pos, vVertex.pos)
      const gNext =
        cur.g +
        stepLen * baseW * wallFactorFor(edge.isWallEdge) +
        turn * BEND_COST_PER_DEG +
        bendExcessPen +
        (allowDegraded ? ev.penalty : 0)

      const nextDir = ev.dir ?? cur.dir
      const bucket = dirToBucket(nextDir)
      const nextKey = edge.to * DIR_BUCKETS + bucket
      const entrySeq = nextSeq++
      if (tryAcceptLabel(nextKey, gNext, nextBend, entrySeq)) {
        parentState.set(entrySeq, {
          prevSeq: cur.seq,
          prevNode: cur.nodeId,
          points: [uVertex.pos, vVertex.pos],
          band: edge.band,
          wallId: edge.wallId ?? vVertex.wallId,
        })
        const h = dist3(vVertex.pos, to) * minWeightScale
        heap.push({
          f: gNext + h,
          g: gNext,
          seq: entrySeq,
          nodeId: edge.to,
          dirBucket: bucket,
          dir: nextDir,
          bendDeg: nextBend,
          stateKey: nextKey,
        })
      }
    }
  }

  if (winningGoalSeq === null) return null

  // Reconstruct waypoint polyline & band/wall annotations
  const segments: Array<{
    readonly points: readonly Vec3[]
    readonly band: CavityBand | null
    readonly wallId?: string
  }> = []

  let cursorSeq = winningGoalSeq
  while (cursorSeq !== startSeq) {
    const step = parentState.get(cursorSeq)
    if (!step) break
    segments.push({ points: step.points, band: step.band, wallId: step.wallId })
    cursorSeq = step.prevSeq
  }
  segments.reverse()

  const waypoints: Vec3[] = []
  const vertexBands: (CavityBand | null)[] = []
  const wallIdsByPoint: (string | undefined)[] = []
  const bandsUsedSet = new Set<CavityBand>()

  for (const seg of segments) {
    if (seg.band && polylineLengthM(seg.points) > 1e-4) bandsUsedSet.add(seg.band)
    for (let i = 0; i < seg.points.length; i++) {
      const pt = seg.points[i]!
      if (waypoints.length === 0 || dist3(waypoints[waypoints.length - 1]!, pt) > 1e-4) {
        waypoints.push(pt)
        vertexBands.push(seg.band)
        wallIdsByPoint.push(seg.wallId)
      } else if (seg.band && vertexBands[vertexBands.length - 1] === null) {
        vertexBands[vertexBands.length - 1] = seg.band
      }
    }
  }

  if (waypoints.length < 2) {
    return {
      waypoints: [from, to],
      vertexBands: [segments[0]?.band ?? null, segments[0]?.band ?? null],
      bandsUsed: [...bandsUsedSet],
      wallIdsByPoint: [undefined, undefined],
    }
  }

  return {
    waypoints,
    vertexBands,
    bandsUsed: [...bandsUsedSet],
    wallIdsByPoint,
  }
}

// ─── Physics Mode Post-Shaping ───────────────────────────────────────────────

function applyLateralStagger(
  rawPoints: readonly Vec3[],
  wallIdsByPoint: readonly (string | undefined)[],
  staggerM: number,
  wallMap: ReadonlyMap<string, CanonicalWall>,
  ctx: SegmentEvalContext,
  maxBendDegrees: number | undefined,
): readonly Vec3[] {
  if (!Number.isFinite(staggerM) || Math.abs(staggerM) < 1e-4 || rawPoints.length < 2) {
    return rawPoints
  }

  const firstPt = rawPoints[0]!
  const lastPt = rawPoints[rawPoints.length - 1]!
  const allowStartExteriorMargin = !ctx.footprint.isPointInside(firstPt[0], firstPt[2], ctx.fpPointOpts)
  const allowEndExteriorMargin = !ctx.footprint.isPointInside(lastPt[0], lastPt[2], ctx.fpPointOpts)

  // Determine the wall (if any) that each horizontal segment runs parallel along
  const segCount = rawPoints.length - 1
  const segWalls: Array<CanonicalWall | undefined> = new Array(segCount).fill(undefined)
  let hasWallSeg = false

  for (let k = 0; k < segCount; k++) {
    const a = rawPoints[k]!
    const b = rawPoints[k + 1]!
    if (Math.abs(b[1] - a[1]) > 1e-3) continue
    const hDist = distXZ(a, b)
    if (hDist <= 1e-3) continue
    const ux = (b[0] - a[0]) / hDist
    const uz = (b[2] - a[2]) / hDist
    const mx = (a[0] + b[0]) * 0.5
    const mz = (a[2] + b[2]) * 0.5

    const candIds = [wallIdsByPoint[k], wallIdsByPoint[k + 1]]
    for (let ci = 0; ci < candIds.length; ci++) {
      const wid = candIds[ci]
      if (!wid) continue
      const w = wallMap.get(wid)
      if (!w) continue
      const parallelDot = Math.abs(ux * w.ux + uz * w.uz)
      if (parallelDot < 0.98) continue
      const projT = (mx - w.start[0]) * w.ux + (mz - w.start[1]) * w.uz
      const clampedT = Math.max(0, Math.min(w.lengthM, projT))
      const px = w.start[0] + w.ux * clampedT
      const pz = w.start[1] + w.uz * clampedT
      if (Math.hypot(mx - px, mz - pz) <= w.thicknessM / 2 + 0.25) {
        segWalls[k] = w
        hasWallSeg = true
        break
      }
    }
  }

  if (!hasWallSeg) return rawPoints

  // Orient each wall's primary normal toward the interior footprint so corners miter consistently
  const wallNormalSign = new Map<string, number>()
  const strictInteriorOpts: FootprintPointOptions = {
    ...ctx.fpPointOpts,
    precedence: 'room-first',
    wallToleranceM: 0,
  }
  for (let k = 0; k < segCount; k++) {
    const w = segWalls[k]
    if (!w || wallNormalSign.has(w.id)) continue
    const midX = (w.start[0] + w.end[0]) * 0.5
    const midZ = (w.start[1] + w.end[1]) * 0.5
    const probeD = Math.max(0.15, w.thicknessM / 2 + 0.1)
    const posIn = ctx.footprint.isPointInside(midX + w.nx * probeD, midZ + w.nz * probeD, strictInteriorOpts)
    const negIn = ctx.footprint.isPointInside(midX - w.nx * probeD, midZ - w.nz * probeD, strictInteriorOpts)
    wallNormalSign.set(w.id, negIn && !posIn ? -1 : 1)
  }

  const shiftedPt = (pt: Vec3, w: CanonicalWall, sign: number): Vec3 => {
    const off = staggerM * sign * (wallNormalSign.get(w.id) ?? 1)
    return [pt[0] + w.nx * off, pt[1], pt[2] + w.nz * off]
  }

  const baseEval = evaluatePolyline(rawPoints, ctx, allowStartExteriorMargin, allowEndExteriorMargin)

  for (const sign of [1, -1]) {
    const out: Vec3[] = [firstPt]
    const firstWall = segWalls[0]
    if (firstWall) {
      out.push(shiftedPt(firstPt, firstWall, sign))
    }

    for (let k = 1; k < segCount; k++) {
      const pt = rawPoints[k]!
      const wPrev = segWalls[k - 1]
      const wCur = segWalls[k]

      if (!wPrev && !wCur) {
        out.push(pt)
      } else if (!wPrev && wCur) {
        // Transition from unstaggered (e.g. vertical riser or open cavity) into staggered wall chase
        out.push(pt)
        out.push(shiftedPt(pt, wCur, sign))
      } else if (wPrev && !wCur) {
        // Transition from staggered wall chase back to unstaggered (vertical riser or open cavity)
        out.push(shiftedPt(pt, wPrev, sign))
        out.push(pt)
      } else if (wPrev && wCur) {
        if (wPrev.id === wCur.id) {
          out.push(shiftedPt(pt, wCur, sign))
        } else {
          // Intersect the two shifted wall lines for a clean mitered corner
          const sPrev = shiftedPt(pt, wPrev, sign)
          const sCur = shiftedPt(pt, wCur, sign)
          const denom = wPrev.ux * wCur.uz - wPrev.uz * wCur.ux
          let mitered = false
          if (Math.abs(denom) > 1e-3) {
            const t = ((sCur[0] - sPrev[0]) * wCur.uz - (sCur[2] - sPrev[2]) * wCur.ux) / denom
            const ix = sPrev[0] + wPrev.ux * t
            const iz = sPrev[2] + wPrev.uz * t
            if (Math.hypot(ix - pt[0], iz - pt[2]) <= Math.abs(staggerM) * 4 + 0.05) {
              out.push([ix, pt[1], iz])
              mitered = true
            }
          }
          if (!mitered) {
            if (distXZ(sPrev, sCur) < 1e-4) {
              out.push(sCur)
            } else {
              out.push(sPrev)
              out.push(pt)
              out.push(sCur)
            }
          }
        }
      }
    }

    const lastWall = segWalls[segCount - 1]
    if (lastWall) {
      out.push(shiftedPt(lastPt, lastWall, sign))
    }
    out.push(lastPt)

    const compacted = compactPolyline(out)
    if (
      maxBendDegrees !== undefined &&
      Number.isFinite(maxBendDegrees) &&
      countPathBendDegrees(compacted) > maxBendDegrees + 1e-2
    ) {
      continue
    }

    const testEval = evaluatePolyline(compacted, ctx, allowStartExteriorMargin, allowEndExteriorMargin)
    if (
      testEval.clashNodeIds.length <= baseEval.clashNodeIds.length &&
      testEval.openingHits <= baseEval.openingHits &&
      (!baseEval.roofOk || testEval.roofOk) &&
      (!baseEval.footprintOk || testEval.footprintOk) &&
      (!baseEval.physicsHardOk || testEval.physicsHardOk)
    ) {
      return compacted
    }
  }

  return rawPoints
}

function shapeEuclideanCavity(
  waypoints: readonly Vec3[],
  vertexBands: readonly (CavityBand | null)[],
  ctx: SegmentEvalContext,
  maxBendDegrees?: number,
  startExterior = false,
  endExterior = false,
): Vec3[] {
  const compactedBase = compactPolyline(waypoints)
  if (waypoints.length <= 2) return compactedBase

  const canShortcut = (
    a: Vec3,
    b: Vec3,
    allowStartSkip: boolean,
    allowEndSkip: boolean,
  ): boolean => {
    if (ctx.occupancy.segmentClashes(a, b, ctx.clashParams).length > 0) return false
    if (segmentHitsAnyOpening(a, b, ctx.openingPrisms, ctx.openingPad)) return false
    if (!ctx.roofShell.isPathClearOfRoof([a, b], ctx.halfY, ctx.roofClearanceM)) return false
    const fpOpts: FootprintSegmentOptions | undefined =
      allowStartSkip || allowEndSkip
        ? {
            ...ctx.fpPointOpts,
            skipExteriorEndpointMarginM: 0.35,
            allowStartExteriorSkip: allowStartSkip,
            allowEndExteriorSkip: allowEndSkip,
          }
        : ctx.fpPointOpts
    if (!ctx.footprint.isSegmentInside(a, b, fpOpts)) return false
    if (ctx.minHorizY !== undefined && distXZ(a, b) > 0.01) {
      if (a[1] < ctx.minHorizY - 1e-4 || b[1] < ctx.minHorizY - 1e-4) return false
    }
    return true
  }

  const isOpenPoint = (idx: number): boolean => {
    const b = vertexBands[idx]
    return b !== null && b !== undefined && OPEN_CAVITY_BANDS.has(b)
  }

  // Greedy line-of-sight string-pulling across contiguous open-cavity waypoint spans
  const result: Vec3[] = [waypoints[0]!]
  let i = 0
  while (i < waypoints.length - 1) {
    let bestJ = i + 1
    if (isOpenPoint(i)) {
      // Find furthest reachable waypoint within the open-cavity span at compatible elevation
      for (let j = waypoints.length - 1; j > i + 1; j--) {
        if (!isOpenPoint(j)) continue
        // Preserve vertical risers/drops at endpoints: only string-pull across open-cavity segments
        // whose entire intermediate span remains in the same horizontal elevation band
        let spanValid = true
        for (let k = i; k <= j; k++) {
          if (!isOpenPoint(k) || Math.abs(waypoints[k]![1] - waypoints[i]![1]) > 0.5) {
            spanValid = false
            break
          }
        }
        if (!spanValid) continue
        const segStartSkip = i === 0 && startExterior
        const segEndSkip = j === waypoints.length - 1 && endExterior
        if (canShortcut(waypoints[i]!, waypoints[j]!, segStartSkip, segEndSkip)) {
          bestJ = j
          break
        }
      }
    }
    result.push(waypoints[bestJ]!)
    i = bestJ
  }

  const compacted = compactPolyline(result)
  if (
    typeof maxBendDegrees === 'number' &&
    Number.isFinite(maxBendDegrees) &&
    countPathBendDegrees(compacted) > maxBendDegrees + 1e-2 &&
    countPathBendDegrees(compactedBase) <= maxBendDegrees + 1e-2
  ) {
    return compactedBase
  }
  return compacted
}

function buildGravitySlopedCandidate(
  pts: readonly Vec3[],
  slopeRatio: number,
  remHorizM: Float64Array,
  toY: number,
  anchorToTargetStart: boolean,
  hasHeadForTarget: boolean,
): Vec3[] {
  const out: Vec3[] = [pts[0]!]
  let curY = pts[0]![1]
  let startedHorizontal = false

  for (let i = 1; i < pts.length; i++) {
    const prev = out[out.length - 1]!
    const raw = pts[i]!
    const hDist = distXZ(prev, raw)
    const minTargetY = hasHeadForTarget ? toY + remHorizM[i]! * slopeRatio : Number.NEGATIVE_INFINITY

    if (hDist < 1e-4) {
      // Pure vertical leg: strictly non-uphill (clamp <= curY) and never overshoot below target head
      let desiredY = raw[1]
      if (hasHeadForTarget) {
        if (anchorToTargetStart && !startedHorizontal && remHorizM[i]! > 1e-4) {
          desiredY = Math.min(pts[0]![1], minTargetY)
        } else {
          desiredY = Math.max(desiredY, minTargetY)
        }
      }
      const nextY = Math.min(curY, desiredY)
      if (curY - nextY > 1e-4) {
        out.push([raw[0], nextY, raw[2]])
        curY = nextY
      }
      continue
    }

    if (anchorToTargetStart && hasHeadForTarget && !startedHorizontal) {
      const horizStartY = Math.min(curY, toY + remHorizM[i - 1]! * slopeRatio)
      if (curY - horizStartY > 1e-4) {
        out.push([prev[0], horizStartY, prev[2]])
        curY = horizStartY
      }
    }
    startedHorizontal = true

    // Horizontal (or sloped) leg: enforce strict monotonic fall `y(i) = y(i-1) - hDist * slopeRatio`
    const slopedY = curY - hDist * slopeRatio
    const dropFloorY = hasHeadForTarget ? Math.max(raw[1], minTargetY) : raw[1]

    if (dropFloorY < slopedY - 1e-4) {
      // Honor sloped horizontal then drop vertically without overshooting below remaining slope head
      out.push([raw[0], slopedY, raw[2]])
      out.push([raw[0], dropFloorY, raw[2]])
      curY = dropFloorY
    } else {
      // Never go uphill: strictly enforce `slopedY`
      out.push([raw[0], slopedY, raw[2]])
      curY = slopedY
    }
  }

  return out.length >= 2
    ? compactPolyline(out)
    : [pts[0]!, [pts[pts.length - 1]![0], curY, pts[pts.length - 1]![2]] as Vec3]
}

function shapeGravitySlope(
  rawPoints: readonly Vec3[],
  minSlopeInPerFt: number,
  ctx: SegmentEvalContext,
  allowStartExteriorMargin: boolean,
  allowEndExteriorMargin: boolean,
): { readonly path: Vec3[]; readonly slopeInPerFt: number | undefined } {
  const pts = compactPolyline(rawPoints)
  if (pts.length < 2) {
    return { path: pts, slopeInPerFt: undefined }
  }

  const slopeRatio = Math.max(0, minSlopeInPerFt) / 12
  const remHorizM = new Float64Array(pts.length)
  for (let i = pts.length - 2; i >= 0; i--) {
    remHorizM[i] = remHorizM[i + 1]! + distXZ(pts[i]!, pts[i + 1]!)
  }

  const totalInputHorizM = remHorizM[0]!
  const fromY = pts[0]![1]
  const toY = pts[pts.length - 1]![1]
  const hasHeadForTarget =
    totalInputHorizM > 1e-4 && fromY >= toY + totalInputHorizM * slopeRatio - 1e-6

  let finalPts: Vec3[]
  if (hasHeadForTarget) {
    const targetAnchored = buildGravitySlopedCandidate(
      pts,
      slopeRatio,
      remHorizM,
      toY,
      true,
      true,
    )
    const trenchAnchored = buildGravitySlopedCandidate(
      pts,
      slopeRatio,
      remHorizM,
      toY,
      false,
      true,
    )

    const evalTarget = evaluatePolyline(
      targetAnchored,
      ctx,
      allowStartExteriorMargin,
      allowEndExteriorMargin,
    )
    const penTarget = evalPenalty(evalTarget)
    const evalTrench = evaluatePolyline(
      trenchAnchored,
      ctx,
      allowStartExteriorMargin,
      allowEndExteriorMargin,
    )
    const penTrench = evalPenalty(evalTrench)

    if (penTrench < penTarget) {
      finalPts = trenchAnchored
    } else if (penTarget < penTrench) {
      finalPts = targetAnchored
    } else {
      finalPts =
        evalTarget.lengthM <= evalTrench.lengthM + 1e-4 ? targetAnchored : trenchAnchored
    }
  } else {
    finalPts = buildGravitySlopedCandidate(pts, slopeRatio, remHorizM, toY, false, false)
    evaluatePolyline(finalPts, ctx, allowStartExteriorMargin, allowEndExteriorMargin)
  }

  let totalHorizM = 0
  let totalHorizDropM = 0
  for (let i = 1; i < finalPts.length; i++) {
    const a = finalPts[i - 1]!
    const b = finalPts[i]!
    const h = distXZ(a, b)
    if (h > 1e-4) {
      totalHorizM += h
      totalHorizDropM += a[1] - b[1]
    }
  }

  const slopeInPerFt =
    totalHorizM > 1e-4 ? round4((totalHorizDropM / totalHorizM) * 12) : undefined

  return { path: finalPts, slopeInPerFt }
}

function shapeNonDescendingVent(
  rawPoints: readonly Vec3[],
  from: Vec3,
  to: Vec3,
  minHorizontalElevationM: number | undefined,
  ctx: SegmentEvalContext,
  allowStartExteriorMargin: boolean,
  allowEndExteriorMargin: boolean,
): Vec3[] {
  const pts = compactPolyline(rawPoints)
  if (pts.length < 2) return pts

  const floorY = minHorizontalElevationM ?? from[1]
  const tieInY = to[1]
  const ceilingY = Math.max(floorY, tieInY)

  const out: Vec3[] = [pts[0]!]
  let curY = pts[0]![1]
  let accumBelowFloorHorizM = 0

  for (let i = 1; i < pts.length; i++) {
    const prev = out[out.length - 1]!
    const raw = pts[i]!
    const hDist = distXZ(prev, raw)
    const isLast = i === pts.length - 1

    const targetY = Math.max(curY, Math.min(raw[1], ceilingY))
    if (hDist < 1e-4) {
      // Pure vertical riser: strictly non-descending and clamped <= ceilingY
      if (targetY > curY + 1e-4) {
        out.push([raw[0], targetY, raw[2]])
        curY = targetY
      }
      continue
    }

    if (
      curY < floorY - 1e-4 &&
      targetY < floorY - 1e-4 &&
      hDist <= 0.01 &&
      accumBelowFloorHorizM + hDist <= 0.01 - 1e-6
    ) {
      // Near-vertical vent riser entirely below `floorY` within the 1 cm alignment tolerance
      // (matches `checkSegmentPhysicsOk` / `finalizeRouteResult` `distXZ > 0.01` threshold).
      // Decompose orthogonally (vertical rise then <= 1 cm shift) so collinear compaction can
      // never merge tilted segments into a > 1 cm run below `floorY`.
      if (targetY > curY + 1e-4) {
        out.push([prev[0], targetY, prev[2]])
        curY = targetY
      }
      accumBelowFloorHorizM += hDist
      out.push([raw[0], curY, raw[2]])
      continue
    }

    // Horizontal segment: IPC 905.5 requires y >= floorY AND IPC 905.2 requires y <= ceilingY (tieInY)
    const clampedRawY = Math.min(raw[1], ceilingY)
    const horizY = Math.min(ceilingY, Math.max(curY, floorY, clampedRawY))

    if (horizY > curY + 1e-4) {
      // Rise vertically at `prev` BEFORE moving horizontally
      out.push([prev[0], horizY, prev[2]])
      curY = horizY
      if (curY >= floorY - 1e-4) {
        accumBelowFloorHorizM = 0
      }
    }

    // Run horizontally at `curY` (guaranteed in [floorY, ceilingY])
    out.push([raw[0], curY, raw[2]])

    if (isLast && tieInY > curY + 1e-4) {
      // Final vertical rise to tie-in elevation
      out.push([raw[0], tieInY, raw[2]])
      curY = tieInY
    }
  }

  const shaped = compactPolyline(out)
  // Re-evaluate against openings, clashes, roof, and footprint so any violation introduced by
  // clamping is recorded in obstacle diagnostics and verified by `finalizeRouteResult` (`BUG-K23-09`).
  evaluatePolyline(shaped, ctx, allowStartExteriorMargin, allowEndExteriorMargin)
  return shaped
}

function buildDisconnectedFallbackPath(
  from: Vec3,
  to: Vec3,
  mode: RoutingPhysicsMode,
  graph: LegalCavityGraph,
  allowedBands: readonly CavityBand[],
): Vec3[] {
  if (mode === 'euclidean-cavity') {
    return compactPolyline([from, to])
  }
  const primaryBand = allowedBands[0]
  const cruiseY =
    primaryBand === 'attic' && graph.atticY !== null
      ? graph.atticY
      : (primaryBand === 'under-slab' || primaryBand === 'crawlspace') && graph.subFloorY !== null
        ? graph.subFloorY
        : primaryBand === 'overhead-plenum'
          ? graph.ceilingPlenumY
          : mode === 'gravity-slope'
            ? Math.min(from[1], to[1])
            : Math.max(from[1], to[1])

  const pts: Vec3[] = [from]
  if (Math.abs(cruiseY - from[1]) > 1e-4) {
    pts.push([from[0], cruiseY, from[2]])
  }
  if (Math.abs(to[0] - from[0]) > 1e-4 && Math.abs(to[2] - from[2]) > 1e-4) {
    pts.push([to[0], cruiseY, from[2]])
  }
  if (Math.abs(to[1] - cruiseY) > 1e-4) {
    pts.push([to[0], cruiseY, to[2]])
  }
  pts.push(to)
  return compactPolyline(pts)
}

// ─── Main Public Solver ──────────────────────────────────────────────────────

/**
 * Route an MEP run inside the pre-compiled `LegalCavityGraph` with dynamic zero-mutation endpoint
 * splicing, two-pass constrained A* (hard-free -> degraded diagnostic fallback), physics-mode
 * post-shaping, full spatial audit, and optional `TradeOccupancyGrid` reservation (`INV-MEP-07`).
 */
export function routeInLegalCavities(params: RouteInLegalCavitiesParams): CavityRouteResult {
  const { anatomy, graph, occupancy, request } = params

  const from = sanitizeVec3(request.from)
  const to = sanitizeVec3(request.to)
  const halfXZ = Number.isFinite(request.halfXZ) ? Math.max(0, request.halfXZ) : 0
  const halfY = Number.isFinite(request.halfY) ? Math.max(0, request.halfY) : 0
  const clearanceM = Number.isFinite(request.clearanceM) ? Math.max(0, request.clearanceM) : 0
  const roofClearanceM =
    typeof request.roofClearanceM === 'number' && Number.isFinite(request.roofClearanceM)
      ? Math.max(0, request.roofClearanceM)
      : DEFAULT_ROOF_CLEARANCE_M
  const minSlopeInPerFt =
    typeof request.minSlopeInPerFt === 'number' && Number.isFinite(request.minSlopeInPerFt) && request.minSlopeInPerFt >= 0
      ? request.minSlopeInPerFt
      : DEFAULT_MIN_SLOPE_IN_PER_FT
  const minHorizY =
    typeof request.minHorizontalElevationM === 'number' && Number.isFinite(request.minHorizontalElevationM)
      ? request.minHorizontalElevationM
      : undefined

  const openingPrisms = anatomy.getOpeningPrisms(graph.levelId)
  const roofShell = anatomy.getRoofShell(graph.levelId)
  const footprint = anatomy.getFootprint(graph.levelId)
  const walls = anatomy.getWalls(graph.levelId)
  const wallMap = new Map<string, CanonicalWall>()
  for (const w of walls) wallMap.set(w.id, w)

  const allowedBandSet = new Set<CavityBand>(request.allowedBands)
  const clashParams: SegmentClashParams = {
    halfXZ,
    halfY,
    extraClearanceM: clearanceM,
    ignoreNodeIds: request.ignoreObstacleNodeIds,
  }

  const openingPad: Vec3 = [halfXZ, halfY, halfXZ]
  const resolvedOutdoorPolygons = request.outdoorPolygons ?? graph.outdoorPolygons
  const resolvedInteriorPolygons = request.interiorPolygons ?? graph.interiorPolygons
  const fpPointOpts: FootprintPointOptions | undefined =
    resolvedOutdoorPolygons !== undefined || resolvedInteriorPolygons !== undefined
      ? {
          ...(resolvedOutdoorPolygons !== undefined
            ? { outdoorPolygons: resolvedOutdoorPolygons }
            : {}),
          ...(resolvedInteriorPolygons !== undefined
            ? { interiorPolygons: resolvedInteriorPolygons }
            : {}),
        }
      : undefined

  const encounteredObstacleIds = new Set<string>()
  const effectiveVaultedCeilings = request.vaultedCeilings ?? graph.vaultedCeilings
  const effectiveJoistPlanes = request.joistPlanes ?? graph.joistPlanes
  const ctx: SegmentEvalContext = {
    occupancy,
    clashParams,
    openingPrisms,
    openingPad,
    roofShell,
    footprint,
    fpPointOpts,
    halfXZ,
    halfY,
    roofClearanceM,
    vaultedCeilings: effectiveVaultedCeilings,
    joistPlanes: effectiveJoistPlanes,
    vaultedPolygons: effectiveVaultedCeilings?.map((v) => v.polygon),
    mode: request.mode,
    minHorizY,
    tieInY: to[1],
    encounteredObstacleIds,
  }

  // Record obstacles along the naive straight-line chord for `avoidedObstacleIds` diagnostics
  for (const obs of occupancy.segmentClashes(from, to, clashParams)) {
    encounteredObstacleIds.add(obs.nodeId)
  }

  // Trivial zero-length endpoint case
  if (dist3(from, to) < 1e-4) {
    const trivialPath: readonly Vec3[] = [roundVec3(from), roundVec3(to)]
    return finalizeRouteResult({
      path: trivialPath,
      bandsUsed: [],
      slopeInPerFt: undefined,
      encounteredObstacleIds,
      occupancy,
      clashParams,
      openingPrisms,
      roofShell,
      footprint,
      fpPointOpts,
      halfXZ,
      halfY,
      clearanceM,
      roofClearanceM,
      request,
    })
  }

  // Compute strictly admissible heuristic weight factor from graph edge weights (`OPT-K23-02`).
  // Cap at <= 1.0 because dynamic goal splices and direct shortcuts use implicit baseCostWeight = 1.0.
  let minBaseWeight = 1
  if (
    typeof graph.minBaseWeight === 'number' &&
    Number.isFinite(graph.minBaseWeight) &&
    graph.minBaseWeight > 0
  ) {
    minBaseWeight = Math.min(1, graph.minBaseWeight)
  } else {
    for (let u = 0; u < graph.adjacency.length; u++) {
      const edges = graph.adjacency[u]
      if (!edges) continue
      for (let e = 0; e < edges.length; e++) {
        const w = edges[e]!.baseCostWeight
        if (Number.isFinite(w) && w > 0 && w < minBaseWeight) {
          minBaseWeight = w
        }
      }
    }
  }
  const minWeightScale = Math.max(1e-6, minBaseWeight * (request.preferWallFollowing ? 0.85 : 1.0))

  const startExterior = !footprint.isPointInside(from[0], from[2], fpPointOpts)
  const endExterior = !footprint.isPointInside(to[0], to[2], fpPointOpts)

  // Evaluate optional legal direct same-cavity shortcut
  const sharedDirect = resolveSharedDirectBand(from, to, graph, walls, allowedBandSet, request.mode)
  const skipWallDirectForStagger =
    sharedDirect?.isWall === true &&
    request.mode === 'orthogonal' &&
    typeof request.lateralStaggerM === 'number' &&
    Math.abs(request.lateralStaggerM) > 1e-4
  const directShortcut =
    sharedDirect && !skipWallDirectForStagger
      ? {
          eval: evaluatePolyline([from, to], ctx, startExterior, endExterior),
          band: sharedDirect.band,
          isWall: sharedDirect.isWall,
        }
      : null

  // Build dynamic zero-mutation endpoint splice connectors
  const startSplices = buildSpliceConnections(
    from,
    'enter',
    graph,
    allowedBandSet,
    wallMap,
    ctx,
    request.maxBendDegrees,
  )
  const goalSplices = buildSpliceConnections(
    to,
    'exit',
    graph,
    allowedBandSet,
    wallMap,
    ctx,
    request.maxBendDegrees,
  )
  const goalSplicesByVertex = new Map<number, SpliceConnection>()
  for (const gs of goalSplices) goalSplicesByVertex.set(gs.vertexId, gs)

  const edgeCache = new Map<number, UndirectedEdgeEval>()

  // Pass 1: Hard-Free Constrained A*
  let searchResult = runConstrainedAStar({
    graph,
    from,
    to,
    allowedBandSet,
    request,
    startSplices,
    goalSplicesByVertex,
    directShortcut,
    edgeCache,
    ctx,
    minWeightScale,
    allowDegraded: false,
  })

  // Pass 2: Degraded Diagnostic Fallback ONLY if Pass 1 finds no legal path
  if (!searchResult) {
    searchResult = runConstrainedAStar({
      graph,
      from,
      to,
      allowedBandSet,
      request,
      startSplices,
      goalSplicesByVertex,
      directShortcut,
      edgeCache,
      ctx,
      minWeightScale,
      allowDegraded: true,
    })
  }

  // Synthesize deterministic fallback polyline if graph had no vertices or disconnected components
  let rawPath: readonly Vec3[]
  let vertexBands: readonly (CavityBand | null)[]
  let bandsUsed: readonly CavityBand[]
  let wallIdsByPoint: readonly (string | undefined)[]

  if (searchResult) {
    rawPath = searchResult.waypoints
    vertexBands = searchResult.vertexBands
    bandsUsed = searchResult.bandsUsed
    wallIdsByPoint = searchResult.wallIdsByPoint
  } else {
    const fallbackPts = buildDisconnectedFallbackPath(from, to, request.mode, graph, request.allowedBands)
    const fallbackBand = request.allowedBands[0] ?? null
    rawPath = fallbackPts
    vertexBands = fallbackPts.map(() => fallbackBand)
    bandsUsed = fallbackBand ? [fallbackBand] : []
    wallIdsByPoint = fallbackPts.map(() => undefined)
  }

  // Physics-mode post-shaping
  let shapedPath: readonly Vec3[] = compactPolyline(rawPath)
  let slopeInPerFt: number | undefined

  if (request.mode === 'orthogonal') {
    if (typeof request.lateralStaggerM === 'number' && Math.abs(request.lateralStaggerM) > 1e-4) {
      shapedPath = applyLateralStagger(
        rawPath,
        wallIdsByPoint,
        request.lateralStaggerM,
        wallMap,
        ctx,
        request.maxBendDegrees,
      )
    }
    shapedPath = compactPolyline(shapedPath)
  } else if (request.mode === 'euclidean-cavity') {
    shapedPath = shapeEuclideanCavity(
      rawPath,
      vertexBands,
      ctx,
      request.maxBendDegrees,
      startExterior,
      endExterior,
    )
  } else if (request.mode === 'gravity-slope') {
    const sloped = shapeGravitySlope(
      shapedPath,
      minSlopeInPerFt,
      ctx,
      startExterior,
      endExterior,
    )
    shapedPath = sloped.path
    slopeInPerFt = sloped.slopeInPerFt
  } else if (request.mode === 'non-descending-vent') {
    shapedPath = shapeNonDescendingVent(
      shapedPath,
      from,
      to,
      minHorizY,
      ctx,
      startExterior,
      endExterior,
    )
  }

  // Ensure non-empty >=2-point rounded finite path with no consecutive duplicate vertices
  const roundedPath: Vec3[] = []
  for (let i = 0; i < shapedPath.length; i++) {
    const pt = roundVec3(shapedPath[i]!)
    const prev = roundedPath[roundedPath.length - 1]
    if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1] || prev[2] !== pt[2]) {
      roundedPath.push(pt)
    }
  }
  if (roundedPath.length === 0) {
    roundedPath.push(roundVec3(from), roundVec3(to))
  } else if (roundedPath.length === 1) {
    roundedPath.push(roundVec3(to))
  }

  return finalizeRouteResult({
    path: roundedPath,
    bandsUsed,
    slopeInPerFt,
    encounteredObstacleIds,
    occupancy,
    clashParams,
    openingPrisms,
    roofShell,
    footprint,
    fpPointOpts,
    halfXZ,
    halfY,
    clearanceM,
    roofClearanceM,
    request,
  })
}

// ─── Final Audit, Metrics & Reservation ──────────────────────────────────────

function finalizeRouteResult(params: {
  readonly path: readonly Vec3[]
  readonly bandsUsed: readonly CavityBand[]
  readonly slopeInPerFt: number | undefined
  readonly encounteredObstacleIds: ReadonlySet<string>
  readonly occupancy: TradeOccupancyGrid
  readonly clashParams: SegmentClashParams
  readonly openingPrisms: readonly TaggedOpeningPrism[]
  readonly roofShell: LevelRoofShell
  readonly footprint: LevelFootprintModel
  readonly fpPointOpts: FootprintPointOptions | undefined
  readonly halfXZ: number
  readonly halfY: number
  readonly clearanceM: number
  readonly roofClearanceM: number
  readonly request: CavityRouteRequest
}): CavityRouteResult {
  const {
    path,
    bandsUsed,
    slopeInPerFt,
    encounteredObstacleIds,
    occupancy,
    clashParams,
    openingPrisms,
    roofShell,
    footprint,
    fpPointOpts,
    halfXZ,
    halfY,
    clearanceM,
    roofClearanceM,
    request,
  } = params

  const pathClashes = occupancy.detectPathClashes(path, {
    ...clashParams,
    deduplicateByNode: true,
  })
  const clashSet = new Set<string>()
  for (const c of pathClashes) clashSet.add(c.obstacle.nodeId)
  const clashObstacleIds = [...clashSet].sort()

  const avoidedObstacleIds: string[] = []
  for (const id of encounteredObstacleIds) {
    if (!clashSet.has(id)) avoidedObstacleIds.push(id)
  }
  avoidedObstacleIds.sort()

  const openingHits = countPathOpeningPrismHits(path, openingPrisms, [halfXZ, halfY, halfXZ])
  const roofViolation = !roofShell.isPathClearOfRoof(path, halfY, roofClearanceM)

  const sanitizedFrom = sanitizeVec3(request.from)
  const sanitizedTo = sanitizeVec3(request.to)
  const startExterior = !footprint.isPointInside(sanitizedFrom[0], sanitizedFrom[2], fpPointOpts)
  const endExterior = !footprint.isPointInside(sanitizedTo[0], sanitizedTo[2], fpPointOpts)
  const outdoorVoidViolation =
    startExterior || endExterior
      ? footprint.pathCrossesOutdoorVoid(path, {
          ...fpPointOpts,
          skipExteriorEndpointMarginM: 0.35,
          allowStartExteriorSkip: startExterior,
          allowEndExteriorSkip: endExterior,
        })
      : footprint.pathCrossesOutdoorVoid(path, fpPointOpts)

  const lengthM = round4(polylineLengthM(path))
  const horizontalLengthM = round4(polylineHorizontalLengthM(path))
  const bendDegrees = round2(countPathBendDegrees(path))
  const { elbows90, elbows45 } = countPathElbows(path)
  const elbowCount = elbows90 + elbows45

  const bendViolation =
    typeof request.maxBendDegrees === 'number' &&
    Number.isFinite(request.maxBendDegrees) &&
    bendDegrees > Math.max(0, request.maxBendDegrees) + 1e-2

  const minHorizY =
    typeof request.minHorizontalElevationM === 'number' &&
    Number.isFinite(request.minHorizontalElevationM)
      ? request.minHorizontalElevationM
      : undefined

  let physicsViolation = false
  if (minHorizY !== undefined && path.length >= 2) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!
      const b = path[i]!
      if (distXZ(a, b) > 0.01 && (a[1] < minHorizY - 1e-3 || b[1] < minHorizY - 1e-3)) {
        physicsViolation = true
        break
      }
    }
  }

  if (!physicsViolation && request.mode === 'gravity-slope' && path.length >= 2) {
    const fromY = sanitizedFrom[1]
    const toY = sanitizedTo[1]
    const slopeRatio =
      (typeof request.minSlopeInPerFt === 'number' &&
      Number.isFinite(request.minSlopeInPerFt) &&
      request.minSlopeInPerFt >= 0
        ? request.minSlopeInPerFt
        : DEFAULT_MIN_SLOPE_IN_PER_FT) / 12
    if (toY > fromY + UPHILL_TOL_M) {
      physicsViolation = true
    }
    let pathHorizM = 0
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!
      const b = path[i]!
      if (b[1] - a[1] > UPHILL_TOL_M) {
        physicsViolation = true
        break
      }
      pathHorizM += distXZ(a, b)
    }
    if (!physicsViolation && fromY >= toY + pathHorizM * slopeRatio - 1e-4) {
      const lastPt = path[path.length - 1]!
      if (Math.abs(lastPt[1] - toY) > 0.02) {
        physicsViolation = true
      }
    }
  } else if (!physicsViolation && request.mode === 'non-descending-vent' && path.length >= 2) {
    const fromY = sanitizedFrom[1]
    const toY = sanitizedTo[1]
    const ceilingEnforced = minHorizY === undefined || minHorizY <= toY + UPHILL_TOL_M
    if (fromY > toY + UPHILL_TOL_M) {
      physicsViolation = true
    }
    for (let i = 1; !physicsViolation && i < path.length; i++) {
      const a = path[i - 1]!
      const b = path[i]!
      if (b[1] - a[1] < -UPHILL_TOL_M) {
        physicsViolation = true
        break
      }
      if (ceilingEnforced && (a[1] > toY + UPHILL_TOL_M || b[1] > toY + UPHILL_TOL_M)) {
        physicsViolation = true
        break
      }
    }
    if (!physicsViolation) {
      const lastPt = path[path.length - 1]!
      if (Math.abs(lastPt[1] - toY) > 0.02) {
        physicsViolation = true
      }
    }
  }

  const ok =
    clashObstacleIds.length === 0 &&
    openingHits === 0 &&
    !roofViolation &&
    !outdoorVoidViolation &&
    !bendViolation &&
    !physicsViolation

  let reservationId: string | undefined
  if (ok && request.reserveOnCommit === true && path.length >= 2) {
    const runId =
      request.runId ??
      `${request.trade}-run-${round4(sanitizedFrom[0])}_${round4(sanitizedFrom[1])}_${round4(sanitizedFrom[2])}-${round4(sanitizedTo[0])}_${round4(sanitizedTo[1])}_${round4(sanitizedTo[2])}`
    reservationId = occupancy.reserveRun({
      runId,
      trade: request.trade,
      path,
      halfXZ,
      halfY,
      clearanceM,
    })
  }

  return {
    ok,
    path,
    lengthM,
    horizontalLengthM,
    bendDegrees,
    elbowCount,
    bandsUsed,
    avoidedObstacleIds,
    clashObstacleIds,
    openingHits,
    roofViolation,
    outdoorVoidViolation,
    ...(slopeInPerFt !== undefined ? { slopeInPerFt } : {}),
    ...(reservationId !== undefined ? { reservationId } : {}),
  }
}
