/**
 * Layer 3 — Dual-Projection Declarative Building/MEP Code Rule Evaluator (`@kruschdev/pascal-mep-kernel/rules`).
 *
 * Evaluates the EXACT same `DeclarativeRule` table in two mathematically coupled projections:
 * - `'placement'` mode (generators / `filterLegalCandidates`): tightens every threshold inward by
 *   `Math.max(0, rule.placementMarginM ?? 0)` via `effectivePlacementThreshold`.
 * - `'audit'` mode (auditors / `evaluateDeclarativeRules`): enforces exact statutory thresholds.
 *
 * Soundness invariant (`INV-MEP-08`):
 *   `evaluatePlacementCandidate(rules, c, 'placement').legal === true`
 *   ALWAYS implies
 *   `evaluatePlacementCandidate(rules, c, 'audit').legal === true`.
 */

import { INCHES_TO_METERS, METERS_TO_FEET, round3, type TradeId } from '../types'
import type {
  CandidateEvaluationResult,
  DeclarativeRule,
  ElevationBandRule,
  FixtureKeepoutRule,
  MaterialPolicyRule,
  OpeningKeepoutRule,
  PlacementCandidate,
  ProhibitedZoneRule,
  RoutingConstraintRule,
  RuleEvaluationMode,
  RuleEvaluationSummary,
  RuleTableValidationResult,
  RuleViolation,
  WallCavityFitRule,
  WindSeismicThresholdRule,
  WorkingSpaceRule,
} from './schema'

const OUTDOOR_ROOM_TOKENS = new Set([
  'exterior',
  'outdoor',
  'outdoors',
  'patio',
  'deck',
  'porch',
  'balcony',
  'yard',
])

function normalizeToken(value: string | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function matchesAnyToken(value: string | undefined, targets: readonly string[]): boolean {
  if (targets.length === 0) return false
  const norm = normalizeToken(value)
  if (!norm) return false
  for (const t of targets) {
    const nt = normalizeToken(t)
    if (nt === '*' || nt === norm) return true
  }
  return false
}

function clampNonNegativeMargin(margin: number | undefined): number {
  if (typeof margin !== 'number' || !Number.isFinite(margin) || margin <= 0) return 0
  return margin
}

/**
 * Derive a placement-mode threshold from an authoritative audit threshold and an optional
 * non-negative safety margin (`INV-MEP-08`).
 *
 * - `direction === 'min'`: placement requires `actual >= auditLimit + margin` (higher minimum).
 * - `direction === 'max'`: placement requires `actual <= auditLimit - margin` (lower maximum).
 *
 * Negative, `NaN`, or non-finite `placementMarginM` values are strictly clamped to `0` so
 * placement can NEVER be looser than audit.
 */
export function effectivePlacementThreshold(
  auditLimit: number,
  placementMarginM: number | undefined,
  direction: 'min' | 'max',
): number {
  const margin = clampNonNegativeMargin(placementMarginM)
  return direction === 'min' ? auditLimit + margin : auditLimit - margin
}

function resolveThreshold(
  auditLimit: number,
  placementMarginM: number | undefined,
  direction: 'min' | 'max',
  mode: RuleEvaluationMode,
): number {
  return mode === 'placement'
    ? effectivePlacementThreshold(auditLimit, placementMarginM, direction)
    : auditLimit
}

function makeViolation(
  rule: DeclarativeRule,
  candidate: PlacementCandidate,
  message: string,
): RuleViolation {
  return {
    ruleId: rule.id,
    codeRef: rule.codeRef,
    severity: rule.severity,
    category: rule.category,
    title: rule.title,
    message,
    suggestedFix: rule.suggestedFix,
    nodeIds: candidate.id ? [candidate.id] : [],
  }
}

function candidateFiniteY(candidate: PlacementCandidate): number | null {
  const y = Array.isArray(candidate.pos) ? candidate.pos[1] : undefined
  return typeof y === 'number' && Number.isFinite(y) ? y : null
}

function evaluateProhibitedZone(
  rule: ProhibitedZoneRule,
  candidate: PlacementCandidate,
  mode: RuleEvaluationMode,
): RuleViolation[] {
  const { params } = rule
  if (
    !matchesAnyToken(candidate.kind, params.targetKinds) &&
    !matchesAnyToken(candidate.role, params.targetKinds)
  ) {
    return []
  }

  const violations: RuleViolation[] = []
  const roomNorm = normalizeToken(candidate.roomCategory)

  // 1. Prohibited room category
  const roomProhibited =
    roomNorm.length > 0 && matchesAnyToken(roomNorm, params.prohibitedRoomCategories)
  if (roomProhibited) {
    violations.push(
      makeViolation(
        rule,
        candidate,
        `${candidate.kind} is prohibited in "${candidate.roomCategory}" (${rule.codeRef}).`,
      ),
    )
  }

  // 2. Forbidden NEMA rating in outdoor/exterior locations
  const isOutdoors = candidate.isOutdoors === true || OUTDOOR_ROOM_TOKENS.has(roomNorm)
  if (
    isOutdoors &&
    params.forbiddenNemaOutdoors &&
    params.forbiddenNemaOutdoors.length > 0 &&
    matchesAnyToken(candidate.nemaRating, params.forbiddenNemaOutdoors)
  ) {
    violations.push(
      makeViolation(
        rule,
        candidate,
        `${candidate.kind} with NEMA rating "${candidate.nemaRating}" is forbidden outdoors (${rule.codeRef}).`,
      ),
    )
  }

  // 3. Require placement below ceiling plane (prohibited in attic)
  if (params.requireBelowCeilingForAttic) {
    if (candidate.ceilingHeightM !== undefined) {
      if (!Number.isFinite(candidate.ceilingHeightM)) {
        violations.push(
          makeViolation(
            rule,
            candidate,
            `${candidate.kind} has non-finite ceiling height (${String(candidate.ceilingHeightM)}) and fails attic/ceiling check (${rule.codeRef}).`,
          ),
        )
      } else {
        const y = candidateFiniteY(candidate)
        const maxAllowedY = resolveThreshold(
          candidate.ceilingHeightM,
          rule.placementMarginM,
          'max',
          mode,
        )
        if (y === null || y > maxAllowedY) {
          violations.push(
            makeViolation(
              rule,
              candidate,
              y === null
                ? `${candidate.kind} has non-finite elevation (${String(candidate.pos?.[1])}) and fails ceiling limit ${round3(maxAllowedY)}m (${rule.codeRef}).`
                : `${candidate.kind} elevation ${round3(y)}m exceeds ceiling limit ${round3(maxAllowedY)}m (${rule.codeRef}).`,
            ),
          )
        }
      }
    } else if (roomNorm === 'attic' && !roomProhibited) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          `${candidate.kind} is prohibited in attic space above the ceiling (${rule.codeRef}).`,
        ),
      )
    }
  }

  return violations
}

function evaluateFixtureKeepout(
  rule: FixtureKeepoutRule,
  candidate: PlacementCandidate,
  mode: RuleEvaluationMode,
): RuleViolation[] {
  const { params } = rule
  if (
    !matchesAnyToken(candidate.role, params.targetRoles) &&
    !matchesAnyToken(candidate.kind, params.targetRoles)
  ) {
    return []
  }

  const nearFixtures = candidate.nearFixtures
  if (!nearFixtures || nearFixtures.length === 0) return []

  if (!Number.isFinite(params.minHorizontalM)) {
    return [
      makeViolation(
        rule,
        candidate,
        `Invalid non-finite fixture-keepout minHorizontalM threshold (${rule.codeRef}).`,
      ),
    ]
  }
  const y = candidateFiniteY(candidate)
  const effMinH = resolveThreshold(params.minHorizontalM, rule.placementMarginM, 'min', mode)

  // Vertical keepout checks: in placement mode, forbidden vertical zones expand outward
  // so audit forbidden set is always a subset of placement forbidden set.
  // When `y` is non-finite, fail closed (do not skip the horizontal keepout check).
  if (y !== null) {
    if (params.verticalBandM) {
      const [bandLow, bandHigh] = params.verticalBandM
      if (Number.isFinite(bandLow) && Number.isFinite(bandHigh)) {
        const effLow = resolveThreshold(bandLow, rule.placementMarginM, 'max', mode)
        const effHigh = resolveThreshold(bandHigh, rule.placementMarginM, 'min', mode)
        if (y < effLow || y > effHigh) return []
      }
    }
    if (params.minVerticalM !== undefined && Number.isFinite(params.minVerticalM)) {
      const effMinV = resolveThreshold(params.minVerticalM, rule.placementMarginM, 'max', mode)
      if (y < effMinV) return []
    }
    if (params.maxVerticalM !== undefined && Number.isFinite(params.maxVerticalM)) {
      const effMaxV = resolveThreshold(params.maxVerticalM, rule.placementMarginM, 'min', mode)
      if (y > effMaxV) return []
    }
  }

  const violations: RuleViolation[] = []
  for (const fx of nearFixtures) {
    if (!matchesAnyToken(fx.kind, params.fixtureKinds)) continue
    if (
      params.respectWallSeparation &&
      (fx.separatedByWall === true || candidate.wallSeparated === true)
    ) {
      continue
    }
    if (!Number.isFinite(fx.horizontalDistM)) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          `${candidate.role ?? candidate.kind} has non-finite distance (${String(fx.horizontalDistM)}) from "${fx.kind}" (minimum required ${round3(effMinH)}m, ${rule.codeRef}).`,
        ),
      )
      continue
    }

    // When effMinH === 0 (e.g., direct footprint overlap check), dist <= 0 violates;
    // when effMinH > 0, dist < effMinH violates.
    const violatesHorizontal =
      effMinH <= 0 ? fx.horizontalDistM <= 0 : fx.horizontalDistM < effMinH

    if (violatesHorizontal) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          `${candidate.role ?? candidate.kind} is ${round3(fx.horizontalDistM)}m from "${fx.kind}" (minimum required ${round3(effMinH)}m, ${rule.codeRef}).`,
        ),
      )
    }
  }

  return violations
}

function evaluateOpeningKeepout(
  rule: OpeningKeepoutRule,
  candidate: PlacementCandidate,
  mode: RuleEvaluationMode,
): RuleViolation[] {
  const { params } = rule
  if (
    !matchesAnyToken(candidate.role, params.targetRoles) &&
    !matchesAnyToken(candidate.kind, params.targetRoles)
  ) {
    return []
  }

  if (!candidate.openingKind) return []
  if (candidate.openingKind === 'door' && !params.blockDoors) return []
  if (candidate.openingKind === 'window' && !params.blockWindows) return []

  if (!Number.isFinite(params.trimClearanceM)) {
    return [
      makeViolation(
        rule,
        candidate,
        `Invalid non-finite opening-keepout trimClearanceM threshold (${rule.codeRef}).`,
      ),
    ]
  }
  const effTrim = resolveThreshold(params.trimClearanceM, rule.placementMarginM, 'min', mode)

  // Fail closed on non-finite opening geometry measurements (INV-MEP-08)
  if (
    candidate.openingHorizontalDistM !== undefined &&
    !Number.isFinite(candidate.openingHorizontalDistM)
  ) {
    return [
      makeViolation(
        rule,
        candidate,
        `${candidate.role ?? candidate.kind} has non-finite opening horizontal distance (${String(candidate.openingHorizontalDistM)}) (${rule.codeRef}).`,
      ),
    ]
  }
  if (candidate.openingSillYM !== undefined && !Number.isFinite(candidate.openingSillYM)) {
    return [
      makeViolation(
        rule,
        candidate,
        `${candidate.role ?? candidate.kind} has non-finite opening sill elevation (${String(candidate.openingSillYM)}) (${rule.codeRef}).`,
      ),
    ]
  }
  if (candidate.openingHeadYM !== undefined && !Number.isFinite(candidate.openingHeadYM)) {
    return [
      makeViolation(
        rule,
        candidate,
        `${candidate.role ?? candidate.kind} has non-finite opening head elevation (${String(candidate.openingHeadYM)}) (${rule.codeRef}).`,
      ),
    ]
  }

  if (
    candidate.openingSillYM !== undefined &&
    candidate.openingHeadYM !== undefined &&
    candidate.openingSillYM > candidate.openingHeadYM
  ) {
    return [
      makeViolation(
        rule,
        candidate,
        `${candidate.role ?? candidate.kind} has inverted opening bounds (sill ${round3(candidate.openingSillYM)}m > head ${round3(candidate.openingHeadYM)}m) (${rule.codeRef}).`,
      ),
    ]
  }

  // Horizontal proximity filter (if supplied by caller)
  if (candidate.openingHorizontalDistM !== undefined) {
    const clearHorizontally =
      effTrim <= 0
        ? candidate.openingHorizontalDistM > 0
        : candidate.openingHorizontalDistM >= effTrim
    if (clearHorizontally) return []
  }

  const y = candidateFiniteY(candidate)
  const hasSill = candidate.openingSillYM !== undefined
  const hasHead = candidate.openingHeadYM !== undefined

  // 1. Floor-to-ceiling glazing rule (e.g., NEC 210.52(A)(2)(1))
  if (
    params.floorToCeilingSillThresholdM !== undefined &&
    Number.isFinite(params.floorToCeilingSillThresholdM) &&
    hasSill
  ) {
    const effSillThreshold = resolveThreshold(
      params.floorToCeilingSillThresholdM,
      rule.placementMarginM,
      'min',
      mode,
    )
    const minGlazingY = Math.min(0, (candidate.openingSillYM as number) - effTrim)
    const maxHeadY = hasHead
      ? (candidate.openingHeadYM as number) + effTrim
      : Number.POSITIVE_INFINITY
    if (
      (candidate.openingSillYM as number) <= effSillThreshold &&
      (y === null || (y >= minGlazingY && y <= maxHeadY))
    ) {
      return [
        makeViolation(
          rule,
          candidate,
          `${candidate.role ?? candidate.kind} falls within floor-to-ceiling ${candidate.openingKind} glazing (sill ${round3(candidate.openingSillYM as number)}m <= ${round3(effSillThreshold)}m, ${rule.codeRef}).`,
        ),
      ]
    }
  }

  // 2. General 3D opening + trim keepout prism
  if (hasSill || hasHead) {
    const lowY = hasSill
      ? (candidate.openingSillYM as number) - effTrim
      : Number.NEGATIVE_INFINITY
    const highY = hasHead
      ? (candidate.openingHeadYM as number) + effTrim
      : Number.POSITIVE_INFINITY
    if (y === null || (y >= lowY && y <= highY)) {
      return [
        makeViolation(
          rule,
          candidate,
          y === null
            ? `${candidate.role ?? candidate.kind} has non-finite elevation (${String(candidate.pos?.[1])}) and fails ${candidate.openingKind} keepout [${hasSill ? round3(lowY) : '-inf'}m, ${hasHead ? round3(highY) : '+inf'}m] (${rule.codeRef}).`
            : `${candidate.role ?? candidate.kind} at y=${round3(y)}m intersects ${candidate.openingKind} opening/trim keepout [${hasSill ? round3(lowY) : '-inf'}m, ${hasHead ? round3(highY) : '+inf'}m] (${rule.codeRef}).`,
        ),
      ]
    }
    return []
  }

  // 3. No vertical bounds supplied -> full-height horizontal keepout violation
  return [
    makeViolation(
      rule,
      candidate,
      `${candidate.role ?? candidate.kind} violates ${candidate.openingKind} keepout clearance (${round3(effTrim)}m required, ${rule.codeRef}).`,
    ),
  ]
}

function evaluateElevationBand(
  rule: ElevationBandRule,
  candidate: PlacementCandidate,
  mode: RuleEvaluationMode,
): RuleViolation[] {
  const { params } = rule
  if (
    !matchesAnyToken(candidate.kind, params.targetKinds) &&
    !matchesAnyToken(candidate.role, params.targetKinds)
  ) {
    return []
  }

  const violations: RuleViolation[] = []
  const y = candidateFiniteY(candidate)
  if (y === null) {
    const hasExplicitHandleY =
      candidate.handleHeightM !== undefined && Number.isFinite(candidate.handleHeightM)
    const needsPosY =
      (params.minYM !== undefined && Number.isFinite(params.minYM)) ||
      (params.maxYM !== undefined && Number.isFinite(params.maxYM)) ||
      (params.minAboveFloodRimM !== undefined &&
        Number.isFinite(params.minAboveFloodRimM) &&
        candidate.floodRimM !== undefined) ||
      (params.maxHandleHeightM !== undefined &&
        Number.isFinite(params.maxHandleHeightM) &&
        !hasExplicitHandleY) ||
      (params.roofMarginM !== undefined &&
        Number.isFinite(params.roofMarginM) &&
        candidate.roofSurfaceYM !== undefined) ||
      (params.atticThresholdOffsetM !== undefined &&
        Number.isFinite(params.atticThresholdOffsetM) &&
        candidate.ceilingHeightM !== undefined)
    if (needsPosY) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          `${candidate.kind} has non-finite elevation (${String(candidate.pos?.[1])}) and fails elevation-band check (${rule.codeRef}).`,
        ),
      )
    }
    if (
      params.maxHandleHeightM !== undefined &&
      Number.isFinite(params.maxHandleHeightM) &&
      hasExplicitHandleY
    ) {
      const effMaxHandle = resolveThreshold(
        params.maxHandleHeightM,
        rule.placementMarginM,
        'max',
        mode,
      )
      if ((candidate.handleHeightM as number) > effMaxHandle) {
        violations.push(
          makeViolation(
            rule,
            candidate,
            `${candidate.kind} handle height ${round3(candidate.handleHeightM as number)}m exceeds maximum ${round3(effMaxHandle)}m (${rule.codeRef}).`,
          ),
        )
      }
    }
    return violations
  }

  if (params.minYM !== undefined && Number.isFinite(params.minYM)) {
    const effMinY = resolveThreshold(params.minYM, rule.placementMarginM, 'min', mode)
    if (y < effMinY) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          `${candidate.kind} elevation ${round3(y)}m is below minimum ${round3(effMinY)}m (${rule.codeRef}).`,
        ),
      )
    }
  }

  if (params.maxYM !== undefined && Number.isFinite(params.maxYM)) {
    const effMaxY = resolveThreshold(params.maxYM, rule.placementMarginM, 'max', mode)
    if (y > effMaxY) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          `${candidate.kind} elevation ${round3(y)}m exceeds maximum ${round3(effMaxY)}m (${rule.codeRef}).`,
        ),
      )
    }
  }

  if (
    params.minAboveFloodRimM !== undefined &&
    Number.isFinite(params.minAboveFloodRimM) &&
    candidate.floodRimM !== undefined
  ) {
    if (!Number.isFinite(candidate.floodRimM)) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          `${candidate.kind} has non-finite flood-rim elevation (${String(candidate.floodRimM)}) (${rule.codeRef}).`,
        ),
      )
    } else {
      const effClearance = resolveThreshold(
        params.minAboveFloodRimM,
        rule.placementMarginM,
        'min',
        mode,
      )
      const requiredY = candidate.floodRimM + effClearance
      if (y < requiredY) {
        violations.push(
          makeViolation(
            rule,
            candidate,
            `${candidate.kind} elevation ${round3(y)}m is below flood-rim minimum ${round3(requiredY)}m (${round3(candidate.floodRimM)}m + ${round3(effClearance)}m, ${rule.codeRef}).`,
          ),
        )
      }
    }
  }

  if (params.maxHandleHeightM !== undefined && Number.isFinite(params.maxHandleHeightM)) {
    if (candidate.handleHeightM !== undefined && !Number.isFinite(candidate.handleHeightM)) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          `${candidate.kind} has non-finite handle height (${String(candidate.handleHeightM)}) (${rule.codeRef}).`,
        ),
      )
    } else {
      const handleY = candidate.handleHeightM !== undefined ? candidate.handleHeightM : y
      const effMaxHandle = resolveThreshold(
        params.maxHandleHeightM,
        rule.placementMarginM,
        'max',
        mode,
      )
      if (handleY > effMaxHandle) {
        violations.push(
          makeViolation(
            rule,
            candidate,
            `${candidate.kind} handle height ${round3(handleY)}m exceeds maximum ${round3(effMaxHandle)}m (${rule.codeRef}).`,
          ),
        )
      }
    }
  }

  if (
    params.roofMarginM !== undefined &&
    Number.isFinite(params.roofMarginM) &&
    candidate.roofSurfaceYM !== undefined
  ) {
    if (!Number.isFinite(candidate.roofSurfaceYM)) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          `${candidate.kind} has non-finite roof surface elevation (${String(candidate.roofSurfaceYM)}) (${rule.codeRef}).`,
        ),
      )
    } else {
      const effRoofMargin = resolveThreshold(params.roofMarginM, rule.placementMarginM, 'min', mode)
      const maxAllowedY = candidate.roofSurfaceYM - effRoofMargin
      if (y > maxAllowedY) {
        violations.push(
          makeViolation(
            rule,
            candidate,
            `${candidate.kind} elevation ${round3(y)}m encroaches on roof surface ${round3(candidate.roofSurfaceYM)}m (required margin ${round3(effRoofMargin)}m, ${rule.codeRef}).`,
          ),
        )
      }
    }
  }

  if (
    params.atticThresholdOffsetM !== undefined &&
    Number.isFinite(params.atticThresholdOffsetM) &&
    candidate.ceilingHeightM !== undefined
  ) {
    if (!Number.isFinite(candidate.ceilingHeightM)) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          `${candidate.kind} has non-finite ceiling height (${String(candidate.ceilingHeightM)}) (${rule.codeRef}).`,
        ),
      )
    } else {
      const atticBoundary = candidate.ceilingHeightM + params.atticThresholdOffsetM
      const effBoundary = resolveThreshold(atticBoundary, rule.placementMarginM, 'max', mode)
      if (y > effBoundary) {
        violations.push(
          makeViolation(
            rule,
            candidate,
            `${candidate.kind} elevation ${round3(y)}m exceeds attic threshold ${round3(effBoundary)}m (${rule.codeRef}).`,
          ),
        )
      }
    }
  }

  return violations
}

function evaluateWorkingSpace(
  rule: WorkingSpaceRule,
  candidate: PlacementCandidate,
  mode: RuleEvaluationMode,
): RuleViolation[] {
  const { params } = rule
  if (
    !matchesAnyToken(candidate.kind, params.targetKinds) &&
    !matchesAnyToken(candidate.role, params.targetKinds)
  ) {
    return []
  }

  if (
    !Number.isFinite(params.widthM) ||
    !Number.isFinite(params.depthM) ||
    !Number.isFinite(params.heightM)
  ) {
    return [
      makeViolation(
        rule,
        candidate,
        `Invalid non-finite working-space rule thresholds (${rule.codeRef}).`,
      ),
    ]
  }

  const violations: RuleViolation[] = []

  if (candidate.workingSpaceWidthM !== undefined) {
    const effW = resolveThreshold(params.widthM, rule.placementMarginM, 'min', mode)
    if (!Number.isFinite(candidate.workingSpaceWidthM) || candidate.workingSpaceWidthM < effW) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          !Number.isFinite(candidate.workingSpaceWidthM)
            ? `${candidate.kind} has non-finite working space width (${String(candidate.workingSpaceWidthM)}) (required ${round3(effW)}m, ${rule.codeRef}).`
            : `${candidate.kind} working space width ${round3(candidate.workingSpaceWidthM)}m is below required ${round3(effW)}m (${rule.codeRef}).`,
        ),
      )
    }
  }

  if (candidate.workingSpaceDepthM !== undefined) {
    const effD = resolveThreshold(params.depthM, rule.placementMarginM, 'min', mode)
    if (!Number.isFinite(candidate.workingSpaceDepthM) || candidate.workingSpaceDepthM < effD) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          !Number.isFinite(candidate.workingSpaceDepthM)
            ? `${candidate.kind} has non-finite working space depth (${String(candidate.workingSpaceDepthM)}) (required ${round3(effD)}m, ${rule.codeRef}).`
            : `${candidate.kind} working space depth ${round3(candidate.workingSpaceDepthM)}m is below required ${round3(effD)}m (${rule.codeRef}).`,
        ),
      )
    }
  }

  if (candidate.workingSpaceHeightM !== undefined) {
    const effH = resolveThreshold(params.heightM, rule.placementMarginM, 'min', mode)
    if (!Number.isFinite(candidate.workingSpaceHeightM) || candidate.workingSpaceHeightM < effH) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          !Number.isFinite(candidate.workingSpaceHeightM)
            ? `${candidate.kind} has non-finite working space headroom (${String(candidate.workingSpaceHeightM)}) (required ${round3(effH)}m, ${rule.codeRef}).`
            : `${candidate.kind} working space headroom ${round3(candidate.workingSpaceHeightM)}m is below required ${round3(effH)}m (${rule.codeRef}).`,
        ),
      )
    }
  }

  if (
    params.dedicatedOverheadHeightM !== undefined &&
    Number.isFinite(params.dedicatedOverheadHeightM) &&
    candidate.dedicatedOverheadClearHeightM !== undefined
  ) {
    const effOverhead = resolveThreshold(
      params.dedicatedOverheadHeightM,
      rule.placementMarginM,
      'min',
      mode,
    )
    if (
      !Number.isFinite(candidate.dedicatedOverheadClearHeightM) ||
      candidate.dedicatedOverheadClearHeightM < effOverhead
    ) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          !Number.isFinite(candidate.dedicatedOverheadClearHeightM)
            ? `${candidate.kind} has non-finite dedicated overhead clearance (${String(candidate.dedicatedOverheadClearHeightM)}) (required ${round3(effOverhead)}m, ${rule.codeRef}).`
            : `${candidate.kind} dedicated overhead clearance ${round3(candidate.dedicatedOverheadClearHeightM)}m is below required ${round3(effOverhead)}m (${rule.codeRef}).`,
        ),
      )
    }
  }

  return violations
}

function evaluateMaterialPolicy(
  rule: MaterialPolicyRule,
  candidate: PlacementCandidate,
): RuleViolation[] {
  const { params } = rule
  const systemToken = candidate.system ?? candidate.kind
  if (!matchesAnyToken(systemToken, params.targetSystems)) {
    return []
  }

  const violations: RuleViolation[] = []
  const hasContextFlag = Boolean(
    params.forbiddenInCommercial || params.forbiddenInPlenum || params.forbiddenInWetCrawlspace,
  )
  const hasForbiddenList = Boolean(params.forbiddenMaterials && params.forbiddenMaterials.length > 0)
  const hasMaterial = candidate.material !== undefined && normalizeToken(candidate.material).length > 0

  let flaggedByForbidden = false

  if (!hasContextFlag) {
    // Unconditional forbidden material policy
    if (hasForbiddenList && hasMaterial && matchesAnyToken(candidate.material, params.forbiddenMaterials!)) {
      flaggedByForbidden = true
      violations.push(
        makeViolation(
          rule,
          candidate,
          `Material "${candidate.material}" is forbidden for system "${systemToken}" (${rule.codeRef}).`,
        ),
      )
    }
  } else {
    // Context-gated prohibition (commercial, plenum, wet crawlspace)
    const materialMatches = hasForbiddenList
      ? hasMaterial && matchesAnyToken(candidate.material, params.forbiddenMaterials!)
      : true

    if (materialMatches) {
      const matLabel = hasMaterial ? `Material "${candidate.material}"` : `System "${systemToken}"`
      if (params.forbiddenInCommercial && candidate.occupancy === 'commercial') {
        flaggedByForbidden = true
        violations.push(
          makeViolation(
            rule,
            candidate,
            `${matLabel} is forbidden in commercial occupancy (${rule.codeRef}).`,
          ),
        )
      }
      if (params.forbiddenInPlenum && candidate.inPlenum === true) {
        flaggedByForbidden = true
        violations.push(
          makeViolation(
            rule,
            candidate,
            `${matLabel} is forbidden in environmental air plenums (${rule.codeRef}).`,
          ),
        )
      }
      if (params.forbiddenInWetCrawlspace && candidate.inWetCrawlspace === true) {
        flaggedByForbidden = true
        violations.push(
          makeViolation(
            rule,
            candidate,
            `${matLabel} is forbidden in wet crawlspaces (${rule.codeRef}).`,
          ),
        )
      }
    }
  }

  if (
    !flaggedByForbidden &&
    params.requiredMaterials &&
    params.requiredMaterials.length > 0 &&
    candidate.material !== undefined &&
    (!hasMaterial || !matchesAnyToken(candidate.material, params.requiredMaterials))
  ) {
    violations.push(
      makeViolation(
        rule,
        candidate,
        `Material "${candidate.material}" is not permitted for "${systemToken}"; required one of [${params.requiredMaterials.join(', ')}] (${rule.codeRef}).`,
      ),
    )
  }

  return violations
}

function evaluateRoutingConstraint(
  rule: RoutingConstraintRule,
  candidate: PlacementCandidate,
  mode: RuleEvaluationMode,
): RuleViolation[] {
  const { params } = rule
  const systemToken = candidate.system ?? candidate.kind
  if (!matchesAnyToken(systemToken, params.targetSystems)) {
    return []
  }

  const violations: RuleViolation[] = []
  const marginFt = clampNonNegativeMargin(rule.placementMarginM) * METERS_TO_FEET

  if (
    params.maxBendDegrees !== undefined &&
    Number.isFinite(params.maxBendDegrees) &&
    candidate.bendDegrees !== undefined
  ) {
    if (!Number.isFinite(candidate.bendDegrees) || candidate.bendDegrees > params.maxBendDegrees) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          !Number.isFinite(candidate.bendDegrees)
            ? `${systemToken} has non-finite total bends (${String(candidate.bendDegrees)}) (maximum ${round3(params.maxBendDegrees)}°, ${rule.codeRef}).`
            : `${systemToken} total bends ${round3(candidate.bendDegrees)}° exceed maximum ${round3(params.maxBendDegrees)}° (${rule.codeRef}).`,
        ),
      )
    }
  }

  if (
    params.minSlopeInPerFt !== undefined &&
    Number.isFinite(params.minSlopeInPerFt) &&
    candidate.slopeInPerFt !== undefined
  ) {
    const slopeMarginInPerFt = clampNonNegativeMargin(params.placementSlopeMarginInPerFt)
    const effMinSlope = resolveThreshold(
      params.minSlopeInPerFt,
      slopeMarginInPerFt,
      'min',
      mode,
    )
    if (!Number.isFinite(candidate.slopeInPerFt) || candidate.slopeInPerFt < effMinSlope) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          !Number.isFinite(candidate.slopeInPerFt)
            ? `${systemToken} has non-finite slope (${String(candidate.slopeInPerFt)}) (minimum ${round3(effMinSlope)} in/ft, ${rule.codeRef}).`
            : `${systemToken} slope ${round3(candidate.slopeInPerFt)} in/ft is below minimum ${round3(effMinSlope)} in/ft (${rule.codeRef}).`,
        ),
      )
    }
  }

  if (
    params.maxEffectiveLengthFt !== undefined &&
    Number.isFinite(params.maxEffectiveLengthFt) &&
    candidate.effectiveLengthFt !== undefined
  ) {
    const effMaxFt = resolveThreshold(params.maxEffectiveLengthFt, marginFt, 'max', mode)
    if (!Number.isFinite(candidate.effectiveLengthFt) || candidate.effectiveLengthFt > effMaxFt) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          !Number.isFinite(candidate.effectiveLengthFt)
            ? `${systemToken} has non-finite effective length (${String(candidate.effectiveLengthFt)}) (maximum ${round3(effMaxFt)} ft, ${rule.codeRef}).`
            : `${systemToken} effective length ${round3(candidate.effectiveLengthFt)} ft exceeds maximum ${round3(effMaxFt)} ft (${rule.codeRef}).`,
        ),
      )
    }
  }

  if (
    params.maxLengthFtWithoutCleanout !== undefined &&
    Number.isFinite(params.maxLengthFtWithoutCleanout) &&
    candidate.hasCleanout !== true
  ) {
    const runLenFt =
      candidate.runLengthFt !== undefined ? candidate.runLengthFt : candidate.effectiveLengthFt
    if (runLenFt !== undefined) {
      const effMaxCleanoutFt = resolveThreshold(
        params.maxLengthFtWithoutCleanout,
        marginFt,
        'max',
        mode,
      )
      if (!Number.isFinite(runLenFt) || runLenFt > effMaxCleanoutFt) {
        violations.push(
          makeViolation(
            rule,
            candidate,
            !Number.isFinite(runLenFt)
              ? `${systemToken} has non-finite run length (${String(runLenFt)}) without a cleanout (limit ${round3(effMaxCleanoutFt)} ft, ${rule.codeRef}).`
              : `${systemToken} run length ${round3(runLenFt)} ft exceeds ${round3(effMaxCleanoutFt)} ft without a cleanout (${rule.codeRef}).`,
          ),
        )
      }
    }
  }

  if (
    params.minNominalSizeIn !== undefined &&
    Number.isFinite(params.minNominalSizeIn) &&
    candidate.nominalSizeIn !== undefined
  ) {
    if (!Number.isFinite(candidate.nominalSizeIn) || candidate.nominalSizeIn < params.minNominalSizeIn) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          !Number.isFinite(candidate.nominalSizeIn)
            ? `${systemToken} has non-finite nominal size (${String(candidate.nominalSizeIn)}) (minimum ${round3(params.minNominalSizeIn)}", ${rule.codeRef}).`
            : `${systemToken} nominal size ${round3(candidate.nominalSizeIn)}" is below minimum ${round3(params.minNominalSizeIn)}" (${rule.codeRef}).`,
        ),
      )
    }
  }

  return violations
}

function evaluateWallCavityFit(
  rule: WallCavityFitRule,
  candidate: PlacementCandidate,
  mode: RuleEvaluationMode,
): RuleViolation[] {
  const { params } = rule
  if (candidate.nominalSizeIn === undefined || candidate.wallThicknessM === undefined) {
    return []
  }
  if (!Number.isFinite(candidate.nominalSizeIn) || !Number.isFinite(candidate.wallThicknessM)) {
    return [
      makeViolation(
        rule,
        candidate,
        `Non-finite wall-cavity-fit measurement (nominalSizeIn=${String(candidate.nominalSizeIn)}, wallThicknessM=${String(candidate.wallThicknessM)}, ${rule.codeRef}).`,
      ),
    ]
  }

  if (
    !Number.isFinite(params.minPipeNominalIn) ||
    !Number.isFinite(params.minWallThicknessM) ||
    !Number.isFinite(params.max2x4WallThicknessM)
  ) {
    return [
      makeViolation(
        rule,
        candidate,
        `Invalid non-finite wall-cavity-fit rule thresholds (${rule.codeRef}).`,
      ),
    ]
  }

  if (candidate.nominalSizeIn < params.minPipeNominalIn) {
    return []
  }

  const effMinWall = resolveThreshold(params.minWallThicknessM, rule.placementMarginM, 'min', mode)
  const is2x4Wall = candidate.wallThicknessM <= params.max2x4WallThicknessM

  if (is2x4Wall || candidate.wallThicknessM < effMinWall) {
    const wallNote = is2x4Wall
      ? `2x4 wall (${round3(candidate.wallThicknessM)}m <= ${round3(params.max2x4WallThicknessM)}m)`
      : `wall thickness ${round3(candidate.wallThicknessM)}m`
    return [
      makeViolation(
        rule,
        candidate,
        `${round3(candidate.nominalSizeIn)}" pipe cannot fit in ${wallNote}; requires wall thickness >= ${round3(effMinWall)}m (${rule.codeRef}).`,
      ),
    ]
  }

  return []
}

function evaluateWindSeismicThreshold(
  rule: WindSeismicThresholdRule,
  candidate: PlacementCandidate,
  mode: RuleEvaluationMode,
): RuleViolation[] {
  const { params } = rule
  const violations: RuleViolation[] = []

  const wind =
    candidate.designWindMph !== undefined && Number.isFinite(candidate.designWindMph)
      ? candidate.designWindMph
      : undefined
  if (candidate.designWindMph !== undefined && !Number.isFinite(candidate.designWindMph)) {
    violations.push(
      makeViolation(
        rule,
        candidate,
        `Non-finite design wind speed (${String(candidate.designWindMph)}) (${rule.codeRef}).`,
      ),
    )
  }
  if (
    !Number.isFinite(params.roofTieWindMph) ||
    !Number.isFinite(params.strapWindMph) ||
    !Number.isFinite(params.heavyStrapWindMph) ||
    !Number.isFinite(params.holdDownWindMph) ||
    !Number.isFinite(params.minFootingWidthIn)
  ) {
    return [
      makeViolation(
        rule,
        candidate,
        `Invalid non-finite wind-seismic-threshold rule parameters (${rule.codeRef}).`,
      ),
    ]
  }
  const sdc = candidate.seismicDesignCategory
  const isHighSeismic = sdc !== undefined && matchesAnyToken(sdc, params.highSeismicCategories)
  const isSillBoltSeismic =
    sdc !== undefined && matchesAnyToken(sdc, params.sillBoltSeismicCategories)
  const marginIn = clampNonNegativeMargin(rule.placementMarginM) / INCHES_TO_METERS

  const roofTieByWind = wind !== undefined && wind >= params.roofTieWindMph
  if (candidate.hasRoofTie === false && (roofTieByWind || isHighSeismic)) {
    violations.push(
      makeViolation(
        rule,
        candidate,
        `Roof-to-wall tie required at ${roofTieByWind ? `${round3(wind)} mph` : `SDC ${sdc}`} (${rule.codeRef}).`,
      ),
    )
  }

  const strapByWind = wind !== undefined && wind >= params.strapWindMph
  if (candidate.hasStrap === false && (strapByWind || isHighSeismic)) {
    violations.push(
      makeViolation(
        rule,
        candidate,
        `Uplift strap required at ${strapByWind ? `${round3(wind)} mph` : `SDC ${sdc}`} (${rule.codeRef}).`,
      ),
    )
  }

  if (
    candidate.hasHeavyStrap === false &&
    wind !== undefined &&
    wind >= params.heavyStrapWindMph
  ) {
    violations.push(
      makeViolation(
        rule,
        candidate,
        `Heavy uplift strap required at ${round3(wind)} mph (>= ${round3(params.heavyStrapWindMph)} mph, ${rule.codeRef}).`,
      ),
    )
  }

  const holdDownByWind = wind !== undefined && wind >= params.holdDownWindMph
  if (candidate.hasHoldDown === false && (holdDownByWind || isHighSeismic)) {
    violations.push(
      makeViolation(
        rule,
        candidate,
        `Hold-down connector required at ${holdDownByWind ? `${round3(wind)} mph` : `SDC ${sdc}`} (${rule.codeRef}).`,
      ),
    )
  }

  if (candidate.hasSillBolt === false && isSillBoltSeismic) {
    violations.push(
      makeViolation(
        rule,
        candidate,
        `Seismic sill anchor bolt required in SDC "${sdc}" (${rule.codeRef}).`,
      ),
    )
  }

  if (candidate.footingWidthIn !== undefined) {
    const effMinFooting = resolveThreshold(params.minFootingWidthIn, marginIn, 'min', mode)
    if (!Number.isFinite(candidate.footingWidthIn) || candidate.footingWidthIn < effMinFooting) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          !Number.isFinite(candidate.footingWidthIn)
            ? `Non-finite spread footing width (${String(candidate.footingWidthIn)}) (minimum ${round3(effMinFooting)}", ${rule.codeRef}).`
            : `Spread footing width ${round3(candidate.footingWidthIn)}" is below minimum ${round3(effMinFooting)}" (${rule.codeRef}).`,
        ),
      )
    }
  }

  if (candidate.bearingIn !== undefined) {
    let effMinBearing: number
    if (params.minBearingLengthIn !== undefined && Number.isFinite(params.minBearingLengthIn)) {
      const baseMinBearingIn = Math.max(0, params.minBearingLengthIn)
      const toleranceIn = clampNonNegativeMargin(params.minBearingToleranceIn)
      effMinBearing =
        mode === 'audit'
          ? Math.max(0, baseMinBearingIn - toleranceIn)
          : resolveThreshold(baseMinBearingIn, marginIn, 'min', mode)
    } else {
      effMinBearing = resolveThreshold(params.minBearingToleranceIn, marginIn, 'min', mode)
    }
    if (!Number.isFinite(candidate.bearingIn) || candidate.bearingIn < effMinBearing) {
      violations.push(
        makeViolation(
          rule,
          candidate,
          !Number.isFinite(candidate.bearingIn)
            ? `Non-finite bearing length (${String(candidate.bearingIn)}) (minimum ${round3(effMinBearing)}", ${rule.codeRef}).`
            : `Bearing length ${round3(candidate.bearingIn)}" is below minimum ${round3(effMinBearing)}" (${rule.codeRef}).`,
        ),
      )
    }
  }

  return violations
}

function evaluateSingleRule(
  rule: DeclarativeRule,
  candidate: PlacementCandidate,
  mode: RuleEvaluationMode,
): RuleViolation[] {
  switch (rule.kind) {
    case 'prohibited-zone':
      return evaluateProhibitedZone(rule, candidate, mode)
    case 'fixture-keepout':
      return evaluateFixtureKeepout(rule, candidate, mode)
    case 'opening-keepout':
      return evaluateOpeningKeepout(rule, candidate, mode)
    case 'elevation-band':
      return evaluateElevationBand(rule, candidate, mode)
    case 'working-space':
      return evaluateWorkingSpace(rule, candidate, mode)
    case 'material-policy':
      return evaluateMaterialPolicy(rule, candidate)
    case 'routing-constraint':
      return evaluateRoutingConstraint(rule, candidate, mode)
    case 'wall-cavity-fit':
      return evaluateWallCavityFit(rule, candidate, mode)
    case 'wind-seismic-threshold':
      return evaluateWindSeismicThreshold(rule, candidate, mode)
    default: {
      const _exhaustive: never = rule
      return _exhaustive
    }
  }
}

/**
 * Evaluate a single `PlacementCandidate` against every matching rule in `rules`.
 *
 * - `mode === 'placement'` (default): applies tightened `effectivePlacementThreshold` margins.
 * - `mode === 'audit'`: applies exact statutory thresholds.
 */
export function evaluatePlacementCandidate(
  rules: readonly DeclarativeRule[],
  candidate: PlacementCandidate,
  mode: RuleEvaluationMode = 'placement',
): CandidateEvaluationResult {
  const violations: RuleViolation[] = []
  for (const rule of rules) {
    const ruleViolations = evaluateSingleRule(rule, candidate, mode)
    for (const v of ruleViolations) {
      violations.push(v)
    }
  }
  return {
    legal: violations.length === 0,
    violations,
  }
}

/**
 * Generator-side filter: partition placement candidates into `legal` (zero violations in
 * `'placement'` mode) and `rejected` (paired with their blocking `RuleViolation[]`).
 */
export function filterLegalCandidates<T extends PlacementCandidate>(
  rules: readonly DeclarativeRule[],
  candidates: readonly T[],
): {
  legal: T[]
  rejected: Array<{ candidate: T; violations: readonly RuleViolation[] }>
} {
  const legal: T[] = []
  const rejected: Array<{ candidate: T; violations: readonly RuleViolation[] }> = []

  for (const candidate of candidates) {
    const result = evaluatePlacementCandidate(rules, candidate, 'placement')
    if (result.legal) {
      legal.push(candidate)
    } else {
      rejected.push({ candidate, violations: result.violations })
    }
  }

  return { legal, rejected }
}

/**
 * Auditor-side evaluator: run all rules matching `opts.trade` in `'audit'` mode across all
 * `candidates` and return the canonical `{ ok, tool, summary, data }` JSON contract.
 */
export function evaluateDeclarativeRules(
  rules: readonly DeclarativeRule[],
  candidates: readonly PlacementCandidate[],
  opts: { readonly trade: TradeId; readonly tool?: string },
): RuleEvaluationSummary {
  const activeRules = rules.filter((r) => r.trade === opts.trade)
  const violations: RuleViolation[] = []

  for (const candidate of candidates) {
    const result = evaluatePlacementCandidate(activeRules, candidate, 'audit')
    for (const v of result.violations) {
      violations.push(v)
    }
  }

  const errorCount = violations.filter((v) => v.severity === 'error').length
  const warningCount = violations.filter((v) => v.severity === 'warning').length
  const infoCount = violations.length - errorCount - warningCount
  const ok = errorCount === 0
  const tool = opts.tool ?? 'evaluate_declarative_rules'
  const infoPart = infoCount > 0 ? `, ${infoCount} info` : ''
  const summary =
    violations.length === 0
      ? `${opts.trade} audit passed: 0 violations across ${candidates.length} candidate(s) (${activeRules.length} rule(s) evaluated).`
      : `${opts.trade} audit found ${violations.length} violation(s) (${errorCount} error(s), ${warningCount} warning(s)${infoPart}) across ${candidates.length} candidate(s) (${activeRules.length} rule(s) evaluated).`

  return {
    ok,
    tool,
    summary,
    data: {
      trade: opts.trade,
      rulesEvaluated: activeRules.length,
      violationCount: violations.length,
      violations,
    },
  }
}

/**
 * Validate structural and invariant integrity of a declarative rule table:
 * - Non-empty, unique `id` across all rules
 * - Non-empty `codeRef` on every rule
 * - Finite, non-negative `placementMarginM` (`>= 0`) whenever specified (`INV-MEP-08`)
 * - Valid finite parameter ranges for geometric/code thresholds
 */
export function validateRuleTable(rules: readonly DeclarativeRule[]): RuleTableValidationResult {
  const errors: string[] = []
  const seenIds = new Set<string>()

  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!
    const label = rule.id?.trim() ? `rule "${rule.id}" (index ${i})` : `rule at index ${i}`

    const trimmedId = typeof rule.id === 'string' ? rule.id.trim() : ''
    if (trimmedId.length === 0) {
      errors.push(`${label}: id must be a non-empty string.`)
    } else if (seenIds.has(trimmedId)) {
      errors.push(`${label}: duplicate rule id "${trimmedId}".`)
    } else {
      seenIds.add(trimmedId)
    }

    if (typeof rule.codeRef !== 'string' || rule.codeRef.trim().length === 0) {
      errors.push(`${label}: codeRef must be a non-empty string.`)
    }

    if (rule.placementMarginM !== undefined) {
      if (
        typeof rule.placementMarginM !== 'number' ||
        !Number.isFinite(rule.placementMarginM) ||
        rule.placementMarginM < 0
      ) {
        errors.push(
          `${label}: placementMarginM must be a finite number >= 0 (got ${String(rule.placementMarginM)}).`,
        )
      }
    }

    switch (rule.kind) {
      case 'fixture-keepout': {
        if (!Number.isFinite(rule.params.minHorizontalM) || rule.params.minHorizontalM < 0) {
          errors.push(`${label}: minHorizontalM must be a finite number >= 0.`)
        }
        if (
          rule.params.minVerticalM !== undefined &&
          (!Number.isFinite(rule.params.minVerticalM) || rule.params.minVerticalM < 0)
        ) {
          errors.push(`${label}: minVerticalM must be a finite number >= 0.`)
        }
        if (
          rule.params.maxVerticalM !== undefined &&
          (!Number.isFinite(rule.params.maxVerticalM) || rule.params.maxVerticalM < 0)
        ) {
          errors.push(`${label}: maxVerticalM must be a finite number >= 0.`)
        }
        if (
          rule.params.minVerticalM !== undefined &&
          rule.params.maxVerticalM !== undefined &&
          Number.isFinite(rule.params.minVerticalM) &&
          Number.isFinite(rule.params.maxVerticalM) &&
          rule.params.minVerticalM > rule.params.maxVerticalM
        ) {
          errors.push(
            `${label}: minVerticalM (${rule.params.minVerticalM}) cannot exceed maxVerticalM (${rule.params.maxVerticalM}).`,
          )
        }
        if (rule.params.verticalBandM) {
          const [low, high] = rule.params.verticalBandM
          if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) {
            errors.push(`${label}: verticalBandM must be finite [low, high] with low <= high.`)
          }
        }
        break
      }
      case 'opening-keepout': {
        if (!Number.isFinite(rule.params.trimClearanceM) || rule.params.trimClearanceM < 0) {
          errors.push(`${label}: trimClearanceM must be a finite number >= 0.`)
        }
        if (
          rule.params.floorToCeilingSillThresholdM !== undefined &&
          (!Number.isFinite(rule.params.floorToCeilingSillThresholdM) ||
            rule.params.floorToCeilingSillThresholdM < 0)
        ) {
          errors.push(`${label}: floorToCeilingSillThresholdM must be a finite number >= 0.`)
        }
        break
      }
      case 'elevation-band': {
        if (rule.params.minYM !== undefined && !Number.isFinite(rule.params.minYM)) {
          errors.push(`${label}: minYM must be a finite number.`)
        }
        if (rule.params.maxYM !== undefined && !Number.isFinite(rule.params.maxYM)) {
          errors.push(`${label}: maxYM must be a finite number.`)
        }
        if (
          rule.params.minYM !== undefined &&
          rule.params.maxYM !== undefined &&
          Number.isFinite(rule.params.minYM) &&
          Number.isFinite(rule.params.maxYM) &&
          rule.params.minYM > rule.params.maxYM
        ) {
          errors.push(`${label}: minYM (${rule.params.minYM}) cannot exceed maxYM (${rule.params.maxYM}).`)
        }
        if (
          rule.params.minAboveFloodRimM !== undefined &&
          (!Number.isFinite(rule.params.minAboveFloodRimM) || rule.params.minAboveFloodRimM < 0)
        ) {
          errors.push(`${label}: minAboveFloodRimM must be a finite number >= 0.`)
        }
        if (
          rule.params.maxHandleHeightM !== undefined &&
          (!Number.isFinite(rule.params.maxHandleHeightM) || rule.params.maxHandleHeightM <= 0)
        ) {
          errors.push(`${label}: maxHandleHeightM must be a finite number > 0.`)
        }
        // Signed clearance offset below `roofSurfaceYM`: positive values require clearance
        // below the roof plane; negative values represent an intentional audit tolerance
        // above the roof plane (e.g. IRC_ROOF_FRAMING_ENVELOPE_RULE `roofMarginM: -0.08`
        // paired with `placementMarginM: 0.16` so placement still enforces +0.08m clearance).
        if (
          rule.params.roofMarginM !== undefined &&
          !Number.isFinite(rule.params.roofMarginM)
        ) {
          errors.push(`${label}: roofMarginM must be a finite number.`)
        }
        if (
          rule.params.atticThresholdOffsetM !== undefined &&
          !Number.isFinite(rule.params.atticThresholdOffsetM)
        ) {
          errors.push(`${label}: atticThresholdOffsetM must be a finite number.`)
        }
        break
      }
      case 'working-space': {
        if (
          !Number.isFinite(rule.params.widthM) ||
          rule.params.widthM < 0 ||
          !Number.isFinite(rule.params.depthM) ||
          rule.params.depthM < 0 ||
          !Number.isFinite(rule.params.heightM) ||
          rule.params.heightM < 0
        ) {
          errors.push(`${label}: widthM, depthM, and heightM must be finite numbers >= 0.`)
        }
        if (
          rule.params.dedicatedOverheadHeightM !== undefined &&
          (!Number.isFinite(rule.params.dedicatedOverheadHeightM) ||
            rule.params.dedicatedOverheadHeightM < 0)
        ) {
          errors.push(`${label}: dedicatedOverheadHeightM must be a finite number >= 0.`)
        }
        break
      }
      case 'routing-constraint': {
        const optionalNonNegFields: ReadonlyArray<readonly [string, number | undefined]> = [
          ['maxBendDegrees', rule.params.maxBendDegrees],
          ['minSlopeInPerFt', rule.params.minSlopeInPerFt],
          ['placementSlopeMarginInPerFt', rule.params.placementSlopeMarginInPerFt],
          ['maxEffectiveLengthFt', rule.params.maxEffectiveLengthFt],
          ['maxLengthFtWithoutCleanout', rule.params.maxLengthFtWithoutCleanout],
          ['minNominalSizeIn', rule.params.minNominalSizeIn],
        ]
        for (const [field, val] of optionalNonNegFields) {
          if (val !== undefined && (!Number.isFinite(val) || val < 0)) {
            errors.push(`${label}: ${field} must be a finite number >= 0.`)
          }
        }
        break
      }
      case 'wall-cavity-fit': {
        if (
          !Number.isFinite(rule.params.minPipeNominalIn) ||
          rule.params.minPipeNominalIn < 0 ||
          !Number.isFinite(rule.params.minWallThicknessM) ||
          rule.params.minWallThicknessM < 0 ||
          !Number.isFinite(rule.params.max2x4WallThicknessM) ||
          rule.params.max2x4WallThicknessM < 0
        ) {
          errors.push(`${label}: wall-cavity-fit dimensions must be finite numbers >= 0.`)
        }
        break
      }
      case 'wind-seismic-threshold': {
        const nums = [
          rule.params.roofTieWindMph,
          rule.params.strapWindMph,
          rule.params.heavyStrapWindMph,
          rule.params.holdDownWindMph,
          rule.params.minFootingWidthIn,
          rule.params.minBearingToleranceIn,
        ]
        if (nums.some((n) => !Number.isFinite(n) || n < 0)) {
          errors.push(`${label}: wind-seismic-threshold numeric limits must be finite numbers >= 0.`)
        }
        if (
          rule.params.minBearingLengthIn !== undefined &&
          (!Number.isFinite(rule.params.minBearingLengthIn) || rule.params.minBearingLengthIn < 0)
        ) {
          errors.push(`${label}: minBearingLengthIn must be a finite number >= 0.`)
        }
        break
      }
      case 'prohibited-zone':
      case 'material-policy':
        break
      default: {
        const _exhaustive: never = rule
        void _exhaustive
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  }
}
