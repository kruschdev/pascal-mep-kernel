import { describe, expect, test } from 'bun:test'
import {
  TradeOccupancyGrid,
  clusterLevelFootprints,
  compileBuildingAnatomy,
  compileLevelFootprint,
  compileLevelRoofShell,
  computeLevelBounds,
  countPathOpeningPrismHits,
  distancePointToSegment2D,
  extractBeamPrism,
  extractCanonicalWallOpenings,
  extractCanonicalWalls,
  getPlumbingEquipmentAabb,
  getPlumbingEquipmentPrism,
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

describe('Phase 3 Audit-Fix Regressions (PMK-B1, PMK-B2, PMK-O1, PMK-O2, PMK-C1)', () => {
  test('PMK-B1: LegalCavityGraph persists frozen outdoorPolygons/interiorPolygons and routeInLegalCavities blocks Euclidean courtyard shortcuts', () => {
    // Incomplete wall loop (open courtyard mouth between x=3..7 at z=0 -> boundedFacesComplete === false)
    // forming a U-shaped house around a central courtyard patio [3..7, 0..5]
    const nodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, elevation: 0, height: 2.8 },
      wNW: { id: 'wNW', type: 'wall', parentId: 'l0', start: [0, 0], end: [3, 0], height: 2.8, thickness: 0.14 },
      wNE: { id: 'wNE', type: 'wall', parentId: 'l0', start: [7, 0], end: [10, 0], height: 2.8, thickness: 0.14 },
      wE: { id: 'wE', type: 'wall', parentId: 'l0', start: [10, 0], end: [10, 8], height: 2.8, thickness: 0.14 },
      wS: { id: 'wS', type: 'wall', parentId: 'l0', start: [10, 8], end: [0, 8], height: 2.8, thickness: 0.14 },
      wW: { id: 'wW', type: 'wall', parentId: 'l0', start: [0, 8], end: [0, 0], height: 2.8, thickness: 0.14 },
    }
    const anatomy = compileBuildingAnatomy(nodes)
    expect(anatomy.getFootprint('l0').boundedFacesComplete).toBe(false)

    const patioPoly: Vec2[] = [
      [3, 0],
      [7, 0],
      [7, 5],
      [3, 5],
    ]
    const uInteriorPoly: Vec2[] = [
      [0, 0],
      [3, 0],
      [3, 5],
      [7, 5],
      [7, 0],
      [10, 0],
      [10, 8],
      [0, 8],
    ]

    const graph = compileLegalCavityGraph(anatomy, 'l0', {
      outdoorPolygons: [patioPoly],
      interiorPolygons: [uInteriorPoly],
      plenumGridStepM: 1.0,
    })

    expect(graph.outdoorPolygons).toBeDefined()
    expect(graph.interiorPolygons).toBeDefined()
    expect(Object.isFrozen(graph.outdoorPolygons)).toBe(true)
    expect(Object.isFrozen(graph.outdoorPolygons![0])).toBe(true)
    expect(Object.isFrozen(graph.outdoorPolygons![0]![0])).toBe(true)

    const occupancy = new TradeOccupancyGrid()
    const routed = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        mode: 'euclidean-cavity',
        from: [1.5, graph.ceilingPlenumY, 2.0],
        to: [8.5, graph.ceilingPlenumY, 2.0],
        allowedBands: ['overhead-plenum'],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.02,
      },
    })

    expect(routed.ok).toBe(true)
    expect(routed.outdoorVoidViolation).toBe(false)
    // Path must detour south around z >= 5 rather than string-pulling straight across the patio at z = 2.0
    expect(
      anatomy.getFootprint('l0').pathCrossesOutdoorVoid(routed.path, {
        outdoorPolygons: [patioPoly],
        interiorPolygons: [uInteriorPoly],
      }),
    ).toBe(false)

    // Request-level outdoorPolygons override dynamically prunes edges/shortcuts even on a graph
    // compiled over a full rectangular shell containing vertices inside the courtyard region
    const boxAnatomy = compileBuildingAnatomy(makeRectRoomNodes({ width: 10, depth: 8, height: 2.8 }))
    const plainGraph = compileLegalCavityGraph(boxAnatomy, 'l0', { plenumGridStepM: 1.0 })
    expect(plainGraph.outdoorPolygons).toBeUndefined()

    const unguarded = routeInLegalCavities({
      anatomy: boxAnatomy,
      graph: plainGraph,
      occupancy,
      request: {
        trade: 'electrical',
        mode: 'euclidean-cavity',
        from: [1.5, plainGraph.ceilingPlenumY, 2.0],
        to: [8.5, plainGraph.ceilingPlenumY, 2.0],
        allowedBands: ['overhead-plenum'],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.02,
      },
    })
    expect(unguarded.lengthM).toBeCloseTo(7.0, 2)

    const overridden = routeInLegalCavities({
      anatomy: boxAnatomy,
      graph: plainGraph,
      occupancy,
      request: {
        trade: 'electrical',
        mode: 'euclidean-cavity',
        from: [1.5, plainGraph.ceilingPlenumY, 2.0],
        to: [8.5, plainGraph.ceilingPlenumY, 2.0],
        allowedBands: ['overhead-plenum'],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.02,
        outdoorPolygons: [patioPoly],
        interiorPolygons: [uInteriorPoly],
      },
    })
    expect(overridden.ok).toBe(true)
    expect(overridden.outdoorVoidViolation).toBe(false)
    expect(overridden.lengthM).toBeGreaterThan(9.0)
    expect(
      boxAnatomy.getFootprint('l0').pathCrossesOutdoorVoid(overridden.path, {
        outdoorPolygons: [patioPoly],
        interiorPolygons: [uInteriorPoly],
      }),
    ).toBe(false)
  })

  test('PMK-B2: computeLevelBounds, compileLevelFootprint, and anatomy.getFootprint honor includeHidden & includeUnparented', () => {
    const nodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
      // Hidden walls (Framing X-Ray mode) + unparented room/slab
      w1: { id: 'w1', type: 'wall', parentId: 'l0', visible: false, start: [0, 0], end: [8, 0], height: 3.1 },
      w2: { id: 'w2', type: 'wall', parentId: 'l0', visible: false, start: [8, 0], end: [8, 6], height: 3.1 },
      w3: { id: 'w3', type: 'wall', visible: false, start: [8, 6], end: [0, 6], height: 3.1 },
      w4: { id: 'w4', type: 'wall', visible: false, start: [0, 6], end: [0, 0], height: 3.1 },
      zHiddenUnparented: {
        id: 'zHiddenUnparented',
        type: 'zone',
        visible: false,
        name: 'Living Room',
        polygon: [
          [0, 0],
          [8, 0],
          [8, 6],
          [0, 6],
        ],
      },
      sUnparented: {
        id: 'sUnparented',
        type: 'slab',
        visible: false,
        polygon: [
          [0, 0],
          [8, 0],
          [8, 6],
          [0, 6],
        ],
      },
    }

    expect(computeLevelBounds(nodes, 'l0')).toBeNull()
    const fullBounds = computeLevelBounds(nodes, 'l0', {
      includeHidden: true,
      includeUnparented: true,
    })
    expect(fullBounds).not.toBeNull()
    expect(fullBounds!.widthM).toBeCloseTo(8, 5)
    expect(fullBounds!.depthM).toBeCloseTo(6, 5)
    expect(fullBounds!.heightM).toBeCloseTo(3.1, 5)

    const anatomy = compileBuildingAnatomy(nodes)
    const fpDefault = anatomy.getFootprint('l0')
    expect(fpDefault.bounds).toBeNull()
    expect(fpDefault.roomPolygons).toHaveLength(0)
    expect(fpDefault.clusters).toHaveLength(0)

    const fpIncluded = anatomy.getFootprint('l0', {
      includeHidden: true,
      includeUnparented: true,
    })
    expect(fpIncluded.bounds).toEqual({ minX: 0, maxX: 8, minZ: 0, maxZ: 6 })
    expect(fpIncluded.roomPolygons).toHaveLength(1)
    expect(fpIncluded.clusters).toHaveLength(1)
    expect(fpIncluded.clusters[0]!.slabIds).toContain('sUnparented')
    expect(fpIncluded.boundedFacesComplete).toBe(true)
  })

  test('PMK-O1: countPathOpeningPrismHits and routeInLegalCavities enforce [halfXZ, halfY, halfXZ] without false jamb hits', () => {
    const nodes = makeRectRoomNodes({
      width: 10,
      depth: 8,
      height: 2.8,
      extraNodes: {
        doorN: {
          id: 'doorN',
          type: 'door',
          parentId: 'wN',
          position: [5.0, 0, 0],
          width: 1.2, // startU = 4.4, endU = 5.6, headYM = 2.1
          height: 2.1,
        },
      },
    })
    const anatomy = compileBuildingAnatomy(nodes)
    const prisms = anatomy.getOpeningPrisms('l0')
    expect(prisms).toHaveLength(1)

    // Path skimming 5 cm above the 2.10 m door head: centerline misses (pad=0), 12 cm halfY duct hits!
    const skimmingPath = [
      [2.0, 2.15, 0],
      [8.0, 2.15, 0],
    ] as const
    expect(countPathOpeningPrismHits(skimmingPath, prisms, 0)).toBe(0)
    expect(countPathOpeningPrismHits(skimmingPath, prisms, [0.16, 0.12, 0.16])).toBe(1)

    // Compile graph with default small halfY (0.02), then route a tall duct (halfXZ=0.16, halfY=0.12):
    // must reject skimming at 2.15 m and route cleanly above/around with openingHits = 0
    const graph = compileLegalCavityGraph(anatomy, 'l0')
    const occupancy = new TradeOccupancyGrid()
    const tallDuctRoute = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'hvac',
        mode: 'orthogonal',
        from: [2.0, 2.15, 0.4],
        to: [8.0, 2.15, 0.4],
        allowedBands: ['top-plate', 'overhead-plenum'],
        halfXZ: 0.16,
        halfY: 0.12,
        clearanceM: 0.02,
      },
    })
    expect(tallDuctRoute.ok).toBe(true)
    expect(tallDuctRoute.openingHits).toBe(0)
    expect(countPathOpeningPrismHits(tallDuctRoute.path, prisms, [0.16, 0.12, 0.16])).toBe(0)

    // Narrow conduit intentionally starting near the door jamb (x = 4.34, 6 cm left of rough opening 4.40)
    // has ZERO false endpoint hits!
    const jambSwitchRoute = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        mode: 'orthogonal',
        from: [4.34, 1.2, 0.07],
        to: [1.5, 1.2, 0.07],
        allowedBands: ['under-sill', 'mid-wall', 'top-plate'],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.02,
      },
    })
    expect(jambSwitchRoute.ok).toBe(true)
    expect(jambSwitchRoute.openingHits).toBe(0)
  })

  test('PMK-O2: extractBeamPrism applies finite non-zero node.position [dx, dy, dz] offset to 2D and 3D beams', () => {
    const beam2dOffset: SceneNodeLike = {
      id: 'b2d-off',
      type: 'structural:beam',
      position: [2.0, 0.3, -1.5],
      start: [0, 4],
      end: [6, 4],
      widthIn: 3.5,
      depthIn: 12,
      elevationY: 2.4,
    }
    const p2d = extractBeamPrism(beam2dOffset, 2.7)!
    expect(p2d).not.toBeNull()
    expect(p2d.aabb.minX).toBeCloseTo(2.0, 5)
    expect(p2d.aabb.maxX).toBeCloseTo(8.0, 5)
    expect((p2d.aabb.minZ + p2d.aabb.maxZ) * 0.5).toBeCloseTo(2.5, 5)
    expect((p2d.yMin + p2d.yMax) * 0.5).toBeCloseTo(2.7, 5)

    const beam3dOffset: SceneNodeLike = {
      id: 'b3d-off',
      type: 'beam',
      position: [-1.0, 0.5, 3.0],
      start: [1, 2.0, 2],
      end: [5, 2.0, 2],
      width: 0.2,
      height: 0.4,
    }
    const p3d = extractBeamPrism(beam3dOffset, 2.7)!
    expect(p3d).not.toBeNull()
    expect(p3d.aabb.minX).toBeCloseTo(0.0, 5)
    expect(p3d.aabb.maxX).toBeCloseTo(4.0, 5)
    expect(p3d.aabb.minZ).toBeCloseTo(4.9, 5)
    expect(p3d.aabb.maxZ).toBeCloseTo(5.1, 5)
    expect(p3d.yMin).toBeCloseTo(2.3, 5)
    expect(p3d.yMax).toBeCloseTo(2.7, 5)
  })

  test('PMK-C1: getPlumbingEquipmentPrism & getPlumbingEquipmentAabb cover canonical PlumbingEquipmentNode and legacy kinds', () => {
    const softener = getPlumbingEquipmentPrism({
      id: 'eq-soft',
      type: 'plumbing:equipment',
      equipmentKind: 'water-softener',
      position: [0, 0, 0],
    })!
    expect(softener.aabb.maxX - softener.aabb.minX).toBeCloseTo(0.76, 5)
    expect(softener.aabb.maxY).toBeCloseTo(1.4, 5)

    const ejector = getPlumbingEquipmentAabb({
      id: 'eq-ej',
      type: 'plumbing:equipment',
      equipmentKind: 'sewage-ejector',
      position: [0, 0, 0],
    })!
    expect(ejector.maxX - ejector.minX).toBeCloseTo(0.56, 5)
    expect(ejector.maxY).toBeCloseTo(0.65, 5)

    const meter = getPlumbingEquipmentAabb({
      id: 'eq-gas',
      type: 'plumbing:equipment',
      equipmentKind: 'gas-meter',
      position: [0, 0.9, 0],
    })!
    expect(meter.maxX - meter.minX).toBeCloseTo(0.36, 5)
    expect(meter.minY).toBeCloseTo(0.72, 5)
    expect(meter.maxY).toBeCloseTo(1.45, 5)

    const prv = getPlumbingEquipmentAabb({
      id: 'eq-prv',
      type: 'plumbing:equipment',
      equipmentKind: 'main-shutoff-prv',
      position: [0, 0.6, 0],
    })!
    expect(prv.minY).toBeCloseTo(0.32, 5)
    expect(prv.maxY).toBeCloseTo(1.05, 5)

    const recirc = getPlumbingEquipmentAabb({
      id: 'eq-rec',
      type: 'plumbing:equipment',
      equipmentKind: 'recirc-pump',
      position: [0, 1.25, 0],
    })!
    expect(recirc.minY).toBeCloseTo(1.13, 5)
    expect(recirc.maxY).toBeCloseTo(1.7, 5)

    const backflow = getPlumbingEquipmentAabb({
      id: 'eq-bf',
      type: 'plumbing:equipment',
      equipmentKind: 'backflow-preventer',
      position: [0, 0.5, 0],
    })!
    expect(backflow.maxX - backflow.minX).toBeCloseTo(0.32, 5)
    expect(backflow.minY).toBeCloseTo(0.38, 5)

    // Legacy kinds remain intact
    const pressureTank = getPlumbingEquipmentAabb({
      id: 'eq-pt',
      type: 'plumbing:equipment',
      equipmentKind: 'pressure-tank',
      position: [0, 0, 0],
    })!
    expect(pressureTank.maxX - pressureTank.minX).toBeCloseTo(0.48, 5)
    expect(pressureTank.maxY).toBeCloseTo(1.35, 5)

    const boiler = getPlumbingEquipmentAabb({
      id: 'eq-bh',
      type: 'plumbing:equipment',
      equipmentKind: 'boiler-hydronic',
      position: [0, 0, 0],
    })!
    expect(boiler.maxX - boiler.minX).toBeCloseTo(0.6, 5)
    expect(boiler.maxY).toBeCloseTo(1.25, 5)
  })

  test('Phase 4 Convergence: nested courtyard hole inside outer interiorPolygons is rejected while sunroom inside coarse yard is preserved, and clusterLevelFootprints honors opts', () => {
    const nodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, elevation: 0, height: 2.8 },
      wN: { id: 'wN', type: 'wall', parentId: 'l0', start: [0, 0], end: [10, 0], height: 2.8, thickness: 0.14 },
      wE: { id: 'wE', type: 'wall', parentId: 'l0', start: [10, 0], end: [10, 8], height: 2.8, thickness: 0.14 },
      wS: { id: 'wS', type: 'wall', parentId: 'l0', start: [10, 8], end: [0, 8], height: 2.8, thickness: 0.14 },
      wW: { id: 'wW', type: 'wall', parentId: 'l0', start: [0, 8], end: [0, 0], height: 2.8, thickness: 0.14 },
      hidSlab: {
        id: 'hidSlab',
        type: 'slab',
        parentId: null,
        visible: false,
        polygon: [
          [20, 0],
          [26, 0],
          [26, 5],
          [20, 5],
        ],
      },
    }
    const anatomy = compileBuildingAnatomy(nodes)

    // 1. Nested 4x4 courtyard hole [3..7, 2..6] (area 16) inside outer 10x8 interior [0..10, 0..8] (area 80)
    const outerInterior: Vec2[] = [
      [0, 0],
      [10, 0],
      [10, 8],
      [0, 8],
    ]
    const atriumHole: Vec2[] = [
      [3, 2],
      [7, 2],
      [7, 6],
      [3, 6],
    ]
    const graphHole = compileLegalCavityGraph(anatomy, 'l0', {
      interiorPolygons: [outerInterior],
      outdoorPolygons: [atriumHole],
      plenumGridStepM: 1.0,
    })
    for (const v of graphHole.vertices) {
      if (v.band === 'overhead-plenum') {
        const insideAtrium = v.pos[0] > 3.1 && v.pos[0] < 6.9 && v.pos[2] > 2.1 && v.pos[2] < 5.9
        expect(insideAtrium).toBe(false)
      }
    }
    const rHole = routeInLegalCavities({
      anatomy,
      graph: graphHole,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'electrical',
        mode: 'euclidean-cavity',
        from: [1.5, 2.5, 4.0],
        to: [8.5, 2.5, 4.0],
        allowedBands: ['overhead-plenum'],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.01,
      },
    })
    expect(rHole.ok).toBe(true)
    expect(rHole.outdoorVoidViolation).toBe(false)
    expect(
      anatomy.getFootprint('l0').pathCrossesOutdoorVoid(rHole.path, {
        interiorPolygons: [outerInterior],
        outdoorPolygons: [atriumHole],
      }),
    ).toBe(false)

    // 2. Smaller indoor sunroom [1..4, 1..4] (area 9) overlapping coarse outdoor yard [0..20, 0..20] (area 400):
    // both compileLegalCavityGraph and routeInLegalCavities accept points inside the sunroom
    const coarseYard: Vec2[] = [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ]
    const sunroom: Vec2[] = [
      [1, 1],
      [4, 1],
      [4, 4],
      [1, 4],
    ]
    const graphSun = compileLegalCavityGraph(anatomy, 'l0', {
      interiorPolygons: [sunroom],
      outdoorPolygons: [coarseYard],
      plenumGridStepM: 1.0,
    })
    const rSun = routeInLegalCavities({
      anatomy,
      graph: graphSun,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'electrical',
        mode: 'euclidean-cavity',
        from: [1.5, 2.5, 1.5],
        to: [3.5, 2.5, 3.5],
        allowedBands: ['overhead-plenum'],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.01,
      },
    })
    expect(rSun.ok).toBe(true)

    // 3. clusterLevelFootprints forwards includeHidden & includeUnparented
    expect(clusterLevelFootprints(nodes, 'l0', 0.35)).toHaveLength(1)
    expect(clusterLevelFootprints(nodes, 'l0', 0.35, { includeHidden: true, includeUnparented: true })).toHaveLength(2)
  })
})
