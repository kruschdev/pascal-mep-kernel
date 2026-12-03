import { describe, expect, test } from 'bun:test'
import {
  classifyOpeningKind,
  clusterLevelFootprints,
  compileBuildingAnatomy,
  compileLegalCavityGraph,
  compileLevelFootprint,
  compileLevelRoofShell,
  createOrientedPrismY,
  evaluatePlacementCandidate,
  evaluateRoofSegmentSurfaceY,
  extractBeamPrism,
  extractCanonicalRoofSegments,
  extractCanonicalWallOpenings,
  extractCanonicalWalls,
  getElectricalDedicatedSpacePrisms,
  resolveMepRunExtents,
  resolveNodeLevelId,
  routeInLegalCavities,
  shouldAdoptRoofSegmentOntoLevel,
  TradeOccupancyGrid,
  type DeclarativeRule,
  type SceneNodeLike,
} from '../index'

describe('Audit-Fix Round 6 Regressions (BUG-R6-01..13, OPT-R6-01..07)', () => {
  test('BUG-R6-01: resolveMepRunExtents guards Object.prototype keys (toString/constructor/__proto__)', () => {
    for (const badSize of ['toString', 'constructor', 'valueOf', '__proto__']) {
      const pipe = resolveMepRunExtents({
        id: 'p1',
        type: 'plumbing:pipe-run',
        nominalSize: badSize,
      })
      expect(typeof pipe.halfXZ).toBe('number')
      expect(Number.isFinite(pipe.halfXZ)).toBe(true)
      expect(pipe.halfXZ).toBeGreaterThan(0)
      expect(pipe.halfY).toBe(pipe.halfXZ)

      const conduit = resolveMepRunExtents({
        id: 'c1',
        type: 'electrical:conduit-run',
        tradeSize: badSize,
      })
      expect(typeof conduit.halfXZ).toBe('number')
      expect(Number.isFinite(conduit.halfXZ)).toBe(true)
      expect(conduit.halfXZ).toBeGreaterThan(0)
    }
  })

  test('BUG-R6-02: extractBeamPrism rejects null/empty/boolean endpoints and corrupted 3D [x, y, NaN] tuples', () => {
    const nullBeam = extractBeamPrism(
      {
        id: 'b-null',
        type: 'beam',
        start: [null as unknown as number, null as unknown as number],
        end: [4, 0],
      },
      2.7,
    )
    expect(nullBeam).toBeNull()

    const boolBeam = extractBeamPrism(
      {
        id: 'b-bool',
        type: 'beam',
        start: [false as unknown as number, '' as unknown as number],
        end: [4, 0],
      },
      2.7,
    )
    expect(boolBeam).toBeNull()

    const bad3dZ = extractBeamPrism(
      {
        id: 'b-3d-nan-z',
        type: 'beam',
        start: [0, 2.8, Number.NaN],
        end: [4, 2.8, 0],
      },
      2.7,
    )
    expect(bad3dZ).toBeNull()

    const bad3dY = extractBeamPrism(
      {
        id: 'b-3d-nan-y',
        type: 'beam',
        start: [0, Number.NaN, 0],
        end: [4, 2.8, 0],
      },
      2.7,
    )
    expect(bad3dY).toBeNull()
  })

  test('BUG-R6-03 & BUG-R6-04: Object.hasOwn guards nodes[id] lookups and wall coords reject null/bool/empty coercion', () => {
    const nodes: Record<string, SceneNodeLike> = {
      wDangling: {
        id: 'wDangling',
        type: 'wall',
        parentId: 'toString',
        start: [0, 0],
        end: [5, 0],
        children: ['constructor', 'valueOf'],
      },
      wBadCoords: {
        id: 'wBadCoords',
        type: 'wall',
        parentId: 'lvl1',
        start: [null as unknown as number, false as unknown as number],
        end: ['' as unknown as number, true as unknown as number],
      },
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
    }

    // Dangling parentId matching Object.prototype key is still returned when allowDanglingParentId=true
    expect(resolveNodeLevelId(nodes, nodes.wDangling!, { allowDanglingParentId: true })).toBe('toString')
    expect(resolveNodeLevelId(nodes, nodes.wDangling!, { allowDanglingParentId: false })).toBeNull()

    // Malformed wall coordinates are rejected rather than coerced to (0,0)-(0,1)
    const walls = extractCanonicalWalls(nodes, 'lvl1')
    expect(walls).toHaveLength(0)

    // Dangling prototype-key wall.children do not crash or leak Functions
    const danglingWalls = extractCanonicalWalls(nodes, 'toString')
    expect(danglingWalls).toHaveLength(1)
    expect(danglingWalls[0]!.openings).toHaveLength(0)
  })

  test('BUG-R6-05 & BUG-R6-06: classifyOpeningKind ignores non-opening categories and openings respect parentId coordinate frame', () => {
    expect(
      classifyOpeningKind({ id: 'ac1', type: 'item', category: 'hvac', name: 'Window AC Unit' }),
    ).toBeNull()
    expect(
      classifyOpeningKind({ id: 'chime1', type: 'item', category: 'electrical', name: 'Door Chime' }),
    ).toBeNull()
    expect(
      classifyOpeningKind({ id: 'blinds1', type: 'item', category: 'decor', name: 'Window Blinds' }),
    ).toBeNull()
    expect(
      classifyOpeningKind({ id: 'win1', type: 'item', name: 'Casement Window' }),
    ).toBe('window')

    // World-space door parented to lvl1 (even if listed in wall.children) projects relative to wall.start=(2,0)
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      w1: {
        id: 'w1',
        type: 'wall',
        parentId: 'lvl1',
        start: [2, 0],
        end: [6, 0],
        height: 2.7,
        children: ['dWorld', 'wBayLocal'],
      },
      dWorld: {
        id: 'dWorld',
        type: 'item',
        category: 'door',
        parentId: 'lvl1',
        wallId: 'w1',
        position: [3.5, 0, 0],
        width: 0.9,
        height: 2.08,
      },
      wBayLocal: {
        id: 'wBayLocal',
        type: 'window',
        parentId: 'w1',
        position: [2.5, 0.9, 0.55], // wall-local with deep bay offset pz=0.55 > 0.45
        width: 1.0,
        height: 1.2,
      },
    }
    const openings = extractCanonicalWallOpenings(nodes, nodes.w1!)
    const dWorld = openings.find((o) => o.id === 'dWorld')
    const wBay = openings.find((o) => o.id === 'wBayLocal')
    expect(dWorld).toBeDefined()
    expect(dWorld!.uCenterM).toBeCloseTo(1.5, 3)
    expect(wBay).toBeDefined()
    expect(wBay!.uCenterM).toBeCloseTo(2.5, 3)
  })

  test('BUG-R6-07, BUG-R6-08, BUG-R6-09 & OPT-R6-02: roof high-side shed clamp, synthetic maxRidgeY cap, null-level ground eave, and valley sampling', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      w1: { id: 'w1', type: 'wall', parentId: 'lvl1', start: [0, 0], end: [10, 0], height: 2.7 },
      w2: { id: 'w2', type: 'wall', parentId: 'lvl1', start: [10, 0], end: [10, 10], height: 2.7 },
      w3: { id: 'w3', type: 'wall', parentId: 'lvl1', start: [10, 10], end: [0, 10], height: 2.7 },
      w4: { id: 'w4', type: 'wall', parentId: 'lvl1', start: [0, 10], end: [0, 0], height: 2.7 },
      lowGable: {
        id: 'lowGable',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        position: [2, 0, 2],
        width: 4,
        depth: 4,
        pitch: 10, // low pitch -> maxRidgeY ~ 3.05 m
      },
    }

    // BUG-R6-07: roofEnvelopeY outside explicit low-pitch segment must never exceed maxRidgeY
    const shell = compileLevelRoofShell(nodes, 'lvl1', 2.7)
    expect(shell.roofEnvelopeY(7, 5)).toBeLessThanOrEqual(shell.maxRidgeY + 1e-6)

    // BUG-R6-09: levelId === null resolves ground-level segment eave at 2.7 m (not 0 m)
    const unscopedSegs = extractCanonicalRoofSegments(nodes, null, 2.7)
    expect(unscopedSegs).toHaveLength(1)
    expect(unscopedSegs[0]!.eaveY).toBeCloseTo(2.7, 3)

    // BUG-R6-08: shed high-side overhang clamped to peakY when clampOverhangToEave=true
    const shedNodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      shed: {
        id: 'shed',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'shed',
        position: [0, 0, 0],
        width: 6,
        depth: 6,
        pitch: 26.565,
        overhang: 0.35,
      },
    }
    const shedSeg = extractCanonicalRoofSegments(shedNodes, 'lvl1', 2.7)[0]!
    const highOverhangY = evaluateRoofSegmentSurfaceY(shedSeg, 0, -3.35, { clampOverhangToEave: true })
    expect(highOverhangY).not.toBeNull()
    expect(highOverhangY!).toBeLessThanOrEqual(shedSeg.peakY + 1e-6)

    // OPT-R6-02: shouldAdoptRoofSegmentOntoLevel delegates NaN to wall-less fallback and clamps negative half extents
    const adoptNodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      roofLvl: { id: 'roofLvl', type: 'level', level: 1 },
      w0: { id: 'w0', type: 'wall', parentId: 'lvl1', start: [0, 0], end: [6, 0] },
    }
    expect(
      shouldAdoptRoofSegmentOntoLevel(adoptNodes, 'lvl1', adoptNodes.roofLvl!, Number.NaN, 0, -5, -5),
    ).toBe(true)
    expect(
      shouldAdoptRoofSegmentOntoLevel(adoptNodes, 'lvl1', adoptNodes.roofLvl!, 3, 0, -5, -5),
    ).toBe(true)
  })

  test('BUG-R6-10 & OPT-R6-03: footprint sanitizes NaN tolerances and BuildingAnatomy normalizes empty levelId & bounds caches', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      w1: { id: 'w1', type: 'wall', parentId: 'lvl1', start: [0, 0], end: [6, 0], height: 2.7 },
      w2: { id: 'w2', type: 'wall', parentId: 'lvl1', start: [6, 0], end: [6, 6], height: 2.7 },
      w3: { id: 'w3', type: 'wall', parentId: 'lvl1', start: [6, 6], end: [0, 6], height: 2.7 },
      w4: { id: 'w4', type: 'wall', parentId: 'lvl1', start: [0, 6], end: [0, 0], height: 2.7 },
      slab1: {
        id: 'slab1',
        type: 'slab',
        parentId: 'lvl1',
        polygon: [[0, 0], [6, 0], [6, 6], [0, 6]],
      },
    }
    const fp = compileLevelFootprint(nodes, 'lvl1')
    expect(fp.isPointInside(3, 3, { wallToleranceM: Number.NaN })).toBe(true)
    expect(fp.isPointInside(0, 3, { wallToleranceM: -5 })).toBe(true)

    const clusters = clusterLevelFootprints(nodes, 'lvl1', Number.NaN)
    expect(clusters.length).toBe(1)
    expect(clusters[0]!.wallIds.length).toBe(4)

    // Empty-string levelId normalizes identically to null in BuildingAnatomy
    const anatomy = compileBuildingAnatomy(nodes)
    expect(anatomy.getWalls('')).toBe(anatomy.getWalls(null))
    expect(anatomy.getFootprint('')).toBe(anatomy.getFootprint(null))
  })

  test('BUG-R6-11 & OPT-R6-05: evaluator guards missing candidate.pos, fails closed on non-finite opening metrics, and guards verticalBandM', () => {
    const openingRule: DeclarativeRule = {
      id: 'R-OPEN',
      trade: 'electrical',
      codeRef: 'NEC 210.52',
      category: 'opening',
      title: 'Opening keepout',
      suggestedFix: 'Move outside opening keepout.',
      severity: 'error',
      kind: 'opening-keepout',
      params: {
        targetRoles: ['receptacle'],
        blockDoors: true,
        blockWindows: true,
        trimClearanceM: 0.1,
        floorToCeilingSillThresholdM: 0.5,
      },
    }

    // Missing candidate.pos does not throw TypeError (general opening prism AND floor-to-ceiling glazing branch)
    const noPosRes = evaluatePlacementCandidate([openingRule], {
      kind: 'receptacle',
      pos: undefined as unknown as [number, number, number],
      openingKind: 'window',
      openingSillYM: 0.9,
      openingHeadYM: 2.1,
    })
    expect(noPosRes.legal).toBe(false)

    const noPosGlazingRes = evaluatePlacementCandidate([openingRule], {
      kind: 'receptacle',
      pos: undefined as unknown as [number, number, number],
      openingKind: 'window',
      openingSillYM: 0.2,
      openingHeadYM: 2.1,
    })
    expect(noPosGlazingRes.legal).toBe(false)

    // Non-finite openingHorizontalDistM / openingSillYM / openingHeadYM fail closed
    for (const badPatch of [
      { openingHorizontalDistM: Number.NaN },
      { openingSillYM: Number.NaN },
      { openingHeadYM: Number.POSITIVE_INFINITY },
    ]) {
      const res = evaluatePlacementCandidate([openingRule], {
        kind: 'receptacle',
        pos: [0, 2.5, 0],
        openingKind: 'window',
        openingSillYM: 0.9,
        openingHeadYM: 2.1,
        ...badPatch,
      })
      expect(res.legal).toBe(false)
    }

    // Non-finite verticalBandM fails closed even when y > bandHigh (2.5 > 2.0 would have passed unpatched)
    const fixtureRule: DeclarativeRule = {
      id: 'R-FX',
      trade: 'electrical',
      codeRef: 'NEC 406.9',
      category: 'wet-zone',
      title: 'Tub zone',
      suggestedFix: 'Move outside tub keepout.',
      severity: 'error',
      kind: 'fixture-keepout',
      params: {
        targetRoles: ['receptacle'],
        fixtureKinds: ['bathtub'],
        minHorizontalM: 0.914,
        verticalBandM: [Number.NaN, 2.0],
      },
    }
    const fxRes = evaluatePlacementCandidate([fixtureRule], {
      kind: 'receptacle',
      pos: [0, 2.5, 0],
      nearFixtures: [{ kind: 'bathtub', horizontalDistM: 0.2 }],
    })
    expect(fxRes.legal).toBe(false)
  })

  test('OPT-R6-01 & OPT-R6-07: sub-grade panel keepout yMin, reserveBox disambiguated nodeId, prism broadphase, and createOrientedPrismY NaN guard', () => {
    const subGrade = getElectricalDedicatedSpacePrisms(
      { id: 'panel-bsmt', type: 'electrical:panel', position: [0, -1.5, 0], height: 0.92 },
      2.7,
      { includeWorkingSpace: true },
    )
    expect(subGrade).not.toBeNull()
    expect(subGrade!.dedicated.yMin).toBeLessThanOrEqual(-1.95)
    expect(subGrade!.workingSpace!.yMin).toBeLessThanOrEqual(-1.95)

    // Two anonymous reserveBox calls with same id get distinct nodeIds so deduplicateByNode reports both
    const grid = new TradeOccupancyGrid()
    grid.reserveBox({
      id: 'keepout',
      trade: 'hvac',
      kind: 'hvac-equipment',
      aabb: { minX: 1, maxX: 2, minY: 0, maxY: 2, minZ: -0.5, maxZ: 0.5 },
    })
    grid.reserveBox({
      id: 'keepout',
      trade: 'hvac',
      kind: 'hvac-equipment',
      aabb: { minX: 4, maxX: 5, minY: 0, maxY: 2, minZ: -0.5, maxZ: 0.5 },
    })
    const clashes = grid.detectPathClashes(
      [[0, 1, 0], [6, 1, 0]],
      { halfXZ: 0.05, halfY: 0.05, deduplicateByNode: true },
    )
    expect(clashes.length).toBe(2)

    // createOrientedPrismY never emits inverted Infinity AABB on NaN input
    const prism = createOrientedPrismY({
      centerX: Number.NaN,
      centerZ: 0,
      cos: 1,
      sin: 0,
      lxMin: -1,
      lxMax: 1,
      lzMin: -1,
      lzMax: 1,
      yMin: 0,
      yMax: 2,
    })
    expect(Number.isFinite(prism.aabb.minX)).toBe(true)
    expect(prism.aabb.minX).toBeLessThanOrEqual(prism.aabb.maxX)
  })

  test('BUG-R6-13, OPT-R6-04 & OPT-R6-06: failed routes never commit to occupancy, negative maxBendDegrees clamps to 0, and outdoorPolygons filters NaN', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      w1: { id: 'w1', type: 'wall', parentId: 'lvl1', start: [0, 0], end: [6, 0], height: 2.7 },
      w2: { id: 'w2', type: 'wall', parentId: 'lvl1', start: [6, 0], end: [6, 6], height: 2.7 },
      w3: { id: 'w3', type: 'wall', parentId: 'lvl1', start: [6, 6], end: [0, 6], height: 2.7 },
      w4: { id: 'w4', type: 'wall', parentId: 'lvl1', start: [0, 6], end: [0, 0], height: 2.7 },
    }
    const anatomy = compileBuildingAnatomy(nodes)

    // OPT-R6-04: malformed NaN polygon vertices are filtered cleanly without freezing NaN
    const graph = compileLegalCavityGraph(anatomy, 'lvl1', {
      outdoorPolygons: [[[Number.NaN, 0], [1, 0], [1, 1]]],
    })
    expect(graph.outdoorPolygons).toEqual([])

    // BUG-R6-13: irreducible clash with reserveOnCommit=true does NOT pollute TradeOccupancyGrid
    const occ = new TradeOccupancyGrid()
    occ.reserveBox({
      id: 'blocker',
      trade: 'structural',
      kind: 'structural-beam',
      aabb: { minX: -1, maxX: 7, minY: -1, maxY: 4, minZ: -1, maxZ: 7 },
    })
    const beforeCount = occ.obstacles.length
    const failed = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: occ,
      request: {
        trade: 'electrical',
        from: [1, 1.2, 1],
        to: [5, 1.2, 5],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.02,
        allowedBands: ['mid-wall', 'top-plate', 'overhead-plenum'],
        mode: 'orthogonal',
        reserveOnCommit: true,
      },
    })
    expect(failed.ok).toBe(false)
    expect(failed.reservationId).toBeUndefined()
    expect(occ.obstacles.length).toBe(beforeCount)

    // OPT-R6-06: deterministic reservationId across separate TradeOccupancyGrid instances + negative maxBendDegrees clamped to 0
    const occ1 = new TradeOccupancyGrid()
    const occ2 = new TradeOccupancyGrid()
    const r1 = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: occ1,
      request: {
        trade: 'electrical',
        from: [1, 1.2, 0.05],
        to: [5, 1.2, 0.05],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.02,
        allowedBands: ['mid-wall', 'top-plate'],
        mode: 'orthogonal',
        maxBendDegrees: -10,
        reserveOnCommit: true,
      },
    })
    const r2 = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: occ2,
      request: {
        trade: 'electrical',
        from: [1, 1.2, 0.05],
        to: [5, 1.2, 0.05],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.02,
        allowedBands: ['mid-wall', 'top-plate'],
        mode: 'orthogonal',
        maxBendDegrees: -10,
        reserveOnCommit: true,
      },
    })
    expect(r1.ok).toBe(true)
    expect(r1.reservationId).toBeDefined()
    expect(r1.reservationId).toBe(r2.reservationId)
  })
})
