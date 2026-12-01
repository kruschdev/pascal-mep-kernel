// @ts-nocheck
/**
 * Renders the Aymeric House 4-Trade Deep-Dive X Launch Video (1280x720 H.264 24fps + studio AAC voiceover).
 *
 * Every chapter cut is locked to exact silence-detected cues from `scratch/deepdive_vo.wav` (127.33s):
 *  - 0:00.0 - 0:05.2: Live WebGL finished Aymeric House orbit + hook title
 *  - 0:05.2 - 0:15.7: Horizontal cutaway wipe revealing all 4 trades + kernel callout
 *  - 0:15.7 - 0:28.8: Shared @kruschdev/pascal-mep-kernel cavity graph & Floor 2 / Main Floor slice
 *  - 0:28.8 - 0:47.7: Plugin 1 — Structural (IRC 2021): 3D Framing + Live PASS (0 Warn) & $42,097 BOM
 *  - 0:47.7 - 1:06.6: Plugin 2 — Plumbing (IPC 2021): 3D DWV/Supply + 3D Manifold Cutaway + 0/0 Audit + $45,864 BOM
 *  - 1:06.6 - 1:23.9: Plugin 3 — HVAC (IMC / Manual J): 3D Ductwork + 27-Room Manual J + 3D Air Handler + $63,583 BOM
 *  - 1:23.9 - 1:52.7: Plugin 4 — Electrical (NEC 2023): 3D Home Runs + 3D Breaker Box (Open/Zoom/Cover) + 0.09% Balanced Schedule + NEC Audit + $33,870 BOM
 *  - 1:52.7 - 2:08.5: Live WebGL 4-Trade 3D Orbit + $185,414 Total BOM & MIT Open-Source Outro Card
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

async function withBrowser(fn: (browser: any) => Promise<void>, launchOpts: Record<string, unknown>) {
  const modSpec = process.env.PASCAL_BROWSER_MODULE || 'puppeteer'
  const resolvedSpec =
    modSpec.startsWith('.') || modSpec.startsWith('/') ? pathToFileURL(path.resolve(modSpec)).href : modSpec
  const mod: any = await import(resolvedSpec)
  if (typeof mod.withBrowser === 'function') {
    return mod.withBrowser(fn, launchOpts)
  }
  const puppeteer = mod.default ?? mod
  const browser = await puppeteer.launch(launchOpts)
  try {
    return await fn(browser)
  } finally {
    await browser.close().catch(() => {})
    browser.process?.()?.kill('SIGKILL')
  }
}

const KERNEL_DIR = fileURLToPath(new URL('..', import.meta.url))
const SHOTS_DIR = path.join(KERNEL_DIR, 'assets', 'screenshots')
const SCRATCH_DIR = process.env.PASCAL_MEDIA_SCRATCH_DIR || path.join(os.tmpdir(), 'pascal-mep-media')
const CLEAN_DIR = path.join(SCRATCH_DIR, 'deepdive_clean')
const DD_SHOTS_DIR = path.join(SCRATCH_DIR, 'deepdive_shots')
const FRAMES_DIR = path.join(SCRATCH_DIR, 'video_frames')
const WORK_DIR = path.join(SCRATCH_DIR, 'deepdive_video_work')
const VO_WAV = path.join(SCRATCH_DIR, 'deepdive_vo.wav')
const OUT_MP4 = path.join(KERNEL_DIR, 'assets', 'aymeric-house-4trade-deepdive-x.mp4')

fs.rmSync(WORK_DIR, { recursive: true, force: true })
fs.mkdirSync(WORK_DIR, { recursive: true })

function runFfmpeg(args: string[], label: string) {
  console.log(`[FFMPEG] ${label}`)
  execFileSync('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', ...args], {
    stdio: ['ignore', 'inherit', 'inherit'],
  })
}

function imgToDataUri(filePath: string): string {
  return `data:image/png;base64,${fs.readFileSync(filePath).toString('base64')}`
}

/**
 * Compact lower-left chapter badge designed so it NEVER covers right-side BOM tables or breaker boxes.
 */
function lowerLeftBadgeHtml(opts: {
  pill: string
  color: string
  title: string
  sub: string
  chips?: string[]
  wide?: boolean
}) {
  const maxW = opts.wide ? 1180 : 610
  return `<!doctype html>
<html>
<head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px; height: 720px; background: transparent; overflow: hidden;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  .wrap {
    position: absolute; left: 22px; bottom: 18px; max-width: ${maxW}px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .bar {
    display: flex; align-items: center; gap: 12px;
    background: rgba(8, 12, 20, 0.90);
    border: 1px solid rgba(255,255,255,0.16);
    border-left: 4px solid ${opts.color};
    border-radius: 11px;
    padding: 10px 15px;
    box-shadow: 0 12px 28px rgba(0,0,0,0.62);
  }
  .pill {
    background: ${opts.color}24;
    color: ${opts.color};
    border: 1px solid ${opts.color}66;
    font-size: 11px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase;
    padding: 5px 9px; border-radius: 999px; white-space: nowrap;
  }
  .copy { display: flex; flex-direction: column; gap: 2px; }
  .title { color: #f8fafc; font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
  .sub { color: #cbd5e1; font-size: 12px; line-height: 1.3; }
  .chips { display: flex; gap: 7px; flex-wrap: wrap; }
  .chip {
    background: rgba(8, 12, 20, 0.90);
    border: 1px solid rgba(52, 211, 153, 0.42);
    color: #6ee7b7; font-size: 11.5px; font-weight: 700;
    padding: 5px 10px; border-radius: 8px;
    box-shadow: 0 6px 16px rgba(0,0,0,0.5);
  }
</style>
</head>
<body>
  <div class="wrap">
    ${
      opts.chips && opts.chips.length > 0
        ? `<div class="chips">${opts.chips.map((c) => `<div class="chip">${c}</div>`).join('')}</div>`
        : ''
    }
    <div class="bar">
      <div class="pill">${opts.pill}</div>
      <div class="copy">
        <div class="title">${opts.title}</div>
        <div class="sub">${opts.sub}</div>
      </div>
    </div>
  </div>
</body>
</html>`
}

function introOverlayHtml() {
  return `<!doctype html>
<html>
<head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px; height: 720px; background: transparent; overflow: hidden;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  .grad {
    position: absolute; inset: 0;
    background: linear-gradient(180deg, rgba(6,10,18,0.68) 0%, rgba(6,10,18,0.08) 38%, rgba(6,10,18,0.12) 62%, rgba(6,10,18,0.88) 100%);
  }
  .top {
    position: absolute; top: 28px; left: 32px; right: 32px;
    display: flex; justify-content: space-between; align-items: center;
  }
  .kicker {
    padding: 7px 14px; border-radius: 999px;
    background: rgba(14, 165, 233, 0.22); border: 1px solid rgba(56, 189, 248, 0.55);
    color: #bae6fd; font-size: 12px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase;
  }
  .badge {
    padding: 7px 14px; border-radius: 999px;
    background: rgba(16, 185, 129, 0.2); border: 1px solid rgba(52, 211, 153, 0.5);
    color: #a7f3d0; font-size: 12px; font-weight: 700;
  }
  .bottom {
    position: absolute; left: 36px; right: 36px; bottom: 28px;
    display: flex; justify-content: space-between; align-items: flex-end; gap: 24px;
  }
  h1 {
    font-size: 40px; font-weight: 800; letter-spacing: -0.025em; line-height: 1.08;
    color: #ffffff; text-shadow: 0 4px 20px rgba(0,0,0,0.75);
  }
  .sub {
    margin-top: 8px; font-size: 16px; color: #cbd5e1; max-width: 760px;
  }
  .trades { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; max-width: 420px; }
  .t {
    padding: 7px 12px; border-radius: 9px; font-size: 12px; font-weight: 800;
    background: rgba(10, 15, 26, 0.90); border: 1px solid rgba(255,255,255,0.18);
  }
  .t1 { color: #fbbf24; border-color: rgba(251,191,36,0.5); }
  .t2 { color: #38bdf8; border-color: rgba(56,189,248,0.5); }
  .t3 { color: #34d399; border-color: rgba(52,211,153,0.5); }
  .t4 { color: #f472b6; border-color: rgba(244,114,182,0.5); }
</style>
</head>
<body>
  <div class="grad"></div>
  <div class="top">
    <div class="kicker">@kruschdev/pascal-mep-kernel + 4 Trade Plugins</div>
    <div class="badge">Aymeric House · 6,363 sq ft Model Blueprint</div>
  </div>
  <div class="bottom">
    <div>
      <h1>One Pascal House. Four Code-Checked Trades.</h1>
      <div class="sub">Structural, Plumbing, HVAC, and Electrical coordinated on one shared spatial kernel with live 3D cutaways, breaker boxes, and priced contractor BOMs.</div>
    </div>
    <div class="trades">
      <div class="t t1">Structural · IRC</div>
      <div class="t t2">Plumbing · IPC</div>
      <div class="t t3">HVAC · IMC</div>
      <div class="t t4">Electrical · NEC</div>
    </div>
  </div>
</body>
</html>`
}

function outroCardHtml(bgUri: string) {
  return `<!doctype html>
<html>
<head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px; height: 720px; background: #070b12; color: #f8fafc;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    overflow: hidden; position: relative;
  }
  .bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0.24; filter: blur(2px) saturate(1.15); }
  .vignette { position: absolute; inset: 0; background: radial-gradient(ellipse at center, rgba(7,11,18,0.72) 0%, rgba(7,11,18,0.96) 82%); }
  .content {
    position: relative; z-index: 2; height: 100%;
    display: flex; flex-direction: column; justify-content: center; align-items: center;
    padding: 40px 56px; text-align: center;
  }
  .kicker {
    padding: 7px 16px; border-radius: 999px;
    background: rgba(52, 211, 153, 0.16); border: 1px solid rgba(52, 211, 153, 0.45);
    color: #6ee7b7; font-size: 13px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase;
    margin-bottom: 16px;
  }
  h1 { font-size: 46px; font-weight: 800; letter-spacing: -0.025em; margin-bottom: 10px; }
  .total { font-size: 22px; color: #cbd5e1; margin-bottom: 26px; }
  .total strong { color: #34d399; font-size: 28px; }
  .grid {
    display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; width: 100%; max-width: 1120px;
    margin-bottom: 28px;
  }
  .card {
    background: rgba(15, 23, 42, 0.88); border: 1px solid rgba(255,255,255,0.14);
    border-radius: 14px; padding: 18px 16px; text-align: left;
  }
  .c1 { border-top: 4px solid #fbbf24; }
  .c2 { border-top: 4px solid #38bdf8; }
  .c3 { border-top: 4px solid #34d399; }
  .c4 { border-top: 4px solid #f472b6; }
  .cname { font-size: 15px; font-weight: 800; margin-bottom: 4px; }
  .cprice { font-size: 26px; font-weight: 800; color: #ffffff; margin-bottom: 6px; }
  .cdesc { font-size: 12px; color: #94a3b8; line-height: 1.4; }
  .footer {
    display: flex; gap: 16px; align-items: center; flex-wrap: wrap; justify-content: center;
  }
  .pill {
    padding: 10px 18px; border-radius: 10px; font-size: 15px; font-weight: 700;
    background: rgba(56, 189, 248, 0.14); border: 1px solid rgba(56, 189, 248, 0.45); color: #e0f2fe;
  }
  .pill2 {
    padding: 10px 18px; border-radius: 10px; font-size: 15px; font-weight: 700;
    background: rgba(15, 23, 42, 0.9); border: 1px solid rgba(255,255,255,0.18); color: #cbd5e1;
  }
</style>
</head>
<body>
  <img class="bg" src="${bgUri}" />
  <div class="vignette"></div>
  <div class="content">
    <div class="kicker">Open Source MIT · Hosted-Pascal Ready</div>
    <h1>Full 4-Trade Takeoff from One Model House</h1>
    <div class="total">Aymeric House (6,363 sq ft) Combined Priced BOM: <strong>$185,414</strong></div>
    <div class="grid">
      <div class="card c1">
        <div class="cname" style="color:#fbbf24">Structural · IRC 2021</div>
        <div class="cprice">$42,097</div>
        <div class="cdesc">70 beams/headers · 22 cols · 640 connectors · 315 firestops · PASS (0 Warn)</div>
      </div>
      <div class="card c2">
        <div class="cname" style="color:#38bdf8">Plumbing · IPC 2021</div>
        <div class="cprice">$45,864</div>
        <div class="cdesc">19 fixtures · 33 DFU · 24-port PEX manifold cutaway · 0/0 Audit</div>
      </div>
      <div class="card c3">
        <div class="cname" style="color:#34d399">HVAC · IMC / Manual J</div>
        <div class="cprice">$63,583</div>
        <div class="cdesc">27 rooms · 10 Ton / 4,000 CFM · 3D air handler cutaway · IECC R-20/R-49</div>
      </div>
      <div class="card c4">
        <div class="cname" style="color:#f472b6">Electrical · NEC 2023</div>
        <div class="cprice">$33,870</div>
        <div class="cdesc">400A MDP + 200A SP · 3D wired breaker box · 0.09% imbalance · NEC audit</div>
      </div>
    </div>
    <div class="footer">
      <div class="pill">github.com/kruschdev</div>
      <div class="pill2">npm: @kruschdev/pascal-mep-kernel</div>
      <div class="pill2">pascal-plugin-{structural,plumbing,hvac,electrical}</div>
    </div>
  </div>
</body>
</html>`
}

// 1. Render all crisp HTML overlay PNGs & Outro card via headless Chrome (hardware EGL, auto-reaped)
const overlays: Record<string, string> = {
  intro: introOverlayHtml(),
  wipe: lowerLeftBadgeHtml({
    pill: 'Cutaway Reveal',
    color: '#38bdf8',
    title: 'Peeling Back the Drywall: 4 Coordinated Trades',
    sub: 'Structural framing, sloped DWV & PEX, dual-wing HVAC, and NEC home runs generated inside one Pascal scene',
    wide: true,
  }),
  kernel: lowerLeftBadgeHtml({
    pill: 'Shared Kernel',
    color: '#818cf8',
    title: '@kruschdev/pascal-mep-kernel (npm · 0 deps · pure ESM)',
    sub: 'Compiles walls, slabs, roofs & openings into one legal cavity graph with rotated-OBB clash detection + declarative code rules',
    chips: ['Legal Cavity Graph', 'Rotated-OBB Clash Detection', 'Declarative Code Engine'],
    wide: true,
  }),
  str3d: lowerLeftBadgeHtml({
    pill: '1 / 4 · Structural',
    color: '#fbbf24',
    title: 'IRC 2021 / AWC NDS Full-House Framing',
    sub: 'Auto-frames studs, headers, raised-heel roof framing, braced wall lines, connectors & firestopping',
    chips: ['70 Beams & Headers', '22 Columns', '640 Connectors', '315 Firestops'],
    wide: true,
  }),
  strBom: lowerLeftBadgeHtml({
    pill: 'Structural BOM',
    color: '#fbbf24',
    title: 'IRC Audit: PASS (0 Warn) + $42,097 Priced Takeoff',
    sub: 'Every DF-L #2 stud, plate, LVL header & Simpson-class connector tied to its IRC code section',
    chips: ['IRC Audit: 0/0', 'CSV / Markdown Export'],
  }),
  plumb3d: lowerLeftBadgeHtml({
    pill: '2 / 4 · Plumbing',
    color: '#38bdf8',
    title: 'IPC / IFGC Sloped DWV Stacks & PEX-A Supply',
    sub: 'Routes 1/4" per ft sloped sanitary drains, vents, and hot/cold supply inside legal wet walls',
    chips: ['19 Fixtures', '33 DFU · 28.5 WSFU', '23.6 GPM Peak'],
    wide: true,
  }),
  plumbManifold: lowerLeftBadgeHtml({
    pill: 'Plumbing 3D Cutaway',
    color: '#38bdf8',
    title: 'Interactive 24-Port PEX-A Wet-Wall Manifold',
    sub: 'Color-coded hot/cold quarter-turn ball valves, IRC R602.6 nail plates & 3" PVC DWV stack',
  }),
  plumbAudit: lowerLeftBadgeHtml({
    pill: 'Plumbing Code Audit',
    color: '#34d399',
    title: 'IPC / UPC / IFGC Audit: 0 Errors · 0 Warnings',
    sub: 'Checks trap-arm lengths, vent stacks, water heater T&P, expansion tank & NEC 110.26(E) clearance',
  }),
  plumbBom: lowerLeftBadgeHtml({
    pill: 'Plumbing BOM',
    color: '#38bdf8',
    title: '$45,864 Itemized Material & Labor Takeoff',
    sub: 'Water heater, manifolds, 19 fixtures, 100 ft PEX-A rolls & 10 ft PVC-DWV sticks with labor hours',
  }),
  hvac3d: lowerLeftBadgeHtml({
    pill: '3 / 4 · HVAC',
    color: '#34d399',
    title: 'IMC / IECC Dual-Wing Duct Routing & Manual J',
    sub: 'Sizes trunks, flex branches, ERVs, and heat pumps across all 27 conditioned rooms',
    chips: ['10 Ton · 4,000 CFM', 'Zone 4A', 'ASHRAE 62.2 ERV'],
    wide: true,
  }),
  hvacManualJ: lowerLeftBadgeHtml({
    pill: 'HVAC Manual J',
    color: '#34d399',
    title: 'Room-by-Room Load & Airflow Schedule (27 Rooms)',
    sub: 'Sensible/latent cooling (108.6k BTU/h), heating (144.6k BTU/h), CFM & register counts per room',
  }),
  hvacCutaway: lowerLeftBadgeHtml({
    pill: 'HVAC 3D Cutaway',
    color: '#34d399',
    title: '3D Air Handler, A-Coil & Joist-Bay Trunk Cutaway',
    sub: 'Interactive plenum interior with live tagged 5" to 8" branch collars & CFM schedules',
  }),
  hvacBom: lowerLeftBadgeHtml({
    pill: 'HVAC BOM + IECC',
    color: '#34d399',
    title: '$63,583 Priced Equipment, Duct & Insulation Takeoff',
    sub: '3 variable-speed air handlers, SEER2 condensers, 2 ERVs, sheet-metal trunks & R-20/R-49 insulation',
  }),
  elec3d: lowerLeftBadgeHtml({
    pill: '4 / 4 · Electrical',
    color: '#f472b6',
    title: 'NEC 2023 Circuits, Home Runs & Cross-Trade Power',
    sub: 'Auto-wires HVAC air handlers, condensers & water heater onto 400A MDP-1 + 200A Subpanel SP-2',
    chips: ['400A Main + 200A Sub', '0 Courtyard Crossings'],
    wide: true,
  }),
  elecPanelFull: lowerLeftBadgeHtml({
    pill: '3D Breaker Box',
    color: '#f472b6',
    title: 'Pull the Cover Off: Wired 400A Load Center (3D)',
    sub: 'Inspect every breaker, copper bus stab, L1/L2 hot, neutral & bare copper ground inside the panel',
  }),
  elecPanelZoom: lowerLeftBadgeHtml({
    pill: 'Breakers & Lugs',
    color: '#f472b6',
    title: 'Zoom: 2-Pole HVAC Breakers, AFCI/GFCI & Gutters',
    sub: 'Individual 90-degree bent conductors landing cleanly on every breaker terminal & neutral/ground bar',
  }),
  elecPanelCover: lowerLeftBadgeHtml({
    pill: 'Panel Cover On',
    color: '#f472b6',
    title: 'Toggle Dead-Front Cover & Inspect 37/40 Spaces',
    sub: 'Click any breaker or wire directly in 3D to jump to its exact NEC circuit details',
  }),
  elecSchedule: lowerLeftBadgeHtml({
    pill: 'Panel Schedule',
    color: '#f472b6',
    title: '37/40 Spaces Balanced to 0.09% Phase Imbalance',
    sub: 'Cross-trade 2P-90A Air Handler, 2P-45A Heat Pump, 2P-30A Water Heater + AFCI/GFCI branch circuits',
  }),
  elecAudit: lowerLeftBadgeHtml({
    pill: 'NEC 2023 Audit',
    color: '#f59e0b',
    title: 'Live Code Inspector with Exact NEC Citations & Fixes',
    sub: 'Automatically catches NEC 406.9(C) shower clearance, NEC 210.8(A) GFCI & IRC R314.3 smoke rules',
  }),
  elecBom: lowerLeftBadgeHtml({
    pill: 'Electrical BOM',
    color: '#f472b6',
    title: '$33,870 Takeoff: Panels, Every Breaker, Boxes & Labor',
    sub: 'Materials $11,609 + 193.6 labor hrs — every breaker rating, AFCI/GFCI, PVC/steel box & CSV export',
  }),
  finalOrbit: lowerLeftBadgeHtml({
    pill: 'All 4 Trades Live',
    color: '#34d399',
    title: 'Aymeric House · $185,414 Complete 4-Trade Priced BOM',
    sub: '$42,097 Structural + $45,864 Plumbing + $63,583 HVAC + $33,870 Electrical from one Pascal blueprint',
    chips: ['IRC 2021', 'IPC 2021', 'IMC / IECC', 'NEC 2023'],
    wide: true,
  }),
}

const overlayPaths: Record<string, string> = {}

await withBrowser(
  async (browser: any) => {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 })
    for (const [key, html] of Object.entries(overlays)) {
      await page.setContent(html, { waitUntil: 'load' })
      const outPath = path.join(WORK_DIR, `ov_${key}.png`)
      await page.screenshot({ path: outPath, omitBackground: true })
      overlayPaths[key] = outPath
    }
    const outroHtml = outroCardHtml(imgToDataUri(path.join(SHOTS_DIR, '05-aymeric-layer-electrical-all4.png')))
    await page.setContent(outroHtml, { waitUntil: 'load' })
    const outroPath = path.join(WORK_DIR, 'outro_card.png')
    await page.screenshot({ path: outroPath })
    overlayPaths.outro = outroPath
    console.log(`[OVERLAYS] Rendered ${Object.keys(overlayPaths).length} PNG overlays + outro card.`)
  },
  {
    headless: true,
    args: ['--use-gl=angle', '--use-angle=gl-egl', '--enable-webgl', '--ignore-gpu-blocklist'],
  },
)

// Helper: build a crisp 1280x720 24fps clip from a static screenshot + optional subtle zoom + PNG overlay
function makeStillClip(
  imgPath: string,
  overlayPath: string | null,
  durationSec: number,
  outPath: string,
  zoomMode: 'none' | 'gentle-in' | 'right-focus' = 'none',
) {
  const frames = Math.max(12, Math.round(durationSec * 24))
  let baseFilter = `scale=1280:720:flags=lanczos,setsar=1`
  if (zoomMode === 'gentle-in') {
    baseFilter = `scale=1600:900:flags=lanczos,zoompan=z='1.0+0.045*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1280x720:fps=24,setsar=1`
  } else if (zoomMode === 'right-focus') {
    // Subtle 2.5% drift keeping full readability on tables/breaker box
    baseFilter = `scale=1600:900:flags=lanczos,zoompan=z='1.0+0.025*on/${frames}':x='iw*0.56-(iw/zoom*0.56)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1280x720:fps=24,setsar=1`
  }
  const args = ['-loop', '1', '-t', durationSec.toFixed(2), '-i', imgPath]
  if (overlayPath) {
    args.push('-loop', '1', '-t', durationSec.toFixed(2), '-i', overlayPath)
    args.push(
      '-filter_complex',
      `[0:v]${baseFilter}[bg];[bg][1:v]overlay=0:0:shortest=1[v]`,
      '-map',
      '[v]',
    )
  } else {
    args.push('-vf', baseFilter)
  }
  args.push('-r', '24', '-t', durationSec.toFixed(2), '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', outPath)
  runFfmpeg(args, path.basename(outPath))
}

// Helper: build clip from an existing WebGL orbit image sequence
function makeOrbitClip(seqDir: string, fpsIn: number, durationSec: number, overlayPath: string, outPath: string) {
  const args = [
    '-framerate',
    String(fpsIn),
    '-i',
    path.join(seqDir, 'frame_%04d.png'),
    '-loop',
    '1',
    '-t',
    durationSec.toFixed(2),
    '-i',
    overlayPath,
    '-filter_complex',
    `[0:v]scale=1280:720:flags=lanczos,fps=24,setsar=1,tpad=stop_mode=clone:stop_duration=4[bg];[bg][1:v]overlay=0:0[v]`,
    '-map',
    '[v]',
    '-r',
    '24',
    '-t',
    durationSec.toFixed(2),
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    outPath,
  ]
  runFfmpeg(args, path.basename(outPath))
}

// Helper: glowing cyan scanner-bar horizontal cutaway wipe (Finished Exterior -> All-4 MEP Cutaway)
function makeCutawayWipe(beforeImg: string, afterImg: string, overlayPath: string, durationSec: number, outPath: string) {
  const wipeDur = 2.4
  const holdDur = Math.max(0.5, durationSec - wipeDur)
  const wipePart = outPath.replace(/\.mp4$/, '_wipe.mp4')
  const holdPart = outPath.replace(/\.mp4$/, '_hold.mp4')
  runFfmpeg(
    [
      '-loop',
      '1',
      '-t',
      String(wipeDur),
      '-i',
      beforeImg,
      '-loop',
      '1',
      '-t',
      String(wipeDur),
      '-i',
      afterImg,
      '-loop',
      '1',
      '-t',
      String(wipeDur),
      '-i',
      overlayPath,
      '-filter_complex',
      `[0:v]scale=1280:720:flags=lanczos,fps=24,format=rgba[a];` +
        `[1:v]scale=1280:720:flags=lanczos,fps=24,format=rgba[b];` +
        `[a][b]blend=all_expr='if(lt(X,W*(T/${wipeDur})),B,A)'[wiped];` +
        `color=c=0x38bdf8@0.92:s=4x720:r=24:d=${wipeDur}[bar];` +
        `[wiped][bar]overlay=x='W*(t/${wipeDur})-2':y=0:shortest=1[wbar];` +
        `[wbar][2:v]overlay=0:0,format=yuv420p[v]`,
      '-map',
      '[v]',
      '-r',
      '24',
      '-t',
      String(wipeDur),
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      wipePart,
    ],
    path.basename(wipePart),
  )
  makeStillClip(afterImg, overlayPath, holdDur, holdPart, 'gentle-in')
  const listPath = outPath.replace(/\.mp4$/, '.txt')
  fs.writeFileSync(listPath, `file '${wipePart}'\nfile '${holdPart}'\n`)
  runFfmpeg(['-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outPath], path.basename(outPath))
}

// Build exact-timed clips matching deepdive_vo.wav cues!
const clips: string[] = []
const addClip = (name: string) => {
  const p = path.join(WORK_DIR, name)
  clips.push(p)
  return p
}

// 1. 0.0 - 5.2s (5.2s): Live finished exterior WebGL orbit + hook overlay
makeOrbitClip(path.join(FRAMES_DIR, 'orbit-finished'), 8, 5.2, overlayPaths.intro, addClip('01_intro_orbit.mp4'))

// 2. 5.2 - 15.7s (10.5s): Horizontal cutaway wipe peeling drywall away to reveal all 4 trades
makeCutawayWipe(
  path.join(SHOTS_DIR, '01-aymeric-finished-exterior.png'),
  path.join(SHOTS_DIR, '05-aymeric-layer-electrical-all4.png'),
  overlayPaths.wipe,
  10.5,
  addClip('02_cutaway_wipe.mp4'),
)

// 3. 15.7 - 28.8s (13.1s): Shared kernel cavity graph (Floor 2 + Main Floor slice)
makeStillClip(path.join(SHOTS_DIR, '06-aymeric-main-floor-slice.png'), overlayPaths.kernel, 13.1, addClip('03_kernel_slice.mp4'), 'gentle-in')

// 4. 28.8 - 47.7s (18.9s): Plugin 1 — Structural (IRC 2021)
makeStillClip(path.join(SHOTS_DIR, '02-aymeric-cutaway-structural.png'), overlayPaths.str3d, 7.2, addClip('04_structural_3d.mp4'), 'gentle-in')
makeStillClip(path.join(DD_SHOTS_DIR, 'dd-02-structural-bom.png'), overlayPaths.strBom, 11.7, addClip('05_structural_bom.mp4'), 'none')

// 5. 47.7 - 66.6s (18.9s): Plugin 2 — Plumbing (IPC 2021)
makeStillClip(path.join(SHOTS_DIR, '03-aymeric-layer-plumbing.png'), overlayPaths.plumb3d, 4.8, addClip('06_plumbing_3d.mp4'), 'gentle-in')
makeStillClip(path.join(CLEAN_DIR, '03-plumbing-manifold.png'), overlayPaths.plumbManifold, 5.0, addClip('07_plumbing_manifold.mp4'), 'none')
makeStillClip(path.join(CLEAN_DIR, '04-plumbing-audit.png'), overlayPaths.plumbAudit, 3.7, addClip('08_plumbing_audit.mp4'), 'none')
makeStillClip(path.join(CLEAN_DIR, '05-plumbing-bom.png'), overlayPaths.plumbBom, 5.4, addClip('09_plumbing_bom.mp4'), 'none')

// 6. 66.6 - 83.9s (17.3s): Plugin 3 — HVAC (IMC / IECC / Manual J)
makeStillClip(path.join(SHOTS_DIR, '04-aymeric-layer-hvac.png'), overlayPaths.hvac3d, 3.4, addClip('10_hvac_3d.mp4'), 'gentle-in')
makeStillClip(path.join(CLEAN_DIR, '07-hvac-manualj.png'), overlayPaths.hvacManualJ, 4.5, addClip('11_hvac_manualj.mp4'), 'none')
makeStillClip(path.join(CLEAN_DIR, '06-hvac-cutaway.png'), overlayPaths.hvacCutaway, 4.3, addClip('12_hvac_cutaway.mp4'), 'none')
makeStillClip(path.join(CLEAN_DIR, '09-hvac-bom.png'), overlayPaths.hvacBom, 5.1, addClip('13_hvac_bom.mp4'), 'none')

// 7. 83.9 - 112.7s (28.8s): Plugin 4 — Electrical (NEC 2023 + 3D Breaker Box + Panel Schedule + Audit + BOM)
makeStillClip(path.join(SHOTS_DIR, '05-aymeric-layer-electrical-all4.png'), overlayPaths.elec3d, 4.6, addClip('14_elec_3d.mp4'), 'gentle-in')
makeStillClip(path.join(CLEAN_DIR, '11-electrical-panel-full.png'), overlayPaths.elecPanelFull, 4.0, addClip('15_elec_panel_full.mp4'), 'none')
makeStillClip(path.join(CLEAN_DIR, '12-electrical-panel-breakers.png'), overlayPaths.elecPanelZoom, 4.0, addClip('16_elec_panel_zoom.mp4'), 'none')
makeStillClip(path.join(CLEAN_DIR, '13-electrical-panel-cover.png'), overlayPaths.elecPanelCover, 2.2, addClip('17_elec_panel_cover.mp4'), 'none')
makeStillClip(path.join(CLEAN_DIR, '10-electrical-schedule.png'), overlayPaths.elecSchedule, 5.3, addClip('18_elec_schedule.mp4'), 'none')
makeStillClip(path.join(CLEAN_DIR, '14-electrical-audit.png'), overlayPaths.elecAudit, 4.5, addClip('19_elec_audit.mp4'), 'none')
makeStillClip(path.join(CLEAN_DIR, '15-electrical-bom.png'), overlayPaths.elecBom, 4.2, addClip('20_elec_bom.mp4'), 'none')

// 8. 112.7 - 128.5s (15.8s): Live WebGL 4-Trade 3D Orbit + Outro Card
makeOrbitClip(path.join(FRAMES_DIR, 'orbit-all-mep'), 7, 10.8, overlayPaths.finalOrbit, addClip('21_final_orbit.mp4'))
makeStillClip(overlayPaths.outro, null, 5.0, addClip('22_outro_card.mp4'), 'none')

// Concat all 22 clips seamlessly
const concatTxt = path.join(WORK_DIR, 'concat.txt')
fs.writeFileSync(concatTxt, clips.map((c) => `file '${c}'`).join('\n') + '\n')
const silentMp4 = path.join(WORK_DIR, 'silent.mp4')
runFfmpeg(['-f', 'concat', '-safe', '0', '-i', concatTxt, '-c', 'copy', silentMp4], 'concat 22 chapters')

// Mux broadcast-normalized AAC voiceover (+faststart for instant X streaming!)
runFfmpeg(
  [
    '-i',
    silentMp4,
    '-i',
    VO_WAV,
    '-filter_complex',
    '[0:v]fps=24[v];[1:a]loudnorm=I=-16:TP=-1.5:LRA=11[a]',
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-movflags',
    '+faststart',
    '-shortest',
    OUT_MP4,
  ],
  'mux final X deep-dive MP4',
)

const stat = fs.statSync(OUT_MP4)
console.log(`\n[READY] ${OUT_MP4} (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`)
