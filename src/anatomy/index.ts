/**
 * Layer 1 — Shared Cross-Trade Spatial Anatomy Kernel (`@kruschdev/pascal-mep-kernel/anatomy`).
 *
 * `compileBuildingAnatomy(nodes)` is WeakMap-memoized by `nodes` object reference (`INV-MEP-09`),
 * guaranteeing all 4 trades (Structural, Plumbing, HVAC, Electrical) observe the exact same
 * level hierarchy, 7-type roof shell, 3D door/window opening prisms, concave building footprint,
 * and cross-trade spatial occupancy grid.
 */

import type { OrientedPrismY, SceneNodeLike, TradeId } from '../types'
import {
  type BaseRoomPolygon,
  type BoundedWallFacesResult,
  type FootprintCluster,
  type FootprintPointOptions,
  type FootprintSegmentOptions,
  type LevelBounds,
  type LevelFootprintModel,
  clipSegmentToPolygon2D,
  clusterLevelFootprints,
  compileLevelFootprint,
  computeLevelBounds,
  distancePointToSegment2D,
  extractBaseRoomPolygons,
  extractBoundedWallFaces,
  isOutdoorOrUnwalledSlab,
  isPointEnclosedByWalls,
  pointInPolygon2D,
  polygonArea2D,
  polygonAreaAndCentroid,
  polygonBounds2D,
} from './footprint'
import {
  type BelongsToLevelOptions,
  type LowerWalledLevelsSummary,
  type ResolveLevelHeightOptions,
  type ResolveLevelOptions,
  areLevelsInSameBuilding,
  belongsToLevel,
  compareLevelsVertically,
  findImmediateLowerWalledLevel,
  getLowerWalledLevelIds,
  isBasementLevel,
  isGroundOrLowestWalledLevel,
  isHighestWalledLevelInBuilding,
  levelHasWalls,
  levelSortOrder,
  resolveLevelBuildingId,
  resolveLevelHeightM,
  resolveLowerWalledLevelsSummary,
  resolveNodeLevelId,
  resolveWallHeightM,
} from './levels'
import {
  type DetectPathClashesParams,
  ELECTRICAL_CONDUIT_HALF_OD_M,
  type ElectricalDedicatedSpacePrisms,
  type EquipmentPrismObstacle,
  type ExtractTradeOccupancyOptions,
  type MepRunExtents,
  type OccupancyKind,
  type OccupancyObstacle,
  PLUMBING_PIPE_HALF_OD_M,
  type PathClashRecord,
  type ReserveBoxParams,
  type ReserveRunParams,
  type SegmentClashParams,
  TradeOccupancyGrid,
  extractBeamPrism,
  extractColumnPrism,
  extractEquipmentPrisms,
  extractTradeOccupancyObstacles,
  getElectricalDedicatedSpacePrisms,
  getHvacEquipmentAabb,
  getHvacEquipmentPrism,
  getHvacPlenumAabb,
  getHvacPlenumPrism,
  getPlumbingEquipmentAabb,
  getPlumbingEquipmentPrism,
  getPlumbingFixtureAabb,
  getPlumbingFixturePrism,
  parseNominalInches,
  resolveMepRunExtents,
} from './occupancy'
import {
  type CanonicalWall,
  type CanonicalWallOpening,
  type ClassifyOpeningOptions,
  type ExtractCanonicalWallsOptions,
  type ExtractWallOpeningsOptions,
  type NearestWallProjection,
  type TaggedOpeningPrism,
  classifyOpeningKind,
  countPathOpeningPrismHits,
  extractCanonicalWallOpenings,
  extractCanonicalWalls,
  extractLevelOpeningPrisms,
  findNearestWallToPoint,
} from './openings'
import {
  type CanonicalRoofSegment,
  type CompileRoofShellOptions,
  type LevelRoofShell,
  type RoofSegmentKind,
  compileLevelRoofShell,
  evaluateRoofSegmentSurfaceY,
  extractCanonicalRoofSegments,
  shouldAdoptRoofSegmentOntoLevel,
  shouldAdoptWallLessRoofLevel,
} from './roof'

export type {
  BelongsToLevelOptions,
  LowerWalledLevelsSummary,
  ResolveLevelHeightOptions,
  ResolveLevelOptions,
  RoofSegmentKind,
  CanonicalRoofSegment,
  CompileRoofShellOptions,
  LevelRoofShell,
  CanonicalWallOpening,
  CanonicalWall,
  TaggedOpeningPrism,
  NearestWallProjection,
  ClassifyOpeningOptions,
  ExtractWallOpeningsOptions,
  ExtractCanonicalWallsOptions,
  BaseRoomPolygon,
  FootprintCluster,
  LevelBounds,
  BoundedWallFacesResult,
  FootprintPointOptions,
  FootprintSegmentOptions,
  LevelFootprintModel,
  MepRunExtents,
  OccupancyKind,
  OccupancyObstacle,
  PathClashRecord,
  ExtractTradeOccupancyOptions,
  ElectricalDedicatedSpacePrisms,
  EquipmentPrismObstacle,
  ReserveRunParams,
  ReserveBoxParams,
  SegmentClashParams,
  DetectPathClashesParams,
}

export {
  resolveNodeLevelId,
  belongsToLevel,
  resolveLevelBuildingId,
  areLevelsInSameBuilding,
  levelSortOrder,
  compareLevelsVertically,
  isBasementLevel,
  levelHasWalls,
  resolveWallHeightM,
  resolveLevelHeightM,
  getLowerWalledLevelIds,
  resolveLowerWalledLevelsSummary,
  isGroundOrLowestWalledLevel,
  isHighestWalledLevelInBuilding,
  findImmediateLowerWalledLevel,
  shouldAdoptWallLessRoofLevel,
  shouldAdoptRoofSegmentOntoLevel,
  evaluateRoofSegmentSurfaceY,
  extractCanonicalRoofSegments,
  compileLevelRoofShell,
  classifyOpeningKind,
  extractCanonicalWallOpenings,
  extractCanonicalWalls,
  extractLevelOpeningPrisms,
  countPathOpeningPrismHits,
  findNearestWallToPoint,
  pointInPolygon2D,
  polygonArea2D,
  polygonAreaAndCentroid,
  polygonBounds2D,
  distancePointToSegment2D,
  clipSegmentToPolygon2D,
  extractBoundedWallFaces,
  isPointEnclosedByWalls,
  extractBaseRoomPolygons,
  clusterLevelFootprints,
  computeLevelBounds,
  isOutdoorOrUnwalledSlab,
  compileLevelFootprint,
  PLUMBING_PIPE_HALF_OD_M,
  ELECTRICAL_CONDUIT_HALF_OD_M,
  parseNominalInches,
  resolveMepRunExtents,
  extractBeamPrism,
  extractColumnPrism,
  getHvacEquipmentPrism,
  getHvacEquipmentAabb,
  getHvacPlenumPrism,
  getHvacPlenumAabb,
  getPlumbingFixturePrism,
  getPlumbingFixtureAabb,
  getPlumbingEquipmentPrism,
  getPlumbingEquipmentAabb,
  getElectricalDedicatedSpacePrisms,
  extractEquipmentPrisms,
  extractTradeOccupancyObstacles,
  TradeOccupancyGrid,
}

export type BuildingAnatomy = {
  readonly nodes: Readonly<Record<string, SceneNodeLike>>
  readonly levelIds: readonly string[]
  readonly getLevelHeightM: (levelId: string | null, opts?: ResolveLevelHeightOptions) => number
  readonly getWalls: (levelId: string | null, opts?: ExtractCanonicalWallsOptions) => readonly CanonicalWall[]
  readonly getOpeningPrisms: (levelId: string | null) => readonly TaggedOpeningPrism[]
  readonly getRoofShell: (levelId: string | null, opts?: CompileRoofShellOptions) => LevelRoofShell
  readonly getFootprint: (levelId: string | null) => LevelFootprintModel
  readonly createOccupancyGrid: (
    levelId: string | null,
    opts: { readonly forTrade: TradeId } & Omit<ExtractTradeOccupancyOptions, 'forTrade'>,
  ) => TradeOccupancyGrid
}

const anatomyCache = new WeakMap<Readonly<Record<string, SceneNodeLike>>, BuildingAnatomy>()

/**
 * Compile (or retrieve WeakMap-cached) authoritative `BuildingAnatomy` for a Pascal scene graph.
 */
export function compileBuildingAnatomy(
  nodes: Readonly<Record<string, SceneNodeLike>>,
): BuildingAnatomy {
  const existing = anatomyCache.get(nodes)
  if (existing) return existing

  const levels = Object.values(nodes)
    .filter((n) => n.type === 'level')
    .sort(compareLevelsVertically)
  const levelIds = levels.map((l) => l.id)

  const heightCache = new Map<string, number>()
  const wallCache = new Map<string, readonly CanonicalWall[]>()
  const prismCache = new Map<string, readonly TaggedOpeningPrism[]>()
  const roofCache = new Map<string, LevelRoofShell>()
  const footprintCache = new Map<string, LevelFootprintModel>()

  const getLevelHeightM = (levelId: string | null, opts?: ResolveLevelHeightOptions): number => {
    const key = `${levelId ?? '__all__'}|${opts?.minClampM ?? ''}|${opts?.defaultHeightM ?? ''}|${opts?.includeHiddenWalls ? 1 : 0}|${opts?.includeUnparentedWalls ? 1 : 0}`
    let val = heightCache.get(key)
    if (val === undefined) {
      val = resolveLevelHeightM(nodes, levelId, opts)
      heightCache.set(key, val)
    }
    return val
  }

  const getWalls = (
    levelId: string | null,
    opts?: ExtractCanonicalWallsOptions,
  ): readonly CanonicalWall[] => {
    const key = `${levelId ?? '__all__'}|${opts?.includeHidden ? 1 : 0}|${opts?.includeUnparented ? 1 : 0}|${opts?.minLengthM ?? ''}|${opts?.defaultWallHeightM ?? ''}`
    let val = wallCache.get(key)
    if (!val) {
      val = extractCanonicalWalls(nodes, levelId, opts)
      wallCache.set(key, val)
    }
    return val
  }

  const getOpeningPrisms = (levelId: string | null): readonly TaggedOpeningPrism[] => {
    const key = levelId ?? '__all__'
    let val = prismCache.get(key)
    if (!val) {
      val = extractLevelOpeningPrisms(getWalls(levelId))
      prismCache.set(key, val)
    }
    return val
  }

  const getRoofShell = (levelId: string | null, opts?: CompileRoofShellOptions): LevelRoofShell => {
    const wallH = getLevelHeightM(levelId)
    const key = `${levelId ?? '__all__'}|${opts?.includeHidden ? 1 : 0}|${opts?.clampOverhangToEave === false ? 0 : 1}|${opts?.footprintPadM ?? ''}|${opts?.fallbackPitchRiseOver12 ?? ''}|${opts?.levelBaseY ?? ''}|${opts?.wallBounds ? `${opts.wallBounds.minX},${opts.wallBounds.maxX},${opts.wallBounds.minZ},${opts.wallBounds.maxZ}` : ''}`
    let val = roofCache.get(key)
    if (!val) {
      const fp = opts?.wallBounds ? null : getFootprint(levelId)
      val = compileLevelRoofShell(nodes, levelId, wallH, {
        ...opts,
        wallBounds: opts?.wallBounds ?? fp?.bounds ?? null,
      })
      roofCache.set(key, val)
    }
    return val
  }

  const getFootprint = (levelId: string | null): LevelFootprintModel => {
    const key = levelId ?? '__all__'
    let val = footprintCache.get(key)
    if (!val) {
      val = compileLevelFootprint(nodes, levelId, getWalls(levelId))
      footprintCache.set(key, val)
    }
    return val
  }

  const createOccupancyGrid = (
    levelId: string | null,
    opts: { readonly forTrade: TradeId } & Omit<ExtractTradeOccupancyOptions, 'forTrade'>,
  ): TradeOccupancyGrid => {
    const obstacles = extractTradeOccupancyObstacles(nodes, levelId, opts)
    return new TradeOccupancyGrid(obstacles)
  }

  const anatomy: BuildingAnatomy = {
    nodes,
    levelIds,
    getLevelHeightM,
    getWalls,
    getOpeningPrisms,
    getRoofShell,
    getFootprint,
    createOccupancyGrid,
  }

  anatomyCache.set(nodes, anatomy)
  return anatomy
}

export type { OrientedPrismY }
