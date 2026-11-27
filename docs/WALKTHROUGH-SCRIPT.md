# Walkthrough Script: Aymeric House Full Building to 4-Trade MEP Cutaway

Timed ~58-second showcase beat sheet and studio narration text for `@kruschdev/pascal-mep-kernel` and the four coordinated MIT Pascal Editor MEP plugins (`Structural`, `Plumbing`, `HVAC`, `Electrical`), filmed live inside Pascal Editor on **Aymeric House** (`project_0hrQfgRZo4uiNZSo`).

## Chapter Beat Sheet

| Time | Chapter | Live Visual |
|---|---|---|
| `0:00 - 0:03` | Intro Card | `@kruschdev/pascal-mep-kernel` + 4 MIT MEP Plugins: Aymeric House Cutaway |
| `0:03 - 0:11` | 1. Finished Architecture | Full two-story Aymeric House with solid stucco walls, roofs, pool, and courtyard in a live 3D orbit |
| `0:11 - 0:19` | 2. Cutaway & Layer 1: Structural (IRC) | Horizontal cutaway wipe strips roofs and finishes into Framing X-Ray, revealing beams, columns, headers, flat-roof joists, and firestops (`0` errors) |
| `0:19 - 0:26` | 3. Layer 2: Plumbing (IPC) | Color-coded hot and cold PEX, sloped DWV drains, vents, water heater, and manifolds fade in strictly beneath structural girders (`0` errors) |
| `0:26 - 0:34` | 4. Layer 3: Dual-Wing HVAC (IMC) | Split West 4-Ton and East 2-Ton air handlers, supply and return trunks tucked under the 2.5 meter flat-roof joists, ERV fresh air, and grounded exterior condensers (`0` errors) |
| `0:34 - 0:42` | 5. Layer 4: Electrical (NEC) | Panels (`MDP-1`, `SP-2`), 195 devices, Smoke/CO alarms, and color-coded circuits weave around all higher-priority trades, the open Lanai courtyard, and all 30 door and window prisms (`0` glass cuts, `0` errors) |
| `0:42 - 0:54` | 6. Interior Floor Slice & Full Cutaway Orbit | Live slice down to Main Floor to inspect interior rough-in up close, then lift back to Floor 2 for a sweeping 3D orbit of all 1,412 coordinated nodes |
| `0:54 - 1:00` | 7. Kernel Architecture & Corpus Proof | Three-layer declarative kernel summary: `582/582` unit tests, `145/246` real public Pascal buildings `0/0/0/0` clean, `0` crashes, MIT open source |

## Narration Text (`gemini-3.8-flash-tts`, voice `Charon`)

```text
This is Aymeric House inside Pascal Editor, starting with the finished two-story architecture: solid stucco walls, pitched roofs, central courtyard, and pool.

Now I cut away the roofs and exterior finishes to reveal the coordinated four-trade MEP stack I built on top of my open-source Pascal MEP Kernel.

Layer one is Structural under the IRC: seventy engineered beams and headers, twenty-two columns, raised-heel roof framing, and flat-roof joists across the central wing, holding Priority One right of way with zero errors.

Layer two adds Plumbing under the IPC: hot and cold PEX, sloped gravity drains, vents, manifolds, and water heating routed strictly inside legal cavities below every structural girder.

Layer three brings in Dual-Wing HVAC under the IMC: a split four-ton West air handler and two-ton East air handler with supply and return trunks tucked cleanly beneath the ceiling joists, grounded exterior condensers, and zero ducts crossing the courtyard.

Layer four finishes with Electrical under the NEC: main and sub panels, over two hundred devices, and color-coded circuits routing automatically around structural framing, plumbing, ductwork, and every single window and door opening with zero glass cuts.

Slicing down to the main floor shows every pipe, duct, and circuit sitting cleanly inside the real rooms, before lifting back to the full two-story cutaway with fourteen hundred coordinated nodes and zero audit errors across all four trades.

All four MIT plugins share one zero-dependency spatial kernel, verified with five hundred eighty-one unit tests and audited across two hundred forty-six real public Pascal buildings with zero crashes.
```
