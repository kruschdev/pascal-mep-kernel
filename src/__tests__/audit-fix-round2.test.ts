import { describe, expect, test } from 'bun:test'
import {
  TradeOccupancyGrid,
  classifyOpeningKind,
  clusterLevelFootprints,
  compareLevelsVertically,
  compileBuildingAnatomy,
  compileLevelFootprint,
  compileLevelRoofShell,
  extractBeamPrism,
  extractBoundedWallFaces,
  extractCanonicalRoofSegments,
  extractCanonicalWallOpenings,
  extractEquipmentPrisms,
  extractTradeOccupancyObstacles,
  isOutdoorOrUnwalledSlab,
  pointInPolygon2D,
  resolveLevelHeightM,
  resolveMepRunExtents,
} from '../anatomy/index'
import { compileLegalCavityGraph } from '../router/cavity-graph'
import { routeInLegalCavities } from '../router/shortest-path'
import type { CavityBand, CavityEdge, CavityVertex, LegalCavityGraph } from '../router/types'
import {
  evaluateDeclarativeRules,
  evaluatePlacementCandidate,
  validateRuleTable,
  type ElevationBandRule,
  type FixtureKeepoutRule,
  type OpeningKeepoutRule,
  type ProhibitedZoneRule,
  type WindSeismicThresholdRule,
} from '../rules/index'
import {
  type SceneNodeLike,
  type Vec2,
  type Vec3,
  countPathBendDegrees,
  countPathElbows,
  createOrientedPrismY,
  segmentIntersectsAabb3,
  segmentIntersectsOrientedPrismY,
} from '../types'

describe('Audit-Fix Round 2 Regressions (BUG-PMK-01..11, OPT-PMK-01..08, CON-PMK-01..06)', () => {
  test('BUG-PMK-01: compareLevelsVertically satisfies strict weak ordering (transitivity) across mixed fields', () => {
    const a: SceneNodeLike = { id: 'a', type: 'level', level: 0, elevation: 10 }
    const b: SceneNodeLike = { id: 'b', type: 'level', elevation: 5 }
    const c: SceneNodeLike = { id: 'c', type: 'level', level: 1, elevation: 0 }

    const items = [a, b, c]
    // Verify anti-symmetry and transitivity for all 27 triples
    for (const x of items) {
      expect(compareLevelsVertically(x, x)).toBe(0)
      for (const y of items) {
        const cxy = compareLevelsVertically(x, y)
        const cyx = compareLevelsVertically(y, x)
        expect(Math.sign(cxy) + Math.sign(cyx)).toBe(0)
        for (const z of items) {
          const cyz = compareLevelsVertically(y, z)
          const cxz = compareLevelsVertically(x, z)
          if (cxy < 0 && cyz < 0) expect(cxz).toBeLessThan(0)
          if (cxy > 0 && cyz > 0) expect(cxz).toBeGreaterThan(0)
        }
      }
    }

    // All 6 permutations must sort to the exact same canonical order
    const perms = [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ]
    const expected = ['a', 'c', 'b']
    for (const p of perms) {
      expect([...p].sort(compareLevelsVertically).map((n) => n.id)).toEqual(expected)
    }
  })

  test('BUG-PMK-02: segmentIntersectsAabb3 rejects inverted eroded boxes and createOrientedPrismY normalizes (cos, sin)', () => {
    const thinBox = { minX: 0, minY: 0, minZ: 0, maxX: 0.1, maxY: 2, maxZ: 0.1 }
    // Negative margin -0.2 erodes minX=0.2 > maxX=-0.1; must NEVER flip slab and phantom-hit
    expect(segmentIntersectsAabb3([-1, 1, 0.05], [1, 1, 0.05], thinBox, -0.2)).toBe(false)
    expect(segmentIntersectsAabb3([0.05, 1, 0.05], [0.05, 1.5, 0.05], thinBox, -0.2)).toBe(false)

    // Non-unit (cos, sin) = (2, 2) must normalize to (sqrt(1/2), sqrt(1/2))
    const prism = createOrientedPrismY({
      centerX: 0,
      centerZ: 0,
      cos: 2,
      sin: 2,
      lxMin: -0.5,
      lxMax: 0.5,
      lzMin: -0.5,
      lzMax: 0.5,
      yMin: 0,
      yMax: 2,
    })
    expect(Math.hypot(prism.cos, prism.sin)).toBeCloseTo(1, 9)
    expect(segmentIntersectsOrientedPrismY([0, 1, 0], [0, 1.5, 0], prism)).toBe(true)
    expect(segmentIntersectsOrientedPrismY([1.5, 1, 0], [1.5, 1.5, 0], prism)).toBe(false)

    // Degenerate (0, 0) rotation falls back safely to identity (1, 0)
    const fallbackPrism = createOrientedPrismY({
      centerX: 0,
      centerZ: 0,
      cos: 0,
      sin: 0,
      lxMin: -0.5,
      lxMax: 0.5,
      lzMin: -0.5,
      lzMax: 0.5,
      yMin: 0,
      yMax: 2,
    })
    expect(fallbackPrism.cos).toBe(1)
    expect(fallbackPrism.sin).toBe(0)
  })

  test('CON-PMK-01: countPathBendDegrees and countPathElbows share 1e-4 degenerate segment threshold', () => {
    // 5e-5 m micro-jog (0.05 mm) must be ignored by BOTH functions
    const microJog: Vec3[] = [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 5e-5],
      [2, 0, 5e-5],
    ]
    expect(countPathElbows(microJog)).toEqual({ elbows90: 0, elbows45: 0 })
    expect(countPathBendDegrees(microJog)).toBe(0)
  })

  test('OPT-PMK-01 & CON-PMK-05: resolveLevelHeightM Framing X-Ray hidden-wall fallback + deterministic null-level max + anatomy options', () => {
    // Structural Framing X-Ray: drywall hidden (wall.visible = false), level omits explicit height
    const xrayNodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0 },
      wExt: {
        id: 'wExt',
        type: 'wall',
        parentId: 'l0',
        start: [0, 0],
        end: [8, 0],
        height: 2.8,
        visible: false,
      },
      door1: {
        id: 'door1',
        type: 'door',
        parentId: 'wExt',
        position: [4, 0, 0],
        width: 0.9,
        height: 2.1,
        visible: false,
      },
    }
    expect(resolveLevelHeightM(xrayNodes, 'l0')).toBeCloseTo(2.8, 6)

    // Explicit level.height still takes precedence over hidden walls when includeHiddenWalls is false
    const explicitLevelNodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, height: 2.9 },
      wHid: { id: 'wHid', type: 'wall', parentId: 'l0', start: [0, 0], end: [6, 0], height: 3.5, visible: false },
    }
    expect(resolveLevelHeightM(explicitLevelNodes, 'l0')).toBeCloseTo(2.9, 6)
    expect(resolveLevelHeightM(explicitLevelNodes, 'l0', { includeHiddenWalls: true })).toBeCloseTo(3.5, 6)

    // Unscoped levelId === null deterministically picks max level.height regardless of insertion order
    const multiA: Record<string, SceneNodeLike> = {
      lLow: { id: 'lLow', type: 'level', level: 0, height: 2.4 },
      lHigh: { id: 'lHigh', type: 'level', level: 1, height: 3.6 },
    }
    const multiB: Record<string, SceneNodeLike> = {
      lHigh: { id: 'lHigh', type: 'level', level: 1, height: 3.6 },
      lLow: { id: 'lLow', type: 'level', level: 0, height: 2.4 },
    }
    expect(resolveLevelHeightM(multiA, null)).toBe(3.6)
    expect(resolveLevelHeightM(multiB, null)).toBe(3.6)

    // BuildingAnatomy.getOpeningPrisms & getFootprint forward includeHidden
    const anatomy = compileBuildingAnatomy(xrayNodes)
    expect(anatomy.getOpeningPrisms('l0')).toHaveLength(0)
    expect(anatomy.getOpeningPrisms('l0', { includeHidden: true })).toHaveLength(1)
    expect(anatomy.getFootprint('l0').bounds).toBeNull()
    expect(anatomy.getFootprint('l0', { includeHidden: true }).bounds).not.toBeNull()
  })

  test('BUG-PMK-03 & BUG-PMK-04: roof adoption respects includeHidden and syntheticGableY bounds ridge axis', () => {
    const nodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
      l1: { id: 'l1', type: 'level', level: 1, height: 2.7 },
      w0: { id: 'w0', type: 'wall', parentId: 'l0', start: [0, 0], end: [8, 0], height: 2.7 },
      w1: { id: 'w1', type: 'wall', parentId: 'l1', start: [0, 0], end: [8, 0], height: 2.7, visible: false },
      r1: {
        id: 'r1',
        type: 'roof-segment',
        parentId: 'l1',
        position: [4, 0, 3],
        width: 8,
        depth: 6,
        roofType: 'gable',
        pitch: 26.57,
      },
    }
    // With includeHidden: true, l1 IS walled so l0 must NOT adopt l1's roof segment
    const l0SegsHidden = extractCanonicalRoofSegments(nodes, 'l0', 2.7, { includeHidden: true })
    expect(l0SegsHidden).toHaveLength(0)

    // syntheticGableY must return baseEaveY outside fallbackBounds along the ridge axis
    const gableNodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
      wN: { id: 'wN', type: 'wall', parentId: 'l0', start: [0, 0], end: [10, 0], height: 2.7 },
      wE: { id: 'wE', type: 'wall', parentId: 'l0', start: [10, 0], end: [10, 6], height: 2.7 },
      wS: { id: 'wS', type: 'wall', parentId: 'l0', start: [10, 6], end: [0, 6], height: 2.7 },
      wW: { id: 'wW', type: 'wall', parentId: 'l0', start: [0, 6], end: [0, 0], height: 2.7 },
    }
    const shell = compileLevelRoofShell(gableNodes, 'l0', 2.7)
    expect(shell.roofEnvelopeY(5, 3)).toBeGreaterThan(2.7)
    expect(shell.roofEnvelopeY(1000, 3)).toBeCloseTo(2.7, 6)
    expect(shell.roofEnvelopeY(-50, 3)).toBeCloseTo(2.7, 6)
  })

  test('BUG-PMK-05, BUG-PMK-06, OPT-PMK-02, OPT-PMK-03, CON-PMK-04: footprint geometry & enclosure hardening', () => {
    // BUG-PMK-06a: near-horizontal edge with zj - zi === -1e-18 must not divide by zero
    const nearHorizPoly: Vec2[] = [
      [0, 1e-18],
      [10, 0],
      [10, 10],
      [0, 10],
    ]
    expect(pointInPolygon2D(100, 0, nearHorizPoly)).toBe(false)
    expect(pointInPolygon2D(5, 5, nearHorizPoly)).toBe(true)

    // BUG-PMK-06b: isOutdoorOrUnwalledSlab safely handles NaN / malformed vertices without throwing or NaN
    const badSlab: SceneNodeLike = {
      id: 's-bad',
      type: 'slab',
      polygon: [
        [0, 0],
        [4, 0],
        [Number.NaN, 4],
        null as unknown as Vec2,
      ],
    }
    expect(isOutdoorOrUnwalledSlab(badSlab, [])).toBe(true)

    // BUG-PMK-05: exterior short segments (< 0.25m and <= 2*skipMargin) are NOT blindly approved
    const houseNodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
      wN: { id: 'wN', type: 'wall', parentId: 'l0', start: [0, 0], end: [10, 0], height: 2.7 },
      wE: { id: 'wE', type: 'wall', parentId: 'l0', start: [10, 0], end: [10, 8], height: 2.7 },
      wS: { id: 'wS', type: 'wall', parentId: 'l0', start: [10, 8], end: [0, 8], height: 2.7 },
      wW: { id: 'wW', type: 'wall', parentId: 'l0', start: [0, 8], end: [0, 0], height: 2.7 },
      pool: {
        id: 'pool',
        type: 'zone',
        parentId: 'l0',
        name: 'Swimming Pool',
        polygon: [
          [12, 0],
          [20, 0],
          [20, 8],
          [12, 8],
        ],
      },
    }
    const fp = compileLevelFootprint(houseNodes, 'l0')
    expect(fp.isSegmentInside([14, 1, 4], [14.2, 1, 4], { precedence: 'room-first', skipExteriorEndpointMarginM: 0.35 })).toBe(false)
    expect(fp.isSegmentInside([14, 1, 4], [14.6, 1, 4], { precedence: 'room-first', skipExteriorEndpointMarginM: 0.35 })).toBe(false)
    expect(
      fp.pathCrossesOutdoorVoid(
        [
          [14, 1, 4],
          [14.2, 1, 4],
          [14.4, 1, 4],
        ],
        { precedence: 'room-first' },
      ),
    ).toBe(true)

    // OPT-PMK-02: 0.22 m T-junction gap (<= JUNCTION_SNAP 0.25 m) merges cleanly into closed faces
    const tWalls = compileBuildingAnatomy({
      l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
      w1: { id: 'w1', type: 'wall', parentId: 'l0', start: [0, 0], end: [10, 0], height: 2.7 },
      w2: { id: 'w2', type: 'wall', parentId: 'l0', start: [10, 0], end: [10, 6], height: 2.7 },
      w3: { id: 'w3', type: 'wall', parentId: 'l0', start: [10, 6], end: [0, 6], height: 2.7 },
      w4: { id: 'w4', type: 'wall', parentId: 'l0', start: [0, 6], end: [0, 0], height: 2.7 },
      wMid: { id: 'wMid', type: 'wall', parentId: 'l0', start: [5, 0.22], end: [5, 5.78], height: 2.7 },
    }).getWalls('l0')
    const { faces } = extractBoundedWallFaces(tWalls)
    expect(faces.length).toBe(2)

    // CON-PMK-04: clusterLevelFootprints fallback preserves wall elevation instead of hardcoding 0
    const elevNodes: Record<string, SceneNodeLike> = {
      l1: { id: 'l1', type: 'level', level: 1, height: 2.7 },
      wA: { id: 'wA', type: 'wall', parentId: 'l1', start: [0, 0], end: [4, 0], height: 2.7, elevation: 3.1 },
      wB: { id: 'wB', type: 'wall', parentId: 'l1', start: [0, 3], end: [4, 3], height: 2.7, elevation: 3.1 },
    }
    const clusters = clusterLevelFootprints(elevNodes, 'l1')
    expect(clusters).toHaveLength(1)
    expect(clusters[0]!.baseElevationM).toBeCloseTo(3.1, 6)
  })

  test('BUG-PMK-07: openings regex matches snake_case, clamps width <= wallLenM, preserves 0.01m storefront sill & shallow wall headYM', () => {
    expect(classifyOpeningKind({ id: 'd1', type: 'item', asset: { id: 'french_door_01' } })).toBe('door')
    expect(classifyOpeningKind({ id: 'w1', type: 'item', asset: { id: 'casement_window_01' } })).toBe('window')
    expect(classifyOpeningKind({ id: 'x1', type: 'item', name: 'outdoor bench' })).toBeNull()

    const shortWallNodes: Record<string, SceneNodeLike> = {
      wShort: { id: 'wShort', type: 'wall', start: [0, 0], end: [0.15, 0], height: 2.7 },
      winShort: { id: 'winShort', type: 'window', parentId: 'wShort', position: [0.075, 1.2, 0], width: 0.9, height: 1.0 },
      wStore: { id: 'wStore', type: 'wall', start: [0, 0], end: [4, 0], height: 2.7 },
      glassItem: {
        id: 'glassItem',
        type: 'item',
        parentId: 'wStore',
        category: 'window',
        position: [2, 0.01, 0],
        width: 1.8,
        height: 2.5,
      },
      wCurb: { id: 'wCurb', type: 'wall', start: [0, 0], end: [4, 0], height: 0.08 },
      curbDoor: { id: 'curbDoor', type: 'door', parentId: 'wCurb', position: [2, 0, 0], width: 0.9, height: 0.5 },
    }
    const shortOps = extractCanonicalWallOpenings(shortWallNodes, shortWallNodes.wShort!)
    expect(shortOps).toHaveLength(1)
    expect(shortOps[0]!.widthM).toBeLessThanOrEqual(0.15 + 1e-6)

    const storeOps = extractCanonicalWallOpenings(shortWallNodes, shortWallNodes.wStore!)
    expect(storeOps).toHaveLength(1)
    expect(storeOps[0]!.rawSillYM).toBeCloseTo(0.01, 6)

    const curbOps = extractCanonicalWallOpenings(shortWallNodes, shortWallNodes.wCurb!, { wallHeightM: 0.08 })
    expect(curbOps).toHaveLength(1)
    expect(curbOps[0]!.headYM).toBeLessThanOrEqual(0.08 + 1e-6)
  })

  test('OPT-PMK-04 & CON-PMK-02: sloped 3D segment subdivision, decimal nominal inches, end3D beam fallback, and fitting/conduit labels', () => {
    // Decimal nominal inches match canonical table
    expect(resolveMepRunExtents({ id: 'c1', type: 'electrical:conduit-run', tradeSize: 0.75 })).toEqual(
      resolveMepRunExtents({ id: 'c2', type: 'electrical:conduit-run', tradeSize: '3/4' }),
    )
    expect(resolveMepRunExtents({ id: 'p1', type: 'plumbing:pipe-run', nominalSize: '2.0' })).toEqual(
      resolveMepRunExtents({ id: 'p2', type: 'plumbing:pipe-run', nominalSize: '2' }),
    )

    // Steeply sloped 3D run subdivides so perpendicular duct well above low end has ZERO phantom clash
    const grid = new TradeOccupancyGrid()
    grid.reserveRun({
      runId: 'sloped-pipe',
      trade: 'plumbing',
      path: [
        [0, 0.2, 0],
        [4, 2.6, 0],
      ],
      halfXZ: 0.05,
      halfY: 0.05,
      clearanceM: 0.03,
    })
    expect(grid.obstacles.length).toBeGreaterThan(1)
    // Duct passing at x=0.4, y=2.2 (1.8m above the sloped pipe at x=0.4 where pipe y=0.44) must NOT clash
    expect(
      grid.segmentClashes([0.4, 2.2, -1], [0.4, 2.2, 1], { halfXZ: 0.1, halfY: 0.1 }),
    ).toHaveLength(0)
    // Duct hitting the actual sloped pipe at midpoint (x=2, y=1.4) MUST clash
    expect(
      grid.segmentClashes([2, 1.4, -1], [2, 1.4, 1], { halfXZ: 0.1, halfY: 0.1 }).length,
    ).toBeGreaterThan(0)

    // Symmetric end3D fallback in extractBeamPrism
    const beamPrism = extractBeamPrism({
      id: 'b-mixed',
      type: 'structural:beam',
      start: [0, 0],
      end: [4, 2.1, 0],
      depthIn: 8,
    })
    expect(beamPrism).not.toBeNull()
    expect((beamPrism!.yMin + beamPrism!.yMax) / 2).toBeCloseTo(2.1, 5)

    // CON-PMK-02: pipe-fitting honors nominalSize and conduit label honors nominalSize
    const fittingObs = extractEquipmentPrisms({
      id: 'fit-4',
      type: 'pipe-fitting',
      position: [1, 1, 1],
      nominalSize: '4',
    })
    expect(fittingObs).toHaveLength(1)
    expect(fittingObs[0]!.aabb.maxX - fittingObs[0]!.aabb.minX).toBeGreaterThan(0.15)

    const conduitObs = extractTradeOccupancyObstacles(
      {
        c: {
          id: 'c',
          type: 'electrical:conduit-run',
          nominalSize: '2"',
          path: [
            [0, 1, 0],
            [2, 1, 0],
          ],
        },
      },
      null,
      { forTrade: 'structural' },
    )
    expect(conduitObs[0]!.label).toContain('2"')
  })

  test('BUG-PMK-08, OPT-PMK-05, CON-PMK-03: partial flat roof check, long-wall even subsampling, sub-floor maxClearY <= 0', () => {
    // Partial flat roof covering only [0..4] on a 10m wide room (raised at y=3.2 while unroofed baseEaveY=2.7)
    const partialFlatNodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
      wN: { id: 'wN', type: 'wall', parentId: 'l0', start: [0, 0], end: [10, 0], height: 2.7 },
      wE: { id: 'wE', type: 'wall', parentId: 'l0', start: [10, 0], end: [10, 6], height: 2.7 },
      wS: { id: 'wS', type: 'wall', parentId: 'l0', start: [10, 6], end: [0, 6], height: 2.7 },
      wW: { id: 'wW', type: 'wall', parentId: 'l0', start: [0, 6], end: [0, 0], height: 2.7 },
      rPartial: {
        id: 'rPartial',
        type: 'roof-segment',
        parentId: 'l0',
        position: [2, 3.2, 3],
        width: 4,
        depth: 6,
        roofType: 'flat',
        pitch: 0,
        overhang: 0,
      },
    }
    const anatomy = compileBuildingAnatomy(partialFlatNodes)
    const roofShell = anatomy.getRoofShell('l0')
    const graph = compileLegalCavityGraph(anatomy, 'l0', { halfY: 0.04, roofClearanceM: 0.14 })
    for (let u = 0; u < graph.vertices.length; u++) {
      const va = graph.vertices[u]!
      if (va.band === 'under-slab') {
        // CON-PMK-03: sub-floor maxClearY must be <= 0, never +levelH
        expect(va.maxClearY!).toBeLessThanOrEqual(0)
      }
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        expect(roofShell.isPathClearOfRoof([va.pos, graph.vertices[edge.to]!.pos], 0.04, 0.14)).toBe(true)
      }
    }

    // OPT-PMK-05: wall with 14 doors (> MAX_STATIONS_PER_WALL=24) evenly preserves stations near far end
    const longWallNodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
      wLong: { id: 'wLong', type: 'wall', parentId: 'l0', start: [0, 0], end: [30, 0], height: 2.7 },
    }
    for (let i = 0; i < 14; i++) {
      longWallNodes[`d${i}`] = {
        id: `d${i}`,
        type: 'door',
        parentId: 'wLong',
        position: [1 + i * 2, 0, 0],
        width: 0.8,
        height: 2.1,
      }
    }
    const longGraph = compileLegalCavityGraph(compileBuildingAnatomy(longWallNodes), 'l0')
    const wLongVerts = longGraph.vertices.filter((v) => v.wallId === 'wLong' && v.band === 'top-plate')
    // Must have stations spread well past 20m (not truncated at ~11m)
    expect(wLongVerts.some((v) => v.pos[0] > 20 && v.pos[0] < 29.5)).toBe(true)
  })

  test('BUG-PMK-09, BUG-PMK-10, OPT-PMK-06: Pass 2 degraded direct shortcut, incremental bend penalty, euclidean bend guard & admissibility', () => {
    const nodes: Record<string, SceneNodeLike> = {
      l0: { id: 'l0', type: 'level', level: 0, height: 2.7 },
      wN: { id: 'wN', type: 'wall', parentId: 'l0', start: [0, 0], end: [10, 0], height: 2.7 },
      wE: { id: 'wE', type: 'wall', parentId: 'l0', start: [10, 0], end: [10, 8], height: 2.7 },
      wS: { id: 'wS', type: 'wall', parentId: 'l0', start: [10, 8], end: [0, 8], height: 2.7 },
      wW: { id: 'wW', type: 'wall', parentId: 'l0', start: [0, 8], end: [0, 0], height: 2.7 },
    }
    const anatomy = compileBuildingAnatomy(nodes)

    // BUG-PMK-09: empty attic vertices + blocked direct shortcut still takes penalized 2-point direct fallback cleanly
    const emptyAtticGraph: LegalCavityGraph = {
      levelId: 'l0',
      levelHeightM: 2.7,
      vertices: [],
      adjacency: [],
      wallRiserPiers: new Map(),
      bandsPresent: new Set<CavityBand>(['overhead-plenum']),
      ceilingPlenumY: 2.54,
      atticY: null,
      subFloorY: null,
    }
    const occ = new TradeOccupancyGrid()
    occ.reserveBox({
      id: 'blocker',
      trade: 'structural',
      kind: 'structural-beam',
      aabb: { minX: 2.5, minY: 2.4, minZ: 1.5, maxX: 3.5, maxY: 2.7, maxZ: 2.5 },
    })
    const res = routeInLegalCavities({
      anatomy,
      graph: emptyAtticGraph,
      occupancy: occ,
      request: {
        trade: 'electrical',
        from: [2, 2.54, 2],
        to: [4, 2.54, 2],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.02,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
      },
    })
    expect(res.ok).toBe(false)
    expect(res.clashObstacleIds).toContain('blocker')
    expect(res.path).toHaveLength(2)

    // BUG-PMK-10: shapeEuclideanCavity must never exceed maxBendDegrees on a Pass 1 clean path
    const vertices: CavityVertex[] = [
      { id: 0, pos: [2, 2.54, 2], band: 'overhead-plenum' },
      { id: 1, pos: [2, 2.54, 4], band: 'overhead-plenum' },
      { id: 2, pos: [4, 2.54, 4], band: 'overhead-plenum' },
    ]
    const mkEdge = (u: number, v: number): CavityEdge => {
      const a = vertices[u]!.pos
      const b = vertices[v]!.pos
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
      return {
        to: v,
        lengthM: len,
        horizontalLengthM: len,
        band: 'overhead-plenum',
        isWallEdge: false,
        isVerticalTransition: false,
        baseCostWeight: 0.05, // OPT-PMK-06: weight < 0.1 still admissible
      }
    }
    const lowWeightGraph: LegalCavityGraph = {
      levelId: 'l0',
      levelHeightM: 2.7,
      vertices,
      adjacency: [[mkEdge(0, 1)], [mkEdge(1, 0), mkEdge(1, 2)], [mkEdge(2, 1)]],
      wallRiserPiers: new Map(),
      bandsPresent: new Set<CavityBand>(['overhead-plenum']),
      ceilingPlenumY: 2.54,
      atticY: null,
      subFloorY: null,
      minBaseWeight: 0.05,
    }
    const eucRes = routeInLegalCavities({
      anatomy,
      graph: lowWeightGraph,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'electrical',
        from: [3, 2.54, 2],
        to: [4, 2.54, 3],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.02,
        allowedBands: ['overhead-plenum'],
        mode: 'euclidean-cavity',
        maxBendDegrees: 200,
      },
    })
    expect(eucRes.ok).toBe(true)
    expect(eucRes.bendDegrees).toBeLessThanOrEqual(200.01)
  })

  test('BUG-PMK-11, OPT-PMK-07, CON-PMK-06: Layer 3 non-finite elevation fail-closed, seismic attribution, trimmed duplicate IDs, signed roofMarginM & infoCount summary', () => {
    const atticRule: ProhibitedZoneRule = {
      id: 'pz-attic',
      trade: 'hvac',
      codeRef: 'IMC 601.5',
      severity: 'error',
      category: 'attic',
      title: 'Below ceiling',
      suggestedFix: 'Lower below ceiling',
      kind: 'prohibited-zone',
      params: { targetKinds: ['grille'], prohibitedRoomCategories: [], requireBelowCeilingForAttic: true },
    }
    const fkRule: FixtureKeepoutRule = {
      id: 'fk-tub',
      trade: 'electrical',
      codeRef: 'NEC 406.9(C)',
      severity: 'error',
      category: 'wet',
      title: 'Tub keepout',
      suggestedFix: 'Move away',
      kind: 'fixture-keepout',
      params: { targetRoles: ['receptacle'], fixtureKinds: ['tub'], minHorizontalM: 0.914, minVerticalM: 0.3 },
    }
    const okRule: OpeningKeepoutRule = {
      id: 'ok-win',
      trade: 'electrical',
      codeRef: 'NEC 210.52',
      severity: 'error',
      category: 'opening',
      title: 'Window keepout',
      suggestedFix: 'Move away',
      kind: 'opening-keepout',
      params: { targetRoles: ['receptacle'], blockDoors: true, blockWindows: true, trimClearanceM: 0.1 },
    }
    const ebRule: ElevationBandRule = {
      id: 'eb-max',
      trade: 'electrical',
      codeRef: 'NEC 240.24',
      severity: 'error',
      category: 'height',
      title: 'Max height',
      suggestedFix: 'Lower',
      kind: 'elevation-band',
      params: { targetKinds: ['panel'], maxYM: 2.0, roofMarginM: 0.14 },
    }

    // BUG-PMK-11: NaN / Infinity Y must FAIL CLOSED instead of evaluating as y = 0
    expect(
      evaluatePlacementCandidate([atticRule], {
        kind: 'grille',
        pos: [0, Number.POSITIVE_INFINITY, 0],
        ceilingHeightM: 2.7,
      }).legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([fkRule], {
        kind: 'receptacle',
        role: 'receptacle',
        pos: [0, Number.NaN, 0],
        nearFixtures: [{ kind: 'tub', horizontalDistM: 0.1 }],
      }).legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([okRule], {
        kind: 'receptacle',
        role: 'receptacle',
        pos: [0, Number.NaN, 0],
        openingKind: 'window',
        openingSillYM: 0.9,
        openingHeadYM: 2.1,
      }).legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([ebRule], {
        kind: 'panel',
        pos: [0, Number.NaN, 0],
      }).legal,
    ).toBe(false)

    // OPT-PMK-07a: high-seismic message attributes SDC instead of low wind speed
    const wsRule: WindSeismicThresholdRule = {
      id: 'ws-1',
      trade: 'structural',
      codeRef: 'IRC R802.11',
      severity: 'error',
      category: 'uplift',
      title: 'Uplift ties',
      suggestedFix: 'Add ties',
      kind: 'wind-seismic-threshold',
      params: {
        roofTieWindMph: 115,
        strapWindMph: 130,
        heavyStrapWindMph: 150,
        holdDownWindMph: 130,
        highSeismicCategories: ['D2'],
        sillBoltSeismicCategories: ['D2'],
        minFootingWidthIn: 12,
        minBearingToleranceIn: 0.05,
      },
    }
    const wsRes = evaluatePlacementCandidate([wsRule], {
      kind: 'wall',
      pos: [0, 0, 0],
      designWindMph: 85,
      seismicDesignCategory: 'D2',
      hasRoofTie: false,
      hasStrap: false,
      hasHoldDown: false,
    })
    expect(wsRes.legal).toBe(false)
    expect(wsRes.violations).toHaveLength(3)
    for (const v of wsRes.violations) {
      expect(v.message).toContain('SDC D2')
      expect(v.message).not.toContain('85 mph')
    }

    // OPT-PMK-07b: validateRuleTable catches whitespace-padded duplicate IDs and non-finite roofMarginM,
    // while preserving signed roofMarginM (e.g. IRC_ROOF_FRAMING_ENVELOPE_RULE roofMarginM: -0.08, placementMarginM: 0.16)
    const dupVal = validateRuleTable([ebRule, { ...ebRule, id: ' eb-max ' }])
    expect(dupVal.valid).toBe(false)
    expect(dupVal.errors.some((e) => e.includes('duplicate'))).toBe(true)

    const nonFiniteRoofVal = validateRuleTable([
      { ...ebRule, id: 'eb-inf-roof', params: { ...ebRule.params, roofMarginM: Number.NEGATIVE_INFINITY } },
    ])
    expect(nonFiniteRoofVal.valid).toBe(false)
    expect(nonFiniteRoofVal.errors.some((e) => e.includes('roofMarginM'))).toBe(true)

    const signedRoofRule: ElevationBandRule = {
      ...ebRule,
      id: 'eb-signed-roof',
      placementMarginM: 0.16,
      params: { targetKinds: ['panel'], roofMarginM: -0.08 },
    }
    expect(validateRuleTable([signedRoofRule]).valid).toBe(true)
    const auditAbove = evaluatePlacementCandidate([signedRoofRule], {
      kind: 'panel',
      pos: [0, 3.05, 0],
      roofSurfaceYM: 3.0,
    }, 'audit')
    const placeAbove = evaluatePlacementCandidate([signedRoofRule], {
      kind: 'panel',
      pos: [0, 2.95, 0],
      roofSurfaceYM: 3.0,
    }, 'placement')
    expect(auditAbove.legal).toBe(true)
    expect(placeAbove.legal).toBe(false)

    // CON-PMK-06: infoCount included in evaluateDeclarativeRules summary
    const infoRule: ElevationBandRule = { ...ebRule, id: 'eb-info', severity: 'info' }
    const summary = evaluateDeclarativeRules([infoRule], [{ kind: 'panel', pos: [0, 2.5, 0] }], {
      trade: 'electrical',
    })
    expect(summary.ok).toBe(true)
    expect(summary.summary).toContain('1 info')
  })
})
