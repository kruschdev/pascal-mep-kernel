# `@kruschdev/pascal-mep-kernel`

Shared zero-dependency, framework-free TypeScript kernel for Pascal Editor MEP and Structural plugins (`@kruschdev/pascal-plugin-structural`, `@kruschdev/pascal-plugin-plumbing`, `@kruschdev/pascal-plugin-hvac`, and `@kruschdev/pascal-plugin-electrical`).

## Architecture (3 Layers)

1. **Layer 1: Shared Cross-Trade Spatial Anatomy (`@kruschdev/pascal-mep-kernel/anatomy`)**
   - `WeakMap`-memoized `compileBuildingAnatomy(nodes)` so all four trades observe the exact same building geometry:
   - Story and level hierarchy (`resolveNodeLevelId`, `belongsToLevel`, `compareLevelsVertically`, `resolveLevelHeightM`, `isGroundOrLowestWalledLevel`, `isHighestWalledLevelInBuilding`, `findImmediateLowerWalledLevel`) ranking explicit `level` ordinal before `baseElevation`.
   - 7-type canonical roof shell (`flat`, `shed`, `gable`, `hip`, `dutch`, `mansard`, `conical`) with multi-hop parent `roof` transform accumulation, per-segment spatial adoption, and upper-wing seating.
   - Unified wall and opening extraction (both native `door`/`window` nodes and wall-attached `item` openings) with unclamped `rawSillYM` (supporting floor-to-ceiling storefront glass), framed `framedSillYM`, and exact 3D `OrientedPrismY` keepout prisms.
   - Concave building footprint enclosure (`pointInPolygon2D`, planar half-edge bounded faces, 16-ray fallback, NFD-normalized room polygons, footprint clustering).
   - Cross-trade spatial occupancy grid (`TradeOccupancyGrid`, exact rotated OBB beam/column clash detection, `resolveMepRunExtents`, and strict trade-priority ordering `structural < plumbing < hvac < electrical`).

2. **Layer 2: Legal-Space-First Routing Graph (`@kruschdev/pascal-mep-kernel/router`)**
   - `compileLegalCavityGraph` builds navigable cavities by construction: solid wall stud bays minus 3D door/window/header keepout prisms, enclosed overhead plenums and attics clamped beneath roof surfaces, and under-slab/crawlspace trenches.
   - `routeInLegalCavities` solves constrained shortest paths (`orthogonal`, `euclidean-cavity`, `gravity-slope`, and `non-descending-vent`) with `TradeOccupancyGrid` reservation.

3. **Layer 3: Single-Source Declarative Code Rule Engine (`@kruschdev/pascal-mep-kernel/rules`)**
   - Typed `DeclarativeRule` schema and dual-projection evaluator (`filterLegalCandidates` for placement/routing generators and `evaluateDeclarativeRules` for live compliance auditors) guaranteeing placement thresholds are never looser than audit thresholds (`effectivePlacementThreshold` + `validateRuleTable`).

## Verification

```bash
bun run check # tsc --noEmit && bun test && bun run check:purity && bun run build
```

## License

MIT
