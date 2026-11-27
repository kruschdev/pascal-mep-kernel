import { describe, expect, test } from 'bun:test'
import {
  type Aabb3,
  type SceneNodeLike,
  type Vec3,
  aabb3Intersects,
  countPathBendDegrees,
  countPathElbows,
  createOrientedPrismY,
  expandAabb3,
  extractNodeYawRad,
  fromTupleAabb3,
  isVec3,
  orientedPrismIntersectsAabb3,
  polylineHorizontalLengthM,
  polylineLengthM,
  round2,
  round3,
  round4,
  segmentIntersectsAabb3,
  segmentIntersectsOrientedPrismY,
  toTupleAabb3,
} from '../types'
import {
  areLevelsInSameBuilding,
  belongsToLevel,
  compareLevelsVertically,
  findImmediateLowerWalledLevel,
  getLowerWalledLevelIds,
  isBasementLevel,
  isGroundOrLowestWalledLevel,
  isHighestWalledLevelInBuilding,
  levelHasWalls,
  levelSortOrder,
  resolveLevelBuildingId,
  resolveLevelHeightM,
  resolveLowerWalledLevelsSummary,
  resolveNodeLevelId,
  resolveWallHeightM,
} from '../anatomy/levels'

function makeNodeMap(list: readonly SceneNodeLike[]): Record<string, SceneNodeLike> {
  const map: Record<string, SceneNodeLike> = {}
  for (const n of list) {
    map[n.id] = n
  }
  return map
}

function localToWorldXZ(
  centerX: number,
  centerZ: number,
  cos: number,
  sin: number,
  lx: number,
  lz: number,
): readonly [number, number] {
  return [centerX + lx * cos - lz * sin, centerZ + lx * sin + lz * cos]
}

describe('types.ts geometry & path helpers', () => {
  test('toTupleAabb3 / fromTupleAabb3 round-trip preserves exact bounds', () => {
    const original: Aabb3 = {
      minX: -4.25,
      minY: -0.5,
      minZ: 1.125,
      maxX: 8.75,
      maxY: 3.2,
      maxZ: 12.5,
    }

    const tuple = toTupleAabb3(original)
    expect(tuple).toEqual({
      min: [-4.25, -0.5, 1.125],
      max: [8.75, 3.2, 12.5],
    })

    const roundTripped = fromTupleAabb3(tuple)
    expect(roundTripped).toEqual(original)
  })

  test('expandAabb3 supports scalar and anisotropic Vec3 margins', () => {
    const box: Aabb3 = { minX: 1, minY: 2, minZ: 3, maxX: 4, maxY: 5, maxZ: 6 }

    expect(expandAabb3(box, 0.5)).toEqual({
      minX: 0.5,
      minY: 1.5,
      minZ: 2.5,
      maxX: 4.5,
      maxY: 5.5,
      maxZ: 6.5,
    })

    expect(expandAabb3(box, [0.1, 0.25, 1.0])).toEqual({
      minX: 0.9,
      minY: 1.75,
      minZ: 2.0,
      maxX: 4.1,
      maxY: 5.25,
      maxZ: 7.0,
    })

    // Zero margin is identity
    expect(expandAabb3(box, 0)).toEqual(box)
  })

  test('aabb3Intersects detects overlap, boundary touching, containment, and single-axis separation', () => {
    const base: Aabb3 = { minX: 0, minY: 0, minZ: 0, maxX: 2, maxY: 2, maxZ: 2 }

    // Overlap
    expect(aabb3Intersects(base, { minX: 1, minY: 1, minZ: 1, maxX: 3, maxY: 3, maxZ: 3 })).toBe(true)
    // Face-touching and corner-touching
    expect(aabb3Intersects(base, { minX: 2, minY: 0, minZ: 0, maxX: 4, maxY: 2, maxZ: 2 })).toBe(true)
    expect(aabb3Intersects(base, { minX: 2, minY: 2, minZ: 2, maxX: 3, maxY: 3, maxZ: 3 })).toBe(true)
    // Full containment
    expect(aabb3Intersects(base, { minX: 0.5, minY: 0.5, minZ: 0.5, maxX: 1.5, maxY: 1.5, maxZ: 1.5 })).toBe(true)

    // Separated along X only, Y only, Z only
    expect(aabb3Intersects(base, { minX: 2.01, minY: 0, minZ: 0, maxX: 4, maxY: 2, maxZ: 2 })).toBe(false)
    expect(aabb3Intersects(base, { minX: 0, minY: -2, minZ: 0, maxX: 2, maxY: -0.01, maxZ: 2 })).toBe(false)
    expect(aabb3Intersects(base, { minX: 0, minY: 0, minZ: 2.01, maxX: 2, maxY: 2, maxZ: 3 })).toBe(false)
  })

  test('segmentIntersectsAabb3 handles hits, misses, reversed direction, anisotropic margins, and axis-parallel edges', () => {
    const box: Aabb3 = { minX: 1, minY: 1, minZ: 1, maxX: 3, maxY: 3, maxZ: 3 }

    // Diagonal through box (forward and reversed direction)
    expect(segmentIntersectsAabb3([0, 0, 0], [4, 4, 4], box)).toBe(true)
    expect(segmentIntersectsAabb3([4, 4, 4], [0, 0, 0], box)).toBe(true)

    // Aimed at box, but stops short (tMin > 1) or starts past (tMax < 0)
    expect(segmentIntersectsAabb3([0, 0, 0], [0.9, 0.9, 0.9], box)).toBe(false)
    expect(segmentIntersectsAabb3([3.1, 3.1, 3.1], [5, 5, 5], box)).toBe(false)

    // Completely inside box
    expect(segmentIntersectsAabb3([1.5, 1.5, 1.5], [2.5, 2.5, 2.5], box)).toBe(true)

    // Axis-parallel along X (dirY = 0, dirZ = 0)
    expect(segmentIntersectsAabb3([0, 2, 2], [4, 2, 2], box)).toBe(true)
    expect(segmentIntersectsAabb3([0, 3.05, 2], [4, 3.05, 2], box)).toBe(false)
    // Grazing face within default eps vs outside eps
    expect(segmentIntersectsAabb3([0, 3 + 5e-7, 2], [4, 3 + 5e-7, 2], box)).toBe(true)
    expect(segmentIntersectsAabb3([0, 3 + 1e-4, 2], [4, 3 + 1e-4, 2], box)).toBe(false)

    // Axis-parallel vertical riser along Y (dirX = 0, dirZ = 0)
    expect(segmentIntersectsAabb3([2, 0, 2], [2, 4, 2], box)).toBe(true)
    expect(segmentIntersectsAabb3([0.5, 0, 2], [0.5, 4, 2], box)).toBe(false)

    // Degenerate zero-length point segment
    expect(segmentIntersectsAabb3([2, 2, 2], [2, 2, 2], box)).toBe(true)
    expect(segmentIntersectsAabb3([5, 2, 2], [5, 2, 2], box)).toBe(false)

    // Anisotropic margins: segment passes at x = 3.25, y = 2, z = 2 (0.25 outside maxX)
    const offsetSegA: Vec3 = [3.25, 0, 2]
    const offsetSegB: Vec3 = [3.25, 4, 2]
    expect(segmentIntersectsAabb3(offsetSegA, offsetSegB, box, 0)).toBe(false)
    expect(segmentIntersectsAabb3(offsetSegA, offsetSegB, box, [0, 0.5, 0.5])).toBe(false)
    expect(segmentIntersectsAabb3(offsetSegA, offsetSegB, box, [0.3, 0, 0])).toBe(true)
    expect(segmentIntersectsAabb3(offsetSegA, offsetSegB, box, 0.3)).toBe(true)
  })

  test('createOrientedPrismY & segmentIntersectsOrientedPrismY discriminate 45-degree rotated wall hits & misses', () => {
    const theta = Math.PI / 4
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    const cx = 2
    const cz = 3
    const prism = createOrientedPrismY({
      centerX: cx,
      centerZ: cz,
      cos,
      sin,
      lxMin: -2,
      lxMax: 2,
      lzMin: -0.1,
      lzMax: 0.1,
      yMin: 0,
      yMax: 2.7,
    })

    // World AABB should tightly enclose the 4 rotated corners
    const halfSpan = 2.1 * Math.SQRT1_2
    expect(prism.aabb.minX).toBeCloseTo(cx - halfSpan, 6)
    expect(prism.aabb.maxX).toBeCloseTo(cx + halfSpan, 6)
    expect(prism.aabb.minZ).toBeCloseTo(cz - halfSpan, 6)
    expect(prism.aabb.maxZ).toBeCloseTo(cz + halfSpan, 6)
    expect(prism.aabb.minY).toBe(0)
    expect(prism.aabb.maxY).toBe(2.7)

    // Hit: perpendicular crossing through wall at lx = 1.2
    const [p1x, p1z] = localToWorldXZ(cx, cz, cos, sin, 1.2, -0.8)
    const [p2x, p2z] = localToWorldXZ(cx, cz, cos, sin, 1.2, 0.8)
    expect(segmentIntersectsOrientedPrismY([p1x, 1.2, p1z], [p2x, 1.2, p2z], prism)).toBe(true)

    // Hit: segment running along the rotated wall centerline
    const [a1x, a1z] = localToWorldXZ(cx, cz, cos, sin, -1.5, 0)
    const [a2x, a2z] = localToWorldXZ(cx, cz, cos, sin, 1.5, 0)
    expect(segmentIntersectsOrientedPrismY([a1x, 1.0, a1z], [a2x, 1.5, a2z], prism)).toBe(true)

    // Miss inside world AABB broadphase but outside rotated prism (empty diagonal corner)
    const cornerA: Vec3 = [0.8, 1.0, 3.8]
    const cornerB: Vec3 = [1.2, 1.0, 4.2]
    expect(segmentIntersectsAabb3(cornerA, cornerB, prism.aabb)).toBe(true)
    expect(segmentIntersectsOrientedPrismY(cornerA, cornerB, prism)).toBe(false)

    // Miss above wall Y range
    expect(segmentIntersectsOrientedPrismY([p1x, 3.0, p1z], [p2x, 3.0, p2z], prism)).toBe(false)

    // Anisotropic local padM: segment parallel to wall at lz = +0.25
    const [off1x, off1z] = localToWorldXZ(cx, cz, cos, sin, -0.5, 0.25)
    const [off2x, off2z] = localToWorldXZ(cx, cz, cos, sin, 0.5, 0.25)
    expect(segmentIntersectsOrientedPrismY([off1x, 1.0, off1z], [off2x, 1.0, off2z], prism, 0)).toBe(false)
    expect(segmentIntersectsOrientedPrismY([off1x, 1.0, off1z], [off2x, 1.0, off2z], prism, [0.5, 0.5, 0])).toBe(false)
    expect(segmentIntersectsOrientedPrismY([off1x, 1.0, off1z], [off2x, 1.0, off2z], prism, [0, 0, 0.2])).toBe(true)
  })

  test('orientedPrismIntersectsAabb3 performs 2D SAT rotated hit/miss, Y-overlap, and asymmetric local center checks', () => {
    const theta = Math.PI / 4
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    const prism = createOrientedPrismY({
      centerX: 2,
      centerZ: 3,
      cos,
      sin,
      lxMin: -2,
      lxMax: 2,
      lzMin: -0.1,
      lzMax: 0.1,
      yMin: 0,
      yMax: 2.7,
    })

    // Hit: AABB overlapping rotated prism near its +lx end (lx = 1.5, lz = 0 => wx ≈ 3.06, wz ≈ 4.06)
    const [endX, endZ] = localToWorldXZ(2, 3, cos, sin, 1.5, 0)
    const endBox: Aabb3 = {
      minX: endX - 0.15,
      maxX: endX + 0.15,
      minY: 0.5,
      maxY: 1.5,
      minZ: endZ - 0.15,
      maxZ: endZ + 0.15,
    }
    expect(orientedPrismIntersectsAabb3(prism, endBox)).toBe(true)

    // Miss via 2D SAT: AABB inside world AABB broadphase corner, but separated along prism normal
    const cornerBox: Aabb3 = {
      minX: 0.8,
      maxX: 1.2,
      minY: 0.5,
      maxY: 2.0,
      minZ: 3.8,
      maxZ: 4.2,
    }
    expect(aabb3Intersects(prism.aabb, cornerBox)).toBe(true)
    expect(orientedPrismIntersectsAabb3(prism, cornerBox)).toBe(false)

    // Miss on Y boundary (prism.yMax <= box.minY returns false)
    const aboveBox: Aabb3 = {
      minX: 1.8,
      maxX: 2.2,
      minY: 2.7,
      maxY: 3.5,
      minZ: 2.8,
      maxZ: 3.2,
    }
    expect(orientedPrismIntersectsAabb3(prism, aboveBox)).toBe(false)

    // Asymmetric local bounds (lx in [0, 4], centered locally at lx = +2)
    const asymPrism = createOrientedPrismY({
      centerX: 0,
      centerZ: 0,
      cos,
      sin,
      lxMin: 0,
      lxMax: 4,
      lzMin: -0.1,
      lzMax: 0.1,
      yMin: 0,
      yMax: 2.5,
    })
    const [midX, midZ] = localToWorldXZ(0, 0, cos, sin, 3.0, 0)
    expect(
      orientedPrismIntersectsAabb3(asymPrism, {
        minX: midX - 0.1,
        maxX: midX + 0.1,
        minY: 0.5,
        maxY: 1.5,
        minZ: midZ - 0.1,
        maxZ: midZ + 0.1,
      }),
    ).toBe(true)
    // Behind origin (lx = -1) must miss even though symmetrically it would have hit
    const [negX, negZ] = localToWorldXZ(0, 0, cos, sin, -1.0, 0)
    expect(
      orientedPrismIntersectsAabb3(asymPrism, {
        minX: negX - 0.1,
        maxX: negX + 0.1,
        minY: 0.5,
        maxY: 1.5,
        minZ: negZ - 0.1,
        maxZ: negZ + 0.1,
      }),
    ).toBe(false)
  })

  test('extractNodeYawRad extracts scalar yaw, Euler tuple yaw, and falls back to 0 on invalid inputs', () => {
    expect(extractNodeYawRad(Math.PI / 2)).toBeCloseTo(Math.PI / 2, 10)
    expect(extractNodeYawRad(-0.75)).toBe(-0.75)
    expect(extractNodeYawRad(0)).toBe(0)

    expect(extractNodeYawRad([0.1, 1.25, -0.3])).toBe(1.25)
    expect(extractNodeYawRad([0, -Math.PI, 0])).toBeCloseTo(-Math.PI, 10)

    expect(extractNodeYawRad(undefined)).toBe(0)
    expect(extractNodeYawRad(null)).toBe(0)
    expect(extractNodeYawRad(Number.NaN)).toBe(0)
    expect(extractNodeYawRad(Number.POSITIVE_INFINITY)).toBe(0)
    expect(extractNodeYawRad([0.2, Number.NaN, 0.3])).toBe(0)
    expect(extractNodeYawRad([0.5])).toBe(0)
    expect(extractNodeYawRad('90deg')).toBe(0)
  })

  test('polylineLengthM and polylineHorizontalLengthM measure 3D vs XZ projected lengths', () => {
    expect(polylineLengthM([])).toBe(0)
    expect(polylineLengthM([[1, 2, 3]])).toBe(0)
    expect(polylineHorizontalLengthM([])).toBe(0)
    expect(polylineHorizontalLengthM([[1, 2, 3]])).toBe(0)

    // 3m horizontal X, 4m vertical Y riser, then 3-4-5 diagonal in XZ (+3 X, +4 Z)
    const path: Vec3[] = [
      [0, 0, 0],
      [3, 0, 0],
      [3, 4, 0],
      [6, 4, 4],
    ]
    expect(polylineLengthM(path)).toBeCloseTo(3 + 4 + 5, 10)
    expect(polylineHorizontalLengthM(path)).toBeCloseTo(3 + 0 + 5, 10)

    // 3D diagonal (3, 4, 12) => 3D length 13, horizontal XZ length hypot(3, 12)
    const diag: Vec3[] = [
      [0, 0, 0],
      [3, 4, 12],
    ]
    expect(polylineLengthM(diag)).toBeCloseTo(13, 10)
    expect(polylineHorizontalLengthM(diag)).toBeCloseTo(Math.hypot(3, 12), 10)
  })

  test('countPathBendDegrees sums bends > 2 deg and ignores degenerate zero-length segments', () => {
    expect(countPathBendDegrees([])).toBe(0)
    expect(countPathBendDegrees([[0, 0, 0], [5, 0, 0]])).toBe(0)

    // Slight ~1.15 deg deviation is below the 2-degree threshold
    const almostStraight: Vec3[] = [
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0.02],
    ]
    expect(countPathBendDegrees(almostStraight)).toBe(0)

    // +X -> duplicate point -> +Y (90 deg) -> +Z (90 deg) -> (+Z, +X) 45 deg = 225 deg
    const multiBend: Vec3[] = [
      [0, 0, 0],
      [2, 0, 0],
      [2, 0, 0], // degenerate segment skipped
      [2, 2, 0],
      [2, 2, 2],
      [3, 2, 3],
    ]
    expect(countPathBendDegrees(multiBend)).toBeCloseTo(225, 6)

    // 180-degree reversal
    const uTurn: Vec3[] = [
      [0, 0, 0],
      [2, 0, 0],
      [0, 0, 0],
    ]
    expect(countPathBendDegrees(uTurn)).toBeCloseTo(180, 6)
  })

  test('countPathElbows classifies 90-degree (>=67.5) and 45-degree ([22.5, 67.5)) bends accurately', () => {
    expect(countPathElbows([])).toEqual({ elbows90: 0, elbows45: 0 })
    expect(countPathElbows([[0, 0, 0], [3, 0, 0]])).toEqual({ elbows90: 0, elbows45: 0 })

    // 15-degree bend: below 22.5 threshold -> neither elbow
    const rad15 = (15 * Math.PI) / 180
    expect(
      countPathElbows([
        [0, 0, 0],
        [1, 0, 0],
        [1 + Math.cos(rad15), 0, Math.sin(rad15)],
      ]),
    ).toEqual({ elbows90: 0, elbows45: 0 })

    // 30-degree bend -> 1x 45-deg elbow
    const rad30 = (30 * Math.PI) / 180
    expect(
      countPathElbows([
        [0, 0, 0],
        [1, 0, 0],
        [1 + Math.cos(rad30), 0, Math.sin(rad30)],
      ]),
    ).toEqual({ elbows90: 0, elbows45: 1 })

    // 70-degree bend -> 1x 90-deg elbow
    const rad70 = (70 * Math.PI) / 180
    expect(
      countPathElbows([
        [0, 0, 0],
        [1, 0, 0],
        [1 + Math.cos(rad70), 0, Math.sin(rad70)],
      ]),
    ).toEqual({ elbows90: 1, elbows45: 0 })

    // Mixed run: 90-deg riser + 90-deg turn + 45-deg offset + degenerate point (< 1e-4)
    const mixed: Vec3[] = [
      [0, 0, 0],
      [2, 0, 0],
      [2 + 1e-5, 0, 0], // degenerate (< 1e-4), ignored
      [2, 2, 0], // 90 deg
      [2, 2, 2], // 90 deg
      [3, 2, 3], // 45 deg
    ]
    expect(countPathElbows(mixed)).toEqual({ elbows90: 2, elbows45: 1 })
  })

  test('isVec3 and rounding helpers behave as expected', () => {
    expect(isVec3([1, 2, 3])).toBe(true)
    expect(isVec3([1, 2])).toBe(false)
    expect(isVec3([1, Number.NaN, 3])).toBe(false)
    expect(isVec3('nope')).toBe(false)

    expect(round2(1.236)).toBe(1.24)
    expect(round3(1.2346)).toBe(1.235)
    expect(round4(1.23456)).toBe(1.2346)
  })
})

describe('anatomy/levels.ts hierarchy & height resolution', () => {
  describe('INV-MEP-04 regression: multi-story scenes where every level has baseElevation: 0', () => {
    const bldg: SceneNodeLike = { id: 'bldg-1', type: 'building' }
    const lvl0: SceneNodeLike = { id: 'lvl-0', type: 'level', parentId: 'bldg-1', level: 0, baseElevation: 0 }
    const lvl1: SceneNodeLike = { id: 'lvl-1', type: 'level', parentId: 'bldg-1', level: 1, baseElevation: 0 }
    const lvl2: SceneNodeLike = { id: 'lvl-2', type: 'level', parentId: 'bldg-1', level: 2, baseElevation: 0 }
    const wall0: SceneNodeLike = { id: 'w-0', type: 'wall', parentId: 'lvl-0', height: 2.8 }
    const wall1: SceneNodeLike = { id: 'w-1', type: 'wall', parentId: 'lvl-1', height: 2.6 }
    const wall2: SceneNodeLike = { id: 'w-2', type: 'wall', parentId: 'lvl-2', height: 2.5 }

    const twoStoryNodes = makeNodeMap([bldg, lvl0, lvl1, wall0, wall1])
    const threeStoryNodes = makeNodeMap([bldg, lvl0, lvl1, lvl2, wall0, wall1, wall2])

    test('levelSortOrder and compareLevelsVertically rank explicit level ordinal ahead of baseElevation: 0', () => {
      expect(levelSortOrder(lvl0)).toBe(0)
      expect(levelSortOrder(lvl1)).toBe(1)
      expect(levelSortOrder(lvl2)).toBe(2)

      expect(compareLevelsVertically(lvl0, lvl1)).toBeLessThan(0)
      expect(compareLevelsVertically(lvl1, lvl0)).toBeGreaterThan(0)
      expect(compareLevelsVertically(lvl0, lvl0)).toBe(0)
      expect(compareLevelsVertically(lvl1, lvl2)).toBeLessThan(0)

      // Tie-breakers when `level` is absent: elevation -> baseElevation -> index
      const byElevA: SceneNodeLike = { id: 'e-a', type: 'level', elevation: 0 }
      const byElevB: SceneNodeLike = { id: 'e-b', type: 'level', elevation: 3.0 }
      expect(compareLevelsVertically(byElevA, byElevB)).toBeLessThan(0)

      const byBaseA: SceneNodeLike = { id: 'b-a', type: 'level', baseElevation: -2.5 }
      const byBaseB: SceneNodeLike = { id: 'b-b', type: 'level', baseElevation: 0 }
      expect(compareLevelsVertically(byBaseA, byBaseB)).toBeLessThan(0)

      const byIdxA: SceneNodeLike = { id: 'i-a', type: 'level', index: 0 }
      const byIdxB: SceneNodeLike = { id: 'i-b', type: 'level', index: 2 }
      expect(compareLevelsVertically(byIdxA, byIdxB)).toBeLessThan(0)

      expect(compareLevelsVertically(undefined, undefined)).toBe(0)
      expect(compareLevelsVertically(undefined, lvl0)).toBeLessThan(0)
      expect(compareLevelsVertically(lvl0, undefined)).toBeGreaterThan(0)
    })

    test('getLowerWalledLevelIds, isGroundOrLowestWalledLevel, isHighestWalledLevelInBuilding, and findImmediateLowerWalledLevel distinguish ground vs upper stories', () => {
      // 2-story scene
      expect(getLowerWalledLevelIds(twoStoryNodes, 'lvl-0')).toEqual([])
      expect(getLowerWalledLevelIds(twoStoryNodes, 'lvl-1')).toEqual(['lvl-0'])

      expect(isGroundOrLowestWalledLevel(twoStoryNodes, 'lvl-0')).toBe(true)
      expect(isGroundOrLowestWalledLevel(twoStoryNodes, 'lvl-1')).toBe(false)

      expect(isHighestWalledLevelInBuilding(twoStoryNodes, 'lvl-0')).toBe(false)
      expect(isHighestWalledLevelInBuilding(twoStoryNodes, 'lvl-1')).toBe(true)

      expect(findImmediateLowerWalledLevel(twoStoryNodes, 'lvl-0')).toBeNull()
      expect(findImmediateLowerWalledLevel(twoStoryNodes, 'lvl-1')?.id).toBe('lvl-0')

      // 3-story scene: lower levels returned sorted bottom-to-top; immediate lower is lvl-1
      expect(getLowerWalledLevelIds(threeStoryNodes, 'lvl-2')).toEqual(['lvl-0', 'lvl-1'])
      expect(isHighestWalledLevelInBuilding(threeStoryNodes, 'lvl-1')).toBe(false)
      expect(isHighestWalledLevelInBuilding(threeStoryNodes, 'lvl-2')).toBe(true)
      expect(findImmediateLowerWalledLevel(threeStoryNodes, 'lvl-2')?.id).toBe('lvl-1')
    })

    test('unwalled upper or lower sibling levels are excluded from walled story queries', () => {
      const emptyAttic: SceneNodeLike = { id: 'lvl-attic', type: 'level', parentId: 'bldg-1', level: 2, baseElevation: 0 }
      const hiddenWall: SceneNodeLike = {
        id: 'w-attic-hidden',
        type: 'wall',
        parentId: 'lvl-attic',
        height: 2.2,
        visible: false,
      }
      const nodes = makeNodeMap([bldg, lvl0, lvl1, emptyAttic, wall0, wall1, hiddenWall])

      expect(levelHasWalls(nodes, 'lvl-attic')).toBe(false)
      expect(levelHasWalls(nodes, 'lvl-attic', true)).toBe(true)

      // lvl-1 is still highest walled level unless hidden walls are included
      expect(isHighestWalledLevelInBuilding(nodes, 'lvl-1')).toBe(true)
      expect(isHighestWalledLevelInBuilding(nodes, 'lvl-1', { includeHiddenWalls: true })).toBe(false)
    })
  })

  describe('below-grade basement handling (excludeBasements: true vs false)', () => {
    const bldg: SceneNodeLike = { id: 'bldg-1', type: 'building' }
    const bsmt: SceneNodeLike = {
      id: 'lvl-bsmt',
      type: 'level',
      parentId: 'bldg-1',
      level: -1,
      baseElevation: -2.6,
    }
    const ground: SceneNodeLike = {
      id: 'lvl-0',
      type: 'level',
      parentId: 'bldg-1',
      level: 0,
      baseElevation: 0,
    }
    const upper: SceneNodeLike = {
      id: 'lvl-1',
      type: 'level',
      parentId: 'bldg-1',
      level: 1,
      baseElevation: 0,
    }
    const nodes = makeNodeMap([
      bldg,
      bsmt,
      ground,
      upper,
      { id: 'w-bsmt', type: 'wall', parentId: 'lvl-bsmt', height: 2.4 },
      { id: 'w-0', type: 'wall', parentId: 'lvl-0', height: 2.8 },
      { id: 'w-1', type: 'wall', parentId: 'lvl-1', height: 2.6 },
    ])

    test('isBasementLevel classifies negative level or elevation < -0.5m', () => {
      expect(isBasementLevel(bsmt)).toBe(true)
      expect(isBasementLevel(ground)).toBe(false)
      expect(isBasementLevel({ id: 'e', type: 'level', elevation: -1.0 })).toBe(true)
      expect(isBasementLevel({ id: 'b', type: 'level', baseElevation: -0.5 })).toBe(false)
      expect(isBasementLevel({ id: 'b2', type: 'level', baseElevation: -0.51 })).toBe(true)
      expect(isBasementLevel(undefined)).toBe(false)
    })

    test('getLowerWalledLevelIds toggles basement inclusion via excludeBasements', () => {
      // Default excludeBasements = false
      expect(getLowerWalledLevelIds(nodes, 'lvl-1')).toEqual(['lvl-bsmt', 'lvl-0'])
      expect(getLowerWalledLevelIds(nodes, 'lvl-1', { excludeBasements: false })).toEqual(['lvl-bsmt', 'lvl-0'])
      expect(getLowerWalledLevelIds(nodes, 'lvl-1', { excludeBasements: true })).toEqual(['lvl-0'])

      expect(getLowerWalledLevelIds(nodes, 'lvl-0', { excludeBasements: false })).toEqual(['lvl-bsmt'])
      expect(getLowerWalledLevelIds(nodes, 'lvl-0', { excludeBasements: true })).toEqual([])
      expect(getLowerWalledLevelIds(nodes, 'lvl-bsmt')).toEqual([])
    })

    test('resolveLowerWalledLevelsSummary computes cumulative height and groundLevelId with excludeBasements true vs false', () => {
      // Default for resolveLowerWalledLevelsSummary is excludeBasements: true
      const upperDefault = resolveLowerWalledLevelsSummary(nodes, 'lvl-1')
      expect(upperDefault.lowerLevelIds).toEqual(['lvl-0'])
      expect(upperDefault.groundLevelId).toBe('lvl-0')
      expect(upperDefault.cumulativeBelowHeightM).toBeCloseTo(2.8, 6)

      const upperWithBsmt = resolveLowerWalledLevelsSummary(nodes, 'lvl-1', { excludeBasements: false })
      expect(upperWithBsmt.lowerLevelIds).toEqual(['lvl-bsmt', 'lvl-0'])
      expect(upperWithBsmt.groundLevelId).toBe('lvl-bsmt')
      expect(upperWithBsmt.cumulativeBelowHeightM).toBeCloseTo(2.4 + 2.8, 6)

      const groundExcl = resolveLowerWalledLevelsSummary(nodes, 'lvl-0', { excludeBasements: true })
      expect(groundExcl).toEqual({
        cumulativeBelowHeightM: 0,
        lowerLevelIds: [],
        groundLevelId: null,
      })

      const groundIncl = resolveLowerWalledLevelsSummary(nodes, 'lvl-0', { excludeBasements: false })
      expect(groundIncl.lowerLevelIds).toEqual(['lvl-bsmt'])
      expect(groundIncl.groundLevelId).toBe('lvl-bsmt')
      expect(groundIncl.cumulativeBelowHeightM).toBeCloseTo(2.4, 6)
    })

    test('isGroundOrLowestWalledLevel respects excludeBasements true vs false', () => {
      // With basement counted, lvl-0 is NOT the lowest walled level; excluding basements, it IS
      expect(isGroundOrLowestWalledLevel(nodes, 'lvl-0', { excludeBasements: false })).toBe(false)
      expect(isGroundOrLowestWalledLevel(nodes, 'lvl-0', { excludeBasements: true })).toBe(true)

      expect(isGroundOrLowestWalledLevel(nodes, 'lvl-bsmt', { excludeBasements: false })).toBe(true)
      expect(isGroundOrLowestWalledLevel(nodes, 'lvl-bsmt', { excludeBasements: true })).toBe(true)

      expect(isGroundOrLowestWalledLevel(nodes, 'lvl-1', { excludeBasements: false })).toBe(false)
      expect(isGroundOrLowestWalledLevel(nodes, 'lvl-1', { excludeBasements: true })).toBe(false)
    })
  })

  describe('resolveNodeLevelId', () => {
    test('handles direct level nodes and multi-hop parent chains', () => {
      const bldg: SceneNodeLike = { id: 'bldg', type: 'building' }
      const lvl1: SceneNodeLike = { id: 'lvl-1', type: 'level', parentId: 'bldg', level: 1 }
      const zone: SceneNodeLike = { id: 'zone-1', type: 'zone', parentId: 'lvl-1' }
      const wall: SceneNodeLike = { id: 'wall-1', type: 'wall', parentId: 'zone-1' }
      const outlet: SceneNodeLike = { id: 'outlet-1', type: 'item', parentId: 'wall-1' }
      const roofOnly: SceneNodeLike = { id: 'roof-1', type: 'roof', parentId: 'bldg' }
      const nodes = makeNodeMap([bldg, lvl1, zone, wall, outlet, roofOnly])

      expect(resolveNodeLevelId(nodes, lvl1)).toBe('lvl-1')
      expect(resolveNodeLevelId(nodes, outlet)).toBe('lvl-1')
      expect(resolveNodeLevelId(nodes, wall)).toBe('lvl-1')
      expect(resolveNodeLevelId(nodes, roofOnly)).toBeNull()
    })

    test('terminates safely on cyclic parentId graphs without infinite loops', () => {
      const selfCycle: SceneNodeLike = { id: 'self', type: 'item', parentId: 'self' }
      const cycA: SceneNodeLike = { id: 'a', type: 'zone', parentId: 'b' }
      const cycB: SceneNodeLike = { id: 'b', type: 'zone', parentId: 'c' }
      const cycC: SceneNodeLike = { id: 'c', type: 'zone', parentId: 'a' }
      const leafToCycle: SceneNodeLike = { id: 'leaf', type: 'item', parentId: 'a' }
      const nodes = makeNodeMap([selfCycle, cycA, cycB, cycC, leafToCycle])

      expect(resolveNodeLevelId(nodes, selfCycle)).toBeNull()
      expect(resolveNodeLevelId(nodes, cycA)).toBeNull()
      expect(resolveNodeLevelId(nodes, leafToCycle)).toBeNull()
    })

    test('respects allowDanglingParentId: true (default) vs false', () => {
      const directDangling: SceneNodeLike = { id: 'w-1', type: 'wall', parentId: 'ghost-level' }
      const roomDangling: SceneNodeLike = { id: 'room-1', type: 'zone', parentId: 'ghost-level' }
      const multiHopDangling: SceneNodeLike = { id: 'item-1', type: 'item', parentId: 'room-1' }
      const nodes = makeNodeMap([directDangling, roomDangling, multiHopDangling])

      // Default allowDanglingParentId = true
      expect(resolveNodeLevelId(nodes, directDangling)).toBe('ghost-level')
      expect(resolveNodeLevelId(nodes, directDangling, { allowDanglingParentId: true })).toBe('ghost-level')
      expect(resolveNodeLevelId(nodes, multiHopDangling, { allowDanglingParentId: true })).toBe('ghost-level')

      // Strict mode: require an actual `type === 'level'` node in `nodes`
      expect(resolveNodeLevelId(nodes, directDangling, { allowDanglingParentId: false })).toBeNull()
      expect(resolveNodeLevelId(nodes, multiHopDangling, { allowDanglingParentId: false })).toBeNull()
    })
  })

  describe('belongsToLevel', () => {
    const lvl0: SceneNodeLike = { id: 'lvl-0', type: 'level', level: 0 }
    // Unusual nested level (lvl-1 parented to lvl-0) to test level-boundary short-circuiting
    const lvl1Nested: SceneNodeLike = { id: 'lvl-1', type: 'level', parentId: 'lvl-0', level: 1 }
    const roomOnLvl1: SceneNodeLike = { id: 'room-1', type: 'zone', parentId: 'lvl-1' }
    const wallOnLvl1: SceneNodeLike = { id: 'wall-1', type: 'wall', parentId: 'room-1' }
    const wallOnLvl0: SceneNodeLike = { id: 'wall-0', type: 'wall', parentId: 'lvl-0' }
    const unparented: SceneNodeLike = { id: 'orphan', type: 'item' }
    const nullParented: SceneNodeLike = { id: 'orphan-null', type: 'item', parentId: null }
    const danglingMatch: SceneNodeLike = { id: 'd-match', type: 'wall', parentId: 'synthetic-lvl' }
    const cyc1: SceneNodeLike = { id: 'c1', type: 'zone', parentId: 'c2' }
    const cyc2: SceneNodeLike = { id: 'c2', type: 'zone', parentId: 'c1' }
    const nodes = makeNodeMap([
      lvl0,
      lvl1Nested,
      roomOnLvl1,
      wallOnLvl1,
      wallOnLvl0,
      unparented,
      nullParented,
      danglingMatch,
      cyc1,
      cyc2,
    ])

    test('handles null/undefined levelId, direct level match, and multi-hop ancestry', () => {
      expect(belongsToLevel(nodes, unparented, null)).toBe(true)
      expect(belongsToLevel(nodes, unparented, undefined)).toBe(true)

      expect(belongsToLevel(nodes, lvl0, 'lvl-0')).toBe(true)
      expect(belongsToLevel(nodes, lvl0, 'lvl-1')).toBe(false)

      expect(belongsToLevel(nodes, wallOnLvl1, 'lvl-1')).toBe(true)
      expect(belongsToLevel(nodes, wallOnLvl0, 'lvl-0')).toBe(true)
      expect(belongsToLevel(nodes, danglingMatch, 'synthetic-lvl')).toBe(true)
      expect(belongsToLevel(nodes, danglingMatch, 'lvl-0')).toBe(false)
      expect(belongsToLevel(nodes, cyc1, 'lvl-0')).toBe(false)
    })

    test('toggles unparented node inclusion via includeUnparented: false vs true', () => {
      expect(belongsToLevel(nodes, unparented, 'lvl-0')).toBe(false)
      expect(belongsToLevel(nodes, unparented, 'lvl-0', { includeUnparented: false })).toBe(false)
      expect(belongsToLevel(nodes, unparented, 'lvl-0', { includeUnparented: true })).toBe(true)
      expect(belongsToLevel(nodes, nullParented, 'lvl-1', { includeUnparented: true })).toBe(true)

      // Parented node belonging to a different level MUST still return false even when includeUnparented: true
      expect(belongsToLevel(nodes, wallOnLvl0, 'lvl-1', { includeUnparented: true })).toBe(false)
    })

    test('short-circuits at enclosing level boundaries without leaking up to ancestor levels', () => {
      // wall-1 -> room-1 -> lvl-1 -> lvl-0: stops at lvl-1 so it does NOT belong to lvl-0
      expect(belongsToLevel(nodes, wallOnLvl1, 'lvl-1')).toBe(true)
      expect(belongsToLevel(nodes, wallOnLvl1, 'lvl-0')).toBe(false)
      expect(belongsToLevel(nodes, lvl1Nested, 'lvl-0')).toBe(false)
    })
  })

  describe('resolveLevelHeightM & resolveWallHeightM', () => {
    test('resolveLevelHeightM prefers max visible wall height in (1.5, 12] over level.height and ignores hidden walls by default', () => {
      const lvl: SceneNodeLike = { id: 'lvl-0', type: 'level', level: 0, height: 2.6 }
      const otherLvl: SceneNodeLike = { id: 'lvl-1', type: 'level', level: 1, height: 3.0 }
      const nodes = makeNodeMap([
        lvl,
        otherLvl,
        { id: 'w-too-short', type: 'wall', parentId: 'lvl-0', height: 1.5 }, // excluded (must be > 1.5)
        { id: 'w-too-tall', type: 'wall', parentId: 'lvl-0', height: 12.1 }, // excluded (must be <= 12)
        { id: 'w-vis-a', type: 'wall', parentId: 'lvl-0', height: 2.4 },
        { id: 'w-vis-b', type: 'wall', parentId: 'lvl-0', height: 3.1 },
        { id: 'w-hidden-tall', type: 'wall', parentId: 'lvl-0', height: 4.2, visible: false },
        { id: 'w-other-lvl', type: 'wall', parentId: 'lvl-1', height: 5.0 },
      ])

      expect(resolveLevelHeightM(nodes, 'lvl-0')).toBe(3.1)
      expect(resolveLevelHeightM(nodes, 'lvl-0', { includeHiddenWalls: true })).toBe(4.2)

      // Upper bound 12.0m inclusive
      const withExact12 = makeNodeMap([
        lvl,
        { id: 'w-12', type: 'wall', parentId: 'lvl-0', height: 12 },
      ])
      expect(resolveLevelHeightM(withExact12, 'lvl-0')).toBe(12)
    })

    test('resolveLevelHeightM falls back to level.height, then 2.7m default, and applies minClampM: 2.2', () => {
      // Only hidden or out-of-range walls => fall back to level.height (2.9)
      const fallbackToLevel = makeNodeMap([
        { id: 'lvl-0', type: 'level', level: 0, height: 2.9 },
        { id: 'w-hidden', type: 'wall', parentId: 'lvl-0', height: 3.5, visible: false },
        { id: 'w-short', type: 'wall', parentId: 'lvl-0', height: 1.2 },
      ])
      expect(resolveLevelHeightM(fallbackToLevel, 'lvl-0')).toBe(2.9)
      expect(resolveLevelHeightM(fallbackToLevel, 'lvl-0', { includeHiddenWalls: true })).toBe(3.5)

      // No valid walls and no valid level.height => default 2.7 (or custom defaultHeightM)
      const fallbackToDefault = makeNodeMap([
        { id: 'lvl-0', type: 'level', level: 0, height: 1.4 }, // <= 1.5 invalid
      ])
      expect(resolveLevelHeightM(fallbackToDefault, 'lvl-0')).toBe(2.7)
      expect(resolveLevelHeightM(fallbackToDefault, 'lvl-0', { defaultHeightM: 3.0 })).toBe(3.0)

      // minClampM: 2.2 clamps low valid heights (e.g. 1.8m) up to 2.2m, leaves taller heights intact
      const lowWallScene = makeNodeMap([
        { id: 'lvl-0', type: 'level', level: 0 },
        { id: 'w-low', type: 'wall', parentId: 'lvl-0', height: 1.8 },
      ])
      expect(resolveLevelHeightM(lowWallScene, 'lvl-0')).toBe(1.8)
      expect(resolveLevelHeightM(lowWallScene, 'lvl-0', { minClampM: 2.2 })).toBe(2.2)

      const tallWallScene = makeNodeMap([
        { id: 'lvl-0', type: 'level', level: 0 },
        { id: 'w-tall', type: 'wall', parentId: 'lvl-0', height: 2.8 },
      ])
      expect(resolveLevelHeightM(tallWallScene, 'lvl-0', { minClampM: 2.2 })).toBe(2.8)
    })

    test('resolveWallHeightM follows wall.height -> level.height -> 2.55 fallback chain', () => {
      const lvlValid: SceneNodeLike = { id: 'lvl-valid', type: 'level', level: 0, height: 3.05 }
      const lvlInvalid: SceneNodeLike = { id: 'lvl-invalid', type: 'level', level: 1, height: 1.2 }

      const wallOwn: SceneNodeLike = { id: 'w-own', type: 'wall', parentId: 'lvl-valid', height: 2.4 }
      const ponyWall: SceneNodeLike = { id: 'w-pony', type: 'wall', parentId: 'lvl-valid', height: 0.9 }
      const wallNoHeight: SceneNodeLike = { id: 'w-no-h', type: 'wall', parentId: 'lvl-valid' }
      const wallTooShort: SceneNodeLike = { id: 'w-short', type: 'wall', parentId: 'lvl-valid', height: 0.5 }
      const wallTooTall: SceneNodeLike = { id: 'w-tall', type: 'wall', parentId: 'lvl-valid', height: 12.5 }
      const wallFallback: SceneNodeLike = { id: 'w-fb', type: 'wall', parentId: 'lvl-invalid' }
      const wallOrphan: SceneNodeLike = { id: 'w-orphan', type: 'wall' }

      const nodes = makeNodeMap([
        lvlValid,
        lvlInvalid,
        wallOwn,
        ponyWall,
        wallNoHeight,
        wallTooShort,
        wallTooTall,
        wallFallback,
        wallOrphan,
      ])

      // 1. Explicit valid wall.height in (0.5, 12]
      expect(resolveWallHeightM(nodes, wallOwn)).toBe(2.4)
      expect(resolveWallHeightM(nodes, ponyWall)).toBe(0.9)

      // 2. Missing or out-of-range wall.height falls back to parent level.height in (1.5, 12]
      expect(resolveWallHeightM(nodes, wallNoHeight)).toBe(3.05)
      expect(resolveWallHeightM(nodes, wallTooShort)).toBe(3.05)
      expect(resolveWallHeightM(nodes, wallTooTall)).toBe(3.05)

      // 3. Invalid or missing level.height falls back to 2.55 (or custom fallbackM)
      expect(resolveWallHeightM(nodes, wallFallback)).toBe(2.55)
      expect(resolveWallHeightM(nodes, wallOrphan)).toBe(2.55)
      expect(resolveWallHeightM(nodes, wallOrphan, 2.75)).toBe(2.75)
    })
  })

  describe('multi-building separation via resolveLevelBuildingId & areLevelsInSameBuilding', () => {
    // Building A links levels via level.parentId
    const bldgA: SceneNodeLike = { id: 'bldg-a', type: 'building' }
    const aLvl0: SceneNodeLike = { id: 'a-lvl-0', type: 'level', parentId: 'bldg-a', level: 0, baseElevation: 0 }

    // Building B links levels via building.children (levels omit parentId)
    const bldgB: SceneNodeLike = {
      id: 'bldg-b',
      type: 'building',
      children: ['b-lvl-0', 'b-lvl-1'],
    }
    const bLvl0: SceneNodeLike = { id: 'b-lvl-0', type: 'level', level: 0, baseElevation: 0 }
    const bLvl1: SceneNodeLike = { id: 'b-lvl-1', type: 'level', level: 1, baseElevation: 0 }

    // Unparented level (empty string parentId normalized to null)
    const looseLvl: SceneNodeLike = { id: 'loose-lvl', type: 'level', parentId: '', level: 0 }
    // Dangling non-building parentId fallback
    const customParentLvl: SceneNodeLike = { id: 'custom-lvl', type: 'level', parentId: 'wing-west', level: 0 }

    const nodes = makeNodeMap([
      bldgA,
      aLvl0,
      { id: 'a-w0', type: 'wall', parentId: 'a-lvl-0', height: 2.8 },
      bldgB,
      bLvl0,
      bLvl1,
      { id: 'b-w0', type: 'wall', parentId: 'b-lvl-0', height: 2.7 },
      { id: 'b-w1', type: 'wall', parentId: 'b-lvl-1', height: 2.6 },
      looseLvl,
      customParentLvl,
    ])

    test('resolveLevelBuildingId resolves both level.parentId and building.children links', () => {
      expect(resolveLevelBuildingId(nodes, aLvl0)).toBe('bldg-a')
      expect(resolveLevelBuildingId(nodes, bLvl0)).toBe('bldg-b')
      expect(resolveLevelBuildingId(nodes, bLvl1)).toBe('bldg-b')
      expect(resolveLevelBuildingId(nodes, looseLvl)).toBeNull()
      expect(resolveLevelBuildingId(nodes, customParentLvl)).toBe('wing-west')
      expect(resolveLevelBuildingId(nodes, undefined)).toBeNull()
    })

    test('areLevelsInSameBuilding separates distinct buildings and respects strictNullBuilding', () => {
      expect(areLevelsInSameBuilding(nodes, bLvl0, bLvl1)).toBe(true)
      expect(areLevelsInSameBuilding(nodes, aLvl0, bLvl0)).toBe(false)
      expect(areLevelsInSameBuilding(nodes, aLvl0, bLvl1)).toBe(false)

      // Null-building level matches building-parented level unless strictNullBuilding = true
      expect(areLevelsInSameBuilding(nodes, aLvl0, looseLvl, false)).toBe(true)
      expect(areLevelsInSameBuilding(nodes, aLvl0, looseLvl, true)).toBe(false)
    })

    test('vertical story queries isolate Building A from Building B', () => {
      // Building A is a 1-story building; Building B's upper story must NOT make a-lvl-0 non-highest
      expect(isHighestWalledLevelInBuilding(nodes, 'a-lvl-0')).toBe(true)
      expect(isGroundOrLowestWalledLevel(nodes, 'a-lvl-0')).toBe(true)

      // Building B's upper story sees ONLY b-lvl-0 below it, never a-lvl-0
      expect(getLowerWalledLevelIds(nodes, 'b-lvl-1')).toEqual(['b-lvl-0'])
      expect(findImmediateLowerWalledLevel(nodes, 'b-lvl-1')?.id).toBe('b-lvl-0')
      expect(isHighestWalledLevelInBuilding(nodes, 'b-lvl-0')).toBe(false)
      expect(isHighestWalledLevelInBuilding(nodes, 'b-lvl-1')).toBe(true)
    })
  })
})
