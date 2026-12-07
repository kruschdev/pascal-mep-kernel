/**
 * Layer 2 — Legal-Space-First Routing Graph Types (`@kruschdev/pascal-mep-kernel/router`).
 * Shared contract between `cavity-graph.ts` (cavity compiler) and `shortest-path.ts` (constrained solver).
 */

import type {
  CeilingJoistPlaneEnvelope,
  VaultedCeilingVolumeSpec,
} from '../framing/types'
import type { TradeId, Vec2, Vec3 } from '../types'

export type CavityBand =
  | 'under-sill'
  | 'mid-wall'
  | 'top-plate'
  | 'overhead-plenum'
  | 'attic'
  | 'under-slab'
  | 'crawlspace'

export type RoutingPhysicsMode =
  | 'orthogonal'          // Rigid conduit / rectangular & round HVAC ducts
  | 'euclidean-cavity'    // NM-B / MC / PEX in open attic or dry crawlspace
  | 'gravity-slope'       // DWV drains & HVAC condensate (strict monotonic fall)
  | 'non-descending-vent' // IPC 905.5 dry re-vents (floor >= floodRim + 0.1524 m, no inverted-U)

export type CavityVertex = {
  readonly id: number
  readonly pos: Vec3
  readonly band: CavityBand
  readonly wallId?: string
  readonly wallT?: number
  readonly isRiserPier?: boolean
  readonly maxClearY?: number
}

export type CavityEdge = {
  readonly to: number
  readonly lengthM: number
  readonly horizontalLengthM: number
  readonly band: CavityBand
  readonly isWallEdge: boolean
  readonly isVerticalTransition: boolean
  readonly wallId?: string
  readonly baseCostWeight: number
}

export type WallRiserPier = {
  readonly wallId: string
  readonly t: number
  readonly x: number
  readonly z: number
  readonly minSafeY: number
  readonly maxSafeY: number
}

export type CompileCavityGraphOptions = {
  /** Clearance below roof surface in meters. Default: `0.14`. */
  readonly roofClearanceM?: number
  /** Vertical half-extent of the routed run (e.g. half duct height or pipe radius). Default: `0.02`. */
  readonly halfY?: number
  /** Horizontal half-extent of the routed run. Default: `0.02`. */
  readonly halfXZ?: number
  /** Overhead plenum grid spacing inside enclosed footprint (meters). Default: `1.5`. */
  readonly plenumGridStepM?: number
  /** Include under-slab / crawlspace trench layer (ground story). Default: `true`. */
  readonly includeSubFloorLayer?: boolean
  /** Band label assigned to the compiled sub-floor layer (`'under-slab'` or `'crawlspace'`). Default: `'under-slab'`. */
  readonly subFloorBand?: 'under-slab' | 'crawlspace'
  /** Sub-floor trench elevation (meters, negative below finished floor). Default: `-0.35`. */
  readonly subFloorElevationM?: number
  /** Overhead attic elevation (meters above floor). Auto-derived from wallH & roof if omitted. */
  readonly atticElevationM?: number
  /** Flat-roof / lower-story ceiling soffit margin below `levelH`. Default: `0.16` if `levelH >= 2.6` else `0.08`. */
  readonly flatSoffitMarginM?: number
  /** Outdoor room polygons excluded from interior plenum cavities. */
  readonly outdoorPolygons?: readonly (readonly Vec2[])[]
  /** Explicit interior room polygons. */
  readonly interiorPolygons?: readonly (readonly Vec2[])[]
  /** Vaulted ceiling interior volumes excluded from overhead-plenum and attic layers. */
  readonly vaultedCeilings?: readonly VaultedCeilingVolumeSpec[]
  /** Horizontal ceiling-joist deck planes excluded from overhead-plenum and attic horizontal edges/vertices. */
  readonly joistPlanes?: readonly CeilingJoistPlaneEnvelope[]
}

export type LegalCavityGraph = {
  readonly levelId: string | null
  readonly levelHeightM: number
  readonly vertices: readonly CavityVertex[]
  readonly adjacency: readonly (readonly CavityEdge[])[]
  readonly wallRiserPiers: ReadonlyMap<string, readonly WallRiserPier[]>
  readonly bandsPresent: ReadonlySet<CavityBand>
  readonly ceilingPlenumY: number
  readonly atticY: number | null
  readonly subFloorY: number | null
  readonly compiledHalfXZ?: number
  readonly compiledHalfY?: number
  readonly compiledRoofClearanceM?: number
  readonly minBaseWeight?: number
  readonly outdoorPolygons?: readonly (readonly Vec2[])[]
  readonly interiorPolygons?: readonly (readonly Vec2[])[]
  readonly vaultedCeilings?: readonly VaultedCeilingVolumeSpec[]
  readonly joistPlanes?: readonly CeilingJoistPlaneEnvelope[]
}

export type CavityRouteRequest = {
  readonly trade: TradeId
  readonly from: Vec3
  readonly to: Vec3
  readonly halfXZ: number
  readonly halfY: number
  readonly clearanceM: number
  readonly allowedBands: readonly CavityBand[]
  readonly mode: RoutingPhysicsMode
  readonly maxBendDegrees?: number
  readonly minSlopeInPerFt?: number
  readonly minHorizontalElevationM?: number
  readonly roofClearanceM?: number
  readonly preferWallFollowing?: boolean
  readonly lateralStaggerM?: number
  readonly reserveOnCommit?: boolean
  readonly runId?: string
  readonly ignoreObstacleNodeIds?: ReadonlySet<string>
  readonly outdoorPolygons?: readonly (readonly Vec2[])[]
  readonly interiorPolygons?: readonly (readonly Vec2[])[]
  readonly vaultedCeilings?: readonly VaultedCeilingVolumeSpec[]
  readonly joistPlanes?: readonly CeilingJoistPlaneEnvelope[]
}

export type CavityRouteResult = {
  readonly ok: boolean
  readonly path: readonly Vec3[]
  readonly lengthM: number
  readonly horizontalLengthM: number
  readonly bendDegrees: number
  readonly elbowCount: number
  readonly bandsUsed: readonly CavityBand[]
  readonly avoidedObstacleIds: readonly string[]
  readonly clashObstacleIds: readonly string[]
  readonly openingHits: number
  readonly roofViolation: boolean
  readonly outdoorVoidViolation: boolean
  readonly slopeInPerFt?: number
  readonly reservationId?: string
}
