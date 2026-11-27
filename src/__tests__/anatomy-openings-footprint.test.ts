import { describe, expect, test } from 'bun:test'
import {
  type CanonicalWall,
  classifyOpeningKind,
  countPathOpeningPrismHits,
  extractCanonicalWallOpenings,
  extractCanonicalWalls,
  extractLevelOpeningPrisms,
  findNearestWallToPoint,
} from '../anatomy/openings'
import {
  clipSegmentToPolygon2D,
  clusterLevelFootprints,
  compileLevelFootprint,
  computeLevelBounds,
  distancePointToSegment2D,
  extractBaseRoomPolygons,
  extractBoundedWallFaces,
  isOutdoorOrUnwalledSlab,
  isPointEnclosedByWalls,
  pointInPolygon2D,
  polygonArea2D,
  polygonAreaAndCentroid,
  polygonBounds2D,
} from '../anatomy/footprint'
import { SQM_TO_SQFT, type SceneNodeLike, type Vec2, segmentIntersectsOrientedPrismY } from '../types'

function makeWall(
  id: string,
  start: Vec2,
  end: Vec2,
  opts: Partial<SceneNodeLike> = {},
): SceneNodeLike {
  return {
    id,
    type: 'wall',
    parentId: 'lvl-1',
    start,
    end,
    height: 2.7,
    thickness: 0.14,
    ...opts,
  }
}

function makeUShapeScene(): Record<string, SceneNodeLike> {
  // Concave U-shaped building:
  // Outer footprint: X in [0, 12], Z in [0, 8], with open courtyard notch X in [4, 8], Z in [4, 8]
  // Left wing: [0,4] x [0,8]
  // Back bridge: [0,12] x [0,4]
  // Right wing: [8,12] x [0,8]
  return {
    'lvl-1': { id: 'lvl-1', type: 'level', level: 0, height: 2.7 },
    w1: makeWall('w1', [0, 0], [12, 0]), // south back wall
    w2: makeWall('w2', [12, 0], [12, 8]), // east wall
    w3: makeWall('w3', [12, 8], [8, 8]), // right wing north wall
    w4: makeWall('w4', [8, 8], [8, 4]), // courtyard east wall
    w5: makeWall('w5', [8, 4], [4, 4]), // courtyard south wall
    w6: makeWall('w6', [4, 4], [4, 8]), // courtyard west wall
    w7: makeWall('w7', [4, 8], [0, 8]), // left wing north wall
    w8: makeWall('w8', [0, 8], [0, 0]), // west wall
  }
}

describe('anatomy/openings', () => {
  test('classifyOpeningKind handles native nodes, item categories/names, and visibility gating', () => {
    expect(classifyOpeningKind({ id: 'd1', type: 'door' })).toBe('door')
    expect(classifyOpeningKind({ id: 'w1', type: 'window' })).toBe('window')
    expect(
      classifyOpeningKind({
        id: 'i1',
        type: 'item',
        asset: { id: 'entry-36', category: 'door' },
      }),
    ).toBe('door')
    expect(
      classifyOpeningKind({
        id: 'i2',
        type: 'item',
        asset: { id: 'casement', category: 'window' },
      }),
    ).toBe('window')
    expect(
      classifyOpeningKind({
        id: 'i3',
        type: 'item',
        name: 'Double Garage-Door',
        asset: { id: 'garage-door-16ft' },
      }),
    ).toBe('door')
    expect(
      classifyOpeningKind({
        id: 'i4',
        type: 'item',
        name: 'Bay Window',
      }),
    ).toBe('window')
    // Must not false-positive on "outdoor" or "indoor"
    expect(
      classifyOpeningKind({
        id: 'i5',
        type: 'item',
        name: 'Outdoor Lounge Chair',
        asset: { id: 'outdoor-chair', category: 'furniture' },
      }),
    ).toBeNull()
    // Visibility gating when requested
    const hiddenDoor: SceneNodeLike = { id: 'd-hid', type: 'door', visible: false }
    expect(classifyOpeningKind(hiddenDoor)).toBe('door')
    expect(classifyOpeningKind(hiddenDoor, { includeHidden: false })).toBeNull()
    expect(classifyOpeningKind(hiddenDoor, { includeHidden: true })).toBe('door')
  })

  test('extractCanonicalWallOpenings preserves rawSillYM=0 for storefront glass and framedSillYM>=0.08', () => {
    const nodes: Record<string, SceneNodeLike> = {
      'lvl-1': { id: 'lvl-1', type: 'level', level: 0, height: 3.0 },
      wall1: makeWall('wall1', [0, 0], [10, 0], { height: 3.0, thickness: 0.16 }),
      // Floor-to-ceiling storefront glass via explicit sillHeight=0
      storefrontA: {
        id: 'storefrontA',
        type: 'window',
        parentId: 'wall1',
        position: [2.0, 1.2, 0],
        width: 2.0,
        height: 2.4,
        sillHeight: 0,
      },
      // Floor-to-ceiling glass via center Y = height/2
      storefrontB: {
        id: 'storefrontB',
        type: 'window',
        parentId: 'wall1',
        position: [5.5, 1.25, 0],
        width: 1.8,
        height: 2.5,
      },
      // Standard window item with asset.dimensions + scale + offset
      itemWin: {
        id: 'itemWin',
        type: 'item',
        parentId: 'wall1',
        position: [8.0, 0.9, 0],
        scale: [1.2, 1.0, 1.0],
        asset: {
          id: 'std-window',
          category: 'window',
          dimensions: [1.0, 1.2, 0.14],
          offset: [0.1, 0, 0],
        },
      },
      hiddenWin: {
        id: 'hiddenWin',
        type: 'window',
        parentId: 'wall1',
        visible: false,
        position: [9.0, 1.5, 0],
        width: 0.8,
        height: 1.0,
      },
    }

    const openings = extractCanonicalWallOpenings(nodes, nodes.wall1!)
    expect(openings).toHaveLength(3)

    const a = openings.find((o) => o.id === 'storefrontA')!
    expect(a.kind).toBe('window')
    expect(a.rawSillYM).toBe(0)
    expect(a.framedSillYM).toBe(0.08)
    expect(a.headYM).toBeCloseTo(2.4, 4)
    expect(a.prism.yMin).toBe(0)
    expect(a.prism.yMax).toBeCloseTo(2.4, 4)

    const b = openings.find((o) => o.id === 'storefrontB')!
    expect(b.rawSillYM).toBeCloseTo(0, 6)
    expect(b.framedSillYM).toBe(0.08)
    expect(b.headYM).toBeCloseTo(2.5, 4)

    const item = openings.find((o) => o.id === 'itemWin')!
    expect(item.widthM).toBeCloseTo(1.2, 4)
    expect(item.uCenterM).toBeCloseTo(8.1, 4)
    expect(item.rawSillYM).toBeCloseTo(0.9, 4)
    expect(item.framedSillYM).toBeCloseTo(0.9, 4)
    expect(item.headYM).toBeCloseTo(2.1, 4)

    // With includeHidden: true, hidden window appears
    const withHidden = extractCanonicalWallOpenings(nodes, nodes.wall1!, { includeHidden: true })
    expect(withHidden).toHaveLength(4)
  })

  test('3D OrientedPrismY keepout works accurately on axis-aligned and 45-degree diagonal walls', () => {
    const nodes: Record<string, SceneNodeLike> = {
      'lvl-1': { id: 'lvl-1', type: 'level', level: 0, height: 2.7 },
      // 45-degree diagonal wall from (0,0) to (10,10), length = 10*sqrt(2) ≈ 14.142 m
      diagWall: makeWall('diagWall', [0, 0], [10, 10], { thickness: 0.2, height: 2.7 }),
      diagDoor: {
        id: 'diagDoor',
        type: 'door',
        parentId: 'diagWall',
        position: [5, 0, 5], // world coordinates at wall midpoint (u = 5*sqrt(2) ≈ 7.071)
        width: 1.0,
        height: 2.1,
      },
      diagWin: {
        id: 'diagWin',
        type: 'window',
        parentId: 'diagWall',
        position: [2.5, 1.5, 0], // wall-local X offset = 2.5 m, centerY = 1.5 m -> sill = 0.9, head = 2.1
        width: 1.2,
        height: 1.2,
      },
    }

    const walls = extractCanonicalWalls(nodes, 'lvl-1')
    expect(walls).toHaveLength(1)
    const w = walls[0]!
    expect(w.lengthM).toBeCloseTo(Math.hypot(10, 10), 4)
    expect(w.openings).toHaveLength(2)

    const prisms = extractLevelOpeningPrisms(walls)
    expect(prisms).toHaveLength(2)
    expect(prisms.map((p) => p.kind).sort()).toEqual(['door', 'window'])

    const doorOp = w.openings.find((o) => o.kind === 'door')!
    expect(doorOp.centerX).toBeCloseTo(5, 3)
    expect(doorOp.centerZ).toBeCloseTo(5, 3)
    expect(doorOp.rawSillYM).toBe(0)
    expect(doorOp.framedSillYM).toBe(0)
    expect(doorOp.prism.yMin).toBe(0.02)
    expect(doorOp.prism.yMax).toBeCloseTo(2.1, 4)

    // Segment slicing perpendicular through diagonal door at y=1.0 hits
    expect(segmentIntersectsOrientedPrismY([4, 1.0, 6], [6, 1.0, 4], doorOp.prism)).toBe(true)
    // Segment above door head (y=2.3) misses
    expect(segmentIntersectsOrientedPrismY([4, 2.3, 6], [6, 2.3, 4], doorOp.prism)).toBe(false)
    // Segment running parallel to diagonal wall 0.5 m away misses (halfPerp = 0.10 + 0.05 = 0.15)
    expect(segmentIntersectsOrientedPrismY([0, 1.2, 1.0], [10, 1.2, 11.0], doorOp.prism)).toBe(false)

    // Window under-sill chase at y=0.5 misses window prism, mid-glass at y=1.5 hits
    const winOp = w.openings.find((o) => o.kind === 'window')!
    const underSillPath: readonly [number, number, number][] = [
      [0, 0.5, 0],
      [4, 0.5, 4],
    ]
    const acrossGlassPath: readonly [number, number, number][] = [
      [0, 1.5, 0],
      [4, 1.5, 4],
    ]
    expect(countPathOpeningPrismHits(underSillPath, [winOp.prism])).toBe(0)
    expect(countPathOpeningPrismHits(acrossGlassPath, [winOp.prism])).toBe(1)

    // Multi-segment path crossing both openings yields 2 hits
    const multiSegPath: readonly [number, number, number][] = [
      [0, 1.5, 0],
      [3.5, 1.5, 3.5], // crosses window
      [3.5, 2.4, 3.5], // rises above door
      [6.5, 2.4, 6.5], // clears door head
      [6.5, 1.0, 6.5], // drops past door
      [4.5, 1.0, 4.5], // back through door!
    ]
    expect(countPathOpeningPrismHits(multiSegPath, prisms)).toBe(2)
  })

  test('extractCanonicalWalls respects includeUnparented and findNearestWallToPoint projects accurately', () => {
    const nodes: Record<string, SceneNodeLike> = {
      'lvl-1': { id: 'lvl-1', type: 'level', level: 0, height: 2.8 },
      wParented: makeWall('wParented', [0, 0], [6, 0], { parentId: 'lvl-1' }),
      wUnparented: makeWall('wUnparented', [0, 4], [6, 4], { parentId: null }),
    }

    expect(extractCanonicalWalls(nodes, 'lvl-1')).toHaveLength(1)
    const both = extractCanonicalWalls(nodes, 'lvl-1', { includeUnparented: true })
    expect(both).toHaveLength(2)

    expect(findNearestWallToPoint(3, 1, [])).toBeNull()

    // Point at (3, 1): wParented runs (0,0)->(6,0), ux=1, uz=0, left normal nx=0, nz=1
    const projPos = findNearestWallToPoint(3, 1, both)!
    expect(projPos.wall.id).toBe('wParented')
    expect(projPos.t).toBeCloseTo(3, 5)
    expect(projPos.distM).toBeCloseTo(1, 5)
    expect(projPos.perpDistM).toBeCloseTo(1, 5)
    expect(projPos.projectedX).toBeCloseTo(3, 5)
    expect(projPos.projectedZ).toBeCloseTo(0, 5)

    // Point on negative normal side (3, -0.5)
    const projNeg = findNearestWallToPoint(3, -0.5, [both[0]!])!
    expect(projNeg.distM).toBeCloseTo(0.5, 5)
    expect(projNeg.perpDistM).toBeCloseTo(-0.5, 5)

    // Point beyond wall end (8, 0) clamps t to lengthM=6
    const projClamp = findNearestWallToPoint(8, 0, [both[0]!])!
    expect(projClamp.t).toBeCloseTo(6, 5)
    expect(projClamp.distM).toBeCloseTo(2, 5)
  })
})

describe('anatomy/footprint', () => {
  test('2D polygon primitives handle convex, concave, boundary tolerance, and degenerate cases', () => {
    // Degenerate polygons
    expect(pointInPolygon2D(0, 0, [])).toBe(false)
    expect(pointInPolygon2D(0, 0, [[0, 0], [1, 1]])).toBe(false)
    expect(polygonArea2D([[0, 0], [1, 1]])).toBe(0)
    expect(polygonBounds2D([])).toBeNull()
    expect(polygonAreaAndCentroid([])).toEqual({ areaSqM: 0, centroid: [0, 0] })

    // Concave L-shape: [0,6]x[0,6] minus [3,6]x[3,6] -> area = 36 - 9 = 27 m^2
    const lPoly: Vec2[] = [
      [0, 0],
      [6, 0],
      [6, 3],
      [3, 3],
      [3, 6],
      [0, 6],
    ]
    expect(polygonArea2D(lPoly)).toBeCloseTo(27, 5)
    const { areaSqM, centroid } = polygonAreaAndCentroid(lPoly)
    expect(areaSqM).toBeCloseTo(27, 5)
    // Exact centroid of this L-shape: (2.5, 2.5)
    expect(centroid[0]).toBeCloseTo(2.5, 4)
    expect(centroid[1]).toBeCloseTo(2.5, 4)

    expect(pointInPolygon2D(1.5, 1.5, lPoly)).toBe(true)
    expect(pointInPolygon2D(1.5, 4.5, lPoly)).toBe(true)
    expect(pointInPolygon2D(4.5, 4.5, lPoly)).toBe(false) // concave notch!

    // Edge tolerance
    expect(pointInPolygon2D(6.0005, 1.5, lPoly, 0)).toBe(false)
    expect(pointInPolygon2D(6.0005, 1.5, lPoly, 0.01)).toBe(true)

    // Bounds & distance
    expect(polygonBounds2D(lPoly)).toEqual({ minX: 0, maxX: 6, minZ: 0, maxZ: 6 })
    expect(distancePointToSegment2D(3, 4, 0, 0, 6, 0)).toBeCloseTo(4, 5)
    expect(distancePointToSegment2D(8, 0, 0, 0, 6, 0)).toBeCloseTo(2, 5)
    expect(distancePointToSegment2D(3, 4, 3, 4, 3, 4)).toBe(0)

    // Segment clipping against concave U-shape yields two disjoint inside intervals
    const uPoly: Vec2[] = [
      [0, 0],
      [12, 0],
      [12, 8],
      [8, 8],
      [8, 4],
      [4, 4],
      [4, 8],
      [0, 8],
    ]
    const intervals = clipSegmentToPolygon2D([0, 6], [12, 6], uPoly)
    expect(intervals).toHaveLength(2)
    expect(intervals[0]![0]).toBeCloseTo(0, 3)
    expect(intervals[0]![1]).toBeCloseTo(4 / 12, 3)
    expect(intervals[1]![0]).toBeCloseTo(8 / 12, 3)
    expect(intervals[1]![1]).toBeCloseTo(1, 3)
  })

  test('extractBoundedWallFaces and isPointEnclosedByWalls detect concave U-shape and T-junctions', () => {
    const uNodes = makeUShapeScene()
    const uWalls = extractCanonicalWalls(uNodes, 'lvl-1')
    const { faces, complete, aabb } = extractBoundedWallFaces(uWalls)

    expect(complete).toBe(true)
    expect(faces).toHaveLength(1)
    expect(aabb).toEqual({ minX: 0, maxX: 12, minZ: 0, maxZ: 8 })
    expect(polygonArea2D(faces[0]!)).toBeCloseTo(12 * 8 - 4 * 4, 2) // 80 m^2

    // Interior wing points are enclosed; concave courtyard notch (6, 6) is NOT enclosed
    expect(isPointEnclosedByWalls(2, 6, uWalls)).toBe(true)
    expect(isPointEnclosedByWalls(6, 2, uWalls)).toBe(true)
    expect(isPointEnclosedByWalls(10, 6, uWalls)).toBe(true)
    expect(isPointEnclosedByWalls(6, 6, uWalls)).toBe(false)
    expect(isPointEnclosedByWalls(-2, 4, uWalls)).toBe(false)

    // Multi-room T-junction splits into 2 distinct bounded faces
    const splitNodes: Record<string, SceneNodeLike> = {
      'lvl-1': { id: 'lvl-1', type: 'level', level: 0, height: 2.7 },
      s: makeWall('s', [0, 0], [10, 0]),
      e: makeWall('e', [10, 0], [10, 6]),
      n: makeWall('n', [10, 6], [0, 6]),
      w: makeWall('w', [0, 6], [0, 0]),
      mid: makeWall('mid', [4, 0], [4, 6]), // interior partition creating 4x6 and 6x6 rooms
    }
    const splitWalls = extractCanonicalWalls(splitNodes, 'lvl-1')
    const splitFaces = extractBoundedWallFaces(splitWalls)
    expect(splitFaces.complete).toBe(true)
    expect(splitFaces.faces).toHaveLength(2)
    const areas = splitFaces.faces.map((f) => Math.round(polygonArea2D(f))).sort((a, b) => a - b)
    expect(areas).toEqual([24, 36])
  })

  test('extractBaseRoomPolygons NFD-normalizes multilingual names and computes area/centroid/bounds', () => {
    const nodes: Record<string, SceneNodeLike> = {
      'lvl-1': { id: 'lvl-1', type: 'level', level: 0, height: 2.7 },
      'lvl-2': { id: 'lvl-2', type: 'level', level: 1, height: 2.7 },
      r1: {
        id: 'r1',
        type: 'zone',
        parentId: 'lvl-1',
        name: 'Séjour / Salle à Manger',
        category: 'Living',
        polygon: [
          [0, 0],
          [5, 0],
          [5, 4],
          [0, 4],
        ],
      },
      r2: {
        id: 'r2',
        type: 'room',
        parentId: 'lvl-1',
        name: 'Baño Principal',
        polygon: [
          [5, 0],
          [8, 0],
          [8, 3],
          [5, 3],
        ],
      },
      rOther: {
        id: 'rOther',
        type: 'zone',
        parentId: 'lvl-2',
        name: 'Upstairs Bedroom',
        polygon: [
          [0, 0],
          [4, 0],
          [4, 4],
          [0, 4],
        ],
      },
    }

    const rooms = extractBaseRoomPolygons(nodes, 'lvl-1')
    expect(rooms).toHaveLength(2)
    const living = rooms.find((r) => r.id === 'r1')!
    expect(living.normalizedText).toBe('sejour / salle a manger living')
    expect(living.areaSqM).toBeCloseTo(20, 4)
    expect(living.areaSqFt).toBeCloseTo(20 * SQM_TO_SQFT, 3)
    expect(living.centroid).toEqual([2.5, 2])
    expect(living.bounds).toEqual({ minX: 0, maxX: 5, minZ: 0, maxZ: 4 })

    const bath = rooms.find((r) => r.id === 'r2')!
    expect(bath.normalizedText).toBe('bano principal')
  })

  test('clusterLevelFootprints merges transitive connected boxes and separates detached buildings', () => {
    // Building 1 composed of 3 slabs in non-adjacent order [A, C, B] (A touches B, B touches C)
    // Building 2 detached 5 m away
    const nodes: Record<string, SceneNodeLike> = {
      'lvl-1': { id: 'lvl-1', type: 'level', level: 0, height: 2.8 },
      slabA: {
        id: 'slabA',
        type: 'slab',
        parentId: 'lvl-1',
        polygon: [
          [0, 0],
          [4, 0],
          [4, 5],
          [0, 5],
        ],
      },
      slabC: {
        id: 'slabC',
        type: 'slab',
        parentId: 'lvl-1',
        polygon: [
          [8, 0],
          [12, 0],
          [12, 5],
          [8, 5],
        ],
      },
      slabB: {
        id: 'slabB',
        type: 'slab',
        parentId: 'lvl-1',
        polygon: [
          [4, 0],
          [8, 0],
          [8, 5],
          [4, 5],
        ],
      },
      wall1: makeWall('wall1', [0, 0], [12, 0], { height: 2.8 }),
      // Detached studio at X in [20, 26], Z in [0, 4]
      slabDetached: {
        id: 'slabDetached',
        type: 'slab',
        parentId: 'lvl-1',
        polygon: [
          [20, 0],
          [26, 0],
          [26, 4],
          [20, 4],
        ],
      },
      wallDetached: makeWall('wallDetached', [20, 0], [26, 0], { height: 2.5 }),
    }

    const clusters = clusterLevelFootprints(nodes, 'lvl-1')
    expect(clusters).toHaveLength(2)

    // Sorted descending by area: main 12x5 = 60 m^2 first, detached 6x4 = 24 m^2 second
    expect(clusters[0]!.widthM).toBeCloseTo(12, 4)
    expect(clusters[0]!.depthM).toBeCloseTo(5, 4)
    expect(clusters[0]!.areaSqM).toBeCloseTo(60, 4)
    expect(clusters[0]!.centerX).toBeCloseTo(6, 4)
    expect(clusters[0]!.centerZ).toBeCloseTo(2.5, 4)
    expect(clusters[0]!.slabIds.sort()).toEqual(['slabA', 'slabB', 'slabC'])
    expect(clusters[0]!.wallIds).toEqual(['wall1'])

    expect(clusters[1]!.widthM).toBeCloseTo(6, 4)
    expect(clusters[1]!.depthM).toBeCloseTo(4, 4)
    expect(clusters[1]!.slabIds).toEqual(['slabDetached'])
    expect(clusters[1]!.wallIds).toEqual(['wallDetached'])

    const bounds = computeLevelBounds(nodes, 'lvl-1')!
    expect(bounds.minX).toBe(0)
    expect(bounds.maxX).toBe(26)
    expect(bounds.minZ).toBe(0)
    expect(bounds.maxZ).toBe(5)
    expect(bounds.widthM).toBe(26)
    expect(bounds.depthM).toBe(5)
    expect(bounds.heightM).toBe(2.8)
    expect(bounds.centerX).toBe(13)
    expect(bounds.centerZ).toBe(2.5)

    // Empty level returns null bounds and empty clusters
    expect(computeLevelBounds({ 'lvl-empty': { id: 'lvl-empty', type: 'level' } }, 'lvl-empty')).toBeNull()
    expect(clusterLevelFootprints({ 'lvl-empty': { id: 'lvl-empty', type: 'level' } }, 'lvl-empty')).toEqual([])
  })

  test('isOutdoorOrUnwalledSlab distinguishes interior slabs from pools, terraces, stoops, and yard pads', () => {
    const nodes: Record<string, SceneNodeLike> = {
      'lvl-1': { id: 'lvl-1', type: 'level', level: 0, height: 2.7 },
      w1: makeWall('w1', [0, 0], [10, 0]),
      w2: makeWall('w2', [10, 0], [10, 8]),
      w3: makeWall('w3', [10, 8], [0, 8]),
      w4: makeWall('w4', [0, 8], [0, 0]),
    }
    const walls: CanonicalWall[] = extractCanonicalWalls(nodes, 'lvl-1')

    const interiorSlab: SceneNodeLike = {
      id: 's-in',
      type: 'slab',
      name: 'Main Floor',
      polygon: [
        [0, 0],
        [10, 0],
        [10, 8],
        [0, 8],
      ],
    }
    const namedPoolSlab: SceneNodeLike = {
      id: 's-pool',
      type: 'slab',
      name: 'Piscine',
      polygon: [
        [1, 1],
        [4, 1],
        [4, 4],
        [1, 4],
      ],
    }
    const unwalledYardSlab: SceneNodeLike = {
      id: 's-yard',
      type: 'slab',
      name: 'Concrete Pad',
      polygon: [
        [12, 0],
        [18, 0],
        [18, 6],
        [12, 6],
      ],
    }
    const outdoorZonePoly: Vec2[] = [
      [1, 1],
      [9, 1],
      [9, 7],
      [1, 7],
    ]

    expect(isOutdoorOrUnwalledSlab(interiorSlab, walls, [], 0)).toBe(false)
    expect(isOutdoorOrUnwalledSlab(namedPoolSlab, walls, [], 0)).toBe(true)
    expect(isOutdoorOrUnwalledSlab(unwalledYardSlab, walls, [], 0)).toBe(true)
    expect(isOutdoorOrUnwalledSlab(interiorSlab, walls, [outdoorZonePoly], 0)).toBe(true)
  })

  test('compileLevelFootprint enforces wall-first vs room-first precedence, courtyard void rejection, and inset clamping', () => {
    const nodes = makeUShapeScene()
    // Add an explicit outdoor Swimming Pool zone filling the courtyard notch [4,8] x [4,8]
    nodes.poolZone = {
      id: 'poolZone',
      type: 'zone',
      parentId: 'lvl-1',
      name: 'Swimming Pool Courtyard',
      polygon: [
        [4, 4],
        [8, 4],
        [8, 8],
        [4, 8],
      ],
    }

    const walls = extractCanonicalWalls(nodes, 'lvl-1')
    const fp = compileLevelFootprint(nodes, 'lvl-1', walls)

    expect(fp.boundedFacesComplete).toBe(true)
    expect(fp.boundedFaces).toHaveLength(1)
    expect(fp.roomPolygons).toHaveLength(1)
    expect(fp.bounds).toEqual({ minX: 0, maxX: 12, minZ: 0, maxZ: 8 })

    // Deep inside wings -> inside for both policies
    expect(fp.isPointInside(2, 6, { precedence: 'wall-first' })).toBe(true)
    expect(fp.isPointInside(2, 6, { precedence: 'room-first' })).toBe(true)

    // Middle of courtyard pool (6, 6) -> outside for both policies
    expect(fp.isPointInside(6, 6, { precedence: 'wall-first' })).toBe(false)
    expect(fp.isPointInside(6, 6, { precedence: 'room-first' })).toBe(false)

    // Critical precedence difference: point at (4.04, 6) lies inside wall thickness of w6 (x=4, thick=0.14 => half=0.07)
    // AND just inside poolZone [4,8]x[4,8]:
    // - Electrical ('wall-first'): concealed in wall cavity => ALLOWED (true)
    // - HVAC ('room-first'): exterior pool zone takes priority => REJECTED (false)
    expect(fp.isPointInside(4.04, 6, { precedence: 'wall-first' })).toBe(true)
    expect(fp.isPointInside(4.04, 6, { precedence: 'room-first' })).toBe(false)

    // Segment bridging across concave courtyard from left wing to right wing -> crosses outdoor void!
    expect(fp.isSegmentInside([2, 2.4, 6], [10, 2.4, 6], { precedence: 'wall-first' })).toBe(false)
    expect(fp.pathCrossesOutdoorVoid([[2, 2.4, 6], [10, 2.4, 6]], { precedence: 'wall-first' })).toBe(true)
    expect(fp.pathCrossesOutdoorVoid([[2, 2.4, 6], [10, 2.4, 6]], { precedence: 'room-first' })).toBe(true)

    // L-shaped interior path staying inside back bridge -> clear of outdoor void!
    const safePath = [
      [2, 2.4, 6],
      [2, 2.4, 2],
      [10, 2.4, 2],
      [10, 2.4, 6],
    ] as const
    expect(fp.pathCrossesOutdoorVoid(safePath, { precedence: 'wall-first' })).toBe(false)
    expect(fp.pathCrossesOutdoorVoid(safePath, { precedence: 'room-first' })).toBe(false)

    // Room-first exterior wall penetration stub (0.15 m past east wall at x=12) is tolerated
    expect(
      fp.pathCrossesOutdoorVoid([[10, 2.4, 2], [12.15, 2.4, 2]], { precedence: 'room-first' }),
    ).toBe(false)

    // clampPointInset pulls exterior point (14, 2) back inside interior face of east wall (x = 12 - 0.07 - 0.12 = 11.81)
    const clamped = fp.clampPointInset(14, 2, 0.12)
    expect(clamped[0]).toBeCloseTo(11.81, 2)
    expect(clamped[1]).toBeCloseTo(2, 2)
    expect(fp.isPointInside(clamped[0], clamped[1], { precedence: 'wall-first', wallToleranceM: 0 })).toBe(true)

    // Already-interior point is returned unchanged
    expect(fp.clampPointInset(2, 2, 0.12)).toEqual([2, 2])
  })

  test('compileLevelFootprint falls back cleanly on incomplete open-wall scenes', () => {
    const openNodes: Record<string, SceneNodeLike> = {
      'lvl-1': { id: 'lvl-1', type: 'level', level: 0, height: 2.7 },
      w1: makeWall('w1', [0, 0], [8, 0]),
      w2: makeWall('w2', [8, 0], [8, 6]),
      w3: makeWall('w3', [0, 0], [0, 6]),
    }
    const walls = extractCanonicalWalls(openNodes, 'lvl-1')
    const fp = compileLevelFootprint(openNodes, 'lvl-1', walls)

    expect(fp.boundedFacesComplete).toBe(false)
    // Under wall-first, open pavilion interior falls back to tight wall AABB
    expect(fp.isPointInside(4, 3, { precedence: 'wall-first' })).toBe(true)
    expect(fp.isPointInside(12, 3, { precedence: 'wall-first' })).toBe(false)
  })
})
