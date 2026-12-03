/**
 * Single authoritative Level / Story Hierarchy & Height Resolution (`INV-MEP-04`).
 *
 * Permanently eliminates the `baseElevation: 0` trap by always ranking explicit `level`
 * storey ordinal BEFORE `elevation` / `baseElevation` / `index`.
 */

import type { SceneNodeLike } from '../types'

export type ResolveLevelOptions = {
  /**
   * When `true` (default), returns a dangling `parentId` string when `nodes[parentId]` is absent
   * (supports synthetic unit-test scenes without explicit `level` nodes).
   * Pass `false` to require an actual `type === 'level'` node in `nodes`.
   */
  readonly allowDanglingParentId?: boolean
}

export type BelongsToLevelOptions = {
  /**
   * When `true`, nodes with `parentId == null` are accepted into any requested `levelId`
   * (preserves flat-scene compatibility in legacy Electrical tests). Default: `false`.
   */
  readonly includeUnparented?: boolean
}

export type ResolveLevelHeightOptions = {
  /** Optional minimum floor clamp in meters (e.g., `2.2` for HVAC ceiling sanity). */
  readonly minClampM?: number
  /** Fallback height when neither walls nor level define one. Default: `2.7`. */
  readonly defaultHeightM?: number
  /** Whether to include `visible === false` walls when computing max wall height. Default: `false`. */
  readonly includeHiddenWalls?: boolean
  /** Whether unparented walls count toward `levelId`. Default: `false`. */
  readonly includeUnparentedWalls?: boolean
}

export type LowerWalledLevelsSummary = {
  readonly cumulativeBelowHeightM: number
  readonly lowerLevelIds: readonly string[]
  readonly groundLevelId: string | null
}

/**
 * Walk `parentId` chain with cycle protection to find the enclosing `level` node ID.
 */
function getOwnNode(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  id: string | null | undefined,
): SceneNodeLike | undefined {
  return typeof id === 'string' && id.length > 0 && Object.hasOwn(nodes, id) ? nodes[id] : undefined
}

export function resolveNodeLevelId(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  node: SceneNodeLike,
  options: ResolveLevelOptions = {},
): string | null {
  const allowDangling = options.allowDanglingParentId ?? true
  if (node.type === 'level') return node.id

  const visited = new Set<string>([node.id])
  let cur: SceneNodeLike | undefined = node
  while (cur?.parentId) {
    const pid: string = cur.parentId
    if (visited.has(pid)) break
    visited.add(pid)
    const parent: SceneNodeLike | undefined = getOwnNode(nodes, pid)
    if (!parent) {
      return allowDangling ? pid : null
    }
    if (parent.type === 'level') return parent.id
    cur = parent
  }
  return null
}

/**
 * Determine whether `node` belongs to `levelId`.
 * When `levelId` is `null` or `undefined`, returns `true` (unscoped scene).
 */
export function belongsToLevel(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  node: SceneNodeLike,
  levelId: string | null | undefined,
  options: BelongsToLevelOptions = {},
): boolean {
  if (!levelId) return true
  if (node.type === 'level') return node.id === levelId

  const visited = new Set<string>([node.id])
  let cur: SceneNodeLike | undefined = node
  while (cur?.parentId) {
    const pid: string = cur.parentId
    if (visited.has(pid)) break
    visited.add(pid)
    const parent: SceneNodeLike | undefined = getOwnNode(nodes, pid)
    if (!parent) return pid === levelId
    if (parent.type === 'level') return parent.id === levelId
    cur = parent
  }

  if (options.includeUnparented && (node.parentId == null || node.parentId === '')) {
    return true
  }
  return false
}

/**
 * Resolve the owning `building` node ID for a level (normalizing empty string `""` to `null`).
 */
export function resolveLevelBuildingId(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  level: SceneNodeLike | undefined,
): string | null {
  if (!level) return null
  if (typeof level.parentId === 'string' && level.parentId.length > 0) {
    const p = getOwnNode(nodes, level.parentId)
    if (p?.type === 'building') return p.id
  }
  for (const n of Object.values(nodes)) {
    if (n.type === 'building' && Array.isArray(n.children) && n.children.includes(level.id)) {
      return n.id
    }
  }
  return typeof level.parentId === 'string' && level.parentId.length > 0 ? level.parentId : null
}

/**
 * Whether two level nodes belong to the same building scope.
 * When `strictNullBuilding` is `false` (default), a `null`-parented level matches a
 * building-parented level (matching `elc`/`hvac`/`str`); when `true`, both must match exactly.
 */
export function areLevelsInSameBuilding(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  a: SceneNodeLike,
  b: SceneNodeLike,
  strictNullBuilding = false,
): boolean {
  const bA = resolveLevelBuildingId(nodes, a)
  const bB = resolveLevelBuildingId(nodes, b)
  if (strictNullBuilding) return bA === bB
  if (bA && bB && bA !== bB) return false
  return true
}

/**
 * Canonical vertical story sort ordinal (`INV-MEP-04`).
 *
 * Always prioritizes explicit `level` storey ordinal BEFORE `elevation` / `baseElevation` / `index`,
 * because Pascal levels default to `baseElevation: 0` on every story.
 */
export function levelSortOrder(level: SceneNodeLike | undefined): number {
  if (!level) return 0
  if (typeof level.level === 'number' && Number.isFinite(level.level)) return level.level
  if (typeof level.elevation === 'number' && Number.isFinite(level.elevation)) return level.elevation
  if (typeof level.baseElevation === 'number' && Number.isFinite(level.baseElevation)) {
    return level.baseElevation
  }
  if (typeof level.index === 'number' && Number.isFinite(level.index)) return level.index
  return 0
}

const QUANTIZE_LIMIT = 1e9

function normalizeVerticalScalar(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function compareVerticalScalars(aRaw: unknown, bRaw: unknown): number {
  const a = normalizeVerticalScalar(aRaw)
  const b = normalizeVerticalScalar(bRaw)
  if (Math.abs(a) < QUANTIZE_LIMIT && Math.abs(b) < QUANTIZE_LIMIT) {
    const diff = Math.round(a * 1e6) - Math.round(b * 1e6)
    return diff !== 0 ? diff / 1e6 : 0
  }
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Strict vertical comparator between two level nodes (`< 0` means `a` is below `b`).
 * Uses a canonical quantized 4-tuple `[levelSortOrder, elevation, baseElevation, index]`
 * so ordering is strictly transitive and overflow-free (a valid strict weak ordering for
 * `Array.prototype.sort`) while always ranking explicit `level` ordinal before
 * `elevation` / `baseElevation` / `index` (`INV-MEP-04`).
 */
export function compareLevelsVertically(
  a: SceneNodeLike | undefined,
  b: SceneNodeLike | undefined,
): number {
  if (!a && !b) return 0
  if (!a) return -1
  if (!b) return 1

  const pDiff = compareVerticalScalars(levelSortOrder(a), levelSortOrder(b))
  if (pDiff !== 0) return pDiff

  const eDiff = compareVerticalScalars(a.elevation, b.elevation)
  if (eDiff !== 0) return eDiff

  const bDiff = compareVerticalScalars(a.baseElevation, b.baseElevation)
  if (bDiff !== 0) return bDiff

  const iDiff = compareVerticalScalars(a.index, b.index)
  if (iDiff !== 0) return iDiff

  return 0
}

/**
 * Single-pass O(N) index of building ownership, walled levels, and max wall heights
 * used internally to avoid O(L * N) nested `Object.values(nodes)` scans.
 */
type LevelHierarchyIndex = {
  readonly levels: readonly SceneNodeLike[]
  readonly buildingByLevelId: ReadonlyMap<string, string | null>
  readonly walledLevelIds: ReadonlySet<string>
  readonly maxWallHeightByLevel: ReadonlyMap<string, number>
  readonly maxHiddenWallHeightByLevel: ReadonlyMap<string, number>
}

function sameBuildingId(
  bA: string | null,
  bB: string | null,
  strictNullBuilding: boolean,
): boolean {
  if (strictNullBuilding) return bA === bB
  if (bA && bB && bA !== bB) return false
  return true
}

const levelHierarchyCache = new WeakMap<
  Readonly<Record<string, SceneNodeLike>>,
  { visible?: LevelHierarchyIndex; all?: LevelHierarchyIndex }
>()

function buildLevelHierarchyIndex(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  includeHiddenWalls: boolean,
): LevelHierarchyIndex {
  let entry = levelHierarchyCache.get(nodes)
  if (!entry) {
    entry = {}
    levelHierarchyCache.set(nodes, entry)
  }
  const cached = includeHiddenWalls ? entry.all : entry.visible
  if (cached) return cached

  const levels: SceneNodeLike[] = []
  const buildingByChildLevel = new Map<string, string>()
  const walledLevelIds = new Set<string>()
  const maxWallHeightByLevel = new Map<string, number>()
  const maxHiddenWallHeightByLevel = new Map<string, number>()

  for (const n of Object.values(nodes)) {
    if (n.type === 'level') {
      levels.push(n)
    } else if (n.type === 'building' && Array.isArray(n.children)) {
      for (const cid of n.children) {
        if (!buildingByChildLevel.has(cid)) {
          buildingByChildLevel.set(cid, n.id)
        }
      }
    } else if (n.type === 'wall') {
      const lid = resolveNodeLevelId(nodes, n, { allowDanglingParentId: false })
      if (!lid) continue
      const h = n.height
      const validFullHeight = typeof h === 'number' && Number.isFinite(h) && h > 1.5 && h <= 12
      if (n.visible === false && !includeHiddenWalls) {
        if (validFullHeight) {
          const prevHidden = maxHiddenWallHeightByLevel.get(lid) ?? 0
          if (h > prevHidden) maxHiddenWallHeightByLevel.set(lid, h)
        }
        continue
      }
      walledLevelIds.add(lid)
      if (validFullHeight) {
        const prev = maxWallHeightByLevel.get(lid) ?? 0
        if (h > prev) maxWallHeightByLevel.set(lid, h)
      }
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

  const idx: LevelHierarchyIndex = {
    levels,
    buildingByLevelId,
    walledLevelIds,
    maxWallHeightByLevel,
    maxHiddenWallHeightByLevel,
  }
  if (includeHiddenWalls) {
    entry.all = idx
  } else {
    entry.visible = idx
  }
  return idx
}

/** True when a level represents a below-grade basement story (`level < 0` or elevation `< -0.5 m`). */
export function isBasementLevel(level: SceneNodeLike | undefined): boolean {
  if (!level) return false
  if (typeof level.level === 'number' && Number.isFinite(level.level) && level.level < 0) return true
  if (typeof level.baseElevation === 'number' && Number.isFinite(level.baseElevation) && level.baseElevation < -0.5) {
    return true
  }
  if (typeof level.elevation === 'number' && Number.isFinite(level.elevation) && level.elevation < -0.5) {
    return true
  }
  return false
}

/** True when `levelId` has at least one wall node (excluding `visible === false` unless `includeHidden`). */
export function levelHasWalls(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string,
  includeHidden = false,
): boolean {
  for (const n of Object.values(nodes)) {
    if (n.type !== 'wall') continue
    if (!includeHidden && n.visible === false) continue
    if (belongsToLevel(nodes, n, levelId)) return true
  }
  return false
}

/**
 * Resolve a single wall's physical height in meters (`wall.height` -> parent `level.height` -> `fallbackM`).
 *
 * Defaults `fallbackM` to `2.55 m` (standard stud-framing rough wall height), intentionally distinct
 * from `resolveLevelHeightM`'s `2.7 m` full story floor-to-ceiling default.
 */
export function resolveWallHeightM(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  wall: SceneNodeLike,
  fallbackM = 2.55,
): number {
  if (typeof wall.height === 'number' && Number.isFinite(wall.height) && wall.height > 0.5 && wall.height <= 12) {
    return wall.height
  }
  const lvlId = resolveNodeLevelId(nodes, wall)
  const lvl = getOwnNode(nodes, lvlId)
  if (lvl && typeof lvl.height === 'number' && Number.isFinite(lvl.height) && lvl.height > 1.5 && lvl.height <= 12) {
    return lvl.height
  }
  return fallbackM
}

/**
 * Single authoritative level height resolver across all 4 trades.
 * Prefers max explicit wall height in `(1.5, 12]` on the level, then `level.height` in `(1.5, 12]`,
 * then hidden wall height in `(1.5, 12]` (preserving Framing X-Ray height when drywall is hidden
 * and `level.height` is omitted), then `defaultHeightM` (`2.7 m`), optionally clamped at `minClampM`.
 */
export function resolveLevelHeightM(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null | undefined = null,
  options: ResolveLevelHeightOptions = {},
): number {
  const defaultHeightM = options.defaultHeightM ?? 2.7
  const includeHiddenWalls = options.includeHiddenWalls ?? false
  const includeUnparentedWalls = options.includeUnparentedWalls ?? false

  let maxWallH = 0
  let maxHiddenWallH = 0
  for (const n of Object.values(nodes)) {
    if (n.type !== 'wall') continue
    if (levelId && !belongsToLevel(nodes, n, levelId, { includeUnparented: includeUnparentedWalls })) {
      continue
    }
    const h = n.height
    if (typeof h !== 'number' || !Number.isFinite(h) || h <= 1.5 || h > 12) continue
    if (n.visible === false) {
      if (includeHiddenWalls) {
        if (h > maxWallH) maxWallH = h
      } else if (h > maxHiddenWallH) {
        maxHiddenWallH = h
      }
    } else if (h > maxWallH) {
      maxWallH = h
    }
  }

  let resolved = maxWallH
  if (resolved <= 0) {
    let lh: number | undefined
    if (levelId) {
      const raw = getOwnNode(nodes, levelId)?.height
      if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1.5 && raw <= 12) {
        lh = raw
      }
    } else {
      let maxLevelH = 0
      for (const n of Object.values(nodes)) {
        if (n.type !== 'level') continue
        const h = n.height
        if (typeof h === 'number' && Number.isFinite(h) && h > 1.5 && h <= 12 && h > maxLevelH) {
          maxLevelH = h
        }
      }
      if (maxLevelH > 0) lh = maxLevelH
    }
    if (lh !== undefined) {
      resolved = lh
    } else if (maxHiddenWallH > 0) {
      resolved = maxHiddenWallH
    } else {
      resolved = defaultHeightM
    }
  }

  if (typeof options.minClampM === 'number' && Number.isFinite(options.minClampM)) {
    return Math.max(options.minClampM, resolved)
  }
  return resolved
}

/**
 * Return all walled sibling levels strictly below `levelId` in the same building,
 * sorted bottom-to-top.
 */
export function getLowerWalledLevelIds(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null | undefined,
  options: {
    readonly excludeBasements?: boolean
    readonly includeHiddenWalls?: boolean
    readonly strictNullBuilding?: boolean
  } = {},
): string[] {
  if (!levelId) return []
  const cur = getOwnNode(nodes, levelId)
  if (!cur || cur.type !== 'level') return []

  const excludeBasements = options.excludeBasements ?? false
  const includeHiddenWalls = options.includeHiddenWalls ?? false
  const strictNullBuilding = options.strictNullBuilding ?? false

  const idx = buildLevelHierarchyIndex(nodes, includeHiddenWalls)
  const curBuildingId = idx.buildingByLevelId.get(levelId) ?? null

  const lower: SceneNodeLike[] = []
  for (const n of idx.levels) {
    if (n.id === levelId) continue
    if (!sameBuildingId(curBuildingId, idx.buildingByLevelId.get(n.id) ?? null, strictNullBuilding)) {
      continue
    }
    if (excludeBasements && isBasementLevel(n)) continue
    if (compareLevelsVertically(n, cur) >= 0) continue
    if (!idx.walledLevelIds.has(n.id)) continue
    lower.push(n)
  }

  lower.sort(compareLevelsVertically)
  return lower.map((l) => l.id)
}

/**
 * Return summary of walled levels below `levelId` plus cumulative stacked height
 * (used by HVAC to seat upper-story condensers on grade and route multi-story linesets).
 */
export function resolveLowerWalledLevelsSummary(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null | undefined,
  options: { readonly excludeBasements?: boolean; readonly includeHiddenWalls?: boolean } = {},
): LowerWalledLevelsSummary {
  if (!levelId) {
    return { cumulativeBelowHeightM: 0, lowerLevelIds: [], groundLevelId: null }
  }
  const cur = getOwnNode(nodes, levelId)
  if (!cur || cur.type !== 'level') {
    return { cumulativeBelowHeightM: 0, lowerLevelIds: [], groundLevelId: null }
  }

  const excludeBasements = options.excludeBasements ?? true
  const includeHiddenWalls = options.includeHiddenWalls ?? false
  const idx = buildLevelHierarchyIndex(nodes, includeHiddenWalls)
  const curBuildingId = idx.buildingByLevelId.get(levelId) ?? null

  const lower: SceneNodeLike[] = []
  for (const n of idx.levels) {
    if (n.id === levelId) continue
    if (!sameBuildingId(curBuildingId, idx.buildingByLevelId.get(n.id) ?? null, false)) continue
    if (excludeBasements && isBasementLevel(n)) continue
    if (compareLevelsVertically(n, cur) >= 0) continue
    if (!idx.walledLevelIds.has(n.id)) continue
    lower.push(n)
  }

  lower.sort(compareLevelsVertically)
  const lowerLevelIds = lower.map((l) => l.id)

  let cumulativeBelowHeightM = 0
  for (const lvl of lower) {
    const maxWallH = idx.maxWallHeightByLevel.get(lvl.id) ?? 0
    const maxHiddenWallH = idx.maxHiddenWallHeightByLevel.get(lvl.id) ?? 0
    if (maxWallH > 0) {
      cumulativeBelowHeightM += maxWallH
    } else if (typeof lvl.height === 'number' && Number.isFinite(lvl.height) && lvl.height > 1.5 && lvl.height <= 12) {
      cumulativeBelowHeightM += lvl.height
    } else if (maxHiddenWallH > 0) {
      // Framing X-Ray fallback: match `resolveLevelHeightM` when visible walls are pony/curb walls
      cumulativeBelowHeightM += maxHiddenWallH
    } else {
      cumulativeBelowHeightM += 2.7
    }
  }
  return {
    cumulativeBelowHeightM,
    lowerLevelIds,
    groundLevelId: lowerLevelIds[0] ?? null,
  }
}

/**
 * True when `levelId` is the ground / lowest walled story in its building.
 */
export function isGroundOrLowestWalledLevel(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null | undefined,
  options: { readonly excludeBasements?: boolean; readonly includeHiddenWalls?: boolean } = {},
): boolean {
  if (!levelId) return true
  const cur = getOwnNode(nodes, levelId)
  if (!cur || cur.type !== 'level') return true
  const lower = getLowerWalledLevelIds(nodes, levelId, {
    excludeBasements: options.excludeBasements ?? false,
    includeHiddenWalls: options.includeHiddenWalls ?? false,
  })
  return lower.length === 0
}

/**
 * True when `levelId` has NO walled sibling level strictly above it in the same building.
 */
export function isHighestWalledLevelInBuilding(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null | undefined,
  options: { readonly includeHiddenWalls?: boolean } = {},
): boolean {
  if (!levelId) return true
  const cur = getOwnNode(nodes, levelId)
  if (!cur || cur.type !== 'level') return true
  const includeHiddenWalls = options.includeHiddenWalls ?? false

  const idx = buildLevelHierarchyIndex(nodes, includeHiddenWalls)
  const curBuildingId = idx.buildingByLevelId.get(levelId) ?? null

  for (const n of idx.levels) {
    if (n.id === levelId) continue
    if (!sameBuildingId(curBuildingId, idx.buildingByLevelId.get(n.id) ?? null, false)) continue
    if (compareLevelsVertically(n, cur) <= 0) continue
    if (idx.walledLevelIds.has(n.id)) return false
  }
  return true
}

/**
 * Return the highest walled sibling level strictly below `levelId` (the immediate lower story).
 */
export function findImmediateLowerWalledLevel(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null | undefined,
  options: { readonly includeHiddenWalls?: boolean } = {},
): SceneNodeLike | null {
  const lowerIds = getLowerWalledLevelIds(nodes, levelId, {
    excludeBasements: false,
    includeHiddenWalls: options.includeHiddenWalls ?? false,
  })
  const last = lowerIds[lowerIds.length - 1]
  return last ? (getOwnNode(nodes, last) ?? null) : null
}
