/**
 * Vaulted Ceiling Volume, Ceiling Joist Deck Plane, Joist-Bay Riser Snapping,
 * and Open-Room Exposed Hang (`MEP-HANG-01`) Guards (`@kruschdev/pascal-mep-kernel/framing`).
 */

import { belongsToLevel, resolveNodeLevelId } from '../anatomy/index' // [VERIFY_LOCALLY: belongsToLevel & resolveNodeLevelId exported from ../anatomy/index]
import type { SceneNodeLike, Vec3 } from '../types'
import type {
  CeilingJoistPlaneEnvelope,
  JoistGridSpec,
  VaultedCeilingVolumeSpec,
  WallSegmentLike2D,
} from './types'

const INCHES_TO_METERS = 0.0254

function finiteNum(val: unknown): number | undefined {
  if (typeof val === 'number') return Number.isFinite(val) ? val : undefined
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

function pointInPolygon2D(
  px: number,
  pz: number,
  poly: ReadonlyArray<readonly [number, number]>,
): boolean {
  if (poly.length < 3) return true
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i]![0]
    const zi = poly[i]![1]
    const xj = poly[j]![0]
    const zj = poly[j]![1]
    const intersect =
      zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function distancePointToSegment2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax
  const dz = bz - az
  const lenSq = dx * dx + dz * dz
  if (lenSq <= 1e-12) return Math.hypot(px - ax, pz - az)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq))
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t))
}

function extractPolygonBoundsXZ(
  rawPoly: unknown,
  offsetXZ: readonly [number, number] = [0, 0],
): {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  pts: Array<readonly [number, number]>
} | null {
  if (!Array.isArray(rawPoly) || rawPoly.length < 3) return null
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  const pts: Array<readonly [number, number]> = []
  for (const pt of rawPoly) {
    let x: number | undefined
    let z: number | undefined
    if (Array.isArray(pt) && pt.length >= 2) {
      x = finiteNum(pt[0])
      z = finiteNum(pt.length >= 3 ? pt[2] : pt[1])
    } else if (pt && typeof pt === 'object') {
      const rec = pt as Record<string, unknown>
      x = finiteNum(rec.x)
      z = finiteNum(rec.z ?? rec.y)
    }
    if (x !== undefined && z !== undefined) {
      const wx = x + offsetXZ[0]
      const wz = z + offsetXZ[1]
      if (wx < minX) minX = wx
      if (wx > maxX) maxX = wx
      if (wz < minZ) minZ = wz
      if (wz > maxZ) maxZ = wz
      pts.push([wx, wz])
    }
  }
  return pts.length >= 3 ? { minX, maxX, minZ, maxZ, pts } : null
}

/**
 * Extract vaulted ceiling volumes (`metadata?.vaulted === true`) on the target level.
 */
export function extractVaultedCeilingVolumes(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null = null,
): VaultedCeilingVolumeSpec[] {
  const out: VaultedCeilingVolumeSpec[] = []
  for (const node of Object.values(nodes)) {
    if (!node || node.visible === false) continue
    if (node.type !== 'ceiling' && node.type !== 'architecture:ceiling') continue
    if (!belongsToLevel(nodes, node, levelId)) continue

    const rec = node as Record<string, unknown>
    const meta =
      rec.metadata && typeof rec.metadata === 'object'
        ? (rec.metadata as Record<string, unknown>)
        : null
    if (!meta || meta.vaulted !== true) continue

    const pos = Array.isArray(node.position) ? node.position : [0, 0, 0]
    const ox = finiteNum(pos[0]) ?? 0
    const oz = finiteNum(pos[2]) ?? 0
    const polyBounds = extractPolygonBoundsXZ(
      rec.polygon ?? rec.points ?? rec.vertices ?? meta.polygon,
      [ox, oz],
    )

    const spanAxis: 'x' | 'z' =
      meta.spanAxis === 'z' || meta.ridgeAxis === 'x' ? 'z' : 'x'
    const runAxis: 'x' | 'z' = spanAxis === 'x' ? 'z' : 'x'

    const defaultSpanMin =
      spanAxis === 'x' ? (polyBounds?.minX ?? ox - 2) : (polyBounds?.minZ ?? oz - 2)
    const defaultSpanMax =
      spanAxis === 'x' ? (polyBounds?.maxX ?? ox + 2) : (polyBounds?.maxZ ?? oz + 2)
    const defaultRunMin =
      runAxis === 'z' ? (polyBounds?.minZ ?? oz - 2) : (polyBounds?.minX ?? ox - 2)
    const defaultRunMax =
      runAxis === 'z' ? (polyBounds?.maxZ ?? oz + 2) : (polyBounds?.maxX ?? ox + 2)

    const sMin = finiteNum(meta.spanMin) ?? defaultSpanMin
    const sMax = finiteNum(meta.spanMax) ?? defaultSpanMax
    const rMin = finiteNum(meta.runMin) ?? defaultRunMin
    const rMax = finiteNum(meta.runMax) ?? defaultRunMax
    const spanMin = Math.min(sMin, sMax)
    const spanMax = Math.max(sMin, sMax)
    const runMin = Math.min(rMin, rMax)
    const runMax = Math.max(rMin, rMax)

    const xMin = spanAxis === 'x' ? spanMin : runMin
    const xMax = spanAxis === 'x' ? spanMax : runMax
    const zMin = spanAxis === 'x' ? runMin : spanMin
    const zMax = spanAxis === 'x' ? runMax : spanMax
    const polygon: ReadonlyArray<readonly [number, number]> =
      polyBounds && polyBounds.pts.length >= 3
        ? polyBounds.pts
        : [
            [xMin, zMin],
            [xMax, zMin],
            [xMax, zMax],
            [xMin, zMax],
          ]

    const baseWallHeightM = finiteNum(meta.baseWallHeightM ?? rec.height) ?? 2.4384
    const plateHeightM = finiteNum(meta.plateHeightM) ?? baseWallHeightM
    const interiorSpringlineM = finiteNum(meta.interiorSpringlineM) ?? plateHeightM
    const peakHeightM =
      finiteNum(meta.peakHeightM) ?? Math.max(interiorSpringlineM + 0.6, plateHeightM + 0.9)
    // 2x8 collar tie sits at peakHeightM + 0.115 with half-depth 0.092 -> top is peakHeightM + 0.207
    const collarTieTopY = peakHeightM + 0.21
    const flatStripWidthM = Math.max(0, finiteNum(meta.flatStripWidthM) ?? 0)
    const ridgeCenterCoord = finiteNum(meta.ridgeCenterCoord) ?? (spanMin + spanMax) * 0.5

    out.push({
      ceilingId: node.id,
      levelId: resolveNodeLevelId(nodes, node) ?? levelId,
      roomName: typeof node.name === 'string' ? node.name : undefined,
      spanAxis,
      runAxis,
      spanMin,
      spanMax,
      runMin,
      runMax,
      polygon,
      baseWallHeightM,
      plateHeightM,
      interiorSpringlineM,
      peakHeightM,
      collarTieTopY,
      flatStripWidthM,
      ridgeCenterCoord,
    })
  }
  return out
}

function resolveLevelJoistDepthIn(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null,
): number {
  for (const n of Object.values(nodes)) {
    if (!n || n.visible === false) continue
    if (!belongsToLevel(nodes, n, levelId)) continue
    const rec = n as Record<string, unknown>
    const meta =
      rec.metadata && typeof rec.metadata === 'object'
        ? (rec.metadata as Record<string, unknown>)
        : null
    const explicitIn =
      finiteNum(rec.ceilingJoistDepthIn) ??
      finiteNum(rec.joistDepthIn) ??
      finiteNum(meta?.ceilingJoistDepthIn) ??
      finiteNum(meta?.joistDepthIn)
    if (explicitIn !== undefined && explicitIn > 0) return explicitIn
    const explicitM =
      finiteNum(rec.ceilingJoistDepthM) ??
      finiteNum(rec.joistDepthM) ??
      finiteNum(meta?.ceilingJoistDepthM) ??
      finiteNum(meta?.joistDepthM)
    if (explicitM !== undefined && explicitM > 0) return explicitM / INCHES_TO_METERS
  }
  return 7.25
}

/**
 * Infer ceiling/rafter tie joist grid matching `framing-graph.ts` gable roof layout:
 * `xStart = px - w / 2 + 0.08`, `spacingM = 0.4064` (16" o.c.), `thicknessM = 0.0381` (1.5" nominal).
 */
export function inferLevelCeilingJoistGrid(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null = null,
): JoistGridSpec | null {
  const all = Object.values(nodes)
  const spacingM = 0.4064
  const thicknessM = 0.0381
  const joistDepthIn = resolveLevelJoistDepthIn(nodes, levelId)
  const joistDepthM = (joistDepthIn > 0 ? joistDepthIn : 7.25) * INCHES_TO_METERS

  const roofSegs = all.filter(
    (n) =>
      n &&
      n.visible !== false &&
      n.type === 'roof-segment' &&
      belongsToLevel(nodes, n, levelId),
  )
  // Prefer the primary standard gable roof segment (non-valleyClip, largest area)
  const gableSegs = roofSegs
    .filter((r) => {
      const rec = r as Record<string, unknown>
      const meta =
        rec.metadata && typeof rec.metadata === 'object'
          ? (rec.metadata as Record<string, unknown>)
          : null
      return rec.roofType === 'gable' && !meta?.valleyClip && !meta?.openSides
    })
    .sort((a, b) => {
      const recA = a as Record<string, unknown>
      const recB = b as Record<string, unknown>
      const aArea = (finiteNum(recA.width) ?? 4) * (finiteNum(recA.depth) ?? 4)
      const bArea = (finiteNum(recB.width) ?? 4) * (finiteNum(recB.depth) ?? 4)
      return bArea - aArea
    })
  const roofCandidate = gableSegs[0] ?? roofSegs[0]

  if (roofCandidate) {
    const rec = roofCandidate as Record<string, unknown>
    const pos = Array.isArray(roofCandidate.position) ? roofCandidate.position : [0, 2.4384, 0]
    const px = finiteNum(pos[0]) ?? 0
    const py = finiteNum(pos[1]) ?? 2.4384
    const pz = finiteNum(pos[2]) ?? 0
    const w = finiteNum(rec.width) ?? 8.0
    const d = finiteNum(rec.depth) ?? 6.0
    const rotY = Array.isArray(rec.rotation)
      ? (finiteNum(rec.rotation[1]) ?? 0)
      : (finiteNum(rec.rotation) ?? 0)
    const rotated90 = Math.abs(Math.sin(rotY)) > Math.SQRT1_2

    if (!rotated90) {
      return {
        levelId,
        roofId: roofCandidate.id,
        spanAxis: 'z',
        stepAxis: 'x',
        stepStartM: px - w / 2 + 0.08,
        stepEndM: px + w / 2 - 0.08,
        spanMinM: pz - d / 2,
        spanMaxM: pz + d / 2,
        spacingM,
        thicknessM,
        joistDepthM,
        bottomElevationM: py,
      }
    }
    return {
      levelId,
      roofId: roofCandidate.id,
      spanAxis: 'x',
      stepAxis: 'z',
      stepStartM: pz - w / 2 + 0.08,
      stepEndM: pz + w / 2 - 0.08,
      spanMinM: px - d / 2,
      spanMaxM: px + d / 2,
      spacingM,
      thicknessM,
      joistDepthM,
      bottomElevationM: py,
    }
  }

  return null
}

/**
 * Snap a vertical riser XZ coordinate cleanly into the nearest clear 16" OC ceiling-joist bay
 * while staying inside `roomPolygon`.
 */
export function snapRiserToJoistBay(
  posXZ: readonly [number, number],
  riserOuterWidthM: number,
  grid: JoistGridSpec | null | undefined,
  roomPolygon?: ReadonlyArray<readonly [number, number]> | null,
  clearanceM = 0.02,
): {
  positionXZ: [number, number]
  bayIndex: number
  shiftedM: number
  fitsInBay: boolean
} {
  const base: [number, number] = [posXZ[0], posXZ[1]]
  if (!grid || grid.spacingM <= grid.thicknessM) {
    return { positionXZ: base, bayIndex: -1, shiftedM: 0, fitsInBay: true }
  }

  const coord = grid.stepAxis === 'x' ? posXZ[0] : posXZ[1]
  const otherCoord = grid.stepAxis === 'x' ? posXZ[1] : posXZ[0]
  const halfRiser = Math.max(0, riserOuterWidthM) * 0.5
  const halfJoist = grid.thicknessM * 0.5
  const pad = halfRiser + Math.max(0, clearanceM) + halfJoist
  if (
    otherCoord < grid.spanMinM - pad ||
    otherCoord > grid.spanMaxM + pad ||
    coord < grid.stepStartM - grid.spacingM - pad ||
    coord > grid.stepEndM + grid.spacingM + pad
  ) {
    return { positionXZ: base, bayIndex: -1, shiftedM: 0, fitsInBay: true }
  }
  const clearBayWidthM = grid.spacingM - grid.thicknessM
  const requiredBayWidthM = riserOuterWidthM + 2 * Math.max(0, clearanceM)
  const fitsInBay = requiredBayWidthM <= clearBayWidthM + 1e-6

  const rawIdx = Math.floor((coord - grid.stepStartM) / grid.spacingM)
  const maxIdx = Math.max(
    1,
    Math.floor((grid.stepEndM - grid.stepStartM) / grid.spacingM),
  )

  const candidateIndices: number[] = []
  for (let delta = 0; delta <= 4; delta++) {
    const k1 = rawIdx + delta
    if (k1 >= 0 && k1 < maxIdx) candidateIndices.push(k1)
    if (delta > 0) {
      const k2 = rawIdx - delta
      if (k2 >= 0 && k2 < maxIdx) candidateIndices.push(k2)
    }
  }

  let bestPos: [number, number] = base
  let bestBay = rawIdx
  let bestDist = Infinity
  let foundValid = false

  for (const k of candidateIndices) {
    const leftJoistCenter = grid.stepStartM + k * grid.spacingM
    const rightJoistCenter = leftJoistCenter + grid.spacingM
    const minAllowed = leftJoistCenter + halfJoist + halfRiser + clearanceM
    const maxAllowed = rightJoistCenter - halfJoist - halfRiser - clearanceM
    const bayCenter = (leftJoistCenter + rightJoistCenter) * 0.5
    const snappedCoord =
      minAllowed <= maxAllowed
        ? Math.min(maxAllowed, Math.max(minAllowed, coord))
        : bayCenter
    const roundedSnapped = Math.round(snappedCoord * 1000) / 1000

    const candidateXZ: [number, number] =
      grid.stepAxis === 'x' ? [roundedSnapped, otherCoord] : [otherCoord, roundedSnapped]

    if (
      roomPolygon &&
      roomPolygon.length >= 3 &&
      !pointInPolygon2D(candidateXZ[0], candidateXZ[1], roomPolygon)
    ) {
      const roundedCenter = Math.round(bayCenter * 1000) / 1000
      const centerXZ: [number, number] =
        grid.stepAxis === 'x' ? [roundedCenter, otherCoord] : [otherCoord, roundedCenter]
      if (!pointInPolygon2D(centerXZ[0], centerXZ[1], roomPolygon)) continue
      const centerDist = Math.abs(roundedCenter - coord)
      if (centerDist < bestDist) {
        bestDist = centerDist
        bestPos = centerXZ
        bestBay = k
        foundValid = true
      }
      continue
    }

    const dist = Math.abs(roundedSnapped - coord)
    if (dist < bestDist) {
      bestDist = dist
      bestPos = candidateXZ
      bestBay = k
      foundValid = true
    }
  }

  if (!foundValid) {
    return { positionXZ: base, bayIndex: rawIdx, shiftedM: 0, fitsInBay }
  }

  return {
    positionXZ: bestPos,
    bayIndex: bestBay,
    shiftedM: Math.hypot(bestPos[0] - base[0], bestPos[1] - base[1]),
    fitsInBay,
  }
}

/**
 * Evaluate the interior finished ceiling height `Y` (meters above level floor) at `(x, z)`
 * inside a `VaultedCeilingVolumeSpec`. Returns `null` when `(x, z)` lies outside the vaulted polygon.
 */
export function evalVaultedCeilingY(
  vault: VaultedCeilingVolumeSpec,
  x: number,
  z: number,
): number | null {
  const spanCoord = vault.spanAxis === 'x' ? x : z
  const runCoord = vault.runAxis === 'z' ? z : x
  if (
    spanCoord < vault.spanMin - 1e-4 ||
    spanCoord > vault.spanMax + 1e-4 ||
    runCoord < vault.runMin - 1e-4 ||
    runCoord > vault.runMax + 1e-4
  ) {
    return null
  }
  if (vault.polygon.length >= 3 && !pointInPolygon2D(x, z, vault.polygon)) {
    return null
  }

  const halfFlat = Math.max(0, vault.flatStripWidthM) * 0.5
  const ridge = vault.ridgeCenterCoord
  const distFromRidge = Math.abs(spanCoord - ridge)
  if (distFromRidge <= halfFlat + 1e-6) {
    return vault.peakHeightM
  }

  const sideSpan =
    spanCoord < ridge
      ? Math.max(1e-4, ridge - halfFlat - vault.spanMin)
      : Math.max(1e-4, vault.spanMax - (ridge + halfFlat))
  const t = Math.min(1, Math.max(0, (distFromRidge - halfFlat) / sideSpan))
  return vault.peakHeightM - t * (vault.peakHeightM - vault.interiorSpringlineM)
}

/**
 * Return `true` when `(x, y, z)` intrudes into the open vaulted room air or scissor/collar-tie
 * keep-out zone of `vault` (i.e. `y - halfV < ceilingY + clearanceM` and above floor soffit).
 * Note: routing ABOVE the vaulted ceiling + collar tie (`y - halfV >= collarTieTopY`) is clear,
 * provided the outer roof shell also clears it.
 */
export function isPointInVaultedCeilingVolume(
  x: number,
  y: number,
  z: number,
  vault: VaultedCeilingVolumeSpec,
  halfV = 0.02,
  clearanceM = 0.025,
): boolean {
  const ceilY = evalVaultedCeilingY(vault, x, z)
  if (ceilY === null) return false
  const hv = Math.max(0.005, halfV)
  // Ignore sub-floor / low wall base wiring below the springline wall band
  if (y + hv <= vault.interiorSpringlineM - 0.02) return false
  const minLegalAtticBottomY = Math.max(ceilY + clearanceM, vault.collarTieTopY)
  return y - hv < minLegalAtticBottomY - 1e-6
}

/**
 * Verify that no horizontal/sloped overhead segment of `path` intrudes into any vaulted ceiling volume.
 */
export function pathClearOfVaultedCeilings(
  path: ReadonlyArray<Vec3>,
  vaults: ReadonlyArray<VaultedCeilingVolumeSpec> | undefined,
  halfV: number,
  clearanceM = 0.025,
): boolean {
  if (!vaults || vaults.length === 0 || path.length === 0) return true
  if (path.length === 1) {
    const p = path[0]!
    return !vaults.some((v) => isPointInVaultedCeilingVolume(p[0], p[1], p[2], v, halfV, clearanceM))
  }
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!
    const b = path[i]!
    const dHoriz = Math.hypot(b[0] - a[0], b[2] - a[2])
    if (dHoriz < 0.025) continue
    const segLen = Math.hypot(dHoriz, b[1] - a[1])
    const steps = Math.max(2, Math.ceil(segLen / 0.18))
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const px = a[0] + (b[0] - a[0]) * t
      const py = a[1] + (b[1] - a[1]) * t
      const pz = a[2] + (b[2] - a[2]) * t
      for (let vi = 0; vi < vaults.length; vi++) {
        if (isPointInVaultedCeilingVolume(px, py, pz, vaults[vi]!, halfV, clearanceM)) {
          return false
        }
      }
    }
  }
  return true
}

/**
 * Verify that no horizontal MEP segment (`dHoriz >= 0.025m`) slices across a `ceiling-joist` deck plane
 * outside vaulted ceiling polygons.
 */
export function pathClearOfCeilingJoists(
  path: ReadonlyArray<Vec3>,
  joistPlanes:
    | ReadonlyArray<CeilingJoistPlaneEnvelope>
    | {
        readonly joistPlanes?: ReadonlyArray<CeilingJoistPlaneEnvelope>
        readonly vaultedPolygons?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>
      }
    | undefined,
  halfV: number,
  halfH = 0,
  vaultedPolygons?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
): boolean {
  const planes = Array.isArray(joistPlanes)
    ? joistPlanes
    : (joistPlanes as { readonly joistPlanes?: ReadonlyArray<CeilingJoistPlaneEnvelope> } | undefined)
        ?.joistPlanes
  if (!planes || planes.length === 0) return true
  const vaults =
    vaultedPolygons ??
    (!Array.isArray(joistPlanes)
      ? (
          joistPlanes as {
            readonly vaultedPolygons?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>
          }
        )?.vaultedPolygons
      : undefined)
  const hv = Math.max(0.01, halfV)
  const hh = Math.max(0, halfH)
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!
    const b = path[i]!
    const dHoriz = Math.hypot(b[0] - a[0], b[2] - a[2])
    if (dHoriz < 0.025) continue
    const segMinY = Math.min(a[1], b[1]) - hv
    const segMaxY = Math.max(a[1], b[1]) + hv
    const activePlanes = planes.filter(
      (jp) => segMaxY > jp.joistBotY - 0.006 && segMinY < jp.joistTopY + 0.006,
    )
    if (activePlanes.length === 0) continue
    const segLen = Math.hypot(dHoriz, b[1] - a[1])
    const steps = Math.max(2, Math.ceil(segLen / 0.18))
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const px = a[0] + (b[0] - a[0]) * t
      const py = a[1] + (b[1] - a[1]) * t
      const pz = a[2] + (b[2] - a[2]) * t
      if (vaults && vaults.length > 0) {
        const inVaultAt = (qx: number, qz: number): boolean =>
          vaults.some((vp) => pointInPolygon2D(qx, qz, vp))
        const allInVault =
          hh > 0.01
            ? inVaultAt(px, pz) &&
              inVaultAt(px - hh, pz - hh) &&
              inVaultAt(px + hh, pz - hh) &&
              inVaultAt(px - hh, pz + hh) &&
              inVaultAt(px + hh, pz + hh)
            : inVaultAt(px, pz)
        if (allInVault) continue
      }
      for (const jp of activePlanes) {
        if (py + hv <= jp.joistBotY - 0.006 || py - hv >= jp.joistTopY + 0.006) continue
        const dx = px - jp.px
        const dz = pz - jp.pz
        const lx = dx * jp.cosR - dz * jp.sinR
        const lz = dx * jp.sinR + dz * jp.cosR
        if (
          lx >= jp.localMinX - hh &&
          lx <= jp.localMaxX + hh &&
          lz >= jp.localMinZ - hh &&
          lz <= jp.localMaxZ + hh
        ) {
          return false
        }
      }
    }
  }
  return true
}

/**
 * Verify that on an attic-ducted level (`ceilH > 1.8m`), no horizontal MEP segment (`dHoriz > 0.28m`)
 * floats exposed in open room air (`minFloorSoffitY < midY < ceilH - 0.025`) farther than `maxWallDistM`
 * (`0.24m`) from a structural or partition wall (`MEP-HANG-01`).
 */
export function pathClearOfOpenRoomHang(
  path: ReadonlyArray<Vec3>,
  walls: ReadonlyArray<WallSegmentLike2D> | undefined,
  ceilH: number,
  options?: {
    maxWallDistM?: number
    minFloorSoffitY?: number
    footprintContains?: (x: number, z: number) => boolean
  },
): boolean {
  if (!walls || walls.length === 0 || ceilH <= 1.8) return true
  const maxWallDistM = options?.maxWallDistM ?? 0.24
  const minFloorSoffitY = options?.minFloorSoffitY ?? 0.115
  const ceilCutY = ceilH - 0.025
  const fp = options?.footprintContains

  const minDistToAnyWall = (px: number, pz: number): number => {
    let best = Number.POSITIVE_INFINITY
    for (let wi = 0; wi < walls.length; wi++) {
      const w = walls[wi]!
      const d = distancePointToSegment2D(px, pz, w.start[0], w.start[1], w.end[0], w.end[1])
      if (d < best) {
        best = d
        if (best <= maxWallDistM) return best
      }
    }
    return best
  }

  let exposedRunM = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!
    const b = path[i]!
    const dHoriz = Math.hypot(b[0] - a[0], b[2] - a[2])
    if (dHoriz <= 1e-4) {
      if (Math.max(a[1], b[1]) >= ceilCutY || Math.min(a[1], b[1]) <= minFloorSoffitY) {
        exposedRunM = 0
      }
      continue
    }
    const dy = b[1] - a[1]
    let t0 = 0
    let t1 = 1
    if (Math.abs(dy) <= 1e-5) {
      if (a[1] <= minFloorSoffitY || a[1] >= ceilCutY) {
        exposedRunM = 0
        continue
      }
    } else {
      const ta = (minFloorSoffitY - a[1]) / dy
      const tb = (ceilCutY - a[1]) / dy
      t0 = Math.max(0, Math.min(ta, tb))
      t1 = Math.min(1, Math.max(ta, tb))
      if (t1 <= t0 + 1e-6) {
        exposedRunM = 0
        continue
      }
    }
    const bandHoriz = dHoriz * (t1 - t0)
    const steps = Math.max(2, Math.ceil(bandHoriz / 0.14))
    const stepHoriz = bandHoriz / steps
    if (t0 > 1e-4) exposedRunM = 0
    for (let s = 0; s <= steps; s++) {
      const t = t0 + ((t1 - t0) * s) / steps
      const px = a[0] + (b[0] - a[0]) * t
      const pz = a[2] + (b[2] - a[2]) * t
      const dWall = minDistToAnyWall(px, pz)
      if (dWall <= maxWallDistM || (dWall > 1.25 && fp && !fp(px, pz))) {
        exposedRunM = 0
        continue
      }
      if (s > 0) exposedRunM += stepHoriz
      if (exposedRunM > 0.28) return false
    }
    if (t1 < 1 - 1e-4) exposedRunM = 0
  }
  return true
}
