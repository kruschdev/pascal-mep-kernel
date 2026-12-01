// @ts-nocheck
/**
 * Renders the Aymeric House Cutaway & 4-Trade MEP Showcase Video (1280x720 H.264),
 * palette-optimized GIF (640px), and OpenGraph Social Preview Banner (1280x640 PNG).
 *
 * Uses headless Chromium for crisp HTML/CSS title/outro/overlay cards
 * and `ffmpeg` for pixel-aligned cutaway wipes, layer dissolves, and live WebGL orbit clips.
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
const ASSETS_DIR = path.join(KERNEL_DIR, 'assets')
const SHOTS_DIR = path.join(ASSETS_DIR, 'screenshots')
const SCRATCH_DIR = process.env.PASCAL_MEDIA_SCRATCH_DIR || path.join(os.tmpdir(), 'pascal-mep-media')
const FRAMES_DIR = path.join(SCRATCH_DIR, 'video_frames')
const WORK_DIR = path.join(SCRATCH_DIR, 'video_work')

fs.mkdirSync(ASSETS_DIR, { recursive: true })
fs.mkdirSync(WORK_DIR, { recursive: true })

function runFfmpeg(args: string[], label: string) {
  console.log(`[FFMPEG] ${label}...`)
  execFileSync('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', ...args], {
    stdio: ['ignore', 'inherit', 'inherit'],
  })
}

function imgToDataUri(filePath: string): string {
  const buf = fs.readFileSync(filePath)
  return `data:image/png;base64,${buf.toString('base64')}`
}

function badgeOverlayHtml(opts: {
  pill: string
  pillColor: string
  title: string
  subtitle: string
  stats: string[]
}) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px; height: 720px; background: transparent;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    overflow: hidden;
  }
  .bar {
    position: absolute; left: 32px; bottom: 28px;
    display: flex; align-items: center; gap: 16px;
    background: rgba(10, 14, 22, 0.86);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-left: 4px solid ${opts.pillColor};
    border-radius: 12px;
    padding: 12px 18px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(10px);
    max-width: 900px;
  }
  .pill {
    background: ${opts.pillColor}22;
    color: ${opts.pillColor};
    border: 1px solid ${opts.pillColor}66;
    font-size: 11px; font-weight: 800; letter-spacing: 0.08em;
    text-transform: uppercase;
    padding: 5px 10px; border-radius: 999px; white-space: nowrap;
  }
  .copy { display: flex; flex-direction: column; gap: 3px; }
  .title { color: #f8fafc; font-size: 18px; font-weight: 700; letter-spacing: -0.01em; }
  .sub { color: #cbd5e1; font-size: 13px; font-weight: 400; }
  .stats {
    position: absolute; right: 32px; bottom: 28px;
    display: flex; gap: 8px;
  }
  .chip {
    background: rgba(10, 14, 22, 0.86);
    border: 1px solid rgba(52, 211, 153, 0.35);
    color: #6ee7b7;
    font-size: 12px; font-weight: 700;
    padding: 8px 12px; border-radius: 10px;
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45);
  }
</style>
</head>
<body>
  <div class="bar">
    <div class="pill">${opts.pill}</div>
    <div class="copy">
      <div class="title">${opts.title}</div>
      <div class="sub">${opts.subtitle}</div>
    </div>
  </div>
  ${
    opts.stats.length > 0
      ? `<div class="stats">${opts.stats.map((s) => `<div class="chip">${s}</div>`).join('')}</div>`
      : ''
  }
</body>
</html>`
}

function introCardHtml(bgFinishedUri: string, bgCutawayUri: string) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px; height: 720px; background: #070b12; color: #f8fafc;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    overflow: hidden; position: relative;
  }
  .split { position: absolute; inset: 0; display: flex; }
  .half { width: 50%; height: 100%; overflow: hidden; position: relative; }
  .half img { width: 1280px; height: 720px; object-fit: cover; opacity: 0.36; filter: saturate(1.1); }
  .half.right img { margin-left: -640px; }
  .divider {
    position: absolute; top: 0; bottom: 0; left: 50%; width: 2px;
    background: linear-gradient(180deg, transparent, #38bdf8, #f59e0b, transparent);
    box-shadow: 0 0 24px #38bdf8;
  }
  .vignette {
    position: absolute; inset: 0;
    background: radial-gradient(ellipse at center, rgba(7,11,18,0.58) 0%, rgba(7,11,18,0.92) 80%);
  }
  .content {
    position: relative; z-index: 2; height: 100%;
    display: flex; flex-direction: column; justify-content: center; align-items: center;
    text-align: center; padding: 48px;
  }
  .kicker {
    display: inline-flex; align-items: center; gap: 10px;
    padding: 7px 16px; border-radius: 999px;
    background: rgba(56, 189, 248, 0.14); border: 1px solid rgba(56, 189, 248, 0.4);
    color: #7dd3fc; font-size: 13px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase;
    margin-bottom: 22px;
  }
  h1 {
    font-size: 56px; font-weight: 800; letter-spacing: -0.03em; line-height: 1.08;
    background: linear-gradient(180deg, #ffffff 0%, #cbd5e1 100%);
    -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    margin-bottom: 16px;
  }
  .sub { font-size: 22px; color: #94a3b8; max-width: 820px; line-height: 1.4; margin-bottom: 34px; }
  .trades { display: flex; gap: 12px; }
  .t {
    padding: 10px 16px; border-radius: 10px; font-size: 14px; font-weight: 700;
    background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(255,255,255,0.12);
  }
  .t1 { color: #fbbf24; border-color: rgba(251,191,36,0.45); }
  .t2 { color: #38bdf8; border-color: rgba(56,189,248,0.45); }
  .t3 { color: #34d399; border-color: rgba(52,211,153,0.45); }
  .t4 { color: #f472b6; border-color: rgba(244,114,182,0.45); }
</style>
</head>
<body>
  <div class="split">
    <div class="half left"><img src="${bgFinishedUri}" /></div>
    <div class="half right"><img src="${bgCutawayUri}" /></div>
  </div>
  <div class="divider"></div>
  <div class="vignette"></div>
  <div class="content">
    <div class="kicker">Pascal Editor Live 3D Showcase · MIT Open Source</div>
    <h1>Aymeric House<br/>Full Building to 4-Trade MEP Cutaway</h1>
    <div class="sub">Powered by @kruschdev/pascal-mep-kernel: one zero-dependency spatial, legal-cavity, and declarative code engine shared across all four building trades.</div>
    <div class="trades">
      <div class="t t1">#1 Structural (IRC)</div>
      <div class="t t2">#2 Plumbing (IPC)</div>
      <div class="t t3">#3 HVAC (IMC)</div>
      <div class="t t4">#4 Electrical (NEC)</div>
    </div>
  </div>
</body>
</html>`
}

function outroCardHtml() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px; height: 720px; background: #070b12; color: #f8fafc;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    display: flex; flex-direction: column; justify-content: center; align-items: center;
    padding: 56px; position: relative; overflow: hidden;
  }
  .gridbg {
    position: absolute; inset: 0;
    background-image:
      linear-gradient(rgba(56, 189, 248, 0.06) 1px, transparent 1px),
      linear-gradient(90deg, rgba(56, 189, 248, 0.06) 1px, transparent 1px);
    background-size: 40px 40px;
  }
  .wrap { position: relative; z-index: 2; width: 100%; max-width: 1080px; text-align: center; }
  .pkg { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 20px; color: #38bdf8; font-weight: 700; margin-bottom: 12px; }
  h2 { font-size: 44px; font-weight: 800; letter-spacing: -0.025em; margin-bottom: 28px; }
  .layers { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; margin-bottom: 28px; text-align: left; }
  .card {
    background: rgba(15, 23, 42, 0.88); border: 1px solid rgba(148, 163, 184, 0.22);
    border-radius: 14px; padding: 20px;
  }
  .card .num { font-size: 11px; font-weight: 800; letter-spacing: 0.09em; color: #38bdf8; text-transform: uppercase; margin-bottom: 6px; }
  .card .h { font-size: 18px; font-weight: 700; margin-bottom: 6px; color: #f8fafc; }
  .card .p { font-size: 13px; color: #94a3b8; line-height: 1.45; }
  .metrics { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 28px; }
  .m {
    background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(52, 211, 153, 0.35);
    border-radius: 12px; padding: 14px;
  }
  .m .v { font-size: 28px; font-weight: 800; color: #6ee7b7; }
  .m .k { font-size: 12px; color: #cbd5e1; margin-top: 2px; }
  .footer { font-size: 15px; color: #94a3b8; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .footer strong { color: #f8fafc; }
</style>
</head>
<body>
  <div class="gridbg"></div>
  <div class="wrap">
    <div class="pkg">@kruschdev/pascal-mep-kernel · MIT License</div>
    <h2>Construction-by-Correctness 4-Trade MEP for Pascal</h2>
    <div class="layers">
      <div class="card">
        <div class="num">Layer 1 · Spatial Anatomy</div>
        <div class="h">Shared Building Truth</div>
        <div class="p">Unified roof shells, rotated 3D opening prisms, concave footprints, and TradeOccupancyGrid across all four trades.</div>
      </div>
      <div class="card">
        <div class="num">Layer 2 · Legal-Cavity Router</div>
        <div class="h">Shortest-Path in Legal Space</div>
        <div class="p">Routes Plumbing, HVAC, and Electrical in priority order through stud bays, plenums, attics, and trenches.</div>
      </div>
      <div class="card">
        <div class="num">Layer 3 · Declarative Rules</div>
        <div class="h">Zero Generator / Audit Drift</div>
        <div class="p">Single-source IRC, IPC, IMC, and NEC rule tables evaluated identically during placement and post-hoc audit.</div>
      </div>
    </div>
    <div class="metrics">
      <div class="m"><div class="v">582 / 582</div><div class="k">Deterministic Unit Tests</div></div>
      <div class="m"><div class="v">145 / 246</div><div class="k">Real Pascal Houses 0/0/0/0</div></div>
      <div class="m"><div class="v">0 / 0 / 0 / 0</div><div class="k">Aymeric House Errors</div></div>
      <div class="m"><div class="v">0 Crashes</div><div class="k">0 NaN · 25/25 Purity Gates</div></div>
    </div>
    <div class="footer">github.com/<strong>kruschdev</strong>/pascal-mep-kernel · pascal-plugin-{structural,plumbing,hvac,electrical}</div>
  </div>
</body>
</html>`
}

function socialPreviewHtml(bgFinishedUri: string, bgCutawayUri: string) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px; height: 640px; background: #070b12; color: #f8fafc;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    overflow: hidden; position: relative;
  }
  .bg-left, .bg-right {
    position: absolute; top: 0; bottom: 0; left: 0; right: 0;
  }
  .bg-left { clip-path: polygon(0 0, 56% 0, 44% 100%, 0 100%); }
  .bg-right { clip-path: polygon(56% 0, 100% 0, 100% 100%, 44% 100%); }
  .bg-left img, .bg-right img {
    width: 1280px; height: 640px; object-fit: cover; object-position: 62% 52%;
    transform: scale(1.22); transform-origin: 64% 55%;
  }
  .slash {
    position: absolute; top: -40px; bottom: -40px; left: 50%; width: 4px;
    transform: rotate(13.5deg);
    background: linear-gradient(180deg, #38bdf8, #f59e0b, #34d399);
    box-shadow: 0 0 28px rgba(56, 189, 248, 0.9);
  }
  .grad {
    position: absolute; inset: 0;
    background: linear-gradient(180deg, rgba(7,11,18,0.68) 0%, rgba(7,11,18,0.06) 44%, rgba(7,11,18,0.92) 100%);
  }
  .top-badges {
    position: absolute; top: 22px; left: 32px; right: 32px;
    display: flex; justify-content: space-between; align-items: center;
  }
  .tag {
    padding: 7px 14px; border-radius: 999px; font-size: 12px; font-weight: 800;
    letter-spacing: 0.08em; text-transform: uppercase;
    background: rgba(7, 11, 18, 0.86); border: 1px solid rgba(255,255,255,0.22);
  }
  .tag.r { border-color: rgba(56, 189, 248, 0.55); color: #7dd3fc; }
  .bottom {
    position: absolute; left: 32px; right: 32px; bottom: 24px;
    display: flex; justify-content: space-between; align-items: flex-end; gap: 20px;
  }
  .brand h1 { font-size: 38px; font-weight: 800; letter-spacing: -0.025em; line-height: 1.08; margin-bottom: 6px; }
  .brand p { font-size: 15px; color: #cbd5e1; white-space: nowrap; }
  .pills { display: flex; gap: 8px; flex-wrap: nowrap; justify-content: flex-end; }
  .pill {
    background: rgba(10, 14, 22, 0.92); border: 1px solid rgba(52, 211, 153, 0.45);
    color: #6ee7b7; font-size: 12.5px; font-weight: 700; padding: 8px 12px; border-radius: 10px;
    white-space: nowrap;
  }
</style>
</head>
<body>
  <div class="bg-left"><img src="${bgFinishedUri}" /></div>
  <div class="bg-right"><img src="${bgCutawayUri}" /></div>
  <div class="slash"></div>
  <div class="grad"></div>
  <div class="top-badges">
    <div class="tag">Aymeric House · Finished Architecture</div>
    <div class="tag r">4-Trade Coordinated MEP Cutaway · 0 Errors</div>
  </div>
  <div class="bottom">
    <div class="brand">
      <h1>@kruschdev/pascal-mep-kernel</h1>
      <p>Shared Spatial Anatomy, Legal-Cavity Router & Declarative Rules (IRC · IPC · IMC · NEC)</p>
    </div>
    <div class="pills">
      <div class="pill">582/582 Tests</div>
      <div class="pill">145/246 Clean</div>
      <div class="pill">MIT · Zero-Dep</div>
    </div>
  </div>
</body>
</html>`
}

const shot1 = path.join(SHOTS_DIR, '01-aymeric-finished-exterior.png')
const shot2 = path.join(SHOTS_DIR, '02-aymeric-cutaway-structural.png')
const shot2b = path.join(SHOTS_DIR, '02b-aymeric-main-structural.png')
const shot3b = path.join(SHOTS_DIR, '03b-aymeric-main-plumbing.png')
const shot4b = path.join(SHOTS_DIR, '04b-aymeric-main-hvac.png')
const shot5 = path.join(SHOTS_DIR, '05-aymeric-layer-electrical-all4.png')
const shot6 = path.join(SHOTS_DIR, '06-aymeric-main-floor-slice.png')

for (const req of [shot1, shot2, shot2b, shot3b, shot4b, shot5, shot6]) {
  if (!fs.existsSync(req)) {
    throw new Error(`Missing required screenshot: ${req}. Run capture-aymeric-media-kit.ts first.`)
  }
}

// Use the gorgeous 3/4 finished exterior (`orbit-finished/frame_0035.png`) or `shot1` for hero cards
const finishedHero = fs.existsSync(path.join(FRAMES_DIR, 'orbit-finished', 'frame_0035.png'))
  ? path.join(FRAMES_DIR, 'orbit-finished', 'frame_0035.png')
  : shot1
const bgFinishedUri = imgToDataUri(shot1)
const bgCutawayUri = imgToDataUri(shot5)

// 1. Render Title Card, Outro Card, Social Preview Banner, and Transparent Lower-Third Badges
await withBrowser(
  async (browser: any) => {
    const page = await browser.newPage()

    // Intro card (1280x720)
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 })
    await page.setContent(introCardHtml(bgFinishedUri, bgCutawayUri), { waitUntil: 'load' })
    await page.screenshot({ path: path.join(WORK_DIR, 'card-intro.png') })

    // Outro card (1280x720)
    await page.setContent(outroCardHtml(), { waitUntil: 'load' })
    await page.screenshot({ path: path.join(WORK_DIR, 'card-outro.png') })

    // Social Preview OpenGraph Banner (1280x640)
    await page.setViewport({ width: 1280, height: 640, deviceScaleFactor: 1 })
    await page.setContent(socialPreviewHtml(bgFinishedUri, bgCutawayUri), { waitUntil: 'load' })
    await page.screenshot({ path: path.join(ASSETS_DIR, 'social-preview.png') })
    console.log('[BANNER] Saved assets/social-preview.png (1280x640)')

    // Lower-third transparent overlays (1280x720)
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 })
    const overlays = [
      {
        file: 'ov-finished.png',
        pill: 'Aymeric House',
        pillColor: '#e2e8f0',
        title: 'Finished Two-Story Architecture',
        subtitle: 'Original Pascal scene: solid stucco walls, pitched roofs, central flat roof, courtyard & pool',
        stats: ['2 Stories · 21 Zones'],
      },
      {
        file: 'ov-structural.png',
        pill: 'Layer 1 · Priority #1',
        pillColor: '#fbbf24',
        title: 'Structural Framing Cutaway (IRC / AWC NDS)',
        subtitle: '70 beams & headers, 22 columns, 640 connectors, 315 firestops, 24" OC central flat-roof joists',
        stats: ['IRC 0 Errors'],
      },
      {
        file: 'ov-plumbing.png',
        pill: 'Layer 2 · Priority #2',
        pillColor: '#38bdf8',
        title: '+ Plumbing Rough-In (IPC)',
        subtitle: 'Hot/cold PEX, sloped DWV drains, vents, water heater & manifolds routed below structural girders',
        stats: ['IRC 0', 'IPC 0'],
      },
      {
        file: 'ov-hvac.png',
        pill: 'Layer 3 · Priority #3',
        pillColor: '#34d399',
        title: '+ Dual-Wing HVAC (IMC / ACCA Manual J-D-S)',
        subtitle: 'West 4-Ton + East 2-Ton AHUs tucked below 2.50m joists, ERV fresh air, zero courtyard ducts',
        stats: ['IRC 0', 'IPC 0', 'IMC 0'],
      },
      {
        file: 'ov-electrical.png',
        pill: 'Layer 4 · Priority #4',
        pillColor: '#f472b6',
        title: '+ Electrical Rough-In (NEC)',
        subtitle: 'MDP-1 + SP-2 panels, 195 devices & color-coded runs weaving around all trades, courtyard & 30 openings',
        stats: ['0/0/0/0 Errors', '0 Glass Cuts'],
      },
      {
        file: 'ov-slice.png',
        pill: 'Main Floor Slice',
        pillColor: '#a78bfa',
        title: 'Inside the Ground-Floor Mechanical & Living Spaces',
        subtitle: 'Every pipe, duct, and circuit stays inside real wall chases, plenums, and legal cavities',
        stats: ['1,412 Coordinated Nodes'],
      },
      {
        file: 'ov-orbit.png',
        pill: 'Full 4-Trade Cutaway',
        pillColor: '#38bdf8',
        title: 'Live 3D Orbit · Structural + Plumbing + HVAC + Electrical',
        subtitle: 'Single shared @kruschdev/pascal-mep-kernel compiling building anatomy, legal cavities & code rules',
        stats: ['0/0/0/0 Errors'],
      },
    ]

    for (const ov of overlays) {
      await page.setContent(badgeOverlayHtml(ov), { waitUntil: 'load' })
      await page.screenshot({ path: path.join(WORK_DIR, ov.file), omitBackground: true })
    }
    console.log('[OVERLAYS] Rendered 7 lower-third PNG overlays')
  },
  {
    headless: true,
    args: ['--use-gl=angle', '--use-angle=gl-egl', '--enable-webgl', '--ignore-gpu-blocklist'],
  },
)

// Helper: turn a static screenshot + transparent overlay into a smooth 1280x720 24fps clip
function makeStillClip(shotPng: string, overlayPng: string, outMp4: string, durSec: number, zoom = false) {
  const vf = zoom
    ? `[0:v]scale=1600:900,zoompan=z='min(zoom+0.0005,1.06)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${Math.round(durSec * 24)}:s=1280x720:fps=24[bg];[bg][1:v]overlay=0:0,format=yuv420p[v]`
    : `[0:v]scale=1280:720:flags=lanczos,fps=24[bg];[bg][1:v]overlay=0:0,format=yuv420p[v]`
  runFfmpeg(
    ['-loop', '1', '-t', String(durSec), '-i', shotPng, '-loop', '1', '-t', String(durSec), '-i', overlayPng, '-filter_complex', vf, '-map', '[v]', '-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-t', String(durSec), outMp4],
    path.basename(outMp4),
  )
}

function makeCardClip(cardPng: string, outMp4: string, durSec: number) {
  runFfmpeg(
    ['-loop', '1', '-t', String(durSec), '-i', cardPng, '-vf', 'scale=1280:720:flags=lanczos,fps=24,format=yuv420p', '-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-t', String(durSec), outMp4],
    path.basename(outMp4),
  )
}

function makeOrbitClip(framesDir: string, overlayPng: string, outMp4: string, inputFps: number, reverse = false) {
  const pattern = path.join(framesDir, 'frame_%04d.png')
  const rev = reverse ? 'reverse,' : ''
  runFfmpeg(
    [
      '-framerate',
      String(inputFps),
      '-i',
      pattern,
      '-i',
      overlayPng,
      '-filter_complex',
      `[0:v]${rev}scale=1280:720:flags=lanczos,minterpolate=fps=24:mi_mode=blend[bg];[bg][1:v]overlay=0:0,format=yuv420p[v]`,
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-crf',
      '18',
      '-preset',
      'fast',
      outMp4,
    ],
    path.basename(outMp4),
  )
}

// 2. Build individual chapter clips
const cIntro = path.join(WORK_DIR, 'c0_intro.mp4')
const cFinOrbit = path.join(WORK_DIR, 'c1_fin_orbit.mp4')
const cFinHold = path.join(WORK_DIR, 'c1b_fin_hold.mp4')
const cStruct2 = path.join(WORK_DIR, 'c2_struct_2story.mp4')
const cStruct1 = path.join(WORK_DIR, 'c2b_struct_main.mp4')
const cPlumb = path.join(WORK_DIR, 'c3_plumb_main.mp4')
const cHvac = path.join(WORK_DIR, 'c4_hvac_main.mp4')
const cElec = path.join(WORK_DIR, 'c5_elec_main.mp4')
const cAll2 = path.join(WORK_DIR, 'c6_all_2story.mp4')
const cAllOrbit = path.join(WORK_DIR, 'c7_all_orbit.mp4')
const cOutro = path.join(WORK_DIR, 'c8_outro.mp4')

makeCardClip(path.join(WORK_DIR, 'card-intro.png'), cIntro, 3.0)
// Sweep finished house from 3/4 exterior angle into hero view
makeOrbitClip(path.join(FRAMES_DIR, 'orbit-finished'), path.join(WORK_DIR, 'ov-finished.png'), cFinOrbit, 6, true)
makeStillClip(shot1, path.join(WORK_DIR, 'ov-finished.png'), cFinHold, 2.2, false)
// Full 2-story cutaway into Structural framing skeleton
makeStillClip(shot2, path.join(WORK_DIR, 'ov-structural.png'), cStruct2, 5.2, false)
// Slice into Main Floor interior so every MEP layer pops crystal-clear!
makeStillClip(shot2b, path.join(WORK_DIR, 'ov-structural.png'), cStruct1, 3.8, false)
makeStillClip(shot3b, path.join(WORK_DIR, 'ov-plumbing.png'), cPlumb, 6.8, false)
makeStillClip(shot4b, path.join(WORK_DIR, 'ov-hvac.png'), cHvac, 7.6, false)
makeStillClip(shot6, path.join(WORK_DIR, 'ov-electrical.png'), cElec, 7.8, false)
// Lift back up to full 2-story cutaway + live WebGL 3D orbit
makeStillClip(shot5, path.join(WORK_DIR, 'ov-slice.png'), cAll2, 2.4, false)
makeOrbitClip(path.join(FRAMES_DIR, 'orbit-all-mep'), path.join(WORK_DIR, 'ov-orbit.png'), cAllOrbit, 5, false)
makeCardClip(path.join(WORK_DIR, 'card-outro.png'), cOutro, 5.6)

// Helper to probe exact duration
function getDur(f: string): number {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', f], { encoding: 'utf8' })
  return Number.parseFloat(out.trim())
}

// 3. Build dedicated horizontal architectural cutaway wipe (Finished Exterior -> Structural Framing X-Ray)
// Uses universal ffmpeg `blend` / `geq` / `overlay` (works on ffmpeg 4.2+ with zero xfade dependency!)
const cWipe = path.join(WORK_DIR, 'c1c_cutaway_wipe.mp4')
const wipeDur = 1.6
runFfmpeg(
  [
    '-loop',
    '1',
    '-t',
    String(wipeDur),
    '-i',
    shot1,
    '-loop',
    '1',
    '-t',
    String(wipeDur),
    '-i',
    shot2,
    '-loop',
    '1',
    '-t',
    String(wipeDur),
    '-i',
    path.join(WORK_DIR, 'ov-structural.png'),
    '-filter_complex',
    `[0:v]scale=1280:720:flags=lanczos,fps=24,format=rgba[a];` +
      `[1:v]scale=1280:720:flags=lanczos,fps=24,format=rgba[b];` +
      `[a][b]blend=all_expr='if(lt(X,W*(T/${wipeDur})),B,A)'[wiped];` +
      `color=c=0x38bdf8@0.9:s=4x720:r=24:d=${wipeDur}[bar];` +
      `[wiped][bar]overlay=x='W*(t/${wipeDur})-2':y=0:shortest=1[wbar];` +
      `[wbar][2:v]overlay=0:0,format=yuv420p[v]`,
    '-map',
    '[v]',
    '-c:v',
    'libx264',
    '-crf',
    '18',
    '-preset',
    'fast',
    '-t',
    String(wipeDur),
    cWipe,
  ],
  'Rendering glowing cyan architectural cutaway wipe (Finished -> Structural X-Ray)',
)

// Helper: stitch clip sequence with smooth alpha crossfades (ffmpeg 4.2+ compatible!)
const clips: Array<{ file: string; fadeDur: number }> = [
  { file: cIntro, fadeDur: 0.5 },
  { file: cFinOrbit, fadeDur: 0.4 },
  { file: cFinHold, fadeDur: 0.25 },
  { file: cWipe, fadeDur: 0.15 },
  { file: cStruct2, fadeDur: 0.7 },
  { file: cStruct1, fadeDur: 0.75 },
  { file: cPlumb, fadeDur: 0.75 },
  { file: cHvac, fadeDur: 0.75 },
  { file: cElec, fadeDur: 0.75 },
  { file: cAll2, fadeDur: 0.35 },
  { file: cAllOrbit, fadeDur: 0.75 },
  { file: cOutro, fadeDur: 0 },
]

const inputs: string[] = []
for (const c of clips) {
  inputs.push('-i', c.file)
}

const durs = clips.map((c) => getDur(c.file))
let totalTimeline = durs[0]!
const starts: number[] = [0]
for (let i = 1; i < clips.length; i++) {
  const prevFade = clips[i - 1]!.fadeDur
  const s = totalTimeline - prevFade
  starts.push(s)
  totalTimeline = s + durs[i]!
}

const filterParts: string[] = [`color=c=0x070b12:s=1280x720:r=24:d=${totalTimeline.toFixed(3)}[bg0]`]
let curBase = '[bg0]'
for (let i = 0; i < clips.length; i++) {
  const fi = `f${i}`
  const nextBase = i === clips.length - 1 ? '[vout]' : `[bg${i + 1}]`
  if (i === 0) {
    filterParts.push(`[0:v]setpts=PTS-STARTPTS,format=yuva420p[${fi}]`)
  } else {
    const prevFade = clips[i - 1]!.fadeDur
    filterParts.push(
      `[${i}:v]format=yuva420p,fade=t=in:st=0:d=${prevFade.toFixed(3)}:alpha=1,setpts=PTS-STARTPTS+${starts[i]!.toFixed(3)}/TB[${fi}]`,
    )
  }
  filterParts.push(`${curBase}[${fi}]overlay=eof_action=pass:shortest=0${nextBase}`)
  curBase = nextBase
}

const silentMp4 = path.join(ASSETS_DIR, 'aymeric-house-4trade-cutaway-silent.mp4')
runFfmpeg(
  [
    ...inputs,
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[vout]',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '19',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    silentMp4,
  ],
  'Stitching final Aymeric House cutaway showcase MP4',
)

const totalDur = getDur(silentMp4)
console.log(`[VIDEO] Built ${silentMp4} (${totalDur.toFixed(1)}s, ${(fs.statSync(silentMp4).size / 1024 / 1024).toFixed(2)} MB)`)

// 4. Generate 640px palette-optimized preview GIF (focused on the finished -> cutaway -> 4-layer reveal highlight!)
const outGif = path.join(ASSETS_DIR, 'aymeric-house-4trade-cutaway.gif')
runFfmpeg(
  [
    '-ss',
    '7.5',
    '-t',
    '32',
    '-i',
    silentMp4,
    '-vf',
    'fps=10,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3',
    '-loop',
    '0',
    outGif,
  ],
  'Generating palette-optimized 640px GIF preview',
)
console.log(`[GIF] Built ${outGif} (${(fs.statSync(outGif).size / 1024 / 1024).toFixed(2)} MB)`)
