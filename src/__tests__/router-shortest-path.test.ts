import { describe, expect, test } from 'bun:test'
import { TradeOccupancyGrid, compileBuildingAnatomy } from '../anatomy'
import { routeInLegalCavities } from '../router/shortest-path'
import type {
  CavityBand,
  CavityEdge,
  CavityVertex,
  LegalCavityGraph,
} from '../router/types'
import type { SceneNodeLike, Vec3 } from '../types'

// ─── Self-Contained Fixture Builders (No dependency on cavity-graph.ts) ──────

function buildRectangularRoomNodes(opts: {
  readonly width?: number
  readonly depth?: number
  readonly wallHeight?: number
  readonly roofType?: 'gable' | 'flat'
  readonly roofPitch?: number
  readonly extraNodes?: Record<string, SceneNodeLike>
} = {}): Record<string, SceneNodeLike> {
  const w = opts.width ?? 10
  const d = opts.depth ?? 8
  const h = opts.wallHeight ?? 2.8
  const roofType = opts.roofType ?? 'gable'
  const roofPitch = opts.roofPitch ?? 35

  const nodes: Record<string, SceneNodeLike> = {
    'lvl-1': { id: 'lvl-1', type: 'level', level: 1, height: h },
    'wall-s': {
      id: 'wall-s',
      type: 'wall',
      parentId: 'lvl-1',
      start: [0, 0],
      end: [w, 0],
      height: h,
      thickness: 0.14,
    },
    'wall-e': {
      id: 'wall-e',
      type: 'wall',
      parentId: 'lvl-1',
      start: [w, 0],
      end: [w, d],
      height: h,
      thickness: 0.14,
    },
    'wall-n': {
      id: 'wall-n',
      type: 'wall',
      parentId: 'lvl-1',
      start: [w, d],
      end: [0, d],
      height: h,
      thickness: 0.14,
    },
    'wall-w': {
      id: 'wall-w',
      type: 'wall',
      parentId: 'lvl-1',
      start: [0, d],
      end: [0, 0],
      height: h,
      thickness: 0.14,
    },
    'roof-1': {
      id: 'roof-1',
      type: 'roof-segment',
      parentId: 'lvl-1',
      roofType,
      pitch: roofPitch,
      width: w,
      depth: d,
      position: [w / 2, 0, d / 2],
      overhang: 0.35,
    },
    ...(opts.extraNodes ?? {}),
  }
  return nodes
}

type GraphBuilder = {
  addVertex: (v: Omit<CavityVertex, 'id'>) => number
  connectUndirected: (
    a: number,
    b: number,
    opts?: {
      readonly band?: CavityBand
      readonly isWallEdge?: boolean
      readonly wallId?: string
      readonly baseCostWeight?: number
    },
  ) => void
  build: (meta: {
    readonly levelId?: string | null
    readonly levelHeightM?: number
    readonly ceilingPlenumY?: number
    readonly atticY?: number | null
    readonly subFloorY?: number | null
  }) => LegalCavityGraph
}

function createFixtureGraphBuilder(): GraphBuilder {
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
    const band = opts?.band ?? vertices[v]!.band
    adjacency[u]!.push({
      to: v,
      lengthM,
      horizontalLengthM,
      band,
      isWallEdge: opts?.isWallEdge ?? false,
      isVerticalTransition: horizontalLengthM < 0.05 && Math.abs(pv[1] - pu[1]) > 0.05,
      ...(opts?.wallId ? { wallId: opts.wallId } : {}),
      baseCostWeight: opts?.baseCostWeight ?? 1.0,
    })
  }

  const connectUndirected: GraphBuilder['connectUndirected'] = (a, b, opts) => {
    addDirected(a, b, opts)
    addDirected(b, a, opts)
  }

  const build: GraphBuilder['build'] = (meta) => {
    const bandsPresent = new Set<CavityBand>()
    for (const v of vertices) bandsPresent.add(v.band)
    return {
      levelId: meta.levelId ?? 'lvl-1',
      levelHeightM: meta.levelHeightM ?? 2.8,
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

/** Build a 2D orthogonal grid graph at a fixed elevation `y` in `band`. */
function buildPlanarGridGraph(params: {
  readonly xs: readonly number[]
  readonly zs: readonly number[]
  readonly y: number
  readonly band: CavityBand
  readonly levelHeightM?: number
  readonly ceilingPlenumY?: number
  readonly atticY?: number | null
  readonly subFloorY?: number | null
}): LegalCavityGraph {
  const b = createFixtureGraphBuilder()
  const ids: number[][] = []
  for (let ix = 0; ix < params.xs.length; ix++) {
    const col: number[] = []
    for (let iz = 0; iz < params.zs.length; iz++) {
      col.push(
        b.addVertex({
          pos: [params.xs[ix]!, params.y, params.zs[iz]!],
          band: params.band,
        }),
      )
    }
    ids.push(col)
  }
  for (let ix = 0; ix < params.xs.length; ix++) {
    for (let iz = 0; iz < params.zs.length; iz++) {
      if (ix + 1 < params.xs.length) {
        b.connectUndirected(ids[ix]![iz]!, ids[ix + 1]![iz]!, { band: params.band })
      }
      if (iz + 1 < params.zs.length) {
        b.connectUndirected(ids[ix]![iz]!, ids[ix]![iz + 1]!, { band: params.band })
      }
    }
  }
  return b.build({
    levelHeightM: params.levelHeightM ?? 2.8,
    ceilingPlenumY: params.ceilingPlenumY ?? 2.5,
    atticY: params.atticY ?? (params.band === 'attic' ? params.y : null),
    subFloorY:
      params.subFloorY ??
      (params.band === 'under-slab' || params.band === 'crawlspace' ? params.y : null),
  })
}

function assertAllSegmentsFinite(path: readonly Vec3[]): void {
  expect(path.length).toBeGreaterThanOrEqual(2)
  for (const pt of path) {
    expect(Number.isFinite(pt[0])).toBe(true)
    expect(Number.isFinite(pt[1])).toBe(true)
    expect(Number.isFinite(pt[2])).toBe(true)
  }
}

function assertAllSegmentsOrthogonal(path: readonly Vec3[], tol = 0.02): void {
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

// ─── Test Suite ──────────────────────────────────────────────────────────────

describe('routeInLegalCavities — constrained shortest-path solver', () => {
  test('orthogonal routing avoids structural beam & plumbing pipe via TradeOccupancyGrid without mutating graph', () => {
    const nodes = buildRectangularRoomNodes({
      extraNodes: {
        // Structural beam across middle corridor (z = 4) at x = 5, y = 2.5
        'beam-mid': {
          id: 'beam-mid',
          type: 'structural:beam',
          parentId: 'lvl-1',
          start: [5, 2.5, 3.0],
          end: [5, 2.5, 5.0],
          widthIn: 6,
          depthIn: 12,
        },
        // Plumbing pipe blocking upper corridor (z = 6) at x = 5, y = 2.5
        'pipe-upper': {
          id: 'pipe-upper',
          type: 'plumbing:pipe-run',
          parentId: 'lvl-1',
          nominalSize: '3"',
          path: [
            [5, 2.5, 5.2],
            [5, 2.5, 7.2],
          ],
        },
      },
    })

    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = anatomy.createOccupancyGrid('lvl-1', { forTrade: 'hvac' })
    const graph = buildPlanarGridGraph({
      xs: [1, 3, 5, 7, 9],
      zs: [2, 4, 6],
      y: 2.5,
      band: 'overhead-plenum',
    })

    const origVertexCount = graph.vertices.length
    const origEdgeCounts = graph.adjacency.map((list) => list.length)

    const result = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'hvac',
        from: [1, 2.5, 4],
        to: [9, 2.5, 4],
        halfXZ: 0.1,
        halfY: 0.08,
        clearanceM: 0.05,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
      },
    })

    // Zero graph mutation invariant
    expect(graph.vertices.length).toBe(origVertexCount)
    expect(graph.adjacency.map((list) => list.length)).toEqual(origEdgeCounts)

    expect(result.ok).toBe(true)
    expect(result.clashObstacleIds).toEqual([])
    expect(result.openingHits).toBe(0)
    expect(result.roofViolation).toBe(false)
    expect(result.outdoorVoidViolation).toBe(false)
    expect(result.avoidedObstacleIds).toContain('beam-mid')
    expect(result.bandsUsed).toContain('overhead-plenum')

    assertAllSegmentsFinite(result.path)
    assertAllSegmentsOrthogonal(result.path)

    // Detoured through the unobstructed lower corridor (z = 2)
    expect(result.path.some((pt) => Math.abs(pt[2] - 2) < 0.05)).toBe(true)
    expect(result.elbowCount).toBeGreaterThanOrEqual(2)
    expect(result.bendDegrees).toBeGreaterThanOrEqual(180)
  })

  test('multi-trade priority reservation (INV-MEP-07): plumbing reserves A -> hvac routes B -> electrical routes C', () => {
    const nodes = buildRectangularRoomNodes({ width: 10, depth: 8, wallHeight: 2.8 })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    // 3 parallel corridors: A (z=2), B (z=4), C (z=6) spanning x=2..8, connected at x=2 and x=8
    const graph = buildPlanarGridGraph({
      xs: [2, 5, 8],
      zs: [2, 4, 6],
      y: 2.5,
      band: 'overhead-plenum',
    })

    // Run 1: Plumbing claims Corridor A (z = 2) and reserves it
    const run1 = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'plumbing',
        runId: 'plumb-corridor-1',
        from: [2, 2.5, 2],
        to: [8, 2.5, 2],
        halfXZ: 0.06,
        halfY: 0.06,
        clearanceM: 0.06,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
        reserveOnCommit: true,
      },
    })

    expect(run1.ok).toBe(true)
    expect(run1.reservationId).toBeDefined()
    expect(run1.clashObstacleIds).toEqual([])
    expect(run1.path.every((pt) => Math.abs(pt[2] - 2) < 0.05)).toBe(true)

    // Run 2: HVAC targets the same optimal Corridor A line (z = 2), must route around Run 1 via Corridor B (z = 4)
    const run2 = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'hvac',
        runId: 'hvac-corridor-2',
        from: [1.2, 2.5, 2],
        to: [8.8, 2.5, 2],
        halfXZ: 0.1,
        halfY: 0.08,
        clearanceM: 0.06,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
        reserveOnCommit: true,
      },
    })

    expect(run2.ok).toBe(true)
    expect(run2.reservationId).toBeDefined()
    expect(run2.clashObstacleIds).toEqual([])
    expect(run2.avoidedObstacleIds).toContain('plumb-corridor-1')
    expect(run2.path.some((pt) => Math.abs(pt[2] - 4) < 0.05)).toBe(true)

    // Run 3: Electrical also targets Corridor A (z = 2), must route around BOTH Run 1 & Run 2 via Corridor C (z = 6)
    const run3 = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        runId: 'elec-corridor-3',
        from: [0.6, 2.5, 2],
        to: [9.4, 2.5, 2],
        halfXZ: 0.03,
        halfY: 0.03,
        clearanceM: 0.05,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
        reserveOnCommit: true,
      },
    })

    expect(run3.ok).toBe(true)
    expect(run3.reservationId).toBeDefined()
    expect(run3.clashObstacleIds).toEqual([])
    expect(run3.avoidedObstacleIds).toContain('plumb-corridor-1')
    expect(run3.avoidedObstacleIds).toContain('hvac-corridor-2')
    expect(run3.path.some((pt) => Math.abs(pt[2] - 6) < 0.05)).toBe(true)

    // Cross-verify Run 3 has zero clashes against both earlier reservations
    const verifyRun3Clashes = occupancy.detectPathClashes(run3.path, {
      halfXZ: 0.03,
      halfY: 0.03,
      extraClearanceM: 0.05,
      ignoreNodeIds: new Set(['elec-corridor-3']),
    })
    expect(verifyRun3Clashes).toEqual([])
  })

  test('gravity-slope enforces strict monotonic 0.25"/ft fall with zero uphill segments', () => {
    const nodes = buildRectangularRoomNodes({ width: 10, depth: 8, wallHeight: 2.8 })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    const graph = buildPlanarGridGraph({
      xs: [1, 5, 9],
      zs: [1, 5],
      y: -0.35,
      band: 'under-slab',
      subFloorY: -0.35,
    })

    // Fixture above floor (y = 0.45) dropping into under-slab trench and draining to deep main (y = -0.75)
    const result = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [1, 0.45, 1],
        to: [9, -0.75, 5],
        halfXZ: 0.03,
        halfY: 0.03,
        clearanceM: 0.05,
        allowedBands: ['under-slab'],
        mode: 'gravity-slope',
        minSlopeInPerFt: 0.25,
      },
    })

    expect(result.ok).toBe(true)
    expect(result.clashObstacleIds).toEqual([])
    expect(result.slopeInPerFt).toBeDefined()
    expect(Math.abs(result.slopeInPerFt! - 0.25)).toBeLessThan(0.005)

    assertAllSegmentsFinite(result.path)

    // Zero uphill segments anywhere along the entire drain run
    const expectedRatio = 0.25 / 12
    for (let i = 1; i < result.path.length; i++) {
      const a = result.path[i - 1]!
      const b = result.path[i]!
      const dy = b[1] - a[1]
      expect(dy).toBeLessThanOrEqual(0.002)
      const hDist = Math.hypot(b[0] - a[0], b[2] - a[2])
      if (hDist > 0.05) {
        const dropPerM = -dy / hDist
        expect(dropPerM).toBeGreaterThanOrEqual(expectedRatio - 1e-3)
      }
    }

    // Same nominal trench elevation endpoints: still slopes strictly downward with zero uphill jump
    const flatEndpoints = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [1, -0.35, 1],
        to: [9, -0.35, 1],
        halfXZ: 0.03,
        halfY: 0.03,
        clearanceM: 0.05,
        allowedBands: ['under-slab'],
        mode: 'gravity-slope',
        minSlopeInPerFt: 0.25,
      },
    })

    expect(flatEndpoints.ok).toBe(true)
    expect(flatEndpoints.slopeInPerFt).toBeCloseTo(0.25, 3)
    for (let i = 1; i < flatEndpoints.path.length; i++) {
      expect(flatEndpoints.path[i]![1] - flatEndpoints.path[i - 1]![1]).toBeLessThanOrEqual(0.002)
    }
    const lastY = flatEndpoints.path[flatEndpoints.path.length - 1]![1]
    expect(lastY).toBeCloseTo(-0.35 - 8 * (0.25 / 12), 3)
  })

  test('non-descending-vent enforces IPC 905.5 floor (>= floodRim + 0.1524 m) and IPC 905.2 no inverted-U trap', () => {
    const nodes = buildRectangularRoomNodes({ width: 10, depth: 8, wallHeight: 2.8 })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    // Wall chase along wall-s (z = 0) with 3 elevation bands: under-sill (0.45), mid-wall (1.45), top-plate (2.55)
    const b = createFixtureGraphBuilder()
    const xs = [1, 5, 9]
    const lowIds = xs.map((x) =>
      b.addVertex({ pos: [x, 0.45, 0], band: 'under-sill', wallId: 'wall-s', isRiserPier: true }),
    )
    const midIds = xs.map((x) =>
      b.addVertex({ pos: [x, 1.45, 0], band: 'mid-wall', wallId: 'wall-s', isRiserPier: true }),
    )
    const topIds = xs.map((x) =>
      b.addVertex({ pos: [x, 2.55, 0], band: 'top-plate', wallId: 'wall-s', isRiserPier: true }),
    )

    for (let i = 0; i < xs.length; i++) {
      b.connectUndirected(lowIds[i]!, midIds[i]!, { band: 'mid-wall', isWallEdge: true, wallId: 'wall-s' })
      b.connectUndirected(midIds[i]!, topIds[i]!, { band: 'top-plate', isWallEdge: true, wallId: 'wall-s' })
      if (i + 1 < xs.length) {
        b.connectUndirected(lowIds[i]!, lowIds[i + 1]!, { band: 'under-sill', isWallEdge: true, wallId: 'wall-s' })
        b.connectUndirected(midIds[i]!, midIds[i + 1]!, { band: 'mid-wall', isWallEdge: true, wallId: 'wall-s' })
        b.connectUndirected(topIds[i]!, topIds[i + 1]!, { band: 'top-plate', isWallEdge: true, wallId: 'wall-s' })
      }
    }

    const graph = b.build({ levelHeightM: 2.8, ceilingPlenumY: 2.55 })

    const floodRimM = 0.86
    const minHorizY = floodRimM + 0.1524 // 1.0124 m (IPC 905.5)
    const tieInY = 2.1

    const result = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [1, 0.45, 0],
        to: [9, tieInY, 0],
        halfXZ: 0.025,
        halfY: 0.025,
        clearanceM: 0.03,
        allowedBands: ['under-sill', 'mid-wall', 'top-plate'],
        mode: 'non-descending-vent',
        minHorizontalElevationM: minHorizY,
      },
    })

    expect(result.ok).toBe(true)
    assertAllSegmentsFinite(result.path)

    let sawHorizontal = false
    for (let i = 1; i < result.path.length; i++) {
      const a = result.path[i - 1]!
      const c = result.path[i]!
      // Strictly non-descending (IPC 905.2 — no inverted-U trap)
      expect(c[1]).toBeGreaterThanOrEqual(a[1] - 0.002)
      // Never exceeds tieInY
      expect(c[1]).toBeLessThanOrEqual(tieInY + 1e-3)
      const hDist = Math.hypot(c[0] - a[0], c[2] - a[2])
      if (hDist > 0.01) {
        sawHorizontal = true
        // Every horizontal segment sits >= floodRim + 0.1524 m (IPC 905.5)
        expect(a[1]).toBeGreaterThanOrEqual(minHorizY - 1e-3)
        expect(c[1]).toBeGreaterThanOrEqual(minHorizY - 1e-3)
      }
    }
    expect(sawHorizontal).toBe(true)
    expect(result.bandsUsed).not.toContain('under-sill')
    expect(result.bandsUsed).not.toContain('top-plate')

    // Even when ONLY top-plate (2.55 m > tieInY 2.10 m) is allowed, post-shaper clamps <= tieInY to prevent inverted-U
    const clampedResult = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'plumbing',
        from: [1, 0.45, 0],
        to: [9, tieInY, 0],
        halfXZ: 0.025,
        halfY: 0.025,
        clearanceM: 0.03,
        allowedBands: ['top-plate'],
        mode: 'non-descending-vent',
        minHorizontalElevationM: minHorizY,
      },
    })

    expect(clampedResult.ok).toBe(true)
    for (let i = 1; i < clampedResult.path.length; i++) {
      const a = clampedResult.path[i - 1]!
      const c = clampedResult.path[i]!
      expect(c[1]).toBeGreaterThanOrEqual(a[1] - 0.002)
      expect(c[1]).toBeLessThanOrEqual(tieInY + 1e-3)
      if (Math.hypot(c[0] - a[0], c[2] - a[2]) > 0.01) {
        expect(a[1]).toBeGreaterThanOrEqual(minHorizY - 1e-3)
        expect(c[1]).toBeGreaterThanOrEqual(minHorizY - 1e-3)
      }
    }
  })

  test('euclidean-cavity takes unobstructed diagonal shortcut in attic (shorter than Manhattan) while respecting risers & obstacles', () => {
    // 10m x 8m gable roof at 35 deg -> eaveY = 2.8, ridge at z = 4 reaches 2.8 + 4 * tan(35°) ≈ 5.60 m;
    // at z = 2 and z = 6 (2m from eave), roof height = 2.8 + 2 * tan(35°) ≈ 4.20 m -> plenty of clearance at y = 3.1 m.
    const nodes = buildRectangularRoomNodes({
      width: 10,
      depth: 8,
      wallHeight: 2.8,
      roofType: 'gable',
      roofPitch: 35,
    })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    // Orthogonal attic grid at y = 3.1 m
    const graph = buildPlanarGridGraph({
      xs: [2, 4, 6, 8],
      zs: [2, 4, 6],
      y: 3.1,
      band: 'attic',
      atticY: 3.1,
    })

    // 1. Direct attic-to-attic run: Manhattan is 6 + 4 = 10 m, Euclidean is hypot(6, 4) ≈ 7.2111 m
    const directAttic = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        from: [2, 3.1, 2],
        to: [8, 3.1, 6],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.03,
        allowedBands: ['attic'],
        mode: 'euclidean-cavity',
      },
    })

    expect(directAttic.ok).toBe(true)
    expect(directAttic.roofViolation).toBe(false)
    expect(directAttic.outdoorVoidViolation).toBe(false)
    expect(directAttic.lengthM).toBeCloseTo(Math.hypot(6, 4), 2)
    expect(directAttic.lengthM).toBeLessThan(8.0) // Strictly shorter than 10 m Manhattan
    expect(directAttic.bendDegrees).toBe(0)
    expect(directAttic.elbowCount).toBe(0)

    // 2. Wall-height endpoints rising into attic: risers remain vertical while attic traversal pulls diagonal
    const withRisers = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        from: [2, 1.2, 2],
        to: [8, 1.2, 6],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.03,
        allowedBands: ['attic'],
        mode: 'euclidean-cavity',
      },
    })

    expect(withRisers.ok).toBe(true)
    expect(withRisers.roofViolation).toBe(false)
    // Vertical up (1.9m) + attic diagonal (~7.211m) + vertical down (1.9m) ≈ 11.011m (vs 13.8m Manhattan)
    const expectedTotal = 1.9 + Math.hypot(6, 4) + 1.9
    expect(withRisers.lengthM).toBeCloseTo(expectedTotal, 2)
    expect(withRisers.path.some((pt) => Math.abs(pt[1] - 3.1) < 0.05)).toBe(true)
  })

  test('over-constrained irreducible endpoint clash returns deterministic ok: false and exact clashObstacleIds with zero NaN', () => {
    const nodes = buildRectangularRoomNodes({ width: 10, depth: 8, wallHeight: 2.8 })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    // Irreducible structural column encapsulating the goal endpoint [8, 2.5, 4]
    occupancy.reserveBox({
      id: 'col-blocker',
      nodeId: 'col-irreducible-1',
      trade: 'structural',
      kind: 'structural-column',
      aabb: {
        minX: 7.4,
        maxX: 8.6,
        minY: 0,
        maxY: 2.8,
        minZ: 3.4,
        maxZ: 4.6,
      },
      clearanceM: 0.05,
    })

    const graph = buildPlanarGridGraph({
      xs: [2, 5, 8],
      zs: [2, 4, 6],
      y: 2.5,
      band: 'overhead-plenum',
    })

    const result = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        from: [2, 2.5, 4],
        to: [8, 2.5, 4],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.03,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
      },
    })

    expect(result.ok).toBe(false)
    expect(result.clashObstacleIds).toContain('col-irreducible-1')
    expect(Number.isFinite(result.lengthM)).toBe(true)
    expect(Number.isFinite(result.horizontalLengthM)).toBe(true)
    expect(Number.isFinite(result.bendDegrees)).toBe(true)
    expect(Number.isFinite(result.elbowCount)).toBe(true)
    expect(result.lengthM).toBeGreaterThan(0)
    assertAllSegmentsFinite(result.path)
  })

  test('routes around wall window opening prisms with zero openingHits and respects preferWallFollowing & maxBendDegrees', () => {
    const nodes = buildRectangularRoomNodes({
      width: 10,
      depth: 8,
      wallHeight: 2.8,
      extraNodes: {
        // Large window centered at x = 5 on wall-s (sill = 0.9, head = 2.1)
        'win-1': {
          id: 'win-1',
          type: 'window',
          parentId: 'wall-s',
          position: [5, 1.5, 0],
          width: 2.4,
          height: 1.2,
        },
      },
    })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    // Wall bands along wall-s (z = 0): under-sill (0.45), mid-wall (1.50 — blocked by win-1), top-plate (2.55)
    // plus an open overhead-plenum bypass (z = 2.5)
    const b = createFixtureGraphBuilder()
    const xs = [1, 3, 7, 9]
    const lowIds = xs.map((x) =>
      b.addVertex({ pos: [x, 0.45, 0], band: 'under-sill', wallId: 'wall-s', isRiserPier: true }),
    )
    const midIds = xs.map((x) =>
      b.addVertex({ pos: [x, 1.5, 0], band: 'mid-wall', wallId: 'wall-s', isRiserPier: true }),
    )
    const topIds = xs.map((x) =>
      b.addVertex({ pos: [x, 2.55, 0], band: 'top-plate', wallId: 'wall-s', isRiserPier: true }),
    )
    const plenIds = xs.map((x) => b.addVertex({ pos: [x, 2.55, 2.5], band: 'overhead-plenum' }))

    for (let i = 0; i < xs.length; i++) {
      b.connectUndirected(lowIds[i]!, midIds[i]!, { band: 'mid-wall', isWallEdge: true, wallId: 'wall-s' })
      b.connectUndirected(midIds[i]!, topIds[i]!, { band: 'top-plate', isWallEdge: true, wallId: 'wall-s' })
      b.connectUndirected(topIds[i]!, plenIds[i]!, { band: 'overhead-plenum', isWallEdge: false })
      if (i + 1 < xs.length) {
        b.connectUndirected(lowIds[i]!, lowIds[i + 1]!, { band: 'under-sill', isWallEdge: true, wallId: 'wall-s' })
        b.connectUndirected(midIds[i]!, midIds[i + 1]!, { band: 'mid-wall', isWallEdge: true, wallId: 'wall-s' })
        b.connectUndirected(topIds[i]!, topIds[i + 1]!, { band: 'top-plate', isWallEdge: true, wallId: 'wall-s' })
        b.connectUndirected(plenIds[i]!, plenIds[i + 1]!, { band: 'overhead-plenum', isWallEdge: false })
      }
    }

    const graph = b.build({ levelHeightM: 2.8, ceilingPlenumY: 2.55 })

    const result = routeInLegalCavities({
      anatomy,
      graph,
      occupancy,
      request: {
        trade: 'electrical',
        from: [1, 1.5, 0],
        to: [9, 1.5, 0],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.02,
        allowedBands: ['under-sill', 'mid-wall', 'top-plate', 'overhead-plenum'],
        mode: 'orthogonal',
        maxBendDegrees: 360,
        preferWallFollowing: true,
      },
    })

    expect(result.ok).toBe(true)
    expect(result.openingHits).toBe(0)
    expect(result.bendDegrees).toBeLessThanOrEqual(360)
    // Stayed in the wall chase (under-sill or top-plate) rather than swinging out to open plenum
    expect(result.bandsUsed).not.toContain('overhead-plenum')
  })

  test('applies lateralStaggerM safely on wall chases and string-pulls euclidean-cavity around an attic obstacle', () => {
    const nodes = buildRectangularRoomNodes({
      width: 10,
      depth: 8,
      wallHeight: 2.8,
      roofType: 'gable',
      roofPitch: 35,
    })
    const anatomy = compileBuildingAnatomy(nodes)

    // 1. Parallel wall chase with lateralStaggerM
    const wallOccupancy = new TradeOccupancyGrid()
    const b = createFixtureGraphBuilder()
    const w0 = b.addVertex({ pos: [1, 1.4, 0], band: 'mid-wall', wallId: 'wall-s' })
    const w1 = b.addVertex({ pos: [5, 1.4, 0], band: 'mid-wall', wallId: 'wall-s' })
    const w2 = b.addVertex({ pos: [9, 1.4, 0], band: 'mid-wall', wallId: 'wall-s' })
    b.connectUndirected(w0, w1, { band: 'mid-wall', isWallEdge: true, wallId: 'wall-s' })
    b.connectUndirected(w1, w2, { band: 'mid-wall', isWallEdge: true, wallId: 'wall-s' })
    const wallGraph = b.build({ levelHeightM: 2.8, ceilingPlenumY: 2.55 })

    const staggered = routeInLegalCavities({
      anatomy,
      graph: wallGraph,
      occupancy: wallOccupancy,
      request: {
        trade: 'plumbing',
        from: [1, 1.4, 0],
        to: [9, 1.4, 0],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.02,
        allowedBands: ['mid-wall'],
        mode: 'orthogonal',
        lateralStaggerM: 0.04,
      },
    })

    expect(staggered.ok).toBe(true)
    expect(staggered.path.some((pt) => Math.abs(pt[2]) >= 0.035)).toBe(true)

    // 2. Attic euclidean-cavity with a central chimney/duct obstacle blocking the straight diagonal
    const atticOccupancy = new TradeOccupancyGrid()
    atticOccupancy.reserveBox({
      id: 'attic-chase-box',
      nodeId: 'chimney-chase-1',
      trade: 'structural',
      kind: 'structural-column',
      aabb: {
        minX: 4.5,
        maxX: 5.5,
        minY: 2.5,
        maxY: 4.5,
        minZ: 3.5,
        maxZ: 4.5,
      },
      clearanceM: 0.05,
    })

    const atticGraph = buildPlanarGridGraph({
      xs: [2, 4, 6, 8],
      zs: [2, 4, 6],
      y: 3.1,
      band: 'attic',
      atticY: 3.1,
    })

    const detourAttic = routeInLegalCavities({
      anatomy,
      graph: atticGraph,
      occupancy: atticOccupancy,
      request: {
        trade: 'electrical',
        from: [2, 3.1, 2],
        to: [8, 3.1, 6],
        halfXZ: 0.015,
        halfY: 0.015,
        clearanceM: 0.03,
        allowedBands: ['attic'],
        mode: 'euclidean-cavity',
      },
    })

    expect(detourAttic.ok).toBe(true)
    expect(detourAttic.clashObstacleIds).toEqual([])
    expect(detourAttic.avoidedObstacleIds).toContain('chimney-chase-1')
    expect(detourAttic.lengthM).toBeGreaterThan(Math.hypot(6, 4))
    expect(detourAttic.lengthM).toBeLessThan(10.0) // Still shorter than Manhattan (10 m) via taut string-pulling
  })

  test('handles empty/disconnected cavity graph gracefully without crashing or returning NaN', () => {
    const nodes = buildRectangularRoomNodes({ width: 10, depth: 8, wallHeight: 2.8 })
    const anatomy = compileBuildingAnatomy(nodes)
    const occupancy = new TradeOccupancyGrid()

    const emptyGraph: LegalCavityGraph = {
      levelId: 'lvl-1',
      levelHeightM: 2.8,
      vertices: [],
      adjacency: [],
      wallRiserPiers: new Map(),
      bandsPresent: new Set(),
      ceilingPlenumY: 2.5,
      atticY: null,
      subFloorY: null,
    }

    const res = routeInLegalCavities({
      anatomy,
      graph: emptyGraph,
      occupancy,
      request: {
        trade: 'electrical',
        from: [1, 2.5, 1],
        to: [7, 2.5, 5],
        halfXZ: 0.02,
        halfY: 0.02,
        clearanceM: 0.03,
        allowedBands: ['overhead-plenum'],
        mode: 'orthogonal',
      },
    })

    assertAllSegmentsFinite(res.path)
    expect(Number.isFinite(res.lengthM)).toBe(true)
    expect(res.ok).toBe(true)
  })
})
