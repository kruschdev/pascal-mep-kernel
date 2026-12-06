/**
 * Unified Cross-Trade Occupancy, Physical MEP Extents & Exact OBB Clash Engine (`INV-MEP-07`).
 *
 * Single source of truth shared across Structural (IRC), Plumbing (IPC), HVAC (IMC), and Electrical (NEC):
 *   1. Exact physical OD/extents tables for plumbing pipes, electrical conduits, and round/rectangular HVAC ducts
 *   2. Exact Y-oriented prism (`OrientedPrismY`) extractors for beams (2D & 3D), columns, equipment, plenums,
 *      plumbing fixtures, and NEC 110.26(A)/(E) working & dedicated electrical spaces
 *   3. Priority-ordered cross-trade obstacle extraction (`structural (1) < plumbing (2) < hvac (3) < electrical (4)`)
 *   4. Mutable `TradeOccupancyGrid` with swept-segment run reservation (`reserveRun` / `reserveBox` / `unreserve`)
 *      and exact OBB/AABB clash queries (`segmentClashes`, `detectPathClashes`)
 *
 * Pure framework-free TypeScript (`INV-MEP-01`): zero React, Three.js, `@pascal-app/*`, Next, Zod, or `node:*`.
 */

import {
  type Aabb3,
  INCHES_TO_METERS,
  type OrientedPrismY,
  type SceneNodeLike,
  TRADE_PRIORITY_RANK,
  type TradeId,
  type TradePriorityRank,
  type Vec3,
  createOrientedPrismY,
  extractNodeYawRad,
  isVec3,
  segmentIntersectsAabb3,
  segmentIntersectsOrientedPrismY,
} from '../types'
import { belongsToLevel, resolveLevelHeightM } from './levels'

// ─── Physical MEP Extents & Nominal Dimension Parsing ───────────────────────

export type MepRunExtents = {
  readonly halfXZ: number
  readonly halfY: number
}

/** Exact half outer-diameter (meters) lookup for nominal plumbing pipe sizes (copper/PEX/PVC/DWV). */
export const PLUMBING_PIPE_HALF_OD_M: Readonly<Record<string, number>> = {
  '1/2': 0.008,
  '3/4': 0.011,
  '1': 0.015,
  '1-1/4': 0.021,
  '1-1/2': 0.024,
  '2': 0.030,
  '2-1/2': 0.0365,
  '3': 0.044,
  '4': 0.057,
  '6': 0.084,
}

/** Exact half outer-diameter (meters) lookup for civil storm-drain (`SD`) pipes (`4"`..`24"`). */
export const STORM_PIPE_HALF_OD_M: Readonly<Record<string, number>> = {
  '4': 0.057,
  '6': 0.084,
  '8': 0.1095,
  '10': 0.1365,
  '12': 0.162,
  '15': 0.1945,
  '18': 0.2375,
  '24': 0.315,
}

/** Exact half outer-diameter (meters) lookup for nominal electrical conduit trade sizes (EMT/PVC/RMC). */
export const ELECTRICAL_CONDUIT_HALF_OD_M: Readonly<Record<string, number>> = {
  '1/2': 0.011,
  '3/4': 0.013,
  '1': 0.017,
  '1-1/4': 0.021,
  '1-1/2': 0.024,
  '2': 0.030,
  '2-1/2': 0.036,
  '3': 0.044,
  '4': 0.057,
}

const DEFAULT_CLEARANCE_M = 0.05
const STRUCTURAL_CLEARANCE_M = 0.03
const HVAC_EQUIPMENT_CLEARANCE_M = 0.15
const ELECTRICAL_CONDUIT_CLEARANCE_M = 0.03
const ELECTRICAL_SPACE_CLEARANCE_M = 0.02

const DECIMAL_TO_NOMINAL_KEY: Readonly<Record<number, string>> = {
  0.5: '1/2',
  0.75: '3/4',
  1.25: '1-1/4',
  1.5: '1-1/2',
  2.5: '2-1/2',
}

function canonicalizeNumericNominalKey(value: number): string {
  const exact = Object.hasOwn(DECIMAL_TO_NOMINAL_KEY, value)
    ? DECIMAL_TO_NOMINAL_KEY[value]
    : undefined
  if (exact) return exact
  if (Math.abs(value - Math.round(value)) < 1e-6) {
    return String(Math.round(value))
  }
  return String(value)
}

function normalizeNominalInchKey(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return canonicalizeNumericNominalKey(raw)
  }
  if (typeof raw !== 'string') return null
  const stripped = raw.trim().replace(/["'″]+/g, '').trim()
  if (stripped.length === 0) return null
  // Collapse "1 1/2" -> "1-1/2" for canonical table lookup
  const mixedSpaced = /^(\d+)\s+(\d+\/\d+)$/.exec(stripped)
  if (mixedSpaced) return `${mixedSpaced[1]}-${mixedSpaced[2]}`
  const compact = stripped.replace(/\s+/g, '')
  if (compact.length === 0) return null
  if (/^\d+(?:\.\d+)?$/.test(compact)) {
    const parsed = Number(compact)
    if (Number.isFinite(parsed) && parsed > 0) {
      return canonicalizeNumericNominalKey(parsed)
    }
  }
  return compact
}

/**
 * Parse a nominal imperial inch value from a number or string
 * (supports integers, decimals, fractions like `"3/4"`, mixed fractions like `"1-1/2"` or `"1 1/2"`,
 * and trailing quote marks like `'2"'`). Returns `null` if invalid or non-positive.
 */
export function parseNominalInches(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null
  }
  const key = normalizeNominalInchKey(raw)
  if (!key) return null

  const mixed = /^(\d+)-(\d+)\/(\d+)$/.exec(key)
  if (mixed) {
    const den = Number(mixed[3])
    if (den > 0) {
      const val = Number(mixed[1]) + Number(mixed[2]) / den
      return Number.isFinite(val) && val > 0 ? val : null
    }
    return null
  }

  const frac = /^(\d+)\/(\d+)$/.exec(key)
  if (frac) {
    const den = Number(frac[2])
    if (den > 0) {
      const val = Number(frac[1]) / den
      return Number.isFinite(val) && val > 0 ? val : null
    }
    return null
  }

  const num = Number(key)
  return Number.isFinite(num) && num > 0 ? num : null
}

function positiveFinite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

/**
 * Resolve real physical half-extents (`halfXZ`, `halfY` in meters) for HVAC ducts/linesets,
 * plumbing pipes, and electrical conduits so cross-trade clash detection catches large ducts
 * (e.g. `14"x8"`) and `3"`/`4"` DWV stacks without over-inflating `1/2"` PEX or EMT.
 */
export function resolveMepRunExtents(run: SceneNodeLike): MepRunExtents {
  const t = run.type

  if (t === 'lineset') {
    const diaIn = parseNominalInches(run.diameter) ?? 1.5
    const r = Math.max(0.025, (diaIn * INCHES_TO_METERS) / 2)
    return { halfXZ: r, halfY: r }
  }

  if (t === 'hvac:duct-run' || t === 'duct-segment') {
    const shape = typeof run.shape === 'string' ? run.shape : 'round'
    if (shape === 'rectangular') {
      const widthIn = parseNominalInches(run.width) ?? (t === 'duct-segment' ? 14 : 10)
      const heightIn = parseNominalInches(run.height) ?? 8
      return {
        halfXZ: Math.max(0.025, (widthIn * INCHES_TO_METERS) / 2),
        halfY: Math.max(0.025, (heightIn * INCHES_TO_METERS) / 2),
      }
    }
    const diaIn =
      parseNominalInches(run.diameter) ??
      parseNominalInches(run.width) ??
      (t === 'duct-segment' ? 8 : 6)
    const r = Math.max(0.015, (diaIn * INCHES_TO_METERS) / 2)
    return { halfXZ: r, halfY: r }
  }

  if (t === 'plumbing:pipe-run' || t === 'pipe-segment' || t === 'liquid-line') {
    const rawSize = run.nominalSize ?? run.diameter
    const key = normalizeNominalInchKey(rawSize)
    if (key) {
      if (run.system === 'storm-drain' && Object.hasOwn(STORM_PIPE_HALF_OD_M, key)) {
        const sdHalf = STORM_PIPE_HALF_OD_M[key]!
        return { halfXZ: sdHalf, halfY: sdHalf }
      }
      const exact = Object.hasOwn(PLUMBING_PIPE_HALF_OD_M, key)
        ? PLUMBING_PIPE_HALF_OD_M[key]
        : undefined
      if (exact !== undefined) {
        return { halfXZ: exact, halfY: exact }
      }
      const inches = parseNominalInches(key)
      if (inches !== null) {
        const r = Math.max(0.008, (inches * 1.12 * INCHES_TO_METERS) / 2)
        return { halfXZ: r, halfY: r }
      }
    }
    if (t === 'liquid-line') {
      const r = PLUMBING_PIPE_HALF_OD_M['3/4']!
      return { halfXZ: r, halfY: r }
    }
    return { halfXZ: 0.025, halfY: 0.025 }
  }

  if (t === 'electrical:conduit-run') {
    const rawSize = run.tradeSize ?? run.nominalSize ?? run.diameter
    const key = normalizeNominalInchKey(rawSize)
    if (key) {
      const exact = Object.hasOwn(ELECTRICAL_CONDUIT_HALF_OD_M, key)
        ? ELECTRICAL_CONDUIT_HALF_OD_M[key]
        : undefined
      if (exact !== undefined) {
        return { halfXZ: exact, halfY: exact }
      }
      const inches = parseNominalInches(key)
      if (inches !== null) {
        const r = Math.max(0.011, (inches * 1.12 * INCHES_TO_METERS) / 2)
        return { halfXZ: r, halfY: r }
      }
    }
    return { halfXZ: 0.014, halfY: 0.014 }
  }

  return { halfXZ: 0.025, halfY: 0.025 }
}

// ─── Occupancy Types ────────────────────────────────────────────────────────

export type OccupancyKind =
  | 'structural-beam'
  | 'structural-column'
  | 'plumbing-pipe'
  | 'plumbing-equipment'
  | 'plumbing-manifold'
  | 'plumbing-fixture'
  | 'hvac-duct'
  | 'hvac-equipment'
  | 'hvac-plenum'
  | 'hvac-terminal'
  | 'electrical-dedicated-space'
  | 'electrical-working-space'
  | 'electrical-conduit'
  | 'reserved-run'

export type OccupancyObstacle = {
  readonly id: string
  readonly nodeId: string
  readonly trade: TradeId
  readonly priorityRank: TradePriorityRank
  readonly kind: OccupancyKind
  readonly label: string
  readonly aabb: Aabb3
  readonly prism?: OrientedPrismY
  readonly requiredClearanceM: number
  readonly beamRole?: string
  readonly structuralKind?: 'beam' | 'column'
  readonly nodeType?: string
}

export type PathClashRecord = {
  readonly obstacle: OccupancyObstacle
  readonly segmentIndex: number
}

export type ExtractTradeOccupancyOptions = {
  readonly forTrade: TradeId
  readonly includeElectricalWorkingSpace?: boolean
  readonly includeUnparented?: boolean
  readonly includeHidden?: boolean
  readonly includePlumbingFixtures?: boolean
}

export type ElectricalDedicatedSpacePrisms = {
  readonly dedicated: OrientedPrismY
  readonly workingSpace?: OrientedPrismY
}

export type EquipmentPrismObstacle = OccupancyObstacle & {
  readonly prism: OrientedPrismY
}

// ─── Internal Prism Helpers ─────────────────────────────────────────────────

/**
 * Create a Y-axis-oriented prism from a Three.js Y-up right-handed yaw angle `rotY`.
 *
 * In Three.js `Ry(rotY)`:
 *   world = center + (lx * cos(rotY) + lz * sin(rotY), y, -lx * sin(rotY) + lz * cos(rotY))
 * Matching `createOrientedPrismY` (`wx = cx + lx*cos - lz*sin`, `wz = cz + lx*sin + lz*cos`)
 * requires passing `cos = Math.cos(rotY)` and `sin = -Math.sin(rotY)`.
 */
function createThreeYawPrism(params: {
  centerX: number
  centerZ: number
  rotY: number
  lxMin: number
  lxMax: number
  lzMin: number
  lzMax: number
  yMin: number
  yMax: number
}): OrientedPrismY {
  const yaw = Number.isFinite(params.rotY) ? params.rotY : 0
  return createOrientedPrismY({
    centerX: params.centerX,
    centerZ: params.centerZ,
    cos: Math.cos(yaw),
    sin: -Math.sin(yaw),
    lxMin: params.lxMin,
    lxMax: params.lxMax,
    lzMin: params.lzMin,
    lzMax: params.lzMax,
    yMin: params.yMin,
    yMax: params.yMax,
  })
}

/**
 * Build an exact swept Y-oriented prism for a 3D MEP segment `a -> b` with cross-sectional
 * half-extents `(halfXZ, halfY)` — eliminating diagonal AABB staircase artifacts.
 */
function createSweptSegmentPrism(
  a: Vec3,
  b: Vec3,
  halfXZ: number,
  halfY: number,
): OrientedPrismY {
  const dx = b[0] - a[0]
  const dz = b[2] - a[2]
  const horizLen = Math.hypot(dx, dz)
  const yMin = Math.min(a[1], b[1]) - halfY
  const yMax = Math.max(a[1], b[1]) + halfY

  if (horizLen < 1e-4) {
    return createOrientedPrismY({
      centerX: (a[0] + b[0]) / 2,
      centerZ: (a[2] + b[2]) / 2,
      cos: 1,
      sin: 0,
      lxMin: -halfXZ,
      lxMax: halfXZ,
      lzMin: -halfXZ,
      lzMax: halfXZ,
      yMin,
      yMax,
    })
  }

  const ux = dx / horizLen
  const uz = dz / horizLen
  return createOrientedPrismY({
    centerX: a[0],
    centerZ: a[2],
    cos: ux,
    sin: uz,
    lxMin: -halfXZ,
    lxMax: horizLen + halfXZ,
    lzMin: -halfXZ,
    lzMax: halfXZ,
    yMin,
    yMax,
  })
}

const MAX_SLOPED_SEGMENT_DY_M = 0.15
const MAX_SLOPED_SUBDIVISIONS = 16

/**
 * Build one or more exact swept Y-oriented prisms for a 3D MEP segment `a -> b`.
 * Horizontal and pure-vertical segments emit a single exact prism; steeply sloped 3D
 * segments (`|dy| > 0.15 m` over `horizLen > 0.2 m`) are subdivided along `a -> b` so
 * Y-axis-aligned prisms do not create tall phantom vertical walls at the endpoints.
 */
function createSweptSegmentPrisms(
  a: Vec3,
  b: Vec3,
  halfXZ: number,
  halfY: number,
): OrientedPrismY[] {
  const horizLen = Math.hypot(b[0] - a[0], b[2] - a[2])
  const dy = Math.abs(b[1] - a[1])
  if (dy <= MAX_SLOPED_SEGMENT_DY_M || horizLen <= 0.2) {
    return [createSweptSegmentPrism(a, b, halfXZ, halfY)]
  }
  const steps = Math.min(MAX_SLOPED_SUBDIVISIONS, Math.ceil(dy / MAX_SLOPED_SEGMENT_DY_M))
  const prisms: OrientedPrismY[] = []
  for (let s = 0; s < steps; s++) {
    const t0 = s / steps
    const t1 = (s + 1) / steps
    const p0: Vec3 = [
      a[0] + (b[0] - a[0]) * t0,
      a[1] + (b[1] - a[1]) * t0,
      a[2] + (b[2] - a[2]) * t0,
    ]
    const p1: Vec3 = [
      a[0] + (b[0] - a[0]) * t1,
      a[1] + (b[1] - a[1]) * t1,
      a[2] + (b[2] - a[2]) * t1,
    ]
    prisms.push(createSweptSegmentPrism(p0, p1, halfXZ, halfY))
  }
  return prisms
}

function clampNonNegative(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : fallback
}

// ─── Structural Prism Extractors (Beams & Columns) ──────────────────────────

/**
 * Extract an exact Y-oriented prism for a `structural:beam` or generic `beam` node.
 *
 * Supports BOTH 2D `[x, z]` and 3D `[x, y, z]` `start`/`end` coordinates and builds an
 * exact rotated OBB along the beam's true centerline with zero diagonal AABB staircase artifacts.
 */
export function extractBeamPrism(node: SceneNodeLike, levelH = 2.7): OrientedPrismY | null {
  if (!Array.isArray(node.start) || node.start.length < 2) return null
  if (!Array.isArray(node.end) || node.end.length < 2) return null

  const posOffset = isVec3(node.position) ? node.position : null
  const dxOff = posOffset ? posOffset[0] : 0
  const dyOff = posOffset ? posOffset[1] : 0
  const dzOff = posOffset ? posOffset[2] : 0

  const isStart3D = node.start.length >= 3 && node.start[2] !== undefined
  const isEnd3D = node.end.length >= 3 && node.end[2] !== undefined

  const rawSx = node.start[0]
  const rawSz = isStart3D ? node.start[2] : node.start[1]
  const rawEx = node.end[0]
  const rawEz = isEnd3D ? node.end[2] : node.end[1]

  if (
    typeof rawSx !== 'number' ||
    !Number.isFinite(rawSx) ||
    typeof rawSz !== 'number' ||
    !Number.isFinite(rawSz) ||
    typeof rawEx !== 'number' ||
    !Number.isFinite(rawEx) ||
    typeof rawEz !== 'number' ||
    !Number.isFinite(rawEz)
  ) {
    return null
  }

  const sx = rawSx + dxOff
  const sz = rawSz + dzOff
  const ex = rawEx + dxOff
  const ez = rawEz + dzOff

  const bdx = ex - sx
  const bdz = ez - sz
  const len = Math.hypot(bdx, bdz)
  if (len < 1e-4) return null

  const isStructuralBeam = node.type === 'structural:beam'
  const widthM = isStructuralBeam
    ? positiveFinite(node.widthIn) !== null
      ? positiveFinite(node.widthIn)! * INCHES_TO_METERS
      : positiveFinite(node.width) ?? 3.5 * INCHES_TO_METERS
    : positiveFinite(node.width) ??
      (positiveFinite(node.widthIn) !== null ? positiveFinite(node.widthIn)! * INCHES_TO_METERS : 0.2)

  const depthM = isStructuralBeam
    ? positiveFinite(node.depthIn) !== null
      ? positiveFinite(node.depthIn)! * INCHES_TO_METERS
      : positiveFinite(node.height) ?? 11.875 * INCHES_TO_METERS
    : positiveFinite(node.height) ??
      (positiveFinite(node.depthIn) !== null ? positiveFinite(node.depthIn)! * INCHES_TO_METERS : 0.3)

  const safeLevelH = Number.isFinite(levelH) && levelH > 0 ? levelH : 2.7

  let yMin: number
  let yMax: number
  if (isStart3D && (typeof node.start[1] !== 'number' || !Number.isFinite(node.start[1]))) {
    return null
  }
  if (isEnd3D && (typeof node.end[1] !== 'number' || !Number.isFinite(node.end[1]))) {
    return null
  }
  const sy = isStart3D ? (node.start[1] as number) + dyOff : null
  const ey = isEnd3D ? (node.end[1] as number) + dyOff : null
  if (typeof node.elevationY === 'number' && Number.isFinite(node.elevationY)) {
    const y = node.elevationY + dyOff
    yMin = y - depthM / 2
    yMax = y + depthM / 2
  } else if (typeof node.elevation === 'number' && Number.isFinite(node.elevation)) {
    const y = node.elevation + dyOff
    yMin = y - depthM / 2
    yMax = y + depthM / 2
  } else if (sy !== null && ey !== null) {
    yMin = Math.min(sy, ey) - depthM / 2
    yMax = Math.max(sy, ey) + depthM / 2
  } else if (sy !== null) {
    yMin = sy - depthM / 2
    yMax = sy + depthM / 2
  } else if (ey !== null) {
    yMin = ey - depthM / 2
    yMax = ey + depthM / 2
  } else {
    const y = safeLevelH - depthM / 2 + dyOff
    yMin = y - depthM / 2
    yMax = y + depthM / 2
  }
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) return null

  const ux = bdx / len
  const uz = bdz / len

  return createOrientedPrismY({
    centerX: sx,
    centerZ: sz,
    cos: ux,
    sin: uz,
    lxMin: 0,
    lxMax: len,
    lzMin: -widthM / 2,
    lzMax: widthM / 2,
    yMin,
    yMax,
  })
}

/**
 * Extract an exact Y-oriented prism for a `structural:column` or generic `column` node,
 * honoring Three.js yaw rotation (`rotation` number or 3-tuple), `widthIn`/`depthIn`/`heightM`,
 * and generic `width`/`depth`/`height`.
 */
export function extractColumnPrism(node: SceneNodeLike, levelH = 2.7): OrientedPrismY | null {
  if (!isVec3(node.position)) return null
  const [x, y, z] = node.position
  const safeLevelH = Number.isFinite(levelH) && levelH > 0 ? levelH : 2.7

  const isStructuralCol = node.type === 'structural:column'
  const w = isStructuralCol
    ? positiveFinite(node.widthIn) !== null
      ? positiveFinite(node.widthIn)! * INCHES_TO_METERS
      : positiveFinite(node.width) ?? 5.5 * INCHES_TO_METERS
    : positiveFinite(node.width) ??
      (positiveFinite(node.widthIn) !== null ? positiveFinite(node.widthIn)! * INCHES_TO_METERS : 0.25)
  const d = isStructuralCol
    ? positiveFinite(node.depthIn) !== null
      ? positiveFinite(node.depthIn)! * INCHES_TO_METERS
      : positiveFinite(node.depth) ?? w
    : positiveFinite(node.depth) ??
      (positiveFinite(node.depthIn) !== null ? positiveFinite(node.depthIn)! * INCHES_TO_METERS : w)
  const h = isStructuralCol
    ? positiveFinite(node.heightM) ?? positiveFinite(node.height) ?? safeLevelH
    : positiveFinite(node.height) ?? positiveFinite(node.heightM) ?? safeLevelH

  const rotY = extractNodeYawRad(node.rotation)
  return createThreeYawPrism({
    centerX: x,
    centerZ: z,
    rotY,
    lxMin: -w / 2,
    lxMax: w / 2,
    lzMin: -d / 2,
    lzMax: d / 2,
    yMin: y,
    yMax: y + h,
  })
}

// ─── Equipment, Plenum, Fixture & Electrical Space Extractors ───────────────

/** Exact Y-oriented prism for `hvac:equipment` / `hvac-equipment`. */
export function getHvacEquipmentPrism(node: SceneNodeLike): OrientedPrismY | null {
  if (!isVec3(node.position)) return null
  const [x, y, z] = node.position
  const asset =
    node.asset && typeof node.asset === 'object'
      ? (node.asset as Record<string, unknown>)
      : null
  const explicitDims = isVec3(node.dimensions)
    ? node.dimensions
    : isVec3(asset?.dimensions)
      ? asset.dimensions
      : isVec3(node.size)
        ? node.size
        : null

  const eqKind = typeof node.equipmentKind === 'string' ? node.equipmentKind : ''
  // Default tuple is [width, depth, height] matching pascal-plugin-electrical & CAD equipment meshes
  const defaultDims: readonly [number, number, number] =
    eqKind === 'rooftop-package-unit'
      ? [1.55, 1.05, 1.15]
      : eqKind === 'air-handler' ||
          eqKind === 'gas-furnace-96' ||
          eqKind === 'gas-furnace-80' ||
          eqKind.startsWith('gas-furnace')
        ? [0.56, 0.72, 1.42]
        : eqKind === 'heat-pump-condenser' || eqKind === 'ac-condenser'
          ? [0.85, 0.85, 0.95]
          : eqKind === 'erv-ventilator'
            ? [0.6, 0.45, 0.45]
            : eqKind === 'range-hood'
              ? [0.76, 0.5, 0.35]
              : eqKind === 'bath-exhaust-fan'
                ? [0.3, 0.3, 0.22]
                : eqKind === 'mini-split-outdoor'
                  ? [0.82, 0.34, 0.6]
                  : eqKind === 'mini-split-indoor'
                    ? [0.85, 0.24, 0.3]
                    : eqKind === 'dehumidifier-whole-house'
                      ? [0.52, 0.38, 0.4]
                      : [0.6, 0.7, 1.1]

  // explicitDims follows Three.js Y-up [width, height, depth]; guard <= 0 / non-finite per axis
  const w = positiveFinite(explicitDims?.[0]) ?? positiveFinite(node.width) ?? defaultDims[0]
  const h = positiveFinite(explicitDims?.[1]) ?? positiveFinite(node.height) ?? defaultDims[2]
  const d = positiveFinite(explicitDims?.[2]) ?? positiveFinite(node.depth) ?? defaultDims[1]
  const rotY = extractNodeYawRad(node.rotation)

  return createThreeYawPrism({
    centerX: x,
    centerZ: z,
    rotY,
    lxMin: -w / 2,
    lxMax: w / 2,
    lzMin: -d / 2,
    lzMax: d / 2,
    yMin: y,
    yMax: y + h,
  })
}

/** Shared flat AABB for `hvac:equipment` / `hvac-equipment` (routing + NEC 110.26 audit parity). */
export function getHvacEquipmentAabb(node: SceneNodeLike): Aabb3 | null {
  return getHvacEquipmentPrism(node)?.aabb ?? null
}

/** Exact Y-oriented prism for `hvac:plenum` (`widthIn`/`heightIn`/`depthIn` x `INCHES_TO_METERS`). */
export function getHvacPlenumPrism(node: SceneNodeLike): OrientedPrismY | null {
  if (!isVec3(node.position)) return null
  const [x, y, z] = node.position
  const w = Math.max(0.24, (positiveFinite(node.widthIn) ?? 18) * INCHES_TO_METERS)
  const h = Math.max(0.2, (positiveFinite(node.heightIn) ?? 10) * INCHES_TO_METERS)
  const d = Math.max(0.24, (positiveFinite(node.depthIn) ?? 24) * INCHES_TO_METERS)
  const rotY = extractNodeYawRad(node.rotation)

  return createThreeYawPrism({
    centerX: x,
    centerZ: z,
    rotY,
    lxMin: -w / 2,
    lxMax: w / 2,
    lzMin: -d / 2,
    lzMax: d / 2,
    yMin: y - h / 2,
    yMax: y + h / 2,
  })
}

/** Shared flat AABB for `hvac:plenum`. */
export function getHvacPlenumAabb(node: SceneNodeLike): Aabb3 | null {
  return getHvacPlenumPrism(node)?.aabb ?? null
}

/** Exact Y-oriented prism for `plumbing:fixture` (honoring `fixtureKind` footprint and yaw rotation). */
export function getPlumbingFixturePrism(node: SceneNodeLike): OrientedPrismY | null {
  if (!isVec3(node.position)) return null
  const [x, y, z] = node.position
  const kind = typeof node.fixtureKind === 'string' ? node.fixtureKind : ''
  let w = 0.55
  let h = 0.85
  let d = 0.5
  let roughInY = 0.45
  let centeredY = false

  switch (kind) {
    case 'bathtub':
      w = 1.52; h = 0.5; d = 0.76; roughInY = 0.15
      break
    case 'tub-shower-combo':
      w = 1.52; h = 2.05; d = 0.8; roughInY = 0.15
      break
    case 'shower':
      w = 0.96; h = 2.05; d = 0.96; roughInY = 0.05
      break
    case 'water-closet':
      w = 0.42; h = 0.78; d = 0.7; roughInY = 0.15
      break
    case 'lavatory':
      w = 0.6; h = 0.84; d = 0.5; roughInY = 0.53
      break
    case 'kitchen-sink':
      w = 0.84; h = 0.91; d = 0.56; roughInY = 0.46
      break
    case 'laundry-sink':
    case 'bar-sink':
    case 'mop-sink':
      w = 0.6; h = 0.86; d = 0.52; roughInY = 0.46
      break
    case 'dishwasher':
      w = 0.6; h = 0.86; d = 0.6; roughInY = 0.4
      break
    case 'clothes-washer':
      w = 0.68; h = 0.96; d = 0.7; roughInY = 0.0
      break
    case 'garbage-disposal':
      w = 0.22; h = 0.34; d = 0.22; centeredY = true
      break
    case 'hose-bibb':
      w = 0.12; h = 0.12; d = 0.12; centeredY = true
      break
    case 'floor-drain':
      w = 0.18; h = 0.1; d = 0.18; centeredY = true
      break
    case 'bidet':
      w = 0.4; h = 0.42; d = 0.6; roughInY = 0.15
      break
    case 'urinal':
      w = 0.38; h = 0.65; d = 0.36; roughInY = 0.45
      break
    case 'drinking-fountain':
      w = 0.45; h = 0.5; d = 0.45; roughInY = 0.45
      break
    case 'grease-interceptor':
      w = 0.65; h = 0.55; d = 0.5; roughInY = 0.0
      break
    default:
      break
  }

  const explicitW = positiveFinite(node.width)
  const explicitH = positiveFinite(node.height)
  const explicitD = positiveFinite(node.depth)
  if (explicitW !== null) w = explicitW
  if (explicitH !== null) h = explicitH
  if (explicitD !== null) d = explicitD

  const rotY = extractNodeYawRad(node.rotation)
  const minY = centeredY ? y - h / 2 : y >= 0 ? Math.max(0, y - roughInY) : y - roughInY
  const maxY = centeredY ? y + h / 2 : minY + h

  return createThreeYawPrism({
    centerX: x,
    centerZ: z,
    rotY,
    lxMin: -w / 2,
    lxMax: w / 2,
    lzMin: -d / 2,
    lzMax: d / 2,
    yMin: minY,
    yMax: maxY,
  })
}

/** Shared flat AABB for `plumbing:fixture`. */
export function getPlumbingFixtureAabb(node: SceneNodeLike): Aabb3 | null {
  return getPlumbingFixturePrism(node)?.aabb ?? null
}

/** Exact Y-oriented prism for `plumbing:equipment` and `plumbing:manifold`. */
export function getPlumbingEquipmentPrism(node: SceneNodeLike): OrientedPrismY | null {
  if (!isVec3(node.position)) return null
  const [x, y, z] = node.position
  const isManifold = node.type === 'plumbing:manifold'
  const eqKind = typeof node.equipmentKind === 'string' ? node.equipmentKind : ''

  let w = isManifold ? 0.48 : 0.6
  let d = isManifold ? 0.48 : 0.6
  let minY = isManifold ? y - 0.35 : y
  let maxY = isManifold ? y + 0.35 : y + 1.55

  if (!isManifold) {
    if (eqKind === 'expansion-tank') {
      w = 0.24
      d = 0.24
      minY = y - 0.15
      maxY = y + 0.25
    } else if (eqKind === 'water-heater-tankless-gas' || eqKind.startsWith('water-heater-tankless')) {
      // Wall-hung unit mounted at floor-referenced position[1] = 0: body at 1.04..1.66, valves 0.90, vent 1.95
      w = 0.44
      d = 0.44
      minY = y + 0.9
      maxY = y + 1.95
    } else if (eqKind === 'water-heater-hpwh') {
      w = 0.62
      d = 0.62
      minY = y
      maxY = y + 1.72
    } else if (eqKind === 'water-heater-tank-gas' || eqKind === 'water-heater-tank-electric') {
      w = 0.6
      d = 0.6
      minY = y
      maxY = y + 1.55
    } else if (eqKind === 'boiler-hydronic') {
      w = 0.6
      d = 0.6
      minY = y
      maxY = y + 1.25
    } else if (eqKind === 'water-softener') {
      // Dual resin + brine tank assembly (CAD footprint ~0.76 x 0.40, height ~1.40)
      w = 0.76
      d = 0.48
      minY = y
      maxY = y + 1.4
    } else if (eqKind === 'pressure-tank') {
      w = 0.48
      d = 0.48
      minY = y
      maxY = y + 1.35
    } else if (eqKind === 'sewage-ejector') {
      w = 0.56
      d = 0.56
      minY = y
      maxY = y + 0.65
    } else if (eqKind === 'sump-pump') {
      w = 0.48
      d = 0.48
      minY = y
      maxY = y + 0.55
    } else if (eqKind === 'main-shutoff-prv') {
      w = 0.32
      d = 0.32
      minY = y >= 0 ? Math.max(0, y - 0.28) : y - 0.28
      maxY = y + 0.45
    } else if (eqKind === 'gas-meter') {
      w = 0.36
      d = 0.32
      minY = y >= 0 ? Math.max(0, y - 0.18) : y - 0.18
      maxY = y + 0.55
    } else if (
      eqKind === 'recirc-pump' ||
      eqKind === 'backwater-valve' ||
      eqKind === 'backflow-preventer'
    ) {
      w = 0.32
      d = 0.32
      minY = y >= 0 ? Math.max(0, y - 0.12) : y - 0.12
      maxY = y + 0.45
    } else if (eqKind === 'catch-basin') {
      const structDepth = positiveFinite(node.structureDepthM) ?? 1.22
      w = 0.61
      d = 0.61
      minY = y - structDepth
      maxY = y + 0.03
    } else if (eqKind === 'drop-inlet') {
      const structDepth = positiveFinite(node.structureDepthM) ?? 0.91
      w = 0.46
      d = 0.46
      minY = y - structDepth
      maxY = y + 0.03
    } else if (eqKind === 'drywell') {
      const structDepth = positiveFinite(node.structureDepthM) ?? 1.83
      w = 1.22
      d = 1.22
      minY = y - structDepth
      maxY = y
    } else if (eqKind === 'infiltration-chamber') {
      const structDepth = positiveFinite(node.structureDepthM) ?? 0.76
      w = 1.3
      d = 2.13
      minY = y - structDepth
      maxY = y
    } else if (eqKind === 'outfall') {
      const structDepth = positiveFinite(node.structureDepthM) ?? 1.0
      w = 0.6
      d = 0.6
      minY = y - structDepth
      maxY = y + 0.05
    }
  }

  const explicitW = positiveFinite(node.width)
  const explicitD = positiveFinite(node.depth)
  const explicitH = positiveFinite(node.height)
  if (explicitW !== null) w = explicitW
  if (explicitD !== null) d = explicitD
  if (explicitH !== null) {
    if (isManifold) {
      minY = y - explicitH / 2
      maxY = y + explicitH / 2
    } else {
      maxY = minY + explicitH
    }
  }

  const rotY = extractNodeYawRad(node.rotation)
  return createThreeYawPrism({
    centerX: x,
    centerZ: z,
    rotY,
    lxMin: -w / 2,
    lxMax: w / 2,
    lzMin: -d / 2,
    lzMax: d / 2,
    yMin: minY,
    yMax: maxY,
  })
}

/** Shared flat AABB for `plumbing:equipment` and `plumbing:manifold`. */
export function getPlumbingEquipmentAabb(node: SceneNodeLike): Aabb3 | null {
  return getPlumbingEquipmentPrism(node)?.aabb ?? null
}

/**
 * Compute NEC 110.26(E) Dedicated Electrical Space prism and optional NEC 110.26(A)
 * Working Space prism (36" deep x 30" min wide x 78" tall in front of panel) for
 * `electrical:panel` and `electrical:transformer` nodes.
 */
export function getElectricalDedicatedSpacePrisms(
  node: SceneNodeLike,
  levelH = 2.7,
  opts: { readonly includeWorkingSpace?: boolean } = {},
): ElectricalDedicatedSpacePrisms | null {
  if (node.type !== 'electrical:panel' && node.type !== 'electrical:transformer') return null
  if (!isVec3(node.position)) return null
  const [x, y, z] = node.position
  const safeLevelH = Number.isFinite(levelH) && levelH > 0 ? levelH : 2.7
  const isTransformer = node.type === 'electrical:transformer'

  const w = positiveFinite(node.width) ?? (isTransformer ? 0.76 : 0.42)
  const d = positiveFinite(node.depth) ?? (isTransformer ? 0.64 : 0.16)
  const rotY = extractNodeYawRad(node.rotation)

  const panelHalfH = positiveFinite(node.height) !== null ? positiveFinite(node.height)! / 2 : 0.46
  const bottomY = isTransformer ? y : y - panelHalfH
  const topY = isTransformer
    ? y + (positiveFinite(node.height) ?? 0.95)
    : y + panelHalfH
  const floorY = Math.min(0, bottomY)

  // NEC 110.26(E)(1)(a): footprint (+3 cm framing tolerance) from floor (y = 0, or sub-grade bottomY) to 6 ft (1.83 m) above equipment or structural ceiling
  const dedicated = createThreeYawPrism({
    centerX: x,
    centerZ: z,
    rotY,
    lxMin: -(w / 2 + 0.03),
    lxMax: w / 2 + 0.03,
    lzMin: -(d / 2 + 0.03),
    lzMax: d / 2 + 0.03,
    yMin: floorY,
    yMax: Math.max(safeLevelH + 0.6, topY + 1.83),
  })

  if (opts.includeWorkingSpace && !isTransformer) {
    // NEC 110.26(A): 36" (0.914 m) deep x >=30" (0.762 m) wide x >=78" (1.981 m) tall directly in front of panel face (+local Z)
    const wsDepth = 0.914
    const wsHalfW = Math.max(0.762, w) / 2
    const workingSpace = createThreeYawPrism({
      centerX: x,
      centerZ: z,
      rotY,
      lxMin: -wsHalfW,
      lxMax: wsHalfW,
      lzMin: d / 2,
      lzMax: d / 2 + wsDepth,
      yMin: floorY,
      yMax: Math.max(floorY + 1.981, topY),
    })
    return { dedicated, workingSpace }
  }

  return { dedicated }
}

function getHvacTerminalPrism(node: SceneNodeLike): OrientedPrismY | null {
  if (!isVec3(node.position)) return null
  const [x, y, z] = node.position
  const termKind = typeof node.terminalKind === 'string' ? node.terminalKind : ''

  if (termKind === 'mini-split-wall-head') {
    const rotY = extractNodeYawRad(node.rotation)
    return createThreeYawPrism({
      centerX: x,
      centerZ: z,
      rotY,
      lxMin: -0.425,
      lxMax: 0.425,
      lzMin: -0.12,
      lzMax: 0.12,
      yMin: y - 0.15,
      yMax: y + 0.15,
    })
  }

  const isLowProfileSensor = termKind === 'smart-thermostat' || termKind === 'zone-sensor'
  const neckIn = positiveFinite(node.neckSizeIn) ?? 6
  const half = isLowProfileSensor
    ? 0.06
    : node.type === 'hvac:terminal'
      ? Math.max(0.14, (neckIn * INCHES_TO_METERS) / 2 + 0.06)
      : 0.14
  const halfY = isLowProfileSensor ? 0.06 : node.type === 'hvac:terminal' ? 0.1 : half

  return createOrientedPrismY({
    centerX: x,
    centerZ: z,
    cos: 1,
    sin: 0,
    lxMin: -half,
    lxMax: half,
    lzMin: -half,
    lzMax: half,
    yMin: y - halfY,
    yMax: y + halfY,
  })
}

/**
 * Extract one or more exact `OrientedPrismY` occupancy obstacles for any MEP equipment,
 * plenum, fixture, terminal, fitting, or electrical panel/transformer node.
 */
export function extractEquipmentPrisms(
  node: SceneNodeLike,
  levelH = 2.7,
  opts: { readonly includeElectricalWorkingSpace?: boolean } = {},
): EquipmentPrismObstacle[] {
  const t = node.type

  if (t === 'hvac:equipment' || t === 'hvac-equipment') {
    const prism = getHvacEquipmentPrism(node)
    if (!prism) return []
    return [
      {
        id: node.id,
        nodeId: node.id,
        nodeType: t,
        trade: 'hvac',
        priorityRank: TRADE_PRIORITY_RANK.hvac,
        kind: 'hvac-equipment',
        label: `HVAC equipment (${node.name ?? node.id})`,
        aabb: prism.aabb,
        prism,
        requiredClearanceM: HVAC_EQUIPMENT_CLEARANCE_M,
      },
    ]
  }

  if (t === 'hvac:plenum') {
    const prism = getHvacPlenumPrism(node)
    if (!prism) return []
    return [
      {
        id: node.id,
        nodeId: node.id,
        nodeType: t,
        trade: 'hvac',
        priorityRank: TRADE_PRIORITY_RANK.hvac,
        kind: 'hvac-plenum',
        label: `HVAC plenum (${node.name ?? node.id})`,
        aabb: prism.aabb,
        prism,
        requiredClearanceM: DEFAULT_CLEARANCE_M,
      },
    ]
  }

  if (t === 'hvac:terminal' || t === 'duct-terminal' || t === 'duct-fitting') {
    const prism = getHvacTerminalPrism(node)
    if (!prism) return []
    return [
      {
        id: node.id,
        nodeId: node.id,
        nodeType: t,
        trade: 'hvac',
        priorityRank: TRADE_PRIORITY_RANK.hvac,
        kind: 'hvac-terminal',
        label: `HVAC ${t} (${node.name ?? node.id})`,
        aabb: prism.aabb,
        prism,
        requiredClearanceM: DEFAULT_CLEARANCE_M,
      },
    ]
  }

  if (t === 'plumbing:equipment' || t === 'plumbing:manifold') {
    const prism = getPlumbingEquipmentPrism(node)
    if (!prism) return []
    const isManifold = t === 'plumbing:manifold'
    return [
      {
        id: node.id,
        nodeId: node.id,
        nodeType: t,
        trade: 'plumbing',
        priorityRank: TRADE_PRIORITY_RANK.plumbing,
        kind: isManifold ? 'plumbing-manifold' : 'plumbing-equipment',
        label: `${isManifold ? 'Plumbing manifold' : 'Plumbing equipment'} (${node.name ?? node.id})`,
        aabb: prism.aabb,
        prism,
        requiredClearanceM: DEFAULT_CLEARANCE_M,
      },
    ]
  }

  if (t === 'plumbing:fixture') {
    const prism = getPlumbingFixturePrism(node)
    if (!prism) return []
    return [
      {
        id: node.id,
        nodeId: node.id,
        nodeType: t,
        trade: 'plumbing',
        priorityRank: TRADE_PRIORITY_RANK.plumbing,
        kind: 'plumbing-fixture',
        label: `Plumbing fixture (${node.name ?? node.id})`,
        aabb: prism.aabb,
        prism,
        requiredClearanceM: DEFAULT_CLEARANCE_M,
      },
    ]
  }

  if (t === 'pipe-fitting' || t === 'pipe-trap') {
    if (!isVec3(node.position)) return []
    const [x, y, z] = node.position
    const diamIn = parseNominalInches(node.nominalSize ?? node.diameter) ?? 2
    const halfM = Math.max(0.05, (diamIn * INCHES_TO_METERS) / 2 + 0.03)
    const prism = createOrientedPrismY({
      centerX: x,
      centerZ: z,
      cos: 1,
      sin: 0,
      lxMin: -halfM,
      lxMax: halfM,
      lzMin: -halfM,
      lzMax: halfM,
      yMin: y - halfM,
      yMax: y + halfM,
    })
    return [
      {
        id: node.id,
        nodeId: node.id,
        nodeType: t,
        trade: 'plumbing',
        priorityRank: TRADE_PRIORITY_RANK.plumbing,
        kind: 'plumbing-pipe',
        label: `Plumbing ${t} (${node.name ?? node.id})`,
        aabb: prism.aabb,
        prism,
        requiredClearanceM: DEFAULT_CLEARANCE_M,
      },
    ]
  }

  if (t === 'electrical:panel' || t === 'electrical:transformer') {
    const spaces = getElectricalDedicatedSpacePrisms(node, levelH, {
      includeWorkingSpace: opts.includeElectricalWorkingSpace,
    })
    if (!spaces) return []
    const out: EquipmentPrismObstacle[] = [
      {
        id: node.id,
        nodeId: node.id,
        nodeType: t,
        trade: 'electrical',
        priorityRank: TRADE_PRIORITY_RANK.electrical,
        kind: 'electrical-dedicated-space',
        label: `NEC 110.26(E) Dedicated Space (${node.name ?? node.id})`,
        aabb: spaces.dedicated.aabb,
        prism: spaces.dedicated,
        requiredClearanceM: ELECTRICAL_SPACE_CLEARANCE_M,
      },
    ]
    if (spaces.workingSpace) {
      out.push({
        id: `${node.id}:working-space`,
        nodeId: node.id,
        nodeType: t,
        trade: 'electrical',
        priorityRank: TRADE_PRIORITY_RANK.electrical,
        kind: 'electrical-working-space',
        label: `NEC 110.26(A) Working Space (${node.name ?? node.id})`,
        aabb: spaces.workingSpace.aabb,
        prism: spaces.workingSpace,
        requiredClearanceM: ELECTRICAL_SPACE_CLEARANCE_M,
      })
    }
    return out
  }

  return []
}

// ─── Cross-Trade Obstacle Extraction (`INV-MEP-07`) ─────────────────────────

function pushPathObstacles(
  out: OccupancyObstacle[],
  node: SceneNodeLike,
  trade: TradeId,
  kind: OccupancyKind,
  label: string,
  requiredClearanceM: number,
): void {
  const path = node.path
  if (!Array.isArray(path) || path.length < 2) return
  const { halfXZ, halfY } = resolveMepRunExtents(node)
  const priorityRank = TRADE_PRIORITY_RANK[trade]
  for (let i = 0; i < path.length - 1; i++) {
    const p0 = path[i]
    const p1 = path[i + 1]
    if (!isVec3(p0) || !isVec3(p1)) continue
    const prisms = createSweptSegmentPrisms(p0, p1, halfXZ, halfY)
    for (let pi = 0; pi < prisms.length; pi++) {
      const prism = prisms[pi]!
      out.push({
        id: prisms.length === 1 ? `${node.id}:seg${i}` : `${node.id}:seg${i}_${pi}`,
        nodeId: node.id,
        nodeType: node.type,
        trade,
        priorityRank,
        kind,
        label,
        aabb: prism.aabb,
        prism,
        requiredClearanceM,
      })
    }
  }
}

/**
 * Extract all occupancy obstacles relevant to `opts.forTrade` on `levelId`, enforcing `INV-MEP-07`
 * trade priority ordering (`structural (1) < plumbing (2) < hvac (3) < electrical (4)`):
 *
 * - `plumbing` avoids `structural` + `electrical-dedicated-space` (plus `electrical-working-space` if opted in)
 * - `hvac` avoids `structural` + `plumbing` + `electrical-dedicated-space` + `electrical-working-space`
 * - `electrical` avoids `structural` + `plumbing` + `hvac`
 * - `structural` inspects all MEP trades (`plumbing`, `hvac`, `electrical`) for audit clash checks
 */
export function extractTradeOccupancyObstacles(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null,
  opts: ExtractTradeOccupancyOptions,
): OccupancyObstacle[] {
  const { forTrade } = opts
  const includeHidden = opts.includeHidden ?? false
  const includeUnparented = opts.includeUnparented ?? false
  const includePlumbingFixtures = opts.includePlumbingFixtures ?? false

  const includeStructural = forTrade !== 'structural'
  const includePlumbing = forTrade === 'hvac' || forTrade === 'electrical' || forTrade === 'structural'
  const includeHvac = forTrade === 'electrical' || forTrade === 'structural'
  const includeElectricalDedicated = forTrade === 'plumbing' || forTrade === 'hvac'
  const includeElectricalWorking =
    opts.includeElectricalWorkingSpace ?? (forTrade === 'hvac')
  const includeElectricalConduits = forTrade === 'structural'

  const levelH = resolveLevelHeightM(nodes, levelId, {
    includeHiddenWalls: includeHidden,
    includeUnparentedWalls: includeUnparented,
  })

  const obstacles: OccupancyObstacle[] = []

  for (const node of Object.values(nodes)) {
    if (!includeHidden && node.visible === false) continue
    if (!belongsToLevel(nodes, node, levelId, { includeUnparented })) continue

    const t = node.type

    // 1. Structural (Priority Rank 1)
    if (includeStructural && (t === 'structural:beam' || t === 'beam')) {
      const prism = extractBeamPrism(node, levelH)
      if (prism) {
        const beamRole = typeof node.role === 'string' ? node.role : undefined
        const tag = String(node.designation ?? node.beamType ?? '').trim()
        const label = tag
          ? `Structural beam ${tag} (${node.name ?? node.id})`
          : `Structural beam (${node.name ?? node.id})`
        obstacles.push({
          id: node.id,
          nodeId: node.id,
          nodeType: t,
          trade: 'structural',
          priorityRank: TRADE_PRIORITY_RANK.structural,
          kind: 'structural-beam',
          label,
          aabb: prism.aabb,
          prism,
          requiredClearanceM: STRUCTURAL_CLEARANCE_M,
          structuralKind: 'beam',
          ...(beamRole ? { beamRole } : {}),
        })
      }
      continue
    }

    if (includeStructural && (t === 'structural:column' || t === 'column')) {
      const prism = extractColumnPrism(node, levelH)
      if (prism) {
        const tag = String(node.designation ?? node.columnType ?? '').trim()
        const label = tag
          ? `Structural column ${tag} (${node.name ?? node.id})`
          : `Structural column (${node.name ?? node.id})`
        obstacles.push({
          id: node.id,
          nodeId: node.id,
          nodeType: t,
          trade: 'structural',
          priorityRank: TRADE_PRIORITY_RANK.structural,
          kind: 'structural-column',
          label,
          aabb: prism.aabb,
          prism,
          requiredClearanceM: STRUCTURAL_CLEARANCE_M,
          structuralKind: 'column',
        })
      }
      continue
    }

    // 2. Plumbing (Priority Rank 2)
    if (includePlumbing) {
      if (t === 'plumbing:pipe-run' || t === 'pipe-segment' || t === 'liquid-line') {
        const sizeLabel = String(node.nominalSize ?? node.diameter ?? (t === 'liquid-line' ? '3/4"' : '2"'))
        const label =
          t === 'liquid-line'
            ? `Water line (${node.name ?? node.id})`
            : `Plumbing ${sizeLabel} ${String(node.system ?? 'pipe')} (${node.name ?? node.id})`
        pushPathObstacles(obstacles, node, 'plumbing', 'plumbing-pipe', label, DEFAULT_CLEARANCE_M)
        continue
      }

      if (
        t === 'plumbing:equipment' ||
        t === 'plumbing:manifold' ||
        t === 'pipe-fitting' ||
        t === 'pipe-trap' ||
        (includePlumbingFixtures && t === 'plumbing:fixture')
      ) {
        obstacles.push(...extractEquipmentPrisms(node, levelH))
        continue
      }
    }

    // 3. HVAC (Priority Rank 3)
    if (includeHvac) {
      if (t === 'hvac:duct-run' || t === 'duct-segment' || t === 'lineset') {
        const shape = typeof node.shape === 'string' ? node.shape : 'round'
        const label =
          t === 'lineset'
            ? `Refrigerant lineset (${node.name ?? node.id})`
            : `HVAC ${shape} duct (${node.name ?? node.id})`
        pushPathObstacles(obstacles, node, 'hvac', 'hvac-duct', label, DEFAULT_CLEARANCE_M)
        continue
      }

      if (
        t === 'hvac:equipment' ||
        t === 'hvac-equipment' ||
        t === 'hvac:plenum' ||
        t === 'hvac:terminal' ||
        t === 'duct-terminal' ||
        t === 'duct-fitting'
      ) {
        obstacles.push(...extractEquipmentPrisms(node, levelH))
        continue
      }
    }

    // 4. Electrical (Priority Rank 4 — NEC 110.26 keepouts for Plumbing/HVAC, conduits for Structural audit)
    if (
      (includeElectricalDedicated || includeElectricalWorking) &&
      (t === 'electrical:panel' || t === 'electrical:transformer')
    ) {
      const items = extractEquipmentPrisms(node, levelH, {
        includeElectricalWorkingSpace: includeElectricalWorking,
      })
      for (const item of items) {
        if (item.kind === 'electrical-dedicated-space' && !includeElectricalDedicated) continue
        if (item.kind === 'electrical-working-space' && !includeElectricalWorking) continue
        obstacles.push(item)
      }
      continue
    }

    if (includeElectricalConduits && t === 'electrical:conduit-run') {
      const sizeLabel = String(node.tradeSize ?? node.nominalSize ?? node.diameter ?? '3/4"')
      const label = `Electrical ${sizeLabel} conduit (${node.name ?? node.id})`
      pushPathObstacles(
        obstacles,
        node,
        'electrical',
        'electrical-conduit',
        label,
        ELECTRICAL_CONDUIT_CLEARANCE_M,
      )
      continue
    }
  }

  return obstacles.sort((a, b) => a.priorityRank - b.priorityRank)
}

// ─── TradeOccupancyGrid ─────────────────────────────────────────────────────

export type ReserveRunParams = {
  readonly runId: string
  readonly trade: TradeId
  readonly path: readonly Vec3[]
  readonly halfXZ: number
  readonly halfY: number
  readonly clearanceM?: number
  readonly label?: string
}

export type ReserveBoxParams = {
  readonly id: string
  readonly nodeId?: string
  readonly trade: TradeId
  readonly kind: OccupancyKind
  readonly aabb: Aabb3
  readonly prism?: OrientedPrismY
  readonly clearanceM?: number
  readonly label?: string
}

export type SegmentClashParams = {
  readonly halfXZ: number
  readonly halfY: number
  readonly extraClearanceM?: number
  readonly ignoreNodeIds?: ReadonlySet<string>
  /**
   * When `true` (default), effective clearance is `Math.max(obs.requiredClearanceM, extraClearanceM ?? 0)`.
   * Pass `false` for exact zero-buffer physical penetration audits (e.g., Structural IRC R502.8).
   */
  readonly useObstacleClearance?: boolean
}

export type DetectPathClashesParams = SegmentClashParams & {
  /**
   * When `true`, emit at most one `PathClashRecord` per `(nodeId, kind)` across the whole path
   * (so e.g. NEC 110.26(E) dedicated space and NEC 110.26(A) working space on the same panel do
   * not mask each other). When `false` (default), deduplicate per `(nodeId, kind, segmentIndex)`
   * so every clashing path segment is reported once per obstacle zone.
   */
  readonly deduplicateByNode?: boolean
}

/**
 * Shared cross-trade occupancy container supporting dynamic run/box reservation
 * and exact OBB (`OrientedPrismY`) / anisotropic AABB clash queries (`INV-MEP-07`).
 */
export class TradeOccupancyGrid {
  private readonly _obstacles: OccupancyObstacle[]
  private readonly _activeIds = new Set<string>()
  private readonly _reservations = new Map<string, Set<string>>()
  private _seq = 1

  constructor(initialObstacles: readonly OccupancyObstacle[] = []) {
    this._obstacles = [...initialObstacles]
    for (const obs of this._obstacles) {
      this._activeIds.add(obs.id)
    }
  }

  get obstacles(): readonly OccupancyObstacle[] {
    return this._obstacles
  }

  /**
   * Reserve every valid 3D segment of a committed run as an exact swept `OrientedPrismY`
   * so lower-priority trades and subsequent sibling runs avoid it by construction.
   */
  reserveRun(params: ReserveRunParams): string {
    let reservationId = `res:${params.runId}:${this._seq++}`
    while (this._reservations.has(reservationId) || this._activeIds.has(reservationId)) {
      reservationId = `res:${params.runId}:${this._seq++}`
    }
    const halfXZ = clampNonNegative(params.halfXZ, 0)
    const halfY = clampNonNegative(params.halfY, 0)
    const clearanceM = clampNonNegative(params.clearanceM, DEFAULT_CLEARANCE_M)
    const priorityRank = Object.hasOwn(TRADE_PRIORITY_RANK, params.trade)
      ? TRADE_PRIORITY_RANK[params.trade]
      : 4
    const label = params.label ?? `Reserved ${params.trade} run (${params.runId})`

    const ids = new Set<string>()
    for (let i = 0; i < params.path.length - 1; i++) {
      const a = params.path[i]
      const b = params.path[i + 1]
      if (!isVec3(a) || !isVec3(b)) continue
      const prisms = createSweptSegmentPrisms(a, b, halfXZ, halfY)
      for (let pi = 0; pi < prisms.length; pi++) {
        const prism = prisms[pi]!
        let segId =
          prisms.length === 1 ? `${reservationId}:seg${i}` : `${reservationId}:seg${i}_${pi}`
        while (this._activeIds.has(segId)) {
          segId = `${reservationId}:seg${i}#${this._seq++}`
        }
        ids.add(segId)
        this._activeIds.add(segId)
        this._obstacles.push({
          id: segId,
          nodeId: params.runId,
          trade: params.trade,
          priorityRank,
          kind: 'reserved-run',
          label,
          aabb: prism.aabb,
          prism,
          requiredClearanceM: clearanceM,
        })
      }
    }

    this._reservations.set(reservationId, ids)
    return reservationId
  }

  /**
   * Reserve an arbitrary AABB or `OrientedPrismY` obstacle (e.g., placed equipment or keepout box).
   */
  reserveBox(params: ReserveBoxParams): string {
    let reservationId = params.id
    while (this._reservations.has(reservationId) || this._activeIds.has(reservationId)) {
      reservationId = `${params.id}#${this._seq++}`
    }
    const clearanceM = clampNonNegative(params.clearanceM, DEFAULT_CLEARANCE_M)
    const nodeId = params.nodeId ?? reservationId

    const hasValidPrismScalars =
      params.prism !== undefined &&
      Number.isFinite(params.prism.centerX) &&
      Number.isFinite(params.prism.centerZ) &&
      Number.isFinite(params.prism.cos) &&
      Number.isFinite(params.prism.sin) &&
      Math.hypot(params.prism.cos, params.prism.sin) > 1e-6 &&
      Number.isFinite(params.prism.lxMin) &&
      Number.isFinite(params.prism.lxMax) &&
      Number.isFinite(params.prism.lzMin) &&
      Number.isFinite(params.prism.lzMax) &&
      Number.isFinite(params.prism.yMin) &&
      Number.isFinite(params.prism.yMax) &&
      params.prism.lxMin <= params.prism.lxMax &&
      params.prism.lzMin <= params.prism.lzMax &&
      params.prism.yMin <= params.prism.yMax
    const validPrism = hasValidPrismScalars
      ? createOrientedPrismY({
          centerX: params.prism!.centerX,
          centerZ: params.prism!.centerZ,
          cos: params.prism!.cos,
          sin: params.prism!.sin,
          lxMin: params.prism!.lxMin,
          lxMax: params.prism!.lxMax,
          lzMin: params.prism!.lzMin,
          lzMax: params.prism!.lzMax,
          yMin: params.prism!.yMin,
          yMax: params.prism!.yMax,
        })
      : undefined
    const rawAabb = validPrism ? validPrism.aabb : params.aabb
    const boxValid =
      rawAabb !== null &&
      rawAabb !== undefined &&
      Number.isFinite(rawAabb.minX) &&
      Number.isFinite(rawAabb.maxX) &&
      Number.isFinite(rawAabb.minY) &&
      Number.isFinite(rawAabb.maxY) &&
      Number.isFinite(rawAabb.minZ) &&
      Number.isFinite(rawAabb.maxZ)
    if (!boxValid) {
      this._reservations.set(reservationId, new Set())
      return reservationId
    }
    const normalizedAabb: Aabb3 = {
      minX: Math.min(rawAabb.minX, rawAabb.maxX),
      maxX: Math.max(rawAabb.minX, rawAabb.maxX),
      minY: Math.min(rawAabb.minY, rawAabb.maxY),
      maxY: Math.max(rawAabb.minY, rawAabb.maxY),
      minZ: Math.min(rawAabb.minZ, rawAabb.maxZ),
      maxZ: Math.max(rawAabb.minZ, rawAabb.maxZ),
    }

    this._activeIds.add(reservationId)
    this._obstacles.push({
      id: reservationId,
      nodeId,
      trade: params.trade,
      priorityRank: Object.hasOwn(TRADE_PRIORITY_RANK, params.trade)
        ? TRADE_PRIORITY_RANK[params.trade]
        : 4,
      kind: params.kind,
      label: params.label ?? `${params.kind} (${nodeId})`,
      aabb: normalizedAabb,
      ...(validPrism ? { prism: validPrism } : {}),
      requiredClearanceM: clearanceM,
    })

    this._reservations.set(reservationId, new Set([reservationId]))
    return reservationId
  }

  /**
   * Remove all obstacles previously inserted by `reserveRun` or `reserveBox` in a single O(M) pass.
   */
  unreserve(reservationId: string): void {
    const ids = this._reservations.get(reservationId)
    if (!ids) return
    this._reservations.delete(reservationId)
    if (ids.size === 0) return

    let write = 0
    for (let i = 0; i < this._obstacles.length; i++) {
      const obs = this._obstacles[i]!
      if (!ids.has(obs.id)) {
        this._obstacles[write++] = obs
      }
    }
    this._obstacles.length = write
    for (const id of ids) {
      this._activeIds.delete(id)
    }
  }

  /**
   * Return all obstacles intersecting 3D segment `[a, b]` inflated by anisotropic
   * `[halfXZ + clear, halfY + clear, halfXZ + clear]`. Uses exact `segmentIntersectsOrientedPrismY`
   * whenever `obs.prism` is present, falling back to `segmentIntersectsAabb3`.
   */
  segmentClashes(a: Vec3, b: Vec3, params: SegmentClashParams): OccupancyObstacle[] {
    if (!isVec3(a) || !isVec3(b)) return []
    const halfXZ = clampNonNegative(params.halfXZ, 0)
    const halfY = clampNonNegative(params.halfY, 0)
    const extraClear = clampNonNegative(params.extraClearanceM, 0)
    const useObstacleClearance = params.useObstacleClearance ?? true
    const ignore = params.ignoreNodeIds

    const segMinX = a[0] < b[0] ? a[0] : b[0]
    const segMaxX = a[0] > b[0] ? a[0] : b[0]
    const segMinY = a[1] < b[1] ? a[1] : b[1]
    const segMaxY = a[1] > b[1] ? a[1] : b[1]
    const segMinZ = a[2] < b[2] ? a[2] : b[2]
    const segMaxZ = a[2] > b[2] ? a[2] : b[2]

    const hits: OccupancyObstacle[] = []
    for (const obs of this._obstacles) {
      if (ignore && (ignore.has(obs.nodeId) || ignore.has(obs.id))) continue
      const obsClear = useObstacleClearance ? clampNonNegative(obs.requiredClearanceM, 0) : 0
      const clear = Math.max(obsClear, extraClear)
      const padXZ = halfXZ + clear
      const padY = halfY + clear
      // Fast O(1) AABB broadphase reject (inflated by sqrt(2) in XZ for rotated OBB worst-case)
      const broadXZ = obs.prism ? padXZ * 1.414214 + 1e-5 : padXZ + 1e-5
      const broadY = padY + 1e-5
      const ob = obs.prism ? obs.prism.aabb : obs.aabb
      if (
        segMaxX < ob.minX - broadXZ ||
        segMinX > ob.maxX + broadXZ ||
        segMaxY < ob.minY - broadY ||
        segMinY > ob.maxY + broadY ||
        segMaxZ < ob.minZ - broadXZ ||
        segMinZ > ob.maxZ + broadXZ
      ) {
        continue
      }
      const pad: Vec3 = [padXZ, padY, padXZ]
      const hit = obs.prism
        ? segmentIntersectsOrientedPrismY(a, b, obs.prism, pad)
        : segmentIntersectsAabb3(a, b, ob, pad)
      if (hit) hits.push(obs)
    }
    return hits
  }

  /**
   * Detect all obstacle clashes along a 3D polyline `path`.
   */
  detectPathClashes(path: readonly Vec3[], params: DetectPathClashesParams): PathClashRecord[] {
    if (path.length < 2) return []
    const deduplicateByNode = params.deduplicateByNode ?? false
    const seen = new Set<string>()
    const records: PathClashRecord[] = []

    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i]
      const b = path[i + 1]
      if (!isVec3(a) || !isVec3(b)) continue
      const segHits = this.segmentClashes(a, b, params)
      for (const obstacle of segHits) {
        const key = deduplicateByNode
          ? `${obstacle.nodeId}::${obstacle.kind}`
          : `${obstacle.nodeId}::${obstacle.kind}:${i}`
        if (seen.has(key)) continue
        seen.add(key)
        records.push({ obstacle, segmentIndex: i })
      }
    }

    return records
  }
}
