import { describe, expect, test } from 'bun:test'
import {
  TradeOccupancyGrid,
  clipSegmentToPolygon2D,
  compileBuildingAnatomy,
  compileLevelFootprint,
  polygonBounds2D,
} from '../anatomy'
import {
  compileLegalCavityGraph,
  routeInLegalCavities,
  type LegalCavityGraph,
} from '../router'
import { segmentIntersectsOrientedPrismY, type SceneNodeLike, type Vec2 } from '../types'

describe('Audit-Fix Round 5 Regressions (R5-BUG-01..04, R5-OPT-01)', () => {
  test('R5-BUG-01: clipSegmentToPolygon2D splits grazing tilted segments across concave U-polygon voids and rejects non-finite inputs', () => {
    const uPoly: Vec2[] = [
      [0, 0],
      [6, 0],
      [6, 4],
      [9, 4],
      [9, 0],
      [10, 0],
      [10, 6],
      [0, 6],
    ]
    // Exterior grazing segment (5e-5 m outside z = 0) must return [] and never bridge the courtyard
    expect(clipSegmentToPolygon2D([0, 0], [10, -5e-5], uPoly)).toEqual([])

    // Slightly tilted on-boundary segment (within 1e-6 m) splits out the 3-meter courtyard void (0.6, 0.9)
    const intervals = clipSegmentToPolygon2D([0, 0], [10, -5e-7], uPoly)
    expect(intervals.length).toBe(2)
    expect(intervals[0]![0]).toBeCloseTo(0, 5)
    expect(intervals[0]![1]).toBeCloseTo(0.6, 5)
    expect(intervals[1]![0]).toBeCloseTo(0.9, 5)
    expect(intervals[1]![1]).toBeCloseTo(1.0, 5)

    // Non-finite segment or polygon inputs return [] cleanly
    expect(clipSegmentToPolygon2D([0, 0], [Number.POSITIVE_INFINITY, 0], uPoly)).toEqual([])
    expect(
      clipSegmentToPolygon2D([0, 0], [5, 0], [
        [0, 0],
        [Number.NaN, 0],
        [5, 5],
      ]),
    ).toEqual([])
  })

  test('R5-BUG-02: polygonBounds2D and compileLevelFootprint survive null/malformed elements inside slab.polygon', () => {
    const dirtyPoly = [null, [0, 0], [6, 0], [6, 4], [0, 4]] as unknown as Vec2[]
    const b = polygonBounds2D(dirtyPoly)
    expect(b).toEqual({ minX: 0, maxX: 6, minZ: 0, maxZ: 4 })

    const nodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
      slabBad: {
        id: 'slabBad',
        type: 'slab',
        parentId: 'l0',
        polygon: dirtyPoly as unknown as SceneNodeLike['polygon'],
      },
    }
    expect(() => compileLevelFootprint(nodes, 'l0')).not.toThrow()
  })

  test('R5-BUG-03: attic -> overhead-plenum transitions respect 3D opening keepout prisms', () => {
    const nodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, elevation: 0, height: 2.7 },
      wN: { id: 'wN', type: 'wall', parentId: 'l0', start: [0, 0], end: [8, 0], height: 2.7, thickness: 0.14 },
      wE: { id: 'wE', type: 'wall', parentId: 'l0', start: [8, 0], end: [8, 4], height: 2.7, thickness: 0.14 },
      wS: { id: 'wS', type: 'wall', parentId: 'l0', start: [8, 4], end: [0, 4], height: 2.7, thickness: 0.14 },
      wW: { id: 'wW', type: 'wall', parentId: 'l0', start: [0, 4], end: [0, 0], height: 2.7, thickness: 0.14 },
      wInt: { id: 'wInt', type: 'wall', parentId: 'l0', start: [4, 0], end: [4, 4], height: 2.7, thickness: 0.14 },
      tallGlass: {
        id: 'tallGlass',
        type: 'window',
        parentId: 'wInt',
        position: [2.0, 1.35, 0],
        width: 3.4,
        height: 2.7,
        sillHeight: 0,
      },
      roof1: { id: 'roof1', type: 'roof', parentId: 'l0', position: [0, 0, 0], rotation: 0 },
      roofSeg: {
        id: 'roofSeg',
        type: 'roof-segment',
        parentId: 'roof1',
        position: [4, 0, 2],
        width: 8,
        depth: 4,
        roofType: 'gable',
        pitch: 35,
      },
    }
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'l0', { plenumGridStepM: 1.5 })
    const prisms = anatomy.getOpeningPrisms('l0')
    expect(prisms.length).toBeGreaterThan(0)

    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!
      if (a.band !== 'attic') continue
      for (const e of graph.adjacency[u]!) {
        const b = graph.vertices[e.to]!
        if (b.band !== 'overhead-plenum') continue
        for (const p of prisms) {
          expect(segmentIntersectsOrientedPrismY(a.pos, b.pos, p, 0)).toBe(false)
        }
      }
    }
  })

  test('R5-BUG-04 & R5-OPT-01: disconnected fallback reaches exact destination elevation and applyLateralStagger preserves physicsHardOk', () => {
    const nodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, elevation: 0, height: 2.8 },
      wN: { id: 'wN', type: 'wall', parentId: 'l0', start: [0, 0], end: [8, 0], height: 2.8, thickness: 0.14 },
      wE: { id: 'wE', type: 'wall', parentId: 'l0', start: [8, 0], end: [8, 6], height: 2.8, thickness: 0.14 },
      wS: { id: 'wS', type: 'wall', parentId: 'l0', start: [8, 6], end: [0, 6], height: 2.8, thickness: 0.14 },
      wW: { id: 'wW', type: 'wall', parentId: 'l0', start: [0, 6], end: [0, 0], height: 2.8, thickness: 0.14 },
    }
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    // R5-BUG-04: |to[1] - cruiseY| = 0.025 (previously dropped by > 0.03 guard) still lands on to[1]
    const emptyGraph: LegalCavityGraph = {
      levelId: 'l0',
      levelHeightM: 2.8,
      ceilingPlenumY: 2.4,
      atticY: null,
      subFloorY: -0.35,
      vertices: [],
      adjacency: [],
      wallRiserPiers: new Map(),
      bandsPresent: new Set(['overhead-plenum']),
      minBaseWeight: 1,
    }
    const fallbackRes = routeInLegalCavities({
      anatomy,
      graph: emptyGraph,
      occupancy,
      request: {
        trade: 'plumbing',
        mode: 'gravity-slope',
        minSlopeInPerFt: 0,
        from: [1, 2.4, 2],
        to: [3, 2.375, 2],
        allowedBands: ['overhead-plenum'],
        halfXZ: 0.03,
        halfY: 0.03,
        clearanceM: 0.02,
      },
    })
    expect(fallbackRes.ok).toBe(true)
    expect(fallbackRes.path[fallbackRes.path.length - 1]![1]).toBeCloseTo(2.375, 4)

    // R5-OPT-01: lateralStaggerM must not introduce a > 1 cm horizontal stub below minHorizontalElevationM
    const staggerGraph: LegalCavityGraph = {
      levelId: 'l0',
      levelHeightM: 2.8,
      ceilingPlenumY: 2.6,
      atticY: null,
      subFloorY: -0.35,
      vertices: [
        { id: 0, pos: [1.005, 0.5, 0], band: 'under-sill', wallId: 'wN', isRiserPier: true },
        { id: 1, pos: [1.005, 1.5, 0], band: 'mid-wall', wallId: 'wN', isRiserPier: true },
        { id: 2, pos: [4.0, 1.5, 0], band: 'mid-wall', wallId: 'wN', isRiserPier: true },
      ],
      adjacency: [
        [{ to: 1, lengthM: 1, horizontalLengthM: 0, band: 'mid-wall', isWallEdge: true, wallId: 'wN', isVerticalTransition: true, baseCostWeight: 1 }],
        [
          { to: 0, lengthM: 1, horizontalLengthM: 0, band: 'mid-wall', isWallEdge: true, wallId: 'wN', isVerticalTransition: true, baseCostWeight: 1 },
          { to: 2, lengthM: 2.995, horizontalLengthM: 2.995, band: 'mid-wall', isWallEdge: true, wallId: 'wN', isVerticalTransition: false, baseCostWeight: 1 },
        ],
        [{ to: 1, lengthM: 2.995, horizontalLengthM: 2.995, band: 'mid-wall', isWallEdge: true, wallId: 'wN', isVerticalTransition: false, baseCostWeight: 1 }],
      ],
      wallRiserPiers: new Map(),
      bandsPresent: new Set(['under-sill', 'mid-wall']),
      minBaseWeight: 1,
    }
    const staggered = routeInLegalCavities({
      anatomy,
      graph: staggerGraph,
      occupancy,
      request: {
        trade: 'plumbing',
        mode: 'orthogonal',
        from: [1.0, 0.5, 0],
        to: [4.0, 1.5, 0],
        allowedBands: ['under-sill', 'mid-wall'],
        minHorizontalElevationM: 1.2,
        lateralStaggerM: 0.05,
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.02,
      },
    })
    expect(staggered.ok).toBe(true)
  })
})
