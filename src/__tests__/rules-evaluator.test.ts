import { describe, expect, it } from 'bun:test'
import {
  effectivePlacementThreshold,
  evaluateDeclarativeRules,
  evaluatePlacementCandidate,
  filterLegalCandidates,
  validateRuleTable,
} from '../rules/evaluator'
import type {
  DeclarativeRule,
  ElevationBandRule,
  FixtureKeepoutRule,
  MaterialPolicyRule,
  OpeningKeepoutRule,
  PlacementCandidate,
  ProhibitedZoneRule,
  RoutingConstraintRule,
  WallCavityFitRule,
  WindSeismicThresholdRule,
  WorkingSpaceRule,
} from '../rules/schema'

const SAMPLE_PROHIBITED_ZONE: ProhibitedZoneRule = {
  id: 'nec-240-24-panel-zone',
  trade: 'electrical',
  codeRef: 'NEC 240.24(D)/(E) & 312.2',
  severity: 'error',
  category: 'panel-location',
  title: 'Panel prohibited in closet, bathroom, or NEMA 1 outdoors',
  suggestedFix: 'Relocate panel to an accessible interior hallway, garage, or utility wall.',
  kind: 'prohibited-zone',
  placementMarginM: 0.05,
  params: {
    targetKinds: ['panel', 'subpanel'],
    prohibitedRoomCategories: ['bathroom', 'clothes_closet', 'stairway'],
    forbiddenNemaOutdoors: ['nema-1', 'nema1'],
    requireBelowCeilingForAttic: true,
  },
}

const SAMPLE_FIXTURE_KEEPOUT_TUB: FixtureKeepoutRule = {
  id: 'nec-406-9c-tub-receptacle',
  trade: 'electrical',
  codeRef: 'NEC 406.9(C)',
  severity: 'error',
  category: 'wet-zone',
  title: 'Receptacle prohibited within bathtub/shower horizontal zone',
  suggestedFix: 'Move receptacle at least 0.914m (3 ft) horizontally outside tub/shower rim.',
  kind: 'fixture-keepout',
  placementMarginM: 0.011, // 0.914 audit -> 0.925 placement
  params: {
    targetRoles: ['receptacle', 'gfci_receptacle'],
    fixtureKinds: ['bathtub', 'shower'],
    minHorizontalM: 0.914,
    maxVerticalM: 2.438,
    respectWallSeparation: true,
  },
}

const SAMPLE_FIXTURE_KEEPOUT_STOVE: FixtureKeepoutRule = {
  id: 'nec-210-52c-stove-band',
  trade: 'electrical',
  codeRef: 'NEC 210.52(C)',
  severity: 'error',
  category: 'appliance-zone',
  title: 'Countertop receptacle prohibited directly behind stove heat band',
  suggestedFix: 'Shift receptacle clear of the range splash/heat zone.',
  kind: 'fixture-keepout',
  placementMarginM: 0.07, // 0.08 -> 0.15 horizontal; [0.75, 1.65] -> [0.68, 1.72] vertical
  params: {
    targetRoles: ['receptacle'],
    fixtureKinds: ['stove', 'range'],
    minHorizontalM: 0.08,
    verticalBandM: [0.75, 1.65],
    respectWallSeparation: true,
  },
}

const SAMPLE_FIXTURE_KEEPOUT_SINK: FixtureKeepoutRule = {
  id: 'nec-406-5e-sink-zone',
  trade: 'electrical',
  codeRef: 'NEC 406.5(E)',
  severity: 'error',
  category: 'wet-zone',
  title: 'Receptacle prohibited directly behind sink basin',
  suggestedFix: 'Offset receptacle horizontally outside sink footprint.',
  kind: 'fixture-keepout',
  placementMarginM: 0.15, // 0 -> 0.15 horizontal; <=1.05 -> <=1.20 vertical
  params: {
    targetRoles: ['receptacle'],
    fixtureKinds: ['sink'],
    minHorizontalM: 0,
    maxVerticalM: 1.05,
    respectWallSeparation: false,
  },
}

const SAMPLE_OPENING_KEEPOUT_GLASS: OpeningKeepoutRule = {
  id: 'nec-210-52a2-opening-glass',
  trade: 'electrical',
  codeRef: 'NEC 210.52(A)(2)(1)',
  severity: 'error',
  category: 'opening-clearance',
  title: 'Device prohibited inside door/window opening or floor-to-ceiling glazing',
  suggestedFix: 'Relocate device onto solid framed wall space outside opening trim.',
  kind: 'opening-keepout',
  placementMarginM: 0.05,
  params: {
    targetRoles: ['receptacle', 'switch'],
    blockDoors: true,
    blockWindows: true,
    floorToCeilingSillThresholdM: 0.08,
    trimClearanceM: 0.15,
  },
}

const SAMPLE_OPENING_KEEPOUT_CONDENSER: OpeningKeepoutRule = {
  id: 'imc-condenser-door-clearance',
  trade: 'hvac',
  codeRef: 'IMC 304.10',
  severity: 'warning',
  category: 'equipment-clearance',
  title: 'Outdoor condenser must maintain clearance from entry doors',
  suggestedFix: 'Shift condenser at least 2.4m away from entry doors.',
  kind: 'opening-keepout',
  placementMarginM: 0.1,
  params: {
    targetRoles: ['condenser'],
    blockDoors: true,
    blockWindows: false,
    trimClearanceM: 2.4,
  },
}

const SAMPLE_ELEVATION_BAND_PANEL: ElevationBandRule = {
  id: 'nec-240-24a-handle-height',
  trade: 'electrical',
  codeRef: 'NEC 240.24(A)',
  severity: 'error',
  category: 'elevation',
  title: 'Overcurrent breaker handle must not exceed 2.0m above floor',
  suggestedFix: 'Lower panel mounting elevation so top handle is <= 2.0m.',
  kind: 'elevation-band',
  placementMarginM: 0.05,
  params: {
    targetKinds: ['panel'],
    minYM: 0.3,
    maxYM: 2.2,
    maxHandleHeightM: 2.0,
    roofMarginM: 0.15,
    atticThresholdOffsetM: 0.05,
  },
}

const SAMPLE_ELEVATION_BAND_VENT: ElevationBandRule = {
  id: 'ipc-905-5-dry-vent',
  trade: 'plumbing',
  codeRef: 'IPC 905.5',
  severity: 'error',
  category: 'venting',
  title: 'Horizontal dry vent must be at least 6" (0.1524m) above flood-level rim',
  suggestedFix: 'Raise horizontal dry vent segment above flood-level rim + 0.1524m.',
  kind: 'elevation-band',
  placementMarginM: 0.02,
  params: {
    targetKinds: ['vent_pipe'],
    minAboveFloodRimM: 0.1524,
  },
}

const SAMPLE_WORKING_SPACE: WorkingSpaceRule = {
  id: 'nec-110-26-working-space',
  trade: 'electrical',
  codeRef: 'NEC 110.26(A)/(E)',
  severity: 'error',
  category: 'working-space',
  title: 'Electrical panel requires 30"x36"x6.5ft working space and 6ft dedicated overhead',
  suggestedFix: 'Clear obstructions from panel working clearance and dedicated overhead prism.',
  kind: 'working-space',
  placementMarginM: 0.05,
  params: {
    targetKinds: ['panel'],
    widthM: 0.762,
    depthM: 0.914,
    heightM: 1.981,
    dedicatedOverheadHeightM: 1.829,
  },
}

const SAMPLE_MATERIAL_NMB: MaterialPolicyRule = {
  id: 'nec-334-12-nmb-policy',
  trade: 'electrical',
  codeRef: 'NEC 334.12 & 300.22(C)',
  severity: 'error',
  category: 'wiring-method',
  title: 'NM-B cable prohibited in commercial, plenum, and wet crawlspace locations',
  suggestedFix: 'Switch wiring method to EMT or MC cable.',
  kind: 'material-policy',
  params: {
    targetSystems: ['branch_circuit'],
    forbiddenMaterials: ['nm-b', 'romex'],
    forbiddenInCommercial: true,
    forbiddenInPlenum: true,
    forbiddenInWetCrawlspace: true,
  },
}

const SAMPLE_MATERIAL_DRYER: MaterialPolicyRule = {
  id: 'irc-m1502-4-dryer-material',
  trade: 'plumbing',
  codeRef: 'IRC M1502.4',
  severity: 'error',
  category: 'exhaust-material',
  title: 'Dryer exhaust requires rigid aluminum or galvanized steel duct',
  suggestedFix: 'Replace flexible/plastic duct with smooth-wall rigid aluminum.',
  kind: 'material-policy',
  params: {
    targetSystems: ['dryer_vent'],
    requiredMaterials: ['rigid_aluminum', 'rigid_steel'],
    forbiddenMaterials: ['pvc', 'flex_foil', 'vinyl'],
  },
}

const SAMPLE_ROUTING_DRYER: RoutingConstraintRule = {
  id: 'irc-m1502-4-dryer-routing',
  trade: 'plumbing',
  codeRef: 'IRC M1502.4 & IPC 704.1 & 708.1',
  severity: 'error',
  category: 'routing',
  title: 'Routing length, bend, slope, cleanout, and size limits',
  suggestedFix: 'Shorten effective run, reduce elbows, increase slope, or add cleanout.',
  kind: 'routing-constraint',
  placementMarginM: 0.3048, // 1.0 ft placement cushion
  params: {
    targetSystems: ['dryer_vent', 'dwv_drain'],
    maxBendDegrees: 360,
    minSlopeInPerFt: 0.125,
    maxEffectiveLengthFt: 35,
    maxLengthFtWithoutCleanout: 100,
    minNominalSizeIn: 2,
  },
}

const SAMPLE_WALL_CAVITY_FIT: WallCavityFitRule = {
  id: 'irc-r602-6-wet-wall-fit',
  trade: 'plumbing',
  codeRef: 'IRC R602.6',
  severity: 'error',
  category: 'wet-wall',
  title: '3"+ DWV pipe requires 2x6 wet wall (>= 0.14m), cannot fit in 2x4 wall',
  suggestedFix: 'Route 3" branch inside a 2x6 plumbing wall or furred chase.',
  kind: 'wall-cavity-fit',
  placementMarginM: 0.01,
  params: {
    minPipeNominalIn: 3,
    minWallThicknessM: 0.14,
    max2x4WallThicknessM: 0.115,
  },
}

const SAMPLE_WIND_SEISMIC: WindSeismicThresholdRule = {
  id: 'irc-r802-11-wind-seismic',
  trade: 'structural',
  codeRef: 'IRC R802.11 / R602.10 / R403.1 / R502.6',
  severity: 'error',
  category: 'lateral-and-foundation',
  title: 'Wind uplift, seismic anchorage, spread footing, and bearing minimums',
  suggestedFix: 'Install required uplift connectors, hold-downs, sill bolts, or widen footing/bearing.',
  kind: 'wind-seismic-threshold',
  placementMarginM: 0.0254, // 1 inch placement cushion on footing & bearing
  params: {
    roofTieWindMph: 115,
    strapWindMph: 130,
    heavyStrapWindMph: 150,
    holdDownWindMph: 130,
    highSeismicCategories: ['D0', 'D1', 'D2', 'E'],
    sillBoltSeismicCategories: ['C', 'D0', 'D1', 'D2', 'E'],
    minFootingWidthIn: 12,
    minBearingToleranceIn: 1.5,
  },
}

const ALL_SAMPLE_RULES: readonly DeclarativeRule[] = [
  SAMPLE_PROHIBITED_ZONE,
  SAMPLE_FIXTURE_KEEPOUT_TUB,
  SAMPLE_FIXTURE_KEEPOUT_STOVE,
  SAMPLE_FIXTURE_KEEPOUT_SINK,
  SAMPLE_OPENING_KEEPOUT_GLASS,
  SAMPLE_OPENING_KEEPOUT_CONDENSER,
  SAMPLE_ELEVATION_BAND_PANEL,
  SAMPLE_ELEVATION_BAND_VENT,
  SAMPLE_WORKING_SPACE,
  SAMPLE_MATERIAL_NMB,
  SAMPLE_MATERIAL_DRYER,
  SAMPLE_ROUTING_DRYER,
  SAMPLE_WALL_CAVITY_FIT,
  SAMPLE_WIND_SEISMIC,
]

describe('effectivePlacementThreshold (INV-MEP-08)', () => {
  it('tightens minimums upward and maximums downward for positive margins', () => {
    expect(effectivePlacementThreshold(0.914, 0.011, 'min')).toBeCloseTo(0.925, 6)
    expect(effectivePlacementThreshold(2.0, 0.05, 'max')).toBeCloseTo(1.95, 6)
  })

  it('preserves exact audit limit when margin is 0 or undefined', () => {
    expect(effectivePlacementThreshold(0.914, undefined, 'min')).toBe(0.914)
    expect(effectivePlacementThreshold(0.914, 0, 'min')).toBe(0.914)
    expect(effectivePlacementThreshold(2.0, undefined, 'max')).toBe(2.0)
    expect(effectivePlacementThreshold(2.0, 0, 'max')).toBe(2.0)
  })

  it('clamps negative, NaN, and non-finite margins to 0 so placement is never looser than audit', () => {
    expect(effectivePlacementThreshold(0.914, -0.25, 'min')).toBe(0.914)
    expect(effectivePlacementThreshold(2.0, -0.25, 'max')).toBe(2.0)
    expect(effectivePlacementThreshold(0.914, Number.NaN, 'min')).toBe(0.914)
    expect(effectivePlacementThreshold(2.0, Number.POSITIVE_INFINITY, 'max')).toBe(2.0)
    expect(effectivePlacementThreshold(2.0, Number.NEGATIVE_INFINITY, 'min')).toBe(2.0)
  })
})

describe('prohibited-zone evaluation', () => {
  it('rejects panel in bathroom, clothes closet, NEMA-1 outdoors, and above ceiling', () => {
    const bathPanel: PlacementCandidate = {
      id: 'p1',
      kind: 'panel',
      pos: [1, 1.5, 1],
      roomCategory: 'bathroom',
    }
    const resBath = evaluatePlacementCandidate([SAMPLE_PROHIBITED_ZONE], bathPanel, 'audit')
    expect(resBath.legal).toBe(false)
    expect(resBath.violations[0]?.ruleId).toBe('nec-240-24-panel-zone')
    expect(resBath.violations[0]?.nodeIds).toEqual(['p1'])

    const outdoorNema1: PlacementCandidate = {
      id: 'p2',
      kind: 'panel',
      pos: [0, 1.4, 0],
      roomCategory: 'exterior',
      nemaRating: 'NEMA-1',
    }
    expect(evaluatePlacementCandidate([SAMPLE_PROHIBITED_ZONE], outdoorNema1, 'audit').legal).toBe(
      false,
    )

    const outdoorNema3R: PlacementCandidate = {
      ...outdoorNema1,
      nemaRating: 'NEMA-3R',
    }
    expect(evaluatePlacementCandidate([SAMPLE_PROHIBITED_ZONE], outdoorNema3R, 'audit').legal).toBe(
      true,
    )

    // Cushion zone near ceiling: ceilingHeightM = 2.70, margin = 0.05 -> placement <= 2.65, audit <= 2.70
    const nearCeiling: PlacementCandidate = {
      id: 'p3',
      kind: 'panel',
      pos: [1, 2.68, 1],
      roomCategory: 'garage',
      ceilingHeightM: 2.7,
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_PROHIBITED_ZONE], nearCeiling, 'placement').legal,
    ).toBe(false)
    expect(evaluatePlacementCandidate([SAMPLE_PROHIBITED_ZONE], nearCeiling, 'audit').legal).toBe(
      true,
    )
  })
})

describe('fixture-keepout evaluation', () => {
  it('enforces NEC 406.9(C) 0.914m audit vs 0.925m placement and respects wall separation', () => {
    const inCushion: PlacementCandidate = {
      id: 'r1',
      kind: 'receptacle',
      role: 'gfci_receptacle',
      pos: [2, 1.1, 2],
      nearFixtures: [{ kind: 'bathtub', horizontalDistM: 0.92 }],
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_TUB], inCushion, 'placement').legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_TUB], inCushion, 'audit').legal,
    ).toBe(true)

    // Wall-separated receptacle in adjacent bedroom is legal in both modes
    const acrossWall: PlacementCandidate = {
      ...inCushion,
      nearFixtures: [{ kind: 'bathtub', horizontalDistM: 0.2, separatedByWall: true }],
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_TUB], acrossWall, 'placement').legal,
    ).toBe(true)

    // Above maxVerticalM + margin (2.438 + 0.011 = 2.449) is outside the tub zone
    const highCeiling: PlacementCandidate = {
      ...inCushion,
      pos: [2, 2.6, 2],
      nearFixtures: [{ kind: 'bathtub', horizontalDistM: 0.3 }],
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_TUB], highCeiling, 'placement').legal,
    ).toBe(true)
  })

  it('expands verticalBandM outward in placement mode for stove keepout (NEC 210.52(C))', () => {
    // Audit band [0.75, 1.65]; placement band [0.68, 1.72]
    const bandEdge: PlacementCandidate = {
      id: 'r_stove',
      kind: 'receptacle',
      pos: [1, 0.7, 1],
      nearFixtures: [{ kind: 'stove', horizontalDistM: 0.05 }],
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_STOVE], bandEdge, 'placement').legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_STOVE], bandEdge, 'audit').legal,
    ).toBe(true)

    // Inside audit band -> illegal in both
    const insideAuditBand: PlacementCandidate = { ...bandEdge, pos: [1, 1.1, 1] }
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_STOVE], insideAuditBand, 'audit').legal,
    ).toBe(false)
  })

  it('handles minHorizontalM = 0 footprint overlap (NEC 406.5(E) sink)', () => {
    const directlyBehindSink: PlacementCandidate = {
      id: 'r_sink_0',
      kind: 'receptacle',
      pos: [1, 1.0, 1],
      nearFixtures: [{ kind: 'sink', horizontalDistM: 0 }],
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_SINK], directlyBehindSink, 'audit').legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_SINK], directlyBehindSink, 'placement')
        .legal,
    ).toBe(false)

    // 0.10m from sink: legal in audit (> 0), rejected in placement (< 0.15)
    const nearSink: PlacementCandidate = {
      ...directlyBehindSink,
      nearFixtures: [{ kind: 'sink', horizontalDistM: 0.1 }],
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_SINK], nearSink, 'placement').legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([SAMPLE_FIXTURE_KEEPOUT_SINK], nearSink, 'audit').legal,
    ).toBe(true)
  })

  it('expands minVerticalM downward in placement mode', () => {
    const overheadKeepout: FixtureKeepoutRule = {
      id: 'test-min-vertical-keepout',
      trade: 'electrical',
      codeRef: 'NEC 410.10(D)-upper',
      severity: 'error',
      category: 'wet-zone',
      title: 'Upper keepout zone above minimum vertical threshold',
      suggestedFix: 'Mount below upper zone or outside horizontal keepout.',
      kind: 'fixture-keepout',
      placementMarginM: 0.1,
      params: {
        targetRoles: ['luminaire'],
        fixtureKinds: ['shower'],
        minHorizontalM: 0.9,
        minVerticalM: 2.0,
      },
    }
    // y=1.95: below audit minVerticalM (2.0) -> legal in audit; >= placement minVerticalM (1.9) -> rejected in placement
    const cand: PlacementCandidate = {
      id: 'lum1',
      kind: 'luminaire',
      pos: [0, 1.95, 0],
      nearFixtures: [{ kind: 'shower', horizontalDistM: 0.5 }],
    }
    expect(evaluatePlacementCandidate([overheadKeepout], cand, 'placement').legal).toBe(false)
    expect(evaluatePlacementCandidate([overheadKeepout], cand, 'audit').legal).toBe(true)
  })
})

describe('opening-keepout evaluation', () => {
  it('blocks floor-to-ceiling glass (NEC 210.52(A)(2)(1)) while allowing receptacle below standard window sill', () => {
    const underStandardWindow: PlacementCandidate = {
      id: 'r_win_ok',
      kind: 'receptacle',
      pos: [2, 0.35, 0],
      openingKind: 'window',
      openingSillYM: 0.9,
      openingHeadYM: 2.1,
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_OPENING_KEEPOUT_GLASS], underStandardWindow, 'placement')
        .legal,
    ).toBe(true)

    const insideWindowTrimCushion: PlacementCandidate = {
      ...underStandardWindow,
      pos: [2, 0.72, 0], // audit sill-trim = 0.75, placement sill-trim = 0.70 -> inside placement keepout, outside audit
    }
    expect(
      evaluatePlacementCandidate(
        [SAMPLE_OPENING_KEEPOUT_GLASS],
        insideWindowTrimCushion,
        'placement',
      ).legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([SAMPLE_OPENING_KEEPOUT_GLASS], insideWindowTrimCushion, 'audit')
        .legal,
    ).toBe(true)

    const floorToCeilingGlass: PlacementCandidate = {
      id: 'r_ftc',
      kind: 'receptacle',
      pos: [2, 0.02, 0],
      openingKind: 'window',
      openingSillYM: 0.05,
      openingHeadYM: 2.2,
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_OPENING_KEEPOUT_GLASS], floorToCeilingGlass, 'audit')
        .legal,
    ).toBe(false)
  })

  it('respects blockDoors/blockWindows flags and horizontal clearance for HVAC condenser', () => {
    const nearWindow: PlacementCandidate = {
      id: 'cond1',
      kind: 'condenser',
      pos: [0, 0.4, 0],
      openingKind: 'window',
      openingHorizontalDistM: 0.5,
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_OPENING_KEEPOUT_CONDENSER], nearWindow, 'placement').legal,
    ).toBe(true)

    const nearDoorCushion: PlacementCandidate = {
      ...nearWindow,
      openingKind: 'door',
      openingHorizontalDistM: 2.45, // audit >= 2.4, placement >= 2.5
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_OPENING_KEEPOUT_CONDENSER], nearDoorCushion, 'placement')
        .legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([SAMPLE_OPENING_KEEPOUT_CONDENSER], nearDoorCushion, 'audit')
        .legal,
    ).toBe(true)
  })
})

describe('elevation-band evaluation', () => {
  it('enforces minYM, maxYM, maxHandleHeightM, roofMarginM, atticThresholdOffsetM, and minAboveFloodRimM', () => {
    const panelHandleCushion: PlacementCandidate = {
      id: 'p_handle',
      kind: 'panel',
      pos: [0, 1.5, 0],
      handleHeightM: 1.97, // audit <= 2.0, placement <= 1.95
      roofSurfaceYM: 3.0,
      ceilingHeightM: 2.7,
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_ELEVATION_BAND_PANEL], panelHandleCushion, 'placement')
        .legal,
    ).toBe(false)
    expect(
      evaluatePlacementCandidate([SAMPLE_ELEVATION_BAND_PANEL], panelHandleCushion, 'audit').legal,
    ).toBe(true)

    const dryVentTooLow: PlacementCandidate = {
      id: 'v1',
      kind: 'vent_pipe',
      pos: [1, 1.0, 1],
      floodRimM: 0.9, // requires >= 1.0524 audit, >= 1.0724 placement
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_ELEVATION_BAND_VENT], dryVentTooLow, 'audit').legal,
    ).toBe(false)

    const dryVentLegal: PlacementCandidate = { ...dryVentTooLow, pos: [1, 1.1, 1] }
    expect(
      evaluatePlacementCandidate([SAMPLE_ELEVATION_BAND_VENT], dryVentLegal, 'placement').legal,
    ).toBe(true)
  })
})

describe('working-space evaluation', () => {
  it('enforces width, depth, height, and dedicated overhead clearance with placement margin', () => {
    const tightDepth: PlacementCandidate = {
      id: 'p_ws',
      kind: 'panel',
      pos: [0, 1.5, 0],
      workingSpaceWidthM: 0.85,
      workingSpaceDepthM: 0.93, // audit >= 0.914, placement >= 0.964
      workingSpaceHeightM: 2.1,
      dedicatedOverheadClearHeightM: 2.0,
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_WORKING_SPACE], tightDepth, 'placement').legal,
    ).toBe(false)
    expect(evaluatePlacementCandidate([SAMPLE_WORKING_SPACE], tightDepth, 'audit').legal).toBe(true)

    const blockedOverhead: PlacementCandidate = {
      ...tightDepth,
      workingSpaceDepthM: 1.0,
      dedicatedOverheadClearHeightM: 1.5,
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_WORKING_SPACE], blockedOverhead, 'audit').legal,
    ).toBe(false)
  })
})

describe('material-policy evaluation', () => {
  it('gates NM-B by commercial/plenum/wet-crawlspace context while allowing residential stud walls', () => {
    const resNmb: PlacementCandidate = {
      id: 'c_res',
      kind: 'cable',
      system: 'branch_circuit',
      material: 'nm-b',
      occupancy: 'residential',
      inPlenum: false,
      inWetCrawlspace: false,
      pos: [0, 1, 0],
    }
    expect(evaluatePlacementCandidate([SAMPLE_MATERIAL_NMB], resNmb, 'audit').legal).toBe(true)

    const commNmb: PlacementCandidate = { ...resNmb, occupancy: 'commercial' }
    expect(evaluatePlacementCandidate([SAMPLE_MATERIAL_NMB], commNmb, 'audit').legal).toBe(false)

    const commEmt: PlacementCandidate = { ...commNmb, material: 'emt' }
    expect(evaluatePlacementCandidate([SAMPLE_MATERIAL_NMB], commEmt, 'audit').legal).toBe(true)

    const plenumNmb: PlacementCandidate = { ...resNmb, inPlenum: true }
    expect(evaluatePlacementCandidate([SAMPLE_MATERIAL_NMB], plenumNmb, 'audit').legal).toBe(false)

    const crawlNmb: PlacementCandidate = { ...resNmb, inWetCrawlspace: true }
    expect(evaluatePlacementCandidate([SAMPLE_MATERIAL_NMB], crawlNmb, 'audit').legal).toBe(false)
  })

  it('enforces unconditional required/forbidden materials on dryer exhaust', () => {
    const pvcDryer: PlacementCandidate = {
      id: 'd1',
      kind: 'duct',
      system: 'dryer_vent',
      material: 'pvc',
      pos: [0, 0.5, 0],
    }
    expect(evaluatePlacementCandidate([SAMPLE_MATERIAL_DRYER], pvcDryer, 'audit').legal).toBe(false)

    const copperDryer: PlacementCandidate = { ...pvcDryer, material: 'copper' }
    expect(evaluatePlacementCandidate([SAMPLE_MATERIAL_DRYER], copperDryer, 'audit').legal).toBe(
      false,
    )

    const rigidAl: PlacementCandidate = { ...pvcDryer, material: 'rigid_aluminum' }
    expect(evaluatePlacementCandidate([SAMPLE_MATERIAL_DRYER], rigidAl, 'audit').legal).toBe(true)
  })
})

describe('routing-constraint evaluation', () => {
  it('enforces bends, slope, effective length cushion, cleanout interval, and nominal size', () => {
    const inLengthCushion: PlacementCandidate = {
      id: 'run1',
      kind: 'pipe',
      system: 'dryer_vent',
      pos: [0, 0.5, 0],
      bendDegrees: 270,
      slopeInPerFt: 0.25,
      effectiveLengthFt: 34.5, // audit <= 35, placement <= 34
      nominalSizeIn: 4,
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_ROUTING_DRYER], inLengthCushion, 'placement').legal,
    ).toBe(false)
    expect(evaluatePlacementCandidate([SAMPLE_ROUTING_DRYER], inLengthCushion, 'audit').legal).toBe(
      true,
    )

    const badBendsAndSlope: PlacementCandidate = {
      ...inLengthCushion,
      bendDegrees: 450,
      slopeInPerFt: 0.06,
      nominalSizeIn: 1.5,
      runLengthFt: 110,
      hasCleanout: false,
    }
    const res = evaluatePlacementCandidate([SAMPLE_ROUTING_DRYER], badBendsAndSlope, 'audit')
    expect(res.legal).toBe(false)
    expect(res.violations.length).toBe(4) // bends, slope, cleanout, nominal size

    const withCleanout: PlacementCandidate = {
      ...inLengthCushion,
      effectiveLengthFt: 20,
      runLengthFt: 110,
      hasCleanout: true,
    }
    expect(evaluatePlacementCandidate([SAMPLE_ROUTING_DRYER], withCleanout, 'audit').legal).toBe(
      true,
    )
  })
})

describe('wall-cavity-fit evaluation', () => {
  it('rejects 3" pipe in 2x4 wall while allowing 2" pipe in 2x4 and 3" pipe in 2x6 wet wall', () => {
    const threeIn2x4: PlacementCandidate = {
      id: 'wc_branch',
      kind: 'dwv_pipe',
      pos: [1, 0.5, 1],
      nominalSizeIn: 3,
      wallThicknessM: 0.114,
    }
    expect(evaluatePlacementCandidate([SAMPLE_WALL_CAVITY_FIT], threeIn2x4, 'audit').legal).toBe(
      false,
    )

    const twoIn2x4: PlacementCandidate = { ...threeIn2x4, nominalSizeIn: 2 }
    expect(evaluatePlacementCandidate([SAMPLE_WALL_CAVITY_FIT], twoIn2x4, 'placement').legal).toBe(
      true,
    )

    // 0.145m wall: >= 0.140m (audit), < 0.150m (placement)
    const cushionWall: PlacementCandidate = { ...threeIn2x4, wallThicknessM: 0.145 }
    expect(
      evaluatePlacementCandidate([SAMPLE_WALL_CAVITY_FIT], cushionWall, 'placement').legal,
    ).toBe(false)
    expect(evaluatePlacementCandidate([SAMPLE_WALL_CAVITY_FIT], cushionWall, 'audit').legal).toBe(
      true,
    )
  })
})

describe('wind-seismic-threshold evaluation', () => {
  it('enforces wind uplift connectors, seismic hold-downs/sill bolts, and footing/bearing margins', () => {
    const underAnchored: PlacementCandidate = {
      id: 'sw1',
      kind: 'shear_wall',
      pos: [0, 0, 0],
      designWindMph: 155,
      seismicDesignCategory: 'D1',
      hasRoofTie: false,
      hasStrap: false,
      hasHeavyStrap: false,
      hasHoldDown: false,
      hasSillBolt: false,
      footingWidthIn: 11,
      bearingIn: 1.25,
    }
    const res = evaluatePlacementCandidate([SAMPLE_WIND_SEISMIC], underAnchored, 'audit')
    expect(res.legal).toBe(false)
    expect(res.violations.length).toBe(7)

    // Cushion check: footingWidthIn 12.5" >= 12" (audit), < 13" (placement with 0.0254m = 1" margin)
    const footingCushion: PlacementCandidate = {
      id: 'ftg1',
      kind: 'footing',
      pos: [0, 0, 0],
      footingWidthIn: 12.5,
      bearingIn: 3.0,
    }
    expect(
      evaluatePlacementCandidate([SAMPLE_WIND_SEISMIC], footingCushion, 'placement').legal,
    ).toBe(false)
    expect(evaluatePlacementCandidate([SAMPLE_WIND_SEISMIC], footingCushion, 'audit').legal).toBe(
      true,
    )
  })
})

describe('filterLegalCandidates & evaluateDeclarativeRules contracts', () => {
  it('partitions generic candidates while preserving extra metadata fields', () => {
    type TaggedCandidate = PlacementCandidate & { readonly wallId: string; readonly score: number }
    const candidates: TaggedCandidate[] = [
      {
        id: 'ok1',
        kind: 'receptacle',
        pos: [1, 0.4, 1],
        nearFixtures: [{ kind: 'bathtub', horizontalDistM: 1.2 }],
        wallId: 'w1',
        score: 99,
      },
      {
        id: 'cushion1',
        kind: 'receptacle',
        pos: [1, 0.4, 1],
        nearFixtures: [{ kind: 'bathtub', horizontalDistM: 0.92 }],
        wallId: 'w2',
        score: 50,
      },
      {
        id: 'bad1',
        kind: 'receptacle',
        pos: [1, 0.4, 1],
        nearFixtures: [{ kind: 'bathtub', horizontalDistM: 0.4 }],
        wallId: 'w3',
        score: 10,
      },
    ]

    const { legal, rejected } = filterLegalCandidates([SAMPLE_FIXTURE_KEEPOUT_TUB], candidates)
    expect(legal.map((c) => c.id)).toEqual(['ok1'])
    expect(legal[0]?.wallId).toBe('w1')
    expect(legal[0]?.score).toBe(99)
    expect(rejected.map((r) => r.candidate.id)).toEqual(['cushion1', 'bad1'])
    expect(rejected[0]?.violations.length).toBe(1)
  })

  it('evaluates trade-filtered rules in audit mode and returns exact { ok, tool, summary, data } envelope', () => {
    const candidates: PlacementCandidate[] = [
      {
        id: 'r_cushion',
        kind: 'receptacle',
        pos: [1, 0.4, 1],
        nearFixtures: [{ kind: 'bathtub', horizontalDistM: 0.92 }], // passes audit (>= 0.914)
      },
      {
        id: 'p_bath',
        kind: 'panel',
        pos: [2, 1.5, 2],
        roomCategory: 'bathroom', // fails audit (error)
      },
    ]

    const report = evaluateDeclarativeRules(ALL_SAMPLE_RULES, candidates, {
      trade: 'electrical',
      tool: 'nec_audit',
    })
    expect(report.ok).toBe(false)
    expect(report.tool).toBe('nec_audit')
    expect(report.data.trade).toBe('electrical')
    expect(report.data.rulesEvaluated).toBe(
      ALL_SAMPLE_RULES.filter((r) => r.trade === 'electrical').length,
    )
    expect(report.data.violationCount).toBe(1)
    expect(report.data.violations[0]?.ruleId).toBe('nec-240-24-panel-zone')
    expect(report.summary).toContain('electrical audit found 1 violation(s)')

    // Warnings-only report keeps ok: true while surfacing the warning violation
    const hvacReport = evaluateDeclarativeRules(
      ALL_SAMPLE_RULES,
      [
        {
          id: 'cond_warn',
          kind: 'condenser',
          pos: [0, 0.3, 0],
          openingKind: 'door',
          openingHorizontalDistM: 1.8,
        },
      ],
      { trade: 'hvac' },
    )
    expect(hvacReport.ok).toBe(true)
    expect(hvacReport.tool).toBe('evaluate_declarative_rules')
    expect(hvacReport.data.violationCount).toBe(1)
    expect(hvacReport.data.violations[0]?.severity).toBe('warning')
  })
})

describe('validateRuleTable', () => {
  it('accepts a valid multi-trade rule table', () => {
    const res = validateRuleTable(ALL_SAMPLE_RULES)
    expect(res.valid).toBe(true)
    expect(res.errors).toEqual([])
  })

  it('rejects duplicate IDs, empty codeRef, negative/NaN placementMarginM, and invalid numeric bounds', () => {
    const invalidRules: DeclarativeRule[] = [
      { ...SAMPLE_PROHIBITED_ZONE, id: 'dup-id', codeRef: '   ', placementMarginM: -0.05 },
      { ...SAMPLE_PROHIBITED_ZONE, id: 'dup-id', placementMarginM: Number.NaN },
      {
        ...SAMPLE_ELEVATION_BAND_PANEL,
        id: 'bad-band',
        params: { targetKinds: ['panel'], minYM: 2.5, maxYM: 1.0 },
      },
      {
        ...SAMPLE_FIXTURE_KEEPOUT_STOVE,
        id: 'bad-vband',
        params: {
          ...SAMPLE_FIXTURE_KEEPOUT_STOVE.params,
          minHorizontalM: -1,
          verticalBandM: [2.0, 1.0],
        },
      },
    ]

    const res = validateRuleTable(invalidRules)
    expect(res.valid).toBe(false)
    expect(res.errors.some((e) => e.includes('duplicate rule id "dup-id"'))).toBe(true)
    expect(res.errors.some((e) => e.includes('codeRef must be a non-empty string'))).toBe(true)
    expect(res.errors.some((e) => e.includes('placementMarginM must be a finite number >= 0'))).toBe(
      true,
    )
    expect(res.errors.some((e) => e.includes('cannot exceed maxYM'))).toBe(true)
    expect(res.errors.some((e) => e.includes('verticalBandM'))).toBe(true)
  })
})

describe('INV-MEP-08 Generator-Auditor Soundness Invariant Proof', () => {
  it('guarantees every candidate passing placement mode ALWAYS passes audit mode (deterministic 1000-case sweep)', () => {
    // Deterministic LCG PRNG (zero Math.random() per INV-MEP-09)
    let seed = 0x5eed1234
    const nextRand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const pick = <T>(arr: readonly T[]): T => arr[Math.floor(nextRand() * arr.length)]!

    // Include both normal rules AND an adversarial negative-margin rule to verify clamping
    const adversarialRules: DeclarativeRule[] = [
      ...ALL_SAMPLE_RULES,
      {
        ...SAMPLE_FIXTURE_KEEPOUT_TUB,
        id: 'adversarial-negative-margin',
        placementMarginM: -0.5,
      },
    ]

    const kinds = [
      'panel',
      'receptacle',
      'switch',
      'condenser',
      'vent_pipe',
      'pipe',
      'dwv_pipe',
      'shear_wall',
      'footing',
    ] as const
    const rooms = ['living', 'kitchen', 'bathroom', 'clothes_closet', 'garage', 'exterior', 'attic']
    const systems = ['branch_circuit', 'dryer_vent', 'dwv_drain', 'supply_water']
    const materials = ['nm-b', 'emt', 'pvc', 'rigid_aluminum', 'copper']
    const sdcs = ['A', 'B', 'C', 'D0', 'D2']

    let placementLegalCount = 0
    let cushionOnlyRejectedCount = 0

    for (let i = 0; i < 1000; i++) {
      const kind = pick(kinds)
      const isStructural = kind === 'shear_wall' || kind === 'footing'
      const isPlumbing = kind === 'vent_pipe' || kind === 'pipe' || kind === 'dwv_pipe'
      const candidate: PlacementCandidate = {
        id: `cand_${i}`,
        kind,
        role: kind,
        pos: [nextRand() * 10, 0.35 + nextRand() * 2.5, nextRand() * 10],
        roomCategory: pick(rooms),
        wallThicknessM: isPlumbing ? 0.1 + nextRand() * 0.08 : undefined,
        nominalSizeIn: isPlumbing ? pick([1.5, 2, 3, 4]) : undefined,
        material: pick(materials),
        system: isPlumbing ? pick(['dryer_vent', 'dwv_drain', 'supply_water']) : 'branch_circuit',
        nemaRating: pick(['NEMA-1', 'NEMA-3R', 'NEMA-4X']),
        floodRimM: kind === 'vent_pipe' ? 0.8 + nextRand() * 0.3 : undefined,
        bendDegrees: isPlumbing ? nextRand() * 420 : undefined,
        slopeInPerFt: isPlumbing ? 0.08 + nextRand() * 0.25 : undefined,
        effectiveLengthFt: isPlumbing ? 25 + nextRand() * 15 : undefined,
        runLengthFt: isPlumbing ? 80 + nextRand() * 35 : undefined,
        hasCleanout: nextRand() > 0.5,
        occupancy: pick(['residential', 'commercial']),
        inPlenum: nextRand() > 0.75,
        inWetCrawlspace: nextRand() > 0.75,
        openingKind: nextRand() > 0.5 ? pick(['door', 'window']) : undefined,
        openingSillYM: nextRand() > 0.3 ? nextRand() * 1.1 : undefined,
        openingHeadYM: 2.0 + nextRand() * 0.3,
        openingHorizontalDistM: nextRand() * 3.0,
        ceilingHeightM: 2.6 + nextRand() * 0.4,
        roofSurfaceYM: 2.8 + nextRand() * 1.0,
        handleHeightM: 1.4 + nextRand() * 0.7,
        workingSpaceWidthM: 0.72 + nextRand() * 0.25,
        workingSpaceDepthM: 0.88 + nextRand() * 0.25,
        workingSpaceHeightM: 1.92 + nextRand() * 0.35,
        dedicatedOverheadClearHeightM: 1.78 + nextRand() * 0.35,
        nearFixtures:
          kind === 'receptacle' || kind === 'switch'
            ? [
                {
                  kind: pick(['bathtub', 'shower', 'stove', 'sink']),
                  horizontalDistM: nextRand() * 1.3,
                  separatedByWall: nextRand() > 0.7,
                },
              ]
            : undefined,
        designWindMph: isStructural ? 100 + nextRand() * 65 : undefined,
        seismicDesignCategory: isStructural ? pick(sdcs) : undefined,
        hasRoofTie: isStructural ? nextRand() > 0.25 : undefined,
        hasStrap: isStructural ? nextRand() > 0.25 : undefined,
        hasHeavyStrap: isStructural ? nextRand() > 0.25 : undefined,
        hasHoldDown: isStructural ? nextRand() > 0.25 : undefined,
        hasSillBolt: isStructural ? nextRand() > 0.25 : undefined,
        footingWidthIn: isStructural ? 10.5 + nextRand() * 5 : undefined,
        bearingIn: isStructural ? 1.2 + nextRand() * 2.2 : undefined,
      }

      const placementRes = evaluatePlacementCandidate(adversarialRules, candidate, 'placement')
      const auditRes = evaluatePlacementCandidate(adversarialRules, candidate, 'audit')

      // Core INV-MEP-08 soundness: placement legal => audit legal (zero violations)
      if (placementRes.legal) {
        placementLegalCount++
        expect(auditRes.legal).toBe(true)
        expect(auditRes.violations.length).toBe(0)
      }

      // Stronger subset monotonicity: every ruleId violated in audit MUST be violated in placement
      const placementRuleIds = new Set(placementRes.violations.map((v) => v.ruleId))
      for (const av of auditRes.violations) {
        expect(placementRuleIds.has(av.ruleId)).toBe(true)
      }

      if (!placementRes.legal && auditRes.legal) {
        cushionOnlyRejectedCount++
      }
    }

    // Ensure the sweep exercised both legal placements and active cushion rejections
    expect(placementLegalCount).toBeGreaterThan(100)
    expect(cushionOnlyRejectedCount).toBeGreaterThan(10)
  })
})
