// @ts-nocheck
/**
 * Captures fully-settled live Pascal Editor screenshots and smooth WebGL 3D orbit
 * frame sequences for the Aymeric House Cutaway & 4-Trade MEP Media Kit.
 *
 * Uses deterministic `try / finally` browser teardown + hardware EGL to guarantee
 * zero orphan headless browser processes.
 */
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

const BASE_URL = process.env.PASCAL_BASE_URL || 'http://localhost:13210'
const KERNEL_DIR = fileURLToPath(new URL('..', import.meta.url))
const SHOTS_DIR = path.join(KERNEL_DIR, 'assets', 'screenshots')
const SCRATCH_DIR = process.env.PASCAL_MEDIA_SCRATCH_DIR || path.join(os.tmpdir(), 'pascal-mep-media')
const FRAMES_DIR = process.env.PASCAL_VIDEO_FRAMES_DIR || path.join(SCRATCH_DIR, 'video_frames')

fs.mkdirSync(SHOTS_DIR, { recursive: true })
fs.mkdirSync(FRAMES_DIR, { recursive: true })

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function dismissChrome(page: any) {
  await page.evaluate(() => {
    // 1. Close left Build/Plugin sidebar ("X" button next to "Build" header)
    const allButtons = [...document.querySelectorAll('button')]
    for (const b of allButtons) {
      const container = b.parentElement
      if (!container) continue
      const txt = (container.textContent || '').trim()
      if (/^(Build|Scene|Paint|Items|Settings|Plugins)$/i.test(txt) && b.getBoundingClientRect().width < 40) {
        ;(b as HTMLElement).click()
      }
      // 2. Close Pan / Rotate / Zoom hint pill
      if (/Pan/i.test(txt) && /Rotate/i.test(txt) && /Zoom/i.test(txt) && b.getBoundingClientRect().width < 40) {
        ;(b as HTMLElement).click()
      }
    }
  })
}

async function selectLevel(page: any, levelLabel: string) {
  return page.evaluate((lbl: string) => {
    const spans = [...document.querySelectorAll('span')].filter((s) => s.textContent?.trim() === lbl)
    for (const s of spans) {
      const btn = s.closest('button')
      if (!btn) continue
      const r = btn.getBoundingClientRect()
      if (r.top < 320 && r.width > 35 && r.height > 18) {
        ;(btn as HTMLElement).click()
        return { text: btn.textContent?.trim(), left: Math.round(r.left), top: Math.round(r.top) }
      }
    }
    return null
  }, levelLabel)
}

async function setWallMode(page: any, target: 'Full height' | 'Low') {
  for (let i = 0; i < 5; i++) {
    const cur = await page.evaluate((want: string) => {
      for (const b of [...document.querySelectorAll('button')]) {
        const t = (b.textContent || '').trim()
        if (/^(Full height|Cutaway|Low|Translucent)$/i.test(t)) {
          if (t.toLowerCase() !== want.toLowerCase()) {
            ;(b as HTMLElement).click()
          }
          return t
        }
      }
      return null
    }, target)
    if (cur && cur.toLowerCase() === target.toLowerCase()) return cur
    await sleep(350)
  }
  return null
}

async function waitForSettle(page: any, waitMs: number) {
  await page.waitForFunction(() => document.body.innerText.includes('Main floor') || document.body.innerText.includes('Level'), {
    timeout: 25000,
  }).catch(() => {})
  await sleep(waitMs)
}

async function captureOrbitSequence(
  page: any,
  prefix: string,
  frameCount: number,
  totalDx: number,
  totalDy: number,
  startX = 820,
  startY = 460,
) {
  const dir = path.join(FRAMES_DIR, prefix)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })

  // Capture initial frame 0
  await page.screenshot({ path: path.join(dir, 'frame_0000.png') })

  if (frameCount <= 1) return dir

  // Smooth right-click drag orbit in small increments so Three.js damping renders crisp frames
  await page.mouse.move(startX, startY)
  await page.mouse.down({ button: 'right' })
  for (let i = 1; i < frameCount; i++) {
    const t = i / (frameCount - 1)
    // Smoothstep easing for cinematic acceleration/deceleration
    const ease = t * t * (3 - 2 * t)
    const x = startX + totalDx * ease
    const y = startY + totalDy * ease
    await page.mouse.move(x, y, { steps: 2 })
    await sleep(45)
    const fname = `frame_${String(i).padStart(4, '0')}.png`
    await page.screenshot({ path: path.join(dir, fname) })
  }
  await page.mouse.up({ button: 'right' })
  console.log(`[ORBIT] Captured ${frameCount} frames -> ${dir}`)
  return dir
}

async function openSceneClean(
  page: any,
  sceneId: string,
  levelLabel: string | null,
  wallMode: 'Full height' | 'Low',
  settleMs: number,
) {
  const url = `${BASE_URL}/project/${sceneId}`
  console.log(`\n[CAPTURE] Loading ${url} (level=${levelLabel ?? 'default'}, walls=${wallMode})`)
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
  await page
    .waitForFunction(() => document.querySelectorAll('canvas').length > 0 && document.body.innerText.length > 80, {
      timeout: 25000,
    })
    .catch(() => {})
  await sleep(2500)
  await dismissChrome(page)
  await sleep(300)
  if (levelLabel) {
    const picked = await selectLevel(page, levelLabel)
    console.log('  Level picked:', picked)
  }
  await setWallMode(page, wallMode)
  await dismissChrome(page)
  console.log(`  Waiting ${(settleMs / 1000).toFixed(1)}s for 100% wall CSG & asset settle...`)
  await sleep(settleMs)
  // Double-ensure toast didn't reopen
  await dismissChrome(page)
  await sleep(400)
}

async function openPluginSidebar(page: any, exactName: string) {
  const listOpen = await page.evaluate(() =>
    [...document.querySelectorAll('button')].some((b) => /browse plugins/i.test(b.textContent || '')),
  )
  if (!listOpen) {
    await page.evaluate(() => {
      for (const b of [...document.querySelectorAll('button')]) {
        if (/^plugins$/i.test((b.textContent || '').trim())) {
          ;(b as HTMLElement).click()
          break
        }
      }
    })
    await sleep(500)
  }
  await page.evaluate((name: string) => {
    for (const b of [...document.querySelectorAll('button')]) {
      if (new RegExp(`^${name}$`, 'i').test((b.textContent || '').trim())) {
        ;(b as HTMLElement).click()
        break
      }
    }
  }, exactName)
  await sleep(1400)
}

await withBrowser(
  async (browser: any) => {
    const page = await browser.newPage()
    // 16:9 1600x900 viewport for crisp HD screenshots & 1280x720 video downscaling
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })
    const pageErrors: string[] = []
    page.on('pageerror', (err: any) => pageErrors.push(String(err)))

    // === 1. Aymeric House: Finished Exterior (Solid Walls + Roofs, 0 MEP) ===
    await openSceneClean(page, 'aymeric-shot-1-finished', 'Roof', 'Full height', 24000)
    await page.screenshot({ path: path.join(SHOTS_DIR, '01-aymeric-finished-exterior.png') })
    console.log('  SAVED 01-aymeric-finished-exterior.png')
    // Record smooth live WebGL intro orbit (36 frames -> gentle sweep across finished house)
    await captureOrbitSequence(page, 'orbit-finished', 36, 150, -18)

    // === 2. Aymeric House: Cutaway Layer 1 — Structural (IRC) ===
    await openSceneClean(page, 'aymeric-shot-2-structural', 'Floor 2', 'Low', 24000)
    await page.screenshot({ path: path.join(SHOTS_DIR, '02-aymeric-cutaway-structural.png') })
    console.log('  SAVED 02-aymeric-cutaway-structural.png')

    // === 3. Aymeric House: Cutaway Layer 2 — + Plumbing (IPC) ===
    await openSceneClean(page, 'aymeric-shot-3-plumbing', 'Floor 2', 'Low', 24000)
    await page.screenshot({ path: path.join(SHOTS_DIR, '03-aymeric-layer-plumbing.png') })
    console.log('  SAVED 03-aymeric-layer-plumbing.png')

    // === 4. Aymeric House: Cutaway Layer 3 — + Dual-Wing HVAC (IMC) ===
    await openSceneClean(page, 'aymeric-shot-4-hvac', 'Floor 2', 'Low', 24000)
    await page.screenshot({ path: path.join(SHOTS_DIR, '04-aymeric-layer-hvac.png') })
    console.log('  SAVED 04-aymeric-layer-hvac.png')

    // === 5. Aymeric House: Cutaway Layer 4 — All 4 Trades Coordinated (+ Electrical NEC) ===
    await openSceneClean(page, 'aymeric-shot-5-all-mep', 'Floor 2', 'Low', 24000)
    await page.screenshot({ path: path.join(SHOTS_DIR, '05-aymeric-layer-electrical-all4.png') })
    console.log('  SAVED 05-aymeric-layer-electrical-all4.png')

    // === 6. Aymeric House: Main Floor Story Slice (Inside Ground Floor MEP) ===
    await selectLevel(page, 'Main floor')
    await sleep(2200)
    await page.screenshot({ path: path.join(SHOTS_DIR, '06-aymeric-main-floor-slice.png') })
    console.log('  SAVED 06-aymeric-main-floor-slice.png')

    // Lift back to Floor 2 and capture dramatic 72-frame live WebGL 3D orbit around all 4 MEP trades!
    await selectLevel(page, 'Floor 2')
    await sleep(1800)
    await captureOrbitSequence(page, 'orbit-all-mep', 72, -320, 22)

    // Capture live UI audit badge proof on Aymeric House
    await openPluginSidebar(page, 'Structural')
    await page.screenshot({ path: path.join(SHOTS_DIR, '07-aymeric-audit-structural.png') })
    console.log('  SAVED 07-aymeric-audit-structural.png')

    // === 8-10. Bonus Visual Check Gallery on 3 Additional Flagship Architectures ===
    await openSceneClean(page, 'pascal-demo-wawa-house', null, 'Low', 14000)
    await page.screenshot({ path: path.join(SHOTS_DIR, '08-wawa-house-4trade.png') })
    console.log('  SAVED 08-wawa-house-4trade.png')

    await openSceneClean(page, 'pascal-demo-farmhouse', 'Floor 1', 'Low', 16000)
    await page.screenshot({ path: path.join(SHOTS_DIR, '09-farmhouse-4trade.png') })
    console.log('  SAVED 09-farmhouse-4trade.png')

    await openSceneClean(page, 'pascal-demo-dental-office', null, 'Low', 12000)
    await page.screenshot({ path: path.join(SHOTS_DIR, '10-dental-office-commercial.png') })
    console.log('  SAVED 10-dental-office-commercial.png')

    console.log(`\n[DONE] Captured 10 high-res screenshots + 2 live WebGL orbit sequences. Page errors: ${pageErrors.length}`)
    if (pageErrors.length > 0) console.log(pageErrors.slice(0, 5))
  },
  {
    headless: true,
    args: ['--use-gl=angle', '--use-angle=gl-egl', '--enable-webgl', '--ignore-gpu-blocklist'],
  },
)
