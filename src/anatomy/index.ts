/**
 * Layer 1 — Shared Cross-Trade Spatial Anatomy Kernel (`@kruschdev/pascal-mep-kernel/anatomy`).
 *
 * `compileBuildingAnatomy(nodes)` is WeakMap-memoized by `nodes` object reference (`INV-MEP-09`),
 * guaranteeing all 4 trades (Structural, Plumbing, HVAC, Electrical) observe the exact same
 * level hierarchy, 7-type roof shell, 3D door/window opening prisms, concave building footprint,
 * and cross-trade spatial occupancy grid.
 */

import type { OrientedPrismY, SceneNodeLike } from '../types'
import {
  type BaseRoomPolygon,
  type BoundedWallFacesResult,
  type FootprintCluster,
  type FootprintPointOptions,
  type FootprintPrecedence,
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
  STORM_PIPE_HALF_OD_M,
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
  FootprintPrecedence,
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
  STORM_PIPE_HALF_OD_M,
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
  readonly getOpeningPrisms: (
    levelId: string | null,
    opts?: { readonly includeHidden?: boolean; readonly includeUnparented?: boolean },
  ) => readonly TaggedOpeningPrism[]
  readonly getRoofShell: (levelId: string | null, opts?: CompileRoofShellOptions) => LevelRoofShell
  readonly getFootprint: (
    levelId: string | null,
    opts?: { readonly includeHidden?: boolean; readonly includeUnparented?: boolean },
  ) => LevelFootprintModel
  readonly createOccupancyGrid: (
    levelId: string | null,
    opts: ExtractTradeOccupancyOptions,
  ) => TradeOccupancyGrid
}

const anatomyCache = new WeakMap<Readonly<Record<string, SceneNodeLike>>, BuildingAnatomy>()

const MAX_ANATOMY_SUBCACHE_ENTRIES = 128

function normalizeLevelId(levelId: string | null | undefined): string | null {
  return typeof levelId === 'string' && levelId.length > 0 ? levelId : null
}

function setBoundedCache<V>(cache: Map<string, V>, key: string, value: V): void {
  if (!cache.has(key) && cache.size >= MAX_ANATOMY_SUBCACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, value)
}

function encodeLevelCacheKey(levelId: string | null): string {
  return levelId === null ? 'all:' : `lvl:${JSON.stringify(levelId)}`
}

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
  const levelIds = Object.freeze(levels.map((l) => l.id))

  const heightCache = new Map<string, number>()
  const wallCache = new Map<string, readonly CanonicalWall[]>()
  const prismCache = new Map<string, readonly TaggedOpeningPrism[]>()
  const roofCache = new Map<string, LevelRoofShell>()
  const footprintCache = new Map<string, LevelFootprintModel>()

  const getLevelHeightM = (levelId: string | null, opts?: ResolveLevelHeightOptions): number => {
    const normLevelId = normalizeLevelId(levelId)
    const key = `${encodeLevelCacheKey(normLevelId)}|${opts?.minClampM ?? ''}|${opts?.defaultHeightM ?? ''}|${opts?.includeHiddenWalls ? 1 : 0}|${opts?.includeUnparentedWalls ? 1 : 0}`
    let val = heightCache.get(key)
    if (val === undefined) {
      val = resolveLevelHeightM(nodes, normLevelId, opts)
      setBoundedCache(heightCache, key, val)
    }
    return val
  }

  const getWalls = (
    levelId: string | null,
    opts?: ExtractCanonicalWallsOptions,
  ): readonly CanonicalWall[] => {
    const normLevelId = normalizeLevelId(levelId)
    const key = `${encodeLevelCacheKey(normLevelId)}|${opts?.includeHidden ? 1 : 0}|${opts?.includeUnparented ? 1 : 0}|${opts?.minLengthM ?? ''}|${opts?.defaultWallHeightM ?? ''}`
    let val = wallCache.get(key)
    if (!val) {
      const extracted = extractCanonicalWalls(nodes, normLevelId, opts)
      for (const wall of extracted) {
        Object.freeze(wall.openings)
      }
      val = Object.freeze(extracted)
      setBoundedCache(wallCache, key, val)
    }
    return val
  }

  const getOpeningPrisms = (
    levelId: string | null,
    opts?: { readonly includeHidden?: boolean; readonly includeUnparented?: boolean },
  ): readonly TaggedOpeningPrism[] => {
    const normLevelId = normalizeLevelId(levelId)
    const key = `${encodeLevelCacheKey(normLevelId)}|${opts?.includeHidden ? 1 : 0}|${opts?.includeUnparented ? 1 : 0}`
    let val = prismCache.get(key)
    if (!val) {
      const wallOpts =
        opts?.includeHidden || opts?.includeUnparented
          ? { includeHidden: opts.includeHidden, includeUnparented: opts.includeUnparented }
          : undefined
      val = Object.freeze(extractLevelOpeningPrisms(getWalls(normLevelId, wallOpts)))
      setBoundedCache(prismCache, key, val)
    }
    return val
  }

  const getFootprint = (
    levelId: string | null,
    opts?: { readonly includeHidden?: boolean; readonly includeUnparented?: boolean },
  ): LevelFootprintModel => {
    const normLevelId = normalizeLevelId(levelId)
    const key = `${encodeLevelCacheKey(normLevelId)}|${opts?.includeHidden ? 1 : 0}|${opts?.includeUnparented ? 1 : 0}`
    let val = footprintCache.get(key)
    if (!val) {
      const wallOpts =
        opts?.includeHidden || opts?.includeUnparented
          ? { includeHidden: opts.includeHidden, includeUnparented: opts.includeUnparented }
          : undefined
      const fp = compileLevelFootprint(nodes, normLevelId, getWalls(normLevelId, wallOpts), wallOpts)
      Object.freeze(fp.boundedFaces)
      Object.freeze(fp.roomPolygons)
      for (const cluster of fp.clusters) {
        Object.freeze(cluster.slabIds)
        Object.freeze(cluster.wallIds)
      }
      Object.freeze(fp.clusters)
      val = Object.freeze(fp)
      setBoundedCache(footprintCache, key, val)
    }
    return val
  }

  const getRoofShell = (levelId: string | null, opts?: CompileRoofShellOptions): LevelRoofShell => {
    const normLevelId = normalizeLevelId(levelId)
    const includeHidden = opts?.includeHidden ?? false
    const wallH = getLevelHeightM(normLevelId, includeHidden ? { includeHiddenWalls: true } : undefined)
    const wbKey =
      opts?.wallBounds === undefined
        ? 'auto'
        : opts.wallBounds === null
          ? 'null'
          : `${opts.wallBounds.minX},${opts.wallBounds.maxX},${opts.wallBounds.minZ},${opts.wallBounds.maxZ}`
    const key = `${encodeLevelCacheKey(normLevelId)}|${includeHidden ? 1 : 0}|${opts?.clampOverhangToEave ? 1 : 0}|${opts?.footprintPadM ?? ''}|${opts?.fallbackPitchRiseOver12 ?? ''}|${opts?.levelBaseY ?? ''}|${wbKey}`
    let val = roofCache.get(key)
    if (!val) {
      // When `includeHidden` is true and no explicit `wallBounds` were provided, omit `wallBounds`
      // so `compileLevelRoofShell` computes bounds including hidden walls instead of reusing
      // visible-only `getFootprint(levelId).bounds`.
      const resolvedWallBounds =
        opts?.wallBounds !== undefined
          ? opts.wallBounds
          : includeHidden
            ? null
            : (getFootprint(normLevelId).bounds ?? null)
      const shell = compileLevelRoofShell(nodes, normLevelId, wallH, {
        ...opts,
        wallBounds: resolvedWallBounds,
      })
      Object.freeze(shell.segments)
      val = Object.freeze(shell)
      setBoundedCache(roofCache, key, val)
    }
    return val
  }

  const createOccupancyGrid = (
    levelId: string | null,
    opts: ExtractTradeOccupancyOptions,
  ): TradeOccupancyGrid => {
    const obstacles = extractTradeOccupancyObstacles(nodes, normalizeLevelId(levelId), opts)
    return new TradeOccupancyGrid(obstacles)
  }

  const anatomy: BuildingAnatomy = Object.freeze({
    nodes,
    levelIds,
    getLevelHeightM,
    getWalls,
    getOpeningPrisms,
    getRoofShell,
    getFootprint,
    createOccupancyGrid,
  })

  anatomyCache.set(nodes, anatomy)
  return anatomy
}

export type { OrientedPrismY }
