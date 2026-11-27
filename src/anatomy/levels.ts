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
    const parent: SceneNodeLike | undefined = nodes[pid]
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
    if (pid === levelId) return true
    if (visited.has(pid)) break
    visited.add(pid)
    const parent: SceneNodeLike | undefined = nodes[pid]
    if (!parent) return false
    if (parent.type === 'level') return parent.id === levelId
    cur = parent
  }

  if (options.includeUnparented && node.parentId == null) {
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
    const p = nodes[level.parentId]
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

/**
 * Strict vertical comparator between two level nodes (`< 0` means `a` is below `b`).
 * Ranks `level` ordinal first, breaking ties with `elevation`, then `baseElevation`, then `index`.
 */
export function compareLevelsVertically(
  a: SceneNodeLike | undefined,
  b: SceneNodeLike | undefined,
): number {
  if (!a && !b) return 0
  if (!a) return -1
  if (!b) return 1

  const aLvl = typeof a.level === 'number' && Number.isFinite(a.level) ? a.level : null
  const bLvl = typeof b.level === 'number' && Number.isFinite(b.level) ? b.level : null
  if (aLvl !== null && bLvl !== null && Math.abs(aLvl - bLvl) > 1e-6) {
    return aLvl - bLvl
  }

  const aElev = typeof a.elevation === 'number' && Number.isFinite(a.elevation) ? a.elevation : null
  const bElev = typeof b.elevation === 'number' && Number.isFinite(b.elevation) ? b.elevation : null
  if (aElev !== null && bElev !== null && Math.abs(aElev - bElev) > 1e-6) {
    return aElev - bElev
  }

  const aBase = typeof a.baseElevation === 'number' && Number.isFinite(a.baseElevation) ? a.baseElevation : null
  const bBase = typeof b.baseElevation === 'number' && Number.isFinite(b.baseElevation) ? b.baseElevation : null
  if (aBase !== null && bBase !== null && Math.abs(aBase - bBase) > 1e-6) {
    return aBase - bBase
  }

  return levelSortOrder(a) - levelSortOrder(b)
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
  const lvl = lvlId ? nodes[lvlId] : undefined
  if (lvl && typeof lvl.height === 'number' && Number.isFinite(lvl.height) && lvl.height > 1.5 && lvl.height <= 12) {
    return lvl.height
  }
  return fallbackM
}

/**
 * Single authoritative level height resolver across all 4 trades.
 * Prefers max explicit wall height in `(1.5, 12]` on the level, then `level.height` in `(1.5, 12]`,
 * then `defaultHeightM` (`2.7 m`), optionally clamped at `minClampM`.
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
  for (const n of Object.values(nodes)) {
    if (n.type !== 'wall') continue
    if (!includeHiddenWalls && n.visible === false) continue
    if (levelId && !belongsToLevel(nodes, n, levelId, { includeUnparented: includeUnparentedWalls })) {
      continue
    }
    const h = n.height
    if (typeof h === 'number' && Number.isFinite(h) && h > 1.5 && h <= 12 && h > maxWallH) {
      maxWallH = h
    }
  }

  let resolved = maxWallH
  if (resolved <= 0) {
    const levelNode = levelId
      ? nodes[levelId]
      : Object.values(nodes).find(
          (n) => n.type === 'level' && typeof n.height === 'number' && n.height > 1.5 && n.height <= 12,
        )
    const lh = levelNode?.height
    if (typeof lh === 'number' && Number.isFinite(lh) && lh > 1.5 && lh <= 12) {
      resolved = lh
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
  const cur = nodes[levelId]
  if (!cur || cur.type !== 'level') return []

  const excludeBasements = options.excludeBasements ?? false
  const includeHiddenWalls = options.includeHiddenWalls ?? false
  const strictNullBuilding = options.strictNullBuilding ?? false

  const lower: SceneNodeLike[] = []
  for (const n of Object.values(nodes)) {
    if (n.type !== 'level' || n.id === levelId) continue
    if (!areLevelsInSameBuilding(nodes, cur, n, strictNullBuilding)) continue
    if (excludeBasements && isBasementLevel(n)) continue
    if (compareLevelsVertically(n, cur) >= 0) continue
    if (!levelHasWalls(nodes, n.id, includeHiddenWalls)) continue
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
  const lowerLevelIds = getLowerWalledLevelIds(nodes, levelId, {
    excludeBasements: options.excludeBasements ?? true,
    includeHiddenWalls: options.includeHiddenWalls ?? false,
  })
  let cumulativeBelowHeightM = 0
  for (const lid of lowerLevelIds) {
    cumulativeBelowHeightM += resolveLevelHeightM(nodes, lid, {
      includeHiddenWalls: options.includeHiddenWalls ?? false,
    })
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
  const cur = nodes[levelId]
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
  const cur = nodes[levelId]
  if (!cur || cur.type !== 'level') return true
  const includeHiddenWalls = options.includeHiddenWalls ?? false

  for (const n of Object.values(nodes)) {
    if (n.type !== 'level' || n.id === levelId) continue
    if (!areLevelsInSameBuilding(nodes, cur, n, false)) continue
    if (compareLevelsVertically(n, cur) <= 0) continue
    if (levelHasWalls(nodes, n.id, includeHiddenWalls)) return false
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
  return last ? (nodes[last] ?? null) : null
}
