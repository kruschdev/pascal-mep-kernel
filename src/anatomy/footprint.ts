/**
 * Canonical 2D Polygon Geometry, Wall-Graph Concave Footprint Enclosure,
 * Room Extraction, Footprint Clustering & Outdoor Void Detection (`INV-MEP-01`, `INV-MEP-06`).
 *
 * Unifies:
 * - Single `pointInPolygon2D`, `polygonArea2D`, `polygonAreaAndCentroid`, `polygonBounds2D`,
 *   `distancePointToSegment2D`, and `clipSegmentToPolygon2D` across all 4 trades.
 * - Planar half-edge bounded wall faces (`extractBoundedWallFaces`) + 16-ray analytic wall
 *   enclosure fallback (`isPointEnclosedByWalls`) for concave L/U/T/H footprints.
 * - `LevelFootprintModel` supporting both `'wall-first'` (Electrical) and `'room-first'` (HVAC)
 *   precedence policies with `isPointInside`, `isSegmentInside`, `pathCrossesOutdoorVoid`, and `clampPointInset`.
 *
 * Pure framework-free TypeScript: zero React, Three.js, `@pascal-app/*`, Next, Zod, or `node:*`.
 */

import {
  SQM_TO_SQFT,
  type SceneNodeLike,
  type Vec2,
  type Vec3,
  type XzBounds2D,
  isVec3,
  round3,
} from '../types'
import { belongsToLevel, resolveLevelHeightM, resolveWallHeightM } from './levels'
import {
  type CanonicalWall,
  extractCanonicalWalls,
  findNearestWallToPoint,
} from './openings'

export type BaseRoomPolygon = {
  readonly id: string
  readonly name: string
  readonly rawCategory: string
  /** NFD-normalized, diacritic-stripped, lowercased `name + rawCategory` for multilingual matching. */
  readonly normalizedText: string
  readonly polygon: readonly Vec2[]
  readonly areaSqM: number
  readonly areaSqFt: number
  readonly centroid: Vec2
  readonly bounds: XzBounds2D
}

export type FootprintCluster = {
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
  readonly widthM: number
  readonly depthM: number
  readonly areaSqM: number
  readonly centerX: number
  readonly centerZ: number
  readonly avgWallHeightM: number
  readonly baseElevationM: number
  readonly slabIds: string[]
  readonly wallIds: string[]
}

export type LevelBounds = {
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
  readonly widthM: number
  readonly depthM: number
  readonly heightM: number
  readonly centerX: number
  readonly centerZ: number
}

export type BoundedWallFacesResult = {
  readonly faces: Vec2[][]
  readonly complete: boolean
  readonly aabb: XzBounds2D | null
}

export type FootprintPrecedence = 'wall-first' | 'room-first'

export type FootprintPointOptions = {
  /** `'wall-first'` (Electrical default) vs `'room-first'` (HVAC). */
  readonly precedence?: FootprintPrecedence
  /** Wall proximity tolerance in meters (`0.025` bonus over `thickness/2` in wall-first; `0.45` total in room-first). */
  readonly wallToleranceM?: number
  /** Override outdoor/exterior exclusion polygons. */
  readonly outdoorPolygons?: readonly (readonly Vec2[])[]
  /** Override interior room polygons. */
  readonly interiorPolygons?: readonly (readonly Vec2[])[]
}

export type FootprintSegmentOptions = FootprintPointOptions & {
  /** Margin (meters) from an already-exterior endpoint to ignore when checking outdoor void crossing. */
  readonly skipExteriorEndpointMarginM?: number
  /** Whether `skipExteriorEndpointMarginM` applies to the start endpoint (default `true`). */
  readonly allowStartExteriorSkip?: boolean
  /** Whether `skipExteriorEndpointMarginM` applies to the end endpoint (default `true`). */
  readonly allowEndExteriorSkip?: boolean
  /** Sampling step along XZ segment in meters. */
  readonly stepM?: number
}

export type LevelFootprintModel = {
  readonly levelId: string | null
  readonly boundedFaces: readonly (readonly Vec2[])[]
  readonly boundedFacesComplete: boolean
  readonly roomPolygons: readonly BaseRoomPolygon[]
  readonly clusters: readonly FootprintCluster[]
  readonly bounds: XzBounds2D | null
  readonly isPointInside: (px: number, pz: number, opts?: FootprintPointOptions) => boolean
  readonly isSegmentInside: (a: Vec3, b: Vec3, opts?: FootprintSegmentOptions) => boolean
  readonly pathCrossesOutdoorVoid: (path: readonly Vec3[], opts?: FootprintSegmentOptions) => boolean
  readonly clampPointInset: (px: number, pz: number, insetM?: number, opts?: FootprintPointOptions) => Vec2
}

const OUTDOOR_SLAB_RE =
  /\b(pool|swimming|piscine|piscina|patio|deck|porch|terrace|terrasse|balcony|balcon|yard|garden|jardin|lanai|veranda|courtyard|driveway|walkway|sidewalk|step|steps|stair|stairs|landing|apron|stoop|exterior|outdoor|lawn|plaza|paving)\b/i

const OUTDOOR_ZONE_RE =
  /\b(exterior|outdoor|pool|swimming|piscine|piscina|patio|deck|porch|balcon|balcony|terrasse|terrace|lanai|veranda|yard|garden|jardin|courtyard|driveway|lawn|plaza)\b/i

function normalizeTextNfd(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Shortest 2D Euclidean distance from point `(px, pz)` to line segment `[(ax, az), (bx, bz)]`.
 */
export function distancePointToSegment2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  if (
    !Number.isFinite(px) ||
    !Number.isFinite(pz) ||
    !Number.isFinite(ax) ||
    !Number.isFinite(az) ||
    !Number.isFinite(bx) ||
    !Number.isFinite(bz)
  ) {
    return Number.POSITIVE_INFINITY
  }
  const dx = bx - ax
  const dz = bz - az
  const lenSq = dx * dx + dz * dz
  if (lenSq < 1e-10) return Math.hypot(px - ax, pz - az)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq))
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz))
}

/**
 * Ray-casting 2D point-in-polygon test in XZ plane.
 * Safe for degenerate polygons (`polygon.length < 3` returns `false`), with optional
 * boundary inclusion tolerance `edgeTol` (meters).
 */
export function pointInPolygon2D(
  px: number,
  pz: number,
  polygon: ReadonlyArray<Vec2>,
  edgeTol = 0,
): boolean {
  const n = polygon.length
  if (n < 3 || !Number.isFinite(px) || !Number.isFinite(pz)) return false
  for (let i = 0; i < n; i++) {
    const p = polygon[i]
    if (!p || typeof p[0] !== 'number' || !Number.isFinite(p[0]) || typeof p[1] !== 'number' || !Number.isFinite(p[1])) {
      return false
    }
  }
  const safeEdgeTol = Number.isFinite(edgeTol) && edgeTol > 0 ? edgeTol : 0
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const pi = polygon[i]!
    const pj = polygon[j]!
    const xi = pi[0]
    const zi = pi[1]
    const xj = pj[0]
    const zj = pj[1]
    if (safeEdgeTol > 0 && distancePointToSegment2D(px, pz, xj, zj, xi, zi) <= safeEdgeTol) {
      return true
    }
    const intersect = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/**
 * Unsigned area (square meters) of a simple 2D polygon via the shoelace formula.
 */
export function polygonArea2D(polygon: ReadonlyArray<Vec2>): number {
  const n = polygon.length
  if (n < 3) return 0
  let sum = 0
  for (let i = 0; i < n; i++) {
    const a = polygon[i]!
    const b = polygon[(i + 1) % n]!
    if (!Number.isFinite(a[0]) || !Number.isFinite(a[1]) || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) {
      return 0
    }
    sum += a[0] * b[1] - b[0] * a[1]
  }
  const area = Math.abs(sum) * 0.5
  return Number.isFinite(area) ? area : 0
}

/**
 * Exact shoelace area (`areaSqM`) and geometric centroid (`centroid`) of a simple 2D polygon.
 * Falls back cleanly to vertex average for zero-area or degenerate polygons.
 */
export function polygonAreaAndCentroid(
  polygon: ReadonlyArray<Vec2>,
): { readonly areaSqM: number; readonly centroid: Vec2 } {
  const n = polygon.length
  if (n === 0) return { areaSqM: 0, centroid: [0, 0] }
  for (let i = 0; i < n; i++) {
    const p = polygon[i]!
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      return { areaSqM: 0, centroid: [0, 0] }
    }
  }
  if (n < 3) {
    let avgX = 0
    let avgZ = 0
    for (const p of polygon) {
      avgX += p[0]
      avgZ += p[1]
    }
    return { areaSqM: 0, centroid: [avgX / n, avgZ / n] }
  }

  let signed = 0
  let cx = 0
  let cz = 0
  for (let i = 0; i < n; i++) {
    const a = polygon[i]!
    const b = polygon[(i + 1) % n]!
    const cross = a[0] * b[1] - b[0] * a[1]
    signed += cross
    cx += (a[0] + b[0]) * cross
    cz += (a[1] + b[1]) * cross
  }

  const areaSqM = Math.abs(signed) * 0.5
  if (!Number.isFinite(areaSqM) || areaSqM < 1e-6) {
    let avgX = 0
    let avgZ = 0
    for (const p of polygon) {
      avgX += p[0]
      avgZ += p[1]
    }
    return { areaSqM: 0, centroid: [avgX / n, avgZ / n] }
  }
  const outX = cx / (3 * signed)
  const outZ = cz / (3 * signed)
  if (!Number.isFinite(outX) || !Number.isFinite(outZ)) {
    let avgX = 0
    let avgZ = 0
    for (const p of polygon) {
      avgX += p[0]
      avgZ += p[1]
    }
    return { areaSqM, centroid: [avgX / n, avgZ / n] }
  }
  return { areaSqM, centroid: [outX, outZ] }
}

/**
 * Compute tight 2D XZ bounding box of a polygon, or `null` when empty / non-finite.
 */
export function polygonBounds2D(polygon: ReadonlyArray<Vec2>): XzBounds2D | null {
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  for (const pt of polygon) {
    if (!Array.isArray(pt) || pt.length < 2) continue
    const x = pt[0]
    const z = pt[1]
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof z !== 'number' || !Number.isFinite(z)) continue
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minZ)) return null
  return { minX, maxX, minZ, maxZ }
}

/**
 * Exact 2D segment vs. simple (convex or concave) polygon clipping in XZ.
 * Returns sorted, merged `[t0, t1]` parameter intervals (`0 <= t0 < t1 <= 1`) lying inside `polygon`.
 */
export function clipSegmentToPolygon2D(
  a: Vec2,
  b: Vec2,
  polygon: readonly Vec2[],
): Array<[number, number]> {
  const n = polygon.length
  if (
    n < 3 ||
    !Number.isFinite(a[0]) ||
    !Number.isFinite(a[1]) ||
    !Number.isFinite(b[0]) ||
    !Number.isFinite(b[1])
  ) {
    return []
  }
  for (let i = 0; i < n; i++) {
    const v = polygon[i]
    if (!Array.isArray(v) || v.length < 2 || !Number.isFinite(v[0]) || !Number.isFinite(v[1])) {
      return []
    }
  }
  const dx = b[0] - a[0]
  const dz = b[1] - a[1]
  const segLen = Math.hypot(dx, dz)
  if (!Number.isFinite(segLen) || segLen < 1e-6) return []

  const segLenSq = segLen * segLen
  const boundaryTol = 1e-6
  const ts: number[] = [0, 1]
  for (let i = 0; i < n; i++) {
    const v0 = polygon[i]!
    const v1 = polygon[(i + 1) % n]!
    const ex = v1[0] - v0[0]
    const ez = v1[1] - v0[1]
    const denom = dx * ez - dz * ex
    if (Math.abs(denom) > 1e-10) {
      const t = ((v0[0] - a[0]) * ez - (v0[1] - a[1]) * ex) / denom
      const u = ((v0[0] - a[0]) * dz - (v0[1] - a[1]) * dx) / denom
      if (t > 1e-7 && t < 1 - 1e-7 && u >= -1e-6 && u <= 1 + 1e-6) {
        ts.push(t)
      }
    }
    // Always project any polygon vertex within the unified boundary tolerance onto the segment
    // so slightly tilted grazing segments cannot skip reflex/concave corners across voids.
    const perp = Math.abs((v0[0] - a[0]) * dz - (v0[1] - a[1]) * dx) / segLen
    if (perp <= boundaryTol) {
      const tProj = ((v0[0] - a[0]) * dx + (v0[1] - a[1]) * dz) / segLenSq
      if (tProj > 1e-7 && tProj < 1 - 1e-7) ts.push(tProj)
    }
  }

  ts.sort((x, y) => x - y)
  const uniq: number[] = [ts[0]!]
  for (let i = 1; i < ts.length; i++) {
    if (ts[i]! - uniq[uniq.length - 1]! > 1e-6) uniq.push(ts[i]!)
  }

  const kept: Array<[number, number]> = []
  for (let i = 0; i < uniq.length - 1; i++) {
    const t0 = uniq[i]!
    const t1 = uniq[i + 1]!
    if (t1 - t0 < 1e-6) continue
    const tm = (t0 + t1) * 0.5
    const mx = a[0] + dx * tm
    const mz = a[1] + dz * tm
    const insideStrict = pointInPolygon2D(mx, mz, polygon, 0)
    const insideBoundary =
      !insideStrict &&
      pointInPolygon2D(mx, mz, polygon, boundaryTol) &&
      pointInPolygon2D(a[0] + dx * t0, a[1] + dz * t0, polygon, boundaryTol) &&
      pointInPolygon2D(a[0] + dx * t1, a[1] + dz * t1, polygon, boundaryTol)
    if (insideStrict || insideBoundary) {
      const prev = kept[kept.length - 1]
      if (prev && t0 - prev[1] <= 1e-5) prev[1] = t1
      else kept.push([t0, t1])
    }
  }
  return kept
}

/**
 * Extract all bounded interior face polygons (positive signed area in XZ) from a planar wall
 * network using junction splitting + half-edge angle sorting.
 * Handles concave L/U/T/H footprints and multi-room layouts without requiring `zone` nodes.
 */
export function extractBoundedWallFaces(
  walls: readonly CanonicalWall[],
): BoundedWallFacesResult {
  if (walls.length === 0) {
    return { faces: [], complete: false, aabb: null }
  }

  const validWalls = walls.filter(
    (w) =>
      Number.isFinite(w.lengthM) &&
      w.lengthM >= 1e-4 &&
      Number.isFinite(w.start[0]) &&
      Number.isFinite(w.start[1]) &&
      Number.isFinite(w.end[0]) &&
      Number.isFinite(w.end[1]) &&
      Number.isFinite(w.ux) &&
      Number.isFinite(w.uz),
  )
  if (validWalls.length === 0) {
    return { faces: [], complete: false, aabb: null }
  }

  const splits: number[][] = validWalls.map((w) => [0, w.lengthM])
  const JUNCTION_SNAP = 0.25

  // Precompute per-wall 2D AABBs expanded by JUNCTION_SNAP for O(1) pairwise rejection
  const wallAabbs: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = validWalls.map(
    (w) => ({
      minX: Math.min(w.start[0], w.end[0]) - JUNCTION_SNAP,
      maxX: Math.max(w.start[0], w.end[0]) + JUNCTION_SNAP,
      minZ: Math.min(w.start[1], w.end[1]) - JUNCTION_SNAP,
      maxZ: Math.max(w.start[1], w.end[1]) + JUNCTION_SNAP,
    }),
  )

  for (let i = 0; i < validWalls.length; i++) {
    const a = validWalls[i]!
    const aBox = wallAabbs[i]!
    for (let j = i + 1; j < validWalls.length; j++) {
      const bBox = wallAabbs[j]!
      if (
        aBox.maxX < bBox.minX ||
        aBox.minX > bBox.maxX ||
        aBox.maxZ < bBox.minZ ||
        aBox.minZ > bBox.maxZ
      ) {
        continue
      }
      const b = validWalls[j]!

      // 1) Segment-segment intersection with small endpoint tolerance
      const denom = a.ux * b.uz - a.uz * b.ux
      if (Math.abs(denom) > 1e-4) {
        const rx = b.start[0] - a.start[0]
        const rz = b.start[1] - a.start[1]
        const ta = (rx * b.uz - rz * b.ux) / denom
        const tb = (rx * a.uz - rz * a.ux) / denom
        if (
          ta >= -JUNCTION_SNAP &&
          ta <= a.lengthM + JUNCTION_SNAP &&
          tb >= -JUNCTION_SNAP &&
          tb <= b.lengthM + JUNCTION_SNAP
        ) {
          splits[i]!.push(Math.max(0, Math.min(a.lengthM, ta)))
          splits[j]!.push(Math.max(0, Math.min(b.lengthM, tb)))
        }
      }

      // 2) T-junction endpoint snapping (endpoints of A onto B and B onto A)
      for (const ep of [a.start, a.end]) {
        const tb = (ep[0] - b.start[0]) * b.ux + (ep[1] - b.start[1]) * b.uz
        if (tb >= 0 && tb <= b.lengthM) {
          const px = b.start[0] + b.ux * tb
          const pz = b.start[1] + b.uz * tb
          if (Math.hypot(ep[0] - px, ep[1] - pz) <= JUNCTION_SNAP) {
            splits[j]!.push(tb)
          }
        }
      }
      for (const ep of [b.start, b.end]) {
        const ta = (ep[0] - a.start[0]) * a.ux + (ep[1] - a.start[1]) * a.uz
        if (ta >= 0 && ta <= a.lengthM) {
          const px = a.start[0] + a.ux * ta
          const pz = a.start[1] + a.uz * ta
          if (Math.hypot(ep[0] - px, ep[1] - pz) <= JUNCTION_SNAP) {
            splits[i]!.push(ta)
          }
        }
      }
    }
  }

  const nodes2D: Array<{ x: number; z: number }> = []
  const outgoing: number[][] = []
  const VERTEX_MERGE_EPS = JUNCTION_SNAP
  const findOrAddVertex = (x: number, z: number): number => {
    for (let idx = 0; idx < nodes2D.length; idx++) {
      const v = nodes2D[idx]!
      if (Math.hypot(v.x - x, v.z - z) <= VERTEX_MERGE_EPS) return idx
    }
    nodes2D.push({ x, z })
    outgoing.push([])
    return nodes2D.length - 1
  }

  type HalfEdge = { id: number; from: number; to: number; twin: number; angle: number }
  const halfEdges: HalfEdge[] = []
  const seenUndirected = new Set<string>()

  for (let i = 0; i < validWalls.length; i++) {
    const w = validWalls[i]!
    const ts = splits[i]!.sort((a, b) => a - b)
    let prevV = -1
    for (const t of ts) {
      const vIdx = findOrAddVertex(w.start[0] + w.ux * t, w.start[1] + w.uz * t)
      if (prevV !== -1 && prevV !== vIdx) {
        const u = prevV
        const v = vIdx
        const key = u < v ? `${u}:${v}` : `${v}:${u}`
        if (!seenUndirected.has(key)) {
          const nu = nodes2D[u]!
          const nv = nodes2D[v]!
          if (Math.hypot(nv.x - nu.x, nv.z - nu.z) >= 1e-4) {
            seenUndirected.add(key)
            const id1 = halfEdges.length
            const id2 = id1 + 1
            halfEdges.push({
              id: id1,
              from: u,
              to: v,
              twin: id2,
              angle: Math.atan2(nv.z - nu.z, nv.x - nu.x),
            })
            halfEdges.push({
              id: id2,
              from: v,
              to: u,
              twin: id1,
              angle: Math.atan2(nu.z - nv.z, nu.x - nv.x),
            })
            outgoing[u]!.push(id1)
            outgoing[v]!.push(id2)
          }
        }
      }
      prevV = vIdx
    }
  }

  const faces: Vec2[][] = []
  const faceAabbs: XzBounds2D[] = []
  if (halfEdges.length > 0) {
    const outIndex = new Int32Array(halfEdges.length)
    for (let v = 0; v < outgoing.length; v++) {
      const list = outgoing[v]!
      list.sort((a, b) => halfEdges[a]!.angle - halfEdges[b]!.angle)
      for (let k = 0; k < list.length; k++) {
        outIndex[list[k]!] = k
      }
    }

    const visited = new Uint8Array(halfEdges.length)
    const maxSteps = halfEdges.length + 2
    for (let i = 0; i < halfEdges.length; i++) {
      if (visited[i]) continue
      const poly: Vec2[] = []
      let cur = i
      let steps = 0
      while (!visited[cur] && steps < maxSteps) {
        visited[cur] = 1
        const he = halfEdges[cur]!
        const nv = nodes2D[he.from]!
        poly.push([nv.x, nv.z])
        const nextList = outgoing[he.to]!
        const deg = nextList.length
        if (deg === 0) break
        const twinPos = outIndex[he.twin]!
        cur = nextList[(twinPos - 1 + deg) % deg]!
        steps += 1
      }
      if (cur !== i || poly.length < 3) continue
      let area2 = 0
      let fMinX = Number.POSITIVE_INFINITY
      let fMaxX = Number.NEGATIVE_INFINITY
      let fMinZ = Number.POSITIVE_INFINITY
      let fMaxZ = Number.NEGATIVE_INFINITY
      for (let k = 0; k < poly.length; k++) {
        const p1 = poly[k]!
        const p2 = poly[(k + 1) % poly.length]!
        area2 += p1[0] * p2[1] - p2[0] * p1[1]
        if (p1[0] < fMinX) fMinX = p1[0]
        if (p1[0] > fMaxX) fMaxX = p1[0]
        if (p1[1] < fMinZ) fMinZ = p1[1]
        if (p1[1] > fMaxZ) fMaxZ = p1[1]
      }
      if (area2 > 0.2) {
        faces.push(poly)
        faceAabbs.push({ minX: fMinX, maxX: fMaxX, minZ: fMinZ, maxZ: fMaxZ })
      }
    }
  }

  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  let totalWallLen = 0
  let coveredWallLen = 0

  for (const w of validWalls) {
    for (const pt of [w.start, w.end]) {
      if (pt[0] < minX) minX = pt[0]
      if (pt[0] > maxX) maxX = pt[0]
      if (pt[1] < minZ) minZ = pt[1]
      if (pt[1] > maxZ) maxZ = pt[1]
    }
    if (w.lengthM < 0.05) continue
    totalWallLen += w.lengthM
    if (faces.length > 0) {
      const mx = (w.start[0] + w.end[0]) / 2
      const mz = (w.start[1] + w.end[1]) / 2
      const probe = w.thicknessM / 2 + 0.2
      const pxPos = mx + w.nx * probe
      const pzPos = mz + w.nz * probe
      const pxNeg = mx - w.nx * probe
      const pzNeg = mz - w.nz * probe
      let touchesFace = false
      for (let fi = 0; fi < faces.length; fi++) {
        const fb = faceAabbs[fi]!
        const face = faces[fi]!
        if (
          pxPos >= fb.minX &&
          pxPos <= fb.maxX &&
          pzPos >= fb.minZ &&
          pzPos <= fb.maxZ &&
          pointInPolygon2D(pxPos, pzPos, face)
        ) {
          touchesFace = true
          break
        }
        if (
          pxNeg >= fb.minX &&
          pxNeg <= fb.maxX &&
          pzNeg >= fb.minZ &&
          pzNeg <= fb.maxZ &&
          pointInPolygon2D(pxNeg, pzNeg, face)
        ) {
          touchesFace = true
          break
        }
      }
      if (touchesFace) coveredWallLen += w.lengthM
    }
  }

  const complete = faces.length > 0 && totalWallLen > 0 && coveredWallLen / totalWallLen >= 0.72
  const aabb: XzBounds2D | null =
    Number.isFinite(minX) && Number.isFinite(minZ) ? { minX, maxX, minZ, maxZ } : null

  return { faces, complete, aabb }
}

/**
 * 16-ray analytic wall enclosure test: returns `true` when `(px, pz)` lies strictly inside
 * a closed walled envelope (immune to interior partition walls, concave L/U shapes, and rotations).
 */
export function isPointEnclosedByWalls(
  px: number,
  pz: number,
  walls: readonly CanonicalWall[],
): boolean {
  if (!Number.isFinite(px) || !Number.isFinite(pz) || walls.length < 3) return false
  const RAYS = 16
  const phase = 0.037 // irrational-like offset avoids dead-parallel rays and corner grazing
  for (let k = 0; k < RAYS; k++) {
    const ang = phase + (k * Math.PI * 2) / RAYS
    const rdx = Math.cos(ang)
    const rdz = Math.sin(ang)
    let hit = false
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i]!
      const ax = w.start[0]
      const az = w.start[1]
      const ex = w.end[0] - ax
      const ez = w.end[1] - az
      const denom = rdx * ez - rdz * ex
      if (Math.abs(denom) <= 1e-10) continue
      const t = ((ax - px) * ez - (az - pz) * ex) / denom
      if (t <= 1e-4) continue
      const u = ((ax - px) * rdz - (az - pz) * rdx) / denom
      const ext = Math.min(0.25, 0.15 / Math.max(0.25, w.lengthM))
      if (u >= -ext && u <= 1 + ext) {
        hit = true
        break
      }
    }
    if (!hit) return false
  }
  return true
}

function buildBaseRoomPolygonsFromNodes(
  roomNodes: readonly SceneNodeLike[],
): BaseRoomPolygon[] {
  const rooms: BaseRoomPolygon[] = []
  for (const n of roomNodes) {
    if (!Array.isArray(n.polygon) || n.polygon.length < 3) continue

    const poly: Vec2[] = []
    for (const pt of n.polygon) {
      if (!Array.isArray(pt) || pt.length < 2) continue
      const x = pt[0]
      const z = pt[1]
      if (typeof x === 'number' && Number.isFinite(x) && typeof z === 'number' && Number.isFinite(z)) {
        poly.push([x, z])
      }
    }
    if (poly.length < 3) continue

    const bounds = polygonBounds2D(poly)
    if (!bounds) continue

    const { areaSqM, centroid } = polygonAreaAndCentroid(poly)
    const name = typeof n.name === 'string' && n.name.trim().length > 0 ? n.name.trim() : n.id
    const rawCategory =
      typeof n.category === 'string' && n.category.trim().length > 0
        ? n.category.trim()
        : typeof n.roomCategory === 'string' && n.roomCategory.trim().length > 0
          ? n.roomCategory.trim()
          : ''
    const normalizedText = normalizeTextNfd(rawCategory ? `${name} ${rawCategory}` : name)

    rooms.push({
      id: n.id,
      name,
      rawCategory,
      normalizedText,
      polygon: poly,
      areaSqM,
      areaSqFt: areaSqM * SQM_TO_SQFT,
      centroid,
      bounds,
    })
  }
  return rooms
}

/**
 * Extract base room/zone polygons on a level with NFD-normalized text, shoelace area/centroid,
 * and tight XZ bounds.
 */
export function extractBaseRoomPolygons(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId?: string | null,
  opts?: { readonly includeHidden?: boolean; readonly includeUnparented?: boolean },
): BaseRoomPolygon[] {
  const includeHidden = opts?.includeHidden ?? false
  const includeUnparented = opts?.includeUnparented ?? false
  const roomNodes: SceneNodeLike[] = []

  for (const n of Object.values(nodes)) {
    if (n.type !== 'zone' && n.type !== 'room') continue
    if (!includeHidden && n.visible === false) continue
    if (levelId && !belongsToLevel(nodes, n, levelId, { includeUnparented })) continue
    roomNodes.push(n)
  }

  return buildBaseRoomPolygonsFromNodes(roomNodes)
}

/**
 * Merge overlapping/adjacent 2D axis-aligned boxes transitively (O(K^2) connected-components
 * closure) so room iteration order `[A, C, B]` always merges into one unified envelope while
 * genuinely detached structures remain separate clusters.
 */
function mergeConnectedBoxes(
  boxes: ReadonlyArray<{ minX: number; maxX: number; minZ: number; maxZ: number }>,
  gapToleranceM: number,
): Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> {
  const n = boxes.length
  if (n <= 1) return boxes.map((b) => ({ ...b }))

  const used = new Uint8Array(n)
  const clusters: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = []

  for (let i = 0; i < n; i++) {
    if (used[i]) continue
    used[i] = 1
    const cur = { ...boxes[i]! }
    let grew = true
    while (grew) {
      grew = false
      for (let j = i + 1; j < n; j++) {
        if (used[j]) continue
        const b = boxes[j]!
        if (
          cur.minX <= b.maxX + gapToleranceM &&
          cur.maxX >= b.minX - gapToleranceM &&
          cur.minZ <= b.maxZ + gapToleranceM &&
          cur.maxZ >= b.minZ - gapToleranceM
        ) {
          if (b.minX < cur.minX) cur.minX = b.minX
          if (b.maxX > cur.maxX) cur.maxX = b.maxX
          if (b.minZ < cur.minZ) cur.minZ = b.minZ
          if (b.maxZ > cur.maxZ) cur.maxZ = b.maxZ
          used[j] = 1
          grew = true
        }
      }
      // Also fold any earlier completed cluster now overlapped by the grown bounding box
      for (let k = clusters.length - 1; k >= 0; k--) {
        const prev = clusters[k]!
        if (
          cur.minX <= prev.maxX + gapToleranceM &&
          cur.maxX >= prev.minX - gapToleranceM &&
          cur.minZ <= prev.maxZ + gapToleranceM &&
          cur.maxZ >= prev.minZ - gapToleranceM
        ) {
          if (prev.minX < cur.minX) cur.minX = prev.minX
          if (prev.maxX > cur.maxX) cur.maxX = prev.maxX
          if (prev.minZ < cur.minZ) cur.minZ = prev.minZ
          if (prev.maxZ > cur.maxZ) cur.maxZ = prev.maxZ
          // O(1) swap-pop removal
          const last = clusters.length - 1
          if (k !== last) clusters[k] = clusters[last]!
          clusters.pop()
          grew = true
        }
      }
    }
    clusters.push(cur)
  }

  return clusters
}

/**
 * Compute world/level-local XZ bounds and resolved story height of a level from its walls and slabs.
 * Returns `null` when no valid walls or slabs exist on the level.
 */
export function computeLevelBounds(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null,
  opts?: { readonly includeHidden?: boolean; readonly includeUnparented?: boolean },
): LevelBounds | null {
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY

  for (const n of Object.values(nodes)) {
    if (!opts?.includeHidden && n.visible === false) continue
    if (!belongsToLevel(nodes, n, levelId, opts)) continue

    if (n.type === 'wall' && Array.isArray(n.start) && Array.isArray(n.end)) {
      const sx = n.start[0]
      const sz = n.start[1]
      const ex = n.end[0]
      const ez = n.end[1]
      if (
        typeof sx === 'number' &&
        Number.isFinite(sx) &&
        typeof sz === 'number' &&
        Number.isFinite(sz) &&
        typeof ex === 'number' &&
        Number.isFinite(ex) &&
        typeof ez === 'number' &&
        Number.isFinite(ez)
      ) {
        if (sx < minX) minX = sx
        if (ex < minX) minX = ex
        if (sx > maxX) maxX = sx
        if (ex > maxX) maxX = ex
        if (sz < minZ) minZ = sz
        if (ez < minZ) minZ = ez
        if (sz > maxZ) maxZ = sz
        if (ez > maxZ) maxZ = ez
      }
    } else if (n.type === 'slab' && Array.isArray(n.polygon)) {
      for (const pt of n.polygon) {
        if (!Array.isArray(pt) || pt.length < 2) continue
        const x = pt[0]
        const z = pt[1]
        if (typeof x === 'number' && Number.isFinite(x) && typeof z === 'number' && Number.isFinite(z)) {
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (z < minZ) minZ = z
          if (z > maxZ) maxZ = z
        }
      }
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minZ)) return null

  const widthM = Math.max(0, maxX - minX)
  const depthM = Math.max(0, maxZ - minZ)
  const heightM = resolveLevelHeightM(
    nodes,
    levelId,
    opts?.includeHidden || opts?.includeUnparented
      ? {
          includeHiddenWalls: opts.includeHidden,
          includeUnparentedWalls: opts.includeUnparented,
        }
      : undefined,
  )

  return {
    minX,
    maxX,
    minZ,
    maxZ,
    widthM,
    depthM,
    heightM,
    centerX: (minX + maxX) / 2,
    centerZ: (minZ + maxZ) / 2,
  }
}

function clusterLevelFootprintsFromNodes(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null,
  walls: readonly SceneNodeLike[],
  slabs: readonly SceneNodeLike[],
  gapToleranceM: number,
  precomputedBounds?: XzBounds2D | null,
  opts?: { readonly includeHidden?: boolean; readonly includeUnparented?: boolean },
): FootprintCluster[] {
  const slabBoxes: Array<{
    id: string
    minX: number
    maxX: number
    minZ: number
    maxZ: number
    elev: number
  }> = []
  for (const slab of slabs) {
    const b = polygonBounds2D(slab.polygon as ReadonlyArray<Vec2>)
    if (!b) continue
    if (b.maxX - b.minX > 0.5 && b.maxZ - b.minZ > 0.5) {
      const elev = typeof slab.elevation === 'number' && Number.isFinite(slab.elevation) ? slab.elevation : 0
      slabBoxes.push({ id: slab.id, ...b, elev })
    }
  }

  const seedBoxes: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = slabBoxes.map(
    (b) => ({ minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ }),
  )

  const wallBoxes: Array<{
    id: string
    minX: number
    maxX: number
    minZ: number
    maxZ: number
    height: number
    elev: number
  }> = []
  for (const w of walls) {
    const sx = w.start![0]
    const sz = w.start![1]
    const ex = w.end![0]
    const ez = w.end![1]
    if (
      typeof sx !== 'number' ||
      !Number.isFinite(sx) ||
      typeof sz !== 'number' ||
      !Number.isFinite(sz) ||
      typeof ex !== 'number' ||
      !Number.isFinite(ex) ||
      typeof ez !== 'number' ||
      !Number.isFinite(ez)
    ) {
      continue
    }
    const wb = {
      id: w.id,
      minX: Math.min(sx, ex),
      maxX: Math.max(sx, ex),
      minZ: Math.min(sz, ez),
      maxZ: Math.max(sz, ez),
      height: resolveWallHeightM(nodes, w, 2.55),
      elev: typeof w.elevation === 'number' && Number.isFinite(w.elevation) ? w.elevation : 0,
    }
    wallBoxes.push(wb)
    const touchesSlab = slabBoxes.some(
      (sb) =>
        wb.minX <= sb.maxX + gapToleranceM &&
        wb.maxX >= sb.minX - gapToleranceM &&
        wb.minZ <= sb.maxZ + gapToleranceM &&
        wb.maxZ >= sb.minZ - gapToleranceM,
    )
    if (!touchesSlab) {
      seedBoxes.push({ minX: wb.minX, maxX: wb.maxX, minZ: wb.minZ, maxZ: wb.maxZ })
    }
  }

  const merged = mergeConnectedBoxes(seedBoxes, gapToleranceM).filter(
    (c) => c.maxX - c.minX > 0.5 && c.maxZ - c.minZ > 0.5,
  )

  if (merged.length === 0) {
    const b = precomputedBounds !== undefined ? precomputedBounds : computeLevelBounds(nodes, levelId, opts)
    if (!b) return []
    const widthM = Math.max(0, b.maxX - b.minX)
    const depthM = Math.max(0, b.maxZ - b.minZ)
    if (widthM <= 0.5 || depthM <= 0.5) return []
    const fallbackH =
      'heightM' in b && typeof (b as LevelBounds).heightM === 'number'
        ? (b as LevelBounds).heightM
        : resolveLevelHeightM(
            nodes,
            levelId,
            opts?.includeHidden || opts?.includeUnparented
              ? {
                  includeHiddenWalls: opts.includeHidden,
                  includeUnparentedWalls: opts.includeUnparented,
                }
              : undefined,
          )
    const globalAvgH =
      wallBoxes.length > 0 ? wallBoxes.reduce((s, w) => s + w.height, 0) / wallBoxes.length : fallbackH
    let fallbackMinElev = Number.POSITIVE_INFINITY
    for (const wb of wallBoxes) {
      if (wb.elev < fallbackMinElev) fallbackMinElev = wb.elev
    }
    for (const sb of slabBoxes) {
      if (sb.elev < fallbackMinElev) fallbackMinElev = sb.elev
    }
    return [
      {
        minX: b.minX,
        maxX: b.maxX,
        minZ: b.minZ,
        maxZ: b.maxZ,
        widthM,
        depthM,
        areaSqM: widthM * depthM,
        centerX: (b.minX + b.maxX) / 2,
        centerZ: (b.minZ + b.maxZ) / 2,
        avgWallHeightM: globalAvgH,
        baseElevationM: Number.isFinite(fallbackMinElev) ? fallbackMinElev : 0,
        slabIds: slabBoxes.map((s) => s.id),
        wallIds: wallBoxes.map((w) => w.id),
      },
    ]
  }

  const globalAvgH =
    wallBoxes.length > 0 ? wallBoxes.reduce((s, w) => s + w.height, 0) / wallBoxes.length : 2.55

  const clusters: FootprintCluster[] = merged.map((c) => {
    let hSum = 0
    let hCount = 0
    let minElev = Number.POSITIVE_INFINITY
    const wallIds: string[] = []
    const slabIds: string[] = []

    for (const wb of wallBoxes) {
      if (
        wb.minX <= c.maxX + gapToleranceM &&
        wb.maxX >= c.minX - gapToleranceM &&
        wb.minZ <= c.maxZ + gapToleranceM &&
        wb.maxZ >= c.minZ - gapToleranceM
      ) {
        wallIds.push(wb.id)
        hSum += wb.height
        hCount += 1
        if (wb.elev < minElev) minElev = wb.elev
      }
    }
    for (const sb of slabBoxes) {
      if (
        sb.minX <= c.maxX + gapToleranceM &&
        sb.maxX >= c.minX - gapToleranceM &&
        sb.minZ <= c.maxZ + gapToleranceM &&
        sb.maxZ >= c.minZ - gapToleranceM
      ) {
        slabIds.push(sb.id)
        if (sb.elev < minElev) minElev = sb.elev
      }
    }

    const widthM = c.maxX - c.minX
    const depthM = c.maxZ - c.minZ
    return {
      minX: c.minX,
      maxX: c.maxX,
      minZ: c.minZ,
      maxZ: c.maxZ,
      widthM,
      depthM,
      areaSqM: widthM * depthM,
      centerX: (c.minX + c.maxX) / 2,
      centerZ: (c.minZ + c.maxZ) / 2,
      avgWallHeightM: hCount > 0 ? hSum / hCount : globalAvgH,
      baseElevationM: Number.isFinite(minElev) ? minElev : 0,
      slabIds,
      wallIds,
    }
  })

  clusters.sort((a, b) => b.areaSqM - a.areaSqM || a.minX - b.minX || a.minZ - b.minZ)
  return clusters
}

/**
 * Partition slabs and walls on a level into connected building footprint clusters.
 * Guarantees detached rooms/buildings on the same level never bridge empty yard.
 */
export function clusterLevelFootprints(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null,
  gapToleranceM = 0.35,
  opts?: { readonly includeHidden?: boolean; readonly includeUnparented?: boolean },
): FootprintCluster[] {
  const walls: SceneNodeLike[] = []
  const slabs: SceneNodeLike[] = []
  for (const n of Object.values(nodes)) {
    if (!opts?.includeHidden && n.visible === false) continue
    if (!belongsToLevel(nodes, n, levelId, opts)) continue
    if (n.type === 'wall' && Array.isArray(n.start) && Array.isArray(n.end)) {
      walls.push(n)
    } else if (n.type === 'slab' && Array.isArray(n.polygon) && n.polygon.length >= 3) {
      slabs.push(n)
    }
  }
  const safeGapToleranceM = Number.isFinite(gapToleranceM) ? Math.max(0, gapToleranceM) : 0.35
  return clusterLevelFootprintsFromNodes(nodes, levelId, walls, slabs, safeGapToleranceM, undefined, opts)
}

/**
 * Determine whether a slab is an outdoor/unwalled surface (pool, patio, deck, yard pad,
 * exterior step) that must be excluded from interior floor-joist synthesis.
 */
export function isOutdoorOrUnwalledSlab(
  slab: SceneNodeLike,
  walls: readonly CanonicalWall[],
  outdoorZonePolys: ReadonlyArray<ReadonlyArray<Vec2>> = [],
  baseWallElev = 0,
): boolean {
  const rawLabel = `${String(slab.name ?? '')} ${String(slab.category ?? '')} ${String(slab.role ?? '')} ${String(slab.material ?? '')}`
  if (OUTDOOR_SLAB_RE.test(normalizeTextNfd(rawLabel))) return true

  if (!Array.isArray(slab.polygon) || slab.polygon.length < 3) return true
  const poly: Vec2[] = []
  for (const pt of slab.polygon) {
    if (!Array.isArray(pt) || pt.length < 2) continue
    const x = pt[0]
    const z = pt[1]
    if (typeof x === 'number' && Number.isFinite(x) && typeof z === 'number' && Number.isFinite(z)) {
      poly.push([x, z])
    }
  }
  if (poly.length < 3) return true
  const b = polygonBounds2D(poly)
  if (!b) return true

  let cx = 0
  let cz = 0
  for (const pt of poly) {
    cx += pt[0]
    cz += pt[1]
  }
  cx /= poly.length
  cz /= poly.length

  const samples: Vec2[] = []
  if (pointInPolygon2D(cx, cz, poly, 0)) samples.push([cx, cz])
  const gridN = 5
  for (let ix = 0; ix < gridN; ix++) {
    const sx = b.minX + ((b.maxX - b.minX) * (ix + 0.5)) / gridN
    for (let iz = 0; iz < gridN; iz++) {
      const sz = b.minZ + ((b.maxZ - b.minZ) * (iz + 0.5)) / gridN
      if (pointInPolygon2D(sx, sz, poly, 0)) samples.push([sx, sz])
    }
  }
  if (samples.length === 0) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!
      const b = poly[(i + 1) % poly.length]!
      const mx = (a[0] + b[0]) * 0.5
      const mz = (a[1] + b[1]) * 0.5
      const elen = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (elen > 1e-6) {
        const nx = (-(b[1] - a[1]) / elen) * 1e-4
        const nz = ((b[0] - a[0]) / elen) * 1e-4
        if (pointInPolygon2D(mx + nx, mz + nz, poly, 0)) {
          samples.push([mx + nx, mz + nz])
          continue
        }
        if (pointInPolygon2D(mx - nx, mz - nz, poly, 0)) {
          samples.push([mx - nx, mz - nz])
          continue
        }
      }
      samples.push([mx, mz])
    }
  }

  if (outdoorZonePolys.length > 0) {
    let outdoorCount = 0
    for (const [sx, sz] of samples) {
      if (outdoorZonePolys.some((zp) => pointInPolygon2D(sx, sz, zp, 0.02))) outdoorCount += 1
    }
    if (outdoorCount / samples.length >= 0.5) return true
  }

  if (walls.length >= 3) {
    let enclosed = 0
    for (const [sx, sz] of samples) {
      if (isPointEnclosedByWalls(sx, sz, walls)) enclosed += 1
    }
    const enclosedRatio = enclosed / samples.length
    const area = polygonArea2D(poly)
    const elev = typeof slab.elevation === 'number' && Number.isFinite(slab.elevation) ? slab.elevation : 0
    if (area < 4.5 && elev > baseWallElev + 0.12 && enclosedRatio < 0.5) return true
    if (enclosedRatio < 0.35) return true
  }

  return false
}

/**
 * Compile a unified `LevelFootprintModel` for a level combining planar wall-graph faces,
 * 16-ray wall enclosure fallback, NFD-normalized room polygons, and connected footprint clusters.
 *
 * Supports both:
 * - `'wall-first'` precedence (Electrical): points concealed inside wall thickness are interior
 *   even adjacent to outdoor zones; falls back cleanly to tight wall AABB on incomplete wall loops.
 * - `'room-first'` precedence (HVAC): explicit exterior room zones (pools/courtyards) override
 *   wall proximity; supports strict (`wallToleranceM: 0`) exterior-face probing.
 */
export function compileLevelFootprint(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null = null,
  walls?: readonly CanonicalWall[],
  opts?: { readonly includeHidden?: boolean; readonly includeUnparented?: boolean },
): LevelFootprintModel {
  const effectiveWalls = walls ?? extractCanonicalWalls(nodes, levelId, opts)
  const { faces: boundedFaces, complete: boundedFacesComplete, aabb: wallAabb } =
    extractBoundedWallFaces(effectiveWalls)

  // Single O(N) pass over nodes to gather visible rooms, walls, slabs, and XZ bounds
  const roomNodes: SceneNodeLike[] = []
  const visibleWallNodes: SceneNodeLike[] = []
  const visibleSlabNodes: SceneNodeLike[] = []
  let bMinX = Number.POSITIVE_INFINITY
  let bMaxX = Number.NEGATIVE_INFINITY
  let bMinZ = Number.POSITIVE_INFINITY
  let bMaxZ = Number.NEGATIVE_INFINITY

  for (const n of Object.values(nodes)) {
    if (!opts?.includeHidden && n.visible === false) continue
    if (levelId && !belongsToLevel(nodes, n, levelId, opts)) continue

    if (n.type === 'zone' || n.type === 'room') {
      roomNodes.push(n)
    } else if (n.type === 'wall' && Array.isArray(n.start) && Array.isArray(n.end)) {
      visibleWallNodes.push(n)
      const sx = n.start[0]
      const sz = n.start[1]
      const ex = n.end[0]
      const ez = n.end[1]
      if (
        typeof sx === 'number' &&
        Number.isFinite(sx) &&
        typeof sz === 'number' &&
        Number.isFinite(sz) &&
        typeof ex === 'number' &&
        Number.isFinite(ex) &&
        typeof ez === 'number' &&
        Number.isFinite(ez)
      ) {
        if (sx < bMinX) bMinX = sx
        if (ex < bMinX) bMinX = ex
        if (sx > bMaxX) bMaxX = sx
        if (ex > bMaxX) bMaxX = ex
        if (sz < bMinZ) bMinZ = sz
        if (ez < bMinZ) bMinZ = ez
        if (sz > bMaxZ) bMaxZ = sz
        if (ez > bMaxZ) bMaxZ = ez
      }
    } else if (n.type === 'slab' && Array.isArray(n.polygon)) {
      if (n.polygon.length >= 3) visibleSlabNodes.push(n)
      for (const pt of n.polygon) {
        if (!Array.isArray(pt) || pt.length < 2) continue
        const x = pt[0]
        const z = pt[1]
        if (typeof x === 'number' && Number.isFinite(x) && typeof z === 'number' && Number.isFinite(z)) {
          if (x < bMinX) bMinX = x
          if (x > bMaxX) bMaxX = x
          if (z < bMinZ) bMinZ = z
          if (z > bMaxZ) bMaxZ = z
        }
      }
    }
  }

  const levelBounds2D: XzBounds2D | null =
    Number.isFinite(bMinX) && Number.isFinite(bMinZ)
      ? { minX: bMinX, maxX: bMaxX, minZ: bMinZ, maxZ: bMaxZ }
      : null

  const roomPolygons = buildBaseRoomPolygonsFromNodes(roomNodes)
  const clusters = clusterLevelFootprintsFromNodes(
    nodes,
    levelId,
    visibleWallNodes,
    visibleSlabNodes,
    0.35,
    levelBounds2D,
    opts,
  )

  const defaultExteriorEntries = roomPolygons
    .filter((r) => OUTDOOR_ZONE_RE.test(r.normalizedText))
    .map((r) => ({ polygon: r.polygon, bounds: r.bounds, areaSqM: Math.max(1e-6, r.areaSqM) }))
  const defaultInteriorEntries = roomPolygons
    .filter((r) => !OUTDOOR_ZONE_RE.test(r.normalizedText))
    .map((r) => ({ polygon: r.polygon, bounds: r.bounds, areaSqM: Math.max(1e-6, r.areaSqM) }))

  const minContainingPolygonArea = (
    px: number,
    pz: number,
    overridePolys: readonly (readonly Vec2[])[] | undefined,
    defaultEntries: ReadonlyArray<{ readonly polygon: readonly Vec2[]; readonly bounds: XzBounds2D; readonly areaSqM: number }>,
  ): number => {
    let minArea = Number.POSITIVE_INFINITY
    if (overridePolys !== undefined) {
      for (let i = 0; i < overridePolys.length; i++) {
        const poly = overridePolys[i]!
        if (poly.length >= 3 && pointInPolygon2D(px, pz, poly)) {
          const area = Math.max(1e-6, polygonArea2D(poly))
          if (area < minArea) minArea = area
        }
      }
      return minArea
    }
    for (let i = 0; i < defaultEntries.length; i++) {
      const e = defaultEntries[i]!
      const eb = e.bounds
      if (px < eb.minX || px > eb.maxX || pz < eb.minZ || pz > eb.maxZ) continue
      if (e.polygon.length >= 3 && pointInPolygon2D(px, pz, e.polygon)) {
        if (e.areaSqM < minArea) minArea = e.areaSqM
      }
    }
    return minArea
  }

  const boundedFaceAabbs = boundedFaces.map((f) => polygonBounds2D(f))
  const pointInAnyBoundedFace = (px: number, pz: number): boolean => {
    for (let i = 0; i < boundedFaces.length; i++) {
      const fb = boundedFaceAabbs[i]
      if (fb && (px < fb.minX || px > fb.maxX || pz < fb.minZ || pz > fb.maxZ)) continue
      if (pointInPolygon2D(px, pz, boundedFaces[i]!)) return true
    }
    return false
  }

  let bounds: XzBounds2D | null = levelBounds2D ?? wallAabb
  if (!bounds && roomPolygons.length > 0) {
    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let minZ = Number.POSITIVE_INFINITY
    let maxZ = Number.NEGATIVE_INFINITY
    for (const r of roomPolygons) {
      if (r.bounds.minX < minX) minX = r.bounds.minX
      if (r.bounds.maxX > maxX) maxX = r.bounds.maxX
      if (r.bounds.minZ < minZ) minZ = r.bounds.minZ
      if (r.bounds.maxZ > maxZ) maxZ = r.bounds.maxZ
    }
    if (Number.isFinite(minX) && Number.isFinite(minZ)) {
      bounds = { minX, maxX, minZ, maxZ }
    }
  }

  const isPointInside = (
    px: number,
    pz: number,
    opts?: FootprintPointOptions,
  ): boolean => {
    if (!Number.isFinite(px) || !Number.isFinite(pz)) return false
    const precedence = opts?.precedence ?? 'wall-first'
    const outdoorOverride = opts?.outdoorPolygons
    const interiorOverride = opts?.interiorPolygons
    const outdoorCount = outdoorOverride ? outdoorOverride.length : defaultExteriorEntries.length
    const interiorCount = interiorOverride ? interiorOverride.length : defaultInteriorEntries.length

    const minIntArea = minContainingPolygonArea(px, pz, interiorOverride, defaultInteriorEntries)
    const minOutArea = minContainingPolygonArea(px, pz, outdoorOverride, defaultExteriorEntries)
    const inInterior = Number.isFinite(minIntArea)
    const inOutdoor = Number.isFinite(minOutArea)

    if (precedence === 'room-first') {
      const rawTol = opts?.wallToleranceM
      const wallTol =
        typeof rawTol === 'number' && Number.isFinite(rawTol) ? Math.max(0, rawTol) : 0.45
      if (inInterior && inOutdoor) return minIntArea < minOutArea
      if (inInterior) return true
      if (inOutdoor) return false

      if (effectiveWalls.length >= 3) {
        if (wallTol > 0) {
          const proj = findNearestWallToPoint(px, pz, effectiveWalls)
          if (proj && proj.distM <= wallTol) return true
        }
        if (boundedFacesComplete) {
          return pointInAnyBoundedFace(px, pz)
        }
        if (boundedFaces.length > 0 && pointInAnyBoundedFace(px, pz)) {
          return true
        }
        return isPointEnclosedByWalls(px, pz, effectiveWalls)
      }

      return interiorCount === 0 && outdoorCount === 0
    }

    // 'wall-first' precedence (Electrical default)
    const rawTol = opts?.wallToleranceM
    const wallTol =
      typeof rawTol === 'number' && Number.isFinite(rawTol) ? Math.max(0, rawTol) : 0.025
    if (effectiveWalls.length === 0) {
      if (inInterior && inOutdoor) return minIntArea < minOutArea
      if (inOutdoor) return false
      if (interiorCount > 0) return inInterior
      return true
    }

    const proj = findNearestWallToPoint(px, pz, effectiveWalls)
    if (proj && proj.distM <= proj.wall.thicknessM / 2 + wallTol) {
      return true
    }
    if (inInterior && inOutdoor) {
      return minIntArea < minOutArea
    }
    if (inOutdoor) {
      return false
    }
    if (inInterior) {
      return true
    }
    if (boundedFacesComplete) {
      return pointInAnyBoundedFace(px, pz)
    }
    if (boundedFaces.length > 0 && pointInAnyBoundedFace(px, pz)) {
      return true
    }
    if (isPointEnclosedByWalls(px, pz, effectiveWalls)) {
      return true
    }
    if (wallAabb) {
      return (
        px >= wallAabb.minX - wallTol &&
        px <= wallAabb.maxX + wallTol &&
        pz >= wallAabb.minZ - wallTol &&
        pz <= wallAabb.maxZ + wallTol
      )
    }
    return true
  }

  const isSegmentInsideWithEndpointSkip = (
    a: Vec3,
    b: Vec3,
    opts: FootprintSegmentOptions | undefined,
    allowStartSkip: boolean,
    allowEndSkip: boolean,
  ): boolean => {
    if (!isVec3(a) || !isVec3(b)) return false
    const dx = b[0] - a[0]
    const dz = b[2] - a[2]
    const segLenXZ = Math.hypot(dx, dz)
    if (!Number.isFinite(segLenXZ)) return false
    const rawSkip = opts?.skipExteriorEndpointMarginM
    const skipMargin =
      typeof rawSkip === 'number' && Number.isFinite(rawSkip) && rawSkip > 0 ? rawSkip : 0
    const startSkip = allowStartSkip ? skipMargin : 0
    const endSkip = allowEndSkip ? skipMargin : 0

    if (startSkip > 0 || endSkip > 0) {
      const aInside = isPointInside(a[0], a[2], opts)
      const bInside = isPointInside(b[0], b[2], opts)
      if (!aInside && startSkip === 0) return false
      if (!bInside && endSkip === 0) return false
      if (segLenXZ < 1e-6) {
        return aInside || bInside
      }

      const tStart = aInside ? 0 : Math.min(1, startSkip / segLenXZ)
      const tEnd = bInside ? 1 : Math.max(0, 1 - endSkip / segLenXZ)

      if (tStart > tEnd + 1e-9) {
        // Both endpoints are exterior and their allowed exterior margins overlap:
        // require the midpoint to lie inside so wholly-exterior segments fail closed.
        return isPointInside((a[0] + b[0]) * 0.5, (a[2] + b[2]) * 0.5, opts)
      }

      const rawStep = opts?.stepM
      const stepM = typeof rawStep === 'number' && Number.isFinite(rawStep) ? rawStep : 0.5
      const spanLen = (tEnd - tStart) * segLenXZ
      const steps =
        spanLen < 1e-6
          ? 0
          : Math.max(1, Math.min(1024, Math.ceil(spanLen / Math.max(0.1, stepM))))

      for (let s = 0; s <= steps; s++) {
        const t = steps === 0 ? tStart : tStart + ((tEnd - tStart) * s) / steps
        if (s === 0 && t === 0 && aInside) continue
        if (s === steps && t === 1 && bInside) continue
        if (!isPointInside(a[0] + dx * t, a[2] + dz * t, opts)) return false
      }
      return true
    }

    if (segLenXZ < 0.02) {
      return isPointInside(a[0], a[2], opts) && isPointInside(b[0], b[2], opts)
    }
    const rawStep = opts?.stepM
    const stepM = typeof rawStep === 'number' && Number.isFinite(rawStep) ? rawStep : 0.35
    const steps = Math.max(2, Math.min(1024, Math.ceil(segLenXZ / Math.max(0.1, stepM))))
    for (let s = 0; s <= steps; s++) {
      const f = s / steps
      if (!isPointInside(a[0] + dx * f, a[2] + dz * f, opts)) return false
    }
    return true
  }

  const isSegmentInside = (
    a: Vec3,
    b: Vec3,
    opts?: FootprintSegmentOptions,
  ): boolean =>
    isSegmentInsideWithEndpointSkip(
      a,
      b,
      opts,
      opts?.allowStartExteriorSkip !== false,
      opts?.allowEndExteriorSkip !== false,
    )

  const pathCrossesOutdoorVoid = (
    path: readonly Vec3[],
    opts?: FootprintSegmentOptions,
  ): boolean => {
    if (path.length < 2) return false
    const effectiveOpts: FootprintSegmentOptions =
      opts?.skipExteriorEndpointMarginM !== undefined
        ? opts
        : {
            ...opts,
            skipExteriorEndpointMarginM: opts?.precedence === 'room-first' ? 0.35 : 0,
          }
    const allowStart = effectiveOpts.allowStartExteriorSkip !== false
    const allowEnd = effectiveOpts.allowEndExteriorSkip !== false
    for (let i = 1; i < path.length; i++) {
      // Only allow exterior-endpoint skip margin on terminal polyline endpoints (`i === 1`
      // for start, `i === path.length - 1` for end); intermediate waypoints must stay inside.
      if (
        !isSegmentInsideWithEndpointSkip(
          path[i - 1]!,
          path[i]!,
          effectiveOpts,
          allowStart && i === 1,
          allowEnd && i === path.length - 1,
        )
      ) {
        return true
      }
    }
    return false
  }

  const clampPointInset = (
    px: number,
    pz: number,
    insetM = 0.12,
    opts?: FootprintPointOptions,
  ): Vec2 => {
    if (!Number.isFinite(px) || !Number.isFinite(pz)) {
      if (bounds) {
        return [round3((bounds.minX + bounds.maxX) * 0.5), round3((bounds.minZ + bounds.maxZ) * 0.5)]
      }
      return [0, 0]
    }
    const safeInsetM = typeof insetM === 'number' && Number.isFinite(insetM) ? insetM : 0.12
    if (effectiveWalls.length === 0) return [round3(px), round3(pz)]
    if (isPointInside(px, pz, opts)) {
      return [round3(px), round3(pz)]
    }
    const proj = findNearestWallToPoint(px, pz, effectiveWalls)
    if (!proj) return [round3(px), round3(pz)]
    const stepOff = proj.wall.thicknessM / 2 + Math.max(0.04, safeInsetM)
    const posCand: Vec2 = [
      round3(proj.projectedX + proj.wall.nx * stepOff),
      round3(proj.projectedZ + proj.wall.nz * stepOff),
    ]
    const negCand: Vec2 = [
      round3(proj.projectedX - proj.wall.nx * stepOff),
      round3(proj.projectedZ - proj.wall.nz * stepOff),
    ]
    const strictOpts: FootprintPointOptions = { ...opts, wallToleranceM: 0 }
    const posIn = isPointInside(posCand[0], posCand[1], strictOpts)
    const negIn = isPointInside(negCand[0], negCand[1], strictOpts)
    if (posIn && !negIn) return posCand
    if (negIn && !posIn) return negCand
    return [round3(proj.projectedX), round3(proj.projectedZ)]
  }

  return {
    levelId,
    boundedFaces,
    boundedFacesComplete,
    roomPolygons,
    clusters,
    bounds,
    isPointInside,
    isSegmentInside,
    pathCrossesOutdoorVoid,
    clampPointInset,
  }
}
