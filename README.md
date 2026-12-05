# `@kruschdev/pascal-mep-kernel`

[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](./LICENSE)
[![npm version](https://img.shields.io/npm/v/@kruschdev/pascal-mep-kernel?color=cb3837)](https://www.npmjs.com/package/@kruschdev/pascal-mep-kernel)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-10b981.svg)](./package.json)
[![Kernel Tests](https://img.shields.io/badge/Tests-224%2F224_Passing-22c55e.svg)](./src/__tests__)
[![Full Suite](https://img.shields.io/badge/Full_Suite-713%2F713_Passing-22c55e.svg)](#6-plugin-pascal-mep-surfaces--catalog-ecosystem)
[![Purity Gate](https://img.shields.io/badge/Purity_Gate-5%2F5_Framework--Free-38bdf8.svg)](./scripts/check-purity.ts)

A zero-dependency, framework-free TypeScript spatial anatomy, legal-cavity routing, and declarative code constraint kernel shared across my [Pascal Editor](https://github.com/pascalorg/editor) Structural, MEP, and Architectural Surfaces plugins.

I built `@kruschdev/pascal-mep-kernel` so Structural (`IRC`), Plumbing (`IPC`), HVAC (`IMC`), Electrical (`NEC`), and Architectural Surfaces (`IRC`/`GA-214`/`IECC`/`TCNA`) all observe the exact same building geometry, route strictly inside legal building cavities, and enforce identical placement and audit thresholds from one single source of truth.

![Aymeric House Finished Architecture vs 4-Trade Coordinated MEP Cutaway](./assets/social-preview.png)

## Aymeric House 4-Trade Cutaway Showcase (Recorded Live in Pascal Editor)

![Live Pascal Editor Cutaway Showcase on Aymeric House: Finished Two-Story Architecture peeling into Framing X-Ray and layering Structural (IRC), Plumbing (IPC), Dual-Wing HVAC (IMC), and Electrical (NEC) to 1,412 coordinated nodes with 0/0/0/0 audit errors](./assets/aymeric-house-4trade-cutaway.gif)

**[Watch 4-Trade Deep-Dive Walkthrough w/ Breaker Box & BOMs (`assets/aymeric-house-4trade-deepdive-x.mp4`)](./assets/aymeric-house-4trade-deepdive-x.mp4)** · **[Cutaway Showcase (`assets/aymeric-house-4trade-cutaway.mp4`)](./assets/aymeric-house-4trade-cutaway.mp4)** · **[Media Kit](./docs/MEDIA-KIT.md)** · **[Deep-Dive Script](./docs/DEEPDIVE-SCRIPT.md)**

On **Aymeric House** (two stories, 21 zones, U-shaped open `Lanai` courtyard with pool, pitched wing roofs, and central flat roof), one coordinated pass produces **1,412 nodes** with **`0 / 0 / 0 / 0` errors**, **zero ducts or electrical cables crossing the courtyard**, and **zero wires cutting any of the 30 door and window openings**.

## 6-Plugin Pascal MEP, Surfaces & Catalog Ecosystem

All six MIT-licensed external plugins coordinate in real-world jobsite priority order (`1 -> 2 -> 3 -> 4 -> 5`) alongside the SolidCraft B-rep Manufacturer SKU Catalog on top of `@kruschdev/pascal-mep-kernel`:

| Priority | Plugin | Standards | Unit Tests | Role in Ecosystem |
|---|---|---|---|---|
| **Core** | [`@kruschdev/pascal-mep-kernel`](https://github.com/kruschdev/pascal-mep-kernel) | 3-Layer Engine | `224 / 224` | Spatial anatomy, legal-cavity router, declarative rule evaluator |
| **#1** | [`@kruschdev/pascal-plugin-structural`](https://github.com/kruschdev/pascal-plugin-structural) | IRC / AWC NDS / AISC | `104 / 104` | Framing skeleton, engineered beams/columns, connectors, fire blocking |
| **#2** | [`@kruschdev/pascal-plugin-plumbing`](https://github.com/kruschdev/pascal-plugin-plumbing) | IPC / UPC / IFGC | `79 / 79` | Gravity-sloped DWV, dry vents, PEX manifolds, fuel gas, dryer vents |
| **#3** | [`@kruschdev/pascal-plugin-hvac`](https://github.com/kruschdev/pascal-plugin-hvac) | IMC / Manual J-D-S / IECC | `95 / 95` | Dual-wing split/mini-split HVAC, trunks, ERV, exhausts, condensate |
| **#4** | [`@kruschdev/pascal-plugin-electrical`](https://github.com/kruschdev/pascal-plugin-electrical) | NEC / NFPA 72 | `135 / 135` | Panels, 3D cover-off interior, circuits, opening-safe & courtyard-safe routing |
| **#5** | [`@kruschdev/pascal-plugin-surfaces`](https://github.com/kruschdev/pascal-plugin-surfaces) | IRC / GA-214 / IECC / TCNA / NWFA / NSI | `57 / 57` | All 15 surface & envelope domains, Pool Surfaces, 44 recipes, 236 SKUs, 60 procedural GLBs + 28 B-rep swatches, 7 3D cutaways |
| **Catalog** | [`@kruschdev/pascal-plugin-catalog`](https://github.com/kruschdev/pascal-plugin-catalog) | CSI MasterFormat / SolidCraft B-Rep | `19 / 19` | 606+ real-world manufacturer B-rep SKUs across 9 trades & 108 brands, + Real SKU registration, 16 Site-Built raw material takeoffs |

## Architecture (3 Layers)

1. **Layer 1: Shared Cross-Trade Spatial Anatomy (`@kruschdev/pascal-mep-kernel/anatomy`)**
   - `WeakMap`-memoized `compileBuildingAnatomy(nodes)` so all four trades observe identical building geometry in O(1) amortized lookups.
   - Story and level hierarchy (`resolveNodeLevelId`, `belongsToLevel`, `compareLevelsVertically`, `resolveLevelHeightM`, `isGroundOrLowestWalledLevel`, `isHighestWalledLevelInBuilding`, `findImmediateLowerWalledLevel`) ranking explicit `level` ordinal before `baseElevation`.
   - 7-type canonical roof shell (`flat`, `shed`, `gable`, `hip`, `dutch`, `mansard`, `conical`) with multi-hop parent `roof` transform accumulation, per-segment spatial adoption, and upper-wing seating.
   - Unified wall and opening extraction (native `door`/`window` nodes plus wall-attached `item` openings) with unclamped `rawSillYM` for floor-to-ceiling storefront glass, framed `framedSillYM`, and exact 3D `OrientedPrismY` keepout prisms.
   - Concave building footprint enclosure (`pointInPolygon2D`, planar half-edge bounded faces, 16-ray fallback, NFD-normalized multilingual room polygons, outdoor courtyard exclusion, and footprint clustering).
   - Cross-trade spatial occupancy grid (`TradeOccupancyGrid`, exact rotated OBB beam/column clash detection, `resolveMepRunExtents`, and strict trade-priority ordering `structural < plumbing < hvac < electrical`).

2. **Layer 2: Legal-Space-First Routing Graph (`@kruschdev/pascal-mep-kernel/router`)**
   - `compileLegalCavityGraph` builds navigable cavities by construction: solid wall stud bays minus 3D door/window/header keepout prisms, enclosed overhead plenums and attics clamped beneath roof surfaces, and under-slab/crawlspace trenches.
   - `routeInLegalCavities` solves constrained shortest paths across `orthogonal`, `euclidean-cavity`, `gravity-slope`, and `non-descending-vent` modes with `TradeOccupancyGrid` reservation and cumulative bend budgets.

3. **Layer 3: Single-Source Declarative Code Rule Engine (`@kruschdev/pascal-mep-kernel/rules`)**
   - Typed `DeclarativeRule` schema and dual-projection evaluator (`filterLegalCandidates` for placement/routing generators and `evaluateDeclarativeRules` for live compliance auditors).
   - Enforces placement-vs-audit soundness (`effectivePlacementThreshold` + `validateRuleTable`) so placement rules are never looser than audit rules.

4. **Layer 4: Unified Multi-Trade BOM (`@kruschdev/pascal-mep-kernel/bom`, `pascal-bom/1.1`)**
   - `createBomLine` and `mergePascalBoms` turn per-trade `PascalBomFragment`s into one CSI MasterFormat / UniFormat II document with scope-aware deduplication (`finish-sku` supersedes `allowance` material), single-pass markup and tax, 4D phasing, and 7-facet rollups.
   - Static JSON Schema (`./bom/schema.json`), zero-dependency validator, CSV / Markdown / IFC4 cost schedule exporters, and a relational catalog projection for PostgreSQL.

### Caller-Injected Parts and Soft Supersession

I built Layer 4 so an external estimate or procurement workflow can own part identity instead of the trade plugins minting their own:

- **Caller part IDs and chosen products.** Pass `injectedParts: CallerInjectedPart[]` to `mergePascalBoms`, or to any trade plugin builder via its trailing `bomOptions` argument. Each caller `partId` is preserved verbatim as `partRef.externalPartId` and `partRef.canonicalPartId`, and the chosen `product` replaces the plugin's default SKU, name, and pricing. Caller-quoted prices are treated as firm and are not rescaled by `regionCostFactor` or `laborRateByTradeUsd`.
- **Strict 1:1 binding.** Every selector must match (`nodeIds`, `sku`, `dedupeKey`, `costScope`, `trade`, `category`, `csiMasterFormat`), blank selectors never match, and each `partId` binds to at most one line unless `allowMultipleMatches: true`.
- **Removed parts are superseded, never deleted.** Pass `previousDocument` (and optionally `supersededAt`). Any part that drops out of the active BOM moves to `supersededLines` with `temporal.status: 'superseded'`, `temporal.validTo`, and `provenance.supersededAt`, plus `supersededByLineId` when a new line took its place.

```ts
import { mergePascalBoms } from '@kruschdev/pascal-mep-kernel/bom'

const rev2 = mergePascalBoms(fragments, {
  previousDocument: rev1,
  injectedParts: [
    {
      partId: 'est-0042',
      match: { sku: 'PLB-WATER-CLOSET-ROUGH-IN-TRIM', costScope: 'rough-in' },
      product: { sku: 'TOTO-MS854114E', name: 'TOTO Ultramax II', unitMaterialUsd: 640 },
    },
  ],
})
```

> All 7 Pascal trade plugins (`catalog`, `plumbing`, `electrical`, `hvac`, `structural`, `surfaces`, and `furnishings`) populate contributing scene `nodeIds` on their BOM lines. When a caller targets a subset of `nodeIds` on an aggregated multi-node takeoff line, the kernel automatically splits out the matched node(s) into a dedicated line and keeps the remaining node(s) on the default takeoff line.

## Installation and Subpath Exports

```bash
npm install @kruschdev/pascal-mep-kernel
# or
bun add @kruschdev/pascal-mep-kernel
```

The published npm tarball (`88 KB`) ships precompiled pure ESM + `.d.ts` with zero runtime dependencies and zero React/JSX, so Next.js, Turbopack, Vite, Bun, and Node hosts can consume it directly without extra `transpilePackages` configuration.

| Subpath | Purpose | Runtime Constraints |
|---|---|---|
| `@kruschdev/pascal-mep-kernel` | Unified barrel re-exporting types, anatomy, router, and rules | Zero deps, zero React/Three/`@pascal-app/*`/`node:*` |
| `@kruschdev/pascal-mep-kernel/types` | Canonical `Vec2`, `Vec3`, `OrientedPrismY`, `SceneNodeLike`, and trade priority types | Pure TypeScript |
| `@kruschdev/pascal-mep-kernel/anatomy` | `compileBuildingAnatomy`, roof shell, openings, concave footprints, `TradeOccupancyGrid` | Pure TypeScript |
| `@kruschdev/pascal-mep-kernel/router` | `compileLegalCavityGraph`, `routeInLegalCavities`, gravity/vent/orthogonal/cavity modes | Pure TypeScript |
| `@kruschdev/pascal-mep-kernel/rules` | `DeclarativeRule` schema, `validateRuleTable`, `filterLegalCandidates`, `evaluateDeclarativeRules` | Pure TypeScript |
| `@kruschdev/pascal-mep-kernel/bom` | `createBomLine`, `mergePascalBoms`, `applyCallerInjectedParts`, `reconcileSupersededParts`, validator, exporters, catalog projection | Pure TypeScript |

## Corpus and Suite Verification

- **Unit Tests**: `239 / 239` kernel tests (`150,899` assertions across `18` test files) and `834 / 834` tests across the 7 trade plugins.
- **Caller-Injected Parts**: verified end-to-end across all 7 trade plugins on 6 fully stamped houses (`41 / 41` matched via per-node `nodeIds`, 1:1 binding & subset-node splitting, zero-change identity when omitted, valid merged documents, and timestamped `"Replaced by ..."` supersession of removed caller parts).
- **Boundary Purity**: `5 / 5` kernel subpaths verified 100% framework-free and zero-dependency (`34 / 34` entry boundary gates across the full stack).
- **Real-World Corpus**: Audited across `246` real public Pascal buildings (`145 / 246` completely `0/0/0/0` clean across all four trades, `PLB 245/246`, `HVC 222/246`, `ELC 198/246`, `STR 167/246`, `0` crashes, `0` NaN geometry outputs).

```bash
bun install
bun run check # tsc --noEmit && bun test src && bun run check:purity && bun run build
```

## License

MIT. Created by Kevin Ruschman ([@kruschdev](https://github.com/kruschdev)).
