/**
 * Canonical Wall & 3D Opening Keepout Prism Extractor (`INV-MEP-01`, `INV-MEP-06`).
 *
 * Unifies:
 * - Native Pascal `door`/`window` nodes AND legacy wall-attached `type === 'item'` openings
 *   (`asset.category` or `name`/`asset.id` regex).
 * - Unclamped `rawSillYM >= 0` (preserving `0 m` floor-to-ceiling storefront glass for NEC 210.52(A)(2)(1))
 *   alongside `framedSillYM = Math.max(0.08, rawSillYM)` for IRC cripple-stud framing.
 * - Exact 3D wall-local `OrientedPrismY` keepout prisms for axis-aligned and diagonal walls.
 *
 * Pure framework-free TypeScript: zero React, Three.js, `@pascal-app/*`, Next, Zod, or `node:*`.
 */

import {
  type OrientedPrismY,
  type SceneNodeLike,
  type Vec2,
  type Vec3,
  createOrientedPrismY,
  extractNodeYawRad,
  segmentIntersectsOrientedPrismY,
} from '../types'
import { belongsToLevel, resolveLevelHeightM, resolveNodeLevelId, resolveWallHeightM } from './levels'

export type CanonicalWallOpening = {
  readonly id: string
  readonly wallId: string
  readonly kind: 'door' | 'window'
  readonly name?: string
  /** Distance along wall centerline from `wall.start` (meters). */
  readonly uCenterM: number
  /** Start of rough opening along wall centerline from `wall.start` (meters). */
  readonly startU: number
  /** End of rough opening along wall centerline from `wall.start` (meters). */
  readonly endU: number
  /** Rough opening width along wall (meters). */
  readonly widthM: number
  /** Rough opening vertical height (meters). */
  readonly heightM: number
  /** Unclamped sill elevation above wall base (`>= 0`; `0` for doors & floor-to-ceiling storefront glass). */
  readonly rawSillYM: number
  /** IRC-framed sill elevation (`0` for doors; `Math.max(0.08, rawSillYM)` for windows). */
  readonly framedSillYM: number
  /** Head elevation above wall base (meters). */
  readonly headYM: number
  /** World/level-local X coordinate of opening center on wall centerline. */
  readonly centerX: number
  /** World/level-local Z coordinate of opening center on wall centerline. */
  readonly centerZ: number
  /** Exact 3D wall-local keepout prism. */
  readonly prism: OrientedPrismY
}

export type CanonicalWall = {
  readonly id: string
  readonly levelId: string | null
  readonly start: Vec2
  readonly end: Vec2
  readonly lengthM: number
  /** Unit tangent along wall `(end - start) / lengthM`. */
  readonly ux: number
  readonly uz: number
  /** Left unit normal in XZ plane `(-uz, ux)`. */
  readonly nx: number
  readonly nz: number
  readonly heightM: number
  readonly thicknessM: number
  readonly visible: boolean
  readonly openings: readonly CanonicalWallOpening[]
}

export type TaggedOpeningPrism = OrientedPrismY & {
  readonly id: string
  readonly wallId: string
  readonly kind: 'door' | 'window'
}

export type NearestWallProjection = {
  readonly wall: CanonicalWall
  readonly wallIdx: number
  /** Clamped distance along the wall from `wall.start` in `[0, wall.lengthM]`. */
  readonly t: number
  /** Euclidean distance in XZ from `(px, pz)` to `(projectedX, projectedZ)`. */
  readonly distM: number
  /** Signed perpendicular offset along the wall left normal `(wall.nx, wall.nz)`. */
  readonly perpDistM: number
  readonly projectedX: number
  readonly projectedZ: number
}

export type ClassifyOpeningOptions = {
  /** When `false`, returns `null` if `node.visible === false`. Default: `true`. */
  readonly includeHidden?: boolean
}

export type ExtractWallOpeningsOptions = {
  /** Whether to include `visible === false` opening nodes. Default: `false`. */
  readonly includeHidden?: boolean
  /** Override host wall height in meters (falls back to `wall.heightM` / `resolveWallHeightM`). */
  readonly wallHeightM?: number
}

export type ExtractCanonicalWallsOptions = {
  /** Whether to include `visible === false` walls and openings. Default: `false`. */
  readonly includeHidden?: boolean
  /** Whether unparented walls (`parentId == null`) match a non-null `levelId`. Default: `false`. */
  readonly includeUnparented?: boolean
  /** Minimum valid wall length in meters. Default: `0.1`. */
  readonly minLengthM?: number
  /** Fallback wall height when neither wall nor level define one. */
  readonly defaultWallHeightM?: number
}

const ITEM_DOOR_RE = /(?:^|[^a-z0-9])doors?(?:$|[^a-z0-9])|garage[-_\s]?doors?|sliding[-_\s]?doors?|patio[-_\s]?doors?/
const ITEM_WINDOW_RE = /(?:^|[^a-z0-9])windows?(?:$|[^a-z0-9])/

const GENERIC_OPENING_ITEM_CATS = new Set([
  '',
  'opening',
  'openings',
  'architectural',
  'architecture',
  'building',
  'construction',
  'structure',
  'wall',
  'millwork',
  'glazing',
  'fenestration',
  'exterior',
  'interior',
])

function getOwnNode(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  id: string | null | undefined,
): SceneNodeLike | undefined {
  return typeof id === 'string' && id.length > 0 && Object.hasOwn(nodes, id) ? nodes[id] : undefined
}

/**
 * Classify a Pascal scene node as `'door'`, `'window'`, or `null`.
 * Handles both native `door`/`window` nodes and wall-attached `type === 'item'` openings
 * via `asset.category`, `node.category`, or `name`/`asset.id`/`asset.name` patterns.
 */
export function classifyOpeningKind(
  node: SceneNodeLike,
  opts?: ClassifyOpeningOptions,
): 'door' | 'window' | null {
  if (opts?.includeHidden === false && node.visible === false) return null
  if (node.type === 'door') return 'door'
  if (node.type === 'window') return 'window'
  if (node.type === 'item') {
    const asset = node.asset && typeof node.asset === 'object' ? node.asset : undefined
    const rawCat =
      typeof asset?.category === 'string' && asset.category.trim().length > 0
        ? asset.category
        : typeof node.category === 'string'
          ? node.category
          : ''
    const cat = rawCat.toLowerCase().trim()
    if (cat === 'door' || cat === 'doors') return 'door'
    if (cat === 'window' || cat === 'windows') return 'window'
    if (!GENERIC_OPENING_ITEM_CATS.has(cat)) return null
    const text = `${String(node.name ?? '')} ${String(asset?.id ?? '')} ${String(asset?.name ?? '')}`.toLowerCase()
    if (ITEM_DOOR_RE.test(text)) return 'door'
    if (ITEM_WINDOW_RE.test(text)) return 'window'
  }
  return null
}

function isCanonicalWallLike(wall: CanonicalWall | SceneNodeLike): wall is CanonicalWall {
  return (
    'lengthM' in wall &&
    typeof wall.lengthM === 'number' &&
    'ux' in wall &&
    typeof wall.ux === 'number' &&
    'thicknessM' in wall &&
    typeof wall.thicknessM === 'number'
  )
}

function extractCanonicalWallOpeningsFromCandidates(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  wall: CanonicalWall | SceneNodeLike,
  candidates: readonly SceneNodeLike[],
  childIds: ReadonlySet<string>,
  opts: ExtractWallOpeningsOptions = {},
): CanonicalWallOpening[] {
  if (!Array.isArray(wall.start) || !Array.isArray(wall.end)) return []
  const rawSx = wall.start[0]
  const rawSz = wall.start[1]
  const rawEx = wall.end[0]
  const rawEz = wall.end[1]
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
    return []
  }
  const sx = rawSx
  const sz = rawSz
  const ex = rawEx
  const ez = rawEz
  const wallLenM = Math.hypot(ex - sx, ez - sz)
  if (!Number.isFinite(wallLenM) || wallLenM < 0.05) return []

  const ux = (ex - sx) / wallLenM
  const uz = (ez - sz) / wallLenM

  const canonical = isCanonicalWallLike(wall)
  const rawWallNode = getOwnNode(nodes, wall.id)

  const wallHeightM =
    typeof opts.wallHeightM === 'number' && Number.isFinite(opts.wallHeightM) && opts.wallHeightM > 0
      ? opts.wallHeightM
      : canonical && Number.isFinite(wall.heightM) && wall.heightM > 0
        ? wall.heightM
        : resolveWallHeightM(nodes, rawWallNode ?? (wall as SceneNodeLike), 2.55)

  const thicknessM =
    canonical && Number.isFinite(wall.thicknessM) && wall.thicknessM > 0
      ? wall.thicknessM
      : !canonical && typeof wall.thickness === 'number' && Number.isFinite(wall.thickness) && wall.thickness > 0
        ? wall.thickness
        : typeof rawWallNode?.thickness === 'number' &&
            Number.isFinite(rawWallNode.thickness) &&
            rawWallNode.thickness > 0
          ? rawWallNode.thickness
          : 0.14

  const includeHidden = opts.includeHidden ?? false
  const out: CanonicalWallOpening[] = []

  for (const o of candidates) {
    if (!includeHidden && o.visible === false) continue
    const kind = classifyOpeningKind(o, { includeHidden })
    if (!kind) continue

    const asset = o.asset && typeof o.asset === 'object' ? o.asset : undefined
    const dims = Array.isArray(asset?.dimensions) ? asset.dimensions : undefined
    const scale = Array.isArray(o.scale) ? o.scale : [1, 1, 1]
    const sxScale = typeof scale[0] === 'number' && Number.isFinite(scale[0]) && scale[0] > 0 ? scale[0] : 1
    const syScale = typeof scale[1] === 'number' && Number.isFinite(scale[1]) && scale[1] > 0 ? scale[1] : 1

    const rawW =
      typeof o.width === 'number' && Number.isFinite(o.width) && o.width > 0
        ? o.width
        : dims && typeof dims[0] === 'number' && Number.isFinite(dims[0]) && dims[0] > 0
          ? dims[0] * sxScale
          : kind === 'door'
            ? 0.9144
            : 1.2192

    const rawH =
      typeof o.height === 'number' && Number.isFinite(o.height) && o.height > 0
        ? o.height
        : dims && typeof dims[1] === 'number' && Number.isFinite(dims[1]) && dims[1] > 0
          ? dims[1] * syScale
          : kind === 'door'
            ? 2.0828
            : 1.2192

    const nominalWidthM = Math.min(wallLenM, Math.max(0.2, rawW))
    const pos = Array.isArray(o.position) ? o.position : undefined
    const itemRotY = extractNodeYawRad(o.rotation)
    const assetOffset = Array.isArray(asset?.offset) ? asset.offset : undefined

    let rawUCenter = wallLenM / 2
    const hasExplicitOtherParent =
      typeof o.parentId === 'string' && o.parentId.length > 0 && o.parentId !== wall.id
    const isTransformChild =
      o.parentId === wall.id || (!hasExplicitOtherParent && childIds.has(o.id))
    const localPerpLimit = Math.max(0.45, thicknessM / 2 + 0.25)
    if (pos && typeof pos[0] === 'number' && Number.isFinite(pos[0])) {
      const px = pos[0]
      const pz = typeof pos[2] === 'number' && Number.isFinite(pos[2]) ? pos[2] : 0
      const worldU = (px - sx) * ux + (pz - sz) * uz
      const worldPerp = Math.abs(-(px - sx) * uz + (pz - sz) * ux)
      const fitsLocal = Math.abs(pz) < localPerpLimit && px >= -0.25 && px <= wallLenM + 0.25
      const fitsWorld = worldPerp < localPerpLimit && worldU >= -0.25 && worldU <= wallLenM + 0.25
      // Handle both wall-local X offset (Pascal default for wall children) and world XZ coordinates
      if (isTransformChild && (fitsLocal || !fitsWorld)) {
        rawUCenter = px
        if (o.type === 'item' && assetOffset) {
          const ox = typeof assetOffset[0] === 'number' && Number.isFinite(assetOffset[0]) ? assetOffset[0] : 0
          const oz = typeof assetOffset[2] === 'number' && Number.isFinite(assetOffset[2]) ? assetOffset[2] : 0
          rawUCenter += ox * Math.cos(itemRotY) + oz * Math.sin(itemRotY)
        }
      } else {
        rawUCenter = worldU
      }
    } else if (typeof o.offset === 'number' && Number.isFinite(o.offset)) {
      rawUCenter = o.offset
    }

    const startU = Math.max(0, rawUCenter - nominalWidthM / 2)
    const endU = Math.min(wallLenM, rawUCenter + nominalWidthM / 2)
    const span = endU - startU
    if (span < 0.05) continue

    const uCenterM = (startU + endU) / 2
    const widthM = span

    // Vertical geometry: preserve unclamped rawSillYM >= 0 (allows 0 m storefront glass)
    // alongside framedSillYM = Math.max(0.08, rawSillYM) for windows.
    const rawPosY = pos && typeof pos[1] === 'number' && Number.isFinite(pos[1]) ? pos[1] : null
    const explicitSill =
      typeof o.sillHeight === 'number' && Number.isFinite(o.sillHeight) ? o.sillHeight : null

    let rawSillYM = 0
    if (kind === 'window') {
      if (explicitSill !== null) {
        rawSillYM = Math.max(0, explicitSill)
      } else if (o.type === 'window') {
        // Native Pascal `window` stores vertical center in position[1]
        if (rawPosY !== null && rawPosY > 0) {
          rawSillYM = Math.max(0, rawPosY - rawH / 2)
        } else {
          rawSillYM = 0.9144
        }
      } else {
        // Legacy wall-attached `item` stores base Y in position[1]
        if (rawPosY !== null && rawPosY > 0.02) {
          rawSillYM = Math.max(0, rawPosY)
        } else if (rawPosY !== null && rawPosY >= 0 && rawPosY <= 0.02 && rawH >= wallHeightM - 0.35) {
          rawSillYM = rawPosY
        } else {
          rawSillYM = 0.9144
        }
      }
      rawSillYM = Math.max(0, Math.min(Math.max(0, wallHeightM - 0.2), rawSillYM))
    }

    const headYM = Math.min(wallHeightM, Math.max(rawSillYM + 0.1, rawSillYM + rawH))
    const heightM = headYM - rawSillYM
    if (heightM < 0.02) continue
    const framedSillYM = kind === 'door' ? 0 : Math.min(headYM, Math.max(0.08, rawSillYM))

    const centerX = sx + ux * uCenterM
    const centerZ = sz + uz * uCenterM

    // Exact 3D wall-local keepout prism:
    // - inset 0.04 m from each jamb when span > 0.10 m
    // - halfPerp = thicknessM / 2 + 0.05
    // - doors: [0.02, min(wallHeightM, headYM)]
    // - windows: [rawSillYM, headYM]
    const jambInset = span > 0.1 ? 0.04 : 0
    const halfSpan = Math.max(0.01, span / 2 - jambInset)
    const halfPerp = thicknessM / 2 + 0.05
    const prismYMin = kind === 'door' ? 0.02 : rawSillYM
    const prismYMax = Math.max(prismYMin + 0.02, kind === 'door' ? Math.min(wallHeightM, headYM) : headYM)

    const prism = createOrientedPrismY({
      centerX,
      centerZ,
      cos: ux,
      sin: uz,
      lxMin: -halfSpan,
      lxMax: halfSpan,
      lzMin: -halfPerp,
      lzMax: halfPerp,
      yMin: prismYMin,
      yMax: prismYMax,
    })

    out.push({
      id: o.id,
      wallId: wall.id,
      kind,
      name: String(o.name ?? asset?.name ?? kind),
      uCenterM,
      startU,
      endU,
      widthM,
      heightM,
      rawSillYM,
      framedSillYM,
      headYM,
      centerX,
      centerZ,
      prism,
    })
  }

  out.sort((a, b) => a.uCenterM - b.uCenterM || a.id.localeCompare(b.id))
  return out
}

/**
 * Extract all doors and windows hosted by a given wall (`CanonicalWall` or raw `SceneNodeLike`),
 * preserving both `rawSillYM` (unclamped `>= 0` for floor-to-ceiling storefront glass) and
 * `framedSillYM` (`Math.max(0.08, rawSillYM)` for windows, `0` for doors), and constructing
 * exact 3D wall-local `OrientedPrismY` keepout prisms.
 */
export function extractCanonicalWallOpenings(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  wall: CanonicalWall | SceneNodeLike,
  opts: ExtractWallOpeningsOptions = {},
): CanonicalWallOpening[] {
  if (!Array.isArray(wall.start) || !Array.isArray(wall.end)) return []

  const canonical = isCanonicalWallLike(wall)
  const rawWallNode = getOwnNode(nodes, wall.id)

  const childIds = new Set<string>()
  if (!canonical && Array.isArray(wall.children)) {
    for (const cid of wall.children) childIds.add(cid)
  }
  if (rawWallNode && Array.isArray(rawWallNode.children)) {
    for (const cid of rawWallNode.children) childIds.add(cid)
  }

  const seenIds = new Set<string>()
  const candidates: SceneNodeLike[] = []
  for (const n of Object.values(nodes)) {
    if (n.id === wall.id) continue
    if (n.parentId === wall.id || n.wallId === wall.id || childIds.has(n.id)) {
      if (!seenIds.has(n.id)) {
        seenIds.add(n.id)
        candidates.push(n)
      }
    }
  }

  return extractCanonicalWallOpeningsFromCandidates(nodes, wall, candidates, childIds, opts)
}

/**
 * Extract canonical wall segments (with unit tangent, left normal, height, thickness, visibility,
 * and pre-extracted `CanonicalWallOpening[]`) for a level or unscoped scene.
 */
export function extractCanonicalWalls(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId?: string | null,
  opts: ExtractCanonicalWallsOptions = {},
): CanonicalWall[] {
  const includeHidden = opts.includeHidden ?? false
  const includeUnparented = opts.includeUnparented ?? false
  const minLengthM =
    typeof opts.minLengthM === 'number' && Number.isFinite(opts.minLengthM)
      ? Math.max(1e-4, opts.minLengthM)
      : 0.1
  const defaultWallHeightM =
    typeof opts.defaultWallHeightM === 'number' &&
    Number.isFinite(opts.defaultWallHeightM) &&
    opts.defaultWallHeightM > 0
      ? opts.defaultWallHeightM
      : resolveLevelHeightM(nodes, levelId ?? null, {
          includeHiddenWalls: includeHidden,
          includeUnparentedWalls: includeUnparented,
          defaultHeightM: 2.7,
        })

  // Single O(N) pass: collect scoped wall nodes and pre-index opening candidates by host wallId
  const wallNodes: SceneNodeLike[] = []
  const openingsByWallId = new Map<string, SceneNodeLike[]>()

  for (const n of Object.values(nodes)) {
    if (n.type === 'wall') {
      const visible = n.visible !== false
      if (!includeHidden && !visible) continue
      if (levelId && !belongsToLevel(nodes, n, levelId, { includeUnparented })) continue
      wallNodes.push(n)
      continue
    }
    if (n.type === 'door' || n.type === 'window' || n.type === 'item') {
      if (!includeHidden && n.visible === false) continue
      if (typeof n.parentId === 'string' && n.parentId.length > 0 && n.parentId !== n.id) {
        let list = openingsByWallId.get(n.parentId)
        if (!list) {
          list = []
          openingsByWallId.set(n.parentId, list)
        }
        list.push(n)
      }
      if (
        typeof n.wallId === 'string' &&
        n.wallId.length > 0 &&
        n.wallId !== n.id &&
        n.wallId !== n.parentId
      ) {
        let list = openingsByWallId.get(n.wallId)
        if (!list) {
          list = []
          openingsByWallId.set(n.wallId, list)
        }
        list.push(n)
      }
    }
  }

  const walls: CanonicalWall[] = []
  for (const n of wallNodes) {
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

    const lengthM = Math.hypot(ex - sx, ez - sz)
    if (!Number.isFinite(lengthM) || lengthM < minLengthM) continue

    const visible = n.visible !== false
    const ux = (ex - sx) / lengthM
    const uz = (ez - sz) / lengthM
    const nx = -uz
    const nz = ux
    const thicknessM =
      typeof n.thickness === 'number' && Number.isFinite(n.thickness) && n.thickness > 0
        ? n.thickness
        : 0.14
    const heightM = resolveWallHeightM(nodes, n, defaultWallHeightM)
    const wallLevelId = resolveNodeLevelId(nodes, n)

    const partialWall: CanonicalWall = {
      id: n.id,
      levelId: wallLevelId,
      start: [sx, sz],
      end: [ex, ez],
      lengthM,
      ux,
      uz,
      nx,
      nz,
      heightM,
      thicknessM,
      visible,
      openings: [],
    }

    const childIds = new Set<string>()
    if (Array.isArray(n.children)) {
      for (const cid of n.children) childIds.add(cid)
    }

    const indexed = openingsByWallId.get(n.id)
    let candidates: SceneNodeLike[]
    if (childIds.size === 0) {
      candidates = indexed ?? []
    } else {
      const seenIds = new Set<string>()
      candidates = []
      if (indexed) {
        for (const c of indexed) {
          if (!seenIds.has(c.id)) {
            seenIds.add(c.id)
            candidates.push(c)
          }
        }
      }
      for (const cid of childIds) {
        if (cid === n.id || seenIds.has(cid)) continue
        const child = getOwnNode(nodes, cid)
        if (child) {
          seenIds.add(cid)
          candidates.push(child)
        }
      }
    }

    const openings =
      candidates.length > 0
        ? extractCanonicalWallOpeningsFromCandidates(nodes, partialWall, candidates, childIds, {
            includeHidden,
            wallHeightM: heightM,
          })
        : []

    walls.push({
      ...partialWall,
      openings,
    })
  }

  return walls
}

/**
 * Flatten all wall openings on a level into tagged 3D `OrientedPrismY` keepout prisms.
 */
export function extractLevelOpeningPrisms(
  walls: readonly CanonicalWall[],
): readonly TaggedOpeningPrism[] {
  const prisms: TaggedOpeningPrism[] = []
  for (const wall of walls) {
    for (const op of wall.openings) {
      prisms.push({
        ...op.prism,
        id: op.id,
        wallId: op.wallId,
        kind: op.kind,
      })
    }
  }
  return prisms
}

/**
 * Count how many segments along a 3D polyline intersect at least one opening keepout prism.
 */
export function countPathOpeningPrismHits(
  path: readonly Vec3[],
  prisms: readonly OrientedPrismY[],
  padM: number | Vec3 = 0,
): number {
  if (prisms.length === 0 || path.length < 2) return 0
  let hits = 0
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i]!
    const b = path[i + 1]!
    for (let pi = 0; pi < prisms.length; pi++) {
      if (segmentIntersectsOrientedPrismY(a, b, prisms[pi]!, padM)) {
        hits += 1
        break
      }
    }
  }
  return hits
}

/**
 * Project a 2D XZ point onto the nearest `CanonicalWall` segment.
 */
export function findNearestWallToPoint(
  px: number,
  pz: number,
  walls: readonly CanonicalWall[],
): NearestWallProjection | null {
  if (!Number.isFinite(px) || !Number.isFinite(pz)) return null
  let best: NearestWallProjection | null = null
  for (let i = 0; i < walls.length; i++) {
    const wall = walls[i]!
    if (wall.lengthM < 1e-4) continue
    const rawT = (px - wall.start[0]) * wall.ux + (pz - wall.start[1]) * wall.uz
    const t = Math.max(0, Math.min(wall.lengthM, rawT))
    const projectedX = wall.start[0] + wall.ux * t
    const projectedZ = wall.start[1] + wall.uz * t
    const distM = Math.hypot(px - projectedX, pz - projectedZ)
    const perpDistM = (px - projectedX) * wall.nx + (pz - projectedZ) * wall.nz
    if (!best || distM < best.distM - 1e-4) {
      best = {
        wall,
        wallIdx: i,
        t,
        distM,
        perpDistM,
        projectedX,
        projectedZ,
      }
    }
  }
  return best
}
