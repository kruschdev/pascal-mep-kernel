/**
 * Layer 1.5 — Structural Framing Interop, 3D OBB Clash & Envelope Guards (`@kruschdev/pascal-mep-kernel/framing`).
 * Pure, framework-free TypeScript types shared across HVAC, Electrical, Plumbing, and Cavity Router.
 */

import type { TradeId, Vec3 } from '../types'

export type FramingSegmentObstacle = {
  id: string
  kind?: string
  role?: string
  geomKind?: 'segment' | 'box'
  label?: string
  nominalSize?: string
  levelId?: string | null
  start?: Vec3
  end?: Vec3
  widthM?: number
  heightM?: number
  depthM?: number
  center?: Vec3
  size?: Vec3
  rotY?: number
  upAxis?: Vec3
  upHint?: Vec3
}

export type FramingMemberObstacle = FramingSegmentObstacle

export type JoistGridSpec = {
  levelId: string | null
  roofId?: string
  spanAxis: 'x' | 'z'
  stepAxis: 'x' | 'z'
  stepStartM: number
  stepEndM: number
  spanMinM: number
  spanMaxM: number
  spacingM: number
  thicknessM: number
  joistDepthM: number
  bottomElevationM: number
}

export type VaultedCeilingVolumeSpec = {
  ceilingId: string
  levelId: string | null
  roomName?: string
  spanAxis: 'x' | 'z'
  runAxis: 'x' | 'z'
  spanMin: number
  spanMax: number
  runMin: number
  runMax: number
  polygon: ReadonlyArray<readonly [number, number]>
  baseWallHeightM: number
  plateHeightM: number
  interiorSpringlineM: number
  peakHeightM: number
  collarTieTopY: number
  flatStripWidthM: number
  ridgeCenterCoord: number
}

export type CeilingJoistPlaneEnvelope = {
  readonly segId: string
  readonly px: number
  readonly pz: number
  readonly cosR: number
  readonly sinR: number
  readonly localMinX: number
  readonly localMaxX: number
  readonly localMinZ: number
  readonly localMaxZ: number
  readonly joistBotY: number
  readonly joistTopY: number
}

export type WallSegmentLike2D = {
  readonly start: readonly [number, number]
  readonly end: readonly [number, number]
}

export type FramingRunSpec = {
  readonly id: string
  readonly name?: string
  readonly trade?: TradeId
  readonly levelId?: string | null
  /** Run centerline points. If `baseElevationY` is omitted and `sceneNodes` is supplied, level elevation can be resolved via `nodeId` or `levelId`. */
  readonly path: ReadonlyArray<Vec3>
  /** Outer width (or outer diameter when `isRound === true`) in meters, including insulation. */
  readonly outerWidthM: number
  /** Outer height (or outer diameter when `isRound === true`) in meters, including insulation. */
  readonly outerHeightM: number
  /** True for round ducts, pipes, and conduits (enables exact capsule-vs-OBB radial distance check). */
  readonly isRound: boolean
  /** Optional scene node ID if `path` is in level-local Y coordinates and `sceneNodes` is passed to `auditRunFramingClashes`. */
  readonly nodeId?: string
  /** Optional explicit world Y offset added to each point in `path`. */
  readonly baseElevationY?: number
}

export type FramingClashEvaluationContext = {
  readonly run: FramingRunSpec
  readonly segmentIndex: number
  readonly segStart: Vec3
  readonly segEnd: Vec3
  readonly obstacle: FramingSegmentObstacle
  readonly memberKind: string
  readonly memberLabel: string
  readonly memberStart: Vec3
  readonly memberEnd: Vec3
  readonly memberWidthM: number
  readonly memberDepthM: number
  /** Cosine of angle between run segment axis and framing member major axis (`0` = perpendicular, `1` = parallel). */
  readonly axisAlignmentCos: number
  readonly overlapM: number
}

export type FramingClashPolicy = {
  readonly trade: TradeId
  /** Clash penetration tolerance in meters. Default: `0.008` (8 mm). */
  readonly toleranceM?: number
  /** Member kinds/roles that must NEVER be notched, bored, or penetrated (e.g. trusses, beams, headers, rafters). */
  readonly uncuttableKinds?: ReadonlySet<string>
  /** Member kinds/roles eligible for code-compliant field boring when predicate passes (e.g. studs, plates, joists). */
  readonly boreableKinds?: ReadonlySet<string>
  /** Optional predicate deciding whether a clash with a boreable framing member is a legal field bore (returns `true` to exempt from clash findings). */
  readonly isBoreableMember?: (ctx: FramingClashEvaluationContext) => boolean
  /** Optional code reference formatter per member kind. */
  readonly resolveCodeRef?: (memberKind: string, ctx: FramingClashEvaluationContext) => string
}

export type FramingClashFinding = {
  readonly id: string
  readonly trade: TradeId
  readonly runId: string
  readonly segmentIndex: number
  readonly framingMemberId: string
  readonly framingMemberKind: string
  readonly framingMemberLabel: string
  readonly position: Vec3
  readonly overlapM: number
  readonly runHalfWidthM: number
  readonly runHalfHeightM: number
  readonly codeRef: string
  readonly detail: string
}
