import { describe, expect, test } from 'bun:test'
import {
  TradeOccupancyGrid,
  compileBuildingAnatomy,
  compileLevelFootprint,
  compileLevelRoofShell,
  distancePointToSegment2D,
  extractCanonicalWallOpenings,
  extractCanonicalWalls,
  pointInPolygon2D,
  polygonArea2D,
  polygonAreaAndCentroid,
} from '../anatomy'
import {
  compileLegalCavityGraph,
  routeInLegalCavities,
  type LegalCavityGraph,
} from '../router'
import { segmentIntersectsOrientedPrismY, type SceneNodeLike, type Vec2 } from '../types'

function makeRectRoomNodes(opts?: {
  width?: number
  depth?: number
  height?: number
  extraNodes?: Record<string, SceneNodeLike>
}): Record<string, SceneNodeLike> {
  const w = opts?.width ?? 10
  const d = opts?.depth ?? 8
  const h = opts?.height ?? 2.7
  return {
    l0: { id: 'l0', type: 'level', level: 0, elevation: 0, height: h },
    wN: { id: 'wN', type: 'wall', parentId: 'l0', start: [0, 0], end: [w, 0], height: h, thickness: 0.14 },
    wE: { id: 'wE', type: 'wall', parentId: 'l0', start: [w, 0], end: [w, d], height: h, thickness: 0.14 },
    wS: { id: 'wS', type: 'wall', parentId: 'l0', start: [w, d], end: [0, d], height: h, thickness: 0.14 },
    wW: { id: 'wW', type: 'wall', parentId: 'l0', start: [0, d], end: [0, 0], height: h, thickness: 0.14 },
    zMain: {
      id: 'zMain',
      type: 'zone',
      parentId: 'l0',
      name: 'Main',
      polygon: [
        [0, 0],
        [w, 0],
        [w, d],
        [0, d],
      ],
    },
    ...(opts?.extraNodes ?? {}),
  }
}

describe('Audit-Fix Round 4 Regressions (R4-BUG-01..05, R4-OPT-01..02, R4-CON-01)', () => {
  test('R4-BUG-01: isPathClearOfRoof terminates immediately on extreme finite coordinates without infinite loop', () => {
    const shell = compileLevelRoofShell(
      {
        l0: { id: 'l0', type: 'level', level: 0, elevation: 0 },
        w1: { id: 'w1', type: 'wall', parentId: 'l0', start: [0, 0], end: [10, 0] },
        w2: { id: 'w2', type: 'wall', parentId: 'l0', start: [0, 0], end: [0, 10] },
      },
      'l0',
      2.7,
    )

    const t0 = performance.now()
    // 1e308 / 0.35 overflows to Infinity — must fail closed immediately instead of hanging
    expect(
      shell.isPathClearOfRoof(
        [
          [0, 1.0, 0],
          [1e308, 1.0, 0],
        ],
        0.1,
      ),
    ).toBe(false)

    // 1e9 m segment is capped at 1024 samples and finishes in < 50 ms
    expect(
      shell.isPathClearOfRoof(
        [
          [0, 1.0, 0],
          [1e9, 1.0, 0],
        ],
        0.1,
      ),
    ).toBe(true)
    expect(performance.now() - t0).toBeLessThan(100)
  })

  test('R4-BUG-02 & R4-CON-01: extractCanonicalWalls rejects zero-length walls under minLengthM<=0|NaN, keeps 0.05..0.1m openings, and handles thick walls', () => {
    // R4-BUG-02: Zero-length wall must never divide 0/0 when minLengthM is 0, negative, or NaN
    const degenNodes: Record<string, SceneNodeLike> = {
      wZero: { id: 'wZero', type: 'wall', start: [2, 3], end: [2, 3] },
    }
    expect(extractCanonicalWalls(degenNodes, null, { minLengthM: 0 })).toEqual([])
    expect(extractCanonicalWalls(degenNodes, null, { minLengthM: -1 })).toEqual([])
    expect(extractCanonicalWalls(degenNodes, null, { minLengthM: Number.NaN })).toEqual([])

    // R4-BUG-02: Short 0.08 m wall accepted with minLengthM: 0.05 preserves hosted openings
    const shortWallNodes: Record<string, SceneNodeLike> = {
      wShort: { id: 'wShort', type: 'wall', start: [0, 0], end: [0.08, 0], height: 2.4 },
      dShort: { id: 'dShort', type: 'door', parentId: 'wShort', width: 0.08, position: [0.04, 0, 0] },
    }
    const shortWalls = extractCanonicalWalls(shortWallNodes, null, { minLengthM: 0.05 })
    expect(shortWalls.length).toBe(1)
    expect(shortWalls[0]!.openings.length).toBe(1)

    // R4-CON-01: Thick 1.0 m wall retains wall-local child opening mounted on face (pz = 0.50)
    const thickNodes: Record<string, SceneNodeLike> = {
      wThick: {
        id: 'wThick',
        type: 'wall',
        start: [100, 100],
        end: [106, 100],
        height: 3.0,
        thickness: 1.0,
      },
      winFace: {
        id: 'winFace',
        type: 'window',
        parentId: 'wThick',
        width: 1.2,
        height: 1.0,
        position: [3.0, 1.5, 0.5],
      },
    }
    const thickOpenings = extractCanonicalWallOpenings(thickNodes, thickNodes.wThick!)
    expect(thickOpenings.length).toBe(1)
    expect(thickOpenings[0]!.centerX).toBeCloseTo(103.0, 3)
    expect(thickOpenings[0]!.centerZ).toBeCloseTo(100.0, 3)
  })

  test('R4-OPT-02: exported 2D footprint helpers guard non-finite coordinates cleanly', () => {
    const sq: Vec2[] = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ]
    expect(distancePointToSegment2D(Number.NaN, 0, 0, 0, 4, 0)).toBe(Number.POSITIVE_INFINITY)
    expect(pointInPolygon2D(Number.NEGATIVE_INFINITY, 2, sq)).toBe(false)
    expect(pointInPolygon2D(2, 2, [[0, 0], [Number.NaN, 0], [4, 4]])).toBe(false)
    expect(polygonArea2D([[0, 0], [Number.POSITIVE_INFINITY, 0], [4, 4]])).toBe(0)

    const ac = polygonAreaAndCentroid([
      [0, 0],
      [Number.NaN, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ])
    expect(ac.areaSqM).toBe(0)
    expect(ac.centroid).toEqual([0, 0])
  })

  test('R4-BUG-03 & R4-BUG-04: overhead-plenum skips tall interior opening prisms and is suppressed when ceilingPlenumY <= 0.1', () => {
    // R4-BUG-03: Interior partition wall with full-height transom/glass opening reaching ceilingPlenumY
    const nodes = makeRectRoomNodes({
      width: 6,
      depth: 6,
      height: 2.5,
      extraNodes: {
        wPart: {
          id: 'wPart',
          type: 'wall',
          parentId: 'l0',
          start: [3, 0],
          end: [3, 6],
          height: 2.5,
          thickness: 0.14,
        },
        fullGlass: {
          id: 'fullGlass',
          type: 'window',
          parentId: 'wPart',
          position: [3.0, 1.25, 0],
          width: 4.5,
          height: 2.5,
          sillHeight: 0,
        },
      },
    })
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'l0', { plenumGridStepM: 1.5 })
    const openingPrisms = anatomy.getOpeningPrisms('l0')
    expect(openingPrisms.length).toBeGreaterThan(0)

    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!
      if (a.band !== 'overhead-plenum') continue
      for (const e of graph.adjacency[u]!) {
        const b = graph.vertices[e.to]!
        if (b.band !== 'overhead-plenum') continue
        for (const p of openingPrisms) {
          expect(segmentIntersectsOrientedPrismY(a.pos, b.pos, p, 0)).toBe(false)
        }
      }
    }

    // R4-BUG-04: Excessive flatSoffitMarginM >= levelH must NOT emit underground overhead-plenum vertices
    const collapsed = compileLegalCavityGraph(anatomy, 'l0', { flatSoffitMarginM: 3.0 })
    expect(collapsed.bandsPresent.has('overhead-plenum')).toBe(false)
    for (const v of collapsed.vertices) {
      if (v.band === 'overhead-plenum') {
        expect(v.pos[1]).toBeGreaterThan(0.1)
      }
    }
  })

  test('R4-BUG-05 & R4-OPT-01: asymmetric exterior endpoint margins reject interior-end outdoor excursions and near-vertical vent risers stay legal', () => {
    const nodes = makeRectRoomNodes({ width: 10, depth: 8, height: 2.8 })
    const anatomy = compileBuildingAnatomy(nodes)
    const fp = compileLevelFootprint(nodes, 'l0')
    const occupancy = new TradeOccupancyGrid()

    // R4-BUG-05: allowStartExteriorSkip=true, allowEndExteriorSkip=false rejects outdoor excursion at end
    expect(
      fp.pathCrossesOutdoorVoid(
        [
          [-0.2, 1.2, 4],
          [5, 1.2, 4],
          [10.2, 1.2, 4],
        ],
        {
          precedence: 'wall-first',
          skipExteriorEndpointMarginM: 0.35,
          allowStartExteriorSkip: true,
          allowEndExteriorSkip: false,
        },
      ),
    ).toBe(true)

    // Same path is accepted ONLY when both ends are explicitly allowed
    expect(
      fp.pathCrossesOutdoorVoid(
        [
          [-0.2, 1.2, 4],
          [5, 1.2, 4],
          [10.2, 1.2, 4],
        ],
        {
          precedence: 'wall-first',
          skipExteriorEndpointMarginM: 0.35,
          allowStartExteriorSkip: true,
          allowEndExteriorSkip: true,
        },
      ),
    ).toBe(false)

    // R4-OPT-01: Near-vertical vent riser (5 mm XZ offset <= 0.01 m) stays legal below minHorizontalElevationM
    const emptyGraph: LegalCavityGraph = {
      levelId: 'l0',
      levelHeightM: 2.8,
      ceilingPlenumY: 2.6,
      atticY: null,
      subFloorY: -0.35,
      vertices: [],
      adjacency: [],
      wallRiserPiers: new Map(),
      bandsPresent: new Set(['mid-wall']),
      minBaseWeight: 1,
    }
    const ventRiser = routeInLegalCavities({
      anatomy,
      graph: emptyGraph,
      occupancy,
      request: {
        trade: 'plumbing',
        mode: 'non-descending-vent',
        from: [2.0, 0.4, 3.0],
        to: [2.005, 0.9, 3.0],
        minHorizontalElevationM: 1.05,
        allowedBands: ['mid-wall'],
        halfXZ: 0.025,
        halfY: 0.025,
        clearanceM: 0.02,
      },
    })
    expect(ventRiser.ok).toBe(true)
    expect(ventRiser.path[ventRiser.path.length - 1]![1]).toBeCloseTo(0.9, 3)
  })
})
