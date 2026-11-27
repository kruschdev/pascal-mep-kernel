/**
 * Layer 2 — Legal-Space-First Routing Graph (`@kruschdev/pascal-mep-kernel/router`).
 *
 * Compiles building anatomy into legal navigable cavities (wall stud bays minus 3D
 * door/window prisms, enclosed overhead plenums clamped below roof surfaces, and
 * under-slab/crawlspace trenches) and solves constrained shortest paths with strict
 * cross-trade occupancy reservation (`INV-MEP-06`, `INV-MEP-07`).
 */

export type {
  CavityBand,
  RoutingPhysicsMode,
  CavityVertex,
  CavityEdge,
  WallRiserPier,
  CompileCavityGraphOptions,
  LegalCavityGraph,
  CavityRouteRequest,
  CavityRouteResult,
} from './types'

export { compileLegalCavityGraph, findLegalWallRiserPier } from './cavity-graph'
export { type RouteInLegalCavitiesParams, routeInLegalCavities } from './shortest-path'
