/**
 * Single Authoritative 7-Type Canonical Roof Shell & Multi-Story Adoption Engine (`INV-MEP-05`).
 *
 * Shared across Structural (IRC), Plumbing (IPC), HVAC (IMC), and Electrical (NEC) plugins.
 * Framework-free (`INV-MEP-01`): zero `three`, `react`, `@pascal-app/*`, `next`, `zod`, or `node:*` imports.
 *
 * Guarantees:
 * - Full cycle-safe parent chain traversal for nested `roof` container transforms (`position` +
 *   `extractNodeYawRad(rotation)`), even when `levelId === null`.
 * - Complete support for all 7 Pascal roof types (`flat`, `shed`, `gable`, `hip`, `dutch`,
 *   `mansard`, `conical`), including `width < depth` long-axis swap (`effYaw = yaw + Math.PI / 2`)
 *   for `hip` / `dutch` / `mansard`, and strict preservation of `pitch === 0` as flat (`0`).
 * - Per-segment spatial wall-less roof level adoption (`shouldAdoptRoofSegmentOntoLevel` with
 *   `0.8 m` XZ wall-overlap pad, falling back to `shouldAdoptWallLessRoofLevel`) plus
 *   `isDirectUpperWingRoof` seating so upper-level wing roofs never double-add `wallHeightM`.
 */

import {
  type SceneNodeLike,
  type Vec3,
  type XzBounds2D,
  extractNodeYawRad,
  isVec3,
} from '../types'
import {
  belongsToLevel,
  compareLevelsVertically,
  isGroundOrLowestWalledLevel,
  isHighestWalledLevelInBuilding,
  resolveNodeLevelId,
} from './levels'

export type RoofSegmentKind =
  | 'flat'
  | 'shed'
  | 'gable'
  | 'hip'
  | 'dutch'
  | 'mansard'
  | 'conical'

export type CanonicalRoofSegment = {
  readonly id: string
  readonly levelId: string | null
  readonly adoptedFromWallLessLevel: boolean
  readonly cx: number
  readonly cz: number
  readonly eaveY: number
  readonly width: number
  readonly depth: number
  readonly wallHeightM: number
  readonly pitchDeg: number
  readonly pitchRad: number
  readonly roofType: RoofSegmentKind
  readonly yaw: number
  readonly cos: number
  readonly sin: number
  readonly effWidth: number
  readonly effDepth: number
  readonly effYaw: number
  readonly effCos: number
  readonly effSin: number
  readonly peakY: number
  readonly overhangM: number
}

export type CompileRoofShellOptions = {
  readonly includeHidden?: boolean
  readonly clampOverhangToEave?: boolean
  readonly footprintPadM?: number
  readonly fallbackPitchRiseOver12?: number
  readonly wallBounds?: XzBounds2D | null
  readonly levelBaseY?: number
}

export type LevelRoofShell = {
  readonly levelId: string | null
  readonly wallHeightM: number
  readonly segments: readonly CanonicalRoofSegment[]
  readonly hasRoofAbove: boolean
  readonly isFlatRoof: boolean
  readonly maxRidgeY: number
  readonly fallbackBounds: XzBounds2D | null
  readonly fallbackPitchRiseOver12: number
  readonly roofSurfaceY: (x: number, z: number) => number | null
  readonly roofEnvelopeY: (x: number, z: number) => number
  readonly minRoofYOverAabb: (minX: number, maxX: number, minZ: number, maxZ: number) => number
  readonly isPathClearOfRoof: (path: readonly Vec3[], halfV: number, clearanceM?: number) => boolean
  readonly safeGableCorridorHalfWidth: (y: number, clearanceM?: number) => number | null
}

const VALID_ROOF_KINDS: ReadonlySet<string> = new Set<RoofSegmentKind>([
  'flat',
  'shed',
  'gable',
  'hip',
  'dutch',
  'mansard',
  'conical',
])

const FLAT_PITCH_EPS_RAD = 1e-4
const MAX_PITCH_DEG = 65
const MAX_PITCH_RAD = (MAX_PITCH_DEG * Math.PI) / 180
const DEFAULT_PITCH_DEG = 26.57 // ~6:12 standard residential pitch
const DEFAULT_OVERHANG_M = 0.35
const DEFAULT_FOOTPRINT_PAD_M = 0.02
const ADOPTION_WALL_PAD_M = 0.8
const PATH_SAMPLE_STEP_M = 0.35

function normalizeRoofSegmentKind(raw: unknown): RoofSegmentKind {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase()
    if (VALID_ROOF_KINDS.has(lower)) {
      return lower as RoofSegmentKind
    }
  }
  return 'gable'
}

/**
 * Exact 2D segment vs. axis-aligned bounding box intersection test in XZ.
 */
function segmentIntersectsAabb2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
): boolean {
  const wMinX = Math.min(ax, bx)
  const wMaxX = Math.max(ax, bx)
  const wMinZ = Math.min(az, bz)
  const wMaxZ = Math.max(az, bz)
  if (wMaxX < minX || wMinX > maxX || wMaxZ < minZ || wMinZ > maxZ) return false

  let tMin = 0
  let tMax = 1
  const dx = bx - ax
  const dz = bz - az

  if (Math.abs(dx) < 1e-9) {
    if (ax < minX || ax > maxX) return false
  } else {
    let t1 = (minX - ax) / dx
    let t2 = (maxX - ax) / dx
    if (t1 > t2) {
      const tmp = t1
      t1 = t2
      t2 = tmp
    }
    tMin = Math.max(tMin, t1)
    tMax = Math.min(tMax, t2)
    if (tMin > tMax) return false
  }

  if (Math.abs(dz) < 1e-9) {
    if (az < minZ || az > maxZ) return false
  } else {
    let t1 = (minZ - az) / dz
    let t2 = (maxZ - az) / dz
    if (t1 > t2) {
      const tmp = t1
      t1 = t2
      t2 = tmp
    }
    tMin = Math.max(tMin, t1)
    tMax = Math.min(tMax, t2)
    if (tMin > tMax) return false
  }

  return tMax >= 0 && tMin <= 1
}

function resolveSegmentRiseAndSlope(
  roofType: RoofSegmentKind,
  width: number,
  depth: number,
  effWidth: number,
  effDepth: number,
  pitchRad: number,
): { riseM: number; effSlopeTan: number } {
  if (roofType === 'flat' || pitchRad <= FLAT_PITCH_EPS_RAD) {
    return { riseM: 0, effSlopeTan: 0 }
  }
  const slopeTan = Math.tan(pitchRad)
  const halfRun = effDepth / 2

  if (roofType === 'shed') {
    return { riseM: effDepth * slopeTan, effSlopeTan: slopeTan }
  }
  if (roofType === 'conical') {
    const radius = Math.min(width, depth) / 2
    const riseM = radius * slopeTan
    return { riseM, effSlopeTan: slopeTan }
  }
  if (roofType === 'mansard') {
    const inset = Math.min(effWidth, effDepth) * 0.18
    const riseM = Math.min(2.2, inset * slopeTan)
    return { riseM, effSlopeTan: inset > 1e-6 ? riseM / inset : 0 }
  }
  if (roofType === 'dutch') {
    const riseM = Math.min(halfRun * slopeTan, halfRun * 1.35)
    return { riseM, effSlopeTan: halfRun > 1e-6 ? riseM / halfRun : 0 }
  }
  // gable & hip
  return { riseM: halfRun * slopeTan, effSlopeTan: slopeTan }
}

type WallSeg2D = {
  readonly sx: number
  readonly sz: number
  readonly ex: number
  readonly ez: number
}

type RoofAdoptionContext = {
  readonly levels: readonly SceneNodeLike[]
  readonly buildingByLevelId: ReadonlyMap<string, string | null>
  readonly walledLevelIds: ReadonlySet<string>
  readonly wallsByLevelId: ReadonlyMap<string, readonly WallSeg2D[]>
}

function sameBuildingId(bA: string | null, bB: string | null): boolean {
  if (bA && bB && bA !== bB) return false
  return true
}

function getOwnNode(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  id: string | null | undefined,
): SceneNodeLike | undefined {
  return typeof id === 'string' && id.length > 0 && Object.hasOwn(nodes, id) ? nodes[id] : undefined
}

function buildRoofAdoptionContext(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  includeHidden = false,
): RoofAdoptionContext {
  const levels: SceneNodeLike[] = []
  const buildingByChildLevel = new Map<string, string>()
  const walledLevelIds = new Set<string>()
  const wallsByLevelId = new Map<string, WallSeg2D[]>()

  for (const n of Object.values(nodes)) {
    if (n.type === 'level') {
      levels.push(n)
    } else if (n.type === 'building' && Array.isArray(n.children)) {
      for (const cid of n.children) {
        if (!buildingByChildLevel.has(cid)) {
          buildingByChildLevel.set(cid, n.id)
        }
      }
    } else if (n.type === 'wall' && (includeHidden || n.visible !== false)) {
      const lid = resolveNodeLevelId(nodes, n, { allowDanglingParentId: false })
      if (!lid) continue
      walledLevelIds.add(lid)
      if (!Array.isArray(n.start) || !Array.isArray(n.end)) continue
      const rawSx = n.start[0]
      const rawSz = n.start[1]
      const rawEx = n.end[0]
      const rawEz = n.end[1]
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
        continue
      }
      const sx = rawSx
      const sz = rawSz
      const ex = rawEx
      const ez = rawEz
      let list = wallsByLevelId.get(lid)
      if (!list) {
        list = []
        wallsByLevelId.set(lid, list)
      }
      list.push({ sx, sz, ex, ez })
    }
  }

  const buildingByLevelId = new Map<string, string | null>()
  for (const lvl of levels) {
    let bId: string | null = null
    if (typeof lvl.parentId === 'string' && lvl.parentId.length > 0) {
      const p = getOwnNode(nodes, lvl.parentId)
      if (p?.type === 'building') {
        bId = p.id
      }
    }
    if (bId === null) {
      const viaChild = buildingByChildLevel.get(lvl.id)
      if (viaChild !== undefined) {
        bId = viaChild
      } else if (typeof lvl.parentId === 'string' && lvl.parentId.length > 0) {
        bId = lvl.parentId
      }
    }
    buildingByLevelId.set(lvl.id, bId)
  }

  return { levels, buildingByLevelId, walledLevelIds, wallsByLevelId }
}

function resolveBuildingForLevelFromContext(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  ctx: RoofAdoptionContext,
  level: SceneNodeLike,
): string | null {
  if (ctx.buildingByLevelId.has(level.id)) {
    return ctx.buildingByLevelId.get(level.id) ?? null
  }
  if (typeof level.parentId === 'string' && level.parentId.length > 0) {
    const p = getOwnNode(nodes, level.parentId)
    if (p?.type === 'building') return p.id
    return level.parentId
  }
  return null
}

function shouldAdoptWallLessRoofLevelWithContext(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  ctx: RoofAdoptionContext,
  targetLevelId: string,
  roofLevel: SceneNodeLike,
): boolean {
  const targetLevel = getOwnNode(nodes, targetLevelId)
  if (!targetLevel) return false
  const targetBuilding = resolveBuildingForLevelFromContext(nodes, ctx, targetLevel)
  const roofBuilding = resolveBuildingForLevelFromContext(nodes, ctx, roofLevel)
  if (!sameBuildingId(targetBuilding, roofBuilding)) return false
  if (ctx.walledLevelIds.has(roofLevel.id)) return false

  const siblingWalledLevels = ctx.levels
    .filter(
      (n) =>
        n.id !== roofLevel.id &&
        ctx.walledLevelIds.has(n.id) &&
        sameBuildingId(roofBuilding, ctx.buildingByLevelId.get(n.id) ?? null),
    )
    .sort(compareLevelsVertically)

  if (siblingWalledLevels.length === 0) return false

  const belowRoof = siblingWalledLevels.filter((l) => compareLevelsVertically(l, roofLevel) <= 0)
  const hostLevel =
    belowRoof.length > 0 ? belowRoof[belowRoof.length - 1]! : siblingWalledLevels[siblingWalledLevels.length - 1]!
  return hostLevel.id === targetLevelId
}

function shouldAdoptRoofSegmentOntoLevelWithContext(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  ctx: RoofAdoptionContext,
  targetLevelId: string,
  roofLevel: SceneNodeLike,
  segCenterX: number,
  segCenterZ: number,
  halfX: number,
  halfZ: number,
): boolean {
  const targetLevel = getOwnNode(nodes, targetLevelId)
  if (!targetLevel) return false
  if (
    !Number.isFinite(segCenterX) ||
    !Number.isFinite(segCenterZ) ||
    !Number.isFinite(halfX) ||
    !Number.isFinite(halfZ)
  ) {
    return shouldAdoptWallLessRoofLevelWithContext(nodes, ctx, targetLevelId, roofLevel)
  }
  const safeHalfX = Math.max(0, halfX)
  const safeHalfZ = Math.max(0, halfZ)
  const targetBuilding = resolveBuildingForLevelFromContext(nodes, ctx, targetLevel)
  const roofBuilding = resolveBuildingForLevelFromContext(nodes, ctx, roofLevel)
  if (!sameBuildingId(targetBuilding, roofBuilding)) return false
  if (ctx.walledLevelIds.has(roofLevel.id)) return false

  const siblingWalledLevels = ctx.levels
    .filter(
      (n) =>
        n.id !== roofLevel.id &&
        ctx.walledLevelIds.has(n.id) &&
        sameBuildingId(roofBuilding, ctx.buildingByLevelId.get(n.id) ?? null),
    )
    .sort(compareLevelsVertically)

  if (siblingWalledLevels.length === 0) return false

  const belowRoof = siblingWalledLevels.filter((l) => compareLevelsVertically(l, roofLevel) <= 0)
  const candidates = belowRoof.length > 0 ? belowRoof : siblingWalledLevels

  const minX = segCenterX - safeHalfX - ADOPTION_WALL_PAD_M
  const maxX = segCenterX + safeHalfX + ADOPTION_WALL_PAD_M
  const minZ = segCenterZ - safeHalfZ - ADOPTION_WALL_PAD_M
  const maxZ = segCenterZ + safeHalfZ + ADOPTION_WALL_PAD_M

  const overlapping = candidates.filter((lvl) => {
    const levelWalls = ctx.wallsByLevelId.get(lvl.id)
    if (!levelWalls || levelWalls.length === 0) return false
    for (let i = 0; i < levelWalls.length; i++) {
      const w = levelWalls[i]!
      if (segmentIntersectsAabb2D(w.sx, w.sz, w.ex, w.ez, minX, maxX, minZ, maxZ)) {
        return true
      }
    }
    return false
  })

  if (overlapping.length > 0) {
    return overlapping[overlapping.length - 1]!.id === targetLevelId
  }
  const hostLevel = candidates[candidates.length - 1]!
  return hostLevel.id === targetLevelId
}

/**
 * Determine whether a wall-less roof level should be adopted onto `targetLevelId`
 * (the highest walled level in the same building at or below `roofLevel`).
 */
export function shouldAdoptWallLessRoofLevel(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  targetLevelId: string,
  roofLevel: SceneNodeLike,
  opts: { readonly includeHidden?: boolean } = {},
): boolean {
  const ctx = buildRoofAdoptionContext(nodes, opts.includeHidden ?? false)
  return shouldAdoptWallLessRoofLevelWithContext(nodes, ctx, targetLevelId, roofLevel)
}

/**
 * Per-segment wall-less roof level adoption: picks the highest walled level at or below
 * `roofLevel` whose visible walls overlap the segment's XZ bounding box (padded by `0.8 m`),
 * falling back to `shouldAdoptWallLessRoofLevel` only when no walled level overlaps.
 *
 * Ensures 1-story wing roofs placed on a wall-less Roof level seat onto the 1st-floor wing
 * walls instead of floating at 2nd-floor eave elevation.
 */
export function shouldAdoptRoofSegmentOntoLevel(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  targetLevelId: string,
  roofLevel: SceneNodeLike,
  segCenterX: number,
  segCenterZ: number,
  halfX: number,
  halfZ: number,
  opts: { readonly includeHidden?: boolean } = {},
): boolean {
  const ctx = buildRoofAdoptionContext(nodes, opts.includeHidden ?? false)
  return shouldAdoptRoofSegmentOntoLevelWithContext(
    nodes,
    ctx,
    targetLevelId,
    roofLevel,
    segCenterX,
    segCenterZ,
    halfX,
    halfZ,
  )
}

/**
 * Evaluate the roof-plane surface elevation `y` of a single `CanonicalRoofSegment` at world `(wx, wz)`,
 * or `null` if `(wx, wz)` lies outside the segment's plan footprint (including eave overhang + `footprintPadM`).
 */
export function evaluateRoofSegmentSurfaceY(
  seg: CanonicalRoofSegment,
  wx: number,
  wz: number,
  opts: { readonly clampOverhangToEave?: boolean; readonly footprintPadM?: number } = {},
): number | null {
  if (!Number.isFinite(wx) || !Number.isFinite(wz)) return null
  const clampOverhangToEave = opts.clampOverhangToEave ?? false
  const padM =
    typeof opts.footprintPadM === 'number' && Number.isFinite(opts.footprintPadM) && opts.footprintPadM >= 0
      ? opts.footprintPadM
      : DEFAULT_FOOTPRINT_PAD_M

  const dx = wx - seg.cx
  const dz = wz - seg.cz
  // Exact inverse of Three.js Ry(effYaw): world = (lx*cos + lz*sin, -lx*sin + lz*cos)
  const lx = dx * seg.effCos - dz * seg.effSin
  const lz = dx * seg.effSin + dz * seg.effCos

  const { riseM, effSlopeTan } = resolveSegmentRiseAndSlope(
    seg.roofType,
    seg.width,
    seg.depth,
    seg.effWidth,
    seg.effDepth,
    seg.pitchRad,
  )

  if (seg.roofType === 'conical') {
    const r = Math.min(seg.width, seg.depth) / 2
    const dist = Math.hypot(lx, lz)
    if (dist > r + seg.overhangM + padM) return null
    if (seg.pitchRad <= FLAT_PITCH_EPS_RAD) return seg.eaveY
    const d = clampOverhangToEave ? Math.max(0, r - dist) : r - dist
    return seg.eaveY + d * effSlopeTan
  }

  const halfW = seg.effWidth / 2
  const halfRun = seg.effDepth / 2
  const hasEndOverhang =
    seg.roofType === 'hip' || seg.roofType === 'dutch' || seg.roofType === 'mansard'
  const padX = hasEndOverhang ? seg.overhangM + padM : padM
  const padZ = seg.overhangM + padM

  if (Math.abs(lx) > halfW + padX || Math.abs(lz) > halfRun + padZ) {
    return null
  }

  if (seg.roofType === 'flat' || seg.pitchRad <= FLAT_PITCH_EPS_RAD) {
    return seg.eaveY
  }

  if (seg.roofType === 'shed') {
    const dRaw = halfRun - lz
    const d = clampOverhangToEave ? Math.min(seg.effDepth, Math.max(0, dRaw)) : dRaw
    return seg.eaveY + d * effSlopeTan
  }

  if (seg.roofType === 'hip' || seg.roofType === 'dutch' || seg.roofType === 'mansard') {
    const dRaw = Math.min(halfW - Math.abs(lx), halfRun - Math.abs(lz))
    const d = clampOverhangToEave ? Math.max(0, dRaw) : dRaw
    return seg.eaveY + Math.min(riseM, d * effSlopeTan)
  }

  // gable
  const dRaw = halfRun - Math.abs(lz)
  const d = clampOverhangToEave ? Math.max(0, dRaw) : dRaw
  return seg.eaveY + d * effSlopeTan
}

/**
 * Extract all `CanonicalRoofSegment`s applicable to `levelId` (direct children plus segments
 * spatially adopted from wall-less roof levels).
 *
 * Walks the FULL cycle-safe parent chain for nested `roof` container transforms (`position` +
 * `extractNodeYawRad(rotation)`) BEFORE evaluating level scoping — even when `levelId === null`.
 */
export function extractCanonicalRoofSegments(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null,
  wallHeightM: number,
  opts: { readonly includeHidden?: boolean; readonly levelBaseY?: number } = {},
): CanonicalRoofSegment[] {
  const includeHidden = opts.includeHidden ?? false
  const levelBaseY = typeof opts.levelBaseY === 'number' && Number.isFinite(opts.levelBaseY) ? opts.levelBaseY : 0
  const safeWallHeightM = Number.isFinite(wallHeightM) ? wallHeightM : 2.7
  const isLowestOrGround = isGroundOrLowestWalledLevel(nodes, levelId, {
    excludeBasements: true,
    includeHiddenWalls: includeHidden,
  })

  let adoptionCtx: RoofAdoptionContext | null = null
  const segments: CanonicalRoofSegment[] = []

  for (const node of Object.values(nodes)) {
    if (node.type !== 'roof-segment') continue
    let anyHidden = node.visible === false

    const segPos = Array.isArray(node.position) ? node.position : undefined
    let px = typeof segPos?.[0] === 'number' && Number.isFinite(segPos[0]) ? segPos[0] : 0
    let py = typeof segPos?.[1] === 'number' && Number.isFinite(segPos[1]) ? segPos[1] : 0
    let pz = typeof segPos?.[2] === 'number' && Number.isFinite(segPos[2]) ? segPos[2] : 0
    let yaw = extractNodeYawRad(node.rotation)

    // Walk FULL cycle-safe parent chain for nested `roof` transforms BEFORE breaking on levelId
    const visited = new Set<string>([node.id])
    let curParentId: string | null =
      typeof node.parentId === 'string' && node.parentId.length > 0 ? node.parentId : null
    let enclosingLevelNode: SceneNodeLike | null = null
    let danglingLevelId: string | null = null

    while (curParentId) {
      if (visited.has(curParentId)) break
      visited.add(curParentId)
      const parent = getOwnNode(nodes, curParentId)
      if (!parent) {
        danglingLevelId = curParentId
        break
      }
      if (parent.type === 'roof') {
        if (parent.visible === false) anyHidden = true
        const rot = extractNodeYawRad(parent.rotation)
        const rp = Array.isArray(parent.position) ? parent.position : undefined
        const rpx = typeof rp?.[0] === 'number' && Number.isFinite(rp[0]) ? rp[0] : 0
        const rpy = typeof rp?.[1] === 'number' && Number.isFinite(rp[1]) ? rp[1] : 0
        const rpz = typeof rp?.[2] === 'number' && Number.isFinite(rp[2]) ? rp[2] : 0
        // Three.js Ry(rot): (x', z') = (x*cos + z*sin, -x*sin + z*cos)
        const pc = Math.cos(rot)
        const ps = Math.sin(rot)
        const nx = px * pc + pz * ps
        const nz = -px * ps + pz * pc
        px = nx + rpx
        py += rpy
        pz = nz + rpz
        yaw += rot
      } else if (parent.type === 'level') {
        enclosingLevelNode = parent
        break
      }
      curParentId = typeof parent.parentId === 'string' && parent.parentId.length > 0 ? parent.parentId : null
    }

    if (!includeHidden && anyHidden) continue

    const width = typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0.2 ? node.width : 6
    const depth = typeof node.depth === 'number' && Number.isFinite(node.depth) && node.depth > 0.2 ? node.depth : 6

    let belongsHere = false
    let adoptedFromWallLessLevel = false

    if (levelId === null) {
      belongsHere = true
    } else if (enclosingLevelNode?.id === levelId || danglingLevelId === levelId) {
      belongsHere = true
    } else if (enclosingLevelNode !== null) {
      if (!adoptionCtx) {
        adoptionCtx = buildRoofAdoptionContext(nodes, includeHidden)
      }
      const absCos = Math.abs(Math.cos(yaw))
      const absSin = Math.abs(Math.sin(yaw))
      const halfX = (width * absCos + depth * absSin) / 2
      const halfZ = (width * absSin + depth * absCos) / 2
      if (
        shouldAdoptRoofSegmentOntoLevelWithContext(
          nodes,
          adoptionCtx,
          levelId,
          enclosingLevelNode,
          px,
          pz,
          halfX,
          halfZ,
        )
      ) {
        belongsHere = true
        adoptedFromWallLessLevel = true
      }
    }

    if (!belongsHere) continue

    const roofType = normalizeRoofSegmentKind(node.roofType)
    const rawPitch =
      typeof node.pitch === 'number' && Number.isFinite(node.pitch) ? node.pitch : DEFAULT_PITCH_DEG

    let pitchDeg: number
    let pitchRad: number
    if (roofType === 'flat' || rawPitch <= 0) {
      pitchDeg = 0
      pitchRad = 0
    } else if (rawPitch > 1.4) {
      pitchDeg = Math.min(MAX_PITCH_DEG, rawPitch)
      pitchRad = (pitchDeg * Math.PI) / 180
    } else {
      pitchRad = Math.min(MAX_PITCH_RAD, rawPitch)
      pitchDeg = (pitchRad * 180) / Math.PI
    }

    const overhangM =
      typeof node.overhang === 'number' && Number.isFinite(node.overhang) && node.overhang >= 0
        ? node.overhang
        : DEFAULT_OVERHANG_M
    const segWallH =
      typeof node.wallHeight === 'number' && Number.isFinite(node.wallHeight) && node.wallHeight >= 0
        ? node.wallHeight
        : 0

    // Upper-level wing roofs directly parented to a walled upper story at py <= 0.05 seat at
    // `levelBaseY + segWallH` (top of the lower story's walls), never double-adding `wallHeightM`.
    // Roofs adopted from a wall-less upper roof story have `py` relative to that upper story's
    // floor (= top of `levelId`'s walls), so `py > 0.05` adds to `levelBaseY + safeWallHeightM`.
    const effectiveLevelId = levelId ?? enclosingLevelNode?.id ?? danglingLevelId ?? null
    const segIsLowestOrGround =
      effectiveLevelId === null
        ? true
        : effectiveLevelId === levelId
          ? isLowestOrGround
          : isGroundOrLowestWalledLevel(nodes, effectiveLevelId, {
              excludeBasements: true,
              includeHiddenWalls: includeHidden,
            })
    const isDirectUpperWingRoof = !adoptedFromWallLessLevel && !segIsLowestOrGround && py <= 0.05
    const eaveY = adoptedFromWallLessLevel
      ? levelBaseY + safeWallHeightM + (py > 0.05 ? py : 0) + segWallH
      : py > 0.05
        ? levelBaseY + py + segWallH
        : isDirectUpperWingRoof
          ? levelBaseY + segWallH
          : levelBaseY + safeWallHeightM + segWallH

    const isRidgeFollowsLongAxis =
      roofType === 'hip' || roofType === 'dutch' || roofType === 'mansard'
    const swappedAxes = isRidgeFollowsLongAxis && width < depth
    const effYaw = swappedAxes ? yaw + Math.PI / 2 : yaw
    const effWidth = swappedAxes ? depth : width
    const effDepth = swappedAxes ? width : depth

    const cos = Math.cos(yaw)
    const sin = Math.sin(yaw)
    const effCos = Math.cos(effYaw)
    const effSin = Math.sin(effYaw)

    const { riseM } = resolveSegmentRiseAndSlope(roofType, width, depth, effWidth, effDepth, pitchRad)
    const peakY = eaveY + riseM

    segments.push({
      id: node.id,
      levelId: enclosingLevelNode?.id ?? danglingLevelId ?? null,
      adoptedFromWallLessLevel,
      cx: px,
      cz: pz,
      eaveY,
      width,
      depth,
      wallHeightM: segWallH,
      pitchDeg,
      pitchRad,
      roofType,
      yaw,
      cos,
      sin,
      effWidth,
      effDepth,
      effYaw,
      effCos,
      effSin,
      peakY,
      overhangM,
    })
  }

  return segments
}

function computeLevelWallBounds2D(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null,
  includeHidden: boolean,
): XzBounds2D | null {
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY

  for (const n of Object.values(nodes)) {
    if (n.type !== 'wall') continue
    if (!includeHidden && n.visible === false) continue
    if (levelId && !belongsToLevel(nodes, n, levelId)) continue
    if (!Array.isArray(n.start) || !Array.isArray(n.end)) continue
    const rawSx = n.start[0]
    const rawSz = n.start[1]
    const rawEx = n.end[0]
    const rawEz = n.end[1]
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
      continue
    }
    const sx = rawSx
    const sz = rawSz
    const ex = rawEx
    const ez = rawEz
    if (sx < minX) minX = sx
    if (sx > maxX) maxX = sx
    if (ex < minX) minX = ex
    if (ex > maxX) maxX = ex
    if (sz < minZ) minZ = sz
    if (sz > maxZ) maxZ = sz
    if (ez < minZ) minZ = ez
    if (ez > maxZ) maxZ = ez
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minZ) || maxX - minX < 0.1 || maxZ - minZ < 0.1) {
    return null
  }
  return { minX, maxX, minZ, maxZ }
}

function resolveFallbackPitchRiseOver12(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null,
  explicitOverride: number | undefined,
  includeHidden = false,
): number {
  if (typeof explicitOverride === 'number' && Number.isFinite(explicitOverride) && explicitOverride >= 0) {
    return explicitOverride
  }
  for (const n of Object.values(nodes)) {
    if (n.type !== 'structural:assembly') continue
    if (!includeHidden && n.visible === false) continue
    if (levelId && !belongsToLevel(nodes, n, levelId)) continue
    const r = n.roofPitchRise
    if (typeof r === 'number' && Number.isFinite(r) && r >= 0) {
      return r
    }
  }
  return 6
}

/**
 * Compile the single authoritative `LevelRoofShell` for `levelId` (`INV-MEP-05`).
 */
export function compileLevelRoofShell(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null,
  wallHeightM: number,
  opts: CompileRoofShellOptions = {},
): LevelRoofShell {
  const includeHidden = opts.includeHidden ?? false
  const clampOverhangToEave = opts.clampOverhangToEave ?? false
  const footprintPadM =
    typeof opts.footprintPadM === 'number' && Number.isFinite(opts.footprintPadM) && opts.footprintPadM >= 0
      ? opts.footprintPadM
      : DEFAULT_FOOTPRINT_PAD_M
  const levelBaseY = typeof opts.levelBaseY === 'number' && Number.isFinite(opts.levelBaseY) ? opts.levelBaseY : 0
  const safeWallHeightM = Number.isFinite(wallHeightM) ? wallHeightM : 2.7
  const baseEaveY = levelBaseY + safeWallHeightM

  const segments = extractCanonicalRoofSegments(nodes, levelId, safeWallHeightM, {
    includeHidden,
    levelBaseY,
  })

  const isHighestWalled = isHighestWalledLevelInBuilding(nodes, levelId, {
    includeHiddenWalls: includeHidden,
  })
  const hasRoofAbove = isHighestWalled || segments.length > 0

  const fallbackPitchRiseOver12 = resolveFallbackPitchRiseOver12(
    nodes,
    levelId,
    opts.fallbackPitchRiseOver12,
    includeHidden,
  )

  const isFlatRoof =
    segments.length > 0
      ? segments.every((s) => s.roofType === 'flat' || s.pitchRad <= FLAT_PITCH_EPS_RAD)
      : fallbackPitchRiseOver12 <= 1e-4

  const fallbackBounds: XzBounds2D | null =
    opts.wallBounds &&
    Number.isFinite(opts.wallBounds.minX) &&
    Number.isFinite(opts.wallBounds.maxX) &&
    Number.isFinite(opts.wallBounds.minZ) &&
    Number.isFinite(opts.wallBounds.maxZ) &&
    opts.wallBounds.maxX - opts.wallBounds.minX >= 0.1 &&
    opts.wallBounds.maxZ - opts.wallBounds.minZ >= 0.1
      ? opts.wallBounds
      : computeLevelWallBounds2D(nodes, levelId, includeHidden)

  const spanX = fallbackBounds ? Math.max(0.5, fallbackBounds.maxX - fallbackBounds.minX) : 0
  const spanZ = fallbackBounds ? Math.max(0.5, fallbackBounds.maxZ - fallbackBounds.minZ) : 0
  const ridgeAlongX = spanX >= spanZ
  const halfSpan = (ridgeAlongX ? spanZ : spanX) / 2
  const ridgeCenter = fallbackBounds
    ? ridgeAlongX
      ? (fallbackBounds.minZ + fallbackBounds.maxZ) / 2
      : (fallbackBounds.minX + fallbackBounds.maxX) / 2
    : 0
  const syntheticSlope = fallbackPitchRiseOver12 / 12
  const allowSyntheticGable =
    hasRoofAbove &&
    isHighestWalled &&
    !isFlatRoof &&
    syntheticSlope > 1e-4 &&
    fallbackBounds !== null

  const syntheticGableY = (x: number, z: number): number => {
    if (!allowSyntheticGable || !fallbackBounds || !Number.isFinite(x) || !Number.isFinite(z)) return baseEaveY
    if (ridgeAlongX) {
      if (x < fallbackBounds.minX - 1e-6 || x > fallbackBounds.maxX + 1e-6) return baseEaveY
    } else if (z < fallbackBounds.minZ - 1e-6 || z > fallbackBounds.maxZ + 1e-6) {
      return baseEaveY
    }
    const distFromRidge = Math.abs((ridgeAlongX ? z : x) - ridgeCenter)
    const riseM = Math.max(0, halfSpan - distFromRidge) * syntheticSlope
    return baseEaveY + riseM
  }

  let maxRidgeY: number
  if (segments.length > 0) {
    maxRidgeY = segments[0]!.peakY
    for (let i = 1; i < segments.length; i++) {
      const p = segments[i]!.peakY
      if (p > maxRidgeY) maxRidgeY = p
    }
  } else if (allowSyntheticGable) {
    maxRidgeY = baseEaveY + halfSpan * syntheticSlope
  } else {
    maxRidgeY = baseEaveY
  }

  const evalOpts = { clampOverhangToEave, footprintPadM }

  const roofSurfaceY = (x: number, z: number): number | null => {
    if (segments.length === 0) return null
    let bestY: number | null = null
    for (const seg of segments) {
      const sy = evaluateRoofSegmentSurfaceY(seg, x, z, evalOpts)
      if (sy !== null && (bestY === null || sy > bestY)) {
        bestY = sy
      }
    }
    return bestY
  }

  const roofEnvelopeY = (x: number, z: number): number => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return baseEaveY
    const explicitY = roofSurfaceY(x, z)
    if (explicitY !== null) return explicitY
    if (allowSyntheticGable) {
      const synthY = syntheticGableY(x, z)
      return segments.length > 0 ? Math.min(maxRidgeY, synthY) : synthY
    }
    return baseEaveY
  }

  const minRoofYOverAabb = (minX: number, maxX: number, minZ: number, maxZ: number): number => {
    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(minZ) ||
      !Number.isFinite(maxZ)
    ) {
      return baseEaveY
    }
    const x0 = Math.min(minX, maxX)
    const x1 = Math.max(minX, maxX)
    const z0 = Math.min(minZ, maxZ)
    const z1 = Math.max(minZ, maxZ)
    if (x1 - x0 < 1e-4 && z1 - z0 < 1e-4) {
      return roofEnvelopeY(x0, z0)
    }
    const maxSpan = Math.max(x1 - x0, z1 - z0)
    const gridDivs =
      segments.length > 0 ? Math.max(4, Math.min(24, Math.ceil(maxSpan / 0.5))) : 2
    let minY = Number.POSITIVE_INFINITY
    for (let ix = 0; ix <= gridDivs; ix++) {
      const sx = x0 + ((x1 - x0) * ix) / gridDivs
      for (let iz = 0; iz <= gridDivs; iz++) {
        const sz = z0 + ((z1 - z0) * iz) / gridDivs
        const ry = roofEnvelopeY(sx, sz)
        if (ry < minY) minY = ry
      }
    }
    return minY
  }

  const isPathClearOfRoof = (path: readonly Vec3[], halfV: number, clearanceM = 0.14): boolean => {
    if (path.length === 0) return true
    for (let i = 0; i < path.length; i++) {
      if (!isVec3(path[i])) return false
    }
    if (!hasRoofAbove) return true
    const safeHalfV = Number.isFinite(halfV) ? Math.max(0, halfV) : 0
    const safeClearance = Number.isFinite(clearanceM) ? clearanceM : 0.14
    const topOffset = safeHalfV + safeClearance

    if (path.length === 1) {
      const pt = path[0]!
      return pt[1] + topOffset <= roofEnvelopeY(pt[0], pt[2]) + 1e-6
    }

    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i]!
      const b = path[i + 1]!
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
      if (!Number.isFinite(segLen)) return false
      const rawSteps = segLen / PATH_SAMPLE_STEP_M
      if (!Number.isFinite(rawSteps)) return false
      const steps = Math.max(2, Math.min(1024, Math.ceil(rawSteps)))
      for (let s = 0; s <= steps; s++) {
        const t = s / steps
        const px = a[0] + (b[0] - a[0]) * t
        const py = a[1] + (b[1] - a[1]) * t
        const pz = a[2] + (b[2] - a[2]) * t
        if (py + topOffset > roofEnvelopeY(px, pz) + 1e-6) {
          return false
        }
      }
    }
    return true
  }

  const safeGableCorridorHalfWidth = (y: number, clearanceM = 0.08): number | null => {
    if (!hasRoofAbove) return null
    if (!Number.isFinite(y)) return 0
    if (isFlatRoof) return 0
    const safeClearance = Number.isFinite(clearanceM) ? clearanceM : 0.08

    if (segments.length > 0) {
      let bestHalfWidth = 0
      for (const seg of segments) {
        const { riseM, effSlopeTan } = resolveSegmentRiseAndSlope(
          seg.roofType,
          seg.width,
          seg.depth,
          seg.effWidth,
          seg.effDepth,
          seg.pitchRad,
        )
        if (riseM <= 1e-4 || effSlopeTan <= 1e-4) continue
        const halfRun =
          seg.roofType === 'conical' ? Math.min(seg.width, seg.depth) / 2 : seg.effDepth / 2
        const neededRise = y + safeClearance - seg.eaveY
        let segHalfW: number
        if (neededRise <= 0) {
          segHalfW = halfRun
        } else if (neededRise > riseM) {
          segHalfW = 0
        } else if (seg.roofType === 'shed') {
          segHalfW = Math.max(0, (seg.effDepth - neededRise / effSlopeTan) / 2)
        } else {
          segHalfW = Math.max(0, halfRun - neededRise / effSlopeTan)
        }
        if (segHalfW > bestHalfWidth) bestHalfWidth = segHalfW
      }
      return bestHalfWidth
    }

    if (!allowSyntheticGable) return null
    const neededRise = y + safeClearance - baseEaveY
    if (neededRise <= 0) return halfSpan
    return Math.max(0, halfSpan - neededRise / syntheticSlope)
  }

  return {
    levelId,
    wallHeightM: safeWallHeightM,
    segments,
    hasRoofAbove,
    isFlatRoof,
    maxRidgeY,
    fallbackBounds,
    fallbackPitchRiseOver12,
    roofSurfaceY,
    roofEnvelopeY,
    minRoofYOverAabb,
    isPathClearOfRoof,
    safeGableCorridorHalfWidth,
  }
}
