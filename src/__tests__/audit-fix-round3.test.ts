import { describe, expect, test } from 'bun:test'
import {
  TradeOccupancyGrid,
  belongsToLevel,
  clipSegmentToPolygon2D,
  compareLevelsVertically,
  compileBuildingAnatomy,
  compileLevelFootprint,
  extractCanonicalWallOpenings,
  resolveLowerWalledLevelsSummary,
} from '../anatomy'
import {
  compileLegalCavityGraph,
  findLegalWallRiserPier,
  routeInLegalCavities,
  type LegalCavityGraph,
} from '../router'
import { evaluatePlacementCandidate, type DeclarativeRule } from '../rules'
import {
  createOrientedPrismY,
  orientedPrismIntersectsAabb3,
  segmentIntersectsAabb3,
  type SceneNodeLike,
  type Vec2,
  type Vec3,
} from '../types'

function makeRectRoomNodes(opts?: { width?: number; depth?: number; height?: number }): Record<string, SceneNodeLike> {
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
  }
}

describe('Audit-Fix Round 3 Regressions (R3-BUG-01..11, R3-OPT-01..04, R3-CON-01..02)', () => {
  test('R3-OPT-02: segmentIntersectsAabb3 rejects NaN AABBs and createOrientedPrismY normalizes inverted bounds', () => {
    const nanBox = { minX: Number.NaN, maxX: 1, minY: 0, maxY: 1, minZ: 0, maxZ: 1 }
    expect(segmentIntersectsAabb3([0, 0, 0], [0, 0, 0], nanBox)).toBe(false)
    expect(segmentIntersectsAabb3([0, 0, 0], [1, 1, 1], nanBox)).toBe(false)

    // Slightly inverted eroded box (<= 1e-6) must still be rejected
    const tinyInverted = { minX: 0.5 + 5e-7, maxX: 0.5, minY: 0, maxY: 1, minZ: 0, maxZ: 1 }
    expect(segmentIntersectsAabb3([0.5, 0.5, 0.5], [0.5, 0.5, 0.5], tinyInverted)).toBe(false)

    // Inverted prism extents are normalized so half-extents stay non-negative
    const prism = createOrientedPrismY({
      centerX: 2,
      centerZ: 2,
      cos: 1,
      sin: 0,
      lxMin: 1,
      lxMax: -1,
      lzMin: 0.5,
      lzMax: -0.5,
      yMin: 3,
      yMax: 1,
    })
    expect(prism.lxMin).toBe(-1)
    expect(prism.lxMax).toBe(1)
    expect(prism.lzMin).toBe(-0.5)
    expect(prism.lzMax).toBe(0.5)
    expect(prism.yMin).toBe(1)
    expect(prism.yMax).toBe(3)
    expect(
      orientedPrismIntersectsAabb3(prism, {
        minX: 1.5,
        maxX: 2.5,
        minY: 1.5,
        maxY: 2.5,
        minZ: 1.8,
        maxZ: 2.2,
      }),
    ).toBe(true)
  })

  test('R3-BUG-09, R3-BUG-11, R3-CON-01: compareLevelsVertically overflow safety, belongsToLevel cycles/non-levels, and X-Ray lower summary', () => {
    // R3-BUG-09: Extreme finite floats never overflow to NaN and large integers retain precision
    const hugeA: SceneNodeLike = { id: 'ha', type: 'level', level: 1e305 }
    const hugeB: SceneNodeLike = { id: 'hb', type: 'level', level: 1e305 }
    const hugeC: SceneNodeLike = { id: 'hc', type: 'level', level: 2e305 }
    expect(compareLevelsVertically(hugeA, hugeB)).toBe(0)
    expect(Number.isNaN(compareLevelsVertically(hugeA, hugeB))).toBe(false)
    expect(compareLevelsVertically(hugeA, hugeC)).toBeLessThan(0)
    expect(compareLevelsVertically(hugeC, hugeA)).toBeGreaterThan(0)

    const tsA: SceneNodeLike = { id: 'ta', type: 'level', index: 1_700_000_000_001 }
    const tsB: SceneNodeLike = { id: 'tb', type: 'level', index: 1_700_000_000_002 }
    expect(compareLevelsVertically(tsA, tsB)).toBeLessThan(0)

    // R3-BUG-11: Self-parented node and non-level zone ancestors must NOT match as levels
    const lvl0: SceneNodeLike = { id: 'l0', type: 'level', level: 0 }
    const room1: SceneNodeLike = { id: 'room-1', type: 'zone', parentId: 'l0' }
    const wallInRoom: SceneNodeLike = { id: 'w1', type: 'wall', parentId: 'room-1' }
    const selfCyc: SceneNodeLike = { id: 'w-self', type: 'wall', parentId: 'w-self' }
    const dangling: SceneNodeLike = { id: 'w-dang', type: 'wall', parentId: 'virtual-lvl' }
    const nodes: Record<string, SceneNodeLike> = {
      l0: lvl0,
      'room-1': room1,
      w1: wallInRoom,
      'w-self': selfCyc,
      'w-dang': dangling,
    }
    expect(belongsToLevel(nodes, selfCyc, 'w-self')).toBe(false)
    expect(belongsToLevel(nodes, wallInRoom, 'room-1')).toBe(false)
    expect(belongsToLevel(nodes, wallInRoom, 'l0')).toBe(true)
    expect(belongsToLevel(nodes, dangling, 'virtual-lvl')).toBe(true)

    // R3-CON-01: resolveLowerWalledLevelsSummary uses Framing X-Ray hidden full-height wall fallback
    const xrayNodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0 },
      l1: { id: 'l1', type: 'level', level: 1 },
      wPony: { id: 'wPony', type: 'wall', parentId: 'l0', height: 1.0, visible: true },
      wHiddenMain: { id: 'wHiddenMain', type: 'wall', parentId: 'l0', height: 3.4, visible: false },
      wUpper: { id: 'wUpper', type: 'wall', parentId: 'l1', height: 2.7, visible: true },
    }
    const summary = resolveLowerWalledLevelsSummary(xrayNodes, 'l1')
    expect(summary.lowerLevelIds).toEqual(['l0'])
    expect(summary.cumulativeBelowHeightM).toBeCloseTo(3.4, 5)
  })

  test('R3-OPT-04: framedSillYM never exceeds headYM on very short curb walls (< 0.08 m)', () => {
    const nodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0 },
      wCurb: { id: 'wCurb', type: 'wall', parentId: 'l0', start: [0, 0], end: [4, 0], height: 0.06 },
      winLow: {
        id: 'winLow',
        type: 'window',
        parentId: 'wCurb',
        position: [2, 0.03, 0],
        width: 1.0,
        height: 0.06,
        sillHeight: 0,
      },
    }
    const openings = extractCanonicalWallOpenings(nodes, nodes.wCurb!, { wallHeightM: 0.06 })
    expect(openings.length).toBe(1)
    expect(openings[0]!.headYM).toBeCloseTo(0.06, 5)
    expect(openings[0]!.framedSillYM).toBeLessThanOrEqual(openings[0]!.headYM)
  })

  test('R3-BUG-01, R3-BUG-02, R3-OPT-02: footprint blocks outdoor L-bend elbows, grazing exterior segments, and NaN clampPointInset', () => {
    // R3-BUG-02: Grazing exterior segment does not clip as [[0, 1]]
    const sq: Vec2[] = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ]
    expect(clipSegmentToPolygon2D([-10, -0.00006], [14, -0.00004], sq)).toEqual([])
    // True boundary edge segment still clips cleanly
    expect(clipSegmentToPolygon2D([0, 0], [4, 0], sq)).toEqual([[0, 1]])

    // R3-BUG-01: Outdoor middle elbow on indoor-to-indoor polyline must be flagged
    // (In room-first, default wallToleranceM is 0.45 m, so x = 10.65 sits 0.20 m outside the
    // envelope — previously bypassed because skipExteriorEndpointMarginM = 0.35 applied to middle elbows)
    const nodes = makeRectRoomNodes({ width: 10, depth: 8 })
    const fp = compileLevelFootprint(nodes, 'l0')
    expect(
      fp.pathCrossesOutdoorVoid(
        [
          [9.9, 1.5, 2],
          [10.65, 1.5, 2],
          [10.65, 1.5, 2.2],
          [9.9, 1.5, 2.2],
        ],
        { precedence: 'room-first' },
      ),
    ).toBe(true)

    // Short 0.60 m segment protruding 0.55 m outside wall exceeds 0.35 m skipMargin
    expect(
      fp.isSegmentInside([9.95, 1.5, 2], [10.55, 1.5, 2], {
        precedence: 'room-first',
        wallToleranceM: 0,
        skipExteriorEndpointMarginM: 0.35,
      }),
    ).toBe(false)

    // Short < 0.25 m segment protruding 0.20 m outside wall exceeds explicit 0.05 m skipMargin
    expect(
      fp.isSegmentInside([10.0, 1.5, 2], [10.2, 1.5, 2], {
        precedence: 'room-first',
        wallToleranceM: 0,
        skipExteriorEndpointMarginM: 0.05,
      }),
    ).toBe(false)

    // Valid terminal stub within 0.35 m remains allowed
    expect(
      fp.pathCrossesOutdoorVoid(
        [
          [8, 1.5, 2],
          [10.65, 1.5, 2],
        ],
        { precedence: 'room-first' },
      ),
    ).toBe(false)

    // R3-OPT-02: clampPointInset returns finite coords for NaN inputs
    const clampedNaN = fp.clampPointInset(Number.NaN, 2, Number.NaN)
    expect(Number.isFinite(clampedNaN[0])).toBe(true)
    expect(Number.isFinite(clampedNaN[1])).toBe(true)
    const clampedBadInset = fp.clampPointInset(12, 4, Number.NaN)
    expect(Number.isFinite(clampedBadInset[0])).toBe(true)
    expect(fp.isPointInside(clampedBadInset[0], clampedBadInset[1], { precedence: 'wall-first', wallToleranceM: 0 })).toBe(true)
  })

  test('R3-BUG-10: TradeOccupancyGrid.reserveBox derives AABB broadphase from params.prism.aabb', () => {
    const grid = new TradeOccupancyGrid()
    const prism = createOrientedPrismY({
      centerX: 5,
      centerZ: 5,
      cos: 1,
      sin: 0,
      lxMin: -1,
      lxMax: 1,
      lzMin: -1,
      lzMax: 1,
      yMin: 0,
      yMax: 2,
    })
    // Deliberately pass a mismatched/shrunk aabb alongside prism
    grid.reserveBox({
      id: 'eq-mismatched',
      trade: 'structural',
      kind: 'structural-column',
      aabb: { minX: 99, maxX: 100, minY: 0, maxY: 1, minZ: 99, maxZ: 100 },
      prism,
      clearanceM: 0,
    })
    const hits = grid.segmentClashes([4.5, 1, 5], [5.5, 1, 5], {
      halfXZ: 0.05,
      halfY: 0.05,
      extraClearanceM: 0,
    })
    expect(hits.length).toBe(1)
    expect(hits[0]!.id).toBe('eq-mismatched')
  })

  test('R3-BUG-07, R3-BUG-08, R3-OPT-02: cavity-graph clamps positive subFloorElevationM, keeps dy=0 transitions orthogonal, and guards NaN riser pier queries', () => {
    const nodes = makeRectRoomNodes({ width: 10, depth: 8, height: 2.7 })
    const anatomy = compileBuildingAnatomy(nodes)

    // R3-BUG-07: Positive subFloorElevationM is clamped strictly below floor clearance
    const graphPosSub = compileLegalCavityGraph(anatomy, 'l0', {
      subFloorElevationM: 1.5,
      halfY: 0.08,
    })
    expect(graphPosSub.subFloorY).not.toBeNull()
    expect(graphPosSub.subFloorY!).toBeLessThanOrEqual(-0.08)
    for (const v of graphPosSub.vertices) {
      if (v.band === 'under-slab' || v.band === 'crawlspace') {
        expect(v.pos[1]).toBeLessThan(0)
        expect(v.pos[1]).toBeLessThanOrEqual((v.maxClearY ?? 0) + 1e-6)
      }
    }

    // R3-BUG-08: When topPlateY === ceilingPlenumY (dy <= 1e-3), preferOrthogonal transitions stay axis-aligned and non-vertical
    const graphFlat = compileLegalCavityGraph(anatomy, 'l0', {
      flatSoffitMarginM: 0.14, // matches TOP_PLATE_MARGIN_M = 0.14 so ceilingPlenumY === topPlateY
    })
    for (let u = 0; u < graphFlat.vertices.length; u++) {
      const a = graphFlat.vertices[u]!
      if (a.band !== 'top-plate') continue
      for (const e of graphFlat.adjacency[u]!) {
        const b = graphFlat.vertices[e.to]!
        if (b.band !== 'overhead-plenum') continue
        const dx = Math.abs(b.pos[0] - a.pos[0])
        const dy = Math.abs(b.pos[1] - a.pos[1])
        const dz = Math.abs(b.pos[2] - a.pos[2])
        if (dy <= 1e-3) {
          expect(e.isVerticalTransition).toBe(false)
          expect(dx <= 1e-3 || dz <= 1e-3).toBe(true)
        }
      }
    }

    // R3-OPT-02: findLegalWallRiserPier returns null for NaN arguments
    expect(findLegalWallRiserPier(graphPosSub, 'wN', Number.NaN, 0.2, 2.4)).toBeNull()
    expect(findLegalWallRiserPier(graphPosSub, 'wN', 2.0, Number.NaN, 2.4)).toBeNull()
    expect(findLegalWallRiserPier(graphPosSub, 'wN', 2.0, 0.2, Number.NaN)).toBeNull()
  })

  test('R3-BUG-03 & R3-BUG-04: finalizeRouteResult enforces minHorizontalElevationM across all modes and IPC 905.2 ceiling on non-descending-vent', () => {
    const nodes = makeRectRoomNodes({ width: 8, depth: 6, height: 2.7 })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    const emptyGraph: LegalCavityGraph = {
      levelId: 'l0',
      levelHeightM: 2.7,
      ceilingPlenumY: 2.54,
      atticY: null,
      subFloorY: -0.35,
      vertices: [],
      adjacency: [],
      wallRiserPiers: new Map(),
      bandsPresent: new Set(),
      minBaseWeight: 1,
    }

    // R3-BUG-03: orthogonal mode violating minHorizontalElevationM must return ok: false
    const lowOrth = routeInLegalCavities({
      anatomy,
      graph: emptyGraph,
      occupancy,
      request: {
        trade: 'plumbing',
        mode: 'orthogonal',
        from: [1, 0.3, 1],
        to: [6, 0.3, 1],
        allowedBands: ['under-sill'],
        minHorizontalElevationM: 1.2,
        halfXZ: 0.05,
        halfY: 0.05,
        clearanceM: 0.02,
      },
    })
    expect(lowOrth.ok).toBe(false)

    // R3-BUG-04: non-descending-vent with fromY > toY within 2 cm must return ok: false
    const descendingVent = routeInLegalCavities({
      anatomy,
      graph: emptyGraph,
      occupancy,
      request: {
        trade: 'plumbing',
        mode: 'non-descending-vent',
        from: [1, 2.515, 1],
        to: [5, 2.5, 1],
        allowedBands: ['top-plate'],
        halfXZ: 0.04,
        halfY: 0.04,
        clearanceM: 0.02,
      },
    })
    expect(descendingVent.ok).toBe(false)
  })

  test('R3-BUG-05, R3-BUG-06, R3-OPT-01, R3-CON-02: alternate L-splice directions, exterior directShortcut, admissible A* minBaseWeight, and rounded dedupe', () => {
    const nodes = makeRectRoomNodes({ width: 12, depth: 10, height: 2.8 })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    // R3-BUG-05: Single +X corridor [2, 2.6, 2] -> [8, 2.6, 2]; from [1, 2.6, 1] needs +Z then +X L-splice (90 deg total)
    const corridorGraph: LegalCavityGraph = {
      levelId: 'l0',
      levelHeightM: 2.8,
      ceilingPlenumY: 2.6,
      atticY: null,
      subFloorY: -0.35,
      vertices: [
        { id: 0, pos: [2, 2.6, 2], band: 'overhead-plenum' },
        { id: 1, pos: [8, 2.6, 2], band: 'overhead-plenum' },
      ],
      adjacency: [
        [{ to: 1, lengthM: 6, horizontalLengthM: 6, band: 'overhead-plenum', isWallEdge: false, isVerticalTransition: false, baseCostWeight: 1 }],
        [{ to: 0, lengthM: 6, horizontalLengthM: 6, band: 'overhead-plenum', isWallEdge: false, isVerticalTransition: false, baseCostWeight: 1 }],
      ],
      wallRiserPiers: new Map(),
      bandsPresent: new Set(['overhead-plenum']),
      minBaseWeight: 1,
    }
    const tightBend = routeInLegalCavities({
      anatomy,
      graph: corridorGraph,
      occupancy,
      request: {
        trade: 'hvac',
        mode: 'orthogonal',
        from: [1, 2.6, 1],
        to: [8, 2.6, 2],
        allowedBands: ['overhead-plenum'],
        maxBendDegrees: 95,
        halfXZ: 0.1,
        halfY: 0.1,
        clearanceM: 0.02,
      },
    })
    expect(tightBend.ok).toBe(true)
    expect(tightBend.bendDegrees).toBeCloseTo(90, 1)

    // R3-BUG-06: Direct same-cavity stub-out within 0.35 m exterior margin succeeds cleanly
    const emptySubGraph: LegalCavityGraph = {
      ...corridorGraph,
      vertices: [],
      adjacency: [],
      bandsPresent: new Set(['under-slab']),
    }
    const extStub = routeInLegalCavities({
      anatomy,
      graph: emptySubGraph,
      occupancy,
      request: {
        trade: 'plumbing',
        mode: 'orthogonal',
        from: [2, -0.35, 2],
        to: [2, -0.35, -0.2],
        allowedBands: ['under-slab'],
        halfXZ: 0.05,
        halfY: 0.05,
        clearanceM: 0.02,
      },
    })
    expect(extStub.ok).toBe(true)
    expect(extStub.outdoorVoidViolation).toBe(false)

    // R3-OPT-01: High graph.minBaseWeight (> 1.0) does not break A* admissibility vs goal splice (weight 1.0)
    const highWeightGraph: LegalCavityGraph = {
      levelId: 'l0',
      levelHeightM: 2.8,
      ceilingPlenumY: 2.6,
      atticY: null,
      subFloorY: -0.35,
      vertices: [
        { id: 0, pos: [1, 2.6, 1], band: 'overhead-plenum' },
        { id: 1, pos: [2, 2.6, 1], band: 'overhead-plenum' },
        { id: 2, pos: [10, 2.6, 1], band: 'overhead-plenum' },
      ],
      adjacency: [
        [
          { to: 1, lengthM: 1, horizontalLengthM: 1, band: 'overhead-plenum', isWallEdge: false, isVerticalTransition: false, baseCostWeight: 2 },
          { to: 2, lengthM: 12, horizontalLengthM: 12, band: 'overhead-plenum', isWallEdge: false, isVerticalTransition: false, baseCostWeight: 1.25 },
        ],
        [{ to: 0, lengthM: 1, horizontalLengthM: 1, band: 'overhead-plenum', isWallEdge: false, isVerticalTransition: false, baseCostWeight: 2 }],
        [{ to: 0, lengthM: 12, horizontalLengthM: 12, band: 'overhead-plenum', isWallEdge: false, isVerticalTransition: false, baseCostWeight: 1.25 }],
      ],
      wallRiserPiers: new Map(),
      bandsPresent: new Set(['overhead-plenum']),
      minBaseWeight: 1.25,
    }
    const admissible = routeInLegalCavities({
      anatomy,
      graph: highWeightGraph,
      occupancy,
      request: {
        trade: 'hvac',
        mode: 'orthogonal',
        from: [1, 2.6, 1],
        to: [10, 2.6, 1],
        allowedBands: ['overhead-plenum'],
        halfXZ: 0.05,
        halfY: 0.05,
        clearanceM: 0.02,
      },
    })
    expect(admissible.ok).toBe(true)
    expect(admissible.lengthM).toBeCloseTo(9, 2)

    // R3-CON-02: Post-shaping roundVec3 never leaves consecutive identical points in multi-segment paths
    const nearDupGraph: LegalCavityGraph = {
      ...corridorGraph,
      vertices: [
        { id: 0, pos: [0.99997, 2.59997, 1.99997], band: 'overhead-plenum' },
        { id: 1, pos: [5, 2.6, 2], band: 'overhead-plenum' },
      ],
      adjacency: [
        [{ to: 1, lengthM: 4, horizontalLengthM: 4, band: 'overhead-plenum', isWallEdge: false, isVerticalTransition: false, baseCostWeight: 1 }],
        [{ to: 0, lengthM: 4, horizontalLengthM: 4, band: 'overhead-plenum', isWallEdge: false, isVerticalTransition: false, baseCostWeight: 1 }],
      ],
    }
    const deduped = routeInLegalCavities({
      anatomy,
      graph: nearDupGraph,
      occupancy,
      request: {
        trade: 'electrical',
        mode: 'euclidean-cavity',
        from: [1.00004, 2.60004, 2.00004],
        to: [5, 2.6, 2],
        allowedBands: ['overhead-plenum'],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.01,
      },
    })
    for (let i = 1; i < deduped.path.length; i++) {
      const a: Vec3 = deduped.path[i - 1]!
      const b: Vec3 = deduped.path[i]!
      expect(a[0] === b[0] && a[1] === b[1] && a[2] === b[2]).toBe(false)
    }
  })

  test('R3-OPT-03: Layer 3 evaluator fails closed on explicitly provided non-finite candidate measurements', () => {
    const rules: DeclarativeRule[] = [
      {
        id: 'fk-1',
        trade: 'electrical',
        codeRef: 'NEC 406.9(C)',
        severity: 'error',
        category: 'keepout',
        title: 'Tub keepout',
        suggestedFix: 'Move receptacle',
        kind: 'fixture-keepout',
        params: { targetRoles: ['receptacle'], fixtureKinds: ['bathtub'], minHorizontalM: 0.914 },
      },
      {
        id: 'eb-1',
        trade: 'electrical',
        codeRef: 'NEC 240.24(A)',
        severity: 'error',
        category: 'elevation',
        title: 'Max handle height',
        suggestedFix: 'Lower panel',
        kind: 'elevation-band',
        params: { targetKinds: ['panel'], maxHandleHeightM: 2.0 },
      },
      {
        id: 'ws-1',
        trade: 'electrical',
        codeRef: 'NEC 110.26(A)',
        severity: 'error',
        category: 'working-space',
        title: 'Working space',
        suggestedFix: 'Clear panel front',
        kind: 'working-space',
        params: { targetKinds: ['panel'], widthM: 0.762, depthM: 0.914, heightM: 1.981 },
      },
      {
        id: 'rc-1',
        trade: 'plumbing',
        codeRef: 'IPC 704.1',
        severity: 'error',
        category: 'routing',
        title: 'Drain routing',
        suggestedFix: 'Fix slope/bends',
        kind: 'routing-constraint',
        params: {
          targetSystems: ['dwv'],
          maxBendDegrees: 360,
          minSlopeInPerFt: 0.25,
          maxEffectiveLengthFt: 50,
          maxLengthFtWithoutCleanout: 100,
          minNominalSizeIn: 2,
        },
      },
      {
        id: 'wcf-1',
        trade: 'plumbing',
        codeRef: 'IPC 307',
        severity: 'error',
        category: 'cavity',
        title: 'Wall cavity fit',
        suggestedFix: 'Use 2x6 wall',
        kind: 'wall-cavity-fit',
        params: { minPipeNominalIn: 3, minWallThicknessM: 0.14, max2x4WallThicknessM: 0.11 },
      },
      {
        id: 'wst-1',
        trade: 'structural',
        codeRef: 'IRC R502.6',
        severity: 'error',
        category: 'structural',
        title: 'Bearing & wind',
        suggestedFix: 'Increase bearing',
        kind: 'wind-seismic-threshold',
        params: {
          roofTieWindMph: 110,
          strapWindMph: 120,
          heavyStrapWindMph: 130,
          holdDownWindMph: 120,
          highSeismicCategories: ['D'],
          sillBoltSeismicCategories: ['D'],
          minFootingWidthIn: 12,
          minBearingToleranceIn: 0.05,
          minBearingLengthIn: 1.5,
        },
      },
    ]

    expect(
      evaluatePlacementCandidate(rules, {
        kind: 'receptacle',
        role: 'receptacle',
        pos: [1, 1.0, 1],
        nearFixtures: [{ kind: 'bathtub', horizontalDistM: Number.NaN }],
      }).legal,
    ).toBe(false)

    expect(
      evaluatePlacementCandidate(rules, {
        kind: 'panel',
        pos: [1, 1.0, 1],
        handleHeightM: Number.POSITIVE_INFINITY,
      }).legal,
    ).toBe(false)

    expect(
      evaluatePlacementCandidate(rules, {
        kind: 'panel',
        pos: [1, 1.0, 1],
        workingSpaceWidthM: Number.NaN,
      }).legal,
    ).toBe(false)

    expect(
      evaluatePlacementCandidate(rules, {
        kind: 'pipe',
        system: 'dwv',
        pos: [1, 0, 1],
        bendDegrees: Number.POSITIVE_INFINITY,
        slopeInPerFt: Number.NaN,
      }).legal,
    ).toBe(false)

    expect(
      evaluatePlacementCandidate(rules, {
        kind: 'pipe',
        pos: [1, 0, 1],
        nominalSizeIn: Number.NaN,
        wallThicknessM: 0.15,
      }).legal,
    ).toBe(false)

    expect(
      evaluatePlacementCandidate(rules, {
        kind: 'beam',
        pos: [1, 2.5, 1],
        bearingIn: Number.NaN,
        designWindMph: Number.POSITIVE_INFINITY,
      }).legal,
    ).toBe(false)
  })
})
