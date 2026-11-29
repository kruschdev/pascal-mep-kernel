# Audit Fix Tasks — `@kruschdev/pascal-mep-kernel`

> Created: 2026-11-28 | Completed: 2026-11-28 | Phase 1–4 `/audit-fix` Complete (`INV-MEP-01..11`)

## 🔴 Bugs (must fix)
- [x] `BUG-PMK-01`: Make `compareLevelsVertically` strictly transitive (total-order tuple comparison preserving `INV-MEP-04` `level` priority) — `src/anatomy/levels.ts:158-190`
- [x] `BUG-PMK-02`: Reject inverted eroded boxes (`min > max`) in `segmentIntersectsAabb3` and normalize `(cos, sin)` in `createOrientedPrismY` — `src/types.ts:172-265`
- [x] `BUG-PMK-03`: Forward `includeHidden` into `buildRoofAdoptionContext` (and optional `{ includeHidden }` on adoption helpers) — `src/anatomy/roof.ts:232-291, 398-438, 598`
- [x] `BUG-PMK-04`: Bound `syntheticGableY` along the ridge axis of `fallbackBounds` so outside queries return `baseEaveY` — `src/anatomy/roof.ts:826-837`
- [x] `BUG-PMK-05`: Fix `isSegmentInside` with `skipExteriorEndpointMarginM > 0` so fully-exterior short segments (`< 0.25 m` or `<= 2 * skipMargin`) are not blindly approved — `src/anatomy/footprint.ts:1300-1325`
- [x] `BUG-PMK-06`: Remove `+ 1e-18` denominator bias in `pointInPolygon2D` and sanitize `slab.polygon` finite vertices in `isOutdoorOrUnwalledSlab` — `src/anatomy/footprint.ts:170, 1019-1035`
- [x] `BUG-PMK-07`: Fix opening extractor edge cases: swap `nominalWidthM` clamp order, preserve `0 <= rawPosY <= 0.02` storefront glass items, clamp `headYM <= wallHeightM`, and fix `_` word-boundary regexes — `src/anatomy/openings.ts:114-115, 229, 280-296`
- [x] `BUG-PMK-08`: Fix single-segment flat-roof fast-path in `compileLegalCavityGraph` so `singleSegCol[iz] = 1` in the `else` branch only fires when `segments.length === 0` — `src/router/cavity-graph.ts:873`
- [x] `BUG-PMK-09`: Allow Pass 2 degraded `directShortcut` when `!isHardClean` (with `evalPenalty`) and charge Pass 2 `bendExcessPen` incrementally instead of double-charging per hop — `src/router/shortest-path.ts:1088-1102, 1184-1190, 1245-1251`
- [x] `BUG-PMK-10`: Guard `maxBendDegrees` and forward per-endpoint exterior footprint margin (`startExterior`/`endExterior`) in `shapeEuclideanCavity` — `src/router/shortest-path.ts:1501-1565, 2013-2040`
- [x] `BUG-PMK-11`: Fail closed on non-finite `candidate.pos[1]` instead of fabricating `y = 0` in Layer 3 rules — `src/rules/evaluator.ts:113-116, 164-195, 215-242, 299-360, 376-435`

## 🟠 Optimizations / Edge Cases (should fix)
- [x] `OPT-PMK-01`: `resolveLevelHeightM` Framing X-Ray fallback (use hidden walls when neither visible walls nor `level.height` exist, before `defaultHeightM`) + deterministic max `level.height` when `levelId == null` — `src/anatomy/levels.ts:334-396`
- [x] `OPT-PMK-02`: Align `VERTEX_MERGE_EPS = JUNCTION_SNAP` (`0.25 m`) in `extractBoundedWallFaces` so snapped T-junctions merge cleanly — `src/anatomy/footprint.ts:336, 407`
- [x] `OPT-PMK-03`: Unify `isSegmentInside` sample cap (`Math.min(1024, ...)`) across both `skipMargin > 0` and `skipMargin === 0` branches — `src/anatomy/footprint.ts:1309, 1331`
- [x] `OPT-PMK-04`: Subdivide steeply sloped 3D segments (`|dy| > 0.15 m && horizLen > 0.2 m`) in `pushPathObstacles` / `reserveRun`, canonicalize decimal nominal inches in `normalizeNominalInchKey`, and add symmetric `end3D` fallback in `extractBeamPrism` — `src/anatomy/occupancy.ts:72-108, 360-400, 456-485, 1103-1135, 1381-1415`
- [x] `OPT-PMK-05`: Fix `MAX_STATIONS_PER_WALL` tail truncation (preserve endpoints/junctions evenly), conservatively merge `maxClearY`/`isRiserPier` on shared corner vertices, and decompose orthogonal inter-layer transitions cleanly (with `horizDist > 0.002` plumb guard from Phase 4 re-audit) — `src/router/cavity-graph.ts:246-270, 534-548, 1211-1365`
- [x] `OPT-PMK-06`: Split pitched A* direction buckets by XZ quadrant (`DIR_BUCKETS = 19`), honor `maxBendDegrees` in `evaluateSpliceBatch` early-break, and lower `minWeightScale` floor to `1e-6` — `src/router/shortest-path.ts:66, 197-215, 576-700, 1915`
- [x] `OPT-PMK-07`: Fix `evaluateWindSeismicThreshold` message attribution (`windTriggered ? mph : SDC`), trim `rule.id` in `validateRuleTable` duplicate check, and preserve signed finite `roofMarginM` contract (`INV-MEP-02`, `IRC_ROOF_FRAMING_ENVELOPE_RULE`) — `src/rules/evaluator.ts:902-950, 1210-1216, 1311-1320`
- [x] `OPT-PMK-08`: WeakMap-cache `LevelHierarchyIndex` in `levels.ts`, preserve room AABBs in `isPointInside`, and add fast segment-vs-AABB broadphase reject in `TradeOccupancyGrid.segmentClashes` — `src/anatomy/levels.ts:212-285`, `src/anatomy/footprint.ts:1158-1200`, `src/anatomy/occupancy.ts:1476-1515`

## 🟡 Consistency (nice to fix)
- [x] `CON-PMK-01`: Share `MIN_PATH_SEGMENT_LEN_M = 1e-4` between `countPathBendDegrees` and `countPathElbows` — `src/types.ts:375-415`
- [x] `CON-PMK-02`: Read `node.nominalSize ?? node.diameter` for `pipe-fitting`/`pipe-trap` and `node.tradeSize ?? node.nominalSize ?? node.diameter` for conduit labels — `src/anatomy/occupancy.ts:1017, 1282`
- [x] `CON-PMK-03`: Set sub-floor `maxClearY <= 0` (not `levelH`) and update Layer 3 docstring for `'under-slab' | 'crawlspace'` — `src/router/cavity-graph.ts:19, 939, 1066, 1105`
- [x] `CON-PMK-04`: Compute `minElev` in `clusterLevelFootprintsFromNodes` fallback branch instead of hardcoding `0` — `src/anatomy/footprint.ts:897-925`
- [x] `CON-PMK-05`: Forward optional `{ includeHidden, includeUnparented }` in `BuildingAnatomy.getOpeningPrisms` and `getFootprint` — `src/anatomy/index.ts:210-226, 283-320`
- [x] `CON-PMK-06`: Make `RuleTableValidationResult.errors` `readonly string[]`, include `infoCount` in `evaluateDeclarativeRules` summary, and use `path.relative` + `fs.realpathSync` in `scripts/check-purity.ts` — `src/rules/schema.ts:276-279`, `src/rules/evaluator.ts:1098-1108`, `scripts/check-purity.ts:11, 42-46`

## 🔍 Phase 4 Clean-Eyes Re-Audit Polish
- [x] `P4-PMK-01`: Guard `connectToNearestInLayer` orthogonal decomposition with `horizDist > 0.002` so near-plumb (`< 0.5 mm`) offsets never produce a zero-length `round3` horizontal leg — `src/router/cavity-graph.ts:1241-1260`
- [x] `P4-PMK-02`: Split `startExterior` / `endExterior` in `shapeEuclideanCavity` so an exterior start never leaks `skipExteriorEndpointMarginM` onto an interior waypoint shortcutting to an interior goal — `src/router/shortest-path.ts:1501-1565, 2013-2040`

---

## Round 3 Clean-Eyes Audit (`2026-11-29`)

### 🔴 Bugs (11)
- [x] `R3-BUG-01`: Scope `skipExteriorEndpointMarginM` strictly to terminal polyline endpoints in `pathCrossesOutdoorVoid` and enforce exact boundary sampling & `< 0.25 m` stub margin in `isSegmentInside` — `src/anatomy/footprint.ts`
- [x] `R3-BUG-02`: Reject grazing exterior segments in `clipSegmentToPolygon2D` unless strictly interior or both sub-interval endpoints lie within boundary tolerance — `src/anatomy/footprint.ts`
- [x] `R3-BUG-03`: Enforce `minHorizontalElevationM` in `finalizeRouteResult` across all routing modes (not only `non-descending-vent`) — `src/router/shortest-path.ts`
- [x] `R3-BUG-04`: Reject `'non-descending-vent'` routes with `from[1] > to[1] + UPHILL_TOL_M` or segments exceeding `tieInY` (IPC 905.2) in `finalizeRouteResult` — `src/router/shortest-path.ts`
- [x] `R3-BUG-05`: Retain best `hardClean` splice per distinct entry/exit direction bucket in `evaluateSpliceBatch` & `runConstrainedAStar` — `src/router/shortest-path.ts`
- [x] `R3-BUG-06`: Forward `hasExteriorEndpoint` to `directShortcut` in `routeInLegalCavities` instead of hardcoding `false` — `src/router/shortest-path.ts`
- [x] `R3-BUG-07`: Clamp `subFloorElevationM` strictly below floor clearance (`<= -Math.max(halfY, 0.05)`) in `compileLegalCavityGraph` — `src/router/cavity-graph.ts`
- [x] `R3-BUG-08`: Handle `dy <= 1e-3` orthogonally inside `connectToNearestInLayer` (`preferOrthogonal`) instead of emitting skewed 2D diagonals tagged `isVerticalTransition: true` — `src/router/cavity-graph.ts`
- [x] `R3-BUG-09`: Make `compareLevelsVertically` overflow-free and precision-safe for large finite floats (`|v| >= 1e9`) — `src/anatomy/levels.ts`
- [x] `R3-BUG-10`: Derive `aabb` from `params.prism.aabb` when `params.prism` is provided in `TradeOccupancyGrid.reserveBox` — `src/anatomy/occupancy.ts`
- [x] `R3-BUG-11`: Check `visited.has(pid)` and `parent.type === 'level'` before matching `levelId` in `belongsToLevel` (preserving dangling `parentId` matching) — `src/anatomy/levels.ts`

### 🟠 Edge Cases & Soundness Hardening (4)
- [x] `R3-OPT-01`: Cap `minBaseWeight` at `<= 1.0` in `routeInLegalCavities` so A* heuristic remains strictly admissible against goal splices — `src/router/shortest-path.ts`
- [x] `R3-OPT-02`: Guard non-finite inputs & inverted bounds in `segmentIntersectsAabb3`, `createOrientedPrismY`, `clampPointInset`, and `findLegalWallRiserPier` — `src/types.ts`, `src/anatomy/footprint.ts`, `src/router/cavity-graph.ts`
- [x] `R3-OPT-03`: Fail closed on explicitly provided non-finite (`NaN`/`±Infinity`) candidate measurements across all Layer 3 rule evaluators — `src/rules/evaluator.ts`
- [x] `R3-OPT-04`: Clamp `framedSillYM <= headYM` in `extractCanonicalWallOpenings` for short curb walls (`< 0.08 m`) — `src/anatomy/openings.ts`

### 🟡 Consistency & Parity (2)
- [x] `R3-CON-01`: Add Framing X-Ray hidden-wall height fallback (`maxHiddenWallHeightByLevel`) to `resolveLowerWalledLevelsSummary` — `src/anatomy/levels.ts`
- [x] `R3-CON-02`: Deduplicate consecutive equal rounded vertices after `roundVec3` in `routeInLegalCavities` — `src/router/shortest-path.ts`

---

## Round 4 Clean-Eyes Audit (`2026-11-29`)

### 🔴 Bugs (5)
- [x] `R4-BUG-01`: Cap `isPathClearOfRoof` sample steps (`<= 1024`) and reject non-finite `segLen / PATH_SAMPLE_STEP_M` to eliminate infinite-loop / CPU-hang hazard — `src/anatomy/roof.ts`
- [x] `R4-BUG-02`: Clamp `minLengthM >= 1e-4` (with finite fallback `0.1`) in `extractCanonicalWalls` and align `extractCanonicalWallOpeningsFromCandidates` threshold to `0.05 m` — `src/anatomy/openings.ts`
- [x] `R4-BUG-03`: Filter and enforce opening keepout prisms on horizontal cavity layers (`overhead-plenum`, `attic`) in `buildHorizontalLayer` (`INV-MEP-06`) — `src/router/cavity-graph.ts`
- [x] `R4-BUG-04`: Gate `'overhead-plenum'` emission on `ceilingPlenumY > 0.1` so subterranean overhead-plenum layers are never created — `src/router/cavity-graph.ts`
- [x] `R4-BUG-05`: Scope exterior-endpoint footprint margins asymmetrically (`startExterior` / `endExterior` strictly at terminal endpoints) across `footprint.ts`, `evaluatePolyline`, `applyLateralStagger`, `shapeGravitySlope`, `shapeNonDescendingVent`, and `finalizeRouteResult` — `src/anatomy/footprint.ts`, `src/router/shortest-path.ts`

### 🟠 Edge Cases (2)
- [x] `R4-OPT-01`: Align `shapeNonDescendingVent` vertical riser threshold (`hDist <= 0.01`) with `checkSegmentPhysicsOk` and `finalizeRouteResult` — `src/router/shortest-path.ts`
- [x] `R4-OPT-02`: Add `Number.isFinite` guards to `distancePointToSegment2D`, `pointInPolygon2D`, `polygonArea2D`, and `polygonAreaAndCentroid` — `src/anatomy/footprint.ts`

### 🟡 Consistency (1)
- [x] `R4-CON-01`: Scale wall-local perpendicular limit to `Math.max(0.45, thicknessM / 2 + 0.25)` in `extractCanonicalWallOpeningsFromCandidates` — `src/anatomy/openings.ts`

### 🔍 Round 4 Phase 4 Clean-Eyes Re-Audit Polish
- [x] `P4-R4-01`: Restrict `shapeNonDescendingVent`'s `<= 0.01 m` vertical riser branch to genuinely rising segments (`raw[1] - curY > 1e-3`) so consecutive flat micro-steps cannot compact into `> 0.01 m` horizontal runs below `minHorizontalElevationM` — `src/router/shortest-path.ts`
- [x] `P4-R4-02`: Reject polygons with any non-finite vertex in `polygonAreaAndCentroid` (`{ areaSqM: 0, centroid: [0, 0] }`) instead of filtering vertices, matching `polygonArea2D` and `pointInPolygon2D` — `src/anatomy/footprint.ts`

---

## Round 5 Clean-Eyes Convergence Audit (`2026-11-29`)

### 🔴 Bugs (4)
- [x] `R5-BUG-01`: Guard finite inputs and project all near-segment (`<= 1e-4 m`) polygon vertices onto `ts` in `clipSegmentToPolygon2D` so slightly tilted grazing segments cannot bridge concave outdoor voids — `src/anatomy/footprint.ts`
- [x] `R5-BUG-02`: Guard malformed/null elements and coerce numeric coordinates in `polygonBounds2D` — `src/anatomy/footprint.ts`
- [x] `R5-BUG-03`: Enable `checkOpenings = true` on `attic -> overhead-plenum` inter-layer transitions in `compileLegalCavityGraph` — `src/router/cavity-graph.ts`
- [x] `R5-BUG-04`: Align `buildDisconnectedFallbackPath` vertical/terminal thresholds to `1e-4` so fallback paths always terminate accurately on `to` — `src/router/shortest-path.ts`

### 🟠 Edge Cases (1)
- [x] `R5-OPT-01`: Add `(!baseEval.physicsHardOk || testEval.physicsHardOk)` guard in `applyLateralStagger` — `src/router/shortest-path.ts`
