import { describe, expect, it } from 'bun:test'
import {
  evaluatePlacementCandidate,
  validateRuleTable,
  type CandidateCheckResult,
  type CandidateEvaluationResult,
  type DeclarativeRule,
  type ElevationBandRule,
  type FixtureKeepoutRule,
  type MaterialPolicyRule,
  type OpeningKeepoutRule,
  type PlacementCandidate,
  type ProhibitedZoneRule,
  type RoutingConstraintRule,
  type WindSeismicThresholdRule,
  type WorkingSpaceRule,
} from '../rules/index'

const BASE_ROUTING: RoutingConstraintRule = {
  id: 'rt-base',
  trade: 'plumbing',
  codeRef: 'IPC 704.1',
  severity: 'error',
  category: 'routing',
  title: 'Drain slope and run limits',
  suggestedFix: 'Increase slope or shorten run.',
  kind: 'routing-constraint',
  params: {
    targetSystems: ['dwv_drain', 'condensate'],
    maxBendDegrees: 360,
    minSlopeInPerFt: 0.125,
    placementSlopeMarginInPerFt: 0.025,
    maxEffectiveLengthFt: 35,
    maxLengthFtWithoutCleanout: 100,
    minNominalSizeIn: 1.5,
  },
}

const BASE_ELEVATION: ElevationBandRule = {
  id: 'eb-base',
  trade: 'electrical',
  codeRef: 'NEC 240.24(A)',
  severity: 'error',
  category: 'elevation',
  title: 'Elevation band limits',
  suggestedFix: 'Adjust mounting elevation.',
  kind: 'elevation-band',
  params: {
    targetKinds: ['panel'],
    minYM: 0.3,
    maxYM: 2.2,
    minAboveFloodRimM: 0.1524,
    maxHandleHeightM: 2.0,
    roofMarginM: 0.15,
    atticThresholdOffsetM: 0.05,
  },
}

const BASE_FIXTURE: FixtureKeepoutRule = {
  id: 'fk-base',
  trade: 'electrical',
  codeRef: 'NEC 406.9(C)',
  severity: 'error',
  category: 'wet-zone',
  title: 'Tub/shower keepout',
  suggestedFix: 'Shift receptacle outside tub zone.',
  kind: 'fixture-keepout',
  params: {
    targetRoles: ['receptacle'],
    fixtureKinds: ['bathtub'],
    minHorizontalM: 0.914,
    minVerticalM: 0.2,
    maxVerticalM: 2.438,
  },
}

const BASE_OPENING: OpeningKeepoutRule = {
  id: 'ok-base',
  trade: 'electrical',
  codeRef: 'NEC 210.52(A)(2)(1)',
  severity: 'error',
  category: 'opening-clearance',
  title: 'Floor-to-ceiling glass keepout',
  suggestedFix: 'Move receptacle off glazing.',
  kind: 'opening-keepout',
  params: {
    targetRoles: ['receptacle'],
    blockDoors: true,
    blockWindows: true,
    floorToCeilingSillThresholdM: 0.08,
    trimClearanceM: 0.15,
  },
}

const BASE_WORKING_SPACE: WorkingSpaceRule = {
  id: 'ws-base',
  trade: 'electrical',
  codeRef: 'NEC 110.26(A)/(E)',
  severity: 'error',
  category: 'working-space',
  title: 'Panel working space',
  suggestedFix: 'Clear panel working space and overhead.',
  kind: 'working-space',
  params: {
    targetKinds: ['panel'],
    widthM: 0.762,
    depthM: 0.914,
    heightM: 1.981,
    dedicatedOverheadHeightM: 1.829,
  },
}

const BASE_WIND_SEISMIC: WindSeismicThresholdRule = {
  id: 'wst-base',
  trade: 'structural',
  codeRef: 'IRC R502.6 / R802.11',
  severity: 'error',
  category: 'bearing-and-uplift',
  title: 'Structural bearing and wind/seismic thresholds',
  suggestedFix: 'Increase bearing length or install uplift hardware.',
  kind: 'wind-seismic-threshold',
  params: {
    roofTieWindMph: 115,
    strapWindMph: 130,
    heavyStrapWindMph: 150,
    holdDownWindMph: 130,
    highSeismicCategories: ['D0', 'D1', 'D2', 'E'],
    sillBoltSeismicCategories: ['C', 'D0', 'D1', 'D2', 'E'],
    minFootingWidthIn: 12,
    minBearingLengthIn: 1.5,
    minBearingToleranceIn: 0.05,
  },
}

describe('BUG-K23-13: complete validateRuleTable validation across all rule kinds', () => {
  it('accepts valid rules with all optional numeric fields populated (including signed offsets)', () => {
    const validRules: DeclarativeRule[] = [
      BASE_ROUTING,
      {
        ...BASE_ELEVATION,
        params: {
          ...BASE_ELEVATION.params,
          minYM: -0.5, // basement elevation allowed
          atticThresholdOffsetM: -0.02, // signed offset below ceiling allowed
        },
      },
      BASE_FIXTURE,
      BASE_OPENING,
      BASE_WORKING_SPACE,
      BASE_WIND_SEISMIC,
    ]
    const res = validateRuleTable(validRules)
    expect(res.valid).toBe(true)
    expect(res.errors).toEqual([])
  })

  it('rejects NaN, Infinity, and negative values on all routing-constraint numeric fields', () => {
    const badRules: RoutingConstraintRule[] = [
      { ...BASE_ROUTING, id: 'rt-1', params: { ...BASE_ROUTING.params, maxBendDegrees: -90 } },
      { ...BASE_ROUTING, id: 'rt-2', params: { ...BASE_ROUTING.params, minSlopeInPerFt: Number.NaN } },
      {
        ...BASE_ROUTING,
        id: 'rt-3',
        params: { ...BASE_ROUTING.params, placementSlopeMarginInPerFt: -0.01 },
      },
      {
        ...BASE_ROUTING,
        id: 'rt-4',
        params: { ...BASE_ROUTING.params, maxEffectiveLengthFt: Number.POSITIVE_INFINITY },
      },
      {
        ...BASE_ROUTING,
        id: 'rt-5',
        params: { ...BASE_ROUTING.params, maxLengthFtWithoutCleanout: Number.NEGATIVE_INFINITY },
      },
      { ...BASE_ROUTING, id: 'rt-6', params: { ...BASE_ROUTING.params, minNominalSizeIn: -2 } },
    ]

    const res = validateRuleTable(badRules)
    expect(res.valid).toBe(false)
    expect(res.errors.length).toBe(6)
    expect(res.errors.some((e) => e.includes('maxBendDegrees'))).toBe(true)
    expect(res.errors.some((e) => e.includes('minSlopeInPerFt'))).toBe(true)
    expect(res.errors.some((e) => e.includes('placementSlopeMarginInPerFt'))).toBe(true)
    expect(res.errors.some((e) => e.includes('maxEffectiveLengthFt'))).toBe(true)
    expect(res.errors.some((e) => e.includes('maxLengthFtWithoutCleanout'))).toBe(true)
    expect(res.errors.some((e) => e.includes('minNominalSizeIn'))).toBe(true)
  })

  it('rejects NaN/Infinity on elevation-band minYM/maxYM and invalid optional elevation thresholds', () => {
    const badRules: ElevationBandRule[] = [
      { ...BASE_ELEVATION, id: 'eb-1', params: { targetKinds: ['panel'], minYM: Number.NaN } },
      {
        ...BASE_ELEVATION,
        id: 'eb-2',
        params: { targetKinds: ['panel'], maxYM: Number.POSITIVE_INFINITY },
      },
      {
        ...BASE_ELEVATION,
        id: 'eb-3',
        params: { targetKinds: ['panel'], minAboveFloodRimM: -0.05 },
      },
      { ...BASE_ELEVATION, id: 'eb-4', params: { targetKinds: ['panel'], maxHandleHeightM: 0 } },
      { ...BASE_ELEVATION, id: 'eb-5', params: { targetKinds: ['panel'], maxHandleHeightM: -1.2 } },
      {
        ...BASE_ELEVATION,
        id: 'eb-6',
        params: { targetKinds: ['panel'], roofMarginM: Number.NaN },
      },
      {
        ...BASE_ELEVATION,
        id: 'eb-7',
        params: { targetKinds: ['panel'], atticThresholdOffsetM: Number.NEGATIVE_INFINITY },
      },
    ]

    const res = validateRuleTable(badRules)
    expect(res.valid).toBe(false)
    expect(res.errors.length).toBe(7)
    expect(res.errors.some((e) => e.includes('minYM must be a finite'))).toBe(true)
    expect(res.errors.some((e) => e.includes('maxYM must be a finite'))).toBe(true)
    expect(res.errors.some((e) => e.includes('minAboveFloodRimM'))).toBe(true)
    expect(res.errors.filter((e) => e.includes('maxHandleHeightM')).length).toBe(2)
    expect(res.errors.some((e) => e.includes('roofMarginM'))).toBe(true)
    expect(res.errors.some((e) => e.includes('atticThresholdOffsetM'))).toBe(true)
  })

  it('validates fixture-keepout minVerticalM/maxVerticalM, opening-keepout sill threshold, and working-space overhead', () => {
    const badRules: DeclarativeRule[] = [
      { ...BASE_FIXTURE, id: 'fk-1', params: { ...BASE_FIXTURE.params, minVerticalM: -0.1 } },
      {
        ...BASE_FIXTURE,
        id: 'fk-2',
        params: { ...BASE_FIXTURE.params, maxVerticalM: Number.POSITIVE_INFINITY },
      },
      {
        ...BASE_FIXTURE,
        id: 'fk-3',
        params: { ...BASE_FIXTURE.params, minVerticalM: 2.5, maxVerticalM: 1.5 },
      },
      {
        ...BASE_OPENING,
        id: 'ok-1',
        params: { ...BASE_OPENING.params, floorToCeilingSillThresholdM: -0.02 },
      },
      {
        ...BASE_OPENING,
        id: 'ok-2',
        params: { ...BASE_OPENING.params, floorToCeilingSillThresholdM: Number.NaN },
      },
      {
        ...BASE_WORKING_SPACE,
        id: 'ws-1',
        params: { ...BASE_WORKING_SPACE.params, dedicatedOverheadHeightM: -1 },
      },
      {
        ...BASE_WORKING_SPACE,
        id: 'ws-2',
        params: { ...BASE_WORKING_SPACE.params, dedicatedOverheadHeightM: Number.POSITIVE_INFINITY },
      },
    ]

    const res = validateRuleTable(badRules)
    expect(res.valid).toBe(false)
    expect(res.errors.length).toBe(7)
    expect(res.errors.some((e) => e.includes('minVerticalM must be a finite number >= 0'))).toBe(true)
    expect(res.errors.some((e) => e.includes('maxVerticalM must be a finite number >= 0'))).toBe(true)
    expect(res.errors.some((e) => e.includes('cannot exceed maxVerticalM'))).toBe(true)
    expect(res.errors.filter((e) => e.includes('floorToCeilingSillThresholdM')).length).toBe(2)
    expect(res.errors.filter((e) => e.includes('dedicatedOverheadHeightM')).length).toBe(2)
  })

  it('validates wind-seismic-threshold minBearingLengthIn and placementMarginM across all rule kinds', () => {
    const badProhibited: ProhibitedZoneRule = {
      id: 'pz-bad-margin',
      trade: 'electrical',
      codeRef: 'NEC 240.24',
      severity: 'error',
      category: 'panel',
      title: 'Bad margin prohibited zone',
      suggestedFix: 'Fix margin.',
      kind: 'prohibited-zone',
      placementMarginM: Number.POSITIVE_INFINITY,
      params: { targetKinds: ['panel'], prohibitedRoomCategories: ['bathroom'] },
    }
    const badMaterial: MaterialPolicyRule = {
      id: 'mp-bad-margin',
      trade: 'electrical',
      codeRef: 'NEC 334.12',
      severity: 'error',
      category: 'material',
      title: 'Bad margin material policy',
      suggestedFix: 'Fix margin.',
      kind: 'material-policy',
      placementMarginM: -0.05,
      params: { targetSystems: ['branch_circuit'], forbiddenMaterials: ['nm-b'] },
    }
    const badWindRules: DeclarativeRule[] = [
      {
        ...BASE_WIND_SEISMIC,
        id: 'wst-1',
        params: { ...BASE_WIND_SEISMIC.params, minBearingLengthIn: -1.5 },
      },
      {
        ...BASE_WIND_SEISMIC,
        id: 'wst-2',
        params: { ...BASE_WIND_SEISMIC.params, minBearingLengthIn: Number.NaN },
      },
      {
        ...BASE_WIND_SEISMIC,
        id: 'wst-3',
        params: { ...BASE_WIND_SEISMIC.params, minFootingWidthIn: Number.POSITIVE_INFINITY },
      },
      {
        ...BASE_WIND_SEISMIC,
        id: 'wst-4',
        params: { ...BASE_WIND_SEISMIC.params, roofTieWindMph: -115 },
      },
      badProhibited,
      badMaterial,
    ]

    const res = validateRuleTable(badWindRules)
    expect(res.valid).toBe(false)
    expect(res.errors.length).toBe(6)
    expect(res.errors.filter((e) => e.includes('minBearingLengthIn')).length).toBe(2)
    expect(res.errors.filter((e) => e.includes('wind-seismic-threshold numeric limits')).length).toBe(2)
    expect(res.errors.filter((e) => e.includes('placementMarginM')).length).toBe(2)
  })
})

describe('BUG-PS-10: wind-seismic minBearingLengthIn + minBearingToleranceIn soundness', () => {
  it('rejects 0.5" bearing, allows 1.46" in audit, and requires >= 1.5" in placement (INV-MEP-08)', () => {
    const rule: WindSeismicThresholdRule = {
      ...BASE_WIND_SEISMIC,
      placementMarginM: 0,
      params: {
        ...BASE_WIND_SEISMIC.params,
        minBearingLengthIn: 1.5,
        minBearingToleranceIn: 0.05,
      },
    }

    const mkCandidate = (bearingIn: number): PlacementCandidate => ({
      id: `beam_${bearingIn}`,
      kind: 'beam_support',
      pos: [0, 2.7, 0],
      bearingIn,
    })

    // 0.5" must fail BOTH audit (< 1.45") and placement (< 1.50")
    expect(evaluatePlacementCandidate([rule], mkCandidate(0.5), 'audit').legal).toBe(false)
    expect(evaluatePlacementCandidate([rule], mkCandidate(0.5), 'placement').legal).toBe(false)

    // 1.44" is below 1.5 - 0.05 = 1.45" -> fails both
    expect(evaluatePlacementCandidate([rule], mkCandidate(1.44), 'audit').legal).toBe(false)
    expect(evaluatePlacementCandidate([rule], mkCandidate(1.44), 'placement').legal).toBe(false)

    // 1.46" is within audit tolerance (>= 1.45") but below statutory placement floor (< 1.50")
    expect(evaluatePlacementCandidate([rule], mkCandidate(1.46), 'audit').legal).toBe(true)
    expect(evaluatePlacementCandidate([rule], mkCandidate(1.46), 'placement').legal).toBe(false)

    // 1.50" passes both audit and placement
    expect(evaluatePlacementCandidate([rule], mkCandidate(1.5), 'audit').legal).toBe(true)
    expect(evaluatePlacementCandidate([rule], mkCandidate(1.5), 'placement').legal).toBe(true)
  })

  it('adds placementMarginM on top of minBearingLengthIn during placement and preserves INV-MEP-08', () => {
    const ruleWithCushion: WindSeismicThresholdRule = {
      ...BASE_WIND_SEISMIC,
      placementMarginM: 0.0254, // +1.0" placement cushion -> placement >= 2.5", audit >= 1.45"
      params: {
        ...BASE_WIND_SEISMIC.params,
        minBearingLengthIn: 1.5,
        minBearingToleranceIn: 0.05,
      },
    }

    const at2in: PlacementCandidate = {
      id: 'beam_2in',
      kind: 'beam_support',
      pos: [0, 2.7, 0],
      bearingIn: 2.0,
    }
    expect(evaluatePlacementCandidate([ruleWithCushion], at2in, 'audit').legal).toBe(true)
    expect(evaluatePlacementCandidate([ruleWithCushion], at2in, 'placement').legal).toBe(false)

    const at2_5in: PlacementCandidate = { ...at2in, bearingIn: 2.5 }
    expect(evaluatePlacementCandidate([ruleWithCushion], at2_5in, 'placement').legal).toBe(true)
    expect(evaluatePlacementCandidate([ruleWithCushion], at2_5in, 'audit').legal).toBe(true)

    // Adversarial negative inputs must still preserve placement legal => audit legal
    const adversarialRule: WindSeismicThresholdRule = {
      ...BASE_WIND_SEISMIC,
      placementMarginM: -0.1,
      params: {
        ...BASE_WIND_SEISMIC.params,
        minBearingLengthIn: -0.5,
        minBearingToleranceIn: -0.2,
      },
    }
    for (const bearingIn of [0, 0.25, 0.5, 1.44, 1.45, 1.46, 1.5, 2.0, 2.5, 3.0]) {
      const c: PlacementCandidate = { id: `b_${bearingIn}`, kind: 'beam', pos: [0, 0, 0], bearingIn }
      for (const r of [ruleWithCushion, adversarialRule]) {
        const p = evaluatePlacementCandidate([r], c, 'placement')
        const a = evaluatePlacementCandidate([r], c, 'audit')
        if (p.legal) {
          expect(a.legal).toBe(true)
        }
      }
    }
  })

  it('remains backwards-compatible when minBearingLengthIn is omitted', () => {
    const legacyRule: WindSeismicThresholdRule = {
      ...BASE_WIND_SEISMIC,
      placementMarginM: 0.0254, // +1.0"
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

    const c14: PlacementCandidate = { id: 'l1', kind: 'beam', pos: [0, 0, 0], bearingIn: 1.4 }
    const c16: PlacementCandidate = { id: 'l2', kind: 'beam', pos: [0, 0, 0], bearingIn: 1.6 }
    const c26: PlacementCandidate = { id: 'l3', kind: 'beam', pos: [0, 0, 0], bearingIn: 2.6 }

    expect(evaluatePlacementCandidate([legacyRule], c14, 'audit').legal).toBe(false)
    expect(evaluatePlacementCandidate([legacyRule], c16, 'audit').legal).toBe(true)
    expect(evaluatePlacementCandidate([legacyRule], c16, 'placement').legal).toBe(false)
    expect(evaluatePlacementCandidate([legacyRule], c26, 'placement').legal).toBe(true)
  })
})

describe('CON-EH-05: routing-constraint placementSlopeMarginInPerFt unit-honest soundness', () => {
  it('tightens minSlopeInPerFt by placementSlopeMarginInPerFt in placement mode without mixing meters', () => {
    const slopeRule: RoutingConstraintRule = {
      ...BASE_ROUTING,
      id: 'imc-condensate-slope',
      trade: 'hvac',
      codeRef: 'IMC 307.2.1',
      placementMarginM: 10, // huge meter margin must NOT leak into in/ft slope threshold
      params: {
        targetSystems: ['condensate'],
        minSlopeInPerFt: 0.125,
        placementSlopeMarginInPerFt: 0.025, // placement requires >= 0.15 in/ft
      },
    }

    const mkRun = (slopeInPerFt: number): PlacementCandidate => ({
      id: `cond_${slopeInPerFt}`,
      kind: 'pipe',
      system: 'condensate',
      pos: [0, 1, 0],
      slopeInPerFt,
    })

    // 0.12 in/ft fails both audit (< 0.125) and placement (< 0.15)
    expect(evaluatePlacementCandidate([slopeRule], mkRun(0.12), 'audit').legal).toBe(false)
    expect(evaluatePlacementCandidate([slopeRule], mkRun(0.12), 'placement').legal).toBe(false)

    // 0.13 in/ft passes audit (>= 0.125) but fails placement (< 0.15)
    expect(evaluatePlacementCandidate([slopeRule], mkRun(0.13), 'audit').legal).toBe(true)
    expect(evaluatePlacementCandidate([slopeRule], mkRun(0.13), 'placement').legal).toBe(false)

    // 0.15 in/ft passes BOTH audit and placement (proving placementMarginM=10m did not corrupt slope)
    expect(evaluatePlacementCandidate([slopeRule], mkRun(0.15), 'audit').legal).toBe(true)
    expect(evaluatePlacementCandidate([slopeRule], mkRun(0.15), 'placement').legal).toBe(true)
  })

  it('clamps adversarial negative/NaN/Infinity placementSlopeMarginInPerFt to 0 (INV-MEP-08)', () => {
    for (const badMargin of [-0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const rule: RoutingConstraintRule = {
        ...BASE_ROUTING,
        params: {
          targetSystems: ['dwv_drain'],
          minSlopeInPerFt: 0.25,
          placementSlopeMarginInPerFt: badMargin,
        },
      }
      for (const slope of [0.1, 0.24, 0.25, 0.3]) {
        const c: PlacementCandidate = {
          id: `s_${slope}`,
          kind: 'pipe',
          system: 'dwv_drain',
          pos: [0, 0, 0],
          slopeInPerFt: slope,
        }
        const p = evaluatePlacementCandidate([rule], c, 'placement')
        const a = evaluatePlacementCandidate([rule], c, 'audit')
        if (p.legal) {
          expect(a.legal).toBe(true)
        }
        expect(p.legal).toBe(a.legal)
      }
    }
  })
})

describe('CON-K23-03: CandidateCheckResult alias parity', () => {
  it('exports CandidateCheckResult as an exact alias for CandidateEvaluationResult', () => {
    const evalResult: CandidateEvaluationResult = evaluatePlacementCandidate(
      [BASE_ROUTING],
      {
        id: 'alias_ok',
        kind: 'pipe',
        system: 'dwv_drain',
        pos: [0, 0, 0],
        slopeInPerFt: 0.25,
      },
      'audit',
    )
    const checkResult: CandidateCheckResult = evalResult
    const roundTrip: CandidateEvaluationResult = checkResult
    expect(roundTrip.legal).toBe(true)
    expect(roundTrip.violations).toEqual([])
  })
})
