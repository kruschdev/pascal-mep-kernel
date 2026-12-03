/**
 * Canonical zero-dependency types & unit helpers for `@kruschdev/pascal-mep-kernel`.
 * Shared across Structural (IRC), Plumbing (IPC), HVAC (IMC), and Electrical (NEC) Pascal plugins.
 */

export type Vec2 = readonly [number, number]
export type Vec3 = readonly [number, number, number]

export type TradeId = 'structural' | 'plumbing' | 'hvac' | 'electrical'
export type TradePriorityRank = 1 | 2 | 3 | 4

export const TRADE_PRIORITY_RANK: Readonly<Record<TradeId, TradePriorityRank>> = {
  structural: 1,
  plumbing: 2,
  hvac: 3,
  electrical: 4,
}

export const INCHES_TO_METERS = 0.0254
export const METERS_TO_FEET = 3.280839895013123
export const FEET_TO_METERS = 0.3048
export const SQM_TO_SQFT = 10.763910416709722

/**
 * Superset Pascal scene-graph node interface accepted by all 4 trade plugins.
 */
export type SceneNodeLike = {
  readonly id: string
  readonly type: string
  readonly parentId?: string | null
  readonly name?: string
  readonly visible?: boolean
  readonly position?: readonly number[] | Vec3
  readonly rotation?: number | readonly number[] | Vec3
  readonly scale?: readonly number[] | Vec3
  readonly start?: readonly number[] | Vec2 | Vec3
  readonly end?: readonly number[] | Vec2 | Vec3
  readonly height?: number
  readonly thickness?: number
  readonly width?: number
  readonly depth?: number
  readonly length?: number
  readonly elevation?: number
  readonly baseElevation?: number
  readonly elevationY?: number
  readonly level?: number
  readonly index?: number
  readonly pitch?: number
  readonly roofType?: string
  readonly wallHeight?: number
  readonly polygon?: ReadonlyArray<Vec2>
  readonly holes?: ReadonlyArray<ReadonlyArray<Vec2>>
  readonly path?: ReadonlyArray<Vec3>
  readonly children?: readonly string[]
  readonly category?: string
  readonly roomCategory?: string
  readonly wallId?: string
  readonly offset?: number
  readonly asset?: {
    readonly id?: string
    readonly name?: string
    readonly category?: string
    readonly dimensions?: readonly number[]
    readonly offset?: readonly number[]
  }
  readonly [key: string]: unknown
}

/**
 * Flat canonical 3D axis-aligned bounding box (matches HVAC & Plumbing directly;
 * use `toTupleAabb3` / `fromTupleAabb3` for Electrical's `{ min: Vec3, max: Vec3 }` contract).
 */
export type Aabb3 = {
  readonly minX: number
  readonly minY: number
  readonly minZ: number
  readonly maxX: number
  readonly maxY: number
  readonly maxZ: number
}

/** Tuple-based AABB used by `pascal-plugin-electrical`'s public API. */
export type TupleAabb3 = {
  readonly min: Vec3
  readonly max: Vec3
}

/** 2D XZ bounding box. */
export type XzBounds2D = {
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
}

/**
 * Y-axis-aligned oriented 3D prism (2D rotated rectangle in XZ extruded along [yMin, yMax]),
 * paired with its world-space AABB for O(1) broad-phase culling.
 */
export type OrientedPrismY = {
  readonly centerX: number
  readonly centerZ: number
  readonly cos: number
  readonly sin: number
  readonly lxMin: number
  readonly lxMax: number
  readonly lzMin: number
  readonly lzMax: number
  readonly yMin: number
  readonly yMax: number
  readonly aabb: Aabb3
}

export function isVec3(v: unknown): v is Vec3 {
  return (
    Array.isArray(v) &&
    v.length >= 3 &&
    typeof v[0] === 'number' &&
    Number.isFinite(v[0]) &&
    typeof v[1] === 'number' &&
    Number.isFinite(v[1]) &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[2])
  )
}

export function toTupleAabb3(box: Aabb3): TupleAabb3 {
  return {
    min: [box.minX, box.minY, box.minZ],
    max: [box.maxX, box.maxY, box.maxZ],
  }
}

export function fromTupleAabb3(box: TupleAabb3): Aabb3 {
  return {
    minX: box.min[0],
    minY: box.min[1],
    minZ: box.min[2],
    maxX: box.max[0],
    maxY: box.max[1],
    maxZ: box.max[2],
  }
}

export function expandAabb3(box: Aabb3, margin: number | Vec3): Aabb3 {
  const [rawMx, rawMy, rawMz] = typeof margin === 'number' ? [margin, margin, margin] : margin
  const mx = Number.isFinite(rawMx) ? rawMx : 0
  const my = Number.isFinite(rawMy) ? rawMy : 0
  const mz = Number.isFinite(rawMz) ? rawMz : 0
  return {
    minX: box.minX - mx,
    minY: box.minY - my,
    minZ: box.minZ - mz,
    maxX: box.maxX + mx,
    maxY: box.maxY + my,
    maxZ: box.maxZ + mz,
  }
}

export function aabb3Intersects(a: Aabb3, b: Aabb3): boolean {
  return (
    a.minX <= b.maxX &&
    a.maxX >= b.minX &&
    a.minY <= b.maxY &&
    a.maxY >= b.minY &&
    a.minZ <= b.maxZ &&
    a.maxZ >= b.minZ
  )
}

/**
 * Exact Kay-Kajiya 3D segment-vs-AABB intersection test with optional scalar or
 * anisotropic `[mx, my, mz]` margin and endpoint tolerance `eps`.
 */
export function segmentIntersectsAabb3(
  a: Vec3,
  b: Vec3,
  box: Aabb3,
  margin: number | Vec3 = 0,
  eps = 1e-6,
): boolean {
  if (!isVec3(a) || !isVec3(b) || !Number.isFinite(eps)) return false
  const [mx, my, mz] = typeof margin === 'number' ? [margin, margin, margin] : margin
  const minX = box.minX - mx
  const maxX = box.maxX + mx
  const minY = box.minY - my
  const maxY = box.maxY + my
  const minZ = box.minZ - mz
  const maxZ = box.maxZ + mz

  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxY) ||
    !Number.isFinite(minZ) ||
    !Number.isFinite(maxZ) ||
    minX > maxX ||
    minY > maxY ||
    minZ > maxZ
  ) {
    return false
  }

  let tMin = 0
  let tMax = 1

  const axes: readonly [number, number, number, number][] = [
    [a[0], b[0] - a[0], minX, maxX],
    [a[1], b[1] - a[1], minY, maxY],
    [a[2], b[2] - a[2], minZ, maxZ],
  ]

  for (const [orig, dir, bMin, bMax] of axes) {
    if (Math.abs(dir) < 1e-9) {
      if (orig < bMin - eps || orig > bMax + eps) return false
    } else {
      let t1 = (bMin - orig) / dir
      let t2 = (bMax - orig) / dir
      if (t1 > t2) {
        const tmp = t1
        t1 = t2
        t2 = tmp
      }
      tMin = Math.max(tMin, t1)
      tMax = Math.min(tMax, t2)
      if (tMin > tMax + eps) return false
    }
  }
  return tMax >= -eps && tMin <= 1 + eps
}

/** Build an `OrientedPrismY` with precomputed world-space AABB. */
export function createOrientedPrismY(params: {
  centerX: number
  centerZ: number
  cos: number
  sin: number
  lxMin: number
  lxMax: number
  lzMin: number
  lzMax: number
  yMin: number
  yMax: number
}): OrientedPrismY {
  const centerX = Number.isFinite(params.centerX) ? params.centerX : 0
  const centerZ = Number.isFinite(params.centerZ) ? params.centerZ : 0
  const rawLxMin = Number.isFinite(params.lxMin) ? params.lxMin : 0
  const rawLxMax = Number.isFinite(params.lxMax) ? params.lxMax : 0
  const rawLzMin = Number.isFinite(params.lzMin) ? params.lzMin : 0
  const rawLzMax = Number.isFinite(params.lzMax) ? params.lzMax : 0
  const rawYMin = Number.isFinite(params.yMin) ? params.yMin : 0
  const rawYMax = Number.isFinite(params.yMax) ? params.yMax : 0
  const lxMin = Math.min(rawLxMin, rawLxMax)
  const lxMax = Math.max(rawLxMin, rawLxMax)
  const lzMin = Math.min(rawLzMin, rawLzMax)
  const lzMax = Math.max(rawLzMin, rawLzMax)
  const yMin = Math.min(rawYMin, rawYMax)
  const yMax = Math.max(rawYMin, rawYMax)
  const rawCos = Number.isFinite(params.cos) ? params.cos : 1
  const rawSin = Number.isFinite(params.sin) ? params.sin : 0
  const rotLen = Math.hypot(rawCos, rawSin)
  const cos = rotLen > 1e-9 ? rawCos / rotLen : 1
  const sin = rotLen > 1e-9 ? rawSin / rotLen : 0
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  for (const lx of [lxMin, lxMax]) {
    for (const lz of [lzMin, lzMax]) {
      const wx = centerX + lx * cos - lz * sin
      const wz = centerZ + lx * sin + lz * cos
      if (wx < minX) minX = wx
      if (wx > maxX) maxX = wx
      if (wz < minZ) minZ = wz
      if (wz > maxZ) maxZ = wz
    }
  }
  return {
    centerX,
    centerZ,
    cos,
    sin,
    lxMin,
    lxMax,
    lzMin,
    lzMax,
    yMin,
    yMax,
    aabb: { minX, minY: yMin, minZ, maxX, maxY: yMax, maxZ },
  }
}

/** Exact 3D segment vs Y-oriented prism intersection (local slab test + AABB broadphase). */
export function segmentIntersectsOrientedPrismY(
  a: Vec3,
  b: Vec3,
  prism: OrientedPrismY,
  padM: number | Vec3 = 0,
  eps = 1e-6,
): boolean {
  const [px, py, pz] = typeof padM === 'number' ? [padM, padM, padM] : padM
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return false
  const posPx = Math.max(0, px)
  const posPz = Math.max(0, pz)
  const absCos = Math.abs(prism.cos)
  const absSin = Math.abs(prism.sin)
  const worldPadX = posPx * absCos + posPz * absSin
  const worldPadZ = posPx * absSin + posPz * absCos
  if (!segmentIntersectsAabb3(a, b, prism.aabb, [worldPadX, Math.max(0, py), worldPadZ], eps)) {
    return false
  }
  // Transform a and b into prism-local frame:
  // world = center + (lx * cos - lz * sin, lz * cos + lx * sin)
  // => local: lx = dx * cos + dz * sin, lz = -dx * sin + dz * cos
  const adx = a[0] - prism.centerX
  const adz = a[2] - prism.centerZ
  const bdx = b[0] - prism.centerX
  const bdz = b[2] - prism.centerZ

  const la: Vec3 = [adx * prism.cos + adz * prism.sin, a[1], -adx * prism.sin + adz * prism.cos]
  const lb: Vec3 = [bdx * prism.cos + bdz * prism.sin, b[1], -bdx * prism.sin + bdz * prism.cos]

  const localBox: Aabb3 = {
    minX: prism.lxMin,
    maxX: prism.lxMax,
    minY: prism.yMin,
    maxY: prism.yMax,
    minZ: prism.lzMin,
    maxZ: prism.lzMax,
  }
  return segmentIntersectsAabb3(la, lb, localBox, [px, py, pz], eps)
}

/** Exact 2D SAT in XZ + Y-overlap test between a Y-oriented prism and a world AABB. */
export function orientedPrismIntersectsAabb3(prism: OrientedPrismY, box: Aabb3): boolean {
  if (prism.yMax <= box.minY || prism.yMin >= box.maxY) return false
  if (!aabb3Intersects(prism.aabb, box)) return false

  const bCx = (box.minX + box.maxX) / 2
  const bCz = (box.minZ + box.maxZ) / 2
  const bHx = (box.maxX - box.minX) / 2
  const bHz = (box.maxZ - box.minZ) / 2

  const pLcX = (prism.lxMin + prism.lxMax) / 2
  const pLcZ = (prism.lzMin + prism.lzMax) / 2
  const pHx = (prism.lxMax - prism.lxMin) / 2
  const pHz = (prism.lzMax - prism.lzMin) / 2
  const pCx = prism.centerX + pLcX * prism.cos - pLcZ * prism.sin
  const pCz = prism.centerZ + pLcX * prism.sin + pLcZ * prism.cos

  const dx = bCx - pCx
  const dz = bCz - pCz

  const axes: readonly [number, number][] = [
    [1, 0],
    [0, 1],
    [prism.cos, prism.sin],
    [-prism.sin, prism.cos],
  ]

  for (const [ax, az] of axes) {
    const dist = Math.abs(dx * ax + dz * az)
    const rBox = bHx * Math.abs(ax) + bHz * Math.abs(az)
    const rPrism =
      pHx * Math.abs(prism.cos * ax + prism.sin * az) +
      pHz * Math.abs(-prism.sin * ax + prism.cos * az)
    if (!(dist < rBox + rPrism - 1e-6)) return false
  }
  return true
}

/** Extract scalar yaw angle (radians) from either a numeric or 3-tuple Euler rotation field. */
export function extractNodeYawRad(rotation: unknown): number {
  if (typeof rotation === 'number' && Number.isFinite(rotation)) return rotation
  if (Array.isArray(rotation)) {
    const y = rotation[1]
    if (typeof y === 'number' && Number.isFinite(y)) return y
  }
  return 0
}

export function polylineLengthM(path: ReadonlyArray<Vec3>): number {
  let total = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!
    const b = path[i]!
    total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  }
  return total
}

export function polylineHorizontalLengthM(path: ReadonlyArray<Vec3>): number {
  let total = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!
    const b = path[i]!
    total += Math.hypot(b[0] - a[0], b[2] - a[2])
  }
  return total
}

const MIN_PATH_SEGMENT_LEN_M = 1e-4

export function countPathBendDegrees(path: ReadonlyArray<Vec3>): number {
  let total = 0
  let prevPt: Vec3 | null = null
  let prevDir: Vec3 | null = null
  for (let i = 0; i < path.length; i++) {
    const b = path[i]
    if (!isVec3(b)) continue
    if (!prevPt) {
      prevPt = b
      continue
    }
    const dx = b[0] - prevPt[0]
    const dy = b[1] - prevPt[1]
    const dz = b[2] - prevPt[2]
    const len = Math.hypot(dx, dy, dz)
    if (!Number.isFinite(len) || len < MIN_PATH_SEGMENT_LEN_M) continue
    prevPt = b
    const dir: Vec3 = [dx / len, dy / len, dz / len]
    if (prevDir) {
      const dot = Math.max(-1, Math.min(1, prevDir[0] * dir[0] + prevDir[1] * dir[1] + prevDir[2] * dir[2]))
      const deg = (Math.acos(dot) * 180) / Math.PI
      if (deg > 2) total += deg
    }
    prevDir = dir
  }
  return total
}

export function countPathElbows(path: ReadonlyArray<Vec3>): { elbows90: number; elbows45: number } {
  let elbows90 = 0
  let elbows45 = 0
  let prevPt: Vec3 | null = null
  let prevDir: Vec3 | null = null
  for (let i = 0; i < path.length; i++) {
    const b = path[i]
    if (!isVec3(b)) continue
    if (!prevPt) {
      prevPt = b
      continue
    }
    const dx = b[0] - prevPt[0]
    const dy = b[1] - prevPt[1]
    const dz = b[2] - prevPt[2]
    const len = Math.hypot(dx, dy, dz)
    if (!Number.isFinite(len) || len < MIN_PATH_SEGMENT_LEN_M) continue
    prevPt = b
    const dir: Vec3 = [dx / len, dy / len, dz / len]
    if (prevDir) {
      const dot = Math.max(-1, Math.min(1, prevDir[0] * dir[0] + prevDir[1] * dir[1] + prevDir[2] * dir[2]))
      const deg = (Math.acos(dot) * 180) / Math.PI
      if (deg >= 67.5) elbows90++
      else if (deg >= 22.5) elbows45++
    }
    prevDir = dir
  }
  return { elbows90, elbows45 }
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

export function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}
