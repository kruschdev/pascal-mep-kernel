/**
 * Layer 3 — Single-Source Declarative Building/MEP Code Rule Schema (`@kruschdev/pascal-mep-kernel/rules`).
 *
 * Enforces `INV-MEP-01` (pure zero-dependency TypeScript) and `INV-MEP-08` (single-source
 * rule tables consumed by both placement/routing generators and post-hoc code auditors, with
 * non-negative `placementMarginM >= 0` so placement is never looser than audit).
 */

import type { TradeId, Vec3 } from '../types'

export type RuleSeverity = 'error' | 'warning' | 'info'

export type RuleEvaluationMode = 'placement' | 'audit'

export type DeclarativeRuleKind =
  | 'prohibited-zone'
  | 'fixture-keepout'
  | 'opening-keepout'
  | 'elevation-band'
  | 'working-space'
  | 'material-policy'
  | 'routing-constraint'
  | 'wall-cavity-fit'
  | 'wind-seismic-threshold'

export type DeclarativeRuleBase = {
  readonly id: string
  readonly trade: TradeId
  readonly codeRef: string
  readonly severity: RuleSeverity
  readonly category: string
  readonly title: string
  readonly suggestedFix: string
  /**
   * Optional non-negative cushion (meters) applied ONLY during `'placement'` mode so
   * generated placements are strictly at least as conservative as `'audit'` thresholds.
   * Clamped `>= 0` via `effectivePlacementThreshold` (`INV-MEP-08`).
   */
  readonly placementMarginM?: number
}

export type ProhibitedZoneParams = {
  readonly targetKinds: readonly string[]
  readonly prohibitedRoomCategories: readonly string[]
  readonly forbiddenNemaOutdoors?: readonly string[]
  readonly requireBelowCeilingForAttic?: boolean
}

export type ProhibitedZoneRule = DeclarativeRuleBase & {
  readonly kind: 'prohibited-zone'
  readonly params: ProhibitedZoneParams
}

export type FixtureKeepoutParams = {
  readonly targetRoles: readonly string[]
  readonly fixtureKinds: readonly string[]
  readonly minHorizontalM: number
  readonly maxVerticalM?: number
  readonly minVerticalM?: number
  readonly verticalBandM?: readonly [number, number]
  readonly respectWallSeparation?: boolean
}

export type FixtureKeepoutRule = DeclarativeRuleBase & {
  readonly kind: 'fixture-keepout'
  readonly params: FixtureKeepoutParams
}

export type OpeningKeepoutParams = {
  readonly targetRoles: readonly string[]
  readonly blockDoors: boolean
  readonly blockWindows: boolean
  readonly floorToCeilingSillThresholdM?: number
  readonly trimClearanceM: number
}

export type OpeningKeepoutRule = DeclarativeRuleBase & {
  readonly kind: 'opening-keepout'
  readonly params: OpeningKeepoutParams
}

export type ElevationBandParams = {
  readonly targetKinds: readonly string[]
  readonly minYM?: number
  readonly maxYM?: number
  readonly minAboveFloodRimM?: number
  readonly maxHandleHeightM?: number
  /**
   * Signed vertical clearance below `roofSurfaceYM` (`y <= roofSurfaceYM - effRoofMargin`).
   * Positive values require clearance below the roof surface; negative values express an
   * audit tolerance above the roof plane (paired with `placementMarginM >= 0` for stricter placement).
   */
  readonly roofMarginM?: number
  readonly atticThresholdOffsetM?: number
}

export type ElevationBandRule = DeclarativeRuleBase & {
  readonly kind: 'elevation-band'
  readonly params: ElevationBandParams
}

export type WorkingSpaceParams = {
  readonly targetKinds: readonly string[]
  readonly widthM: number
  readonly depthM: number
  readonly heightM: number
  readonly dedicatedOverheadHeightM?: number
}

export type WorkingSpaceRule = DeclarativeRuleBase & {
  readonly kind: 'working-space'
  readonly params: WorkingSpaceParams
}

export type MaterialPolicyParams = {
  readonly targetSystems: readonly string[]
  readonly forbiddenMaterials?: readonly string[]
  readonly requiredMaterials?: readonly string[]
  readonly forbiddenInCommercial?: boolean
  readonly forbiddenInPlenum?: boolean
  readonly forbiddenInWetCrawlspace?: boolean
}

export type MaterialPolicyRule = DeclarativeRuleBase & {
  readonly kind: 'material-policy'
  readonly params: MaterialPolicyParams
}

export type RoutingConstraintParams = {
  readonly targetSystems: readonly string[]
  readonly maxBendDegrees?: number
  readonly minSlopeInPerFt?: number
  /**
   * Optional non-negative slope cushion (in/ft) applied ONLY during `'placement'` mode so
   * generated runs enforce `slopeInPerFt >= minSlopeInPerFt + placementSlopeMarginInPerFt`
   * in honest `in/ft` units (`INV-MEP-08`).
   */
  readonly placementSlopeMarginInPerFt?: number
  readonly maxEffectiveLengthFt?: number
  readonly maxLengthFtWithoutCleanout?: number
  readonly minNominalSizeIn?: number
}

export type RoutingConstraintRule = DeclarativeRuleBase & {
  readonly kind: 'routing-constraint'
  readonly params: RoutingConstraintParams
}

export type WallCavityFitParams = {
  readonly minPipeNominalIn: number
  readonly minWallThicknessM: number
  readonly max2x4WallThicknessM: number
}

export type WallCavityFitRule = DeclarativeRuleBase & {
  readonly kind: 'wall-cavity-fit'
  readonly params: WallCavityFitParams
}

export type WindSeismicThresholdParams = {
  readonly roofTieWindMph: number
  readonly strapWindMph: number
  readonly heavyStrapWindMph: number
  readonly holdDownWindMph: number
  readonly highSeismicCategories: readonly string[]
  readonly sillBoltSeismicCategories: readonly string[]
  readonly minFootingWidthIn: number
  readonly minBearingToleranceIn: number
  /**
   * Optional statutory minimum bearing length in inches (e.g., `1.5` per IRC R502.6).
   * When set, `'audit'` mode allows `Math.max(0, minBearingLengthIn - minBearingToleranceIn)`
   * while `'placement'` mode requires `minBearingLengthIn + marginIn` (`INV-MEP-08`).
   */
  readonly minBearingLengthIn?: number
}

export type WindSeismicThresholdRule = DeclarativeRuleBase & {
  readonly kind: 'wind-seismic-threshold'
  readonly params: WindSeismicThresholdParams
}

export type DeclarativeRule =
  | ProhibitedZoneRule
  | FixtureKeepoutRule
  | OpeningKeepoutRule
  | ElevationBandRule
  | WorkingSpaceRule
  | MaterialPolicyRule
  | RoutingConstraintRule
  | WallCavityFitRule
  | WindSeismicThresholdRule

export type DeclarativeRuleByKind<K extends DeclarativeRuleKind> = Extract<
  DeclarativeRule,
  { readonly kind: K }
>

export type NearFixtureMeasurement = {
  readonly kind: string
  readonly horizontalDistM: number
  readonly separatedByWall?: boolean
}

export type PlacementCandidate = {
  readonly id?: string
  readonly kind: string
  readonly role?: string
  readonly pos: Vec3
  readonly roomCategory?: string
  readonly wallThicknessM?: number
  readonly nominalSizeIn?: number
  readonly material?: string
  readonly system?: string
  readonly nemaRating?: string
  readonly floodRimM?: number
  readonly bendDegrees?: number
  readonly slopeInPerFt?: number
  readonly effectiveLengthFt?: number
  readonly occupancy?: 'residential' | 'commercial'
  readonly inPlenum?: boolean
  readonly inWetCrawlspace?: boolean
  readonly openingSillYM?: number
  readonly openingHeadYM?: number
  readonly openingKind?: 'door' | 'window'
  readonly nearFixtures?: readonly NearFixtureMeasurement[]
  readonly wallSeparated?: boolean
  // Optional contextual measurements for full 9-variant evaluation:
  readonly isOutdoors?: boolean
  readonly ceilingHeightM?: number
  readonly roofSurfaceYM?: number
  readonly handleHeightM?: number
  readonly openingHorizontalDistM?: number
  readonly workingSpaceWidthM?: number
  readonly workingSpaceDepthM?: number
  readonly workingSpaceHeightM?: number
  readonly dedicatedOverheadClearHeightM?: number
  readonly hasCleanout?: boolean
  readonly runLengthFt?: number
  readonly designWindMph?: number
  readonly seismicDesignCategory?: string
  readonly hasRoofTie?: boolean
  readonly hasStrap?: boolean
  readonly hasHeavyStrap?: boolean
  readonly hasHoldDown?: boolean
  readonly hasSillBolt?: boolean
  readonly footingWidthIn?: number
  readonly bearingIn?: number
}

export type RuleViolation = {
  readonly ruleId: string
  readonly codeRef: string
  readonly severity: RuleSeverity
  readonly category: string
  readonly title: string
  readonly message: string
  readonly suggestedFix: string
  readonly nodeIds: readonly string[]
}

export type CandidateEvaluationResult = {
  readonly legal: boolean
  readonly violations: readonly RuleViolation[]
}

/** Backwards-compatible alias for `CandidateEvaluationResult` (`CON-K23-03`). */
export type CandidateCheckResult = CandidateEvaluationResult

export type RuleEvaluationSummary = {
  readonly ok: boolean
  readonly tool: string
  readonly summary: string
  readonly data: {
    readonly trade: TradeId
    readonly rulesEvaluated: number
    readonly violationCount: number
    readonly violations: readonly RuleViolation[]
  }
}

export type RuleTableValidationResult = {
  readonly valid: boolean
  readonly errors: readonly string[]
}
