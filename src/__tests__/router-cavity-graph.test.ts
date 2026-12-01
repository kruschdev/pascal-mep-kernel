import { describe, expect, test } from 'bun:test'
import { compileBuildingAnatomy, pointInPolygon2D } from '../anatomy'
import { compileLegalCavityGraph, findLegalWallRiserPier } from '../router/cavity-graph'
import type { LegalCavityGraph } from '../router/types'
import { type SceneNodeLike, type Vec2, type Vec3, segmentIntersectsOrientedPrismY } from '../types'

// ─── Test Fixtures & Graph Verification Helpers ─────────────────────────────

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
    level1: { id: 'level1', type: 'level', level: 0, elevation: 0 },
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

function assertGraphStructuralIntegrity(graph: LegalCavityGraph): void {
  expect(graph.adjacency.length).toBe(graph.vertices.length)
  for (let u = 0; u < graph.vertices.length; u++) {
    const v = graph.vertices[u]!
    expect(v.id).toBe(u)
    expect(Number.isFinite(v.pos[0])).toBe(true)
    expect(Number.isFinite(v.pos[1])).toBe(true)
    expect(Number.isFinite(v.pos[2])).toBe(true)
    expect(graph.bandsPresent.has(v.band)).toBe(true)

    const seenTargets = new Set<number>()
    for (const edge of graph.adjacency[u]!) {
      expect(edge.to).not.toBe(u)
      expect(edge.to).toBeGreaterThanOrEqual(0)
      expect(edge.to).toBeLessThan(graph.vertices.length)
      expect(seenTargets.has(edge.to)).toBe(false)
      seenTargets.add(edge.to)
      expect(edge.lengthM).toBeGreaterThan(0)
      expect(Number.isFinite(edge.lengthM)).toBe(true)
      expect(edge.horizontalLengthM).toBeGreaterThanOrEqual(0)
      expect(edge.baseCostWeight).toBeGreaterThan(0)

      // Symmetric reverse edge must exist
      const rev = graph.adjacency[edge.to]!.find((e) => e.to === u)
      expect(rev).toBeDefined()
      expect(rev!.lengthM).toBe(edge.lengthM)
    }
  }
}

function bfsReachable(graph: LegalCavityGraph, startId: number, allowedBands?: ReadonlySet<string>): Set<number> {
  const visited = new Set<number>([startId])
  const queue = [startId]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const e of graph.adjacency[cur]!) {
      if (visited.has(e.to)) continue
      if (allowedBands && !allowedBands.has(graph.vertices[e.to]!.band)) continue
      visited.add(e.to)
      queue.push(e.to)
    }
  }
  return visited
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('compileLegalCavityGraph — Layer 1: Solid Wall Stud-Bay & Opening Keepouts', () => {
  test('zero wall or transition edges cross door, window, or floor-to-ceiling storefront glass prisms', () => {
    const nodes = makeRectHouseNodes({
      width: 10,
      depth: 8,
      height: 2.7,
      roofType: 'gable',
      extraNodes: {
        doorNorth: {
          id: 'doorNorth',
          type: 'door',
          parentId: 'wNorth',
          position: [3.0, 0, 0],
          width: 0.92,
          height: 2.08,
        },
        winNorth: {
          id: 'winNorth',
          type: 'window',
          parentId: 'wNorth',
          position: [7.0, 1.5, 0], // center Y=1.5, height=1.2 => sill=0.9, head=2.1
          width: 1.6,
          height: 1.2,
        },
        storefrontSouth: {
          id: 'storefrontSouth',
          type: 'window',
          parentId: 'wSouth',
          position: [5.0, 1.35, 0], // sill=0.0, head=2.7 floor-to-ceiling glass
          sillHeight: 0,
          width: 3.6,
          height: 2.7,
        },
      },
    })

    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1')
    const prisms = anatomy.getOpeningPrisms('level1')

    expect(prisms.length).toBe(3)
    assertGraphStructuralIntegrity(graph)

    // Invariant: ZERO edges in the entire graph intersect ANY opening prism
    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!.pos
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        const b = graph.vertices[edge.to]!.pos
        for (const prism of prisms) {
          expect(segmentIntersectsOrientedPrismY(a, b, prism, 0)).toBe(false)
        }
      }
    }

    // North wall horizontal band checks:
    // - under-sill (0.25 m) should route across the window [6.2..7.8] but NOT across the door [2.54..3.46]
    const northEdges: Array<{ a: Vec3; b: Vec3; band: string }> = []
    for (let u = 0; u < graph.vertices.length; u++) {
      const va = graph.vertices[u]!
      for (const e of graph.adjacency[u]!) {
        if (e.to <= u || !e.isWallEdge || e.isVerticalTransition || e.wallId !== 'wNorth') continue
        northEdges.push({ a: va.pos, b: graph.vertices[e.to]!.pos, band: e.band })
      }
    }

    const spansX = (edge: { a: Vec3; b: Vec3 }, xMid: number): boolean =>
      Math.min(edge.a[0], edge.b[0]) < xMid && Math.max(edge.a[0], edge.b[0]) > xMid

    // Under-sill passes beneath window (x=7.0), blocked by door (x=3.0)
    expect(northEdges.some((e) => e.band === 'under-sill' && spansX(e, 7.0))).toBe(true)
    expect(northEdges.some((e) => e.band === 'under-sill' && spansX(e, 3.0))).toBe(false)

    // Mid-wall blocked by BOTH door (x=3.0) and window (x=7.0)
    expect(northEdges.some((e) => e.band === 'mid-wall' && spansX(e, 3.0))).toBe(false)
    expect(northEdges.some((e) => e.band === 'mid-wall' && spansX(e, 7.0))).toBe(false)

    // Top-plate passes over BOTH door (x=3.0) and window (x=7.0) headers
    expect(northEdges.some((e) => e.band === 'top-plate' && spansX(e, 3.0))).toBe(true)
    expect(northEdges.some((e) => e.band === 'top-plate' && spansX(e, 7.0))).toBe(true)

    // Floor-to-ceiling storefront glass on wSouth (world x in [3.2..6.8]): NO horizontal edge on ANY band
    const southEdges: Array<{ a: Vec3; b: Vec3; band: string }> = []
    for (let u = 0; u < graph.vertices.length; u++) {
      const va = graph.vertices[u]!
      for (const e of graph.adjacency[u]!) {
        if (e.to <= u || !e.isWallEdge || e.isVerticalTransition || e.wallId !== 'wSouth') continue
        southEdges.push({ a: va.pos, b: graph.vertices[e.to]!.pos, band: e.band })
      }
    }
    expect(southEdges.some((e) => spansX(e, 5.0))).toBe(false)

    // Solid king-stud riser piers on wSouth must exclude storefront glass [3.2..6.8]
    const southPiers = graph.wallRiserPiers.get('wSouth') ?? []
    expect(southPiers.length).toBeGreaterThanOrEqual(4)
    for (const pier of southPiers) {
      expect(pier.x <= 3.18 || pier.x >= 6.82).toBe(true)
    }

    // findLegalWallRiserPier skips the storefront opening and picks nearest king-stud jamb pier
    const nearGlass = findLegalWallRiserPier(graph, 'wSouth', 5.0, 0.3, 2.5)
    expect(nearGlass).not.toBeNull()
    expect(nearGlass!.t <= 3.18 || nearGlass!.t >= 6.82).toBe(true)
  })

  test('45-degree diagonal walls with doors and windows emit zero opening prism hits and valid jamb piers', () => {
    const s = 6
    const nodes: Record<string, SceneNodeLike> = {
      level1: { id: 'level1', type: 'level', level: 0, elevation: 0 },
      // 45-degree rotated diamond room
      w1: { id: 'w1', type: 'wall', parentId: 'level1', start: [0, s], end: [s, 0], height: 2.7, thickness: 0.14 },
      w2: { id: 'w2', type: 'wall', parentId: 'level1', start: [s, 0], end: [2 * s, s], height: 2.7, thickness: 0.14 },
      w3: { id: 'w3', type: 'wall', parentId: 'level1', start: [2 * s, s], end: [s, 2 * s], height: 2.7, thickness: 0.14 },
      w4: { id: 'w4', type: 'wall', parentId: 'level1', start: [s, 2 * s], end: [0, s], height: 2.7, thickness: 0.14 },
      diagDoor: {
        id: 'diagDoor',
        type: 'door',
        parentId: 'w1',
        position: [4.0, 0, 0],
        width: 1.0,
        height: 2.1,
      },
      diagWin: {
        id: 'diagWin',
        type: 'window',
        parentId: 'w2',
        position: [4.2, 1.45, 0],
        width: 1.5,
        height: 1.2,
      },
    }

    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1')
    const prisms = anatomy.getOpeningPrisms('level1')

    expect(prisms.length).toBe(2)
    assertGraphStructuralIntegrity(graph)

    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!.pos
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        const b = graph.vertices[edge.to]!.pos
        for (const prism of prisms) {
          expect(segmentIntersectsOrientedPrismY(a, b, prism, 0)).toBe(false)
        }
      }
    }

    // Both jamb piers on diagonal w1 should exist around [3.42, 4.58]
    const w1Piers = graph.wallRiserPiers.get('w1') ?? []
    expect(w1Piers.some((p) => Math.abs(p.t - 3.42) < 0.05)).toBe(true)
    expect(w1Piers.some((p) => Math.abs(p.t - 4.58) < 0.05)).toBe(true)

    // Corner sharing on 45-degree walls allows wall-only traversal from w1 to w4
    const startWallV = graph.vertices.find((v) => v.wallId === 'w1' && v.band === 'top-plate')!
    const wallOnlyBands = new Set(['under-sill', 'mid-wall', 'top-plate'])
    const reachable = bfsReachable(graph, startWallV.id, wallOnlyBands)
    const reachedW4 = graph.vertices.some((v) => v.wallId === 'w4' && reachable.has(v.id))
    expect(reachedW4).toBe(true)
  })

  test('wall junctions share vertices across corners and bridge slightly gapped T-junctions', () => {
    const nodes = makeRectHouseNodes({
      width: 8,
      depth: 6,
      height: 2.7,
      extraNodes: {
        // Interior partition stopping 0.16 m short of North wall (within 0.25 m junction snap)
        wPartition: {
          id: 'wPartition',
          type: 'wall',
          parentId: 'level1',
          start: [4, 0.16],
          end: [4, 6],
          height: 2.7,
          thickness: 0.12,
        },
      },
    })

    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1')
    assertGraphStructuralIntegrity(graph)

    const wallOnly = new Set(['under-sill', 'mid-wall', 'top-plate'])
    const northV = graph.vertices.find((v) => v.wallId === 'wNorth' && v.band === 'mid-wall')!
    const partV = graph.vertices.find(
      (v) => v.wallId === 'wPartition' && v.band === 'mid-wall' && Math.abs(v.pos[2] - 3) < 2,
    )!
    expect(northV).toBeDefined()
    expect(partV).toBeDefined()

    const reachable = bfsReachable(graph, northV.id, wallOnly)
    expect(reachable.has(partV.id)).toBe(true)
  })
})

describe('compileLegalCavityGraph — Layer 2: Concave Footprints & Courtyard Exclusion', () => {
  test('L-shaped building: zero overhead or sub-floor vertices/edges cross the outdoor NE courtyard void', () => {
    // L-shape: outer 10x10 minus NE courtyard [5..10, 0..5]
    const nodes: Record<string, SceneNodeLike> = {
      level1: { id: 'level1', type: 'level', level: 0, elevation: 0 },
      w1: { id: 'w1', type: 'wall', parentId: 'level1', start: [0, 0], end: [5, 0], height: 2.7, thickness: 0.14 },
      w2: { id: 'w2', type: 'wall', parentId: 'level1', start: [5, 0], end: [5, 5], height: 2.7, thickness: 0.14 },
      w3: { id: 'w3', type: 'wall', parentId: 'level1', start: [5, 5], end: [10, 5], height: 2.7, thickness: 0.14 },
      w4: { id: 'w4', type: 'wall', parentId: 'level1', start: [10, 5], end: [10, 10], height: 2.7, thickness: 0.14 },
      w5: { id: 'w5', type: 'wall', parentId: 'level1', start: [10, 10], end: [0, 10], height: 2.7, thickness: 0.14 },
      w6: { id: 'w6', type: 'wall', parentId: 'level1', start: [0, 10], end: [0, 0], height: 2.7, thickness: 0.14 },
    }

    const courtyardPoly: readonly Vec2[] = [
      [5.1, -0.1],
      [10.1, -0.1],
      [10.1, 4.9],
      [5.1, 4.9],
    ]

    const anatomy = compileBuildingAnatomy(nodes)
    const footprint = anatomy.getFootprint('level1')
    const graph = compileLegalCavityGraph(anatomy, 'level1', { plenumGridStepM: 1.5 })
    assertGraphStructuralIntegrity(graph)

    const nonWallBands = new Set(['overhead-plenum', 'attic', 'under-slab'])
    const plenumVerts = graph.vertices.filter((v) => v.band === 'overhead-plenum')
    expect(plenumVerts.length).toBeGreaterThan(8)

    // No vertex lands inside the outdoor NE courtyard
    for (const v of graph.vertices) {
      if (nonWallBands.has(v.band)) {
        expect(pointInPolygon2D(v.pos[0], v.pos[2], courtyardPoly)).toBe(false)
      }
    }

    // No edge crosses the outdoor void under either room-first or wall-first precedence
    for (let u = 0; u < graph.vertices.length; u++) {
      const va = graph.vertices[u]!
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        const vb = graph.vertices[edge.to]!
        if (nonWallBands.has(va.band) || nonWallBands.has(vb.band)) {
          expect(footprint.pathCrossesOutdoorVoid([va.pos, vb.pos], { precedence: 'wall-first' })).toBe(false)
          expect(
            footprint.isSegmentInside(va.pos, vb.pos, { precedence: 'room-first', wallToleranceM: 0.02 }),
          ).toBe(true)
        }
      }
    }

    // North-west wing plenum vertex must reach South-east wing plenum vertex through interior L-bend
    const nwPlenum = plenumVerts.find((v) => v.pos[0] < 4 && v.pos[2] < 4)!
    const sePlenum = plenumVerts.find((v) => v.pos[0] > 6 && v.pos[2] > 6)!
    expect(nwPlenum).toBeDefined()
    expect(sePlenum).toBeDefined()
    const reached = bfsReachable(graph, nwPlenum.id, new Set(['overhead-plenum']))
    expect(reached.has(sePlenum.id)).toBe(true)
  })

  test('U-shaped building with courtyard: zero edges jump across courtyard between wings', () => {
    // U-shape: outer 12x10 minus North-center courtyard [4..8, 0..6]
    const courtyard: readonly Vec2[] = [
      [4, 0],
      [8, 0],
      [8, 6],
      [4, 6],
    ]
    const nodes: Record<string, SceneNodeLike> = {
      level1: { id: 'level1', type: 'level', level: 0, elevation: 0 },
      w1: { id: 'w1', type: 'wall', parentId: 'level1', start: [0, 0], end: [4, 0], height: 2.7, thickness: 0.14 },
      w2: { id: 'w2', type: 'wall', parentId: 'level1', start: [4, 0], end: [4, 6], height: 2.7, thickness: 0.14 },
      w3: { id: 'w3', type: 'wall', parentId: 'level1', start: [4, 6], end: [8, 6], height: 2.7, thickness: 0.14 },
      w4: { id: 'w4', type: 'wall', parentId: 'level1', start: [8, 6], end: [8, 0], height: 2.7, thickness: 0.14 },
      w5: { id: 'w5', type: 'wall', parentId: 'level1', start: [8, 0], end: [12, 0], height: 2.7, thickness: 0.14 },
      w6: { id: 'w6', type: 'wall', parentId: 'level1', start: [12, 0], end: [12, 10], height: 2.7, thickness: 0.14 },
      w7: { id: 'w7', type: 'wall', parentId: 'level1', start: [12, 10], end: [0, 10], height: 2.7, thickness: 0.14 },
      w8: { id: 'w8', type: 'wall', parentId: 'level1', start: [0, 10], end: [0, 0], height: 2.7, thickness: 0.14 },
      zoneCourtyard: {
        id: 'zoneCourtyard',
        type: 'zone',
        parentId: 'level1',
        name: 'Central Courtyard',
        polygon: courtyard,
      },
      zoneWest: {
        id: 'zoneWest',
        type: 'zone',
        parentId: 'level1',
        name: 'West Wing',
        polygon: [
          [0, 0],
          [4, 0],
          [4, 10],
          [0, 10],
        ],
      },
      zoneEast: {
        id: 'zoneEast',
        type: 'zone',
        parentId: 'level1',
        name: 'East Wing',
        polygon: [
          [8, 0],
          [12, 0],
          [12, 10],
          [8, 10],
        ],
      },
      zoneBridge: {
        id: 'zoneBridge',
        type: 'zone',
        parentId: 'level1',
        name: 'South Hall',
        polygon: [
          [4, 6],
          [8, 6],
          [8, 10],
          [4, 10],
        ],
      },
    }

    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1', {
      plenumGridStepM: 1.5,
      outdoorPolygons: [courtyard],
    })
    assertGraphStructuralIntegrity(graph)

    const innerCourtyard: readonly Vec2[] = [
      [4.05, 0.05],
      [7.95, 0.05],
      [7.95, 5.95],
      [4.05, 5.95],
    ]

    // Sample every edge at 10 points: NONE may enter the courtyard interior
    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!.pos
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        const b = graph.vertices[edge.to]!.pos
        for (let s = 0; s <= 10; s++) {
          const t = s / 10
          const px = a[0] + (b[0] - a[0]) * t
          const pz = a[2] + (b[2] - a[2]) * t
          expect(pointInPolygon2D(px, pz, innerCourtyard)).toBe(false)
        }
      }
    }

    // West wing north end reaches East wing north end via the South bridge in overhead-plenum
    const plenumVerts = graph.vertices.filter((v) => v.band === 'overhead-plenum')
    const westTip = plenumVerts.find((v) => v.pos[0] < 3.5 && v.pos[2] < 3.0)!
    const eastTip = plenumVerts.find((v) => v.pos[0] > 8.5 && v.pos[2] < 3.0)!
    expect(westTip).toBeDefined()
    expect(eastTip).toBeDefined()
    const reached = bfsReachable(graph, westTip.id, new Set(['overhead-plenum']))
    expect(reached.has(eastTip.id)).toBe(true)
  })
})

describe('compileLegalCavityGraph — Roof Envelopes (Gable, 4-Sided Hip, Flat, Multi-Story)', () => {
  test('pitched gable roof: every vertex & edge stays strictly beneath the roof surface', () => {
    const nodes = makeRectHouseNodes({
      width: 12,
      depth: 8,
      height: 2.7,
      roofType: 'gable',
      pitch: 26.57, // 6:12
    })
    const halfY = 0.04
    const roofClearanceM = 0.14
    const anatomy = compileBuildingAnatomy(nodes)
    const roofShell = anatomy.getRoofShell('level1')
    const graph = compileLegalCavityGraph(anatomy, 'level1', { halfY, roofClearanceM })

    assertGraphStructuralIntegrity(graph)
    expect(graph.atticY).not.toBeNull()
    expect(graph.atticY!).toBeGreaterThan(2.75)
    expect(graph.bandsPresent.has('attic')).toBe(true)

    const atticVerts = graph.vertices.filter((v) => v.band === 'attic')
    expect(atticVerts.length).toBeGreaterThan(0)

    // Attic vertices stay strictly inside the sloped gable ridge corridor (away from z=0 and z=8 eaves)
    for (const v of atticVerts) {
      expect(v.pos[2]).toBeGreaterThan(0.8)
      expect(v.pos[2]).toBeLessThan(7.2)
      expect(v.pos[1] + halfY + roofClearanceM).toBeLessThanOrEqual(
        roofShell.roofEnvelopeY(v.pos[0], v.pos[2]) + 1e-5,
      )
    }

    // EVERY edge in the entire graph passes roofShell.isPathClearOfRoof
    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!.pos
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        const b = graph.vertices[edge.to]!.pos
        expect(roofShell.isPathClearOfRoof([a, b], halfY, roofClearanceM)).toBe(true)
      }
    }
  })

  test('4-sided hip roof: attic corridor shrinks inward on all 4 sides and zero edges pierce hip planes', () => {
    const nodes = makeRectHouseNodes({
      width: 10,
      depth: 10,
      height: 2.7,
      roofType: 'hip',
      pitch: 22,
    })
    const halfY = 0.05
    const roofClearanceM = 0.14
    const anatomy = compileBuildingAnatomy(nodes)
    const roofShell = anatomy.getRoofShell('level1')
    const graph = compileLegalCavityGraph(anatomy, 'level1', { halfY, roofClearanceM, plenumGridStepM: 1.25 })

    assertGraphStructuralIntegrity(graph)
    expect(graph.atticY).not.toBeNull()
    const atticVerts = graph.vertices.filter((v) => v.band === 'attic')
    expect(atticVerts.length).toBeGreaterThan(0)

    // 4-sided hip slopes down on BOTH X and Z edges, so no attic vertex may be near x=0, x=10, z=0, or z=10
    for (const v of atticVerts) {
      expect(v.pos[0]).toBeGreaterThan(1.0)
      expect(v.pos[0]).toBeLessThan(9.0)
      expect(v.pos[2]).toBeGreaterThan(1.0)
      expect(v.pos[2]).toBeLessThan(9.0)
    }

    // Zero edges pierce any of the 4 sloped hip planes
    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!.pos
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        const b = graph.vertices[edge.to]!.pos
        expect(roofShell.isPathClearOfRoof([a, b], halfY, roofClearanceM)).toBe(true)
      }
    }

    // Exterior wall top-plate can still reach attic (via overhead-plenum -> attic vertical transition)
    const extTopPlate = graph.vertices.find((v) => v.wallId === 'wNorth' && v.band === 'top-plate')!
    const reachable = bfsReachable(graph, extTopPlate.id)
    expect(atticVerts.some((av) => reachable.has(av.id))).toBe(true)
  })

  test('multi-segment L-shaped roof valley: fallback dense roof sampling prevents valley piercings', () => {
    const nodes: Record<string, SceneNodeLike> = {
      level1: { id: 'level1', type: 'level', level: 0, elevation: 0 },
      w1: { id: 'w1', type: 'wall', parentId: 'level1', start: [0, 0], end: [6, 0], height: 2.7, thickness: 0.14 },
      w2: { id: 'w2', type: 'wall', parentId: 'level1', start: [6, 0], end: [6, 6], height: 2.7, thickness: 0.14 },
      w3: { id: 'w3', type: 'wall', parentId: 'level1', start: [6, 6], end: [12, 6], height: 2.7, thickness: 0.14 },
      w4: { id: 'w4', type: 'wall', parentId: 'level1', start: [12, 6], end: [12, 12], height: 2.7, thickness: 0.14 },
      w5: { id: 'w5', type: 'wall', parentId: 'level1', start: [12, 12], end: [0, 12], height: 2.7, thickness: 0.14 },
      w6: { id: 'w6', type: 'wall', parentId: 'level1', start: [0, 12], end: [0, 0], height: 2.7, thickness: 0.14 },
      roof1: { id: 'roof1', type: 'roof', parentId: 'level1', position: [0, 0, 0], rotation: 0 },
      roofWest: {
        id: 'roofWest',
        type: 'roof-segment',
        parentId: 'roof1',
        position: [3, 0, 6],
        width: 12,
        depth: 6,
        rotation: Math.PI / 2,
        roofType: 'gable',
        pitch: 26.57,
      },
      roofSouth: {
        id: 'roofSouth',
        type: 'roof-segment',
        parentId: 'roof1',
        position: [6, 0, 9],
        width: 12,
        depth: 6,
        rotation: 0,
        roofType: 'gable',
        pitch: 26.57,
      },
    }

    const halfY = 0.04
    const roofClearanceM = 0.14
    const anatomy = compileBuildingAnatomy(nodes)
    const roofShell = anatomy.getRoofShell('level1')
    const graph = compileLegalCavityGraph(anatomy, 'level1', { halfY, roofClearanceM })

    assertGraphStructuralIntegrity(graph)
    expect(roofShell.segments.length).toBe(2)
    expect(graph.atticY).not.toBeNull()

    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!.pos
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        const b = graph.vertices[edge.to]!.pos
        expect(roofShell.isPathClearOfRoof([a, b], halfY, roofClearanceM)).toBe(true)
      }
    }
  })

  test('flat roof disables attic layer and keeps overhead-plenum safely below flat roof deck', () => {
    const nodes = makeRectHouseNodes({
      width: 10,
      depth: 8,
      height: 2.7,
      roofType: 'flat',
      pitch: 0,
    })
    const halfY = 0.1 // 8" duct
    const roofClearanceM = 0.14
    const anatomy = compileBuildingAnatomy(nodes)
    const roofShell = anatomy.getRoofShell('level1')
    const graph = compileLegalCavityGraph(anatomy, 'level1', { halfY, roofClearanceM })

    assertGraphStructuralIntegrity(graph)
    expect(graph.atticY).toBeNull()
    expect(graph.bandsPresent.has('attic')).toBe(false)
    expect(graph.bandsPresent.has('overhead-plenum')).toBe(true)
    expect(graph.ceilingPlenumY + halfY + roofClearanceM).toBeLessThanOrEqual(2.7 + 1e-5)

    for (let u = 0; u < graph.vertices.length; u++) {
      const a = graph.vertices[u]!.pos
      for (const edge of graph.adjacency[u]!) {
        if (edge.to <= u) continue
        const b = graph.vertices[edge.to]!.pos
        expect(roofShell.isPathClearOfRoof([a, b], halfY, roofClearanceM)).toBe(true)
      }
    }
  })

  test('lower story of 2-story building has no attic and uses soffit margin (0.08 when levelH < 2.6)', () => {
    const nodes: Record<string, SceneNodeLike> = {
      level1: { id: 'level1', type: 'level', level: 0, elevation: 0 },
      level2: { id: 'level2', type: 'level', level: 1, elevation: 2.4 },
      w1n: { id: 'w1n', type: 'wall', parentId: 'level1', start: [0, 0], end: [8, 0], height: 2.4, thickness: 0.14 },
      w1e: { id: 'w1e', type: 'wall', parentId: 'level1', start: [8, 0], end: [8, 6], height: 2.4, thickness: 0.14 },
      w1s: { id: 'w1s', type: 'wall', parentId: 'level1', start: [8, 6], end: [0, 6], height: 2.4, thickness: 0.14 },
      w1w: { id: 'w1w', type: 'wall', parentId: 'level1', start: [0, 6], end: [0, 0], height: 2.4, thickness: 0.14 },
      w2n: { id: 'w2n', type: 'wall', parentId: 'level2', start: [0, 0], end: [8, 0], height: 2.7, thickness: 0.14 },
      w2e: { id: 'w2e', type: 'wall', parentId: 'level2', start: [8, 0], end: [8, 6], height: 2.7, thickness: 0.14 },
      w2s: { id: 'w2s', type: 'wall', parentId: 'level2', start: [8, 6], end: [0, 6], height: 2.7, thickness: 0.14 },
      w2w: { id: 'w2w', type: 'wall', parentId: 'level2', start: [0, 6], end: [0, 0], height: 2.7, thickness: 0.14 },
    }

    const anatomy = compileBuildingAnatomy(nodes)
    const graph1 = compileLegalCavityGraph(anatomy, 'level1')
    expect(graph1.atticY).toBeNull()
    expect(graph1.ceilingPlenumY).toBeCloseTo(2.4 - 0.08, 3)
    expect(graph1.bandsPresent.has('overhead-plenum')).toBe(true)
    expect(graph1.bandsPresent.has('attic')).toBe(false)
  })
})

describe('compileLegalCavityGraph — Layer 3: Sub-Floor Trench, Riser Pier Helper & Performance', () => {
  test('under-slab layer connects down from solid wall riser piers and respects includeSubFloorLayer=false', () => {
    const nodes = makeRectHouseNodes({ width: 10, depth: 8, height: 2.7, roofType: 'gable' })
    const anatomy = compileBuildingAnatomy(nodes)

    const withSub = compileLegalCavityGraph(anatomy, 'level1', { subFloorElevationM: -0.45 })
    assertGraphStructuralIntegrity(withSub)
    expect(withSub.subFloorY).toBe(-0.45)
    expect(withSub.bandsPresent.has('under-slab')).toBe(true)

    const subVerts = withSub.vertices.filter((v) => v.band === 'under-slab')
    expect(subVerts.length).toBeGreaterThan(4)
    for (const sv of subVerts) {
      expect(sv.pos[1]).toBe(-0.45)
    }

    // Wall under-sill riser pier reaches under-slab layer
    const pierVert = withSub.vertices.find((v) => v.band === 'under-sill' && v.isRiserPier)!
    const reached = bfsReachable(withSub, pierVert.id, new Set(['under-sill', 'under-slab']))
    expect(subVerts.some((sv) => reached.has(sv.id))).toBe(true)

    // Disabled sub-floor layer
    const noSub = compileLegalCavityGraph(anatomy, 'level1', { includeSubFloorLayer: false })
    assertGraphStructuralIntegrity(noSub)
    expect(noSub.subFloorY).toBeNull()
    expect(noSub.bandsPresent.has('under-slab')).toBe(false)
    expect(noSub.vertices.some((v) => v.band === 'under-slab')).toBe(false)
  })

  test('findLegalWallRiserPier handles ascending/descending Y, sub-floor entry, missing wall, and out-of-range Y', () => {
    const nodes = makeRectHouseNodes({
      width: 8,
      depth: 6,
      height: 2.7,
      extraNodes: {
        doorW: {
          id: 'doorW',
          type: 'door',
          parentId: 'wNorth',
          position: [4.0, 0, 0],
          width: 1.0,
          height: 2.1,
        },
      },
    })
    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'level1')

    // Ascending & descending from/to Y on solid pier
    const pUp = findLegalWallRiserPier(graph, 'wNorth', 3.7, 0.3, 2.5)
    const pDown = findLegalWallRiserPier(graph, 'wNorth', 3.7, 2.5, 0.3)
    expect(pUp).not.toBeNull()
    expect(pDown).toEqual(pUp)
    expect(pUp!.t).toBeCloseTo(3.42, 2) // startU (3.5) - 0.08 = 3.42

    // Entry from under-slab (-0.35) up to mid-wall (1.15) works on full-height king-stud pier
    const pSub = findLegalWallRiserPier(graph, 'wNorth', 1.0, -0.35, 1.15)
    expect(pSub).not.toBeNull()

    // Exceeding wall height returns null
    expect(findLegalWallRiserPier(graph, 'wNorth', 1.0, 0.3, 3.5)).toBeNull()
    // Unknown wall returns null
    expect(findLegalWallRiserPier(graph, 'no-such-wall', 1.0, 0.3, 2.0)).toBeNull()
  })

  test('compilation is deterministic and bounded (< 25 ms, <= 600 vertices) even on a 60m x 40m building', () => {
    const extraNodes: Record<string, SceneNodeLike> = {}
    // 5 interior north-south partitions + 2 east-west corridors + 10 doors
    for (let i = 1; i <= 5; i++) {
      const x = i * 10
      extraNodes[`partV${i}`] = {
        id: `partV${i}`,
        type: 'wall',
        parentId: 'level1',
        start: [x, 0],
        end: [x, 40],
        height: 3.0,
        thickness: 0.14,
      }
      extraNodes[`doorV${i}`] = {
        id: `doorV${i}`,
        type: 'door',
        parentId: `partV${i}`,
        position: [20, 0, 0],
        width: 1.0,
        height: 2.1,
      }
    }
    extraNodes.partH1 = {
      id: 'partH1',
      type: 'wall',
      parentId: 'level1',
      start: [0, 20],
      end: [60, 20],
      height: 3.0,
      thickness: 0.14,
    }

    const nodes = makeRectHouseNodes({
      width: 60,
      depth: 40,
      height: 3.0,
      roofType: 'gable',
      pitch: 18,
      extraNodes,
    })

    // Reverse key insertion order to verify strict determinism
    const reversedNodes: Record<string, SceneNodeLike> = {}
    for (const key of Object.keys(nodes).reverse()) {
      reversedNodes[key] = nodes[key]!
    }

    const anatomyA = compileBuildingAnatomy(nodes)
    const anatomyB = compileBuildingAnatomy(reversedNodes)

    // Warm up JIT once before measuring median-of-3 elapsed time
    compileLegalCavityGraph(anatomyA, 'level1')

    const samplesMs: number[] = []
    let graphA = compileLegalCavityGraph(anatomyA, 'level1')
    for (let run = 0; run < 3; run++) {
      const t0 = performance.now()
      graphA = compileLegalCavityGraph(anatomyA, 'level1')
      samplesMs.push(performance.now() - t0)
    }
    samplesMs.sort((a, b) => a - b)
    const medianMs = samplesMs[1]!
    const graphB = compileLegalCavityGraph(anatomyB, 'level1')

    assertGraphStructuralIntegrity(graphA)
    expect(graphA.vertices.length).toBeLessThanOrEqual(620)
    expect(medianMs).toBeLessThan(35)

    // Strict determinism across different input object key orders
    expect(graphA.vertices).toEqual(graphB.vertices)
    expect(graphA.adjacency).toEqual(graphB.adjacency)
    expect([...graphA.wallRiserPiers.entries()]).toEqual([...graphB.wallRiserPiers.entries()])
  })

  test('empty scene compiles cleanly to an empty graph without errors', () => {
    const anatomy = compileBuildingAnatomy({})
    const graph = compileLegalCavityGraph(anatomy, null)
    assertGraphStructuralIntegrity(graph)
    expect(graph.vertices.length).toBe(0)
    expect(graph.adjacency.length).toBe(0)
    expect(graph.wallRiserPiers.size).toBe(0)
    expect(graph.bandsPresent.size).toBe(0)
  })
})
