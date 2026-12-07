/**
 * Layer 2 — Legal Cavity Graph Compiler (`@kruschdev/pascal-mep-kernel/router`).
 *
 * Compiles a building level's `BuildingAnatomy` into a 3D legal-space-first routing graph
 * (`LegalCavityGraph`) where physical violations are impossible by construction (`INV-MEP-01`, `INV-MEP-06`):
 *
 *   1. Solid Wall Stud-Bay Layer (`under-sill`, `mid-wall`, `top-plate`):
 *      - Splits walls at junctions/intersections (`0.25 m` snap) and opening jamb boundaries
 *        (`startU - 0.08`, `endU + 0.08` clamped within `[0.03, wall.lengthM - 0.03]`).
 *      - Emits solid king-stud riser piers (`WallRiserPier`) where vertical travel
 *        `[0.02 .. levelH - 0.04]` has zero intersection with any 3D opening keepout prism.
 *      - Emits horizontal & vertical wall edges ONLY when zero 3D opening prisms are intersected
 *        and roof clearance holds. Shares vertices at corners/junctions on the same band.
 *   2. Conditioned Overhead Plenum & Attic Layer (`overhead-plenum`, `attic`):
 *      - Builds an interior-only 2D grid + room-centroid + pier-projection graph strictly inside
 *        `footprint` (`precedence: 'room-first'`) and strictly beneath `roofShell.roofEnvelopeY`.
 *      - Connects orthogonal neighbors (plus attic diagonals) ONLY when both `footprint.isSegmentInside`
 *        and `roofShell.isPathClearOfRoof` pass, eliminating courtyard bridging and roof pokes.
 *   3. Under-Slab / Crawlspace Trench Layer (`under-slab` / `crawlspace`):
 *      - Emits interior-footprint vertices and orthogonal edges at `subFloorElevationM` (default `-0.35 m`),
 *        connected downward from solid wall riser piers.
 *
 * Pure framework-free TypeScript (`INV-MEP-01`): zero React, Three.js, `@pascal-app/*`, Next, Zod, or `node:*`.
 */

import {
  isPointInVaultedCeilingVolume,
  pathClearOfCeilingJoists,
  pathClearOfVaultedCeilings,
} from '../framing/guards'
import type {
  BuildingAnatomy,
  CanonicalWall,
  FootprintPointOptions,
  FootprintSegmentOptions,
  LevelFootprintModel,
  LevelRoofShell,
  TaggedOpeningPrism,
} from '../anatomy'
import { type Vec2, type Vec3, round3, segmentIntersectsOrientedPrismY } from '../types'
import type {
  CavityBand,
  CavityEdge,
  CavityVertex,
  CompileCavityGraphOptions,
  LegalCavityGraph,
  WallRiserPier,
} from './types'

const DEFAULT_ROOF_CLEARANCE_M = 0.14
const DEFAULT_HALF_Y = 0.02
const DEFAULT_HALF_XZ = 0.02
const DEFAULT_PLENUM_GRID_STEP_M = 1.5
const DEFAULT_SUB_FLOOR_ELEVATION_M = -0.35

const WALL_JUNCTION_SNAP_M = 0.25
const WALL_VERTEX_SHARE_EPS_M = 0.1
const WALL_STATION_DEDUPE_M = 0.04
const JAMB_OFFSET_M = 0.08
const JAMB_EDGE_CLAMP_M = 0.03

const UNDER_SILL_Y = 0.25
const MID_WALL_Y = 1.15
const TOP_PLATE_MARGIN_M = 0.06
const RISER_MIN_Y = 0.02
const RISER_TOP_MARGIN_M = 0.04

const WALL_BANDS: readonly CavityBand[] = ['under-sill', 'mid-wall', 'top-plate']

const COST_WALL_HORIZONTAL = 1.0
const COST_WALL_VERTICAL = 1.1
const COST_OVERHEAD_PLENUM = 1.05
const COST_ATTIC = 1.0
const COST_SUB_FLOOR = 1.15
const COST_LAYER_TRANSITION = 1.2

const FOOTPRINT_STRICT_WALL_TOL_M = 0.02
const MAX_TOTAL_VERTICES_TARGET = 580
const MAX_STATIONS_PER_WALL = 24

type MutableStation = {
  readonly t: number
  readonly x: number
  readonly z: number
  readonly topPlateY: number
  readonly pierMaxY: number
  readonly isRiserPier: boolean
  readonly bandVertexIds: Partial<Record<CavityBand, number>>
}

type LayerBuildResult = {
  readonly vertexIds: number[]
}

const floor3 = (n: number): number => Math.floor((n + 1e-9) * 1000) / 1000

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

function distXZ(a: Vec3, b: Vec3): number {
  return Math.hypot(b[0] - a[0], b[2] - a[2])
}

function segmentIntersectsAnyOpening(
  a: Vec3,
  b: Vec3,
  prisms: readonly TaggedOpeningPrism[],
  pad: Vec3,
): boolean {
  for (let i = 0; i < prisms.length; i++) {
    if (segmentIntersectsOrientedPrismY(a, b, prisms[i]!, pad)) {
      return true
    }
  }
  return false
}

function pointIntersectsAnyOpening(
  x: number,
  y: number,
  z: number,
  prisms: readonly TaggedOpeningPrism[],
  pad: Vec3,
): boolean {
  const pt: Vec3 = [x, y, z]
  return segmentIntersectsAnyOpening(pt, pt, prisms, pad)
}

function deduplicateSortedNumbers(values: number[], eps: number, minVal: number, maxVal: number): number[] {
  if (values.length === 0) return []
  values.sort((a, b) => a - b)
  const out: number[] = []
  for (let i = 0; i < values.length; i++) {
    const v = clamp(values[i]!, minVal, maxVal)
    if (out.length === 0) {
      out.push(v)
    } else if (v - out[out.length - 1]! > eps) {
      out.push(v)
    } else if (Math.abs(v - maxVal) <= 1e-6) {
      // Preserve exact wall end coordinate
      out[out.length - 1] = maxVal
    }
  }
  if (out.length > 0 && Math.abs(out[0]! - minVal) <= eps) {
    out[0] = minVal
  }
  if (out.length > 0 && Math.abs(out[out.length - 1]! - maxVal) <= eps) {
    out[out.length - 1] = maxVal
  }
  return out
}

function computeWallSplitParameters(
  walls: readonly CanonicalWall[],
  halfXZ: number,
  subdivStepM: number,
): number[][] {
  const splits: number[][] = walls.map((w) => [0, w.lengthM])

  // 1) Wall-to-wall intersections and T-junction snapping (0.25 m snap)
  for (let i = 0; i < walls.length; i++) {
    const a = walls[i]!
    for (let j = i + 1; j < walls.length; j++) {
      const b = walls[j]!

      const denom = a.ux * b.uz - a.uz * b.ux
      if (Math.abs(denom) > 1e-4) {
        const rx = b.start[0] - a.start[0]
        const rz = b.start[1] - a.start[1]
        const ta = (rx * b.uz - rz * b.ux) / denom
        const tb = (rx * a.uz - rz * a.ux) / denom
        if (
          ta >= -WALL_JUNCTION_SNAP_M &&
          ta <= a.lengthM + WALL_JUNCTION_SNAP_M &&
          tb >= -WALL_JUNCTION_SNAP_M &&
          tb <= b.lengthM + WALL_JUNCTION_SNAP_M
        ) {
          splits[i]!.push(clamp(ta, 0, a.lengthM))
          splits[j]!.push(clamp(tb, 0, b.lengthM))
        }
      }

      // T-junction endpoint projections (A onto B, B onto A)
      for (const ep of [a.start, a.end]) {
        const tb = (ep[0] - b.start[0]) * b.ux + (ep[1] - b.start[1]) * b.uz
        if (tb >= -WALL_JUNCTION_SNAP_M && tb <= b.lengthM + WALL_JUNCTION_SNAP_M) {
          const clampedTb = clamp(tb, 0, b.lengthM)
          const px = b.start[0] + b.ux * clampedTb
          const pz = b.start[1] + b.uz * clampedTb
          if (Math.hypot(ep[0] - px, ep[1] - pz) <= WALL_JUNCTION_SNAP_M) {
            splits[j]!.push(clampedTb)
          }
        }
      }
      for (const ep of [b.start, b.end]) {
        const ta = (ep[0] - a.start[0]) * a.ux + (ep[1] - a.start[1]) * a.uz
        if (ta >= -WALL_JUNCTION_SNAP_M && ta <= a.lengthM + WALL_JUNCTION_SNAP_M) {
          const clampedTa = clamp(ta, 0, a.lengthM)
          const px = a.start[0] + a.ux * clampedTa
          const pz = a.start[1] + a.uz * clampedTa
          if (Math.hypot(ep[0] - px, ep[1] - pz) <= WALL_JUNCTION_SNAP_M) {
            splits[i]!.push(clampedTa)
          }
        }
      }
    }
  }

  // 2) Opening jamb boundaries & solid-span subdivision
  const result: number[][] = []
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i]!
    const ts = splits[i]!
    const minClamp = Math.min(JAMB_EDGE_CLAMP_M, w.lengthM * 0.5)
    const maxClamp = Math.max(w.lengthM - JAMB_EDGE_CLAMP_M, w.lengthM * 0.5)

    for (const op of w.openings) {
      ts.push(clamp(op.startU - JAMB_OFFSET_M, minClamp, maxClamp))
      ts.push(clamp(op.endU + JAMB_OFFSET_M, minClamp, maxClamp))
      if (halfXZ > JAMB_OFFSET_M) {
        const wideOff = halfXZ + 0.02
        ts.push(clamp(op.startU - wideOff, minClamp, maxClamp))
        ts.push(clamp(op.endU + wideOff, minClamp, maxClamp))
      }
    }

    const baseSorted = deduplicateSortedNumbers(ts, WALL_STATION_DEDUPE_M, 0, w.lengthM)

    // Subdivide long solid wall spans so mid-wall fixtures and plenum drops have nearby piers
    const withSubdiv = [...baseSorted]
    const maxStep = Math.max(2.0, subdivStepM)
    for (let k = 0; k < baseSorted.length - 1; k++) {
      const t0 = baseSorted[k]!
      const t1 = baseSorted[k + 1]!
      const span = t1 - t0
      if (span <= maxStep * 1.15) continue
      const mid = (t0 + t1) * 0.5
      const insideOpening = w.openings.some((op) => mid > op.startU - 0.02 && mid < op.endU + 0.02)
      if (insideOpening) continue
      const pieces = Math.min(8, Math.ceil(span / maxStep))
      for (let p = 1; p < pieces; p++) {
        withSubdiv.push(t0 + (span * p) / pieces)
      }
    }

    let finalTs = deduplicateSortedNumbers(withSubdiv, WALL_STATION_DEDUPE_M, 0, w.lengthM)
    if (finalTs.length > MAX_STATIONS_PER_WALL) {
      // Keep baseSorted (endpoints, junctions, jambs) intact; if baseSorted itself exceeds the cap,
      // evenly subsample across [0, w.lengthM] instead of truncating the far end of the wall.
      if (baseSorted.length <= MAX_STATIONS_PER_WALL) {
        finalTs = baseSorted
      } else {
        const sampled: number[] = []
        const lastIdx = baseSorted.length - 1
        for (let k = 0; k < MAX_STATIONS_PER_WALL; k++) {
          const idx = Math.round((k * lastIdx) / (MAX_STATIONS_PER_WALL - 1))
          const val = baseSorted[idx]!
          if (sampled.length === 0 || val > sampled[sampled.length - 1]! + 1e-6) {
            sampled.push(val)
          }
        }
        finalTs = sampled
        if (finalTs[finalTs.length - 1] !== w.lengthM) {
          finalTs[finalTs.length - 1] = w.lengthM
        }
      }
    }
    result.push(finalTs)
  }

  return result
}

function adaptGridStep(
  spanX: number,
  spanZ: number,
  baseStep: number,
  maxGridCells: number,
): number {
  let step = Math.max(0.25, baseStep)
  const safeSpanX = Math.max(0.25, spanX)
  const safeSpanZ = Math.max(0.25, spanZ)
  const countCells = (s: number): number =>
    Math.max(1, Math.floor(safeSpanX / s)) * Math.max(1, Math.floor(safeSpanZ / s))

  if (countCells(step) <= maxGridCells) return step

  const area = safeSpanX * safeSpanZ
  step = Math.max(step, Math.sqrt(area / Math.max(1, maxGridCells)))
  while (countCells(step) > maxGridCells) {
    step *= 1.1
  }
  return round3(step)
}

/**
 * Compile a 3D legal-space-first routing graph (`LegalCavityGraph`) for a building level.
 * Every emitted vertex and edge is legal by construction against opening keepout prisms,
 * concave interior footprint boundaries, and the 7-type roof shell (`INV-MEP-01`, `INV-MEP-06`).
 */
export function compileLegalCavityGraph(
  anatomy: BuildingAnatomy,
  levelId: string | null,
  opts: CompileCavityGraphOptions = {},
): LegalCavityGraph {
  const roofClearanceM =
    typeof opts.roofClearanceM === 'number' && Number.isFinite(opts.roofClearanceM) && opts.roofClearanceM >= 0
      ? opts.roofClearanceM
      : DEFAULT_ROOF_CLEARANCE_M
  const halfY =
    typeof opts.halfY === 'number' && Number.isFinite(opts.halfY) && opts.halfY >= 0
      ? opts.halfY
      : DEFAULT_HALF_Y
  const halfXZ =
    typeof opts.halfXZ === 'number' && Number.isFinite(opts.halfXZ) && opts.halfXZ >= 0
      ? opts.halfXZ
      : DEFAULT_HALF_XZ
  const requestedGridStepM =
    typeof opts.plenumGridStepM === 'number' &&
    Number.isFinite(opts.plenumGridStepM) &&
    opts.plenumGridStepM > 0.1
      ? opts.plenumGridStepM
      : DEFAULT_PLENUM_GRID_STEP_M
  const includeSubFloorLayer = opts.includeSubFloorLayer !== false
  const subFloorBand: 'under-slab' | 'crawlspace' =
    opts.subFloorBand === 'crawlspace' ? 'crawlspace' : 'under-slab'
  const maxAllowedSubFloorY = floor3(-Math.max(halfY, 0.05))
  const subFloorY = includeSubFloorLayer
    ? round3(
        Math.min(
          maxAllowedSubFloorY,
          typeof opts.subFloorElevationM === 'number' && Number.isFinite(opts.subFloorElevationM)
            ? opts.subFloorElevationM
            : DEFAULT_SUB_FLOOR_ELEVATION_M,
        ),
      )
    : null

  const levelH = anatomy.getLevelHeightM(levelId)
  const walls = [...anatomy.getWalls(levelId)].sort((a, b) => a.id.localeCompare(b.id))
  const openingPrisms = anatomy.getOpeningPrisms(levelId)
  const roofShell: LevelRoofShell = anatomy.getRoofShell(levelId)
  const footprint: LevelFootprintModel = anatomy.getFootprint(levelId)

  const flatSoffitMarginM =
    typeof opts.flatSoffitMarginM === 'number' &&
    Number.isFinite(opts.flatSoffitMarginM) &&
    opts.flatSoffitMarginM >= 0
      ? opts.flatSoffitMarginM
      : levelH >= 2.6
        ? 0.16
        : 0.08

  let ceilingPlenumY = floor3(levelH - flatSoffitMarginM)
  if (
    roofShell.hasRoofAbove &&
    (roofShell.isFlatRoof || ceilingPlenumY + halfY + roofClearanceM > roofShell.maxRidgeY + 1e-6)
  ) {
    ceilingPlenumY = floor3(Math.min(ceilingPlenumY, roofShell.maxRidgeY - roofClearanceM - halfY))
  }

  let atticY: number | null = null
  if (roofShell.hasRoofAbove && !roofShell.isFlatRoof) {
    const desiredAtticY =
      typeof opts.atticElevationM === 'number' && Number.isFinite(opts.atticElevationM)
        ? opts.atticElevationM
        : levelH + 0.35
    const maxAllowedAtticY = roofShell.maxRidgeY - roofClearanceM - halfY
    const candidateAtticY = Math.min(desiredAtticY, maxAllowedAtticY)
    if (candidateAtticY > levelH + 0.05) {
      atticY = floor3(candidateAtticY)
    }
  }

  const openingPad: Vec3 = [halfXZ, halfY, halfXZ]
  const sanitizeOverridePolygons = (
    polys: readonly (readonly Vec2[])[] | undefined,
  ): readonly (readonly Vec2[])[] | undefined => {
    if (polys === undefined) return undefined
    const cleaned: (readonly Vec2[])[] = []
    for (const poly of polys) {
      if (!Array.isArray(poly)) continue
      const pts: Vec2[] = []
      for (const pt of poly) {
        if (
          Array.isArray(pt) &&
          typeof pt[0] === 'number' &&
          Number.isFinite(pt[0]) &&
          typeof pt[1] === 'number' &&
          Number.isFinite(pt[1])
        ) {
          pts.push(Object.freeze([pt[0], pt[1]] as const))
        }
      }
      if (pts.length >= 3) {
        cleaned.push(Object.freeze(pts))
      }
    }
    return Object.freeze(cleaned)
  }
  const frozenOutdoorPolygons = sanitizeOverridePolygons(opts.outdoorPolygons)
  const frozenInteriorPolygons = sanitizeOverridePolygons(opts.interiorPolygons)
  const vaultedCeilings =
    opts.vaultedCeilings && opts.vaultedCeilings.length > 0
      ? Object.freeze([...opts.vaultedCeilings])
      : undefined
  const joistPlanes =
    opts.joistPlanes && opts.joistPlanes.length > 0
      ? Object.freeze([...opts.joistPlanes])
      : undefined
  const vaultedPolygons = vaultedCeilings?.map((v) => v.polygon)

  const isPointInCeilingJoistPlane = (x: number, y: number, z: number): boolean => {
    if (!joistPlanes || joistPlanes.length === 0) return false
    return !pathClearOfCeilingJoists(
      [
        [x - 0.015, y, z],
        [x + 0.015, y, z],
      ],
      joistPlanes,
      halfY,
      halfXZ,
      vaultedPolygons,
    )
  }
  const fpPointOpts: FootprintPointOptions = {
    precedence: 'room-first',
    wallToleranceM: FOOTPRINT_STRICT_WALL_TOL_M,
    outdoorPolygons: frozenOutdoorPolygons,
    interiorPolygons: frozenInteriorPolygons,
  }
  const fpStrictPointOpts: FootprintPointOptions = {
    precedence: 'room-first',
    wallToleranceM: 0,
    outdoorPolygons: frozenOutdoorPolygons,
    interiorPolygons: frozenInteriorPolygons,
  }
  const baseSegmentStepM = 0.35
  const fpSegmentOpts: FootprintSegmentOptions = {
    precedence: 'room-first',
    wallToleranceM: FOOTPRINT_STRICT_WALL_TOL_M,
    outdoorPolygons: frozenOutdoorPolygons,
    interiorPolygons: frozenInteriorPolygons,
    stepM: baseSegmentStepM,
  }

  const singleSegmentRoof = roofShell.hasRoofAbove && roofShell.segments.length === 1
  const roofTopOffset = halfY + roofClearanceM

  const isRoofPointClear = (x: number, y: number, z: number): boolean => {
    if (!roofShell.hasRoofAbove) return true
    return y + roofTopOffset <= roofShell.roofEnvelopeY(x, z) + 1e-6
  }

  // Exact O(1) fast-path for single-plane flat roofs (<= 1 segment) and single convex roof segments
  // (all 7 roof kinds are concave over their convex footprint, so endpoint clearance implies interior
  // clearance). Falls back to dense `roofShell.isPathClearOfRoof` sampling for multi-segment/valley roofs.
  const isRoofSegmentClear = (a: Vec3, b: Vec3): boolean => {
    if (!roofShell.hasRoofAbove) return true
    if (roofShell.isFlatRoof && roofShell.segments.length === 0) {
      return (
        a[1] + roofTopOffset <= roofShell.roofEnvelopeY(a[0], a[2]) + 1e-6 &&
        b[1] + roofTopOffset <= roofShell.roofEnvelopeY(b[0], b[2]) + 1e-6
      )
    }
    if (singleSegmentRoof) {
      const syA = roofShell.roofSurfaceY(a[0], a[2])
      const syB = roofShell.roofSurfaceY(b[0], b[2])
      if (syA !== null && syB !== null) {
        return a[1] + roofTopOffset <= syA + 1e-6 && b[1] + roofTopOffset <= syB + 1e-6
      }
    }
    return roofShell.isPathClearOfRoof([a, b], halfY, roofClearanceM)
  }

  const vertices: CavityVertex[] = []
  const adjacency: CavityEdge[][] = []
  const edgeKeys = new Set<string>()
  const bandsPresent = new Set<CavityBand>()
  const wallRiserPiers = new Map<string, WallRiserPier[]>()
  let minBaseWeight = 1

  // Track wall vertices per band for O(k) corner-sharing lookup
  const wallBandVertexIds: Record<CavityBand, number[]> = {
    'under-sill': [],
    'mid-wall': [],
    'top-plate': [],
    'overhead-plenum': [],
    attic: [],
    'under-slab': [],
    crawlspace: [],
  }

  const addVertex = (v: Omit<CavityVertex, 'id'>): number => {
    const id = vertices.length
    vertices.push({ id, ...v })
    adjacency.push([])
    bandsPresent.add(v.band)
    return id
  }

  const addUndirectedEdge = (
    u: number,
    v: number,
    params: {
      isWallEdge: boolean
      isVerticalTransition: boolean
      wallId?: string
      baseCostWeight: number
      bandOverride?: CavityBand
    },
  ): boolean => {
    if (u === v) return false
    const key = u < v ? `${u}:${v}` : `${v}:${u}`
    if (edgeKeys.has(key)) return false

    const va = vertices[u]!
    const vb = vertices[v]!
    const lengthM = round3(dist3(va.pos, vb.pos))
    const horizontalLengthM = round3(distXZ(va.pos, vb.pos))
    if (lengthM < 1e-5) return false

    edgeKeys.add(key)
    if (
      Number.isFinite(params.baseCostWeight) &&
      params.baseCostWeight > 0 &&
      params.baseCostWeight < minBaseWeight
    ) {
      minBaseWeight = params.baseCostWeight
    }

    const edgeUV: CavityEdge = {
      to: v,
      lengthM,
      horizontalLengthM,
      band: params.bandOverride ?? vb.band,
      isWallEdge: params.isWallEdge,
      isVerticalTransition: params.isVerticalTransition,
      ...(params.wallId !== undefined ? { wallId: params.wallId } : {}),
      baseCostWeight: params.baseCostWeight,
    }
    const edgeVU: CavityEdge = {
      to: u,
      lengthM,
      horizontalLengthM,
      band: params.bandOverride ?? va.band,
      isWallEdge: params.isWallEdge,
      isVerticalTransition: params.isVerticalTransition,
      ...(params.wallId !== undefined ? { wallId: params.wallId } : {}),
      baseCostWeight: params.baseCostWeight,
    }
    adjacency[u]!.push(edgeUV)
    adjacency[v]!.push(edgeVU)
    return true
  }

  // ─── Layer 1: Solid Wall Stud-Bay Layer (by construction) ─────────────────

  const boundsSpanX = footprint.bounds ? footprint.bounds.maxX - footprint.bounds.minX : 0
  const boundsSpanZ = footprint.bounds ? footprint.bounds.maxZ - footprint.bounds.minZ : 0
  const initialWallSubdivStep = Math.max(2.0, requestedGridStepM, Math.max(boundsSpanX, boundsSpanZ) / 10)
  const wallSplitParams = computeWallSplitParameters(walls, halfXZ, initialWallSubdivStep)
  const wallStations: MutableStation[][] = []

  const findOrCreateWallVertex = (
    x: number,
    y: number,
    z: number,
    band: CavityBand,
    wallId: string,
    wallT: number,
    isRiserPier: boolean,
    maxClearY: number,
  ): number => {
    const existingIds = wallBandVertexIds[band]
    let bestId = -1
    let bestDist = WALL_VERTEX_SHARE_EPS_M + 1e-6
    for (let i = 0; i < existingIds.length; i++) {
      const id = existingIds[i]!
      const ev = vertices[id]!
      if (Math.abs(ev.pos[1] - y) > 0.08) continue
      const d = Math.hypot(ev.pos[0] - x, ev.pos[2] - z)
      if (d < bestDist) {
        bestDist = d
        bestId = id
      }
    }
    if (bestId !== -1) {
      const ev = vertices[bestId]!
      const nextMaxClearY =
        ev.maxClearY !== undefined ? Math.min(ev.maxClearY, floor3(maxClearY)) : floor3(maxClearY)
      const nextIsRiserPier = Boolean(ev.isRiserPier && isRiserPier)
      if (nextMaxClearY !== ev.maxClearY || nextIsRiserPier !== Boolean(ev.isRiserPier)) {
        vertices[bestId] = {
          ...ev,
          isRiserPier: nextIsRiserPier,
          maxClearY: nextMaxClearY,
        }
      }
      return bestId
    }
    const id = addVertex({
      pos: [x, y, z],
      band,
      wallId,
      wallT: round3(wallT),
      isRiserPier,
      maxClearY: floor3(maxClearY),
    })
    existingIds.push(id)
    return id
  }

  for (let wi = 0; wi < walls.length; wi++) {
    const wall = walls[wi]!
    const ts = wallSplitParams[wi]!
    const piers: WallRiserPier[] = []
    const stations: MutableStation[] = []

    for (let si = 0; si < ts.length; si++) {
      const t = ts[si]!
      const x = round3(wall.start[0] + wall.ux * t)
      const z = round3(wall.start[1] + wall.uz * t)
      const wallTopY = Math.min(levelH, wall.heightM)
      const roofY = roofShell.hasRoofAbove ? roofShell.roofEnvelopeY(x, z) : Number.POSITIVE_INFINITY
      const roofClearY = roofShell.hasRoofAbove ? roofY - roofClearanceM - halfY : Number.POSITIVE_INFINITY
      const topPlateY = floor3(Math.min(wallTopY - TOP_PLATE_MARGIN_M, roofClearY))
      const pierMaxY = floor3(
        Math.min(
          wallTopY - RISER_TOP_MARGIN_M,
          roofShell.hasRoofAbove
            ? roofY - Math.max(RISER_TOP_MARGIN_M, roofClearanceM + halfY)
            : Number.POSITIVE_INFINITY,
        ),
      )

      const isRiserPier =
        pierMaxY > RISER_MIN_Y + 0.05 &&
        !segmentIntersectsAnyOpening(
          [x, RISER_MIN_Y, z],
          [x, pierMaxY, z],
          openingPrisms,
          openingPad,
        )

      if (isRiserPier) {
        piers.push({
          wallId: wall.id,
          t: round3(t),
          x,
          z,
          minSafeY: RISER_MIN_Y,
          maxSafeY: pierMaxY,
        })
      }

      const bandVertexIds: Partial<Record<CavityBand, number>> = {}
      const maxClearY = Number.isFinite(roofClearY) ? roofClearY : wallTopY

      if (UNDER_SILL_Y < topPlateY - 0.05 && !pointIntersectsAnyOpening(x, UNDER_SILL_Y, z, openingPrisms, openingPad) && isRoofPointClear(x, UNDER_SILL_Y, z)) {
        bandVertexIds['under-sill'] = findOrCreateWallVertex(
          x,
          UNDER_SILL_Y,
          z,
          'under-sill',
          wall.id,
          t,
          isRiserPier,
          maxClearY,
        )
      }
      if (MID_WALL_Y < topPlateY - 0.05 && !pointIntersectsAnyOpening(x, MID_WALL_Y, z, openingPrisms, openingPad) && isRoofPointClear(x, MID_WALL_Y, z)) {
        bandVertexIds['mid-wall'] = findOrCreateWallVertex(
          x,
          MID_WALL_Y,
          z,
          'mid-wall',
          wall.id,
          t,
          isRiserPier,
          maxClearY,
        )
      }
      if (topPlateY > 0.1 && !pointIntersectsAnyOpening(x, topPlateY, z, openingPrisms, openingPad) && isRoofPointClear(x, topPlateY, z)) {
        bandVertexIds['top-plate'] = findOrCreateWallVertex(
          x,
          topPlateY,
          z,
          'top-plate',
          wall.id,
          t,
          isRiserPier,
          maxClearY,
        )
      }

      // Connect vertical riser edges across bands ONLY at solid king-stud riser piers
      if (isRiserPier) {
        const verticalIds: number[] = []
        for (const b of WALL_BANDS) {
          const vid = bandVertexIds[b]
          if (vid !== undefined) verticalIds.push(vid)
        }
        verticalIds.sort((a, b) => vertices[a]!.pos[1] - vertices[b]!.pos[1])
        for (let k = 0; k < verticalIds.length - 1; k++) {
          const vLow = verticalIds[k]!
          const vHigh = verticalIds[k + 1]!
          const pLow = vertices[vLow]!.pos
          const pHigh = vertices[vHigh]!.pos
          if (
            !segmentIntersectsAnyOpening(pLow, pHigh, openingPrisms, openingPad) &&
            isRoofSegmentClear(pLow, pHigh)
          ) {
            addUndirectedEdge(vLow, vHigh, {
              isWallEdge: true,
              isVerticalTransition: true,
              wallId: wall.id,
              baseCostWeight: COST_WALL_VERTICAL,
            })
          }
        }
      }

      stations.push({
        t,
        x,
        z,
        topPlateY,
        pierMaxY,
        isRiserPier,
        bandVertexIds,
      })
    }

    wallRiserPiers.set(wall.id, piers)
    wallStations.push(stations)

    // Emit horizontal wall edges along each band ONLY when zero opening prisms are intersected
    for (const band of WALL_BANDS) {
      let prevVid: number | null = null
      for (let si = 0; si < stations.length; si++) {
        const curVid = stations[si]!.bandVertexIds[band] ?? null
        if (curVid === null) {
          // Break horizontal continuity across a station blocked by an opening
          prevVid = null
          continue
        }
        if (prevVid !== null && prevVid !== curVid) {
          const pa = vertices[prevVid]!.pos
          const pb = vertices[curVid]!.pos
          if (
            !segmentIntersectsAnyOpening(pa, pb, openingPrisms, openingPad) &&
            isRoofSegmentClear(pa, pb)
          ) {
            addUndirectedEdge(prevVid, curVid, {
              isWallEdge: true,
              isVerticalTransition: false,
              wallId: wall.id,
              baseCostWeight: COST_WALL_HORIZONTAL,
              bandOverride: band,
            })
          }
        }
        prevVid = curVid
      }
    }
  }

  // Bridge slightly gapped cross-wall junctions within WALL_JUNCTION_SNAP_M (0.10 < dist <= 0.25 m)
  for (const band of WALL_BANDS) {
    const ids = wallBandVertexIds[band]
    for (let i = 0; i < ids.length; i++) {
      const uid = ids[i]!
      const vu = vertices[uid]!
      for (let j = i + 1; j < ids.length; j++) {
        const vid = ids[j]!
        const vv = vertices[vid]!
        if (vu.wallId === vv.wallId) continue
        if (Math.abs(vu.pos[1] - vv.pos[1]) > 0.08) continue
        const d = Math.hypot(vu.pos[0] - vv.pos[0], vu.pos[2] - vv.pos[2])
        if (d > WALL_VERTEX_SHARE_EPS_M && d <= WALL_JUNCTION_SNAP_M) {
          if (
            !segmentIntersectsAnyOpening(vu.pos, vv.pos, openingPrisms, openingPad) &&
            isRoofSegmentClear(vu.pos, vv.pos)
          ) {
            addUndirectedEdge(uid, vid, {
              isWallEdge: true,
              isVerticalTransition: false,
              baseCostWeight: COST_WALL_HORIZONTAL,
              bandOverride: band,
            })
          }
        }
      }
    }
  }

  // ─── Layer 2 & 3: Conditioned Overhead Plenum, Attic, and Sub-Floor Layers ─

  const bounds = footprint.bounds
  const num2DLayers = 1 + (atticY !== null ? 1 : 0) + (subFloorY !== null ? 1 : 0)
  const remainingVertexBudget = Math.max(90, MAX_TOTAL_VERTICES_TARGET - vertices.length)
  const maxVertsPerLayer = Math.max(30, Math.floor(remainingVertexBudget / num2DLayers))
  const maxGridCellsPerLayer = Math.max(20, Math.floor(maxVertsPerLayer * 0.78))

  const effectiveGridStepM = bounds
    ? adaptGridStep(
        bounds.maxX - bounds.minX,
        bounds.maxZ - bounds.minZ,
        requestedGridStepM,
        maxGridCellsPerLayer,
      )
    : requestedGridStepM

  const layerSegmentOpts: FootprintSegmentOptions = {
    ...fpSegmentOpts,
    stepM: Math.max(0.35, Math.min(0.65, effectiveGridStepM * 0.25)),
  }

  // Memoize 2D XZ footprint queries across horizontal layers (overhead-plenum, attic, sub-floor)
  const fpCoordKey = (x: number, z: number): string => `${Math.round(x * 1000)}:${Math.round(z * 1000)}`
  const fpStrictPointCache = new Map<string, boolean>()
  const isFootprintStrictPointInside = (x: number, z: number): boolean => {
    const k = fpCoordKey(x, z)
    const cached = fpStrictPointCache.get(k)
    if (cached !== undefined) return cached
    const res = footprint.isPointInside(x, z, fpStrictPointOpts)
    fpStrictPointCache.set(k, res)
    return res
  }
  const fpLayerSegCache = new Map<string, boolean>()
  const isFootprintLayerSegInside = (a: Vec3, b: Vec3): boolean => {
    const ka = fpCoordKey(a[0], a[2])
    const kb = fpCoordKey(b[0], b[2])
    const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`
    const cached = fpLayerSegCache.get(k)
    if (cached !== undefined) return cached
    const res = footprint.isSegmentInside(a, b, layerSegmentOpts)
    fpLayerSegCache.set(k, res)
    return res
  }

  // Pre-sort rooms deterministically for centroid seeding
  const sortedRooms = [...footprint.roomPolygons].sort((a, b) => a.id.localeCompare(b.id))

  // Pre-compute and spatially deduplicate interior projection targets for wall riser piers
  const seedDedupeRadius = Math.max(0.6, effectiveGridStepM * 0.65)
  const pierInteriorSeeds: Array<{ readonly x: number; readonly z: number }> = []
  const pushPierSeed = (x: number, z: number): void => {
    for (let i = 0; i < pierInteriorSeeds.length; i++) {
      const prev = pierInteriorSeeds[i]!
      if (Math.hypot(prev.x - x, prev.z - z) <= seedDedupeRadius) return
    }
    pierInteriorSeeds.push({ x, z })
  }

  for (let wi = 0; wi < walls.length; wi++) {
    const wall = walls[wi]!
    const piers = wallRiserPiers.get(wall.id) ?? []
    const inset = Math.max(0.12, wall.thicknessM / 2 + 0.1)
    for (let pi = 0; pi < piers.length; pi++) {
      const pier = piers[pi]!
      const posX = round3(pier.x + wall.nx * inset)
      const posZ = round3(pier.z + wall.nz * inset)
      const negX = round3(pier.x - wall.nx * inset)
      const negZ = round3(pier.z - wall.nz * inset)
      const posIn = isFootprintStrictPointInside(posX, posZ)
      const negIn = isFootprintStrictPointInside(negX, negZ)
      if (posIn && negIn) {
        // Interior partition wall — prefer pier centerline when strictly inside
        if (isFootprintStrictPointInside(pier.x, pier.z)) {
          pushPierSeed(pier.x, pier.z)
        } else {
          pushPierSeed(posX, posZ)
        }
      } else if (posIn) {
        pushPierSeed(posX, posZ)
      } else if (negIn) {
        pushPierSeed(negX, negZ)
      } else if (footprint.isPointInside(pier.x, pier.z, fpPointOpts)) {
        pushPierSeed(pier.x, pier.z)
      }
    }
  }

  // Precompute shared 2D XZ grid footprint & roof envelope tables ONCE across all horizontal layers
  const gridSpanX = bounds ? bounds.maxX - bounds.minX : 0
  const gridSpanZ = bounds ? bounds.maxZ - bounds.minZ : 0
  const gridCols = bounds ? Math.max(1, Math.floor(gridSpanX / effectiveGridStepM)) : 0
  const gridRows = bounds ? Math.max(1, Math.floor(gridSpanZ / effectiveGridStepM)) : 0
  const gridStepX = gridCols > 0 ? gridSpanX / gridCols : 0
  const gridStepZ = gridRows > 0 ? gridSpanZ / gridRows : 0

  const gridX: number[] = []
  const gridZ: number[] = []
  const gridInside: Uint8Array[] = []
  const gridRoofEnvY: Float64Array[] = []
  const gridRoofOnSingleSeg: Uint8Array[] = []
  const gridEdgeEastInside: Uint8Array[] = []
  const gridEdgeSouthInside: Uint8Array[] = []

  if (bounds && gridCols > 0 && gridRows > 0) {
    for (let ix = 0; ix < gridCols; ix++) {
      gridX.push(round3(bounds.minX + (ix + 0.5) * gridStepX))
    }
    for (let iz = 0; iz < gridRows; iz++) {
      gridZ.push(round3(bounds.minZ + (iz + 0.5) * gridStepZ))
    }
    for (let ix = 0; ix < gridCols; ix++) {
      const x = gridX[ix]!
      const insideCol = new Uint8Array(gridRows)
      const roofCol = new Float64Array(gridRows)
      const singleSegCol = new Uint8Array(gridRows)
      for (let iz = 0; iz < gridRows; iz++) {
        const z = gridZ[iz]!
        const isIn = isFootprintStrictPointInside(x, z)
        insideCol[iz] = isIn ? 1 : 0
        if (isIn && roofShell.hasRoofAbove) {
          if (singleSegmentRoof) {
            const sy = roofShell.roofSurfaceY(x, z)
            if (sy !== null) {
              roofCol[iz] = sy
              singleSegCol[iz] = 1
            } else {
              roofCol[iz] = roofShell.roofEnvelopeY(x, z)
            }
          } else {
            roofCol[iz] = roofShell.roofEnvelopeY(x, z)
            if (roofShell.isFlatRoof && roofShell.segments.length === 0) singleSegCol[iz] = 1
          }
        } else {
          roofCol[iz] = Number.POSITIVE_INFINITY
        }
      }
      gridInside.push(insideCol)
      gridRoofEnvY.push(roofCol)
      gridRoofOnSingleSeg.push(singleSegCol)
      gridEdgeEastInside.push(new Uint8Array(gridRows))
      gridEdgeSouthInside.push(new Uint8Array(gridRows))
    }

    for (let ix = 0; ix < gridCols; ix++) {
      const x = gridX[ix]!
      for (let iz = 0; iz < gridRows; iz++) {
        if (!gridInside[ix]![iz]) continue
        const z = gridZ[iz]!
        if (ix + 1 < gridCols && gridInside[ix + 1]![iz]) {
          if (isFootprintLayerSegInside([x, 0, z], [gridX[ix + 1]!, 0, z])) {
            gridEdgeEastInside[ix]![iz] = 1
          }
        }
        if (iz + 1 < gridRows && gridInside[ix]![iz + 1]) {
          if (isFootprintLayerSegInside([x, 0, z], [x, 0, gridZ[iz + 1]!])) {
            gridEdgeSouthInside[ix]![iz] = 1
          }
        }
      }
    }
  }

  const buildHorizontalLayer = (
    band: CavityBand,
    layerY: number,
    checkRoof: boolean,
    allowDiagonals: boolean,
    baseCostWeight: number,
  ): LayerBuildResult => {
    const layerIds: number[] = []
    if (!bounds || gridCols === 0 || gridRows === 0) return { vertexIds: layerIds }

    const layerOpeningPrisms =
      band === 'under-slab' || band === 'crawlspace'
        ? []
        : openingPrisms.filter(
            (p) => layerY + halfY >= p.yMin - 1e-6 && layerY - halfY <= p.yMax + 1e-6,
          )
    const hasLayerOpenings = layerOpeningPrisms.length > 0
    const checkFramingEnvelopes = band === 'overhead-plenum' || band === 'attic'

    const isPointLegal = (x: number, z: number): boolean => {
      if (!isFootprintStrictPointInside(x, z)) return false
      if (checkRoof && !isRoofPointClear(x, layerY, z)) return false
      if (hasLayerOpenings && pointIntersectsAnyOpening(x, layerY, z, layerOpeningPrisms, openingPad)) {
        return false
      }
      if (checkFramingEnvelopes) {
        if (
          vaultedCeilings &&
          vaultedCeilings.some((v) => isPointInVaultedCeilingVolume(x, layerY, z, v, halfY))
        ) {
          return false
        }
        if (isPointInCeilingJoistPlane(x, layerY, z)) return false
      }
      return true
    }

    const isEdgeLegal = (a: Vec3, b: Vec3): boolean => {
      if (!isFootprintLayerSegInside(a, b)) return false
      if (checkRoof && !isRoofSegmentClear(a, b)) return false
      if (hasLayerOpenings && segmentIntersectsAnyOpening(a, b, layerOpeningPrisms, openingPad)) {
        return false
      }
      if (checkFramingEnvelopes) {
        const seg = [a, b] as const
        if (!pathClearOfVaultedCeilings(seg, vaultedCeilings, halfY)) return false
        if (!pathClearOfCeilingJoists(seg, joistPlanes, halfY, halfXZ, vaultedPolygons)) return false
      }
      return true
    }

    const gridIds: number[][] = Array.from({ length: gridCols }, () => new Array<number>(gridRows).fill(-1))

    for (let ix = 0; ix < gridCols; ix++) {
      const x = gridX[ix]!
      const insideCol = gridInside[ix]!
      const roofCol = gridRoofEnvY[ix]!
      for (let iz = 0; iz < gridRows; iz++) {
        if (!insideCol[iz]) continue
        const roofY = roofCol[iz]!
        if (checkRoof && roofShell.hasRoofAbove && layerY + roofTopOffset > roofY + 1e-6) continue
        const z = gridZ[iz]!
        if (hasLayerOpenings && pointIntersectsAnyOpening(x, layerY, z, layerOpeningPrisms, openingPad)) {
          continue
        }
        if (checkFramingEnvelopes) {
          if (
            vaultedCeilings &&
            vaultedCeilings.some((v) => isPointInVaultedCeilingVolume(x, layerY, z, v, halfY))
          ) {
            continue
          }
          if (isPointInCeilingJoistPlane(x, layerY, z)) continue
        }
        const defaultMaxClearY = layerY < 0 ? floor3(-halfY) : round3(levelH)
        const maxClearY =
          checkRoof && roofShell.hasRoofAbove ? floor3(roofY - roofTopOffset) : defaultMaxClearY
        const id = addVertex({
          pos: [x, layerY, z],
          band,
          maxClearY,
        })
        gridIds[ix]![iz] = id
        layerIds.push(id)
      }
    }

    // Connect pre-validated orthogonal neighbors (+X, +Z) and optional attic diagonals
    for (let ix = 0; ix < gridCols; ix++) {
      for (let iz = 0; iz < gridRows; iz++) {
        const uid = gridIds[ix]![iz]!
        if (uid === -1) continue
        const pa = vertices[uid]!.pos
        const uRoofFast = !checkRoof || !roofShell.hasRoofAbove || gridRoofOnSingleSeg[ix]![iz] === 1

        if (ix + 1 < gridCols && gridEdgeEastInside[ix]![iz]) {
          const vid = gridIds[ix + 1]![iz]!
          if (
            vid !== -1 &&
            ((uRoofFast && gridRoofOnSingleSeg[ix + 1]![iz] === 1) ||
              !checkRoof ||
              isRoofSegmentClear(pa, vertices[vid]!.pos)) &&
            (!hasLayerOpenings ||
              !segmentIntersectsAnyOpening(pa, vertices[vid]!.pos, layerOpeningPrisms, openingPad)) &&
            (!checkFramingEnvelopes ||
              (pathClearOfVaultedCeilings([pa, vertices[vid]!.pos], vaultedCeilings, halfY) &&
                pathClearOfCeilingJoists([pa, vertices[vid]!.pos], joistPlanes, halfY, halfXZ, vaultedPolygons)))
          ) {
            addUndirectedEdge(uid, vid, {
              isWallEdge: false,
              isVerticalTransition: false,
              baseCostWeight,
              bandOverride: band,
            })
          }
        }

        if (iz + 1 < gridRows && gridEdgeSouthInside[ix]![iz]) {
          const vid = gridIds[ix]![iz + 1]!
          if (
            vid !== -1 &&
            ((uRoofFast && gridRoofOnSingleSeg[ix]![iz + 1] === 1) ||
              !checkRoof ||
              isRoofSegmentClear(pa, vertices[vid]!.pos)) &&
            (!hasLayerOpenings ||
              !segmentIntersectsAnyOpening(pa, vertices[vid]!.pos, layerOpeningPrisms, openingPad)) &&
            (!checkFramingEnvelopes ||
              (pathClearOfVaultedCeilings([pa, vertices[vid]!.pos], vaultedCeilings, halfY) &&
                pathClearOfCeilingJoists([pa, vertices[vid]!.pos], joistPlanes, halfY, halfXZ, vaultedPolygons)))
          ) {
            addUndirectedEdge(uid, vid, {
              isWallEdge: false,
              isVerticalTransition: false,
              baseCostWeight,
              bandOverride: band,
            })
          }
        }

        if (allowDiagonals && ix + 1 < gridCols) {
          for (const dz of [1, -1] as const) {
            const nz = iz + dz
            if (nz < 0 || nz >= gridRows) continue
            const vid = gridIds[ix + 1]![nz]!
            if (vid === -1) continue
            const pb = vertices[vid]!.pos
            if (!isFootprintLayerSegInside(pa, pb)) continue
            if (hasLayerOpenings && segmentIntersectsAnyOpening(pa, pb, layerOpeningPrisms, openingPad)) {
              continue
            }
            if (
              checkFramingEnvelopes &&
              (!pathClearOfVaultedCeilings([pa, pb], vaultedCeilings, halfY) ||
                !pathClearOfCeilingJoists([pa, pb], joistPlanes, halfY, halfXZ, vaultedPolygons))
            ) {
              continue
            }
            if (
              (uRoofFast && gridRoofOnSingleSeg[ix + 1]![nz] === 1) ||
              !checkRoof ||
              isRoofSegmentClear(pa, pb)
            ) {
              addUndirectedEdge(uid, vid, {
                isWallEdge: false,
                isVerticalTransition: false,
                baseCostWeight,
                bandOverride: band,
              })
            }
          }
        }
      }
    }

    // Add extra interior seeds (attic ridge centers + room centroids + sparse pier projections)
    const extraSeeds: Array<{ readonly x: number; readonly z: number }> = []
    if (band === 'attic') {
      for (let si = 0; si < roofShell.segments.length; si++) {
        const seg = roofShell.segments[si]!
        extraSeeds.push({ x: round3(seg.cx), z: round3(seg.cz) })
        const halfRidge = seg.effWidth * 0.25
        if (halfRidge >= 0.4) {
          extraSeeds.push({
            x: round3(seg.cx + halfRidge * seg.effCos),
            z: round3(seg.cz - halfRidge * seg.effSin),
          })
          extraSeeds.push({
            x: round3(seg.cx - halfRidge * seg.effCos),
            z: round3(seg.cz + halfRidge * seg.effSin),
          })
        }
      }
    }
    for (let ri = 0; ri < sortedRooms.length; ri++) {
      const room = sortedRooms[ri]!
      extraSeeds.push({ x: round3(room.centroid[0]), z: round3(room.centroid[1]) })
    }
    for (let pi = 0; pi < pierInteriorSeeds.length; pi++) {
      extraSeeds.push(pierInteriorSeeds[pi]!)
    }

    const dedupeRadiusSq = seedDedupeRadius * seedDedupeRadius
    const primaryConnectRadius = Math.max(2.6, effectiveGridStepM * 1.85)
    const fallbackConnectRadius = Math.max(4.5, effectiveGridStepM * 2.8)
    const fallbackConnectRadiusSq = fallbackConnectRadius * fallbackConnectRadius

    // O(1) lookup map for reusing axis-aligned corner vertices (`BUG-K23-12`)
    const coordKey = (x: number, z: number): string => `${Math.round(x * 1000)}:${Math.round(z * 1000)}`
    const layerCoordMap = new Map<string, number>()
    for (let li = 0; li < layerIds.length; li++) {
      const lid = layerIds[li]!
      const lv = vertices[lid]!
      layerCoordMap.set(coordKey(lv.pos[0], lv.pos[2]), lid)
    }

    const findOrCreateCornerVertex = (cx: number, cz: number, allowCreate: boolean): number => {
      const key = coordKey(cx, cz)
      const existing = layerCoordMap.get(key)
      if (existing !== undefined) return existing
      if (!allowCreate) return -1
      const defaultCornerMaxClearY = layerY < 0 ? floor3(-halfY) : round3(levelH)
      const cornerMaxClearY =
        checkRoof && roofShell.hasRoofAbove
          ? floor3(roofShell.roofEnvelopeY(cx, cz) - roofTopOffset)
          : defaultCornerMaxClearY
      const cid = addVertex({
        pos: [cx, layerY, cz],
        band,
        maxClearY: cornerMaxClearY,
      })
      layerIds.push(cid)
      layerCoordMap.set(key, cid)
      return cid
    }

    const maxSeedConnections = allowDiagonals ? 3 : 2

    for (let si = 0; si < extraSeeds.length; si++) {
      if (layerIds.length >= maxVertsPerLayer) break
      const seed = extraSeeds[si]!
      if (!isPointLegal(seed.x, seed.z)) continue

      const seedPos: Vec3 = [seed.x, layerY, seed.z]

      // Skip if an existing legally reachable vertex on this layer is already nearby
      let tooClose = false
      for (let li = 0; li < layerIds.length; li++) {
        const ev = vertices[layerIds[li]!]!
        const dx = ev.pos[0] - seed.x
        const dz = ev.pos[2] - seed.z
        if (dx * dx + dz * dz <= dedupeRadiusSq) {
          if (isEdgeLegal(seedPos, ev.pos)) {
            tooClose = true
            break
          }
        }
      }
      if (tooClose) continue

      const defaultSeedMaxClearY = layerY < 0 ? floor3(-halfY) : round3(levelH)
      const maxClearY =
        checkRoof && roofShell.hasRoofAbove
          ? floor3(roofShell.roofEnvelopeY(seed.x, seed.z) - roofTopOffset)
          : defaultSeedMaxClearY
      const newId = addVertex({
        pos: seedPos,
        band,
        maxClearY,
      })
      layerCoordMap.set(coordKey(seed.x, seed.z), newId)

      // Connect to nearest legal vertices on this layer
      const candidates: Array<{ id: number; distSq: number }> = []
      for (let li = 0; li < layerIds.length; li++) {
        const otherId = layerIds[li]!
        const ov = vertices[otherId]!
        const dx = ov.pos[0] - seed.x
        const dz = ov.pos[2] - seed.z
        const dSq = dx * dx + dz * dz
        if (dSq <= fallbackConnectRadiusSq && dSq > 1e-8) {
          candidates.push({ id: otherId, distSq: dSq })
        }
      }
      candidates.sort((a, b) => a.distSq - b.distSq || a.id - b.id)

      const primaryConnectRadiusSq = primaryConnectRadius * primaryConnectRadius
      let connected = 0
      for (let ci = 0; ci < candidates.length && connected < maxSeedConnections; ci++) {
        const cand = candidates[ci]!
        if (cand.distSq > primaryConnectRadiusSq && connected > 0) break
        const targetPos = vertices[cand.id]!.pos
        const isAxisAligned =
          Math.abs(seed.x - targetPos[0]) < 1e-3 || Math.abs(seed.z - targetPos[2]) < 1e-3
        if (allowDiagonals || isAxisAligned) {
          if (isEdgeLegal(seedPos, targetPos)) {
            addUndirectedEdge(newId, cand.id, {
              isWallEdge: false,
              isVerticalTransition: false,
              baseCostWeight,
              bandOverride: band,
            })
            connected += 1
          }
        } else {
          // Strict orthogonal L-bend connection via an axis-aligned corner vertex (`BUG-K23-12`)
          const corners: readonly Vec3[] = [
            [seed.x, layerY, targetPos[2]],
            [targetPos[0], layerY, seed.z],
          ]
          for (let ki = 0; ki < corners.length; ki++) {
            const cornerPos = corners[ki]!
            if (!isPointLegal(cornerPos[0], cornerPos[2])) continue
            if (!isEdgeLegal(seedPos, cornerPos) || !isEdgeLegal(cornerPos, targetPos)) continue
            const cornerId = findOrCreateCornerVertex(
              cornerPos[0],
              cornerPos[2],
              layerIds.length < maxVertsPerLayer || connected === 0,
            )
            if (cornerId === -1) continue
            const e1 = addUndirectedEdge(newId, cornerId, {
              isWallEdge: false,
              isVerticalTransition: false,
              baseCostWeight,
              bandOverride: band,
            })
            const e2 = addUndirectedEdge(cornerId, cand.id, {
              isWallEdge: false,
              isVerticalTransition: false,
              baseCostWeight,
              bandOverride: band,
            })
            if (e1 || e2) {
              connected += 1
              break
            }
          }
        }
      }

      layerIds.push(newId)
    }

    return { vertexIds: layerIds }
  }

  const plenumLayer =
    ceilingPlenumY > 0.1
      ? buildHorizontalLayer(
          'overhead-plenum',
          ceilingPlenumY,
          true,
          false,
          COST_OVERHEAD_PLENUM,
        )
      : { vertexIds: [] }

  const atticLayer =
    atticY !== null
      ? buildHorizontalLayer('attic', atticY, true, true, COST_ATTIC)
      : { vertexIds: [] }

  const subFloorLayer =
    subFloorY !== null
      ? buildHorizontalLayer(subFloorBand, subFloorY, false, false, COST_SUB_FLOOR)
      : { vertexIds: [] }

  // ─── Inter-Layer Connections ──────────────────────────────────────────────

  const connectToNearestInLayer = (
    srcId: number,
    targetLayerIds: readonly number[],
    maxRadiusM: number,
    checkRoof: boolean,
    checkOpenings: boolean,
    preferOrthogonal = false,
  ): boolean => {
    if (targetLayerIds.length === 0) return false
    const srcPos = vertices[srcId]!.pos
    const maxRadiusSq = maxRadiusM * maxRadiusM

    const candidates: Array<{ id: number; distSq: number }> = []
    for (let i = 0; i < targetLayerIds.length; i++) {
      const tid = targetLayerIds[i]!
      const tp = vertices[tid]!.pos
      const dx = tp[0] - srcPos[0]
      const dz = tp[2] - srcPos[2]
      const dSq = dx * dx + dz * dz
      if (dSq <= maxRadiusSq) {
        candidates.push({ id: tid, distSq: dSq })
      }
    }
    candidates.sort((a, b) => a.distSq - b.distSq || a.id - b.id)

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i]!
      const tid = cand.id
      const targetVertex = vertices[tid]!
      const targetPos = targetVertex.pos
      const dx = Math.abs(targetPos[0] - srcPos[0])
      const dy = Math.abs(targetPos[1] - srcPos[1])
      const dz = Math.abs(targetPos[2] - srcPos[2])
      const horizDist = Math.hypot(dx, dz)

      // When connecting into an orthogonal layer (`overhead-plenum`, `under-slab`, `crawlspace`)
      // across horizontal axes (with or without vertical offset), decompose via a plumb vertical
      // landing vertex and/or an axis-aligned corner when vertex budget permits, so orthogonal
      // routes avoid skewed 2D/3D diagonals by construction. Near-plumb offsets (<= 2 mm) connect directly.
      if (preferOrthogonal && horizDist > 0.002) {
        const isAxisAligned = dx <= 1e-3 || dz <= 1e-3
        if (dy <= 1e-3) {
          if (isAxisAligned) {
            const directOk =
              isFootprintLayerSegInside(srcPos, targetPos) &&
              (!checkRoof || isRoofSegmentClear(srcPos, targetPos)) &&
              (!checkOpenings || !segmentIntersectsAnyOpening(srcPos, targetPos, openingPrisms, openingPad))
            if (directOk) {
              addUndirectedEdge(srcId, tid, {
                isWallEdge: false,
                isVerticalTransition: false,
                baseCostWeight: COST_LAYER_TRANSITION,
                bandOverride: targetVertex.band,
              })
              return true
            }
          } else if (vertices.length + 1 <= MAX_TOTAL_VERTICES_TARGET) {
            const corners: readonly Vec3[] = [
              [srcPos[0], targetPos[1], targetPos[2]],
              [targetPos[0], targetPos[1], srcPos[2]],
            ]
            for (let ki = 0; ki < corners.length; ki++) {
              const cornerPos = corners[ki]!
              const seg1Ok =
                isFootprintLayerSegInside(srcPos, cornerPos) &&
                (!checkRoof || isRoofSegmentClear(srcPos, cornerPos)) &&
                (!checkOpenings || !segmentIntersectsAnyOpening(srcPos, cornerPos, openingPrisms, openingPad))
              if (!seg1Ok) continue
              const seg2Ok =
                isFootprintLayerSegInside(cornerPos, targetPos) &&
                (!checkRoof || isRoofSegmentClear(cornerPos, targetPos)) &&
                (!checkOpenings || !segmentIntersectsAnyOpening(cornerPos, targetPos, openingPrisms, openingPad))
              if (!seg2Ok) continue
              const cornerMaxClearY =
                targetPos[1] < 0
                  ? floor3(-halfY)
                  : checkRoof && roofShell.hasRoofAbove
                    ? floor3(roofShell.roofEnvelopeY(cornerPos[0], cornerPos[2]) - roofTopOffset)
                    : round3(levelH)
              const cornerId = addVertex({
                pos: cornerPos,
                band: targetVertex.band,
                maxClearY: cornerMaxClearY,
              })
              addUndirectedEdge(srcId, cornerId, {
                isWallEdge: false,
                isVerticalTransition: false,
                baseCostWeight: COST_LAYER_TRANSITION,
                bandOverride: targetVertex.band,
              })
              addUndirectedEdge(cornerId, tid, {
                isWallEdge: false,
                isVerticalTransition: false,
                baseCostWeight: COST_LAYER_TRANSITION,
                bandOverride: targetVertex.band,
              })
              return true
            }
          }
        } else if (vertices.length + (isAxisAligned ? 1 : 2) <= MAX_TOTAL_VERTICES_TARGET) {
          const plumbPos: Vec3 = [srcPos[0], targetPos[1], srcPos[2]]
          const plumbOk =
            footprint.isPointInside(plumbPos[0], plumbPos[2], fpPointOpts) &&
            (!checkRoof || isRoofSegmentClear(srcPos, plumbPos)) &&
            (!checkOpenings || !segmentIntersectsAnyOpening(srcPos, plumbPos, openingPrisms, openingPad))

          if (plumbOk) {
            if (isAxisAligned) {
              const legOk =
                isFootprintLayerSegInside(plumbPos, targetPos) &&
                (!checkRoof || isRoofSegmentClear(plumbPos, targetPos)) &&
                (!checkOpenings || !segmentIntersectsAnyOpening(plumbPos, targetPos, openingPrisms, openingPad))
              if (legOk) {
                const plumbMaxClearY =
                  targetPos[1] < 0
                    ? floor3(-halfY)
                    : checkRoof && roofShell.hasRoofAbove
                      ? floor3(roofShell.roofEnvelopeY(plumbPos[0], plumbPos[2]) - roofTopOffset)
                      : round3(levelH)
                const plumbId = addVertex({
                  pos: plumbPos,
                  band: targetVertex.band,
                  maxClearY: plumbMaxClearY,
                })
                addUndirectedEdge(srcId, plumbId, {
                  isWallEdge: false,
                  isVerticalTransition: true,
                  baseCostWeight: COST_LAYER_TRANSITION,
                })
                addUndirectedEdge(plumbId, tid, {
                  isWallEdge: false,
                  isVerticalTransition: false,
                  baseCostWeight: COST_LAYER_TRANSITION,
                  bandOverride: targetVertex.band,
                })
                return true
              }
            } else {
              const corners: readonly Vec3[] = [
                [plumbPos[0], targetPos[1], targetPos[2]],
                [targetPos[0], targetPos[1], plumbPos[2]],
              ]
              for (let ki = 0; ki < corners.length; ki++) {
                const cornerPos = corners[ki]!
                const seg1Ok =
                  isFootprintLayerSegInside(plumbPos, cornerPos) &&
                  (!checkRoof || isRoofSegmentClear(plumbPos, cornerPos)) &&
                  (!checkOpenings || !segmentIntersectsAnyOpening(plumbPos, cornerPos, openingPrisms, openingPad))
                if (!seg1Ok) continue
                const seg2Ok =
                  isFootprintLayerSegInside(cornerPos, targetPos) &&
                  (!checkRoof || isRoofSegmentClear(cornerPos, targetPos)) &&
                  (!checkOpenings || !segmentIntersectsAnyOpening(cornerPos, targetPos, openingPrisms, openingPad))
                if (!seg2Ok) continue
                const plumbMaxClearY =
                  targetPos[1] < 0
                    ? floor3(-halfY)
                    : checkRoof && roofShell.hasRoofAbove
                      ? floor3(roofShell.roofEnvelopeY(plumbPos[0], plumbPos[2]) - roofTopOffset)
                      : round3(levelH)
                const cornerMaxClearY =
                  targetPos[1] < 0
                    ? floor3(-halfY)
                    : checkRoof && roofShell.hasRoofAbove
                      ? floor3(roofShell.roofEnvelopeY(cornerPos[0], cornerPos[2]) - roofTopOffset)
                      : round3(levelH)
                const plumbId = addVertex({
                  pos: plumbPos,
                  band: targetVertex.band,
                  maxClearY: plumbMaxClearY,
                })
                const cornerId = addVertex({
                  pos: cornerPos,
                  band: targetVertex.band,
                  maxClearY: cornerMaxClearY,
                })
                addUndirectedEdge(srcId, plumbId, {
                  isWallEdge: false,
                  isVerticalTransition: true,
                  baseCostWeight: COST_LAYER_TRANSITION,
                })
                addUndirectedEdge(plumbId, cornerId, {
                  isWallEdge: false,
                  isVerticalTransition: false,
                  baseCostWeight: COST_LAYER_TRANSITION,
                  bandOverride: targetVertex.band,
                })
                addUndirectedEdge(cornerId, tid, {
                  isWallEdge: false,
                  isVerticalTransition: false,
                  baseCostWeight: COST_LAYER_TRANSITION,
                  bandOverride: targetVertex.band,
                })
                return true
              }
            }
          }
        }
        // Never silently fall through to a skewed 3D diagonal edge when orthogonal decomposition was requested
        continue
      }

      if (cand.distSq > 1e-8 && !isFootprintLayerSegInside(srcPos, targetPos)) continue
      if (checkRoof && !isRoofSegmentClear(srcPos, targetPos)) continue
      if (checkOpenings && segmentIntersectsAnyOpening(srcPos, targetPos, openingPrisms, openingPad)) {
        continue
      }
      addUndirectedEdge(srcId, tid, {
        isWallEdge: false,
        isVerticalTransition: dy > 1e-3,
        baseCostWeight: COST_LAYER_TRANSITION,
      })
      return true
    }
    return false
  }

  const wallToPlenumRadius = Math.max(3.0, effectiveGridStepM * 2.2)
  const wallToAtticRadius = Math.max(3.6, effectiveGridStepM * 2.5)
  const plenumToAtticRadius = Math.max(2.2, effectiveGridStepM * 1.45)

  // Connect top-plate wall vertices to nearest legal overhead-plenum & attic vertices
  const topPlateIds = wallBandVertexIds['top-plate']
  for (let i = 0; i < topPlateIds.length; i++) {
    const tpId = topPlateIds[i]!
    connectToNearestInLayer(tpId, plenumLayer.vertexIds, wallToPlenumRadius, true, true, true)
    if (atticLayer.vertexIds.length > 0) {
      connectToNearestInLayer(tpId, atticLayer.vertexIds, wallToAtticRadius, true, true, false)
    }
  }

  // Connect attic vertices down to overhead-plenum vertices (crucial under sloped eaves/hips)
  for (let i = 0; i < atticLayer.vertexIds.length; i++) {
    const avId = atticLayer.vertexIds[i]!
    connectToNearestInLayer(avId, plenumLayer.vertexIds, plenumToAtticRadius, true, true, false)
  }

  // Connect solid wall riser piers down to under-slab layer
  if (subFloorLayer.vertexIds.length > 0) {
    const connectedPierRoots = new Set<number>()
    for (let wi = 0; wi < wallStations.length; wi++) {
      const stations = wallStations[wi]!
      for (let si = 0; si < stations.length; si++) {
        const st = stations[si]!
        if (!st.isRiserPier) continue
        const rootId =
          st.bandVertexIds['under-sill'] ??
          st.bandVertexIds['mid-wall'] ??
          st.bandVertexIds['top-plate']
        if (rootId === undefined || connectedPierRoots.has(rootId)) continue
        connectedPierRoots.add(rootId)
        connectToNearestInLayer(rootId, subFloorLayer.vertexIds, wallToPlenumRadius, false, true, true)
      }
    }
  }

  return {
    levelId,
    levelHeightM: levelH,
    vertices,
    adjacency,
    wallRiserPiers,
    bandsPresent,
    ceilingPlenumY,
    atticY,
    subFloorY,
    compiledHalfXZ: halfXZ,
    compiledHalfY: halfY,
    compiledRoofClearanceM: roofClearanceM,
    minBaseWeight,
    ...(frozenOutdoorPolygons !== undefined ? { outdoorPolygons: frozenOutdoorPolygons } : {}),
    ...(frozenInteriorPolygons !== undefined ? { interiorPolygons: frozenInteriorPolygons } : {}),
    ...(vaultedCeilings !== undefined ? { vaultedCeilings } : {}),
    ...(joistPlanes !== undefined ? { joistPlanes } : {}),
  }
}

/**
 * Find the closest legal solid king-stud riser pier on `wallId` to `desiredT` whose
 * safe vertical span covers `[fromY, toY]` without intersecting any door/window prism.
 */
export function findLegalWallRiserPier(
  graph: LegalCavityGraph,
  wallId: string,
  desiredT: number,
  fromY: number,
  toY: number,
): WallRiserPier | null {
  if (!Number.isFinite(desiredT) || !Number.isFinite(fromY) || !Number.isFinite(toY)) return null
  const piers = graph.wallRiserPiers.get(wallId)
  if (!piers || piers.length === 0) return null

  const loY = Math.min(fromY, toY)
  const hiY = Math.max(fromY, toY)
  // Full-height king-stud piers start at bottom plate (0.02 m) and pass cleanly from floor / sub-floor
  const effectiveLoY = loY < RISER_MIN_Y ? RISER_MIN_Y : loY

  let best: WallRiserPier | null = null
  let bestDelta = Number.POSITIVE_INFINITY

  for (let i = 0; i < piers.length; i++) {
    const pier = piers[i]!
    if (pier.minSafeY > effectiveLoY + 1e-4) continue
    if (pier.maxSafeY < hiY - 1e-4) continue
    const delta = Math.abs(pier.t - desiredT)
    if (delta < bestDelta - 1e-6 || (Math.abs(delta - bestDelta) <= 1e-6 && best && pier.t < best.t)) {
      bestDelta = delta
      best = pier
    }
  }

  return best
}
