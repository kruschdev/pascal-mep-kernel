import { describe, expect, test } from 'bun:test'
import {
  INCHES_TO_METERS,
  type SceneNodeLike,
  type Vec3,
  createOrientedPrismY,
  segmentIntersectsOrientedPrismY,
} from '../types'
import {
  ELECTRICAL_CONDUIT_HALF_OD_M,
  PLUMBING_PIPE_HALF_OD_M,
  TradeOccupancyGrid,
  extractBeamPrism,
  extractColumnPrism,
  extractEquipmentPrisms,
  extractTradeOccupancyObstacles,
  getElectricalDedicatedSpacePrisms,
  getHvacEquipmentAabb,
  getHvacPlenumAabb,
  getPlumbingEquipmentAabb,
  getPlumbingFixtureAabb,
  parseNominalInches,
  resolveMepRunExtents,
} from '../anatomy/occupancy'

describe('parseNominalInches', () => {
  test('parses numbers, fractions, mixed fractions, and quoted strings', () => {
    expect(parseNominalInches(2)).toBe(2)
    expect(parseNominalInches(0.75)).toBe(0.75)
    expect(parseNominalInches('3/4')).toBeCloseTo(0.75, 6)
    expect(parseNominalInches('1/2"')).toBeCloseTo(0.5, 6)
    expect(parseNominalInches('1-1/2')).toBeCloseTo(1.5, 6)
    expect(parseNominalInches('1 1/2"')).toBeCloseTo(1.5, 6)
    expect(parseNominalInches('2-1/2″')).toBeCloseTo(2.5, 6)
    expect(parseNominalInches('4')).toBe(4)
  })

  test('returns null for invalid, zero, negative, or non-finite values', () => {
    expect(parseNominalInches(0)).toBeNull()
    expect(parseNominalInches(-1)).toBeNull()
    expect(parseNominalInches(Number.NaN)).toBeNull()
    expect(parseNominalInches(Number.POSITIVE_INFINITY)).toBeNull()
    expect(parseNominalInches('')).toBeNull()
    expect(parseNominalInches('abc')).toBeNull()
    expect(parseNominalInches('1/0')).toBeNull()
    expect(parseNominalInches(null)).toBeNull()
    expect(parseNominalInches(undefined)).toBeNull()
  })
})

describe('resolveMepRunExtents', () => {
  test('resolves exact physical OD tables for plumbing pipes', () => {
    expect(
      resolveMepRunExtents({ id: 'p1', type: 'plumbing:pipe-run', nominalSize: '1/2' }),
    ).toEqual({ halfXZ: PLUMBING_PIPE_HALF_OD_M['1/2']!, halfY: PLUMBING_PIPE_HALF_OD_M['1/2']! })

    expect(
      resolveMepRunExtents({ id: 'p2', type: 'plumbing:pipe-run', nominalSize: '1 1/2"' }),
    ).toEqual({ halfXZ: 0.024, halfY: 0.024 })

    expect(
      resolveMepRunExtents({ id: 'p3', type: 'plumbing:pipe-run', nominalSize: '4' }),
    ).toEqual({ halfXZ: 0.057, halfY: 0.057 })

    // Unlisted size falls back to nominal * 1.12 OD formula
    const p8 = resolveMepRunExtents({ id: 'p8', type: 'plumbing:pipe-run', nominalSize: '8' })
    expect(p8.halfXZ).toBeCloseTo((8 * 1.12 * INCHES_TO_METERS) / 2, 5)
    expect(p8.halfY).toBeCloseTo(p8.halfXZ, 5)

    // Legacy liquid-line defaults to 3/4"
    expect(resolveMepRunExtents({ id: 'll1', type: 'liquid-line' })).toEqual({
      halfXZ: 0.011,
      halfY: 0.011,
    })
  })

  test('resolves exact physical OD tables for electrical conduits', () => {
    expect(
      resolveMepRunExtents({ id: 'e1', type: 'electrical:conduit-run', tradeSize: '1/2' }),
    ).toEqual({ halfXZ: ELECTRICAL_CONDUIT_HALF_OD_M['1/2']!, halfY: ELECTRICAL_CONDUIT_HALF_OD_M['1/2']! })

    expect(
      resolveMepRunExtents({ id: 'e2', type: 'electrical:conduit-run', tradeSize: '2"' }),
    ).toEqual({ halfXZ: 0.030, halfY: 0.030 })

    expect(resolveMepRunExtents({ id: 'e3', type: 'electrical:conduit-run' })).toEqual({
      halfXZ: 0.014,
      halfY: 0.014,
    })
  })

  test('resolves anisotropic rectangular and round HVAC ducts + linesets', () => {
    const rect = resolveMepRunExtents({
      id: 'd1',
      type: 'hvac:duct-run',
      shape: 'rectangular',
      width: 14,
      height: 8,
    })
    expect(rect.halfXZ).toBeCloseTo((14 * INCHES_TO_METERS) / 2, 6)
    expect(rect.halfY).toBeCloseTo((8 * INCHES_TO_METERS) / 2, 6)
    expect(rect.halfXZ).toBeGreaterThan(rect.halfY)

    const round = resolveMepRunExtents({
      id: 'd2',
      type: 'hvac:duct-run',
      shape: 'round',
      diameter: 10,
    })
    expect(round.halfXZ).toBeCloseTo((10 * INCHES_TO_METERS) / 2, 6)
    expect(round.halfY).toBeCloseTo(round.halfXZ, 6)

    const lineset = resolveMepRunExtents({ id: 'ls1', type: 'lineset' })
    expect(lineset).toEqual({ halfXZ: 0.025, halfY: 0.025 })
  })
})

describe('extractBeamPrism & extractColumnPrism (exact rotated OBB)', () => {
  test('extractBeamPrism supports 2D [x, z] and 3D [x, y, z] endpoints', () => {
    const beam2d: SceneNodeLike = {
      id: 'b-2d',
      type: 'structural:beam',
      start: [0, 2],
      end: [4, 2],
      widthIn: 3.5,
      depthIn: 11.875,
      elevationY: 2.5,
    }
    const p2d = extractBeamPrism(beam2d, 2.7)
    expect(p2d).not.toBeNull()
    expect(p2d!.aabb.minX).toBeCloseTo(0, 5)
    expect(p2d!.aabb.maxX).toBeCloseTo(4, 5)
    expect(p2d!.aabb.minZ).toBeCloseTo(2 - (3.5 * INCHES_TO_METERS) / 2, 5)
    expect(p2d!.aabb.maxZ).toBeCloseTo(2 + (3.5 * INCHES_TO_METERS) / 2, 5)
    expect(p2d!.yMin).toBeCloseTo(2.5 - (11.875 * INCHES_TO_METERS) / 2, 5)
    expect(p2d!.yMax).toBeCloseTo(2.5 + (11.875 * INCHES_TO_METERS) / 2, 5)

    const beam3d: SceneNodeLike = {
      id: 'b-3d',
      type: 'beam',
      start: [1, 2.2, 3],
      end: [5, 2.2, 3],
      width: 0.2,
      height: 0.3,
    }
    const p3d = extractBeamPrism(beam3d, 2.7)
    expect(p3d).not.toBeNull()
    expect(p3d!.aabb.minX).toBeCloseTo(1, 5)
    expect(p3d!.aabb.maxX).toBeCloseTo(5, 5)
    expect(p3d!.aabb.minZ).toBeCloseTo(2.9, 5)
    expect(p3d!.aabb.maxZ).toBeCloseTo(3.1, 5)
    expect(p3d!.yMin).toBeCloseTo(2.05, 5)
    expect(p3d!.yMax).toBeCloseTo(2.35, 5)
  })

  test('diagonal beam has ZERO AABB staircase false positives', () => {
    const diagBeam: SceneNodeLike = {
      id: 'b-diag',
      type: 'structural:beam',
      start: [0, 0],
      end: [6, 6],
      widthIn: 3.5,
      depthIn: 11.875,
      elevationY: 2.5,
    }
    const prism = extractBeamPrism(diagBeam, 2.7)!
    expect(prism).not.toBeNull()

    // Segment running right through the world AABB [0..6, 0..6] near corner (0.5, 5.5),
    // ~3.5 m away from the actual diagonal beam centerline: MUST NOT clash!
    expect(segmentIntersectsOrientedPrismY([0.5, 2.5, 5.0], [1.0, 2.5, 5.5], prism, 0.05)).toBe(false)

    // Segment parallel to diagonal beam, offset by 0.5 m laterally (inside AABB, clear of OBB):
    expect(segmentIntersectsOrientedPrismY([0.5, 2.5, 0.0], [5.5, 2.5, 5.0], prism, 0.05)).toBe(false)

    // Segment actually crossing the diagonal beam at (3, 2.5, 3): MUST clash!
    expect(segmentIntersectsOrientedPrismY([2.0, 2.5, 4.0], [4.0, 2.5, 2.0], prism, 0.02)).toBe(true)

    // Segment passing cleanly below beam soffit: MUST NOT clash!
    expect(segmentIntersectsOrientedPrismY([2.0, 2.0, 4.0], [4.0, 2.0, 2.0], prism, 0.02)).toBe(false)
  })

  test('extractColumnPrism honors Three.js Ry(rotY) rotation for non-square columns', () => {
    // 1.2m wide (local X) x 0.2m deep (local Z) column rotated +45 deg around Y
    // In Three.js Ry(+45deg):
    //   local +X maps to (+cos45, -sin45) = (+0.707, -0.707) -> long axis runs from (-0.42, +0.42) to (+0.42, -0.42)
    //   local +Z maps to (+sin45, +cos45) = (+0.707, +0.707) -> short axis half-extent is 0.1m
    const col: SceneNodeLike = {
      id: 'c-rot',
      type: 'column',
      position: [5, 0, 5],
      width: 1.2,
      depth: 0.2,
      height: 2.8,
      rotation: [0, Math.PI / 4, 0],
    }
    const prism = extractColumnPrism(col, 2.8)!
    expect(prism).not.toBeNull()

    // Point along rotated local +X axis: (5 + 0.35, 1.4, 5 - 0.35) is INSIDE the rotated column
    expect(
      segmentIntersectsOrientedPrismY([5.35, 1.4, 4.65], [5.35, 1.5, 4.65], prism, 0),
    ).toBe(true)

    // Point along rotated local +Z axis at distance 0.35m from center: (5 + 0.35, 1.4, 5 + 0.35)
    // is inside the world AABB, but OUTSIDE the 0.1m half-depth rotated OBB!
    expect(
      segmentIntersectsOrientedPrismY([5.35, 1.4, 5.35], [5.35, 1.5, 5.35], prism, 0),
    ).toBe(false)
  })

  test('degenerate beams and columns return null cleanly', () => {
    expect(extractBeamPrism({ id: 'b0', type: 'structural:beam', start: [1, 1], end: [1, 1] }, 2.7)).toBeNull()
    expect(extractColumnPrism({ id: 'c0', type: 'structural:column' }, 2.7)).toBeNull()
  })
})

describe('Equipment, Plenum, Fixture & NEC 110.26 Electrical Space Extractors', () => {
  test('getHvacEquipmentAabb & getHvacPlenumAabb compute exact dimensions with rotation', () => {
    const ahu = getHvacEquipmentAabb({
      id: 'ahu1',
      type: 'hvac:equipment',
      equipmentKind: 'air-handler',
      position: [2, 0, 3],
    })!
    expect(ahu).not.toBeNull()
    expect(ahu.maxX - ahu.minX).toBeCloseTo(0.56, 5)
    expect(ahu.maxY - ahu.minY).toBeCloseTo(1.42, 5)
    expect(ahu.maxZ - ahu.minZ).toBeCloseTo(0.72, 5)

    // 90-degree rotation swaps XZ extents
    const ahuRot = getHvacEquipmentAabb({
      id: 'ahu2',
      type: 'hvac:equipment',
      equipmentKind: 'air-handler',
      position: [2, 0, 3],
      rotation: Math.PI / 2,
    })!
    expect(ahuRot.maxX - ahuRot.minX).toBeCloseTo(0.72, 5)
    expect(ahuRot.maxZ - ahuRot.minZ).toBeCloseTo(0.56, 5)

    const plenum = getHvacPlenumAabb({
      id: 'pl1',
      type: 'hvac:plenum',
      position: [2, 2.5, 3],
      widthIn: 20,
      heightIn: 12,
      depthIn: 24,
    })!
    expect(plenum.maxX - plenum.minX).toBeCloseTo(20 * INCHES_TO_METERS, 5)
    expect(plenum.maxY - plenum.minY).toBeCloseTo(12 * INCHES_TO_METERS, 5)
    expect(plenum.maxZ - plenum.minZ).toBeCloseTo(24 * INCHES_TO_METERS, 5)
  })

  test('getPlumbingFixtureAabb & getPlumbingEquipmentAabb match CAD envelopes', () => {
    const tub = getPlumbingFixtureAabb({
      id: 'tub1',
      type: 'plumbing:fixture',
      fixtureKind: 'bathtub',
      position: [1, 0.15, 1],
    })!
    expect(tub.maxX - tub.minX).toBeCloseTo(1.52, 5)
    expect(tub.maxZ - tub.minZ).toBeCloseTo(0.76, 5)
    expect(tub.minY).toBeCloseTo(0, 5)
    expect(tub.maxY).toBeCloseTo(0.5, 5)

    const disposal = getPlumbingFixtureAabb({
      id: 'gd1',
      type: 'plumbing:fixture',
      fixtureKind: 'garbage-disposal',
      position: [1, 0.5, 1],
    })!
    expect(disposal.minY).toBeCloseTo(0.5 - 0.17, 5)
    expect(disposal.maxY).toBeCloseTo(0.5 + 0.17, 5)

    const tankless = getPlumbingEquipmentAabb({
      id: 'wh1',
      type: 'plumbing:equipment',
      equipmentKind: 'water-heater-tankless-gas',
      position: [0, 0, 0],
    })!
    expect(tankless.minY).toBeCloseTo(0.9, 5)
    expect(tankless.maxY).toBeCloseTo(1.95, 5)

    const manifold = getPlumbingEquipmentAabb({
      id: 'm1',
      type: 'plumbing:manifold',
      position: [0, 1.2, 0],
    })!
    expect(manifold.minY).toBeCloseTo(0.85, 5)
    expect(manifold.maxY).toBeCloseTo(1.55, 5)
  })

  test('getElectricalDedicatedSpacePrisms models NEC 110.26(E) overhead and NEC 110.26(A) rotated working space', () => {
    // Panel at (4, 1.5, 2) rotated +90 deg around Y: front faces +X!
    const panel: SceneNodeLike = {
      id: 'panel-1',
      type: 'electrical:panel',
      position: [4, 1.5, 2],
      width: 0.42,
      depth: 0.16,
      height: 0.92,
      rotation: Math.PI / 2,
    }
    const spaces = getElectricalDedicatedSpacePrisms(panel, 2.7, { includeWorkingSpace: true })!
    expect(spaces).not.toBeNull()

    // Dedicated space extends from floor (0) to >= max(levelH + 0.6, panelTop + 1.83) = max(3.3, 3.79) = 3.79m
    expect(spaces.dedicated.yMin).toBe(0)
    expect(spaces.dedicated.yMax).toBeCloseTo(1.5 + 0.46 + 1.83, 4)

    // Working space extends 0.914m in front of panel (+X direction from x = 4 + 0.08 to 4 + 0.08 + 0.914)
    expect(spaces.workingSpace).toBeDefined()
    const ws = spaces.workingSpace!
    expect(ws.aabb.minX).toBeCloseTo(4 + 0.08, 4)
    expect(ws.aabb.maxX).toBeCloseTo(4 + 0.08 + 0.914, 4)
    expect(ws.aabb.minZ).toBeCloseTo(2 - 0.762 / 2, 4)
    expect(ws.aabb.maxZ).toBeCloseTo(2 + 0.762 / 2, 4)
    expect(ws.yMin).toBe(0)
    expect(ws.yMax).toBeCloseTo(1.981, 3)

    // Diagonal 45-degree panel working space: front faces (+0.707, +0.707)
    const diagPanel: SceneNodeLike = {
      id: 'panel-diag',
      type: 'electrical:panel',
      position: [0, 1.5, 0],
      rotation: Math.PI / 4,
    }
    const diagSpaces = getElectricalDedicatedSpacePrisms(diagPanel, 2.7, { includeWorkingSpace: true })!
    // Point directly in front along (+0.707, +0.707) at distance 0.5m: HIT
    expect(
      segmentIntersectsOrientedPrismY([0.35, 1.0, 0.35], [0.4, 1.0, 0.4], diagSpaces.workingSpace!, 0),
    ).toBe(true)
    // Point behind panel at (-0.35, 1.0, -0.35): MISS
    expect(
      segmentIntersectsOrientedPrismY([-0.35, 1.0, -0.35], [-0.4, 1.0, -0.4], diagSpaces.workingSpace!, 0),
    ).toBe(false)

    // extractEquipmentPrisms emits 2 obstacles for panel when working space enabled
    const extracted = extractEquipmentPrisms(panel, 2.7, { includeElectricalWorkingSpace: true })
    expect(extracted).toHaveLength(2)
    expect(extracted.map((o) => o.kind)).toEqual([
      'electrical-dedicated-space',
      'electrical-working-space',
    ])
  })
})

describe('extractTradeOccupancyObstacles (INV-MEP-07 priority hierarchy)', () => {
  const scene: Record<string, SceneNodeLike> = {
    lvl1: { id: 'lvl1', type: 'level', level: 0, height: 2.8 },
    lvl2: { id: 'lvl2', type: 'level', level: 1, height: 2.8 },
    beam1: {
      id: 'beam1',
      type: 'structural:beam',
      parentId: 'lvl1',
      start: [0, 2],
      end: [6, 2],
      elevationY: 2.6,
      role: 'floor-girder',
    },
    beamHidden: {
      id: 'beamHidden',
      type: 'structural:beam',
      parentId: 'lvl1',
      visible: false,
      start: [0, 4],
      end: [6, 4],
    },
    beamLvl2: {
      id: 'beamLvl2',
      type: 'structural:beam',
      parentId: 'lvl2',
      start: [0, 2],
      end: [6, 2],
    },
    beamUnparented: {
      id: 'beamUnparented',
      type: 'structural:beam',
      start: [0, 5],
      end: [6, 5],
    },
    col1: {
      id: 'col1',
      type: 'structural:column',
      parentId: 'lvl1',
      position: [3, 0, 3],
    },
    pipe1: {
      id: 'pipe1',
      type: 'plumbing:pipe-run',
      parentId: 'lvl1',
      nominalSize: '3',
      path: [
        [1, 0.5, 1],
        [4, 0.4, 1],
      ],
    },
    wh1: {
      id: 'wh1',
      type: 'plumbing:equipment',
      parentId: 'lvl1',
      position: [0.5, 0, 0.5],
    },
    sink1: {
      id: 'sink1',
      type: 'plumbing:fixture',
      parentId: 'lvl1',
      fixtureKind: 'kitchen-sink',
      position: [2, 0.46, 0.5],
    },
    duct1: {
      id: 'duct1',
      type: 'hvac:duct-run',
      parentId: 'lvl1',
      shape: 'rectangular',
      width: 14,
      height: 8,
      path: [
        [1, 2.4, 4],
        [5, 2.4, 4],
      ],
    },
    ahu1: {
      id: 'ahu1',
      type: 'hvac:equipment',
      parentId: 'lvl1',
      equipmentKind: 'air-handler',
      position: [5, 0, 5],
    },
    panel1: {
      id: 'panel1',
      type: 'electrical:panel',
      parentId: 'lvl1',
      position: [0.2, 1.5, 3],
    },
    conduit1: {
      id: 'conduit1',
      type: 'electrical:conduit-run',
      parentId: 'lvl1',
      tradeSize: '3/4',
      path: [
        [0.2, 2.2, 3],
        [3, 2.2, 3],
      ],
    },
  }

  test('plumbing avoids structural + electrical-dedicated-space only', () => {
    const obs = extractTradeOccupancyObstacles(scene, 'lvl1', { forTrade: 'plumbing' })
    const kinds = new Set(obs.map((o) => o.kind))
    expect(kinds).toEqual(new Set(['structural-beam', 'structural-column', 'electrical-dedicated-space']))
    expect(obs.some((o) => o.nodeId === 'beamLvl2')).toBe(false)
    expect(obs.some((o) => o.nodeId === 'beamHidden')).toBe(false)
    expect(obs.some((o) => o.nodeId === 'beamUnparented')).toBe(false)
    const beam = obs.find((o) => o.nodeId === 'beam1')!
    expect(beam.beamRole).toBe('floor-girder')
    expect(beam.structuralKind).toBe('beam')
  })

  test('hvac avoids structural + plumbing + electrical-dedicated-space + electrical-working-space', () => {
    const obs = extractTradeOccupancyObstacles(scene, 'lvl1', { forTrade: 'hvac' })
    const kinds = new Set(obs.map((o) => o.kind))
    expect(kinds).toEqual(
      new Set([
        'structural-beam',
        'structural-column',
        'plumbing-pipe',
        'plumbing-equipment',
        'electrical-dedicated-space',
        'electrical-working-space',
      ]),
    )
    expect(obs.some((o) => o.trade === 'hvac')).toBe(false)
    // Priority ranks must be sorted ascending
    for (let i = 1; i < obs.length; i++) {
      expect(obs[i]!.priorityRank).toBeGreaterThanOrEqual(obs[i - 1]!.priorityRank)
    }
  })

  test('electrical avoids structural + plumbing + hvac (never its own panel keepout)', () => {
    const obs = extractTradeOccupancyObstacles(scene, 'lvl1', { forTrade: 'electrical' })
    const kinds = new Set(obs.map((o) => o.kind))
    expect(kinds).toEqual(
      new Set([
        'structural-beam',
        'structural-column',
        'plumbing-pipe',
        'plumbing-equipment',
        'hvac-duct',
        'hvac-equipment',
      ]),
    )
    expect(obs.some((o) => o.trade === 'electrical')).toBe(false)
  })

  test('structural inspects all MEP trades (plumbing, hvac, electrical) for audit clash checks', () => {
    const obs = extractTradeOccupancyObstacles(scene, 'lvl1', { forTrade: 'structural' })
    const trades = new Set(obs.map((o) => o.trade))
    expect(trades).toEqual(new Set(['plumbing', 'hvac', 'electrical']))
    expect(obs.some((o) => o.kind === 'electrical-conduit')).toBe(true)
    expect(obs.some((o) => o.kind === 'plumbing-pipe')).toBe(true)
    expect(obs.some((o) => o.kind === 'hvac-duct')).toBe(true)
  })

  test('honors includeHidden, includeUnparented, and includePlumbingFixtures flags', () => {
    const obs = extractTradeOccupancyObstacles(scene, 'lvl1', {
      forTrade: 'electrical',
      includeHidden: true,
      includeUnparented: true,
      includePlumbingFixtures: true,
    })
    expect(obs.some((o) => o.nodeId === 'beamHidden')).toBe(true)
    expect(obs.some((o) => o.nodeId === 'beamUnparented')).toBe(true)
    expect(obs.some((o) => o.nodeId === 'sink1' && o.kind === 'plumbing-fixture')).toBe(true)
  })
})

describe('TradeOccupancyGrid', () => {
  test('reserveRun inserts exact swept segment prisms and unreserve removes them cleanly', () => {
    const grid = new TradeOccupancyGrid()
    // Reserve a diagonal 45-degree plumbing pipe from (0, 2.5, 0) to (4, 2.5, 4)
    const resId = grid.reserveRun({
      runId: 'dwv-main',
      trade: 'plumbing',
      path: [
        [0, 2.5, 0],
        [4, 2.5, 4],
        [4, 0.5, 4], // vertical drop
      ],
      halfXZ: 0.044,
      halfY: 0.044,
      clearanceM: 0.05,
    })

    expect(grid.obstacles).toHaveLength(2)
    expect(grid.obstacles[0]!.kind).toBe('reserved-run')
    expect(grid.obstacles[0]!.prism).toBeDefined()

    // Segment crossing the diagonal pipe at (2, 2.5, 2) clashes
    const hit1 = grid.segmentClashes([1, 2.5, 3], [3, 2.5, 1], { halfXZ: 0.02, halfY: 0.02 })
    expect(hit1).toHaveLength(1)
    expect(hit1[0]!.nodeId).toBe('dwv-main')

    // Segment in the empty corner of the diagonal AABB at (0.5, 2.5, 3.5) MUST NOT clash
    const missCorner = grid.segmentClashes([0.3, 2.5, 3.3], [0.7, 2.5, 3.7], {
      halfXZ: 0.02,
      halfY: 0.02,
    })
    expect(missCorner).toHaveLength(0)

    // Segment crossing the vertical drop at (4, 1.5, 4) clashes
    const hitDrop = grid.segmentClashes([3.5, 1.5, 4], [4.5, 1.5, 4], { halfXZ: 0.02, halfY: 0.02 })
    expect(hitDrop).toHaveLength(1)

    // Ignoring nodeId suppresses clash
    const ignored = grid.segmentClashes([1, 2.5, 3], [3, 2.5, 1], {
      halfXZ: 0.02,
      halfY: 0.02,
      ignoreNodeIds: new Set(['dwv-main']),
    })
    expect(ignored).toHaveLength(0)

    // Unreserve removes both segments
    grid.unreserve(resId)
    expect(grid.obstacles).toHaveLength(0)
    expect(grid.segmentClashes([1, 2.5, 3], [3, 2.5, 1], { halfXZ: 0.02, halfY: 0.02 })).toHaveLength(0)
  })

  test('reserveBox supports AABB fallback (no prism) with anisotropic [halfXZ, halfY, halfXZ] padding', () => {
    const grid = new TradeOccupancyGrid()
    const boxId = grid.reserveBox({
      id: 'eq-box',
      trade: 'hvac',
      kind: 'hvac-equipment',
      aabb: { minX: 1, minY: 1, minZ: 1, maxX: 2, maxY: 2, maxZ: 2 },
      clearanceM: 0.05,
    })
    expect(boxId).toBe('eq-box')

    // Segment passing at y = 2.18 (0.18 m above box top y=2):
    // Flat wide duct (halfXZ = 0.25, halfY = 0.08): vertical pad = 0.08 + 0.05 = 0.13 < 0.18 -> CLEAR!
    expect(
      grid.segmentClashes([0, 2.18, 1.5], [3, 2.18, 1.5], { halfXZ: 0.25, halfY: 0.08 }),
    ).toHaveLength(0)

    // Taller duct (halfXZ = 0.08, halfY = 0.16): vertical pad = 0.16 + 0.05 = 0.21 >= 0.18 -> CLASH!
    expect(
      grid.segmentClashes([0, 2.18, 1.5], [3, 2.18, 1.5], { halfXZ: 0.08, halfY: 0.16 }),
    ).toHaveLength(1)

    // Horizontal side pass at z = 2.25 (0.25 m outside maxZ=2):
    // Flat wide duct (halfXZ = 0.25, halfY = 0.08): horiz pad = 0.25 + 0.05 = 0.30 >= 0.25 -> CLASH!
    expect(
      grid.segmentClashes([0, 1.5, 2.25], [3, 1.5, 2.25], { halfXZ: 0.25, halfY: 0.08 }),
    ).toHaveLength(1)

    // Narrow pipe (halfXZ = 0.02, halfY = 0.02): horiz pad = 0.02 + 0.05 = 0.07 < 0.25 -> CLEAR!
    expect(
      grid.segmentClashes([0, 1.5, 2.25], [3, 1.5, 2.25], { halfXZ: 0.02, halfY: 0.02 }),
    ).toHaveLength(0)

    // useObstacleClearance: false allows exact zero-buffer physical check
    expect(
      grid.segmentClashes([0, 2.04, 1.5], [3, 2.04, 1.5], {
        halfXZ: 0.02,
        halfY: 0.02,
        useObstacleClearance: false,
      }),
    ).toHaveLength(0)

    grid.unreserve(boxId)
    expect(grid.obstacles).toHaveLength(0)
  })

  test('detectPathClashes reports per-segment clashes and honors deduplicateByNode', () => {
    const beamPrism = createOrientedPrismY({
      centerX: 2,
      centerZ: 0,
      cos: 0,
      sin: 1,
      lxMin: 0,
      lxMax: 6,
      lzMin: -0.05,
      lzMax: 0.05,
      yMin: 2.3,
      yMax: 2.6,
    })
    const grid = new TradeOccupancyGrid([
      {
        id: 'beam-x2',
        nodeId: 'beam-x2',
        trade: 'structural',
        priorityRank: 1,
        kind: 'structural-beam',
        label: 'Main girder',
        aabb: beamPrism.aabb,
        prism: beamPrism,
        requiredClearanceM: 0.03,
        structuralKind: 'beam',
      },
    ])

    // U-shaped path that crosses x = 2 on segment 0 AND crosses x = 2 again on segment 2
    const path: Vec3[] = [
      [0, 2.45, 1],
      [4, 2.45, 1], // seg 0: hits beam-x2
      [4, 2.45, 4], // seg 1: parallel, clear
      [0, 2.45, 4], // seg 2: hits beam-x2 again
    ]

    const allSegClashes = grid.detectPathClashes(path, {
      halfXZ: 0.02,
      halfY: 0.02,
      deduplicateByNode: false,
    })
    expect(allSegClashes).toHaveLength(2)
    expect(allSegClashes.map((c) => c.segmentIndex)).toEqual([0, 2])

    const deduped = grid.detectPathClashes(path, {
      halfXZ: 0.02,
      halfY: 0.02,
      deduplicateByNode: true,
    })
    expect(deduped).toHaveLength(1)
    expect(deduped[0]!.segmentIndex).toBe(0)
    expect(deduped[0]!.obstacle.nodeId).toBe('beam-x2')
  })
})
