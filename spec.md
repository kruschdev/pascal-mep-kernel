# Formal Refactor Specification: 3-Layer Declarative Constraint & Legal-Cavity MEP Kernel (`@kruschdev/pascal-mep-kernel`)

> **Status**: `STATUS: FROZEN (2026-11-26T17:22-08:00)`
> **Date**: `2026-11-26`
> **Baseline Commits (Clean HEADs)**:
> - `pascal-plugin-electrical` (`v0.2.6`): `374afac` (`123/123` tests, `2,079` assertions)
> - `pascal-plugin-hvac` (`v0.1.0`): `d859f62` (`79/79` tests, `1,485` assertions)
> - `pascal-plugin-plumbing` (`v0.1.0`): `3c22ee2` (`66/66` tests, `2,534` assertions)
> - `pascal-plugin-structural` (`v0.1.0`): `5b645b5` (`92/92` tests, `1,346` assertions)
> - **Total Baseline Unit Tests**: `360 / 360` across `61` test files (`7,444` assertions), `20 / 20` entry boundary gates.
> - **Baseline 246-Building Real Pascal Corpus**: `audit_pascal_public_houses.ts` (`0` crashes, `0` NaN, `0` SSRF/scheme leaks; latest logged R4 baseline: `CLEAN 134/246`, `STR 159`, `PLB 240`, `HVC 218`, `ELC 183`; flagship official demo subset `100%` CLEAN).

---

## 1. Motivation & Phase 2 Spec-vs-Source Audit Findings

Auditing all four Pascal plugin repositories (`~30,300` core engine LOC across `autopopulate.ts`, `routing.ts`, `audit.ts`, `openings.ts`, and `building-skeleton.ts`) exposed three structural failure modes that cause recurring cross-trade bugs:

1. **4x Duplicated Spatial Geometry Stack**:
   - **Level Ordering (`baseElevation: 0` trap)**: `pascal-plugin-hvac`, `pascal-plugin-plumbing` (`framing-interop.ts`), and `pascal-plugin-structural` sort stories by `level` ordinal first because Pascal levels carry `baseElevation: 0` by default; `pascal-plugin-electrical` ([`levelElevationOrder`](file:///home/krusch/homelab/projects/pascal-plugin-electrical/src/nec/routing.ts#L157)) and `pascal-plugin-plumbing`'s internal `getLevelElev` inside [`buildPlumbingRoofYAt`](file:///home/krusch/homelab/projects/pascal-plugin-plumbing/src/ipc/routing.ts#L569) sort by `baseElevation` first, collapsing multi-story buildings to `0`.
   - **Roof Shell Math (4 copies + 1 internal audit copy)**: `electrical` and `plumbing` only support `flat`/`shed`/`gable` (no `hip`/`dutch`/`mansard`/`conical`, no `width < depth` swap); `hvac` walks only 1 parent hop instead of a full parent `roof` loop; `structural`'s [`extractLevelRoofSegments`](file:///home/krusch/homelab/projects/pascal-plugin-structural/src/cad/building-skeleton.ts#L845) short-circuits before parent `roof` transforms when `levelId === null`.
   - **Walls & 3D Opening Keepout Prisms**: `plumbing` and `structural` extract native + `type === 'item'` doors/windows but floor-clamp `sillYM` to `0.08 m`; `electrical` ([`extractWallOpeningPrisms`](file:///home/krusch/homelab/projects/pascal-plugin-electrical/src/nec/routing.ts#L1726)) supports `0 m` floor-to-ceiling glass but misses `type === 'item'` openings and `visible === false`; `hvac` has no shared opening extractor.
   - **Concave Footprint & 2D Geometry**: `pointInPolygon2D` is copy-pasted **6 times** across the 4 repos; concave indoor enclosure has **3 incompatible algorithms** (half-edge faces in `electrical`, 8-ray room-first in `hvac`, 16-ray in `structural`).
   - **Cross-Trade Obstacles & Extents**: `Aabb3` has **2 incompatible shapes** (`{ min: Vec3, max: Vec3 }` in `electrical` vs `{ minX, minY, minZ, maxX, maxY, maxZ }` in `hvac`/`plumbing`); `structural:beam` 2D/3D parsing, diagonal subdivision, and pipe/conduit ODs drift across plugins.
2. **Post-Hoc Obstacle Dodging Instead of Legal-Space-First Routing**:
   - `hvac` (`2,447` LOC) and `plumbing` (`1,870` LOC) enumerate hardcoded template offsets in free space; `electrical` (`5,061` LOC) uses a 2D wall graph + Dijkstra with soft `+200` opening penalties followed by 8-iteration greedy detour patching.
3. **Disconnected Generator vs. Auditor Rules**:
   - At least **28 concrete NEC / IMC / IPC / IRC rules** are implemented twice (once imperatively in `autopopulate.ts` / `routing.ts`, once in `audit.ts`), producing verified threshold drift:
     - `NEC 406.9(C)` / `410.10(D)`: `0.925 m` vs `0.914 m`
     - `NEC 404.4(C)`: `0.25 m` vs `0.15 m`
     - `NEC 210.52(C)` stove: `0.15 m` & `[0.65, 1.75]` vs `0.08 m` & `[0.75, 1.65]`
     - `NEC 406.5(E)` sink: `< 0.25 m` & `<= 1.2 m` vs `=== 0` & `<= 1.05 m`
     - `IECC R403.3.1` attic duct R-value: vertex `> levelH - 0.02` vs segment `>= levelH + 0.05`
     - `IMC 307.2.1` condensate slope: `>= 0.125"/ft` vs `< 0.12"/ft`
     - `IFGC 402.4` gas length clamp: `15 ft` vs `10 ft`
     - Generator/auditor blind spots: `IRC R602.6` wet-wall fit on `3"` WC branches, `IRC M1502.4` 35 ft dryer vent cap during routing, `NEC 210.52(A)(2)(1)` floor-to-ceiling glass & 3D opening prisms not yet checked in `audit.ts`.

---

## 2. Core Invariants (MUST / MUST NOT)

- **`INV-MEP-01` (Pure Framework-Free Kernel)**: `@kruschdev/pascal-mep-kernel` MUST have **zero** runtime dependencies and **zero** imports from `react`, `react-dom`, `three`, `@pascal-app/*`, `next`, `zod`, `zustand`, or Node built-ins (`node:*`), preserving all `20 / 20` plugin entry boundary gates (`bun run check:render`).
- **`INV-MEP-02` (100% Public API Backwards Compatibility)**: Every currently exported symbol, type, function signature, and audit report shape from `./nec`, `./imc`, `./ipc`, `./irc`, and `./agent-operations` across all 4 plugins MUST remain backwards-compatible (`electrical`'s tuple `Aabb3`, `NecSceneAuditReport`, `HvacAuditResult`, `PlumbingAuditResult`, `StructuralAuditReport`, and all `33` agent operations).
- **`INV-MEP-03` (Electrical Direct-TS Entry Contract)**: `pascal-plugin-electrical/package.json` MUST preserve direct `./src/*.ts` string exports, zero `prepack`/`prepare`/`postinstall` hooks, and zero static `./ui/*` imports in `src/index.ts`.
- **`INV-MEP-04` (Story Ordering Monotonicity)**: `compareLevelsVertically` and `levelSortOrder` MUST rank explicit `level` ordinal strictly before `elevation` / `baseElevation` / `index` so Pascal's default `baseElevation: 0` never flattens multi-story buildings.
- **`INV-MEP-05` (Single Authoritative Roof Shell)**: All 4 trades MUST evaluate roof clearance from the same 7-type (`flat`, `shed`, `gable`, `hip`, `dutch`, `mansard`, `conical`) canonical roof shell with full multi-hop parent `roof` transform accumulation, per-segment spatial adoption, and `isDirectUpperWingRoof` seating — parameterized ONLY by explicit boolean flags (`includeHidden`, `clampOverhangToEave`).
- **`INV-MEP-06` (Construction-by-Correctness Legal Cavities)**: In Layer 2 routing, wall edges intersecting door/window/header/column 3D prisms, overhead edges crossing outdoor voids, and edges exceeding `roofSurfaceY(x, z) - clearanceM - halfV` MUST be excluded from the navigable graph by construction rather than repaired after the fact.
- **`INV-MEP-07` (Trade-Priority Occupancy Reservation)**: Cross-trade routing MUST enforce strict priority rank `structural (1) < plumbing (2) < hvac (3) < electrical (4)` via a shared `TradeOccupancyGrid` using exact OBB (`OrientedPrismY`) / swept-segment collision math; higher-priority committed runs MUST be reserved before lower-priority runs route.
- **`INV-MEP-08` (Single-Source Declarative Rule Parity)**: Every migrated code rule MUST be defined once as a typed `DeclarativeRule` record where `placementLimit` is derived from `auditLimit` plus an optional non-negative `placementMarginM >= 0` (`placementLimit` can NEVER be looser than `auditLimit`). Both placement/routing filters and post-hoc auditors MUST read the exact same rule table.
- **`INV-MEP-09` (Deterministic & Memoized Performance)**: `compileBuildingAnatomy(nodes)` MUST be `WeakMap`-memoized by `nodes` object reference and deterministic (no `Math.random()`, no wall-clock dependence, zero NaN outputs). Full 4-plugin unit test suite MUST run in `< 12 s`.
- **`INV-MEP-10` (Zero Corpus & Test Regression Gate)**: Every wave MUST pass `360+` unit tests (`100%`), `20 / 20` boundary gates, `tsc --noEmit`, `bun run build`, and the `246`-building real Pascal corpus with `0` crashes, `0` NaN, `0` SSRF/scheme leaks, `100%` flagship demo CLEAN, and per-trade CLEAN counts `>=` baseline.
- **`INV-MEP-11` (Local-Only Commits & GitHub Identity)**: Every Git commit MUST be authored as `kruschdev <kruschdev@users.noreply.github.com>` and kept strictly local (NO `git push` or `gh pr create` without explicit user approval).

---

## 3. Package Layout & Interface Contracts (`@kruschdev/pascal-mep-kernel`)

New standalone MIT package at `/home/krusch/homelab/projects/pascal-mep-kernel`:

```text
projects/pascal-mep-kernel/
├── package.json                 # "@kruschdev/pascal-mep-kernel" v0.1.0, MIT, zero deps
├── tsconfig.json                # strict, noUncheckedIndexedAccess, ES2022, Bundler
├── tsconfig.build.json          # declaration + emitDeclarationOnly -> dist/
├── scripts/
│   ├── build-dist.ts            # Bun.build (ESM) + tsc declarations
│   └── check-purity.ts          # Boundary gate: zero react/three/@pascal-app/next/node:*
└── src/
    ├── index.ts                 # Re-exports all 3 layers
    ├── types.ts                 # Vec2, Vec3, Aabb3, TupleAabb3, OrientedPrismY, SceneNodeLike, TradeId
    ├── anatomy/
    │   ├── index.ts             # compileBuildingAnatomy (WeakMap-memoized)
    │   ├── levels.ts            # Level hierarchy, resolveNodeLevelId, compareLevelsVertically, resolveLevelHeightM
    │   ├── roof.ts              # 7-type canonical roof shell, per-segment adoption, roofSurfaceY
    │   ├── openings.ts          # Wall segments + native/item doors & windows + 3D WallOpeningPrism
    │   ├── footprint.ts         # pointInPolygon2D, half-edge faces + 16-ray enclosure, rooms, clusters
    │   └── occupancy.ts         # Unified TradeOccupancyGrid, exact OBB clash, resolveMepRunExtents
    ├── router/
    │   ├── index.ts             # Public Layer 2 router exports
    │   ├── types.ts             # Shared Layer 2 cavity graph & route request/result contracts
    │   ├── cavity-graph.ts      # compileLegalCavityGraph (stud bays, overhead plenums, under-slab trenches)
    │   └── shortest-path.ts     # Constrained A*/Dijkstra (orthogonal, euclidean, gravity-slope, non-descending-vent)
    ├── rules/
    │   ├── index.ts             # Public Layer 3 declarative rule engine exports
    │   ├── schema.ts            # DeclarativeRule, RuleViolation, CandidateEvaluationResult (alias: CandidateCheckResult)
    │   └── evaluator.ts         # evaluatePlacementCandidate, filterLegalCandidates, evaluateDeclarativeRules, validateRuleTable
    └── __tests__/
        ├── anatomy-levels.test.ts
        ├── anatomy-roof.test.ts
        ├── anatomy-openings-footprint.test.ts
        ├── anatomy-occupancy.test.ts
        ├── router-cavity-graph.test.ts
        ├── router-shortest-path.test.ts
        ├── rules-evaluator.test.ts
        └── audit-fix-rules.test.ts
```

### 3.1 Layer 1 Contracts (`src/types.ts` & `src/anatomy/*`)

```ts
export type Vec2 = readonly [number, number]
export type Vec3 = readonly [number, number, number]
export type TradeId = 'structural' | 'plumbing' | 'hvac' | 'electrical'
export type TradePriorityRank = 1 | 2 | 3 | 4

export const TRADE_PRIORITY_RANK: Readonly<Record<TradeId, TradePriorityRank>> = {
  structural: 1,
  plumbing: 2,
  hvac: 3,
  electrical: 4,
}

/** Flat canonical 3D AABB (zero tuple allocations; adapters convert to/from electrical TupleAabb3). */
export type Aabb3 = {
  readonly minX: number
  readonly minY: number
  readonly minZ: number
  readonly maxX: number
  readonly maxY: number
  readonly maxZ: number
}

export type TupleAabb3 = { readonly min: Vec3; readonly max: Vec3 }

export type OrientedPrismY = {
  readonly centerX: number
  readonly centerZ: number
  readonly cos: number
  readonly sin: number
  readonly lxMin: number
  readonly lxMax: number
  readonly lzMin: number
  readonly lzMax: number
  readonly yMin: number
  readonly yMax: number
  readonly aabb: Aabb3
}

export type CanonicalWallOpening = {
  readonly id: string
  readonly wallId: string
  readonly kind: 'door' | 'window'
  readonly uCenterM: number
  readonly startU: number
  readonly endU: number
  readonly widthM: number
  readonly heightM: number
  readonly rawSillYM: number      // Unclamped (>= 0) for NEC 210.52(A)(2)(1) floor-to-ceiling glass
  readonly framedSillYM: number   // Math.max(0.08, rawSillYM) for IRC cripple-stud framing
  readonly headYM: number
  readonly centerX: number
  readonly centerZ: number
  readonly prism: OrientedPrismY  // Exact 3D wall-local keepout prism
}

export type CanonicalWall = {
  readonly id: string
  readonly levelId: string | null
  readonly start: Vec2
  readonly end: Vec2
  readonly lengthM: number
  readonly ux: number
  readonly uz: number
  readonly nx: number             // Left unit normal (-uz, ux)
  readonly nz: number
  readonly heightM: number
  readonly thicknessM: number
  readonly visible: boolean
  readonly openings: readonly CanonicalWallOpening[]
}

export type LevelRoofShell = {
  readonly levelId: string | null
  readonly segments: readonly CanonicalRoofSegment[]
  readonly hasRoofAbove: boolean
  readonly isFlatRoof: boolean
  readonly maxRidgeY: number
  readonly roofSurfaceY: (x: number, z: number) => number | null
  readonly minRoofYOverAabb: (minX: number, maxX: number, minZ: number, maxZ: number) => number | null
  readonly isPathClearOfRoof: (path: readonly Vec3[], halfV: number, clearanceM: number) => boolean
  readonly safeGableCorridorHalfWidth: (y: number, clearanceM: number) => number | null
}

export type LevelFootprintModel = {
  readonly levelId: string | null
  readonly boundedFaces: readonly (readonly Vec2[])[]
  readonly boundedFacesComplete: boolean
  readonly roomPolygons: readonly BaseRoomPolygon[]
  readonly clusters: readonly FootprintCluster[]
  readonly bounds: XzBounds2D | null
  readonly isPointInside: (
    px: number,
    pz: number,
    opts?: { precedence?: 'wall-first' | 'room-first'; wallToleranceM?: number; outdoorPolygons?: readonly (readonly Vec2[])[]; interiorPolygons?: readonly (readonly Vec2[])[] },
  ) => boolean
  readonly isSegmentInside: (
    a: Vec3,
    b: Vec3,
    opts?: { precedence?: 'wall-first' | 'room-first'; wallToleranceM?: number; skipExteriorEndpointMarginM?: number; outdoorPolygons?: readonly (readonly Vec2[])[]; interiorPolygons?: readonly (readonly Vec2[])[] },
  ) => boolean
  readonly clampPointInset: (px: number, pz: number, insetM?: number) => Vec2
}

export type BuildingAnatomy = {
  readonly nodes: Readonly<Record<string, SceneNodeLike>>
  readonly levelIds: readonly string[]
  readonly getLevelHeightM: (levelId: string | null, opts?: { minClampM?: number }) => number
  readonly getWalls: (levelId: string | null, opts?: { includeHidden?: boolean; includeUnparented?: boolean }) => readonly CanonicalWall[]
  readonly getOpeningPrisms: (levelId: string | null) => readonly OrientedPrismY[]
  readonly getRoofShell: (levelId: string | null, opts?: { includeHidden?: boolean; clampOverhangToEave?: boolean }) => LevelRoofShell
  readonly getFootprint: (levelId: string | null) => LevelFootprintModel
  readonly createOccupancyGrid: (levelId: string | null, opts?: { forTrade: TradeId }) => TradeOccupancyGrid
}
```

### 3.2 Layer 2 Contracts (`src/router/*`)

```ts
export type CavityBand =
  | 'under-sill'
  | 'mid-wall'
  | 'top-plate'
  | 'overhead-plenum'
  | 'attic'
  | 'under-slab'
  | 'crawlspace'

export type RoutingPhysicsMode =
  | 'orthogonal'           // Rigid conduit / rectangular & round ducts
  | 'euclidean-cavity'     // NM-B / MC / PEX in open attic or dry crawlspace
  | 'gravity-slope'        // DWV drains & HVAC condensate (strict monotonic fall)
  | 'non-descending-vent'  // IPC 905.5 dry re-vents (floor >= floodRim + 0.1524m, zero inverted-U traps)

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
```

### 3.3 Layer 3 Contracts (`src/rules/*`)

```ts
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

export type DeclarativeRule<TParams extends Record<string, unknown> = Record<string, unknown>> = {
  readonly id: string
  readonly trade: TradeId
  readonly codeRef: string
  readonly severity: 'error' | 'warning' | 'info'
  readonly category: string
  readonly title: string
  readonly suggestedFix: string
  readonly kind: DeclarativeRuleKind
  readonly params: TParams
  readonly placementMarginM?: number // Non-negative cushion used ONLY during candidate placement
}

export type CandidateEvaluationResult = {
  readonly legal: boolean
  readonly violations: readonly RuleViolation[]
}

/** Alias preserving spec §3 naming parity (`CON-K23-03`). */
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
```

---

## 4. Phased Execution Plan & Disjoint Module Partitioning

This refactor is partitioned into **3 strictly gated waves**. Each wave follows Phase 3A (Disjoint Subagent Fan-Out) -> Phase 3B (Orchestrator Choke-Point Wiring) -> Phase 4 (Tests + 246-Building Corpus + 3-Family Referee Gate).

### Wave 1 — Shared Cross-Trade Spatial Kernel (`@kruschdev/pascal-mep-kernel` Layer 1 + All 4 Plugins)

**Phase 3A-1 (Kernel Layer 1 — 4 Disjoint Subagents)**:
- **Subagent K1**: `projects/pascal-mep-kernel/src/types.ts` + `src/anatomy/levels.ts` + `src/__tests__/anatomy-levels-roof.test.ts` (levels section)
- **Subagent K2**: `projects/pascal-mep-kernel/src/anatomy/roof.ts` + `src/__tests__/anatomy-roof.test.ts`
- **Subagent K3**: `projects/pascal-mep-kernel/src/anatomy/openings.ts` + `src/anatomy/footprint.ts` + `src/__tests__/anatomy-openings-footprint.test.ts`
- **Subagent K4**: `projects/pascal-mep-kernel/src/anatomy/occupancy.ts` + `src/__tests__/anatomy-occupancy.test.ts`
- **Orchestrator Choke Point**: `projects/pascal-mep-kernel/{package.json,tsconfig.json,tsconfig.build.json,scripts/*,src/anatomy/index.ts,src/index.ts}`. Verify `bun test`, `tsc --noEmit`, `check-purity.ts`, and `bun run build`.

**Phase 3A-2 (4-Plugin Spatial Adoption — 4 Disjoint Subagents, 1 Repo Each)**:
- **Subagent P-STR**: `pascal-plugin-structural/src/irc/{tables,openings,audit}.ts` + `src/cad/building-skeleton.ts` — delegate level ordering, opening extraction, footprint enclosure/clustering, 7-type roof shell, and `resolveMepRunExtents` to `@kruschdev/pascal-mep-kernel`.
- **Subagent P-PLB**: `pascal-plugin-plumbing/src/ipc/{framing-interop,routing,audit}.ts` — delegate level hierarchy, wall/opening extraction, roof shell (upgrading to all 7 roof types + fixing `baseElevation: 0`), `pointInPolygon2D`, and obstacle AABBs/OBBs to `@kruschdev/pascal-mep-kernel`.
- **Subagent P-HVC**: `pascal-plugin-hvac/src/imc/{framing-interop,routing,audit}.ts` — delegate level hierarchy, wall segments, multi-hop roof shell, footprint enclosure, `pointInPolygon2D`, and obstacle extraction to `@kruschdev/pascal-mep-kernel`.
- **Subagent P-ELC**: `pascal-plugin-electrical/src/nec/{routing,audit,autopopulate}.ts` — delegate level ordering (fixing `baseElevation: 0`), 7-type roof shell, wall + 3D opening prisms (gaining `type === 'item'` support while keeping `rawSillYM = 0`), footprint enclosure, `pointInPolygon2D`, `OrientedPrismY`, and obstacle extraction to `@kruschdev/pascal-mep-kernel` (via `toTupleAabb3` adapter).
- **Orchestrator Choke Point**: Wire `package.json` dependency in all 4 plugins (`"@kruschdev/pascal-mep-kernel": "file:../pascal-mep-kernel"`), run `bun install`, verify `bun run check` (`360/360+` tests + `20/20` boundary gates + `dist/`), and run the **246-building corpus regression gate**.

### Wave 2 — Legal-Space-First Routing Graph (`@kruschdev/pascal-mep-kernel` Layer 2 + MEP Routers)

**Phase 3A-3 (Kernel Layer 2 — 2 Disjoint Subagents)**:
- **Subagent R1**: `projects/pascal-mep-kernel/src/router/cavity-graph.ts` + `src/__tests__/router-cavity-graph.test.ts` (solid wall stud bays minus 3D opening prisms, king-stud riser piers, enclosed overhead plenums clamped to `roofSurfaceY`, under-slab/crawlspace trenches).
- **Subagent R2**: `projects/pascal-mep-kernel/src/router/shortest-path.ts` + `src/__tests__/router-shortest-path.test.ts` (constrained A\*/Dijkstra with bend-angle accounting, gravity-slope monotonic fall, non-descending vent floor, and `TradeOccupancyGrid` reservation).
- **Orchestrator Choke Point**: `src/router/index.ts`, `src/index.ts`, kernel build & purity checks.

**Phase 3A-4 (MEP Router Adoption — 3 Disjoint Subagents)**:
- **Subagent M-ELC**: `pascal-plugin-electrical/src/nec/routing.ts` — route wall-guided, overhead-plenum, and cavity-euclidean paths through `compileLegalCavityGraph` + `routeInLegalCavities`, eliminating duplicated wall-network & greedy opening-bypass patches.
- **Subagent M-HVC**: `pascal-plugin-hvac/src/imc/routing.ts` — replace ad-hoc concave corridor spine sweeps & roof-clamping loops in `routeHvacDuctRun` + `routeCondensateDrain` with legal cavity routing (`orthogonal` & `gravity-slope`) + Zone-1-to-Zone-2 `TradeOccupancyGrid` reservation.
- **Subagent M-PLB**: `pascal-plugin-plumbing/src/ipc/routing.ts` — replace procedural `routeDwvDrainRun`, `routeVentRun`, and `routePressurizedPipeRun` detour sweeps with legal cavity routing (`gravity-slope`, `non-descending-vent`, `orthogonal`/`euclidean-cavity`).
- **Orchestrator Gate**: Run full `bun run check` across all 4 plugins + **246-building corpus gate** (verifying zero regressions and improved CLEAN rates).

### Wave 3 — Single-Source Declarative Code Rule Engine (`@kruschdev/pascal-mep-kernel` Layer 3 + All 4 Plugins)

**Phase 3A-5 (Kernel Layer 3 — 2 Disjoint Subagents)**:
- **Subagent D1**: `projects/pascal-mep-kernel/src/rules/schema.ts` + `src/rules/evaluator.ts` + `src/__tests__/rules-evaluator.test.ts` (`evaluatePlacementCandidate`, `filterLegalCandidates`, `evaluateDeclarativeRules` with guaranteed `placementMarginM >= 0`).
- **Orchestrator Choke Point**: `src/rules/index.ts`, `src/index.ts`, kernel build & purity checks.

**Phase 3A-6 (Trade Declarative Rule Tables — 4 Disjoint Subagents)**:
- **Subagent T-ELC**: Create `pascal-plugin-electrical/src/nec/rules.ts` (`NEC_DECLARATIVE_RULES`) covering `NEC 110.26(A)/(E)`, `240.24(A)/(D)/(E)/(F)`, `312.2`, `406.9(C)`, `404.4(C)`, `410.10(D)`, `210.52(C)`, `406.5(E)`, `410.16(C)`, `210.52(A)(2)(1)`, `358.26`, `334.12`, `300.22(C)`; wire both `autopopulate.ts` and `audit.ts` to read it.
- **Subagent T-HVC**: Create `pascal-plugin-hvac/src/imc/rules.ts` (`IMC_DECLARATIVE_RULES`) covering `IMC 601.5`, `IECC R403.3.1`, `IMC 307.2.1/307.2.3`, `NEC 440.14`, `IMC 505.4`, condenser entry-door `2.4 m` / window `1.2 m` / sibling `1.5 m` clearances; wire both `autopopulate.ts` and `audit.ts` to read it.
- **Subagent T-PLB**: Create `pascal-plugin-plumbing/src/ipc/rules.ts` (`IPC_DECLARATIVE_RULES`) covering `IPC 704.1`, `905.5`, `903.1`, `708.1`, `IRC R602.6` wet-wall fit (fixing WC branch blind spot!), `IFGC 402.4/408.4/409.5`, `IRC M1502.4` 35 ft rigid-aluminum dryer vent (wiring into routing too!), `IPC 608.15.4.2/1002.1/504.6/504.7/607.3`; wire both `autopopulate.ts` and `audit.ts` to read it.
- **Subagent T-STR**: Create `pascal-plugin-structural/src/irc/rules.ts` (`IRC_DECLARATIVE_RULES`) covering `IRC R802.11` / `WFCM` wind/seismic uplift thresholds, `IRC R602.10` hold-down qualification, `IRC R403.1` spread footing minimums, and `IRC R502.6` bearing tolerances; wire `autopopulate.ts`, `load-path.ts`, and `audit.ts` to read it.

---

## 5. Error Conditions, Fallbacks & Edge Cases

1. **Empty or Synthetic Test Scenes (No Level Nodes / Unparented Walls)**:
   - `resolveNodeLevelId` preserves string `parentId` when the referenced `level` node is absent (`hvac`/`plb`/`str` test compatibility); `belongsToLevel` supports `{ includeUnparented: true }` for flat `elc` unit tests.
2. **Incomplete Wall Loops (Open-Plan / Unclosed Exterior Walls)**:
   - `LevelFootprintModel` uses planar half-edge faces when `coveredWallLen / totalWallLen >= 0.72`; otherwise falls back cleanly to 16-ray wall enclosure + tight wall AABB so open pavilions and partial test scenes never false-reject valid interior points.
3. **Over-Constrained Endpoints (Device Placed Inside a Beam or Opening)**:
   - `routeInLegalCavities` NEVER crashes, loops infinitely, or returns `NaN`; it computes irreducible endpoint clashes, routes cleanly from the nearest legal port outside the irreducible blocker, and surfaces exact `clashObstacleIds` / `openingHits` in `CavityRouteResult`.
4. **Steep / Multi-Segment / Hip / Mansard / Flat Roofs & Upper-Story Wings**:
   - Under `hasRoofAbove === false` or `isFlatRoof === true`, overhead plenum edges are strictly clamped to `levelH - flatSoffitMarginM` (`0.16 m` for `levelH >= 2.6 m`, `0.08 m` otherwise).
   - Under pitched/hip/conical roofs, `compileLegalCavityGraph` trims overhead vertices/edges against `roofSurfaceY(x, z) - clearanceM - halfV` so ducts, AHUs, vents, and cables cannot poke through hip corners or eaves by construction.
5. **Gravity-Slope Unroutable Drops**:
   - If a requested `gravity-slope` run cannot satisfy `minSlopeInPerFt` without an obstacle clash, the solver relaxes soft lateral detour penalties first, then reports `ok: false` with exact `slopeInPerFt` and `clashObstacleIds` — NEVER silently inserting an uphill segment.

---

## 6. Phase 4 Dual-Zero-Finding Convergence Gate

Before declaring any wave (or the full refactor) complete:
1. **Kernel Verification**: `cd projects/pascal-mep-kernel && bun run check-types && bun test && bun run check:purity && bun run build`.
2. **All 4 Plugin Suites**: `bun run check` (`tsc --noEmit`, `bun test src`, `bun run check:render` `5/5`, `bun run build`) in `electrical`, `hvac`, `plumbing`, and `structural` (`>= 360` tests passing, `20 / 20` boundary gates).
3. **246-Building Real Pascal Corpus Gate**: Run `audit_pascal_public_houses.ts` across all 246 real uploaded Pascal scenes verifying `0` crashes, `0` NaN, `0` SSRF/scheme leaks, `100%` flagship demo CLEAN, and `>=` baseline CLEAN count on every single trade.
4. **3-Family Referee Audit (`runThreeFamilyRefereeAudit`)**: Run concurrent 3-family audits (`qwen3-coder-30b-moe:latest` on `kruschserv:18080` + `gemini-3.8-flash` + OpenRouter `deepseek/deepseek-v3.2`) against this frozen `spec.md` until **`isConverged: true`, `consecutiveZeroPasses >= 2`, `hasContagion: false`**.
5. **Pre-Commit Invariant Audit**: Run `krusch_context_nudge({ trigger: "pre_commit", code: "<unified_diff>" })` and persist convergence receipt via `krusch_context_remember`.
6. **Strictly Local Commits**: Commit each repo locally under `kruschdev <kruschdev@users.noreply.github.com>` and stop for explicit user review before any `git push` or npm publish.
