import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type FootprintPrecedence,
  type OccupancyObstacle,
  TradeOccupancyGrid,
  belongsToLevel,
  clusterLevelFootprints,
  compareLevelsVertically,
  compileBuildingAnatomy,
  compileLevelFootprint,
  compileLevelRoofShell,
  extractCanonicalRoofSegments,
  extractCanonicalWalls,
  extractEquipmentPrisms,
  findNearestWallToPoint,
  getHvacEquipmentPrism,
  getLowerWalledLevelIds,
  getPlumbingFixturePrism,
  isGroundOrLowestWalledLevel,
  isHighestWalledLevelInBuilding,
  resolveMepRunExtents,
} from '../anatomy/index'
import {
  INCHES_TO_METERS,
  type SceneNodeLike,
  type Vec3,
  createOrientedPrismY,
  segmentIntersectsOrientedPrismY,
} from '../types'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

describe('Layer 1 Audit Fixes — Regression Suite', () => {
  describe('BUG-K1-01: segmentIntersectsOrientedPrismY rotated broad-phase padding', () => {
    test('detects segments inside padded 45-degree rotated prism corners', () => {
      const p45 = createOrientedPrismY({
        centerX: 0,
        centerZ: 0,
        cos: Math.SQRT1_2,
        sin: Math.SQRT1_2,
        lxMin: -0.1,
        lxMax: 0.1,
        lzMin: -0.1,
        lzMax: 0.1,
        yMin: 0,
        yMax: 2,
      })

      // World point (0.25, 1, 0) transforms to local (0.1768, -0.1768), which is 2.3 cm inside
      // padded [-0.2, 0.2]^2, even though unexpanded aabb.maxX + 0.1 = 0.2414 < 0.25.
      expect(
        segmentIntersectsOrientedPrismY([0.25, 1, 0], [0.25, 1.5, 0], p45, 0.1),
      ).toBe(true)

      // Anisotropic padding near the rotated +X/+Z corner
      expect(
        segmentIntersectsOrientedPrismY([0.25, 1, 0], [0.25, 1.5, 0], p45, [0.1, 0.05, 0.1]),
      ).toBe(true)

      // Strictly outside padded rotated prism (local (0.283, -0.283) > 0.2) still returns false
      expect(
        segmentIntersectsOrientedPrismY([0.4, 1, 0], [0.4, 1.5, 0], p45, 0.1),
      ).toBe(false)
    })
  })

  describe('BUG-K1-02: compareLevelsVertically index tie-breaker when baseElevation ties at 0', () => {
    test('ranks stories by index when level/elevation are absent and baseElevation ties at 0', () => {
      const l0: SceneNodeLike = { id: 'l0', type: 'level', baseElevation: 0, index: 0 }
      const l1: SceneNodeLike = { id: 'l1', type: 'level', baseElevation: 0, index: 1 }
      const l2: SceneNodeLike = { id: 'l2', type: 'level', baseElevation: 0, index: 2 }

      expect(compareLevelsVertically(l0, l1)).toBeLessThan(0)
      expect(compareLevelsVertically(l1, l0)).toBeGreaterThan(0)
      expect(compareLevelsVertically(l1, l2)).toBeLessThan(0)

      const nodes: Record<string, SceneNodeLike> = {
        l0,
        l1,
        w0: { id: 'w0', type: 'wall', parentId: 'l0', start: [0, 0], end: [6, 0], height: 2.7 },
        w1: { id: 'w1', type: 'wall', parentId: 'l1', start: [0, 0], end: [6, 0], height: 2.7 },
      }

      expect(getLowerWalledLevelIds(nodes, 'l1')).toEqual(['l0'])
      expect(isGroundOrLowestWalledLevel(nodes, 'l0')).toBe(true)
      expect(isGroundOrLowestWalledLevel(nodes, 'l1')).toBe(false)
      expect(isHighestWalledLevelInBuilding(nodes, 'l0')).toBe(false)
      expect(isHighestWalledLevelInBuilding(nodes, 'l1')).toBe(true)
    })
  })

  describe('BUG-K1-03 & BUG-K1-04: roof eaveY seating with basements and levelBaseY', () => {
    test('BUG-K1-03: 1-story house with walled basement seats ground-floor roof at wallHeightM (not 0)', () => {
      const nodes: Record<string, SceneNodeLike> = {
        lb: { id: 'lb', type: 'level', level: -1, height: 2.4 },
        l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
        wb: { id: 'wb', type: 'wall', parentId: 'lb', start: [0, 0], end: [6, 0], height: 2.4 },
        w0: { id: 'w0', type: 'wall', parentId: 'l0', start: [0, 0], end: [6, 0], height: 2.7 },
        roof0: {
          id: 'roof0',
          type: 'roof-segment',
          parentId: 'l0',
          position: [3, 0, 3],
          width: 6,
          depth: 6,
          pitch: 26.57,
          roofType: 'gable',
        },
      }

      const segs = extractCanonicalRoofSegments(nodes, 'l0', 2.7)
      expect(segs).toHaveLength(1)
      expect(segs[0]!.eaveY).toBeCloseTo(2.7, 6)
    })

    test('BUG-K1-03: forwards includeHidden into isGroundOrLowestWalledLevel check', () => {
      const nodes: Record<string, SceneNodeLike> = {
        l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
        l1: { id: 'l1', type: 'level', level: 1, height: 2.7 },
        // Only hidden walls on l0
        w0: { id: 'w0', type: 'wall', parentId: 'l0', start: [0, 0], end: [6, 0], height: 2.7, visible: false },
        w1: { id: 'w1', type: 'wall', parentId: 'l1', start: [0, 0], end: [6, 0], height: 2.7 },
        roof1: {
          id: 'roof1',
          type: 'roof-segment',
          parentId: 'l1',
          position: [3, 0, 3],
          width: 6,
          depth: 6,
          pitch: 26.57,
          roofType: 'gable',
        },
      }

      // With includeHidden: false, l0 has no visible walls so l1 is lowest walled -> eaveY = 2.7
      const visSegs = extractCanonicalRoofSegments(nodes, 'l1', 2.7, { includeHidden: false })
      expect(visSegs[0]!.eaveY).toBeCloseTo(2.7, 6)

      // With includeHidden: true, l0 IS a walled level below l1 -> l1 direct roof at py=0 seats at levelBaseY (0)
      const hidSegs = extractCanonicalRoofSegments(nodes, 'l1', 2.7, { includeHidden: true })
      expect(hidSegs[0]!.eaveY).toBeCloseTo(0, 6)
    })

    test('BUG-K1-04: extractCanonicalRoofSegments adds levelBaseY when py > 0.05', () => {
      const nodes: Record<string, SceneNodeLike> = {
        l1: { id: 'l1', type: 'level', level: 1, height: 2.7 },
        roof1: {
          id: 'roof1',
          type: 'roof-segment',
          parentId: 'l1',
          position: [0, 2.6, 0],
          width: 6,
          depth: 6,
          pitch: 0,
          roofType: 'flat',
          wallHeight: 0.2,
        },
      }

      const segs = extractCanonicalRoofSegments(nodes, 'l1', 2.7, { levelBaseY: 2.7 })
      expect(segs).toHaveLength(1)
      expect(segs[0]!.eaveY).toBeCloseTo(2.7 + 2.6 + 0.2, 6)
    })

    test('BUG-K1-04b: wall-less upper roof level with py > 0.05 adds wallHeightM when adopted onto lower story', () => {
      const nodes: Record<string, SceneNodeLike> = {
        l0: { id: 'l0', type: 'level', level: 0, height: 2.95 },
        l1: { id: 'l1', type: 'level', level: 1, height: 1.98 },
        w0: { id: 'w0', type: 'wall', parentId: 'l0', start: [-6, -4], end: [6, -4], height: 2.95 },
        w1: { id: 'w1', type: 'wall', parentId: 'l0', start: [6, -4], end: [6, 4], height: 2.95 },
        w2: { id: 'w2', type: 'wall', parentId: 'l0', start: [6, 4], end: [-6, 4], height: 2.95 },
        w3: { id: 'w3', type: 'wall', parentId: 'l0', start: [-6, 4], end: [-6, -4], height: 2.95 },
        roofGroup: { id: 'roofGroup', type: 'roof', parentId: 'l1', position: [0, 0.12, 0] },
        rseg: {
          id: 'rseg',
          type: 'roof-segment',
          parentId: 'roofGroup',
          position: [0, 0, 0],
          width: 12,
          depth: 8,
          pitch: 25,
          roofType: 'gable',
          wallHeight: 0,
        },
      }

      const segs = extractCanonicalRoofSegments(nodes, 'l0', 2.95, { includeHidden: true })
      expect(segs).toHaveLength(1)
      expect(segs[0]!.adoptedFromWallLessLevel).toBe(true)
      expect(segs[0]!.eaveY).toBeCloseTo(2.95 + 0.12, 6)
    })
  })

  describe('BUG-K1-05 & BUG-K1-06: compileBuildingAnatomy caching, includeHidden, key collisions & immutability', () => {
    test('BUG-K1-05: getRoofShell does not poison clampOverhangToEave default vs true', () => {
      const nodes: Record<string, SceneNodeLike> = {
        l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
        w0: { id: 'w0', type: 'wall', parentId: 'l0', start: [-3, -3], end: [3, -3], height: 2.7 },
        w1: { id: 'w1', type: 'wall', parentId: 'l0', start: [3, -3], end: [3, 3], height: 2.7 },
        w2: { id: 'w2', type: 'wall', parentId: 'l0', start: [3, 3], end: [-3, 3], height: 2.7 },
        w3: { id: 'w3', type: 'wall', parentId: 'l0', start: [-3, 3], end: [-3, -3], height: 2.7 },
        r0: {
          id: 'r0',
          type: 'roof-segment',
          parentId: 'l0',
          position: [0, 0, 0],
          width: 6,
          depth: 6,
          pitch: 26.57,
          overhang: 0.5,
          roofType: 'gable',
        },
      }

      const anatomy = compileBuildingAnatomy(nodes)
      const defaultShell = anatomy.getRoofShell('l0')
      const clampedShell = anatomy.getRoofShell('l0', { clampOverhangToEave: true })
      const explicitFalseShell = anatomy.getRoofShell('l0', { clampOverhangToEave: false })

      expect(defaultShell).not.toBe(clampedShell)
      expect(defaultShell).toBe(explicitFalseShell)
      // At z = 3.4 (0.4 m into overhang beyond halfRun=3.0), unclamped drops below eaveY=2.7 while clamped stays at 2.7
      expect(defaultShell.roofSurfaceY(0, 3.4)!).toBeLessThan(2.69)
      expect(clampedShell.roofSurfaceY(0, 3.4)!).toBeCloseTo(2.7, 6)
    })

    test('BUG-K1-06: forwards includeHidden to wall height & wallBounds, avoids __all__ key collision, freezes cached arrays', () => {
      const nodes: Record<string, SceneNodeLike> = {
        __all__: { id: '__all__', type: 'level', level: 0, height: 3.0 },
        other: { id: 'other', type: 'level', level: 1, height: 4.0 },
        wAll: { id: 'wAll', type: 'wall', parentId: '__all__', start: [0, 0], end: [4, 0], height: 3.0 },
        wAllHid: {
          id: 'wAllHid',
          type: 'wall',
          parentId: '__all__',
          start: [0, 0],
          end: [10, 10],
          height: 3.6,
          visible: false,
        },
        wOther: { id: 'wOther', type: 'wall', parentId: 'other', start: [0, 0], end: [8, 0], height: 4.2 },
      }

      const anatomy = compileBuildingAnatomy(nodes)

      // Literal level '__all__' must NOT collide with unscoped levelId === null
      expect(anatomy.getLevelHeightM('__all__')).toBeCloseTo(3.0, 6)
      expect(anatomy.getLevelHeightM(null)).toBeCloseTo(4.2, 6)
      expect(anatomy.getWalls('__all__').map((w) => w.id)).toEqual(['wAll'])
      expect(anatomy.getWalls(null).map((w) => w.id)).toEqual(['wAll', 'wOther'])

      // includeHidden: true on getRoofShell must forward to both wallH and wallBounds
      const shellVis = anatomy.getRoofShell('__all__')
      const shellHid = anatomy.getRoofShell('__all__', { includeHidden: true })
      expect(shellVis.wallHeightM).toBeCloseTo(3.0, 6)
      expect(shellHid.wallHeightM).toBeCloseTo(3.6, 6)
      expect(shellHid.fallbackBounds?.maxX).toBeCloseTo(10, 6)
      expect(shellHid.fallbackBounds?.maxZ).toBeCloseTo(10, 6)

      // Cached arrays must be frozen to prevent cross-trade WeakMap poisoning
      expect(Object.isFrozen(anatomy.levelIds)).toBe(true)
      expect(Object.isFrozen(anatomy.getWalls('__all__'))).toBe(true)
      expect(Object.isFrozen(anatomy.getWalls('__all__')[0]!.openings)).toBe(true)
      expect(Object.isFrozen(anatomy.getOpeningPrisms('__all__'))).toBe(true)
      expect(Object.isFrozen(shellVis.segments)).toBe(true)
      const fp = anatomy.getFootprint('__all__')
      expect(Object.isFrozen(fp.boundedFaces)).toBe(true)
      expect(Object.isFrozen(fp.roomPolygons)).toBe(true)
      expect(Object.isFrozen(fp.clusters)).toBe(true)
    })
  })

  describe('BUG-K1-07 & OPT-K1-05: TradeOccupancyGrid ID collision safety & O(M) unreserve', () => {
    test('reserveBox colliding with an initial obstacle ID never deletes the initial obstacle on unreserve', () => {
      const initialBeam: OccupancyObstacle = {
        id: 'beam-1',
        nodeId: 'beam-1',
        trade: 'structural',
        priorityRank: 1,
        kind: 'structural-beam',
        label: 'Initial structural beam',
        aabb: { minX: 0, minY: 2.3, minZ: 0, maxX: 4, maxY: 2.6, maxZ: 0.2 },
        requiredClearanceM: 0.03,
      }
      const grid = new TradeOccupancyGrid([initialBeam])

      // Attempt to unreserve the initial obstacle directly must be a no-op
      grid.unreserve('beam-1')
      expect(grid.obstacles).toHaveLength(1)

      // Reserving a box with the exact same ID must namespace the reservation
      const resId = grid.reserveBox({
        id: 'beam-1',
        trade: 'hvac',
        kind: 'hvac-equipment',
        aabb: { minX: 5, minY: 0, minZ: 5, maxX: 6, maxY: 1, maxZ: 6 },
      })
      expect(resId).not.toBe('beam-1')
      expect(grid.obstacles).toHaveLength(2)

      // Unreserving the box removes only the reservation, keeping the initial structural beam intact
      grid.unreserve(resId)
      expect(grid.obstacles).toHaveLength(1)
      expect(grid.obstacles[0]!.id).toBe('beam-1')
      expect(grid.obstacles[0]!.kind).toBe('structural-beam')
    })

    test('reserveRun + unreserve removes multi-segment runs cleanly while preserving surrounding obstacles', () => {
      const grid = new TradeOccupancyGrid()
      const r1 = grid.reserveRun({
        runId: 'run-a',
        trade: 'plumbing',
        path: [
          [0, 1, 0],
          [2, 1, 0],
          [2, 1, 2],
          [4, 1, 2],
        ],
        halfXZ: 0.03,
        halfY: 0.03,
      })
      const r2 = grid.reserveRun({
        runId: 'run-b',
        trade: 'hvac',
        path: [
          [0, 2, 0],
          [3, 2, 0],
        ],
        halfXZ: 0.1,
        halfY: 0.1,
      })
      expect(grid.obstacles).toHaveLength(4)

      grid.unreserve(r1)
      expect(grid.obstacles).toHaveLength(1)
      expect(grid.obstacles[0]!.nodeId).toBe('run-b')

      grid.unreserve(r2)
      expect(grid.obstacles).toHaveLength(0)
    })
  })

  describe('BUG-K1-08: detectPathClashes preserves distinct obstacle kinds sharing nodeId', () => {
    test('reports both NEC 110.26(E) dedicated-space and NEC 110.26(A) working-space clashes', () => {
      const panel: SceneNodeLike = {
        id: 'panel-main',
        type: 'electrical:panel',
        position: [0, 1.5, 0],
        width: 0.42,
        depth: 0.16,
        height: 0.9,
      }
      const obstacles = extractEquipmentPrisms(panel, 2.7, { includeElectricalWorkingSpace: true })
      expect(obstacles).toHaveLength(2)

      const grid = new TradeOccupancyGrid(obstacles)
      // Segment enters dedicated space (z=0) and passes through front working space (z=+0.5)
      const path: Vec3[] = [
        [0, 1.5, -0.5],
        [0, 1.5, 1.5],
        [0, 1.5, -0.5],
      ]

      const deduped = grid.detectPathClashes(path, {
        halfXZ: 0.05,
        halfY: 0.05,
        deduplicateByNode: true,
      })
      const kinds = deduped.map((r) => r.obstacle.kind).sort()
      expect(kinds).toEqual(['electrical-dedicated-space', 'electrical-working-space'])

      const perSegment = grid.detectPathClashes(path, {
        halfXZ: 0.05,
        halfY: 0.05,
        deduplicateByNode: false,
      })
      // 2 segments x 2 distinct kinds = 4 clash records
      expect(perSegment).toHaveLength(4)
    })
  })

  describe('BUG-K1-09: Non-finite (NaN / Infinity) guards across roof, footprint, and openings', () => {
    test('isPathClearOfRoof and safeGableCorridorHalfWidth reject NaN / Infinity without looping', () => {
      const nodes: Record<string, SceneNodeLike> = {
        l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
        w0: { id: 'w0', type: 'wall', parentId: 'l0', start: [0, 0], end: [8, 0], height: 2.7 },
        w1: { id: 'w1', type: 'wall', parentId: 'l0', start: [8, 0], end: [8, 6], height: 2.7 },
        w2: { id: 'w2', type: 'wall', parentId: 'l0', start: [8, 6], end: [0, 6], height: 2.7 },
        w3: { id: 'w3', type: 'wall', parentId: 'l0', start: [0, 6], end: [0, 0], height: 2.7 },
      }
      const shell = compileLevelRoofShell(nodes, 'l0', 2.7)

      expect(shell.isPathClearOfRoof([[Number.NaN, 1, 1], [2, 1, 1]], 0.1)).toBe(false)
      expect(shell.isPathClearOfRoof([[0, 1, 1], [Number.POSITIVE_INFINITY, 1, 1]], 0.1)).toBe(false)
      expect(shell.isPathClearOfRoof([[Number.NaN, 1, 1]], 0.1)).toBe(false)

      // Synthetic gable fallback must not return NaN
      const hwNan = shell.safeGableCorridorHalfWidth(Number.NaN)
      expect(hwNan).toBe(0)
      expect(Number.isFinite(hwNan!)).toBe(true)
    })

    test('isSegmentInside, isPointInside, and findNearestWallToPoint reject NaN / Infinity safely', () => {
      const nodes: Record<string, SceneNodeLike> = {
        l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
        w0: { id: 'w0', type: 'wall', parentId: 'l0', start: [0, 0], end: [6, 0], height: 2.7 },
        w1: { id: 'w1', type: 'wall', parentId: 'l0', start: [6, 0], end: [6, 6], height: 2.7 },
        w2: { id: 'w2', type: 'wall', parentId: 'l0', start: [6, 6], end: [0, 6], height: 2.7 },
        w3: { id: 'w3', type: 'wall', parentId: 'l0', start: [0, 6], end: [0, 0], height: 2.7 },
      }
      const walls = extractCanonicalWalls(nodes, 'l0')
      const fp = compileLevelFootprint(nodes, 'l0', walls)

      expect(fp.isPointInside(Number.NaN, 3)).toBe(false)
      expect(fp.isPointInside(3, Number.POSITIVE_INFINITY)).toBe(false)
      expect(fp.isSegmentInside([Number.NaN, 1, 3], [3, 1, 3])).toBe(false)
      expect(
        fp.isSegmentInside([1, 1, 3], [Number.POSITIVE_INFINITY, 1, 3], {
          skipExteriorEndpointMarginM: 0.35,
        }),
      ).toBe(false)

      expect(findNearestWallToPoint(Number.NaN, 3, walls)).toBeNull()
      expect(findNearestWallToPoint(3, Number.NEGATIVE_INFINITY, walls)).toBeNull()
    })
  })

  describe('BUG-K1-10: HVAC negative dimensions & basement plumbing fixture Y elevation', () => {
    test('getHvacEquipmentPrism rejects <= 0 / non-finite dimensions and never builds an inverted prism', () => {
      const unit: SceneNodeLike = {
        id: 'ahu-bad',
        type: 'hvac:equipment',
        equipmentKind: 'air-handler',
        position: [1, 0, 1],
        dimensions: [-1, 0, -2],
      }
      const prism = getHvacEquipmentPrism(unit)!
      expect(prism).not.toBeNull()
      expect(prism.lxMax).toBeGreaterThan(prism.lxMin)
      expect(prism.lzMax).toBeGreaterThan(prism.lzMin)
      expect(prism.yMax).toBeGreaterThan(prism.yMin)
      // Falls back to air-handler default [0.56, 0.72, 1.42] (w=0.56, d=0.72, h=1.42)
      expect(prism.lxMax - prism.lxMin).toBeCloseTo(0.56, 6)
      expect(prism.yMax - prism.yMin).toBeCloseTo(1.42, 6)
      expect(prism.lzMax - prism.lzMin).toBeCloseTo(0.72, 6)
    })

    test('getPlumbingFixturePrism preserves negative-Y basement fixtures while clamping ground fixtures at y >= 0', () => {
      const basementLav: SceneNodeLike = {
        id: 'lav-bsmt',
        type: 'plumbing:fixture',
        fixtureKind: 'lavatory',
        position: [2, -2.5, 2],
      }
      const bsmtPrism = getPlumbingFixturePrism(basementLav)!
      expect(bsmtPrism.yMin).toBeCloseTo(-2.5 - 0.53, 6)
      expect(bsmtPrism.yMax).toBeCloseTo(-2.5 - 0.53 + 0.84, 6)

      const groundLav: SceneNodeLike = {
        id: 'lav-ground',
        type: 'plumbing:fixture',
        fixtureKind: 'lavatory',
        position: [2, 0.4, 2],
      }
      const groundPrism = getPlumbingFixturePrism(groundLav)!
      expect(groundPrism.yMin).toBe(0)
      expect(groundPrism.yMax).toBeCloseTo(0.84, 6)
    })
  })

  describe('BUG-K1-11, CON-K1-01..04, CON-K23-01..03 & OPT-K1-04', () => {
    test('BUG-K1-11: purity gate rejects ALL non-relative imports (@pascal-app/*, node:*, bun:*, bare npm, /abs/path)', () => {
      const script = fs.readFileSync(path.join(repoRoot, 'scripts/check-purity.ts'), 'utf8')
      expect(script).toContain('/^(?!\\.\\.?(\\/|$))/')
      expect(script).toContain('missingEntries')

      const nonRelative = /^(?!\.\.?(\/|$))/
      for (const forbidden of [
        '@pascal-app/core',
        '@pascal-app/viewer',
        'node:fs',
        'node:path',
        'bun:sqlite',
        'three',
        'react',
        'zod',
        'lodash',
        '/abs/entry.ts',
      ]) {
        expect(nonRelative.test(forbidden)).toBe(true)
      }
      for (const allowed of ['./types', '../anatomy/levels']) {
        expect(nonRelative.test(allowed)).toBe(false)
      }
    })

    test('CON-K1-01: FootprintPrecedence type is re-exported from src/anatomy/index.ts', () => {
      const p1: FootprintPrecedence = 'wall-first'
      const p2: FootprintPrecedence = 'room-first'
      expect([p1, p2]).toEqual(['wall-first', 'room-first'])
    })

    test('CON-K1-03 & CON-K23-02/03: belongsToLevel normalizes empty string, packaging & build-dist hygiene', () => {
      const nodes: Record<string, SceneNodeLike> = {
        l0: { id: 'l0', type: 'level', level: 0 },
        emptyParent: { id: 'emptyParent', type: 'wall', parentId: '' },
      }
      expect(belongsToLevel(nodes, nodes.emptyParent!, 'l0', { includeUnparented: true })).toBe(true)
      expect(belongsToLevel(nodes, nodes.emptyParent!, 'l0', { includeUnparented: false })).toBe(false)

      const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
      expect(pkg.sideEffects).toBe(false)
      expect(pkg.scripts.check).toContain('bun run test')

      const buildScript = fs.readFileSync(path.join(repoRoot, 'scripts/build-dist.ts'), 'utf8')
      expect(buildScript).not.toContain('pascal-plugin-hvac')
      expect(buildScript).toContain('missingEntrypoints')
    })

    test('CON-K1-04: resolveMepRunExtents parses string duct dimensions via parseNominalInches', () => {
      const rectDuct: SceneNodeLike = {
        id: 'd-rect',
        type: 'hvac:duct-run',
        shape: 'rectangular',
        width: '14"' as unknown as number,
        height: '8"' as unknown as number,
      }
      const rectExt = resolveMepRunExtents(rectDuct)
      expect(rectExt.halfXZ).toBeCloseTo((14 * INCHES_TO_METERS) / 2, 6)
      expect(rectExt.halfY).toBeCloseTo((8 * INCHES_TO_METERS) / 2, 6)

      const roundDuct: SceneNodeLike = {
        id: 'd-round',
        type: 'duct-segment',
        shape: 'round',
        diameter: '12 1/2"' as unknown as number,
      }
      const roundExt = resolveMepRunExtents(roundDuct)
      expect(roundExt.halfXZ).toBeCloseTo((12.5 * INCHES_TO_METERS) / 2, 6)
      expect(roundExt.halfY).toBeCloseTo((12.5 * INCHES_TO_METERS) / 2, 6)
    })

    test('OPT-K1-04: mergeConnectedBoxes handles transitive bounding-box closure across earlier clusters', () => {
      // Slab A sits inside the bounding box formed by merging B and C, even though A touches neither B nor C directly.
      const nodes: Record<string, SceneNodeLike> = {
        l0: { id: 'l0', type: 'level', level: 0 },
        slabA: {
          id: 'slabA',
          type: 'slab',
          parentId: 'l0',
          polygon: [
            [0.2, 4.0],
            [1.2, 4.0],
            [1.2, 5.0],
            [0.2, 5.0],
          ],
        },
        slabB: {
          id: 'slabB',
          type: 'slab',
          parentId: 'l0',
          polygon: [
            [0, 0],
            [3, 0],
            [3, 3],
            [0, 3],
          ],
        },
        slabC: {
          id: 'slabC',
          type: 'slab',
          parentId: 'l0',
          polygon: [
            [3, 3],
            [6, 3],
            [6, 6],
            [3, 6],
          ],
        },
      }

      const clusters = clusterLevelFootprints(nodes, 'l0', 0.35)
      expect(clusters).toHaveLength(1)
      expect(clusters[0]!.slabIds.sort()).toEqual(['slabA', 'slabB', 'slabC'])
    })

    test('DEF-P4-03: LevelRoofShell.roofEnvelopeY returns finite baseEaveY on NaN coordinates when allowSyntheticGable is active', () => {
      const nodes: Record<string, SceneNodeLike> = {
        level1: { id: 'level1', type: 'level', level: 0, height: 2.7 },
        w1: { id: 'w1', type: 'wall', parentId: 'level1', start: [0, 0], end: [10, 0], height: 2.7 },
        w2: { id: 'w2', type: 'wall', parentId: 'level1', start: [10, 0], end: [10, 8], height: 2.7 },
        w3: { id: 'w3', type: 'wall', parentId: 'level1', start: [10, 8], end: [0, 8], height: 2.7 },
        w4: { id: 'w4', type: 'wall', parentId: 'level1', start: [0, 8], end: [0, 0], height: 2.7 },
      }
      const shell = compileBuildingAnatomy(nodes).getRoofShell('level1')
      expect(shell.roofEnvelopeY(0, Number.NaN)).toBeCloseTo(2.7, 6)
      expect(shell.roofEnvelopeY(Number.NaN, 0)).toBeCloseTo(2.7, 6)
      expect(shell.roofEnvelopeY(Number.POSITIVE_INFINITY, 4)).toBeCloseTo(2.7, 6)
    })

    test('DEF-P4-04: scripts/check-purity.ts rejects absolute /abs/path imports', async () => {
      const src = await Bun.file(new URL('../../scripts/check-purity.ts', import.meta.url)).text()
      const match = src.match(/const nonRelativePattern = (\/.*\/)/)
      expect(match).not.toBeNull()
      const re = new RegExp(match![1]!.slice(1, -1))
      expect(re.test('/etc/passwd')).toBe(true)
      expect(re.test('/home/krusch/package.json')).toBe(true)
      expect(re.test('@pascal-app/core')).toBe(true)
      expect(re.test('node:fs')).toBe(true)
      expect(re.test('three')).toBe(true)
      expect(re.test('./types')).toBe(false)
      expect(re.test('../anatomy/index')).toBe(false)
    })
  })
})
