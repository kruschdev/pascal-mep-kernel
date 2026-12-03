import { describe, expect, test } from 'bun:test'
import {
  compileBuildingAnatomy,
  createOrientedPrismY,
  evaluatePlacementCandidate,
  extractBoundedWallFaces,
  extractColumnPrism,
  isPointEnclosedByWalls,
  orientedPrismIntersectsAabb3,
  TradeOccupancyGrid,
  type CanonicalWall,
  type DeclarativeRule,
  type OrientedPrismY,
  type SceneNodeLike,
} from '../index'

describe('Audit-Fix Round 8 Final Convergence Regressions', () => {
  test('R8-01: orientedPrismIntersectsAabb3 fails closed on NaN SAT projection terms', () => {
    const valid = createOrientedPrismY({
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
    const poisoned: OrientedPrismY = { ...valid, cos: Number.NaN }
    expect(
      orientedPrismIntersectsAabb3(poisoned, {
        minX: 0,
        maxX: 2,
        minY: 0,
        maxY: 2,
        minZ: 0,
        maxZ: 2,
      }),
    ).toBe(false)
  })

  test('R8-02: getRoofShell honors explicit wallBounds: null without overwriting from getFootprint', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      w1: { id: 'w1', type: 'wall', parentId: 'lvl1', start: [0, 0], end: [6, 0], height: 2.7 },
      w2: { id: 'w2', type: 'wall', parentId: 'lvl1', start: [6, 0], end: [6, 6], height: 2.7 },
      w3: { id: 'w3', type: 'wall', parentId: 'lvl1', start: [6, 6], end: [0, 6], height: 2.7 },
      w4: { id: 'w4', type: 'wall', parentId: 'lvl1', start: [0, 6], end: [0, 0], height: 2.7 },
    }
    const anatomy = compileBuildingAnatomy(nodes)
    const shellUndefined = anatomy.getRoofShell('lvl1', { wallBounds: undefined })
    const shellAuto = anatomy.getRoofShell('lvl1')
    expect(shellUndefined).toBe(shellAuto)
    const shellNull = anatomy.getRoofShell('lvl1', { wallBounds: null })
    expect(shellNull).not.toBe(shellAuto)
  })

  test('R8-03: isPointEnclosedByWalls and extractBoundedWallFaces guard NaN coordinates', () => {
    const badWall = {
      id: 'w-bad',
      levelId: 'lvl1',
      start: [Number.NaN, 0] as const,
      end: [4, 0] as const,
      lengthM: 4,
      ux: Number.NaN,
      uz: 0,
      nx: 0,
      nz: 1,
      heightM: 2.7,
      thicknessM: 0.14,
      visible: true,
      openings: [],
    } satisfies CanonicalWall
    expect(isPointEnclosedByWalls(Number.NaN, 0, [badWall, badWall, badWall])).toBe(false)
    expect(extractBoundedWallFaces([badWall]).faces).toHaveLength(0)
  })

  test('R8-04 & R8-05: extractColumnPrism mirrors width/widthIn fallback and reserveBox normalizes non-unit prism basis', () => {
    const metricStructuralCol = extractColumnPrism({
      id: 'c1',
      type: 'structural:column',
      position: [0, 0, 0],
      width: 0.4,
    })
    expect(metricStructuralCol).not.toBeNull()
    expect(metricStructuralCol!.lxMax - metricStructuralCol!.lxMin).toBeCloseTo(0.4, 4)
    expect(metricStructuralCol!.lzMax - metricStructuralCol!.lzMin).toBeCloseTo(0.4, 4)

    const grid = new TradeOccupancyGrid()
    const badBasisPrism: OrientedPrismY = {
      ...createOrientedPrismY({
        centerX: 2,
        centerZ: 2,
        cos: 1,
        sin: 0,
        lxMin: -0.5,
        lxMax: 0.5,
        lzMin: -0.5,
        lzMax: 0.5,
        yMin: 0,
        yMax: 2,
      }),
      cos: 0,
      sin: 0,
    }
    grid.reserveBox({
      id: 'zero-basis',
      trade: 'hvac',
      kind: 'hvac-equipment',
      aabb: { minX: 1.5, maxX: 2.5, minY: 0, maxY: 2, minZ: 1.5, maxZ: 2.5 },
      prism: badBasisPrism,
    })
    // Degenerate (0, 0) basis prism is dropped; falls back cleanly to normalized AABB
    expect(grid.obstacles).toHaveLength(1)
    expect(grid.obstacles[0]!.prism).toBeUndefined()
  })

  test('R8-06: evaluators fail closed on NaN required rule parameters', () => {
    const badOpeningRule: DeclarativeRule = {
      id: 'R-NAN-OPEN',
      trade: 'electrical',
      codeRef: 'NEC 210.52',
      category: 'opening',
      title: 'Trim keepout',
      suggestedFix: 'Move away.',
      severity: 'error',
      kind: 'opening-keepout',
      params: {
        targetRoles: ['receptacle'],
        blockDoors: true,
        blockWindows: true,
        trimClearanceM: Number.NaN,
      },
    }
    expect(
      evaluatePlacementCandidate([badOpeningRule], {
        kind: 'outlet',
        role: 'receptacle',
        pos: [0, 1.0, 0],
        openingKind: 'window',
        openingHorizontalDistM: 0,
        openingSillYM: 0.5,
        openingHeadYM: 1.5,
      }).legal,
    ).toBe(false)

    const badWsRule: DeclarativeRule = {
      id: 'R-NAN-WS',
      trade: 'electrical',
      codeRef: 'NEC 110.26',
      category: 'clearance',
      title: 'Working space',
      suggestedFix: 'Increase clearance.',
      severity: 'error',
      kind: 'working-space',
      params: {
        targetKinds: ['panel'],
        widthM: Number.NaN,
        depthM: 0.914,
        heightM: 1.981,
      },
    }
    expect(
      evaluatePlacementCandidate([badWsRule], {
        kind: 'panel',
        pos: [0, 1.5, 0],
        workingSpaceWidthM: 0.1,
      }).legal,
    ).toBe(false)
  })
})
