import { describe, expect, it } from 'bun:test'
import { TradeOccupancyGrid, compileBuildingAnatomy } from '../anatomy/index'
import { compileLegalCavityGraph, routeInLegalCavities } from '../router/index'
import {
  ELECTRICAL_FRAMING_CLASH_POLICY,
  HVAC_FRAMING_CLASH_POLICY,
  PLUMBING_FRAMING_CLASH_POLICY,
  auditRunFramingClashes,
  buildSceneLevelElevationMap,
} from '../framing/obb-clash'
import {
  evalVaultedCeilingY,
  extractVaultedCeilingVolumes,
  inferLevelCeilingJoistGrid,
  isPointInVaultedCeilingVolume,
  pathClearOfCeilingJoists,
  pathClearOfOpenRoomHang,
  pathClearOfVaultedCeilings,
  snapRiserToJoistBay,
} from '../framing/guards'
import type {
  CeilingJoistPlaneEnvelope,
  FramingClashPolicy,
  FramingRunSpec,
  FramingSegmentObstacle,
  WallSegmentLike2D,
} from '../framing/types'
import type { SceneNodeLike, Vec3 } from '../types'

describe('Framing OBB Clash Engine — auditRunFramingClashes', () => {
  it('flags uncuttable structural members (sloped rafter, truss-chord, LVL beam, header, king-stud) across HVAC, Electrical, and Plumbing', () => {
    const uncuttableObstacles: FramingSegmentObstacle[] = [
      {
        id: 'rafter_1',
        role: 'rafter',
        nominalSize: '2x10',
        start: [0, 2.5, 0],
        end: [3, 4.0, 0],
        widthM: 0.0381,
        heightM: 0.235,
      },
      {
        id: 'truss_1',
        role: 'truss-chord',
        label: 'Bottom Truss Chord T1',
        start: [0, 2.75, 2],
        end: [4, 2.75, 2],
        widthM: 0.0381,
        heightM: 0.0889,
      },
      {
        id: 'lvl_1',
        role: 'lvl',
        label: '1.75x11.875 LVL Ridge',
        center: [2, 2.6, 4],
        size: [4.0, 0.3016, 0.0445],
        rotY: 0,
      },
      {
        id: 'hdr_1',
        role: 'header',
        nominalSize: '2-2x12',
        start: [0, 2.15, 6],
        end: [2, 2.15, 6],
        widthM: 0.0762,
        heightM: 0.2858,
      },
      {
        id: 'kstud_1',
        role: 'king-stud',
        nominalSize: '2x6',
        start: [1.0, 0, 8],
        end: [1.0, 2.44, 8],
        widthM: 0.0381,
        depthM: 0.1397,
      },
    ]

    const testRuns: FramingRunSpec[] = [
      // Crossing sloped rafter at x=1.5 -> y=3.25
      {
        id: 'run_rafter',
        path: [
          [1.5, 3.25, -0.5],
          [1.5, 3.25, 0.5],
        ],
        outerWidthM: 0.025,
        outerHeightM: 0.025,
        isRound: true,
      },
      // Crossing truss-chord at (2, 2.75, 2)
      {
        id: 'run_truss',
        path: [
          [2.0, 2.75, 1.5],
          [2.0, 2.75, 2.5],
        ],
        outerWidthM: 0.025,
        outerHeightM: 0.025,
        isRound: true,
      },
      // Crossing LVL box at (2, 2.6, 4)
      {
        id: 'run_lvl',
        path: [
          [2.0, 2.6, 3.5],
          [2.0, 2.6, 4.5],
        ],
        outerWidthM: 0.025,
        outerHeightM: 0.025,
        isRound: true,
      },
      // Crossing header at (1, 2.15, 6)
      {
        id: 'run_hdr',
        path: [
          [1.0, 2.15, 5.5],
          [1.0, 2.15, 6.5],
        ],
        outerWidthM: 0.025,
        outerHeightM: 0.025,
        isRound: true,
      },
      // Crossing king-stud perpendicularly at (1, 1.2, 8)
      {
        id: 'run_kstud',
        path: [
          [0.5, 1.2, 8.0],
          [1.5, 1.2, 8.0],
        ],
        outerWidthM: 0.02,
        outerHeightM: 0.02,
        isRound: true,
      },
    ]

    for (const policy of [
      HVAC_FRAMING_CLASH_POLICY,
      ELECTRICAL_FRAMING_CLASH_POLICY,
      PLUMBING_FRAMING_CLASH_POLICY,
    ]) {
      const findings = auditRunFramingClashes(testRuns, uncuttableObstacles, policy)
      expect(findings.length).toBe(5)
      const hitMembers = new Set(findings.map((f) => f.framingMemberId))
      expect(hitMembers).toEqual(new Set(['rafter_1', 'truss_1', 'lvl_1', 'hdr_1', 'kstud_1']))
      for (const f of findings) {
        expect(f.trade).toBe(policy.trade)
        expect(f.overlapM).toBeGreaterThan(0.008)
        expect(f.codeRef.length).toBeGreaterThan(3)
      }
    }
  })

  it('exempts perpendicular 1/2" EMT / NM-B crossing wall studs or ceiling joists under ELECTRICAL_FRAMING_CLASH_POLICY, while flagging parallel or >55mm runs and HVAC ducts', () => {
    const wallStud: FramingSegmentObstacle = {
      id: 'stud_1',
      role: 'wall-stud',
      nominalSize: '2x4',
      start: [2.0, 0, 1.0],
      end: [2.0, 2.44, 1.0],
      widthM: 0.0381,
      depthM: 0.0889, // 3.5" -> 40% = 35.56mm
    }
    const ceilingJoist: FramingSegmentObstacle = {
      id: 'cjoist_1',
      role: 'ceiling-joist',
      nominalSize: '2x8',
      start: [0.0, 2.55, 3.0],
      end: [5.0, 2.55, 3.0],
      widthM: 0.0381,
      heightM: 0.18415, // 7.25" -> 33.3% = 61.3mm (capped at 55mm by electrical policy)
    }
    const obstacles = [wallStud, ceilingJoist]

    // 1/2" EMT OD ~ 18mm (0.018m) crossing stud & joist perpendicularly
    const legalEmtRuns: FramingRunSpec[] = [
      {
        id: 'emt_stud_perp',
        trade: 'electrical',
        path: [
          [1.5, 0.45, 1.0],
          [2.5, 0.45, 1.0],
        ],
        outerWidthM: 0.018,
        outerHeightM: 0.018,
        isRound: true,
      },
      {
        id: 'nmb_joist_perp',
        trade: 'electrical',
        path: [
          [2.5, 2.55, 2.5],
          [2.5, 2.55, 3.5],
        ],
        outerWidthM: 0.014,
        outerHeightM: 0.008,
        isRound: false,
      },
    ]

    expect(auditRunFramingClashes(legalEmtRuns, obstacles, ELECTRICAL_FRAMING_CLASH_POLICY)).toEqual(
      [],
    )
    // HVAC policy does NOT exempt field boring of studs/joists
    expect(
      auditRunFramingClashes(legalEmtRuns, obstacles, HVAC_FRAMING_CLASH_POLICY).length,
    ).toBe(2)

    // Parallel run inside ceiling joist (axisAlignmentCos = 1.0 > 0.57) MUST be flagged
    const parallelInJoist: FramingRunSpec = {
      id: 'emt_joist_parallel',
      trade: 'electrical',
      path: [
        [1.0, 2.55, 3.0],
        [4.0, 2.55, 3.0],
      ],
      outerWidthM: 0.018,
      outerHeightM: 0.018,
      isRound: true,
    }
    const parallelFindings = auditRunFramingClashes(
      [parallelInJoist],
      obstacles,
      ELECTRICAL_FRAMING_CLASH_POLICY,
    )
    expect(parallelFindings.length).toBe(1)
    expect(parallelFindings[0]!.framingMemberId).toBe('cjoist_1')
    expect(parallelFindings[0]!.codeRef).toContain('NEC 300.4')

    // Oversized 2-1/2" conduit (OD 73mm > 55mm limit) crossing 2x8 joist MUST be flagged
    const oversizedConduit: FramingRunSpec = {
      id: 'conduit_73mm',
      trade: 'electrical',
      path: [
        [2.5, 2.55, 2.5],
        [2.5, 2.55, 3.5],
      ],
      outerWidthM: 0.073,
      outerHeightM: 0.073,
      isRound: true,
    }
    const oversizedFindings = auditRunFramingClashes(
      [oversizedConduit],
      obstacles,
      ELECTRICAL_FRAMING_CLASH_POLICY,
    )
    expect(oversizedFindings.length).toBe(1)
    expect(oversizedFindings[0]!.framingMemberId).toBe('cjoist_1')

    // Conduit exceeding 40% of 2x4 stud depth (42mm > 35.6mm, even though < 55mm) MUST be flagged
    const overStudRatioConduit: FramingRunSpec = {
      id: 'conduit_42mm_stud',
      trade: 'electrical',
      path: [
        [1.5, 1.0, 1.0],
        [2.5, 1.0, 1.0],
      ],
      outerWidthM: 0.042,
      outerHeightM: 0.042,
      isRound: true,
    }
    expect(
      auditRunFramingClashes([overStudRatioConduit], [wallStud], ELECTRICAL_FRAMING_CLASH_POLICY)
        .length,
    ).toBe(1)
  })

  it('applies PLUMBING_FRAMING_CLASH_POLICY bore ratios (IRC R502.8 D/3 & R602.6 40%) and supports custom isBoreableMember overrides', () => {
    const stud2x6: FramingSegmentObstacle = {
      id: 'stud_2x6',
      role: 'stud',
      start: [1.0, 0, 1.0],
      end: [1.0, 2.7, 1.0],
      widthM: 0.0381,
      depthM: 0.1397, // 5.5" -> 40% = 55.88mm
    }
    const floorJoist2x10: FramingSegmentObstacle = {
      id: 'fjoist_2x10',
      role: 'floor-joist',
      start: [0.0, 2.85, 2.0],
      end: [4.0, 2.85, 2.0],
      widthM: 0.0381,
      heightM: 0.235, // 9.25" -> D/3 = 78.3mm
    }

    // 1-1/2" PVC DWV (OD ~48mm): fits inside 2x6 stud (<= 55.9mm) and 2x10 joist (<= 78.3mm)
    const legalDwvRuns: FramingRunSpec[] = [
      {
        id: 'dwv_stud_ok',
        trade: 'plumbing',
        path: [
          [0.5, 0.6, 1.0],
          [1.5, 0.6, 1.0],
        ],
        outerWidthM: 0.048,
        outerHeightM: 0.048,
        isRound: true,
      },
      {
        id: 'dwv_joist_ok',
        trade: 'plumbing',
        path: [
          [2.0, 2.85, 1.5],
          [2.0, 2.85, 2.5],
        ],
        outerWidthM: 0.072,
        outerHeightM: 0.072,
        isRound: true,
      },
    ]
    expect(
      auditRunFramingClashes(legalDwvRuns, [stud2x6, floorJoist2x10], PLUMBING_FRAMING_CLASH_POLICY),
    ).toEqual([])

    // 3" PVC DWV (OD ~89mm) exceeds 2x10 joist D/3 (78.3mm) -> flagged
    const illegal3InJoistBore: FramingRunSpec = {
      id: 'dwv_3in_joist_fail',
      trade: 'plumbing',
      path: [
        [2.0, 2.85, 1.5],
        [2.0, 2.85, 2.5],
      ],
      outerWidthM: 0.089,
      outerHeightM: 0.089,
      isRound: true,
    }
    const joistFail = auditRunFramingClashes(
      [illegal3InJoistBore],
      [floorJoist2x10],
      PLUMBING_FRAMING_CLASH_POLICY,
    )
    expect(joistFail.length).toBe(1)
    expect(joistFail[0]!.codeRef).toContain('IRC R502.8')

    // Custom policy overriding isBoreableMember (e.g. bearing wall stud restriction disallowing bores > 25%)
    const strictBearingPolicy: FramingClashPolicy = {
      ...PLUMBING_FRAMING_CLASH_POLICY,
      isBoreableMember: (ctx) => {
        const od = Math.max(ctx.run.outerWidthM, ctx.run.outerHeightM)
        return ctx.axisAlignmentCos <= 0.3 && od <= ctx.memberDepthM * 0.25
      },
    }
    const strictFindings = auditRunFramingClashes(
      [legalDwvRuns[0]!], // 48mm in 139.7mm stud = 34.3% > 25%
      [stud2x6],
      strictBearingPolicy,
    )
    expect(strictFindings.length).toBe(1)
    expect(strictFindings[0]!.framingMemberId).toBe('stud_2x6')
  })

  it('resolves multi-story level elevations via buildSceneLevelElevationMap / baseElevationY and survives NaN or degenerate segments', () => {
    const sceneNodes: Record<string, SceneNodeLike> = {
      bldg_1: {
        id: 'bldg_1',
        type: 'building',
        position: [0, 0.5, 0],
        children: ['lvl_1', 'lvl_2'],
      } as SceneNodeLike,
      lvl_1: {
        id: 'lvl_1',
        type: 'level',
        parentId: 'bldg_1',
        level: 0,
        height: 3.0,
      } as SceneNodeLike,
      lvl_2: {
        id: 'lvl_2',
        type: 'level',
        parentId: 'bldg_1',
        level: 1,
        height: 2.8,
      } as SceneNodeLike,
      duct_node_l2: {
        id: 'duct_node_l2',
        type: 'hvac:duct',
        parentId: 'lvl_2',
      } as SceneNodeLike,
    }

    const elevMap = buildSceneLevelElevationMap(sceneNodes)
    expect(elevMap.get('lvl_1')).toBeCloseTo(0.5, 5)
    expect(elevMap.get('lvl_2')).toBeCloseTo(3.5, 5)

    // Beam in world coordinates on level 2 at Y = 3.5 + 2.6 = 6.1m
    const l2WorldBeam: FramingSegmentObstacle = {
      id: 'beam_l2',
      role: 'beam',
      levelId: 'lvl_2',
      start: [0, 6.1, 2.0],
      end: [5, 6.1, 2.0],
      widthM: 0.089,
      heightM: 0.286,
    }
    // Degenerate / NaN obstacles should be safely ignored
    const malformedObstacles: FramingSegmentObstacle[] = [
      {
        id: 'zero_len',
        role: 'beam',
        start: [1, 1, 1],
        end: [1, 1, 1],
      },
      {
        id: 'nan_obs',
        role: 'beam',
        start: [Number.NaN, 1, 1],
        end: [2, 1, 1],
      },
      l2WorldBeam,
    ]

    // Run specified in level-2 local coordinates (y = 2.6 -> world 6.1) resolved via nodeId
    const l2LocalRun: FramingRunSpec = {
      id: 'supply_l2',
      nodeId: 'duct_node_l2',
      path: [
        [2.5, 2.6, 1.0],
        [2.5, 2.6, 1.0], // duplicate zero-length vertex
        [Number.NaN, 2.6, 1.5] as unknown as Vec3, // NaN vertex filtered safely
        [2.5, 2.6, 3.0],
      ],
      outerWidthM: 0.25,
      outerHeightM: 0.2,
      isRound: false,
    }

    // Run on lvl_1 at local y = 2.6 (world 3.1m) should NOT clash with lvl_2 beam
    const l1LocalRun: FramingRunSpec = {
      id: 'supply_l1',
      levelId: 'lvl_1',
      path: [
        [2.5, 2.6, 1.0],
        [2.5, 2.6, 3.0],
      ],
      outerWidthM: 0.25,
      outerHeightM: 0.2,
      isRound: false,
    }

    // Explicit baseElevationY override (3.5m) without node lookup
    const explicitBaseRun: FramingRunSpec = {
      id: 'supply_explicit_base',
      levelId: 'lvl_2',
      baseElevationY: 3.5,
      path: [
        [1.5, 2.6, 1.0],
        [1.5, 2.6, 3.0],
      ],
      outerWidthM: 0.2,
      outerHeightM: 0.2,
      isRound: true,
    }

    const findings = auditRunFramingClashes(
      [l2LocalRun, l1LocalRun, explicitBaseRun],
      malformedObstacles,
      HVAC_FRAMING_CLASH_POLICY,
      sceneNodes,
    )
    expect(findings.map((f) => f.runId)).toEqual(['supply_l2', 'supply_explicit_base'])
    expect(findings[0]!.position[1]).toBeCloseTo(6.1, 2)
  })
})

describe('Vaulted Ceiling Volumes & Guards', () => {
  const vaultSceneNodes: Record<string, SceneNodeLike> = {
    lvl_main: {
      id: 'lvl_main',
      type: 'level',
      level: 0,
      height: 2.7432,
    } as SceneNodeLike,
    great_room_vault: {
      id: 'great_room_vault',
      type: 'ceiling',
      name: 'Great Room Vault',
      parentId: 'lvl_main',
      position: [0, 0, 0],
      polygon: [
        [2, 1],
        [8, 1],
        [8, 7],
        [2, 7],
      ],
      metadata: {
        vaulted: true,
        spanAxis: 'x',
        spanMin: 2,
        spanMax: 8,
        runMin: 1,
        runMax: 7,
        interiorSpringlineM: 2.74,
        peakHeightM: 4.24,
        flatStripWidthM: 1.0,
        ridgeCenterCoord: 5.0,
      },
    } as unknown as SceneNodeLike,
    flat_bedroom_ceil: {
      id: 'flat_bedroom_ceil',
      type: 'ceiling',
      parentId: 'lvl_main',
      metadata: { vaulted: false },
    } as unknown as SceneNodeLike,
  }

  it('extracts vaulted ceiling volume specs, evaluates sloped soffit Y, and enforces vaulted airspace vs collar-tie attic clearance', () => {
    const vaults = extractVaultedCeilingVolumes(vaultSceneNodes, 'lvl_main')
    expect(vaults.length).toBe(1)
    const v = vaults[0]!
    expect(v.ceilingId).toBe('great_room_vault')
    expect(v.collarTieTopY).toBeCloseTo(4.45, 3)

    // Outside polygon -> null
    expect(evalVaultedCeilingY(v, 1.0, 4.0)).toBeNull()
    // Within central flat strip [4.5, 5.5] -> peakHeightM (4.24)
    expect(evalVaultedCeilingY(v, 5.0, 4.0)).toBeCloseTo(4.24, 4)
    expect(evalVaultedCeilingY(v, 4.6, 4.0)).toBeCloseTo(4.24, 4)
    // At left springline x = 2.0 -> 2.74
    expect(evalVaultedCeilingY(v, 2.0, 4.0)).toBeCloseTo(2.74, 4)
    // Mid-slope x = 3.25 (halfway between 2.0 and 4.5) -> (2.74 + 4.24)/2 = 3.49
    expect(evalVaultedCeilingY(v, 3.25, 4.0)).toBeCloseTo(3.49, 4)

    // Point floating inside open vaulted room air at (5.0, 3.2, 4.0) -> INTRUDES (rejected)
    expect(isPointInVaultedCeilingVolume(5.0, 3.2, 4.0, v, 0.05)).toBe(true)
    // Point inside scissor/collar-tie zone below collarTieTopY (y = 4.35, bottom = 4.30 < 4.45) -> INTRUDES
    expect(isPointInVaultedCeilingVolume(5.0, 4.35, 4.0, v, 0.05)).toBe(true)
    // Point cleanly above collarTieTopY in upper ridge attic (y = 4.55, bottom = 4.50 >= 4.45) -> ALLOWED
    expect(isPointInVaultedCeilingVolume(5.0, 4.55, 4.0, v, 0.05)).toBe(false)
    // Low wall receptacle height below springline (y = 0.45) -> ALLOWED
    expect(isPointInVaultedCeilingVolume(2.1, 0.45, 4.0, v, 0.02)).toBe(false)

    // Path slicing across vaulted room at standard attic elevation Y = 3.1m fails
    const intrudingAtticPath: Vec3[] = [
      [0.5, 3.1, 4.0],
      [9.5, 3.1, 4.0],
    ]
    expect(pathClearOfVaultedCeilings(intrudingAtticPath, vaults, 0.05)).toBe(false)

    // Path routing around the vaulted polygon at Y = 3.1m passes
    const perimeterBypassPath: Vec3[] = [
      [0.5, 3.1, 4.0],
      [0.5, 3.1, 0.5],
      [9.5, 3.1, 0.5],
      [9.5, 3.1, 4.0],
    ]
    expect(pathClearOfVaultedCeilings(perimeterBypassPath, vaults, 0.05)).toBe(true)

    // Path above collarTieTopY passes
    const highRidgePath: Vec3[] = [
      [2.5, 4.55, 4.0],
      [7.5, 4.55, 4.0],
    ]
    expect(pathClearOfVaultedCeilings(highRidgePath, vaults, 0.05)).toBe(true)
  })
})

describe('Ceiling Joist Deck Plane, Joist-Bay Riser Snapping & Open-Room Hang Guards', () => {
  const joistPlane: CeilingJoistPlaneEnvelope = {
    segId: 'roof_main',
    px: 5.0,
    pz: 4.0,
    cosR: 1,
    sinR: 0,
    localMinX: -5.0,
    localMaxX: 5.0,
    localMinZ: -4.0,
    localMaxZ: 4.0,
    joistBotY: 2.74,
    joistTopY: 2.924,
  }

  it('rejects horizontal runs slicing through the ceiling-joist band while allowing runs above joistTopY and vertical risers', () => {
    // Horizontal run inside joist band [2.74, 2.924] -> FAILS
    const slicingRun: Vec3[] = [
      [1.0, 2.83, 2.0],
      [6.0, 2.83, 2.0],
    ]
    expect(pathClearOfCeilingJoists(slicingRun, [joistPlane], 0.04)).toBe(false)

    // Horizontal run cleanly above joistTopY (center Y = 3.05, halfV = 0.08 -> bottom = 2.97 > 2.93) -> PASSES
    const atticTrunkRun: Vec3[] = [
      [1.0, 3.05, 2.0],
      [6.0, 3.05, 2.0],
    ]
    expect(pathClearOfCeilingJoists(atticTrunkRun, [joistPlane], 0.08)).toBe(true)

    // Pure vertical riser piercing joist bay (dHoriz = 0 < 0.025m) -> PASSES
    const verticalRiser: Vec3[] = [
      [2.0, 1.2, 2.0],
      [2.0, 3.1, 2.0],
    ]
    expect(pathClearOfCeilingJoists(verticalRiser, [joistPlane], 0.05)).toBe(true)
  })

  it('infers gable ceiling joist grid and snaps vertical risers cleanly out of joist members', () => {
    const roofScene: Record<string, SceneNodeLike> = {
      lvl_0: { id: 'lvl_0', type: 'level', level: 0 } as SceneNodeLike,
      roof_1: {
        id: 'roof_1',
        type: 'roof-segment',
        parentId: 'lvl_0',
        roofType: 'gable',
        position: [4.0, 2.7432, 3.0],
        width: 8.0,
        depth: 6.0,
        rotation: [0, 0, 0],
      } as unknown as SceneNodeLike,
    }
    const grid = inferLevelCeilingJoistGrid(roofScene, 'lvl_0')
    expect(grid).not.toBeNull()
    expect(grid!.stepAxis).toBe('x')
    expect(grid!.spacingM).toBeCloseTo(0.4064, 4)

    // Place a 150mm riser dead-center on the first joist at stepStartM (0.08m)
    const snapped = snapRiserToJoistBay([0.08, 3.0], 0.15, grid)
    expect(snapped.fitsInBay).toBe(true)
    expect(snapped.shiftedM).toBeGreaterThan(0.08)
    // Verify snapped X clears joist center at 0.08m by at least halfJoist + halfRiser + clearance
    const minClearDist = grid!.thicknessM * 0.5 + 0.075 + 0.02
    expect(Math.abs(snapped.positionXZ[0] - 0.08)).toBeGreaterThanOrEqual(minClearDist - 1e-3)
  })

  it('rejects horizontal runs floating mid-room below ceilH (MEP-HANG-01) while allowing wall-hugging and attic runs', () => {
    const roomWalls: WallSegmentLike2D[] = [
      { start: [0, 0], end: [6, 0] },
      { start: [6, 0], end: [6, 5] },
      { start: [6, 5], end: [0, 5] },
      { start: [0, 5], end: [0, 0] },
    ]
    const ceilH = 2.74

    // Mid-room horizontal run at Y = 2.4m (34cm below ceiling, 2.5m from walls) -> FAILS
    const exposedMidRoomRun: Vec3[] = [
      [1.0, 2.4, 2.5],
      [5.0, 2.4, 2.5],
    ]
    expect(pathClearOfOpenRoomHang(exposedMidRoomRun, roomWalls, ceilH)).toBe(false)

    // Wall-hugging horizontal run inside/along north wall (z = 0.08m <= 0.24m from wall z=0) -> PASSES
    const wallHuggingRun: Vec3[] = [
      [1.0, 0.45, 0.08],
      [5.0, 0.45, 0.08],
    ]
    expect(pathClearOfOpenRoomHang(wallHuggingRun, roomWalls, ceilH)).toBe(true)

    // Attic run above ceiling plane (Y = 2.95 >= ceilH - 0.025) -> PASSES
    const atticRun: Vec3[] = [
      [1.0, 2.95, 2.5],
      [5.0, 2.95, 2.5],
    ]
    expect(pathClearOfOpenRoomHang(atticRun, roomWalls, ceilH)).toBe(true)
  })
})

describe('Legal Cavity Graph Compiler & Router with Vaulted Ceilings and Joist Planes', () => {
  it('excludes overhead-plenum vertices/edges inside a vaulted room polygon and routes around the vault instead of across it', () => {
    // 3-bay layout from X=0..12, Z=0..8:
    // Central Great Room (X=3..9, Z=2..8) has a vaulted ceiling up to 4.4m.
    // North corridor/wing (Z=0..2) has a flat ceiling with accessible attic above Y=2.74m.
    const nodes: Record<string, SceneNodeLike> = {
      lvl_0: {
        id: 'lvl_0',
        type: 'level',
        level: 0,
        elevation: 0,
        height: 2.7432,
      } as SceneNodeLike,
      // Outer perimeter walls (2D [x, z] endpoints matching Pascal schema)
      w_north: {
        id: 'w_north',
        type: 'wall',
        parentId: 'lvl_0',
        start: [0, 0],
        end: [12, 0],
        thickness: 0.14,
        height: 2.7432,
      } as unknown as SceneNodeLike,
      w_south: {
        id: 'w_south',
        type: 'wall',
        parentId: 'lvl_0',
        start: [0, 8],
        end: [12, 8],
        thickness: 0.14,
        height: 2.7432,
      } as unknown as SceneNodeLike,
      w_west: {
        id: 'w_west',
        type: 'wall',
        parentId: 'lvl_0',
        start: [0, 0],
        end: [0, 8],
        thickness: 0.14,
        height: 2.7432,
      } as unknown as SceneNodeLike,
      w_east: {
        id: 'w_east',
        type: 'wall',
        parentId: 'lvl_0',
        start: [12, 0],
        end: [12, 8],
        thickness: 0.14,
        height: 2.7432,
      } as unknown as SceneNodeLike,
      // Interior partition walls bounding the vaulted Great Room [3..9, 2..8]
      w_vault_west: {
        id: 'w_vault_west',
        type: 'wall',
        parentId: 'lvl_0',
        start: [3, 2],
        end: [3, 8],
        thickness: 0.115,
        height: 2.7432,
      } as unknown as SceneNodeLike,
      w_vault_east: {
        id: 'w_vault_east',
        type: 'wall',
        parentId: 'lvl_0',
        start: [9, 2],
        end: [9, 8],
        thickness: 0.115,
        height: 2.7432,
      } as unknown as SceneNodeLike,
      w_vault_north: {
        id: 'w_vault_north',
        type: 'wall',
        parentId: 'lvl_0',
        start: [0, 2],
        end: [12, 2],
        thickness: 0.115,
        height: 2.7432,
      } as unknown as SceneNodeLike,
      roof_main: {
        id: 'roof_main',
        type: 'roof',
        parentId: 'lvl_0',
        roofType: 'gable',
        pitch: 8,
        position: [6, 2.7432, 4],
        width: 12,
        depth: 8,
      } as unknown as SceneNodeLike,
      vault_ceil: {
        id: 'vault_ceil',
        type: 'ceiling',
        name: 'Vaulted Great Room',
        parentId: 'lvl_0',
        polygon: [
          [3, 2],
          [9, 2],
          [9, 8],
          [3, 8],
        ],
        metadata: {
          vaulted: true,
          spanAxis: 'x',
          spanMin: 3,
          spanMax: 9,
          runMin: 2,
          runMax: 8,
          interiorSpringlineM: 2.7432,
          peakHeightM: 4.3,
          ridgeCenterCoord: 6,
        },
      } as unknown as SceneNodeLike,
    }

    const vaultedCeilings = extractVaultedCeilingVolumes(nodes, 'lvl_0')
    expect(vaultedCeilings.length).toBe(1)
    const vault = vaultedCeilings[0]!

    const joistPlanes: CeilingJoistPlaneEnvelope[] = [
      {
        segId: 'flat_wing_joists',
        px: 6,
        pz: 4,
        cosR: 1,
        sinR: 0,
        localMinX: -6,
        localMaxX: 6,
        localMinZ: -4,
        localMaxZ: 4,
        joistBotY: 2.7432,
        joistTopY: 2.927,
      },
    ]

    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'lvl_0', {
      plenumGridStepM: 1.0,
      halfXZ: 0.08,
      halfY: 0.08,
      atticElevationM: 3.15, // Above joistTopY (2.927), inside vaulted airspace (< 4.51 collarTieTopY)
      vaultedCeilings,
      joistPlanes,
    })

    // 1. No overhead-plenum / attic vertex may lie inside the vaulted ceiling interior airspace
    const overheadVertices = graph.vertices.filter(
      (v) => v.band === 'overhead-plenum' || v.band === 'attic' || v.pos[1] > 2.95,
    )
    expect(overheadVertices.length).toBeGreaterThan(0)
    for (const v of overheadVertices) {
      const [vx, vy, vz] = v.pos
      expect(isPointInVaultedCeilingVolume(vx, vy, vz, vault, 0.05)).toBe(false)
    }

    // 2. Route between West room attic [1.5, 3.15, 5.0] and East room attic [10.5, 3.15, 5.0]
    // Direct line Z=5.0 cuts straight through the vaulted Great Room [3..9, 2..8];
    // router MUST route around via the North flat-ceiling attic wing (Z < 2.0).
    const route = routeInLegalCavities({
      anatomy,
      graph,
      occupancy: new TradeOccupancyGrid(),
      request: {
        from: [1.5, 3.15, 5.0],
        to: [10.5, 3.15, 5.0],
        trade: 'hvac',
        halfXZ: 0.08,
        halfY: 0.08,
        clearanceM: 0.02,
        allowedBands: ['attic'],
        mode: 'orthogonal',
      },
    })

    expect(route.ok).toBe(true)
    expect(route.path.length).toBeGreaterThanOrEqual(4)
    expect(pathClearOfVaultedCeilings(route.path, vaultedCeilings, 0.08)).toBe(true)
    expect(pathClearOfCeilingJoists(route.path, joistPlanes, 0.08, 0.08, [vault.polygon])).toBe(
      true,
    )
    // Confirm the attic detour actually went through the north corridor attic (Z < 2.0)
    expect(route.path.some((pt) => pt[2] < 2.0)).toBe(true)
  })

  it('audit-fix regressions: vertical riser exemption in vaulted ceilings, out-of-grid snapRiserToJoistBay, sloped open-room hang, and request-level vaultedCeilings override', () => {
    const vault = {
      ceilingId: 'v1',
      levelId: 'lvl_0',
      spanAxis: 'x' as const,
      runAxis: 'z' as const,
      spanMin: 0,
      spanMax: 6,
      runMin: 0,
      runMax: 8,
      polygon: [[0, 0], [6, 0], [6, 8], [0, 8]] as const,
      baseWallHeightM: 2.7,
      plateHeightM: 2.7,
      interiorSpringlineM: 2.7,
      peakHeightM: 4.2,
      collarTieTopY: 4.2,
      flatStripWidthM: 0,
      ridgeCenterCoord: 3,
    }

    // 1. Vertical wall-cavity riser inside vaulted footprint is exempt
    expect(pathClearOfVaultedCeilings([[0.05, 1.2, 4.0], [0.05, 4.3, 4.0]], [vault], 0.05)).toBe(true)

    // 2. snapRiserToJoistBay does NOT teleport a riser outside the joist grid envelope
    const grid = {
      levelId: 'lvl_0',
      spanAxis: 'z' as const,
      stepAxis: 'x' as const,
      stepStartM: 0.08,
      stepEndM: 7.92,
      spanMinM: -3,
      spanMaxM: 3,
      spacingM: 0.4064,
      thicknessM: 0.0381,
      joistDepthM: 0.184,
      bottomElevationM: 2.74,
    }
    const farRiser = snapRiserToJoistBay([10.2, 0.5], 0.2, grid)
    expect(farRiser.positionXZ).toEqual([10.2, 0.5])
    expect(farRiser.shiftedM).toBe(0)

    // 3. Shallowly sloped segment straddling ceilCutY with exposed mid-room portion is caught
    const walls: WallSegmentLike2D[] = [
      { start: [0, 0], end: [6, 0] },
      { start: [0, 6], end: [6, 6] },
    ]
    expect(pathClearOfOpenRoomHang([[1, 2.1, 3], [4, 2.7, 3]], walls, 2.4)).toBe(false)

    // 4. Cross-level vertical riser penetrates adjacent-level beam and is NOT skipped by levelId mismatch
    const crossLvlClashes = auditRunFramingClashes(
      [
        {
          id: 'riser_1',
          levelId: 'lvl_1',
          path: [[0, 2.5, 0], [0, 3.2, 0]],
          outerWidthM: 0.05,
          outerHeightM: 0.05,
          isRound: true,
        },
      ],
      [
        {
          id: 'beam_lvl2',
          role: 'beam',
          levelId: 'lvl_2',
          start: [-1, 2.9, 0],
          end: [1, 2.9, 0],
          widthM: 0.09,
          depthM: 0.24,
        },
      ],
      ELECTRICAL_FRAMING_CLASH_POLICY,
    )
    expect(crossLvlClashes.length).toBe(1)
    expect(crossLvlClashes[0]!.framingMemberId).toBe('beam_lvl2')

    // 5. Non-finite outerHeightM falls back cleanly in ELECTRICAL_FRAMING_CLASH_POLICY without NaN false clashes
    const nanHeightRes = auditRunFramingClashes(
      [
        {
          id: 'conduit_nan_h',
          path: [[0.5, 1.2, 0], [1.5, 1.2, 0]],
          outerWidthM: 0.021,
          outerHeightM: Number.NaN,
          isRound: true,
        },
      ],
      [
        {
          id: 'stud_ok',
          role: 'wall-stud',
          start: [1.0, 0, 0],
          end: [1.0, 2.7, 0],
          widthM: 0.038,
          depthM: 0.089,
        },
      ],
      ELECTRICAL_FRAMING_CLASH_POLICY,
    )
    expect(nanHeightRes.length).toBe(0)
  })
})
