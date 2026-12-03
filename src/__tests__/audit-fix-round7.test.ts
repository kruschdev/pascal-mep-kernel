import { describe, expect, test } from 'bun:test'
import {
  compileBuildingAnatomy,
  compileLevelRoofShell,
  countPathBendDegrees,
  countPathElbows,
  createOrientedPrismY,
  evaluatePlacementCandidate,
  expandAabb3,
  pointInPolygon2D,
  polygonBounds2D,
  segmentIntersectsOrientedPrismY,
  TradeOccupancyGrid,
  type DeclarativeRule,
  type SceneNodeLike,
} from '../index'

describe('Audit-Fix Round 7 Convergence Regressions (BUG-R7-01..09)', () => {
  test('BUG-R7-01: expandAabb3, segmentIntersectsOrientedPrismY, and polyline bend counters guard NaN inputs', () => {
    const box = { minX: 0, maxX: 2, minY: 0, maxY: 2, minZ: 0, maxZ: 2 }
    const expanded = expandAabb3(box, Number.NaN)
    expect(expanded).toEqual(box)

    const prism = createOrientedPrismY({
      centerX: 1,
      centerZ: 1,
      cos: 1,
      sin: 0,
      lxMin: -1,
      lxMax: 1,
      lzMin: -1,
      lzMax: 1,
      yMin: 0,
      yMax: 2,
    })
    expect(segmentIntersectsOrientedPrismY([0, 1, 0], [2, 1, 2], prism, Number.NaN)).toBe(false)
    expect(
      segmentIntersectsOrientedPrismY([0, 1, 0], [2, 1, 2], prism, [Number.NaN, 0, 0]),
    ).toBe(false)

    // A single NaN vertex mid-path must bridge across finite vertices without dropping bends
    const pathWithNan = [
      [0, 0, 0],
      [1, 0, 0],
      [Number.NaN, 0, 0],
      [1, 0, 1],
      [2, 0, 1],
    ] as const
    expect(countPathBendDegrees(pathWithNan)).toBeCloseTo(180, 2)
    expect(countPathElbows(pathWithNan).elbows90).toBe(2)
  })

  test('BUG-R7-03: BuildingAnatomy normalizes empty levelId in createOccupancyGrid and distinguishes wallBounds cache keys', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      w1: {
        id: 'w1',
        type: 'wall',
        parentId: 'lvl1',
        start: [0, 0],
        end: [5, 0],
        height: 2.7,
      },
      b1: {
        id: 'b1',
        type: 'structural:beam',
        parentId: 'lvl1',
        start: [0, 2],
        end: [5, 2],
      },
    }

    const anatomy = compileBuildingAnatomy(nodes)
    const occEmpty = anatomy.createOccupancyGrid('', { forTrade: 'electrical' })
    const occNull = anatomy.createOccupancyGrid(null, { forTrade: 'electrical' })
    expect(occEmpty.obstacles.length).toBe(occNull.obstacles.length)
    expect(occEmpty.obstacles.length).toBeGreaterThan(0)

    const shellAuto = anatomy.getRoofShell('lvl1')
    const shellExplicitNull = anatomy.getRoofShell('lvl1', { wallBounds: null })
    expect(shellAuto).not.toBe(shellExplicitNull)
  })

  test('BUG-R7-04: resolveFallbackPitchRiseOver12 respects includeHidden=false', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      w1: { id: 'w1', type: 'wall', parentId: 'lvl1', start: [0, 0], end: [6, 0], height: 2.7 },
      w2: { id: 'w2', type: 'wall', parentId: 'lvl1', start: [6, 0], end: [6, 6], height: 2.7 },
      w3: { id: 'w3', type: 'wall', parentId: 'lvl1', start: [6, 6], end: [0, 6], height: 2.7 },
      w4: { id: 'w4', type: 'wall', parentId: 'lvl1', start: [0, 6], end: [0, 0], height: 2.7 },
      hiddenFlatAssembly: {
        id: 'a1',
        type: 'structural:assembly',
        parentId: 'lvl1',
        visible: false,
        roofPitchRise: 0,
      },
    }
    const visibleShell = compileLevelRoofShell(nodes, 'lvl1', 2.7, { includeHidden: false })
    expect(visibleShell.isFlatRoof).toBe(false)

    const allShell = compileLevelRoofShell(nodes, 'lvl1', 2.7, { includeHidden: true })
    expect(allShell.isFlatRoof).toBe(true)
  })

  test('BUG-R7-05: pointInPolygon2D validates trailing NaN vertices even with edgeTol > 0, and polygonBounds2D rejects null/bool/empty coercion', () => {
    const poisonedPoly = [
      [0, 0],
      [2, 0],
      [Number.NaN, 2],
    ] as const
    expect(pointInPolygon2D(0, 0, poisonedPoly, 0.05)).toBe(false)
    expect(pointInPolygon2D(1, 0, poisonedPoly, 0.05)).toBe(false)

    const coercedBounds = polygonBounds2D([
      [null as unknown as number, false as unknown as number],
      ['' as unknown as number, true as unknown as number],
    ])
    expect(coercedBounds).toBeNull()
  })

  test('BUG-R7-06: TradeOccupancyGrid.reserveBox ignores NaN AABBs, normalizes inverted AABBs, and guards unknown trade priorityRank', () => {
    const grid = new TradeOccupancyGrid()
    grid.reserveBox({
      id: 'nan-box',
      trade: 'hvac',
      kind: 'hvac-equipment',
      aabb: { minX: Number.NaN, maxX: 2, minY: 0, maxY: 2, minZ: 0, maxZ: 2 },
    })
    expect(grid.obstacles).toHaveLength(0)

    grid.reserveBox({
      id: 'inverted-box',
      trade: 'toString' as unknown as 'hvac',
      kind: 'hvac-equipment',
      aabb: { minX: 4, maxX: 2, minY: 2, maxY: 0, minZ: 2, maxZ: 0 },
    })
    expect(grid.obstacles).toHaveLength(1)
    expect(grid.obstacles[0]!.priorityRank).toBe(4)
    expect(grid.obstacles[0]!.aabb.minX).toBe(2)
    expect(grid.obstacles[0]!.aabb.maxX).toBe(4)
    expect(
      grid.segmentClashes([1, 1, 1], [5, 1, 1], { halfXZ: 0.05, halfY: 0.05 }),
    ).toHaveLength(1)
  })

  test('BUG-R7-07: evaluator fails closed on inverted opening bounds, blank required material, and non-finite wall-cavity-fit params', () => {
    const openingRule: DeclarativeRule = {
      id: 'R-OPEN-INV',
      trade: 'electrical',
      codeRef: 'NEC 210.52',
      category: 'opening',
      title: 'Opening keepout',
      suggestedFix: 'Fix opening bounds.',
      severity: 'error',
      kind: 'opening-keepout',
      params: {
        targetRoles: ['receptacle'],
        blockDoors: true,
        blockWindows: true,
        trimClearanceM: 0.05,
      },
    }
    const invRes = evaluatePlacementCandidate([openingRule], {
      kind: 'receptacle',
      pos: [0, 1.5, 0],
      openingKind: 'window',
      openingSillYM: 2.1,
      openingHeadYM: 0.9,
    })
    expect(invRes.legal).toBe(false)

    const matRule: DeclarativeRule = {
      id: 'R-MAT',
      trade: 'hvac',
      codeRef: 'IMC 603',
      category: 'material',
      title: 'Required metal duct',
      suggestedFix: 'Specify galvanized steel or aluminum.',
      severity: 'error',
      kind: 'material-policy',
      params: {
        targetSystems: ['supply-duct'],
        requiredMaterials: ['galvanized-steel', 'aluminum'],
      },
    }
    // Explicit blank/whitespace material fails closed; omitted material remains partial-candidate skip
    expect(
      evaluatePlacementCandidate([matRule], {
        kind: 'supply-duct',
        pos: [0, 2.4, 0],
        material: '   ',
      }).legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([matRule], {
        kind: 'supply-duct',
        pos: [0, 2.4, 0],
      }).legal,
    ).toBe(true)

    const cavityRule: DeclarativeRule = {
      id: 'R-CAV',
      trade: 'plumbing',
      codeRef: 'IPC 307',
      category: 'cavity',
      title: '3" pipe needs 2x6 wall',
      suggestedFix: 'Use 2x6 wet wall.',
      severity: 'error',
      kind: 'wall-cavity-fit',
      params: {
        minPipeNominalIn: Number.NaN,
        minWallThicknessM: 0.14,
        max2x4WallThicknessM: 0.115,
      },
    }
    expect(
      evaluatePlacementCandidate([cavityRule], {
        kind: 'pipe',
        pos: [0, 1.0, 0],
        nominalSizeIn: 3,
        wallThicknessM: 0.10,
      }).legal,
    ).toBe(false)
  })
})
