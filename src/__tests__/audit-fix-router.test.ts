import { describe, expect, test } from 'bun:test'
import { TradeOccupancyGrid, compileBuildingAnatomy } from '../anatomy'
import { compileLegalCavityGraph, findLegalWallRiserPier } from '../router/cavity-graph'
import { routeInLegalCavities } from '../router/shortest-path'
import type { CavityBand, CavityEdge, CavityVertex, LegalCavityGraph } from '../router/types'
import type { SceneNodeLike, Vec3 } from '../types'

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeRectHouseNodes(opts?: {
  width?: number
  depth?: number
  height?: number
  roofType?: string
  pitch?: number
  extraNodes?: Record<string, SceneNodeLike>
}): Record<string, SceneNodeLike> {
  const w = opts?.width ?? 10
  const d = opts?.depth ?? 8
  const h = opts?.height ?? 2.7
  const nodes: Record<string, SceneNodeLike> = {
    level1: { id: 'level1', type: 'level', level: 0, elevation: 0, height: h },
    wNorth: { id: 'wNorth', type: 'wall', parentId: 'level1', start: [0, 0], end: [w, 0], height: h, thickness: 0.14 },
    wEast: { id: 'wEast', type: 'wall', parentId: 'level1', start: [w, 0], end: [w, d], height: h, thickness: 0.14 },
    wSouth: { id: 'wSouth', type: 'wall', parentId: 'level1', start: [w, d], end: [0, d], height: h, thickness: 0.14 },
    wWest: { id: 'wWest', type: 'wall', parentId: 'level1', start: [0, d], end: [0, 0], height: h, thickness: 0.14 },
    roomMain: {
      id: 'roomMain',
      type: 'zone',
      parentId: 'level1',
      name: 'Living Room',
      polygon: [
        [0, 0],
        [w, 0],
        [w, d],
        [0, d],
      ],
    },
  }
  if (opts?.roofType) {
    nodes.roof1 = { id: 'roof1', type: 'roof', parentId: 'level1', position: [0, 0, 0], rotation: 0 }
    nodes.roofSeg1 = {
      id: 'roofSeg1',
      type: 'roof-segment',
      parentId: 'roof1',
      position: [w / 2, 0, d / 2],
      width: w,
      depth: d,
      roofType: opts.roofType,
      pitch: opts.pitch ?? (opts.roofType === 'flat' ? 0 : 26.57),
      overhang: 0.35,
    }
  }
  if (opts?.extraNodes) {
    Object.assign(nodes, opts.extraNodes)
  }
  return nodes
}

function createGraphBuilder() {
  const vertices: CavityVertex[] = []
  const adjacency: CavityEdge[][] = []

  const addVertex = (v: Omit<CavityVertex, 'id'>): number => {
    const id = vertices.length
    vertices.push({ id, ...v })
    adjacency.push([])
    return id
  }

  const addDirected = (
    u: number,
    v: number,
    opts?: {
      readonly band?: CavityBand
      readonly isWallEdge?: boolean
      readonly wallId?: string
      readonly baseCostWeight?: number
    },
  ): void => {
    const pu = vertices[u]!.pos
    const pv = vertices[v]!.pos
    const lengthM = Math.hypot(pv[0] - pu[0], pv[1] - pu[1], pv[2] - pu[2])
    const horizontalLengthM = Math.hypot(pv[0] - pu[0], pv[2] - pu[2])
    adjacency[u]!.push({
      to: v,
      lengthM,
      horizontalLengthM,
      band: opts?.band ?? vertices[v]!.band,
      isWallEdge: opts?.isWallEdge ?? false,
      isVerticalTransition: horizontalLengthM < 0.05 && Math.abs(pv[1] - pu[1]) > 0.05,
      ...(opts?.wallId ? { wallId: opts.wallId } : {}),
      baseCostWeight: opts?.baseCostWeight ?? 1.0,
    })
  }

  const connectUndirected = (
    a: number,
    b: number,
    opts?: {
      readonly band?: CavityBand
      readonly isWallEdge?: boolean
      readonly wallId?: string
      readonly baseCostWeight?: number
    },
  ): void => {
    addDirected(a, b, opts)
    addDirected(b, a, opts)
  }

  const build = (meta: {
    readonly levelId?: string | null
    readonly levelHeightM?: number
    readonly ceilingPlenumY?: number
    readonly atticY?: number | null
    readonly subFloorY?: number | null
  }): LegalCavityGraph => {
    const bandsPresent = new Set<CavityBand>()
    for (const v of vertices) bandsPresent.add(v.band)
    return {
      levelId: meta.levelId ?? 'level1',
      levelHeightM: meta.levelHeightM ?? 2.7,
      vertices,
      adjacency,
      wallRiserPiers: new Map(),
      bandsPresent,
      ceilingPlenumY: meta.ceilingPlenumY ?? 2.5,
      atticY: meta.atticY ?? null,
      subFloorY: meta.subFloorY ?? null,
    }
  }

  return { addVertex, connectUndirected, build }
}

function assertAllSegmentsOrthogonal(path: readonly Vec3[], tol = 0.02): void {
  expect(path.length).toBeGreaterThanOrEqual(2)
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!
    const b = path[i]!
    const dx = Math.abs(b[0] - a[0])
    const dy = Math.abs(b[1] - a[1])
    const dz = Math.abs(b[2] - a[2])
    const nonZeroAxes = (dx > tol ? 1 : 0) + (dy > tol ? 1 : 0) + (dz > tol ? 1 : 0)
    expect(nonZeroAxes).toBeLessThanOrEqual(1)
  }
}

// ─── Regression Tests (`BUG-K23-01..12` & `OPT-K23-01..03`) ──────────────────

describe('Layer 2 Router Audit Regressions (BUG-K23-01..12 & OPT-K23-01..03)', () => {
  test('BUG-K23-01: 9 ft flat roof (2.7432 m) uses floor3 for upper roof clamps so zero vertices/edges exceed roof tolerance', () => {
    const nodes = makeRectHouseNodes({
      width: 10,
      depth: 8,
      height: 2.7432, // exact 9 ft
      roofType: 'flat',
      pitch: 0,
    })
    const halfY = 0.0254 // 1" radius -> 2.7432 - 0.14 - 0.0254 = 2.5778 -> floor3 = 2.577 (round3 would be 2.578!)
    const roofClearanceM = 0.14

    const anatomy = compileBuildingAnatomy(nodes)
    const roofShell = anatomy.getRoofShell('level1')
    const graph = compileLegalCavityGraph(anatomy, 'level1', { halfY, roofClearanceM })

    // Upper clamp floors downward (2.5778 -> 2.577) rather than rounding up to 2.578
    expect(graph.ceilingPlenumY).toBe(2.577)
    expect(graph.ceilingPlenumY + halfY + roofClearanceM).toBeLessThanOrEqual(2.7432 + 1e-6)

    for (const v of graph.vertices) {
      expect(roofShell.isPathClearOfRoof([v.pos], halfY, roofClearanceM)).toBe(true)
    }
    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!.pos
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        const b = graph.vertices[edge.to]!.pos
        expect(roofShell.isPathClearOfRoof([a, b], halfY, roofClearanceM)).toBe(true)
      }
    }

    // Routing through the 9 ft flat-roof overhead plenum passes cleanly with zero roofViolation
    const res = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'electrical',
        from: [1.5, 1.2, 0.05],
        to: [8.5, 1.2, 7.95],
        halfXZ: 0.02,
        halfY,
        clearanceM: 0.03,
        roofClearanceM,
        allowedBands: ['under-sill', 'mid-wall', 'top-plate', 'overhead-plenum'],
        mode: 'orthogonal',
      },
    })
    expect(res.ok).toBe(true)
    expect(res.roofViolation).toBe(false)

    // Exact decimal boundary (2.72 - 0.14 - 0.02 = 2.56) is preserved exactly by floor3 without losing 1 mm
    const exactNodes = makeRectHouseNodes({ width: 8, depth: 6, height: 2.72, roofType: 'flat', pitch: 0 })
    const exactGraph = compileLegalCavityGraph(compileBuildingAnatomy(exactNodes), 'level1', {
      halfY: 0.02,
      roofClearanceM: 0.14,
    })
    expect(exactGraph.ceilingPlenumY).toBe(2.56)
  })

  test('BUG-K23-02: multi-segment flat roofs at different elevations never emit roof-piercing edges across lower roof zones', () => {
    // 14m x 6m building with base wallH = 2.4 m; two raised 3.2 m flat roof segments over West [0..5] & East [9..14]
    // and a lower 2.4 m flat section in the middle [5..9]
    const nodes: Record<string, SceneNodeLike> = {
      level1: { id: 'level1', type: 'level', level: 0, elevation: 0, height: 3.2 },
      wN: { id: 'wN', type: 'wall', parentId: 'level1', start: [0, 0], end: [14, 0], height: 3.2, thickness: 0.14 },
      wE: { id: 'wE', type: 'wall', parentId: 'level1', start: [14, 0], end: [14, 6], height: 3.2, thickness: 0.14 },
      wS: { id: 'wS', type: 'wall', parentId: 'level1', start: [14, 6], end: [0, 6], height: 3.2, thickness: 0.14 },
      wW: { id: 'wW', type: 'wall', parentId: 'level1', start: [0, 6], end: [0, 0], height: 3.2, thickness: 0.14 },
      room1: {
        id: 'room1',
        type: 'zone',
        parentId: 'level1',
        name: 'Hall',
        polygon: [
          [0, 0],
          [14, 0],
          [14, 6],
          [0, 6],
        ],
      },
      roof1: { id: 'roof1', type: 'roof', parentId: 'level1', position: [0, 0, 0], rotation: 0 },
      roofWest: {
        id: 'roofWest',
        type: 'roof-segment',
        parentId: 'roof1',
        position: [2.5, 3.2, 3],
        width: 5,
        depth: 6,
        roofType: 'flat',
        pitch: 0,
        overhang: 0,
      },
      roofCenterLow: {
        id: 'roofCenterLow',
        type: 'roof-segment',
        parentId: 'roof1',
        position: [7.0, 2.4, 3],
        width: 4,
        depth: 6,
        roofType: 'flat',
        pitch: 0,
        overhang: 0,
      },
      roofEast: {
        id: 'roofEast',
        type: 'roof-segment',
        parentId: 'roof1',
        position: [11.5, 3.2, 3],
        width: 5,
        depth: 6,
        roofType: 'flat',
        pitch: 0,
        overhang: 0,
      },
    }

    const halfY = 0.04
    const roofClearanceM = 0.14
    const anatomy = compileBuildingAnatomy(nodes)
    const roofShell = anatomy.getRoofShell('level1')

    expect(roofShell.isFlatRoof).toBe(true)
    expect(roofShell.segments.length).toBe(3)

    const graph = compileLegalCavityGraph(anatomy, 'level1', {
      halfY,
      roofClearanceM,
      plenumGridStepM: 3.0, // wide grid step that spans across the lower center flat roof [5..9]
    })

    // ZERO edges anywhere in the graph may pierce the lowered center flat roof segment
    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!.pos
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        const b = graph.vertices[edge.to]!.pos
        expect(roofShell.isPathClearOfRoof([a, b], halfY, roofClearanceM)).toBe(true)
      }
    }
  })

  test('BUG-K23-03: WallRiserPier maxSafeY enforces Math.max(RISER_TOP_MARGIN_M, roofClearanceM + halfY) with floor3', () => {
    const nodes = makeRectHouseNodes({
      width: 10,
      depth: 8,
      height: 2.7432,
      roofType: 'flat',
      pitch: 0,
    })
    const halfY = 0.1
    const roofClearanceM = 0.14
    // Expected maxSafeY <= floor3(2.7432 - (0.14 + 0.10)) = floor3(2.5032) = 2.503
    // Old inverted Math.min(0.04, 0.24) = 0.04 erroneously yielded 2.703!
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1', { halfY, roofClearanceM })

    const northPiers = graph.wallRiserPiers.get('wNorth') ?? []
    expect(northPiers.length).toBeGreaterThan(0)
    for (const pier of northPiers) {
      expect(pier.maxSafeY).toBeLessThanOrEqual(2.503 + 1e-6)
      expect(pier.maxSafeY + halfY + roofClearanceM).toBeLessThanOrEqual(2.7432 + 1e-6)
    }

    // Requesting riser clearance above 2.503 must return null; within 2.50 succeeds
    expect(findLegalWallRiserPier(graph, 'wNorth', 5.0, 0.3, 2.6)).toBeNull()
    expect(findLegalWallRiserPier(graph, 'wNorth', 5.0, 0.3, 2.48)).not.toBeNull()
  })

  test('BUG-K23-04: subFloorBand="crawlspace" compiles crawlspace band and routes cleanly in crawlspace', () => {
    const nodes = makeRectHouseNodes({ width: 10, depth: 8, height: 2.7, roofType: 'gable' })
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1', {
      subFloorBand: 'crawlspace',
      subFloorElevationM: -0.6,
    })

    expect(graph.subFloorY).toBe(-0.6)
    expect(graph.bandsPresent.has('crawlspace')).toBe(true)
    expect(graph.bandsPresent.has('under-slab')).toBe(false)

    const crawlVerts = graph.vertices.filter((v) => v.band === 'crawlspace')
    expect(crawlVerts.length).toBeGreaterThan(4)
    expect(crawlVerts.every((v) => v.pos[1] === -0.6)).toBe(true)

    const res = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'plumbing',
        from: [1.5, 0.4, 0.05],
        to: [8.5, 0.4, 7.95],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.03,
        allowedBands: ['under-sill', 'crawlspace'],
        mode: 'orthogonal',
      },
    })

    expect(res.ok).toBe(true)
    expect(res.bandsUsed).toContain('crawlspace')
    expect(res.outdoorVoidViolation).toBe(false)
  })

  test('BUG-K23-05: exterior endpoint within 0.35 m passes finalizeRouteResult outdoorVoidViolation check while far exterior fails', () => {
    const nodes = makeRectHouseNodes({ width: 10, depth: 8, height: 2.7, roofType: 'gable' })
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1')
    const occupancy = new TradeOccupancyGrid()

    // Exterior hose bib / GFCI mounted 0.18 m outside North wall (z = -0.18, inside 0.35 m exterior margin)
    const nearExterior = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        from: [2.0, 1.15, -0.18],
        to: [8.0, 1.15, 0.05],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.02,
        allowedBands: ['under-sill', 'mid-wall', 'top-plate', 'overhead-plenum'],
        mode: 'orthogonal',
      },
    })

    expect(nearExterior.outdoorVoidViolation).toBe(false)
    expect(nearExterior.ok).toBe(true)

    // Far-exterior point 1.8 m outside building still fails outdoorVoidViolation
    const farExterior = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        from: [2.0, 1.15, -1.8],
        to: [8.0, 1.15, 0.05],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.02,
        allowedBands: ['under-sill', 'mid-wall', 'top-plate', 'overhead-plenum'],
        mode: 'orthogonal',
      },
    })

    expect(farExterior.outdoorVoidViolation).toBe(true)
    expect(farExterior.ok).toBe(false)
  })

  test('BUG-K23-06: finalizeRouteResult enforces maxBendDegrees and returns ok: false when exceeded', () => {
    const nodes = makeRectHouseNodes({
      width: 10,
      depth: 8,
      height: 2.7,
      extraNodes: {
        beamMid: {
          id: 'beamMid',
          type: 'structural:beam',
          parentId: 'level1',
          start: [5, 2.5, 3.0],
          end: [5, 2.5, 5.0],
          widthIn: 6,
          depthIn: 12,
        },
      },
    })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = anatomy.createOccupancyGrid('level1', { forTrade: 'electrical' })

    const b = createGraphBuilder()
    const xs = [1, 3, 5, 7, 9]
    const zs = [2, 4, 6]
    const ids: number[][] = xs.map((x) =>
      zs.map((z) => b.addVertex({ pos: [x, 2.5, z], band: 'overhead-plenum' })),
    )
    for (let ix = 0; ix < xs.length; ix++) {
      for (let iz = 0; iz < zs.length; iz++) {
        if (ix + 1 < xs.length) b.connectUndirected(ids[ix]![iz]!, ids[ix + 1]![iz]!)
        if (iz + 1 < zs.length) b.connectUndirected(ids[ix]![iz]!, ids[ix]![iz + 1]!)
      }
    }
    const graph = b.build({ levelHeightM: 2.7, ceilingPlenumY: 2.5 })

    // Detour around beamMid requires 4x90° = 360°; maxBendDegrees: 90 must fail ok
    const res = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        from: [1, 2.5, 4],
        to: [9, 2.5, 4],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.03,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
        maxBendDegrees: 90,
      },
    })

    expect(res.bendDegrees).toBeGreaterThan(90)
    expect(res.ok).toBe(false)
  })

  test('BUG-K23-07: A* Pareto frontier preserves lower-bend path at shared (node, dirBucket) under maxBendDegrees: 360', () => {
    const nodes = makeRectHouseNodes({ width: 12, depth: 10, height: 2.7 })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    // Construct a graph where two paths arrive at shared node `M = (5, 2.5, 5)` moving +X (same dirBucket!):
    // - Short zig-zag path S(1,2.5,5) -> A1(1,2.5,4) -> A2(3,2.5,4) -> A3(3,2.5,5) -> M(5,2.5,5):
    //   length = 1 + 2 + 1 + 2 = 6 m, bends at A1(90), A2(90), A3(90) => 270 deg arriving +X at M!
    // - Longer low-bend path S(1,2.5,5) -> B1(1,2.5,7) -> B2(5,2.5,7) -> ... wait we want +X into M:
    //   S(1,2.5,5) -> B1(1,2.5,7) -> B2(2.5,2.5,7) -> ... better: make S start at (1, 2.5, 2),
    //   Path A (short, high bend): (1,2) -> (2,2) -> (2,3) -> (3,3) -> (3,4) -> (5,4) = length 6, 4x90 = 360° arriving +X at M(5,4)
    //   Path B (longer, low bend): (1,2) -> (1,4) -> (5,4) = length 6? Make Path B go via (0.2, 2) -> (0.2, 4) -> (5, 4):
    //     length = 0.8 + 2.0 + 4.8 = 7.6 m, bends = 2x90 = 180° arriving +X at M(5,4)!
    //   Suffix from M(5,4) to GOAL(7,6): M(5,4) -> (7,4) -> (7,6) -> (8,6) = 2x90 = 180°!
    //   Total bends: Path A = 360 + 180 = 540° (> 360°!), Path B = 180 + 180 = 360° (<= 360°!).
    const b = createGraphBuilder()
    const vS = b.addVertex({ pos: [1, 2.5, 2], band: 'overhead-plenum' })
    // Path A (length 6.0 m, 360 deg bends, arrives +X at vM)
    const a1 = b.addVertex({ pos: [2, 2.5, 2], band: 'overhead-plenum' })
    const a2 = b.addVertex({ pos: [2, 2.5, 3], band: 'overhead-plenum' })
    const a3 = b.addVertex({ pos: [3, 2.5, 3], band: 'overhead-plenum' })
    const a4 = b.addVertex({ pos: [3, 2.5, 4], band: 'overhead-plenum' })
    const vM = b.addVertex({ pos: [5, 2.5, 4], band: 'overhead-plenum' })
    b.connectUndirected(vS, a1)
    b.connectUndirected(a1, a2)
    b.connectUndirected(a2, a3)
    b.connectUndirected(a3, a4)
    b.connectUndirected(a4, vM)

    // Path B (length 7.6 m > 6.0 m, only 180 deg bends, ALSO arrives +X at vM!)
    const b1 = b.addVertex({ pos: [0.2, 2.5, 2], band: 'overhead-plenum' })
    const b2 = b.addVertex({ pos: [0.2, 2.5, 4], band: 'overhead-plenum' })
    b.connectUndirected(vS, b1)
    b.connectUndirected(b1, b2)
    b.connectUndirected(b2, vM)

    // Shared suffix from vM adding 180 deg bends
    const s1 = b.addVertex({ pos: [7, 2.5, 4], band: 'overhead-plenum' })
    const s2 = b.addVertex({ pos: [7, 2.5, 6], band: 'overhead-plenum' })
    const vG = b.addVertex({ pos: [8, 2.5, 6], band: 'overhead-plenum' })
    b.connectUndirected(vM, s1)
    b.connectUndirected(s1, s2)
    b.connectUndirected(s2, vG)

    const graph = b.build({ levelHeightM: 2.7, ceilingPlenumY: 2.5 })

    // Block direct splices from S/G to middle nodes using a thin barrier box around the gap
    occupancy.reserveBox({
      id: 'divider-1',
      nodeId: 'divider-1',
      trade: 'structural',
      kind: 'structural-column',
      aabb: { minX: 4.5, maxX: 6.5, minY: 2.0, maxY: 3.0, minZ: 1.5, maxZ: 3.5 },
      clearanceM: 0.05,
    })

    const res = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        from: [1, 2.5, 2],
        to: [8, 2.5, 6],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.02,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
        maxBendDegrees: 360,
      },
    })

    expect(res.ok).toBe(true)
    expect(res.bendDegrees).toBeLessThanOrEqual(360)
    // Must have chosen Path B through x = 0.2 rather than pruning it behind Path A at vM
    expect(res.path.some((pt) => Math.abs(pt[0] - 0.2) < 0.05)).toBe(true)
  })

  test('BUG-K23-08: gravity-slope lands cleanly on to[1] without overshooting subFloorY and respects grade beams', () => {
    const nodes = makeRectHouseNodes({ width: 10, depth: 8, height: 2.7 })
    const anatomy = compileBuildingAnatomy(nodes)

    const b = createGraphBuilder()
    const xs = [1, 5, 9]
    const zs = [1, 5]
    const ids: number[][] = xs.map((x) =>
      zs.map((z) => b.addVertex({ pos: [x, -0.35, z], band: 'under-slab' })),
    )
    for (let ix = 0; ix < xs.length; ix++) {
      for (let iz = 0; iz < zs.length; iz++) {
        if (ix + 1 < xs.length) b.connectUndirected(ids[ix]![iz]!, ids[ix + 1]![iz]!)
        if (iz + 1 < zs.length) b.connectUndirected(ids[ix]![iz]!, ids[ix]![iz + 1]!)
      }
    }
    const graph = b.build({ levelHeightM: 2.7, ceilingPlenumY: 2.5, subFloorY: -0.35 })

    // 1. Horizontal-at-target drain (`to[1] === subFloorY = -0.35`): must start sloped run at -0.10 and land cleanly at -0.35
    const cleanTarget = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'plumbing',
        from: [1, 0.45, 1],
        to: [9, -0.35, 5],
        halfXZ: 0.03,
        halfY: 0.03,
        clearanceM: 0.03,
        allowedBands: ['under-slab'],
        mode: 'gravity-slope',
        minSlopeInPerFt: 0.25,
      },
    })

    expect(cleanTarget.ok).toBe(true)
    expect(cleanTarget.slopeInPerFt).toBeCloseTo(0.25, 2)
    const endY = cleanTarget.path[cleanTarget.path.length - 1]![1]
    expect(endY).toBeCloseTo(-0.35, 3)
    for (const pt of cleanTarget.path) {
      expect(pt[1]).toBeGreaterThanOrEqual(-0.35 - 0.002)
    }

    // 2. Grade beam blocking the sloped elevation ([-0.30 .. -0.05] across x=5) must be detected & reported as clash + ok: false
    const gradeBeamOccupancy = new TradeOccupancyGrid()
    gradeBeamOccupancy.reserveBox({
      id: 'gb-1',
      nodeId: 'grade-beam-1',
      trade: 'structural',
      kind: 'structural-beam',
      aabb: { minX: 4.7, maxX: 5.3, minY: -0.3, maxY: -0.05, minZ: 0, maxZ: 8 },
      clearanceM: 0.02,
    })

    const hitGradeBeam = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: gradeBeamOccupancy,
      request: {
        trade: 'plumbing',
        from: [1, 0.45, 1],
        to: [9, -0.35, 5],
        halfXZ: 0.03,
        halfY: 0.03,
        clearanceM: 0.03,
        allowedBands: ['under-slab'],
        mode: 'gravity-slope',
        minSlopeInPerFt: 0.25,
      },
    })

    expect(hitGradeBeam.clashObstacleIds).toContain('grade-beam-1')
    expect(hitGradeBeam.ok).toBe(false)

    // 3. Impossible uphill gravity request (`to[1] > from[1]`) must return ok: false
    const uphill = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'plumbing',
        from: [1, -0.35, 1],
        to: [9, 0.5, 1],
        halfXZ: 0.03,
        halfY: 0.03,
        clearanceM: 0.03,
        allowedBands: ['under-slab'],
        mode: 'gravity-slope',
        minSlopeInPerFt: 0.25,
      },
    })
    expect(uphill.ok).toBe(false)
  })

  test('BUG-K23-09: non-descending-vent over door reports openingHits & ok: false when tie-in clamps into door prism', () => {
    const nodes: Record<string, SceneNodeLike> = {
      level1: { id: 'level1', type: 'level', level: 0, elevation: 0, height: 2.7 },
      wNorth: { id: 'wNorth', type: 'wall', parentId: 'level1', start: [0, 0], end: [10, 0], height: 2.7, thickness: 0.14 },
      doorNorth: {
        id: 'doorNorth',
        type: 'door',
        parentId: 'wNorth',
        position: [5.0, 0, 0],
        width: 1.2,
        height: 2.1,
      },
    }
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1')
    const occupancy = new TradeOccupancyGrid()

    // Tie-in at y = 1.80 m (< door head 2.10 m): clamping top-plate (2.54 m) down to 1.80 m cuts through the door!
    const clampedIntoDoor = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [1.0, 0.45, 0.0],
        to: [9.0, 1.8, 0.0],
        halfXZ: 0.025,
        halfY: 0.025,
        clearanceM: 0.02,
        allowedBands: ['under-sill', 'mid-wall', 'top-plate'],
        mode: 'non-descending-vent',
        minHorizontalElevationM: 1.0124,
      },
    })

    expect(clampedIntoDoor.openingHits).toBeGreaterThan(0)
    expect(clampedIntoDoor.ok).toBe(false)

    // Tie-in at y = 2.30 m (> door head 2.10 m): clamping top-plate down to 2.30 m clears the door cleanly
    const overDoorClean = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [1.0, 0.45, 0.0],
        to: [9.0, 2.3, 0.0],
        halfXZ: 0.025,
        halfY: 0.025,
        clearanceM: 0.02,
        allowedBands: ['under-sill', 'mid-wall', 'top-plate'],
        mode: 'non-descending-vent',
        minHorizontalElevationM: 1.0124,
      },
    })

    expect(overDoorClean.openingHits).toBe(0)
    expect(overDoorClean.ok).toBe(true)

    // Impossible IPC 905.5 constraint where minHorizontalElevationM > tieInY must return ok: false
    const impossibleFloor = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [1.0, 0.45, 0.0],
        to: [3.0, 1.6, 0.0],
        halfXZ: 0.025,
        halfY: 0.025,
        clearanceM: 0.02,
        allowedBands: ['under-sill', 'mid-wall', 'top-plate'],
        mode: 'non-descending-vent',
        minHorizontalElevationM: 2.0,
      },
    })
    expect(impossibleFloor.ok).toBe(false)
  })

  test('BUG-K23-10: orthogonal mode rejects 3D sloped direct shortcut in overhead-plenum when dy >= 0.03', () => {
    const nodes = makeRectHouseNodes({ width: 10, depth: 8, height: 2.8, roofType: 'gable' })
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1')

    // Both endpoints are within 0.35 m of ceilingPlenumY (~2.64) and share z = 4, but differ by 0.30 m in Y!
    const yA = graph.ceilingPlenumY - 0.15
    const yB = graph.ceilingPlenumY + 0.15
    const res = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'hvac',
        from: [2.0, yA, 4.0],
        to: [8.0, yB, 4.0],
        halfXZ: 0.04,
        halfY: 0.04,
        clearanceM: 0.02,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
      },
    })

    expect(res.ok).toBe(true)
    // Must NEVER emit a single 3D sloped diagonal [2, yA, 4] -> [8, yB, 4]
    expect(res.path.length).toBeGreaterThanOrEqual(3)
    assertAllSegmentsOrthogonal(res.path)
  })

  test('BUG-K23-11: lateral stagger stays indoors on short exterior runs, keeps vertical transitions orthogonal, miters corners, and respects maxBendDegrees', () => {
    const nodes = makeRectHouseNodes({ width: 10, depth: 8, height: 2.7, roofType: 'gable' })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    // 1. Short (< 0.25 m) run along exterior wNorth (z = 0) with 0.12 m stagger must shift INWARD (z > 0), never outdoors (z < 0)
    const bShort = createGraphBuilder()
    const s0 = bShort.addVertex({ pos: [4.0, 1.15, 0], band: 'mid-wall', wallId: 'wNorth' })
    const s1 = bShort.addVertex({ pos: [4.1, 1.15, 0], band: 'mid-wall', wallId: 'wNorth' })
    const s2 = bShort.addVertex({ pos: [4.2, 1.15, 0], band: 'mid-wall', wallId: 'wNorth' })
    bShort.connectUndirected(s0, s1, { band: 'mid-wall', isWallEdge: true, wallId: 'wNorth' })
    bShort.connectUndirected(s1, s2, { band: 'mid-wall', isWallEdge: true, wallId: 'wNorth' })
    const shortGraph = bShort.build({ levelHeightM: 2.7, ceilingPlenumY: 2.54 })

    const shortStagger = routeInLegalCavities({
      anatomy,
      graph: shortGraph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [4.0, 1.15, 0],
        to: [4.2, 1.15, 0],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.01,
        allowedBands: ['mid-wall'],
        mode: 'orthogonal',
        lateralStaggerM: 0.12,
      },
    })

    expect(shortStagger.ok).toBe(true)
    expect(shortStagger.outdoorVoidViolation).toBe(false)
    for (const pt of shortStagger.path) {
      expect(pt[2]).toBeGreaterThanOrEqual(-0.001)
    }
    expect(shortStagger.path.some((pt) => pt[2] >= 0.11)).toBe(true)
    assertAllSegmentsOrthogonal(shortStagger.path)

    // 2. Vertical-riser entry & exit into staggered wall chase must be 100% orthogonal (no diagonal risers!)
    const fullGraph = compileLegalCavityGraph(anatomy, 'level1')
    const riserStagger = routeInLegalCavities({
      anatomy,
      graph: fullGraph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [2.0, 0.25, 0.0],
        to: [8.0, 0.25, 0.0],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.01,
        allowedBands: ['mid-wall'],
        mode: 'orthogonal',
        lateralStaggerM: 0.04,
      },
    })

    expect(riserStagger.ok).toBe(true)
    expect(riserStagger.path.some((pt) => pt[2] >= 0.035)).toBe(true)
    assertAllSegmentsOrthogonal(riserStagger.path)

    // 3. Two-wall corner (wNorth -> wEast) miters cleanly with strictly orthogonal segments
    const cornerStagger = routeInLegalCavities({
      anatomy,
      graph: fullGraph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [5.0, 1.15, 0.0],
        to: [10.0, 1.15, 4.0],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.01,
        allowedBands: ['mid-wall'],
        mode: 'orthogonal',
        lateralStaggerM: 0.04,
      },
    })

    expect(cornerStagger.ok).toBe(true)
    expect(cornerStagger.outdoorVoidViolation).toBe(false)
    assertAllSegmentsOrthogonal(cornerStagger.path)

    // 4. Stagger candidate rejected if it would exceed maxBendDegrees
    const bendCapped = routeInLegalCavities({
      anatomy,
      graph: shortGraph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [4.0, 1.15, 0],
        to: [4.2, 1.15, 0],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.01,
        allowedBands: ['mid-wall'],
        mode: 'orthogonal',
        lateralStaggerM: 0.12,
        maxBendDegrees: 90, // stagger adds 180 deg of stubs -> must reject stagger and keep 0 deg straight path
      },
    })

    expect(bendCapped.ok).toBe(true)
    expect(bendCapped.bendDegrees).toBeLessThanOrEqual(90)
  })

  test('BUG-K23-12: !allowDiagonals extraSeeds connect via axis-aligned L-bend corners with zero skewed diagonal edges', () => {
    // Multi-room layout with off-grid room centroids and partition pier projections
    const nodes = makeRectHouseNodes({
      width: 11.3,
      depth: 7.7,
      height: 2.7,
      roofType: 'gable',
      extraNodes: {
        wPart: {
          id: 'wPart',
          type: 'wall',
          parentId: 'level1',
          start: [4.15, 0],
          end: [4.15, 7.7],
          height: 2.7,
          thickness: 0.14,
        },
        roomWest: {
          id: 'roomWest',
          type: 'zone',
          parentId: 'level1',
          name: 'Office',
          polygon: [
            [0, 0],
            [4.15, 0],
            [4.15, 7.7],
            [0, 7.7],
          ],
        },
        roomEast: {
          id: 'roomEast',
          type: 'zone',
          parentId: 'level1',
          name: 'Studio',
          polygon: [
            [4.15, 0],
            [11.3, 0],
            [11.3, 7.7],
            [4.15, 7.7],
          ],
        },
      },
    })

    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1', { plenumGridStepM: 1.8 })

    const orthoBands = new Set<CavityBand>(['overhead-plenum', 'under-slab', 'crawlspace'])
    let checkedEdges = 0
    for (let u = 0; u < graph.vertices.length; u++) {
      const va = graph.vertices[u]!
      if (!orthoBands.has(va.band)) continue
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u || edge.isVerticalTransition) continue
        const vb = graph.vertices[edge.to]!
        if (vb.band !== va.band) continue
        checkedEdges++
        const dx = Math.abs(vb.pos[0] - va.pos[0])
        const dz = Math.abs(vb.pos[2] - va.pos[2])
        // Every intra-layer horizontal edge in orthogonal bands must be strictly axis-aligned
        expect(dx < 1e-3 || dz < 1e-3).toBe(true)
      }
    }
    expect(checkedEdges).toBeGreaterThan(20)
  })

  test('OPT-K23-01..03: compiled graph stores envelope & minBaseWeight metadata and never skips static checks when request exceeds compiled envelope', () => {
    const nodes = makeRectHouseNodes({
      width: 10,
      depth: 8,
      height: 2.7,
      roofType: 'flat',
      pitch: 0,
    })
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1', {
      halfXZ: 0.02,
      halfY: 0.02,
      roofClearanceM: 0.14,
    })

    expect(graph.compiledHalfXZ).toBe(0.02)
    expect(graph.compiledHalfY).toBe(0.02)
    expect(graph.compiledRoofClearanceM).toBe(0.14)
    expect(graph.minBaseWeight).toBeDefined()
    expect(graph.minBaseWeight!).toBeGreaterThan(0)
    expect(graph.minBaseWeight!).toBeLessThanOrEqual(1.0)

    // Route with larger halfY (0.15 > compiledHalfY 0.02): compiled plenum at y=2.54 now violates 2.7m flat roof (2.54 + 0.15 + 0.14 = 2.83 > 2.7)!
    // Must NOT skip static roof check; must detect roofViolation and avoid plenum (or report ok: false if only plenum allowed).
    const plenumOnlyOversized = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'hvac',
        from: [2, 2.54, 2],
        to: [8, 2.54, 6],
        halfXZ: 0.15,
        halfY: 0.15,
        clearanceM: 0.03,
        roofClearanceM: 0.14,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
      },
    })

    expect(plenumOnlyOversized.roofViolation).toBe(true)
    expect(plenumOnlyOversized.ok).toBe(false)
  })

  test('DEF-P4-01: overhead-plenum routing checks opening prisms and detours around full-height glass door even within compiled envelope', () => {
    const nodes = makeRectHouseNodes({
      width: 10,
      depth: 8,
      height: 2.7,
      extraNodes: {
        wMid: {
          id: 'wMid',
          type: 'wall',
          parentId: 'level1',
          start: [5, 0],
          end: [5, 8],
          height: 2.7,
          thickness: 0.14,
        },
        tallGlassDoor: {
          id: 'tallGlassDoor',
          type: 'door',
          parentId: 'wMid',
          position: [4, 0, 0],
          width: 4.0,
          height: 2.68,
        },
      },
    })
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1', {
      halfXZ: 0.02,
      halfY: 0.02,
      roofClearanceM: 0.14,
    })

    const res = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'electrical',
        from: [2, 2.54, 4],
        to: [8, 2.54, 4],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.02,
        roofClearanceM: 0.14,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
      },
    })

    expect(res.ok).toBe(true)
    expect(res.openingHits).toBe(0)
  })

  test('DEF-P4-02: applyLateralStagger does not emit a 180-degree hairpin spike across collinear split walls', () => {
    const nodes: Record<string, SceneNodeLike> = {
      level1: { id: 'level1', type: 'level', level: 0, height: 2.7 },
      wN1: { id: 'wN1', type: 'wall', parentId: 'level1', start: [0, 0], end: [5, 0], height: 2.7, thickness: 0.14 },
      wN2: { id: 'wN2', type: 'wall', parentId: 'level1', start: [5, 0], end: [10, 0], height: 2.7, thickness: 0.14 },
      wE: { id: 'wE', type: 'wall', parentId: 'level1', start: [10, 0], end: [10, 8], height: 2.7, thickness: 0.14 },
      wS: { id: 'wS', type: 'wall', parentId: 'level1', start: [10, 8], end: [0, 8], height: 2.7, thickness: 0.14 },
      wW: { id: 'wW', type: 'wall', parentId: 'level1', start: [0, 8], end: [0, 0], height: 2.7, thickness: 0.14 },
    }
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1')

    const res = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: new TradeOccupancyGrid(),
      request: {
        trade: 'electrical',
        from: [2, 1.15, 0],
        to: [8, 1.15, 0],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.01,
        allowedBands: ['mid-wall'],
        mode: 'orthogonal',
        lateralStaggerM: 0.04,
        maxBendDegrees: 360,
      },
    })

    expect(res.ok).toBe(true)
    expect(res.bendDegrees).toBeLessThanOrEqual(180.5)
  })
})
