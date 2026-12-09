/**
 * Layer 2 — Civil Storm-Drain (`SD`) Gravity Routing & Hydraulics Engine (`@kruschdev/pascal-mep-kernel/router`).
 *
 * Models exterior below-grade stormwater collection & infiltration networks:
 *   - Structures: Catch Basins (`catch-basin`), Drop Inlets (`drop-inlet`),
 *     Drywells (`drywell`), Infiltration Chambers (`infiltration-chamber`), and Outfalls (`outfall`).
 *   - Hydraulics: Rational Method peak runoff (`Q = C · i · A`), Manning's full-pipe gravity flow
 *     (`Q = (1.486 / n) · A · R_h^(2/3) · S^(1/2)`), self-cleansing velocity checks (`2.0..10.0 ft/s`),
 *     and drywell/infiltration-chamber detention + percolation drawdown balance.
 *   - 3D Site-Trench Gravity Routing: Strict monotonic downhill slope enforcement (`dy <= 0`),
 *     building-footprint & `TradeOccupancyGrid` horizontal detours, burial cover checks against grade
 *     (`needsConcreteBlanket` / `blanketLengthM`), continuous multi-hop invert scheduling with junction
 *     energy-loss drop, and `UndergroundUtilitySegment` (`trade: 'SD'`) export for cross-plugin civil audits.
 *
 * Pure framework-free TypeScript (`INV-MEP-01`): zero React, Three.js, `@pascal-app/*`, Next, Zod, or `node:*`.
 */

import {
  type TradeOccupancyGrid,
  distancePointToSegment2D,
  pointInPolygon2D,
  polygonBounds2D,
} from '../anatomy'
import {
  INCHES_TO_METERS,
  METERS_TO_FEET,
  type Vec2,
  type Vec3,
  polylineHorizontalLengthM,
  polylineLengthM,
  round2,
  round3,
  round4,
} from '../types'

export type StormDrainStructureKind =
  | 'catch-basin'
  | 'drop-inlet'
  | 'drywell'
  | 'infiltration-chamber'
  | 'outfall'

export type StormPipeMaterial =
  | 'hdpe-storm'
  | 'pvc-sdr35'
  | 'rcp-concrete'
  | 'pvc-dwv'
  | 'abs-dwv'
  | 'cast-iron'

export type StormPipeNominalSize = '4"' | '6"' | '8"' | '10"' | '12"' | '15"' | '18"' | '24"'

export const STORM_PIPE_SIZE_ORDER: readonly StormPipeNominalSize[] = [
  '4"',
  '6"',
  '8"',
  '10"',
  '12"',
  '15"',
  '18"',
  '24"',
] as const

export const STORM_PIPE_NOMINAL_INCHES: Readonly<Record<StormPipeNominalSize, number>> = {
  '4"': 4,
  '6"': 6,
  '8"': 8,
  '10"': 10,
  '12"': 12,
  '15"': 15,
  '18"': 18,
  '24"': 24,
}

/** Nominal outer diameter (inches) for civil storm-drain pipes (HDPE N-12 / SDR-35 / RCP envelope). */
export const STORM_PIPE_OD_INCHES: Readonly<Record<StormPipeNominalSize, number>> = {
  '4"': 4.5,
  '6"': 6.625,
  '8"': 8.625,
  '10"': 10.75,
  '12"': 12.75,
  '15"': 15.3,
  '18"': 18.7,
  '24"': 24.8,
}

/** Manning's roughness coefficient `n` by storm pipe material. */
export const STORM_MANNING_N: Readonly<Record<StormPipeMaterial, number>> = {
  'pvc-sdr35': 0.01,
  'pvc-dwv': 0.01,
  'abs-dwv': 0.011,
  'hdpe-storm': 0.012,
  'rcp-concrete': 0.013,
  'cast-iron': 0.013,
}

export type StormStructureDefaultSpec = {
  readonly kind: StormDrainStructureKind
  readonly label: string
  readonly isInlet: boolean
  readonly isTerminalSink: boolean
  readonly widthM: number
  readonly depthPlanM: number
  readonly defaultStructureDepthM: number
  readonly defaultSumpDepthM: number
  readonly defaultOutletDropBelowRimM: number
  readonly defaultStorageVolumeCuFt: number
  readonly defaultInfiltrationFootprintSqFt: number
}

export const STORM_STRUCTURE_DEFAULT_SPECS: Readonly<
  Record<StormDrainStructureKind, StormStructureDefaultSpec>
> = {
  'catch-basin': {
    kind: 'catch-basin',
    label: 'Precast Catch Basin (24"x24")',
    isInlet: true,
    isTerminalSink: false,
    widthM: 0.61,
    depthPlanM: 0.61,
    defaultStructureDepthM: 1.22,
    defaultSumpDepthM: 0.46,
    defaultOutletDropBelowRimM: 0.76,
    defaultStorageVolumeCuFt: 0,
    defaultInfiltrationFootprintSqFt: 0,
  },
  'drop-inlet': {
    kind: 'drop-inlet',
    label: 'Yard / Curb Drop Inlet (18"x18")',
    isInlet: true,
    isTerminalSink: false,
    widthM: 0.46,
    depthPlanM: 0.46,
    defaultStructureDepthM: 0.91,
    defaultSumpDepthM: 0.25,
    defaultOutletDropBelowRimM: 0.66,
    defaultStorageVolumeCuFt: 0,
    defaultInfiltrationFootprintSqFt: 0,
  },
  drywell: {
    kind: 'drywell',
    label: 'Perforated Concrete Drywell (48" Dia x 6 ft)',
    isInlet: false,
    isTerminalSink: true,
    widthM: 1.22,
    depthPlanM: 1.22,
    defaultStructureDepthM: 1.83,
    defaultSumpDepthM: 0.3,
    defaultOutletDropBelowRimM: 0.91,
    defaultStorageVolumeCuFt: 75,
    defaultInfiltrationFootprintSqFt: 19.6,
  },
  'infiltration-chamber': {
    kind: 'infiltration-chamber',
    label: 'Subsurface Arch Infiltration Chamber (SC-740 Class)',
    isInlet: false,
    isTerminalSink: true,
    widthM: 1.3,
    depthPlanM: 2.13,
    defaultStructureDepthM: 0.76,
    defaultSumpDepthM: 0.15,
    defaultOutletDropBelowRimM: 0.68,
    defaultStorageVolumeCuFt: 74.9,
    defaultInfiltrationFootprintSqFt: 29.8,
  },
  outfall: {
    kind: 'outfall',
    label: 'Municipal Storm Outfall / Daylight Headwall',
    isInlet: false,
    isTerminalSink: true,
    widthM: 0.6,
    depthPlanM: 0.6,
    defaultStructureDepthM: 1.0,
    defaultSumpDepthM: 0,
    defaultOutletDropBelowRimM: 0.91,
    defaultStorageVolumeCuFt: 0,
    defaultInfiltrationFootprintSqFt: 0,
  },
}

export type StormDrainStructure = {
  readonly id: string
  readonly kind: StormDrainStructureKind
  readonly name?: string
  /** World-space position `[x, rimOrGradeY, z]` in meters. */
  readonly position: Vec3
  /** Explicit surface rim elevation (meters). Defaults to `position[1]`. */
  readonly rimElevationY?: number
  /** Explicit pipe invert elevation (meters). Auto-derived from rim - outletDrop if omitted. */
  readonly invertElevationY?: number
  /** Sediment sump depth below outlet invert (meters). */
  readonly sumpDepthM?: number
  /** Total burial depth from rim to structure bottom (meters). */
  readonly structureDepthM?: number
  /** Tributary catchment area draining into this structure (sq ft). */
  readonly contributingAreaSqft?: number
  /** Rational Method runoff coefficient `C` (0.05..1.0). Default `0.85`. */
  readonly runoffCoeff?: number
  /** Subsurface storage volume for drywells & infiltration chambers (cu ft). */
  readonly storageVolumeCuFt?: number
  /** Native soil infiltration / percolation rate (in/hr). Default `1.0`. */
  readonly infiltrationRateInPerHr?: number
  /** Explicit downstream structure ID for manual civil network topology. */
  readonly outletTargetId?: string
}

/**
 * Cross-plugin underground utility segment matching `pascal-plugin-surfaces`'s `UndergroundUtilityRun`.
 */
export type UndergroundUtilitySegment = {
  readonly id: string
  readonly trade: 'SD'
  readonly startXZ: Vec2
  readonly endXZ: Vec2
  readonly startInvertY: number
  readonly endInvertY: number
  readonly outerDiameterM: number
}

export type RationalRunoffResult = {
  readonly drainageAreaSqft: number
  readonly drainageAreaAcres: number
  readonly runoffCoeff: number
  readonly rainfallInPerHr: number
  readonly flowCfs: number
  readonly flowGpm: number
}

export type ManningFlowResult = {
  readonly nominalSize: StormPipeNominalSize
  readonly innerDiameterIn: number
  readonly slopePct: number
  readonly slopeInPerFt: number
  readonly manningN: number
  readonly fullCapacityCfs: number
  readonly fullCapacityGpm: number
  readonly fullVelocityFps: number
  readonly velocityOk: boolean
}

export type StormDrainSizingResult = {
  readonly designFlowCfs: number
  readonly designFlowGpm: number
  readonly recommendedSize: StormPipeNominalSize
  readonly minSlopePct: number
  readonly minSlopeInPerFt: number
  readonly designSlopePct: number
  readonly fullCapacityCfs: number
  readonly fullCapacityGpm: number
  readonly fullVelocityFps: number
  readonly fillRatio: number
  readonly velocityOk: boolean
  readonly capacityOk: boolean
  readonly ok: boolean
  readonly codeRef: string
}

export type StormStorageBalanceResult = {
  readonly totalContributingAreaSqft: number
  readonly designRainfallIn: number
  readonly drawdownHours: number
  readonly totalRunoffVolumeCuFt: number
  readonly totalStorageVolumeCuFt: number
  readonly totalInfiltrationVolumeCuFt: number
  readonly effectiveCapacityCuFt: number
  readonly utilizationPct: number
  readonly sufficient: boolean
  readonly overflowCuFt: number
}

export type StormDrainRunResult = {
  readonly ok: boolean
  readonly fromId: string
  readonly toId: string
  readonly path: readonly Vec3[]
  readonly nominalSize: StormPipeNominalSize
  readonly material: StormPipeMaterial
  readonly lengthM: number
  readonly lengthFt: number
  readonly horizontalLengthM: number
  readonly startInvertY: number
  readonly endInvertY: number
  readonly slopePct: number
  readonly slopeInPerFt: number
  readonly minRequiredSlopePct: number
  readonly hydraulics: StormDrainSizingResult
  readonly minObservedCoverM: number
  readonly requiredMinCoverM: number
  readonly needsConcreteBlanket: boolean
  readonly blanketLengthM: number
  readonly insufficientHead: boolean
  readonly detoured: boolean
  readonly clashObstacleIds: readonly string[]
  readonly undergroundUtilitySegments: readonly UndergroundUtilitySegment[]
}

export type StormStructureScheduleEntry = {
  readonly id: string
  readonly kind: StormDrainStructureKind
  readonly name: string
  readonly rimElevationY: number
  readonly invertInY: number | null
  readonly invertOutY: number
  readonly sumpBottomY: number
  readonly cumulativeAreaSqft: number
  readonly peakFlowCfs: number
  readonly peakFlowGpm: number
  readonly storageVolumeCuFt: number
  readonly downstreamId: string | null
}

export type StormDrainNetworkResult = {
  readonly ok: boolean
  readonly runs: readonly StormDrainRunResult[]
  readonly structureSchedule: readonly StormStructureScheduleEntry[]
  readonly totalPipeLengthFt: number
  readonly peakOutfallFlowCfs: number
  readonly peakOutfallFlowGpm: number
  readonly storageBalance: StormStorageBalanceResult
  readonly undergroundUtilitySegments: readonly UndergroundUtilitySegment[]
  readonly disconnectedStructureIds: readonly string[]
  readonly warnings: readonly string[]
}

const SQFT_PER_ACRE = 43560
const CFS_TO_GPM = 448.8311688
const MIN_SELF_CLEANSING_VELOCITY_FPS = 2.0
const MAX_SCOURING_VELOCITY_FPS = 10.0

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function ownLookup<K extends string, V>(record: Readonly<Record<K, V>>, key: unknown): V | undefined {
  return typeof key === 'string' && Object.hasOwn(record, key) ? record[key as K] : undefined
}

function sanitizeVec3(v: Vec3): Vec3 {
  return [finiteOr(v?.[0], 0), finiteOr(v?.[1], 0), finiteOr(v?.[2], 0)]
}

export function compareStormPipeSizes(a: StormPipeNominalSize, b: StormPipeNominalSize): number {
  const idxA = STORM_PIPE_SIZE_ORDER.indexOf(a)
  const idxB = STORM_PIPE_SIZE_ORDER.indexOf(b)
  return (idxA >= 0 ? idxA : 0) - (idxB >= 0 ? idxB : 0)
}

export function largerStormPipeSize(
  a: StormPipeNominalSize,
  b: StormPipeNominalSize,
): StormPipeNominalSize {
  const validA = STORM_PIPE_SIZE_ORDER.includes(a)
  const validB = STORM_PIPE_SIZE_ORDER.includes(b)
  if (!validA && !validB) return '4"'
  if (!validA) return b
  if (!validB) return a
  return compareStormPipeSizes(a, b) >= 0 ? a : b
}

export function getStormPipeOuterDiameterM(size: StormPipeNominalSize): number {
  const odIn = ownLookup(STORM_PIPE_OD_INCHES, size) ?? 6.625
  return odIn * INCHES_TO_METERS
}

/**
 * Minimum civil storm-drain slope (%) by nominal diameter:
 * - `4"` & `6"`: `1.04%` (`1/8"/ft` per IPC Table 1106.3)
 * - `8"` & `10"`: `0.50%` (`0.06"/ft` civil minimum, maintaining >= 2.0 ft/s self-cleansing flow)
 * - `12"`: `0.50%`
 * - `15"`: `0.40%`
 * - `18"` & `24"`: `0.30%`
 */
export function getStormPipeMinSlopePct(size: StormPipeNominalSize): number {
  switch (size) {
    case '4"':
    case '6"':
      return 1.04
    case '8"':
    case '10"':
    case '12"':
      return 0.5
    case '15"':
      return 0.4
    case '18"':
    case '24"':
      return 0.3
    default:
      return 1.04
  }
}

export function getStormPipeMinSlopeInPerFt(size: StormPipeNominalSize): number {
  return round4((getStormPipeMinSlopePct(size) / 100) * 12)
}

/**
 * Rational Method peak stormwater runoff: `Q (cfs) = C * i (in/hr) * A (acres)`.
 */
export function calculateRationalRunoff(params: {
  readonly drainageAreaSqft: number
  readonly rainfallInPerHr?: number
  readonly runoffCoeff?: number
}): RationalRunoffResult {
  const areaSqft = Math.max(0, finiteOr(params.drainageAreaSqft, 0))
  const areaAcres = areaSqft / SQFT_PER_ACRE
  const rainfallInPerHr = Math.max(0, finiteOr(params.rainfallInPerHr, 4.0))
  const runoffCoeff = clamp(finiteOr(params.runoffCoeff, 0.85), 0.05, 1.0)
  const flowCfs = runoffCoeff * rainfallInPerHr * areaAcres
  return {
    drainageAreaSqft: round2(areaSqft),
    drainageAreaAcres: round4(areaAcres),
    runoffCoeff: round2(runoffCoeff),
    rainfallInPerHr: round2(rainfallInPerHr),
    flowCfs: round4(flowCfs),
    flowGpm: round2(flowCfs * CFS_TO_GPM),
  }
}

/**
 * Manning's open-channel full-pipe gravity flow equation (US customary):
 *   `Q = (1.486 / n) * A * R_h^(2/3) * S^(1/2)`, where `R_h = D / 4` for circular full flow.
 */
export function calculateManningGravityFlow(params: {
  readonly nominalSize: StormPipeNominalSize
  readonly slopePct: number
  readonly material?: StormPipeMaterial
}): ManningFlowResult {
  const material = params.material ?? 'hdpe-storm'
  const manningN = ownLookup(STORM_MANNING_N, material) ?? 0.012
  const innerDiameterIn = ownLookup(STORM_PIPE_NOMINAL_INCHES, params.nominalSize) ?? 6
  const slopePct = Math.max(0.05, finiteOr(params.slopePct, getStormPipeMinSlopePct(params.nominalSize)))
  const slopeRatio = slopePct / 100
  const dFt = innerDiameterIn / 12
  const areaSqFt = (Math.PI * dFt * dFt) / 4
  const hydraulicRadiusFt = dFt / 4
  const fullCapacityCfs =
    (1.486 / manningN) * areaSqFt * Math.pow(hydraulicRadiusFt, 2 / 3) * Math.sqrt(slopeRatio)
  const fullVelocityFps = areaSqFt > 0 ? fullCapacityCfs / areaSqFt : 0
  const roundedVelocityFps = round2(fullVelocityFps)

  return {
    nominalSize: params.nominalSize,
    innerDiameterIn,
    slopePct: round3(slopePct),
    slopeInPerFt: round4(slopeRatio * 12),
    manningN,
    fullCapacityCfs: round4(fullCapacityCfs),
    fullCapacityGpm: round2(fullCapacityCfs * CFS_TO_GPM),
    fullVelocityFps: roundedVelocityFps,
    velocityOk:
      roundedVelocityFps >= MIN_SELF_CLEANSING_VELOCITY_FPS &&
      roundedVelocityFps <= MAX_SCOURING_VELOCITY_FPS,
  }
}

/**
 * Size an underground civil storm-drain gravity pipe using Manning's equation & IPC 1106.3 minimums.
 */
export function sizeStormDrainPipe(params: {
  readonly flowCfs?: number
  readonly flowGpm?: number
  readonly drainageAreaSqft?: number
  readonly rainfallInPerHr?: number
  readonly runoffCoeff?: number
  readonly slopePct?: number
  readonly material?: StormPipeMaterial
  readonly minSize?: StormPipeNominalSize
}): StormDrainSizingResult {
  const material = params.material ?? 'hdpe-storm'
  const minSize: StormPipeNominalSize =
    params.minSize && STORM_PIPE_SIZE_ORDER.includes(params.minSize) ? params.minSize : '4"'

  let designFlowCfs = 0
  if (typeof params.flowCfs === 'number' && Number.isFinite(params.flowCfs) && params.flowCfs >= 0) {
    designFlowCfs = params.flowCfs
  } else if (
    typeof params.flowGpm === 'number' &&
    Number.isFinite(params.flowGpm) &&
    params.flowGpm >= 0
  ) {
    designFlowCfs = params.flowGpm / CFS_TO_GPM
  } else if (
    typeof params.drainageAreaSqft === 'number' &&
    Number.isFinite(params.drainageAreaSqft) &&
    params.drainageAreaSqft > 0
  ) {
    designFlowCfs = calculateRationalRunoff({
      drainageAreaSqft: params.drainageAreaSqft,
      rainfallInPerHr: params.rainfallInPerHr,
      runoffCoeff: params.runoffCoeff,
    }).flowCfs
  }

  let chosenSize: StormPipeNominalSize = STORM_PIPE_SIZE_ORDER[STORM_PIPE_SIZE_ORDER.length - 1]!
  let chosenFlow = calculateManningGravityFlow({
    nominalSize: chosenSize,
    slopePct: params.slopePct ?? getStormPipeMinSlopePct(chosenSize),
    material,
  })
  let capacityOk = false

  for (const candidate of STORM_PIPE_SIZE_ORDER) {
    if (compareStormPipeSizes(candidate, minSize) < 0) continue
    const minSlope = getStormPipeMinSlopePct(candidate)
    const effectiveSlope =
      typeof params.slopePct === 'number' && Number.isFinite(params.slopePct) && params.slopePct > 0
        ? Math.max(params.slopePct, minSlope)
        : minSlope
    const manning = calculateManningGravityFlow({
      nominalSize: candidate,
      slopePct: effectiveSlope,
      material,
    })
    // Target <= 85% full gravity depth for design freeboard / air relief
    if (designFlowCfs <= manning.fullCapacityCfs * 0.85) {
      chosenSize = candidate
      chosenFlow = manning
      capacityOk = true
      break
    }
    chosenSize = candidate
    chosenFlow = manning
  }

  const minSlopePct = getStormPipeMinSlopePct(chosenSize)
  const fillRatio =
    chosenFlow.fullCapacityCfs > 1e-6 ? round3(designFlowCfs / chosenFlow.fullCapacityCfs) : 0

  return {
    designFlowCfs: round4(designFlowCfs),
    designFlowGpm: round2(designFlowCfs * CFS_TO_GPM),
    recommendedSize: chosenSize,
    minSlopePct,
    minSlopeInPerFt: getStormPipeMinSlopeInPerFt(chosenSize),
    designSlopePct: chosenFlow.slopePct,
    fullCapacityCfs: chosenFlow.fullCapacityCfs,
    fullCapacityGpm: chosenFlow.fullCapacityGpm,
    fullVelocityFps: chosenFlow.fullVelocityFps,
    fillRatio,
    velocityOk: chosenFlow.velocityOk,
    capacityOk,
    ok: capacityOk && chosenFlow.velocityOk,
    codeRef: 'IPC 1106.3 / Civil Manning SD',
  }
}

/**
 * Evaluate subsurface stormwater detention & percolation balance across drywells and infiltration chambers.
 */
export function evaluateStormStorageBalance(params: {
  readonly structures: readonly StormDrainStructure[]
  /** Design storm depth (inches), e.g. 1.5" water-quality / 25-yr 1-hr storm. Default `1.5`. */
  readonly designRainfallIn?: number
  /** Allowable infiltration drawdown window (hours) during storm event. Default `2.0`. */
  readonly drawdownHours?: number
  readonly defaultRunoffCoeff?: number
}): StormStorageBalanceResult {
  const designRainfallIn = Math.max(0, finiteOr(params.designRainfallIn, 1.5))
  const drawdownHours = Math.max(0, finiteOr(params.drawdownHours, 2.0))
  const defaultRunoffCoeff = clamp(finiteOr(params.defaultRunoffCoeff, 0.85), 0.05, 1.0)

  let totalContributingAreaSqft = 0
  let totalRunoffVolumeCuFt = 0
  let totalStorageVolumeCuFt = 0
  let totalInfiltrationVolumeCuFt = 0

  for (const s of params.structures) {
    const areaSqft = Math.max(0, finiteOr(s.contributingAreaSqft, 0))
    const c = clamp(finiteOr(s.runoffCoeff, defaultRunoffCoeff), 0.05, 1.0)
    totalContributingAreaSqft += areaSqft
    totalRunoffVolumeCuFt += (areaSqft * (designRainfallIn / 12)) * c

    if (s.kind === 'drywell' || s.kind === 'infiltration-chamber') {
      const spec = ownLookup(STORM_STRUCTURE_DEFAULT_SPECS, s.kind)
      if (!spec) continue
      const storage = Math.max(0, finiteOr(s.storageVolumeCuFt, spec.defaultStorageVolumeCuFt))
      const percInPerHr = Math.max(0, finiteOr(s.infiltrationRateInPerHr, 1.0))
      totalStorageVolumeCuFt += storage
      totalInfiltrationVolumeCuFt +=
        spec.defaultInfiltrationFootprintSqFt * (percInPerHr / 12) * drawdownHours
    }
  }

  const effectiveCapacityCuFt = totalStorageVolumeCuFt + totalInfiltrationVolumeCuFt
  const hasOutfall = params.structures.some((s) => s.kind === 'outfall')
  const rawOverflowCuFt = hasOutfall
    ? 0
    : Math.max(0, totalRunoffVolumeCuFt - effectiveCapacityCuFt)
  const roundedOverflowCuFt = round2(rawOverflowCuFt)
  const utilizationPct =
    effectiveCapacityCuFt > 1e-6
      ? round2((totalRunoffVolumeCuFt / effectiveCapacityCuFt) * 100)
      : totalRunoffVolumeCuFt > 0
        ? 100
        : 0

  return {
    totalContributingAreaSqft: round2(totalContributingAreaSqft),
    designRainfallIn: round2(designRainfallIn),
    drawdownHours: round2(drawdownHours),
    totalRunoffVolumeCuFt: round2(totalRunoffVolumeCuFt),
    totalStorageVolumeCuFt: round2(totalStorageVolumeCuFt),
    totalInfiltrationVolumeCuFt: round2(totalInfiltrationVolumeCuFt),
    effectiveCapacityCuFt: round2(effectiveCapacityCuFt),
    utilizationPct,
    sufficient: hasOutfall || roundedOverflowCuFt <= 0,
    overflowCuFt: roundedOverflowCuFt,
  }
}

// ─── Geometry & Obstacle Helpers ─────────────────────────────────────────────

function segmentsCross2D(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const orient = (p: Vec2, q: Vec2, r: Vec2): number =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  const onSeg = (p: Vec2, q: Vec2, r: Vec2): boolean =>
    q[0] >= Math.min(p[0], r[0]) - 1e-9 &&
    q[0] <= Math.max(p[0], r[0]) + 1e-9 &&
    q[1] >= Math.min(p[1], r[1]) - 1e-9 &&
    q[1] <= Math.max(p[1], r[1]) + 1e-9
  const o1 = orient(a, b, c)
  const o2 = orient(a, b, d)
  const o3 = orient(c, d, a)
  const o4 = orient(c, d, b)
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return true
  }
  return (
    (Math.abs(o1) <= 1e-9 && onSeg(a, c, b)) ||
    (Math.abs(o2) <= 1e-9 && onSeg(a, d, b)) ||
    (Math.abs(o3) <= 1e-9 && onSeg(c, a, d)) ||
    (Math.abs(o4) <= 1e-9 && onSeg(c, b, d))
  )
}

function segmentIntersectsPolygon2D(a: Vec2, b: Vec2, poly: readonly Vec2[], marginM = 0): boolean {
  if (poly.length < 3) return false
  const bounds = polygonBounds2D(poly)
  if (!bounds) return false
  const segMinX = Math.min(a[0], b[0]) - marginM
  const segMaxX = Math.max(a[0], b[0]) + marginM
  const segMinZ = Math.min(a[1], b[1]) - marginM
  const segMaxZ = Math.max(a[1], b[1]) + marginM
  if (
    segMaxX < bounds.minX ||
    segMinX > bounds.maxX ||
    segMaxZ < bounds.minZ ||
    segMinZ > bounds.maxZ
  ) {
    return false
  }

  if (pointInPolygon2D(a[0], a[1], poly) || pointInPolygon2D(b[0], b[1], poly)) return true
  for (let e = 0; e < poly.length; e++) {
    const p1 = poly[e]!
    const p2 = poly[(e + 1) % poly.length]!
    if (segmentsCross2D(a, b, p1, p2)) return true
    if (
      marginM > 1e-4 &&
      (distancePointToSegment2D(a[0], a[1], p1[0], p1[1], p2[0], p2[1]) < marginM ||
        distancePointToSegment2D(b[0], b[1], p1[0], p1[1], p2[0], p2[1]) < marginM ||
        distancePointToSegment2D(p1[0], p1[1], a[0], a[1], b[0], b[1]) < marginM ||
        distancePointToSegment2D(p2[0], p2[1], a[0], a[1], b[0], b[1]) < marginM)
    ) {
      return true
    }
  }
  return false
}

function polylineIntersectsAnyFootprint(
  path: readonly Vec3[],
  footprints: readonly (readonly Vec2[])[],
  marginM: number,
): boolean {
  if (footprints.length === 0) return false
  for (let i = 1; i < path.length; i++) {
    const a: Vec2 = [path[i - 1]![0], path[i - 1]![2]]
    const b: Vec2 = [path[i]![0], path[i]![2]]
    for (let f = 0; f < footprints.length; f++) {
      if (segmentIntersectsPolygon2D(a, b, footprints[f]!, marginM)) return true
    }
  }
  return false
}

function cleanStormPolyline(pts: readonly Vec3[]): Vec3[] {
  const out: Vec3[] = []
  for (const p of pts) {
    const q: Vec3 = [round4(p[0]), round4(p[1]), round4(p[2])]
    const prev = out[out.length - 1]
    if (!prev || Math.hypot(q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]) > 1e-4) {
      out.push(q)
    }
  }
  return out
}

function buildSlopedSitePath(
  xzWaypoints: readonly Vec2[],
  startInvertY: number,
  targetInvertY: number | null,
  slopeRatio: number,
  maxTargetInvertY: number | null = null,
): {
  readonly path: Vec3[]
  readonly pipeEndInvertY: number
  readonly endInvertY: number
  readonly insufficientHead: boolean
} {
  if (xzWaypoints.length < 2) {
    const p = xzWaypoints[0] ?? [0, 0]
    return {
      path: [[round4(p[0]), round4(startInvertY), round4(p[1])]],
      pipeEndInvertY: round4(startInvertY),
      endInvertY: round4(startInvertY),
      insufficientHead: false,
    }
  }

  let curY = startInvertY
  const pts: Vec3[] = [[xzWaypoints[0]![0], curY, xzWaypoints[0]![1]]]
  for (let i = 1; i < xzWaypoints.length; i++) {
    const prev = xzWaypoints[i - 1]!
    const next = xzWaypoints[i]!
    const horiz = Math.hypot(next[0] - prev[0], next[1] - prev[1])
    if (horiz < 1e-4) continue
    curY -= horiz * slopeRatio
    pts.push([next[0], curY, next[1]])
  }

  let arrivedInvertY = curY
  let insufficientHead = false
  const trySnapLastInvert = (snapY: number): boolean => {
    if (pts.length < 2) return false
    const prev = pts[pts.length - 2]!
    const last = pts[pts.length - 1]!
    const segHoriz = Math.hypot(last[0] - prev[0], last[2] - prev[2])
    const segDrop = prev[1] - snapY
    // Only snap the final sloped point when the last segment stays strictly downhill and <= 8% scouring slope
    if (segHoriz > 1e-4 && segDrop >= -1e-6 && segDrop / segHoriz <= 0.08 + 1e-6) {
      pts[pts.length - 1] = [last[0], snapY, last[2]]
      curY = snapY
      arrivedInvertY = snapY
      return true
    }
    return false
  }
  if (targetInvertY !== null && Number.isFinite(targetInvertY)) {
    if (targetInvertY > arrivedInvertY + 0.015) {
      // Fixed downstream invert is higher than upstream minus required minimum gravity fall!
      // Preserve strict downhill gravity physics (never route uphill) and surface `insufficientHead`.
      insufficientHead = true
    } else if (targetInvertY < arrivedInvertY - 0.015) {
      // Drop vertically inside downstream basin/manhole to target invert
      const last = pts[pts.length - 1]!
      pts.push([last[0], targetInvertY, last[2]])
      curY = targetInvertY
    } else if (targetInvertY <= arrivedInvertY) {
      if (!trySnapLastInvert(targetInvertY)) {
        const last = pts[pts.length - 1]!
        pts.push([last[0], targetInvertY, last[2]])
        curY = targetInvertY
      }
    }
  } else if (
    maxTargetInvertY !== null &&
    Number.isFinite(maxTargetInvertY) &&
    maxTargetInvertY < arrivedInvertY - 0.015
  ) {
    // Hillside / graded terrain: drop vertically inside downstream basin/manhole so pipe never enters above rim/invert
    const last = pts[pts.length - 1]!
    pts.push([last[0], maxTargetInvertY, last[2]])
    curY = maxTargetInvertY
  } else if (
    maxTargetInvertY !== null &&
    Number.isFinite(maxTargetInvertY) &&
    maxTargetInvertY <= arrivedInvertY
  ) {
    if (!trySnapLastInvert(maxTargetInvertY)) {
      const last = pts[pts.length - 1]!
      pts.push([last[0], maxTargetInvertY, last[2]])
      curY = maxTargetInvertY
    }
  }

  return {
    path: cleanStormPolyline(pts),
    pipeEndInvertY: round4(arrivedInvertY),
    endInvertY: round4(curY),
    insufficientHead,
  }
}

function evaluatePathCover(
  path: readonly Vec3[],
  outerDiameterM: number,
  requiredMinCoverM: number,
  gradeElevationAt: (x: number, z: number) => number,
): {
  readonly minObservedCoverM: number
  readonly needsConcreteBlanket: boolean
  readonly blanketLengthM: number
} {
  let minObservedCoverM = Infinity
  let blanketLengthM = 0

  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!
    const b = path[i]!
    const segHoriz = Math.hypot(b[0] - a[0], b[2] - a[2])
    if (segHoriz < 1e-4) continue
    const samples = Math.max(4, Math.min(48, Math.ceil(segHoriz / 0.5)))
    let prevCover = 0
    let deficientSteps = 0

    for (let s = 0; s <= samples; s++) {
      const t = s / samples
      const x = a[0] + (b[0] - a[0]) * t
      const z = a[2] + (b[2] - a[2]) * t
      const invY = a[1] + (b[1] - a[1]) * t
      const crownY = invY + outerDiameterM
      const gradeY = finiteOr(gradeElevationAt(x, z), 0)
      const cover = gradeY - crownY
      if (cover < minObservedCoverM) minObservedCoverM = cover
      if (s > 0) {
        if (prevCover < requiredMinCoverM && cover < requiredMinCoverM) {
          deficientSteps += 1
        } else if (prevCover < requiredMinCoverM || cover < requiredMinCoverM) {
          const span = Math.abs(cover - prevCover)
          deficientSteps += span > 1e-9 ? (requiredMinCoverM - Math.min(prevCover, cover)) / span : 1
        }
      }
      prevCover = cover
    }
    blanketLengthM += (deficientSteps / samples) * segHoriz
  }

  if (!Number.isFinite(minObservedCoverM)) minObservedCoverM = 0
  const needsConcreteBlanket = minObservedCoverM < requiredMinCoverM - 1e-4
  return {
    minObservedCoverM: round3(minObservedCoverM),
    needsConcreteBlanket,
    blanketLengthM: needsConcreteBlanket ? round3(blanketLengthM) : 0,
  }
}

export function extractUndergroundUtilitySegments(
  runId: string,
  path: readonly Vec3[],
  outerDiameterM: number,
): UndergroundUtilitySegment[] {
  const segs: UndergroundUtilitySegment[] = []
  let idx = 1
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!
    const b = path[i]!
    if (Math.hypot(b[0] - a[0], b[2] - a[2]) < 1e-3) continue
    segs.push({
      id: `${runId}:seg${idx++}`,
      trade: 'SD',
      startXZ: [round4(a[0]), round4(a[2])],
      endXZ: [round4(b[0]), round4(b[2])],
      startInvertY: round4(a[1]),
      endInvertY: round4(b[1]),
      outerDiameterM: round4(outerDiameterM),
    })
  }
  return segs
}

// ─── Single-Run Site-Trench Gravity Router ───────────────────────────────────

export type RouteStormDrainRunParams = {
  readonly fromId?: string
  readonly toId?: string
  /** Upstream pipe invert `[x, startInvertY, z]` in meters. */
  readonly from: Vec3
  /** Downstream pipe target `[x, targetInvertY, z]` in meters. */
  readonly to: Vec3
  /** If true, `to[1]` is treated as a fixed invert target; otherwise end invert floats downhill from `from[1]`. */
  readonly fixTargetInvert?: boolean
  /** Optional ceiling elevation for downstream arrival invert (e.g., downstream rim minus cover on hillsides). */
  readonly maxTargetInvertY?: number
  readonly nominalSize?: StormPipeNominalSize
  readonly material?: StormPipeMaterial
  /** Desired design slope (%). Clamped to >= `getStormPipeMinSlopePct(size)`. */
  readonly slopePct?: number
  readonly drainageAreaSqft?: number
  readonly rainfallInPerHr?: number
  readonly runoffCoeff?: number
  readonly flowCfs?: number
  /** Building footprint polygons (2D XZ) to detour around so storm mains stay outside foundations. */
  readonly buildingFootprints?: readonly (readonly Vec2[])[]
  /** Clearance margin outside building footprints (meters). Default `0.45`. */
  readonly footprintMarginM?: number
  /** Optional shared cross-trade occupancy grid for obstacle avoidance & reservation. */
  readonly occupancy?: TradeOccupancyGrid
  readonly ignoreObstacleNodeIds?: ReadonlySet<string>
  readonly reserveOnCommit?: boolean
  readonly runId?: string
  /** Site grade sampler `y(x, z)` for burial cover checks. Defaults to constant `defaultGradeY` (`0`). */
  readonly gradeElevationAt?: (x: number, z: number) => number
  readonly defaultGradeY?: number
  /** Required minimum pipe crown burial cover (meters). Default `0.6096` (24" residential). */
  readonly requiredMinCoverM?: number
}

/**
 * Route a single below-grade civil storm-drain (`SD`) gravity pipe run with strict monotonic fall,
 * Manning hydraulic verification, building-footprint & occupancy obstacle detours, and burial cover analysis.
 */
export function routeStormDrainRun(params: RouteStormDrainRunParams): StormDrainRunResult {
  const from = sanitizeVec3(params.from)
  const to = sanitizeVec3(params.to)
  const fromId = params.fromId ?? 'sd_from'
  const toId = params.toId ?? 'sd_to'
  const material = params.material ?? 'hdpe-storm'
  const runId = params.runId ?? `sd_${fromId}_to_${toId}`

  const preliminarySizing = sizeStormDrainPipe({
    flowCfs: params.flowCfs,
    drainageAreaSqft: params.drainageAreaSqft,
    rainfallInPerHr: params.rainfallInPerHr,
    runoffCoeff: params.runoffCoeff,
    slopePct: params.slopePct,
    material,
    minSize: params.nominalSize ?? '4"',
  })
  const nominalSize: StormPipeNominalSize = params.nominalSize
    ? largerStormPipeSize(params.nominalSize, '4"')
    : preliminarySizing.recommendedSize
  const minRequiredSlopePct = getStormPipeMinSlopePct(nominalSize)

  const directHorizM = Math.hypot(to[0] - from[0], to[2] - from[2])
  const explicitSlopePct =
    typeof params.slopePct === 'number' && Number.isFinite(params.slopePct) && params.slopePct > 0
      ? Math.max(params.slopePct, minRequiredSlopePct)
      : null

  const odM = getStormPipeOuterDiameterM(nominalSize)
  const halfR = odM / 2
  const footprints = params.buildingFootprints ?? []
  const footprintMarginM = Math.max(0.1, finiteOr(params.footprintMarginM, 0.45))
  const effectiveFootprintClearanceM = footprintMarginM + halfR
  const targetInvertY = params.fixTargetInvert ? to[1] : null
  const maxTargetInvertY =
    !params.fixTargetInvert &&
    typeof params.maxTargetInvertY === 'number' &&
    Number.isFinite(params.maxTargetInvertY)
      ? params.maxTargetInvertY
      : null

  const startXZ: Vec2 = [from[0], from[2]]
  const endXZ: Vec2 = [to[0], to[2]]

  // Build candidate 2D trench alignments:
  // 1. Direct straight shot (preferred for gravity storm pipes between structures)
  // 2. Orthogonal X-first & Z-first L-bends (around corner foundations)
  // 3. Lateral detour corridors perpendicular to line of sight and outside building footprint bounds
  const candidateWaypoints: Vec2[][] = [
    [startXZ, endXZ],
    [startXZ, [endXZ[0], startXZ[1]], endXZ],
    [startXZ, [startXZ[0], endXZ[1]], endXZ],
  ]

  if (directHorizM > 0.2) {
    const ux = (endXZ[0] - startXZ[0]) / directHorizM
    const uz = (endXZ[1] - startXZ[1]) / directHorizM
    const nx = -uz
    const nz = ux
    const midX = (startXZ[0] + endXZ[0]) * 0.5
    const midZ = (startXZ[1] + endXZ[1]) * 0.5
    for (const off of [1.2, -1.2, 2.4, -2.4, 4.0, -4.0]) {
      candidateWaypoints.push([startXZ, [midX + nx * off, midZ + nz * off], endXZ])
    }
  }

  for (const poly of footprints) {
    const b = polygonBounds2D(poly)
    if (!b) continue
    const pad = effectiveFootprintClearanceM + 0.35
    const xLo = b.minX - pad
    const xHi = b.maxX + pad
    const zLo = b.minZ - pad
    const zHi = b.maxZ + pad
    candidateWaypoints.push(
      [startXZ, [xLo, startXZ[1]], [xLo, endXZ[1]], endXZ],
      [startXZ, [xHi, startXZ[1]], [xHi, endXZ[1]], endXZ],
      [startXZ, [startXZ[0], zLo], [endXZ[0], zLo], endXZ],
      [startXZ, [startXZ[0], zHi], [endXZ[0], zHi], endXZ],
    )
  }

  type EvalCand = {
    readonly built: ReturnType<typeof buildSlopedSitePath>
    readonly candSlopePct: number
    readonly footprintHit: boolean
    readonly clashIds: readonly string[]
    readonly lengthM: number
    readonly isDirect: boolean
  }

  let best: EvalCand | null = null
  for (let i = 0; i < candidateWaypoints.length; i++) {
    const wp = candidateWaypoints[i]!
    let wpHorizM = 0
    for (let k = 1; k < wp.length; k++) {
      wpHorizM += Math.hypot(wp[k]![0] - wp[k - 1]![0], wp[k]![1] - wp[k - 1]![1])
    }
    const desiredInvertFloor = targetInvertY ?? maxTargetInvertY
    const candNaturalSlopePct =
      desiredInvertFloor !== null && wpHorizM > 0.1 && from[1] > desiredInvertFloor
        ? ((from[1] - desiredInvertFloor) / wpHorizM) * 100
        : minRequiredSlopePct
    const candSlopePct =
      explicitSlopePct !== null
        ? Math.max(
            explicitSlopePct,
            maxTargetInvertY !== null && wpHorizM > 0.1 && from[1] > maxTargetInvertY
              ? Math.min(candNaturalSlopePct, 8.0)
              : explicitSlopePct,
          )
        : Math.max(minRequiredSlopePct, Math.min(candNaturalSlopePct, 8.0))
    const built = buildSlopedSitePath(wp, from[1], targetInvertY, candSlopePct / 100, maxTargetInvertY)
    const footprintHit = polylineIntersectsAnyFootprint(
      built.path,
      footprints,
      effectiveFootprintClearanceM,
    )
    const clashIds: string[] = []
    if (params.occupancy && built.path.length >= 2) {
      const clashes = params.occupancy.detectPathClashes(built.path, {
        halfXZ: halfR,
        halfY: halfR,
        extraClearanceM: 0.15,
        ignoreNodeIds: params.ignoreObstacleNodeIds,
        deduplicateByNode: true,
      })
      for (const c of clashes) {
        clashIds.push(c.obstacle.nodeId)
      }
    }
    const lenM = polylineLengthM(built.path)
    const cand: EvalCand = {
      built,
      candSlopePct,
      footprintHit,
      clashIds,
      lengthM: lenM,
      isDirect: i === 0,
    }

    const candPenalty =
      (cand.footprintHit ? 10000 : 0) +
      cand.clashIds.length * 5000 +
      (cand.built.insufficientHead ? 500 : 0) +
      cand.lengthM
    const bestPenalty = best
      ? (best.footprintHit ? 10000 : 0) +
        best.clashIds.length * 5000 +
        (best.built.insufficientHead ? 500 : 0) +
        best.lengthM
      : Infinity

    if (candPenalty < bestPenalty - 1e-6) {
      best = cand
    }
    if (i === 0 && !cand.footprintHit && cand.clashIds.length === 0 && !cand.built.insufficientHead) {
      break
    }
  }

  const chosen = best!
  const finalPath = chosen.built.path
  const horizM = polylineHorizontalLengthM(finalPath)
  const totalLenM = polylineLengthM(finalPath)
  const actualSlopePct =
    horizM > 1e-4
      ? round3((Math.max(0, from[1] - chosen.built.pipeEndInvertY) / horizM) * 100)
      : round3(chosen.candSlopePct)

  const realizedHydSlopePct =
    horizM > 1e-4 && actualSlopePct > 1e-4 ? actualSlopePct : chosen.candSlopePct
  const finalHydraulics = sizeStormDrainPipe({
    flowCfs: params.flowCfs,
    drainageAreaSqft: params.drainageAreaSqft,
    rainfallInPerHr: params.rainfallInPerHr,
    runoffCoeff: params.runoffCoeff,
    slopePct: Math.max(minRequiredSlopePct, realizedHydSlopePct),
    material,
    minSize: nominalSize,
  })
  const manningAtNominal = calculateManningGravityFlow({
    nominalSize,
    slopePct: realizedHydSlopePct,
    material,
  })
  const hydraulics: StormDrainSizingResult = {
    ...finalHydraulics,
    recommendedSize: finalHydraulics.recommendedSize,
    minSlopePct: minRequiredSlopePct,
    minSlopeInPerFt: getStormPipeMinSlopeInPerFt(nominalSize),
    designSlopePct: manningAtNominal.slopePct,
    fullCapacityCfs: manningAtNominal.fullCapacityCfs,
    fullCapacityGpm: manningAtNominal.fullCapacityGpm,
    fullVelocityFps: manningAtNominal.fullVelocityFps,
    fillRatio:
      manningAtNominal.fullCapacityCfs > 1e-6
        ? round3(finalHydraulics.designFlowCfs / manningAtNominal.fullCapacityCfs)
        : 0,
    velocityOk: manningAtNominal.velocityOk,
  }

  const defaultGradeY = finiteOr(params.defaultGradeY, 0)
  const gradeSampler = params.gradeElevationAt ?? (() => defaultGradeY)
  const requiredMinCoverM = Math.max(0, finiteOr(params.requiredMinCoverM, 0.6096))
  const cover = evaluatePathCover(finalPath, odM, requiredMinCoverM, gradeSampler)

  const ok =
    !chosen.footprintHit &&
    chosen.clashIds.length === 0 &&
    !chosen.built.insufficientHead &&
    finalPath.length >= 2

  if (ok && params.reserveOnCommit && params.occupancy) {
    params.occupancy.reserveRun({
      runId,
      trade: 'plumbing',
      path: finalPath,
      halfXZ: halfR,
      halfY: halfR,
      clearanceM: 0.15,
      label: `Civil Storm Drain ${nominalSize} (${fromId} -> ${toId})`,
    })
  }

  return {
    ok,
    fromId,
    toId,
    path: finalPath,
    nominalSize,
    material,
    lengthM: round3(totalLenM),
    lengthFt: round2(totalLenM * METERS_TO_FEET),
    horizontalLengthM: round3(horizM),
    startInvertY: round4(from[1]),
    endInvertY: chosen.built.endInvertY,
    slopePct: actualSlopePct,
    slopeInPerFt: round4((actualSlopePct / 100) * 12),
    minRequiredSlopePct,
    hydraulics,
    minObservedCoverM: cover.minObservedCoverM,
    requiredMinCoverM: round3(requiredMinCoverM),
    needsConcreteBlanket: cover.needsConcreteBlanket,
    blanketLengthM: cover.blanketLengthM,
    insufficientHead: chosen.built.insufficientHead,
    detoured: !chosen.isDirect,
    clashObstacleIds: chosen.clashIds,
    undergroundUtilitySegments: extractUndergroundUtilitySegments(runId, finalPath, odM),
  }
}

// ─── Multi-Structure Civil Storm-Drain Network Solver ────────────────────────

export type RouteStormDrainNetworkParams = {
  readonly structures: readonly StormDrainStructure[]
  readonly material?: StormPipeMaterial
  /** Design rainfall intensity for Rational Method peak flow (in/hr). Default `4.0`. */
  readonly rainfallInPerHr?: number
  /** Design storm depth for drywell/infiltration storage balance (inches). Default `1.5`. */
  readonly designRainfallIn?: number
  readonly drawdownHours?: number
  readonly defaultRunoffCoeff?: number
  /** Junction energy-loss invert drop across catch basins / drop inlets (meters). Default `0.03`. */
  readonly junctionDropM?: number
  readonly minPipeSize?: StormPipeNominalSize
  readonly buildingFootprints?: readonly (readonly Vec2[])[]
  readonly footprintMarginM?: number
  readonly occupancy?: TradeOccupancyGrid
  readonly reserveOnCommit?: boolean
  readonly gradeElevationAt?: (x: number, z: number) => number
  readonly defaultGradeY?: number
  readonly requiredMinCoverM?: number
}

/**
 * Resolve & route a complete convergent gravity storm-drain (`SD`) network connecting
 * catch basins, drop inlets, drywells, infiltration chambers, and/or municipal outfalls.
 */
export function routeStormDrainNetwork(
  params: RouteStormDrainNetworkParams,
): StormDrainNetworkResult {
  const structures = params.structures ?? []
  const material = params.material ?? 'hdpe-storm'
  const rainfallInPerHr = Math.max(0, finiteOr(params.rainfallInPerHr, 4.0))
  const defaultRunoffCoeff = clamp(finiteOr(params.defaultRunoffCoeff, 0.85), 0.05, 1.0)
  const junctionDropM = Math.max(0, finiteOr(params.junctionDropM, 0.03))
  const minPipeSize = params.minPipeSize ?? '6"'
  const warnings: string[] = []

  const byId = new Map<string, StormDrainStructure>()
  const normStructs: Array<{
    readonly raw: StormDrainStructure
    readonly pos: Vec3
    readonly rimY: number
    readonly initialInvertY: number
    readonly sumpBottomY: number
    readonly areaSqft: number
    readonly runoffCoeff: number
    readonly storageCuFt: number
    readonly spec: StormStructureDefaultSpec
  }> = []

  for (const s of structures) {
    if (!s || typeof s.id !== 'string' || s.id.length === 0 || byId.has(s.id)) continue
    const spec = ownLookup(STORM_STRUCTURE_DEFAULT_SPECS, s.kind)
    if (!spec) continue
    const pos = sanitizeVec3(s.position)
    const rimY = finiteOr(s.rimElevationY, pos[1])
    const minDepthByKind: Record<StormDrainStructureKind, number> = {
      'catch-basin': 0.4,
      'drop-inlet': 0.35,
      drywell: 0.6,
      'infiltration-chamber': 0.72,
      outfall: 0.25,
    }
    const bottomClearanceByKind: Record<StormDrainStructureKind, number> = {
      'catch-basin': 0.25,
      'drop-inlet': 0.18,
      drywell: 0.2,
      'infiltration-chamber': 0.08,
      outfall: 0.15,
    }
    const structDepth = Math.max(
      minDepthByKind[s.kind],
      finiteOr(s.structureDepthM, spec.defaultStructureDepthM),
    )
    const sumpDepth = Math.max(0, finiteOr(s.sumpDepthM, spec.defaultSumpDepthM))
    const maxDropInsideStruct = Math.max(0.15, structDepth - bottomClearanceByKind[s.kind])
    const defaultInvert = rimY - Math.min(maxDropInsideStruct, spec.defaultOutletDropBelowRimM)
    const initialInvertY = finiteOr(s.invertElevationY, defaultInvert)
    const sumpBottomY = Math.min(initialInvertY - sumpDepth, rimY - structDepth)
    const areaSqft = Math.max(0, finiteOr(s.contributingAreaSqft, spec.isInlet ? 1200 : 0))
    const runoffCoeff = clamp(finiteOr(s.runoffCoeff, defaultRunoffCoeff), 0.05, 1.0)
    const storageCuFt = Math.max(
      0,
      finiteOr(s.storageVolumeCuFt, spec.defaultStorageVolumeCuFt),
    )

    byId.set(s.id, s)
    normStructs.push({
      raw: s,
      pos,
      rimY,
      initialInvertY,
      sumpBottomY,
      areaSqft,
      runoffCoeff,
      storageCuFt,
      spec,
    })
  }

  const normById = new Map(normStructs.map((n) => [n.raw.id, n]))
  const sinks = normStructs.filter((n) => n.spec.isTerminalSink)
  const inlets = normStructs.filter((n) => !n.spec.isTerminalSink)

  // 1. Resolve directed downstream parent edges (strict DAG with cycle protection)
  const downstreamOf = new Map<string, string | null>()
  const createsCycle = (fromId: string, candidateToId: string): boolean => {
    let cur: string | null | undefined = candidateToId
    const visited = new Set<string>([fromId])
    while (cur) {
      if (visited.has(cur)) return true
      visited.add(cur)
      cur = downstreamOf.get(cur)
    }
    return false
  }
  const canChainToSink = (inletId: string, candidateId: string): boolean => {
    // Walk existing downstream links from candidateId to its open tail (or terminal sink)
    let cur: string | null | undefined = candidateId
    const visited = new Set<string>([inletId])
    let tailId: string | null = null
    while (cur) {
      if (visited.has(cur)) return false
      visited.add(cur)
      const node = normById.get(cur)
      if (!node) return false
      if (node.spec.isTerminalSink) return true
      if (!downstreamOf.has(cur)) {
        tailId = cur
        break
      }
      const next = downstreamOf.get(cur)
      if (!next) return false // explicitly disconnected dead-end
      cur = next
    }
    if (!tailId) return false
    const tail = normById.get(tailId)!
    const tailHasFixedInvert =
      typeof tail.raw.invertElevationY === 'number' && Number.isFinite(tail.raw.invertElevationY)
    const minSlopeRatio = getStormPipeMinSlopePct(minPipeSize) / 100
    return sinks.some((sk) => {
      if (createsCycle(tailId, sk.raw.id) || createsCycle(inletId, sk.raw.id)) return false
      const skHasFixedInvert =
        typeof sk.raw.invertElevationY === 'number' && Number.isFinite(sk.raw.invertElevationY)
      if (tailHasFixedInvert && skHasFixedInvert) {
        const dTailToSk = Math.hypot(sk.pos[0] - tail.pos[0], sk.pos[2] - tail.pos[2])
        if (sk.initialInvertY > tail.initialInvertY - dTailToSk * minSlopeRatio + 1e-4) return false
      }
      return true
    })
  }

  // Pass A: Honor explicit `outletTargetId`
  for (const n of normStructs) {
    const explicit = n.raw.outletTargetId
    if (explicit && normById.has(explicit) && explicit !== n.raw.id && !createsCycle(n.raw.id, explicit)) {
      downstreamOf.set(n.raw.id, explicit)
    }
  }

  // Pass B: Auto-connect remaining inlets (highest rim/invert first) toward lower basins or nearest sink
  const sortedInlets = [...inlets].sort(
    (a, b) => b.initialInvertY - a.initialInvertY || a.raw.id.localeCompare(b.raw.id),
  )

  for (const inlet of sortedInlets) {
    if (downstreamOf.has(inlet.raw.id)) continue
    const reachableSinks = sinks.filter((sk) => !createsCycle(inlet.raw.id, sk.raw.id))
    if (reachableSinks.length === 0) {
      downstreamOf.set(inlet.raw.id, null)
      continue
    }

    // Find closest cycle-free sink for baseline distance
    let nearestSink = reachableSinks[0]!
    let nearestSinkDist = Infinity
    for (const sk of reachableSinks) {
      const d = Math.hypot(sk.pos[0] - inlet.pos[0], sk.pos[2] - inlet.pos[2])
      if (d < nearestSinkDist) {
        nearestSinkDist = d
        nearestSink = sk
      }
    }

    // Prefer chaining through an intermediate lower-or-equal basin closer to the sink if it saves pipe length
    let bestTargetId = nearestSink.raw.id
    let bestScore = nearestSinkDist
    for (const other of inlets) {
      if (other.raw.id === inlet.raw.id) continue
      if (createsCycle(inlet.raw.id, other.raw.id)) continue
      // Only chain into `other` if `other` (or its open Pass-A tail) can reach a cycle-free, gravity-feasible sink
      if (!canChainToSink(inlet.raw.id, other.raw.id)) continue
      const dToOther = Math.hypot(other.pos[0] - inlet.pos[0], other.pos[2] - inlet.pos[2])
      const otherHasFixedInvert =
        typeof other.raw.invertElevationY === 'number' && Number.isFinite(other.raw.invertElevationY)
      if (otherHasFixedInvert) {
        const minFall = dToOther * (getStormPipeMinSlopePct(minPipeSize) / 100)
        if (other.initialInvertY > inlet.initialInvertY - minFall + 1e-4) continue
      } else if (other.initialInvertY > inlet.initialInvertY + 0.05) {
        continue
      }
      const dOtherToSink = Math.hypot(
        nearestSink.pos[0] - other.pos[0],
        nearestSink.pos[2] - other.pos[2],
      )
      if (dOtherToSink < nearestSinkDist - 0.5 && dToOther < nearestSinkDist * 0.85) {
        if (dToOther < bestScore) {
          bestScore = dToOther
          bestTargetId = other.raw.id
        }
      }
    }

    downstreamOf.set(inlet.raw.id, bestTargetId)
  }

  // Terminal sinks without explicit overflow links have `null` downstream
  for (const sk of sinks) {
    if (!downstreamOf.has(sk.raw.id)) {
      downstreamOf.set(sk.raw.id, null)
    }
  }

  // 2. Topological order (upstream -> downstream) via Kahn's algorithm
  const inDegree = new Map<string, number>()
  for (const n of normStructs) inDegree.set(n.raw.id, 0)
  for (const [, toId] of downstreamOf) {
    if (toId && inDegree.has(toId)) {
      inDegree.set(toId, (inDegree.get(toId) ?? 0) + 1)
    }
  }

  const queue: string[] = []
  for (const [id, deg] of inDegree) {
    if (deg === 0) queue.push(id)
  }
  queue.sort()

  const topoOrder: string[] = []
  while (queue.length > 0) {
    const id = queue.shift()!
    topoOrder.push(id)
    const next = downstreamOf.get(id)
    if (next && inDegree.has(next)) {
      const rem = (inDegree.get(next) ?? 1) - 1
      inDegree.set(next, rem)
      if (rem === 0) queue.push(next)
    }
  }

  // 3. Propagate cumulative area, Rational runoff, non-decreasing pipe size & gravity inverts
  const cumAreaSqft = new Map<string, number>()
  const cumFlowCfs = new Map<string, number>()
  const minIncomingSize = new Map<string, StormPipeNominalSize>()
  const invertInById = new Map<string, number>()
  const invertOutById = new Map<string, number>()
  for (const n of normStructs) {
    cumAreaSqft.set(n.raw.id, n.areaSqft)
    const localRunoff = calculateRationalRunoff({
      drainageAreaSqft: n.areaSqft,
      rainfallInPerHr,
      runoffCoeff: n.runoffCoeff,
    })
    cumFlowCfs.set(n.raw.id, localRunoff.flowCfs)
    invertOutById.set(n.raw.id, n.initialInvertY)
  }

  const runs: StormDrainRunResult[] = []
  const undergroundUtilitySegments: UndergroundUtilitySegment[] = []
  const disconnectedStructureIds: string[] = []
  const connectedRunIdsByStructure = new Map<string, Set<string>>()
  const registerRunOnStructure = (structId: string, runId: string) => {
    let set = connectedRunIdsByStructure.get(structId)
    if (!set) {
      set = new Set<string>()
      connectedRunIdsByStructure.set(structId, set)
    }
    set.add(runId)
  }

  for (const id of topoOrder) {
    const src = normById.get(id)!
    const targetId = downstreamOf.get(id) ?? null
    if (!targetId) {
      if (!src.spec.isTerminalSink) {
        disconnectedStructureIds.push(id)
        warnings.push(
          `Storm inlet ${src.raw.name ?? id} (${src.raw.kind}) has no downstream drywell, infiltration chamber, or outfall.`,
        )
      }
      continue
    }

    const dst = normById.get(targetId)!
    const totalArea = cumAreaSqft.get(id) ?? src.areaSqft
    const totalFlowCfs = cumFlowCfs.get(id) ?? 0
    const upstreamMin = minIncomingSize.get(id) ?? minPipeSize
    const sized = sizeStormDrainPipe({
      flowCfs: totalFlowCfs,
      rainfallInPerHr,
      material,
      minSize: largerStormPipeSize(minPipeSize, upstreamMin),
    })

    const startInvertY = invertOutById.get(id) ?? src.initialInvertY
    const dstHasFixedInvert = typeof dst.raw.invertElevationY === 'number' && Number.isFinite(dst.raw.invertElevationY)
    const targetInvertY = dst.initialInvertY

    // Ignore structures & sibling storm runs sharing either endpoint junction so convergent pipes never false-clash at basins
    const ignoreNodeIds = new Set<string>([id, targetId])
    for (const rId of connectedRunIdsByStructure.get(id) ?? []) ignoreNodeIds.add(rId)
    for (const rId of connectedRunIdsByStructure.get(targetId) ?? []) ignoreNodeIds.add(rId)

    const dxRim = dst.pos[0] - src.pos[0]
    const dzRim = dst.pos[2] - src.pos[2]
    const rimSpanSq = dxRim * dxRim + dzRim * dzRim
    const fallbackRimGradeSampler = (x: number, z: number): number => {
      if (rimSpanSq < 1e-6) return Math.min(src.rimY, dst.rimY)
      const t = clamp(((x - src.pos[0]) * dxRim + (z - src.pos[2]) * dzRim) / rimSpanSq, 0, 1)
      return src.rimY + (dst.rimY - src.rimY) * t
    }

    const currentRunId = `sd_${id}_to_${targetId}`
    const runResult = routeStormDrainRun({
      fromId: id,
      toId: targetId,
      from: [src.pos[0], startInvertY, src.pos[2]],
      to: [dst.pos[0], targetInvertY, dst.pos[2]],
      fixTargetInvert: dstHasFixedInvert,
      ...(!dstHasFixedInvert ? { maxTargetInvertY: dst.initialInvertY } : {}),
      nominalSize: sized.recommendedSize,
      material,
      slopePct: sized.minSlopePct,
      flowCfs: totalFlowCfs,
      drainageAreaSqft: totalArea,
      rainfallInPerHr,
      buildingFootprints: params.buildingFootprints,
      footprintMarginM: params.footprintMarginM,
      occupancy: params.occupancy,
      ignoreObstacleNodeIds: ignoreNodeIds,
      reserveOnCommit: params.reserveOnCommit,
      runId: currentRunId,
      gradeElevationAt: params.gradeElevationAt ?? fallbackRimGradeSampler,
      defaultGradeY: params.defaultGradeY ?? Math.min(src.rimY, dst.rimY),
      requiredMinCoverM: params.requiredMinCoverM,
    })

    registerRunOnStructure(id, currentRunId)
    registerRunOnStructure(targetId, currentRunId)
    runs.push(runResult)
    undergroundUtilitySegments.push(...runResult.undergroundUtilitySegments)

    if (runResult.insufficientHead) {
      warnings.push(
        `Insufficient gravity head from ${id} (inv ${runResult.startInvertY}m) to fixed invert at ${targetId} (inv ${dst.initialInvertY}m).`,
      )
    }
    if (runResult.needsConcreteBlanket) {
      warnings.push(
        `Shallow cover (${runResult.minObservedCoverM}m < ${runResult.requiredMinCoverM}m) on storm run ${id} -> ${targetId}; concrete blanket required over ${runResult.blanketLengthM}m.`,
      )
    }

    // Propagate downstream cumulative load, non-decreasing diameter & continuous invert
    cumAreaSqft.set(targetId, (cumAreaSqft.get(targetId) ?? 0) + totalArea)
    cumFlowCfs.set(targetId, (cumFlowCfs.get(targetId) ?? 0) + totalFlowCfs)
    const prevMin = minIncomingSize.get(targetId)
    minIncomingSize.set(
      targetId,
      prevMin ? largerStormPipeSize(prevMin, runResult.nominalSize) : runResult.nominalSize,
    )

    const prevIn = invertInById.get(targetId)
    const arrivedIn = runResult.endInvertY
    invertInById.set(targetId, prevIn !== undefined ? Math.min(prevIn, arrivedIn) : arrivedIn)

    if (!dstHasFixedInvert) {
      const hasOutgoingPipe = Boolean(downstreamOf.get(targetId))
      const drop = hasOutgoingPipe ? junctionDropM : 0
      const nextOut = Math.min(invertOutById.get(targetId) ?? dst.initialInvertY, arrivedIn - drop)
      invertOutById.set(targetId, round4(nextOut))
    }
  }

  const structureSchedule: StormStructureScheduleEntry[] = normStructs.map((n) => {
    const invOut = round4(invertOutById.get(n.raw.id) ?? n.initialInvertY)
    const invIn = invertInById.has(n.raw.id) ? round4(invertInById.get(n.raw.id)!) : null
    const sumpDepth = Math.max(0, finiteOr(n.raw.sumpDepthM, n.spec.defaultSumpDepthM))
    const peakCfs = round4(cumFlowCfs.get(n.raw.id) ?? 0)
    return {
      id: n.raw.id,
      kind: n.raw.kind,
      name: n.raw.name ?? n.spec.label,
      rimElevationY: round4(n.rimY),
      invertInY: invIn,
      invertOutY: invOut,
      sumpBottomY: round4(Math.min(n.sumpBottomY, invOut - sumpDepth)),
      cumulativeAreaSqft: round2(cumAreaSqft.get(n.raw.id) ?? n.areaSqft),
      peakFlowCfs: peakCfs,
      peakFlowGpm: round2(peakCfs * CFS_TO_GPM),
      storageVolumeCuFt: round2(n.storageCuFt),
      downstreamId: downstreamOf.get(n.raw.id) ?? null,
    }
  })

  // Build realized-downstream map from succeeded gravity runs so multi-hop dead-ends (cb_1 -> cb_2 -> null)
  // and failed downstream links surface accurately in disconnectedStructureIds and storageBalance.
  const realizedDownstream = new Map<string, string>()
  for (const r of runs) {
    if (r.ok) realizedDownstream.set(r.fromId, r.toId)
  }
  const resolveTerminalSinkKind = (startId: string): StormDrainStructureKind | null => {
    let cur: string | undefined = startId
    const seen = new Set<string>()
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      const node = normById.get(cur)
      if (!node) return null
      const next = realizedDownstream.get(cur)
      if (!next) {
        return node.spec.isTerminalSink ? node.raw.kind : null
      }
      cur = next
    }
    return null
  }

  const disconnectedSet = new Set(disconnectedStructureIds)
  for (const n of normStructs) {
    if (n.spec.isTerminalSink) continue
    if (resolveTerminalSinkKind(n.raw.id) === null && !disconnectedSet.has(n.raw.id)) {
      disconnectedSet.add(n.raw.id)
      disconnectedStructureIds.push(n.raw.id)
      warnings.push(
        `Storm inlet ${n.raw.name ?? n.raw.id} (${n.raw.kind}) does not reach a valid downstream drywell, infiltration chamber, or outfall.`,
      )
    }
  }

  // Evaluate subsurface storage balance ONLY over non-outfall terminal sinks and inlets reaching them
  const retainedStructures = normStructs
    .filter((n) => {
      const terminalKind = resolveTerminalSinkKind(n.raw.id)
      if (terminalKind === 'drywell' || terminalKind === 'infiltration-chamber') return true
      return false
    })
    .map((n) => ({
      ...n.raw,
      contributingAreaSqft: n.areaSqft,
      runoffCoeff: n.runoffCoeff,
      storageVolumeCuFt: n.storageCuFt,
    }))

  const storageBalance = evaluateStormStorageBalance({
    structures: retainedStructures,
    designRainfallIn: params.designRainfallIn,
    drawdownHours: params.drawdownHours,
    defaultRunoffCoeff,
  })

  if (!storageBalance.sufficient) {
    warnings.push(
      `Subsurface storm storage deficit: ${storageBalance.totalRunoffVolumeCuFt} cu ft runoff exceeds ${storageBalance.effectiveCapacityCuFt} cu ft combined storage + infiltration (${storageBalance.overflowCuFt} cu ft overflow).`,
    )
  }

  const totalPipeLengthFt = round2(runs.reduce((sum, r) => sum + r.lengthFt, 0))
  const peakOutfallFlowCfs = round4(
    sinks
      .filter((sk) => !downstreamOf.get(sk.raw.id))
      .reduce((sum, sk) => sum + (cumFlowCfs.get(sk.raw.id) ?? 0), 0),
  )

  return {
    ok:
      runs.every((r) => r.ok) &&
      disconnectedStructureIds.length === 0 &&
      storageBalance.sufficient,
    runs,
    structureSchedule,
    totalPipeLengthFt,
    peakOutfallFlowCfs,
    peakOutfallFlowGpm: round2(peakOutfallFlowCfs * CFS_TO_GPM),
    storageBalance,
    undergroundUtilitySegments,
    disconnectedStructureIds,
    warnings,
  }
}
