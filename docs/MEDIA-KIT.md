# Media Kit and Launch Package (`@kruschdev/pascal-mep-kernel` + 4-Trade Pascal MEP Suite)

Ready-to-share narrated cutaway video, looping GIF preview, OpenGraph hero banner, full live-editor screenshot gallery, and launch copy for [`@kruschdev/pascal-mep-kernel`](https://github.com/kruschdev/pascal-mep-kernel) and all four coordinated MIT Pascal Editor MEP plugins.

## Included Visual Assets

| Asset | Resolution / Format | Best Use |
|---|---|---|
| [`assets/social-preview.png`](../assets/social-preview.png) | `1280 x 640` PNG (`614 KB`) | GitHub Social Preview, OpenGraph card, X / LinkedIn banner |
| [`assets/aymeric-house-4trade-cutaway.mp4`](../assets/aymeric-house-4trade-cutaway.mp4) | `1280 x 720` H.264 MP4 (`98.9s`, `9.8 MB`, narrated 48 kHz AAC + `+faststart`) | X native video, LinkedIn, Pascal GitHub Discussions, YouTube |
| [`assets/aymeric-house-4trade-cutaway.gif`](../assets/aymeric-house-4trade-cutaway.gif) | `640px` palette-optimized GIF (`2.0 MB`) | README inline preview, Discord, Slack, Reddit |
| [`assets/screenshots/`](../assets/screenshots) | `1600 x 900` PNGs (`11` shots) | Full Aymeric House layer-by-layer progression (Finished Exterior, 2-Story & Main-Floor Structural, Plumbing, Dual-Wing HVAC, Electrical, Full Cutaway) plus Wawa House and commercial Dental Office visual checks |
| [`docs/WALKTHROUGH-SCRIPT.md`](./WALKTHROUGH-SCRIPT.md) | Markdown Beat Sheet | Chapter timestamps and studio narration transcript |
| [`scripts/add-voiceover.sh`](../scripts/add-voiceover.sh) | Bash (`gemini-api tts` + `ffmpeg`) | One-command Gemini 3.8 Flash TTS synthesis and broadcast-normalized AAC muxing |

## Project Facts (Quick Reference)

- **Kernel Package**: `@kruschdev/pascal-mep-kernel` (MIT, zero runtime dependencies, strict `5/5` zero-dep purity gate)
- **Coordinated Plugin Suite (MIT, Pascal Editor Plugin API v1, zero upstream core changes)**:
  - Priority #1: `@kruschdev/pascal-plugin-structural` (IRC / AWC NDS framing, beams, columns, connectors, fireblocking, Framing X-Ray)
  - Priority #2: `@kruschdev/pascal-plugin-plumbing` (IPC DWV, hot/cold PEX, IFGC gas, water heaters, manifolds)
  - Priority #3: `@kruschdev/pascal-plugin-hvac` (IMC / ACCA Manual J-D-S, Dual-Wing & Mini-Split zoning, ERV, IECC insulation)
  - Priority #4: `@kruschdev/pascal-plugin-electrical` (NEC Article 220 load calcs, 1P/3P panel schedules, 3D opening exclusion prisms, live wired panel cutaway)
- **3-Layer Construction-by-Correctness Architecture**:
  - **Layer 1 (Spatial Anatomy)**: Shared `compileBuildingAnatomy`, unified roof shells, exact rotated 3D opening prisms, concave footprints, and `TradeOccupancyGrid` across all four trades.
  - **Layer 2 (Legal-Cavity Router)**: Shortest-path routing in priority order (`Plumbing -> HVAC -> Electrical`) strictly along legal stud bays, overhead plenums, attics, and under-slab/crawlspace trenches.
  - **Layer 3 (Declarative Code Rules)**: Single-source IRC, IPC, IMC, and NEC rule tables read identically by both generators and auditors (zero placement/audit drift).
- **Verification**: `582 / 582` unit tests (`144,155` assertions, `0` failures), `25 / 25` purity and entry-boundary gates, audited across `246` real public Pascal buildings (`145 / 246` completely `0/0/0/0` clean across all four trades, `PLB 245/246`, `HVC 222/246`, `ELC 198/246`, `STR 167/246`, `0` crashes, `0` NaN, `0` scheme leaks), and `0 / 0 / 0 / 0` errors on Aymeric House (`1,412` coordinated nodes).

## Ready-to-Post Copy

### Pascal GitHub Discussions (`pascalorg/editor` -> `Show and tell`)

**Category**: `Show and tell` (`https://github.com/pascalorg/editor/discussions/categories/show-and-tell`)

**Title**: `MIT 4-Trade MEP Stack + Shared Spatial Kernel (@kruschdev/pascal-mep-kernel) Live Cutaway on Aymeric House`

**Attachments to drag-and-drop into the GitHub Discussion editor**:
1. `assets/aymeric-house-4trade-cutaway.mp4`
2. `assets/social-preview.png`

**Body**:

I refactored my four MIT-licensed Pascal Editor MEP plugins (Structural, Plumbing, HVAC, and Electrical) onto a single shared zero-dependency spatial, legal-cavity, and declarative code kernel (`@kruschdev/pascal-mep-kernel`) and filmed a full finished-building-to-cutaway walkthrough on Aymeric House so you can inspect every trade layer inside a familiar two-story courtyard home.

Earlier, each plugin carried its own roof-surface math, wall-opening extraction, concave footprint checks, and disconnected placement-vs-audit rules. Moving to a three-layer architecture removed over 2,300 lines of duplicated geometry and stopped rule drift between placement and audit:

- **Layer 1 (Spatial Anatomy)**: Every trade reads the exact same compiled building anatomy (roof shells, rotated 3D door/window opening prisms, concave footprints, and a shared `TradeOccupancyGrid`).
- **Layer 2 (Legal-Cavity Routing)**: Plumbing, HVAC, and Electrical route in trade-priority order (`Structural #1 -> Plumbing #2 -> HVAC #3 -> Electrical #4`) through legal stud bays, plenums, attics, and under-slab/crawlspace trenches while reserving occupied paths as each trade commits.
- **Layer 3 (Single-Source Declarative Code Rules)**: Compact typed IRC, IPC, IMC, and NEC rule tables drive both auto-population and post-hoc compliance auditing from the same thresholds.

On **Aymeric House** (two stories, 21 zones, U-shaped courtyard with pool and central flat roof), one pass stamps 1,412 coordinated nodes with `0` Structural errors, `0` Plumbing errors, `0` HVAC errors (automatic West 4-Ton + East 2-Ton dual-wing split with zero courtyard ducts), and `0` Electrical errors (zero wires crossing the open Lanai courtyard or any of the 30 door and window openings).

Across the 246 real public Pascal buildings I use as a regression corpus, the refactored stack hits `582/582` unit tests (`144,155` assertions), `25/25` framework/boundary purity gates, `0` crashes, `0` NaN geometry outputs, and `145/246` buildings completely `0/0/0/0` clean across all four trades (`13/17` official Pascal scenes clean, with `17/17` Plumbing and `17/17` Electrical zero-error).

> Drafting and engineering aid, not stamped engineering. Always verify structural sizing, mechanical loads, plumbing layouts, electrical calculations, and local AHJ amendments with a licensed engineer or inspector before construction.

**Repositories (MIT)**:
- Kernel: `https://github.com/kruschdev/pascal-mep-kernel`
- Structural: `https://github.com/kruschdev/pascal-plugin-structural`
- Plumbing: `https://github.com/kruschdev/pascal-plugin-plumbing`
- HVAC: `https://github.com/kruschdev/pascal-plugin-hvac`
- Electrical: `https://github.com/kruschdev/pascal-plugin-electrical`

### X / Twitter Launch Post

Attach `assets/aymeric-house-4trade-cutaway.mp4`:

I took Aymeric's two-story courtyard house in Pascal Editor, peeled away the stucco and roof shingles into Framing X-Ray, and layered all four building trades inside it: Structural (IRC), Plumbing (IPC), Dual-Wing HVAC (IMC), and Electrical (NEC).

Under the hood, I extracted a single zero-dependency spatial and declarative constraint kernel (`@kruschdev/pascal-mep-kernel`) so every trade shares the exact same roof planes, 3D window and door opening prisms, concave footprints, and legal routing cavities. On Aymeric House that gives 1,412 coordinated nodes with zero errors across all four trades, zero ducts or cables spanning the courtyard, and zero wires cutting glass.

Everything is MIT open source, tested with 582 unit tests and audited across 246 real public Pascal buildings with zero crashes.

### Pascal Discord (`https://discord.gg/XRKsDcpqgS`)

Attach `assets/aymeric-house-4trade-cutaway.mp4` or `assets/aymeric-house-4trade-cutaway.gif`:

Hey everyone! I just finished refactoring all four of my MIT Pascal MEP plugins (Structural, Plumbing, HVAC, Electrical) onto a shared zero-dependency spatial and legal-cavity kernel (`@kruschdev/pascal-mep-kernel`) and recorded a cutaway walkthrough on Aymeric House showing the full finished building peeling open layer by layer.

All four trades coordinate in priority order (`Structural -> Plumbing -> HVAC -> Electrical`) with zero errors on Aymeric House (1,412 nodes, automatic West 4-Ton + East 2-Ton dual-wing HVAC, zero ducts or wires crossing the courtyard) and `0` crashes across 246 real public Pascal buildings (`582/582` unit tests). Would love feedback if anyone wants to try the cutaway or stress-test it on a multi-story house!

### OSArch Community (`https://community.osarch.org`)

**Title**: `Open-Source MIT Spatial & Legal-Cavity MEP Kernel (@kruschdev/pascal-mep-kernel) Coordinating Structural, Plumbing, HVAC & Electrical in Pascal Editor`

**Body**:

I open-sourced `@kruschdev/pascal-mep-kernel`, a zero-dependency TypeScript geometry, legal-cavity routing, and declarative code-rule kernel built for browser-first 3D AECO workflows in Pascal Editor.

Instead of letting each MEP plugin duplicate roof-surface math, wall-opening cutouts, and separate generator-vs-auditor rule checks, the kernel compiles a building into three shared layers:

- **Spatial Anatomy**: Exact rotated 3D door and window opening prisms, multi-segment roof shells, concave enclosed footprints, and a shared `TradeOccupancyGrid` with swept segment reservations.
- **Legal-Cavity Routing Graph**: Compiles stud bays, overhead plenums, attics, and under-slab/crawlspace trenches into a constrained shortest-path graph (supporting orthogonal wall chases, gravity drain slope, non-descending vents, cumulative bend caps, and priority trade reservation).
- **Single-Source Declarative Rules**: Typed IRC, IPC, IMC, and NEC constraint records evaluated identically at placement time and during post-hoc compliance audit so generator and auditor thresholds cannot diverge.

The attached video runs the full four-trade pipeline live on Aymeric House (a two-story courtyard house in Pascal Editor), cutting away from the finished exterior into Framing X-Ray and layering Structural, Plumbing, Dual-Wing HVAC, and Electrical to 1,412 coordinated nodes with zero audit errors. Across 246 real public Pascal buildings, the suite runs with zero crashes, zero NaN geometry, and 582 passing deterministic unit tests.
