// @ts-nocheck
/**
 * Fast, targeted capture of clean 3D + Schedule split views for:
 *  - Structural: IRC Audit (0/0) + Priced BOM ($42,097)
 *  - Plumbing: 3D Manifold Cutaway + IPC Audit + Priced BOM
 *  - HVAC: 3D Air Handler Cutaway + Manual J + IMC Audit + Priced BOM
 *  - Electrical: 3D Panel Interior (Full Open + Zoom Breakers & Lugs + Cover On)
 *                + Balanced Panel Schedule + NEC Audit + Takeoff & Cost BOM
 *
 * Always guarantees Left Pane = 3D Aymeric House and Right Pane = Trade Schedule.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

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
const SCRATCH_DIR = process.env.PASCAL_MEDIA_SCRATCH_DIR || path.join(os.tmpdir(), 'pascal-mep-media')
const OUT_DIR = path.join(SCRATCH_DIR, 'deepdive_clean')
fs.mkdirSync(OUT_DIR, { recursive: true })

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function ensureLeftPaneIs3D(page: any) {
  await page.evaluate(() => {
    for (const b of [...document.querySelectorAll('button')]) {
      const r = b.getBoundingClientRect()
      if (r.left < 600 && r.top < 110 && (b.textContent || '').trim() === '3D') {
        ;(b as HTMLElement).click()
        return
      }
    }
  })
  await sleep(600)
}

async function dismissHints(page: any) {
  await page.evaluate(() => {
    for (const b of [...document.querySelectorAll('button')]) {
      const container = b.parentElement
      if (!container) continue
      const txt = (container.textContent || '').trim()
      if (/Pan/i.test(txt) && /Rotate/i.test(txt) && /Zoom/i.test(txt) && b.getBoundingClientRect().width < 40) {
        ;(b as HTMLElement).click()
      }
    }
  })
}

async function selectLevel(page: any, levelLabel: string) {
  await page.evaluate((lbl: string) => {
    const spans = [...document.querySelectorAll('span')].filter((s) => s.textContent?.trim() === lbl)
    for (const s of spans) {
      const btn = s.closest('button')
      if (!btn) continue
      const r = btn.getBoundingClientRect()
      if (r.top < 320 && r.width > 35 && r.height > 18) {
        ;(btn as HTMLElement).click()
        return
      }
    }
  }, levelLabel)
}

async function setWallMode(page: any, target: 'Full height' | 'Low') {
  for (let i = 0; i < 4; i++) {
    const cur = await page.evaluate((want: string) => {
      for (const b of [...document.querySelectorAll('button')]) {
        const t = (b.textContent || '').trim()
        if (/^(Full height|Cutaway|Low|Translucent)$/i.test(t)) {
          if (t.toLowerCase() !== want.toLowerCase()) ;(b as HTMLElement).click()
          return t
        }
      }
      return null
    }, target)
    if (cur && cur.toLowerCase() === target.toLowerCase()) return
    await sleep(250)
  }
}

async function openTradeSchedule(page: any, pluginName: string, scheduleBtnRegex: RegExp) {
  // Open Plugins drawer
  for (let attempt = 0; attempt < 3; attempt++) {
    const hasPluginBtn = await page.evaluate(
      (name: string) =>
        [...document.querySelectorAll('button')].some(
          (b) => b.getBoundingClientRect().left < 400 && new RegExp(`^${name}$`, 'i').test((b.textContent || '').trim()),
        ),
      pluginName,
    )
    if (hasPluginBtn) break
    await page.evaluate(() => {
      for (const b of [...document.querySelectorAll('button')]) {
        if (b.getBoundingClientRect().left < 140 && /^plugins$/i.test((b.textContent || '').trim())) {
          ;(b as HTMLElement).click()
          break
        }
      }
    })
    await sleep(600)
  }

  // Click plugin
  await page.evaluate((name: string) => {
    for (const b of [...document.querySelectorAll('button')]) {
      if (b.getBoundingClientRect().left < 400 && new RegExp(`^${name}$`, 'i').test((b.textContent || '').trim())) {
        ;(b as HTMLElement).click()
        return
      }
    }
  }, pluginName)

  // Wait up to 12s for schedule button
  await page
    .waitForFunction(
      (src: string) => {
        const re = new RegExp(src, 'i')
        return [...document.querySelectorAll('button')].some(
          (b) => b.getBoundingClientRect().left < 560 && re.test((b.textContent || '').trim()),
        )
      },
      { timeout: 12000 },
      scheduleBtnRegex.source,
    )
    .catch(() => {})
  await sleep(300)

  const clickedSched = await page.evaluate((src: string) => {
    const re = new RegExp(src, 'i')
    for (const b of [...document.querySelectorAll('button')]) {
      if (b.getBoundingClientRect().left < 560 && re.test((b.textContent || '').trim())) {
        ;(b as HTMLElement).click()
        return (b.textContent || '').trim()
      }
    }
    return null
  }, scheduleBtnRegex.source)
  console.log(`  [${pluginName}] schedule clicked:`, clickedSched)
  await sleep(2000)

  // Close left drawer (X button at x=460..540, y=40..100)
  await page.evaluate(() => {
    for (const b of [...document.querySelectorAll('button')]) {
      const r = b.getBoundingClientRect()
      if (r.left > 430 && r.left < 550 && r.top > 35 && r.top < 110 && r.width < 42 && r.height < 42) {
        ;(b as HTMLElement).click()
        return
      }
    }
  })
  await sleep(600)
  await ensureLeftPaneIs3D(page)
  await dismissHints(page)
}

async function clickRightTab(page: any, re: RegExp, waitMs = 1200) {
  const clicked = await page.evaluate((src: string) => {
    const pat = new RegExp(src, 'i')
    const btns = [...document.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().left > 650)
    for (const b of btns) {
      const t = (b.textContent || '').trim()
      if (pat.test(t)) {
        ;(b as HTMLElement).click()
        return t
      }
    }
    return null
  }, re.source)
  console.log(`    tab:`, clicked)
  await sleep(waitMs)
  return clicked
}

async function dumpRightText(page: any) {
  return page.evaluate(() => {
    const rightNodes = [...document.querySelectorAll('h1,h2,h3,strong,button,td,th,div')]
      .filter((el) => el.getBoundingClientRect().left > 750 && el.children.length === 0)
      .map((el) => (el.textContent || '').trim())
      .filter(Boolean)
    return rightNodes.slice(0, 120)
  })
}

const report: Record<string, any> = {}

await withBrowser(
  async (browser: any) => {
    const page = await browser.newPage()
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })

    // Load full 4-trade Aymeric House ONCE (fast! no 4x reloads!)
    const url = `${BASE_URL}/project/aymeric-shot-5-all-mep`
    console.log(`[LOAD] ${url}`)
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
    await page
      .waitForFunction(() => document.querySelectorAll('canvas').length > 0 && document.body.innerText.length > 80, {
        timeout: 25000,
      })
      .catch(() => {})
    await sleep(2500)
    await ensureLeftPaneIs3D(page)
    await selectLevel(page, 'Floor 2')
    await setWallMode(page, 'Low')
    await dismissHints(page)
    await sleep(14000)
    await dismissHints(page)

    // --- 1. STRUCTURAL ---
    await openTradeSchedule(page, 'Structural', /Schedule & Audit/i)
    await clickRightTab(page, /^IRC Audit/i, 1000)
    await page.screenshot({ path: path.join(OUT_DIR, '01-structural-audit.png') })
    report.structuralAudit = await dumpRightText(page)

    await clickRightTab(page, /^Priced BOM/i, 1000)
    await page.screenshot({ path: path.join(OUT_DIR, '02-structural-bom.png') })
    report.structuralBom = await dumpRightText(page)

    // --- 2. PLUMBING ---
    await openTradeSchedule(page, 'Plumbing', /^Open Schedule$/i)
    await clickRightTab(page, /^3D Manifold Cutaway$/i, 2400)
    await page.screenshot({ path: path.join(OUT_DIR, '03-plumbing-manifold.png') })

    await clickRightTab(page, /^IPC Audit/i, 1000)
    await page.screenshot({ path: path.join(OUT_DIR, '04-plumbing-audit.png') })
    report.plumbingAudit = await dumpRightText(page)

    await clickRightTab(page, /^BOM \(/i, 1000)
    await page.screenshot({ path: path.join(OUT_DIR, '05-plumbing-bom.png') })
    report.plumbingBom = await dumpRightText(page)

    // --- 3. HVAC ---
    await openTradeSchedule(page, 'HVAC', /^Open Schedule$/i)
    await clickRightTab(page, /^3D Air Handler Cutaway$/i, 2400)
    await page.screenshot({ path: path.join(OUT_DIR, '06-hvac-cutaway.png') })

    await clickRightTab(page, /^Manual J/i, 1000)
    await page.screenshot({ path: path.join(OUT_DIR, '07-hvac-manualj.png') })

    await clickRightTab(page, /^IMC Audit/i, 1000)
    await page.screenshot({ path: path.join(OUT_DIR, '08-hvac-audit.png') })
    report.hvacAudit = await dumpRightText(page)

    await clickRightTab(page, /^BOM \(/i, 1000)
    await page.screenshot({ path: path.join(OUT_DIR, '09-hvac-bom.png') })
    report.hvacBom = await dumpRightText(page)

    // --- 4. ELECTRICAL (Breaker Box + Schedule + Audit + Takeoff BOM!) ---
    await openTradeSchedule(page, 'Electrical', /^Open Schedule$/i)

    await clickRightTab(page, /^Panel Schedule$/i, 1200)
    await page.screenshot({ path: path.join(OUT_DIR, '10-electrical-schedule.png') })
    report.electricalSchedule = await dumpRightText(page)

    await clickRightTab(page, /^Panel Interior \(3D\)$/i, 2800)
    await clickRightTab(page, /^Full Open Panel$/i, 1200)
    await page.screenshot({ path: path.join(OUT_DIR, '11-electrical-panel-full.png') })

    await clickRightTab(page, /^Zoom: Breakers & Lugs$/i, 1200)
    await page.screenshot({ path: path.join(OUT_DIR, '12-electrical-panel-breakers.png') })

    await clickRightTab(page, /^Panel Cover On$/i, 1200)
    await page.screenshot({ path: path.join(OUT_DIR, '13-electrical-panel-cover.png') })

    await clickRightTab(page, /^NEC Audit/i, 1200)
    await page.screenshot({ path: path.join(OUT_DIR, '14-electrical-audit.png') })
    report.electricalAudit = await dumpRightText(page)

    await clickRightTab(page, /^Takeoff & Cost$/i, 1200)
    await page.screenshot({ path: path.join(OUT_DIR, '15-electrical-bom.png') })
    report.electricalBom = await dumpRightText(page)

    fs.writeFileSync(path.join(SCRATCH_DIR, 'deepdive_clean_report.json'), JSON.stringify(report, null, 2))
    console.log('\n[DONE] Captured all 15 clean split-screen screenshots in one session!')
  },
  {
    headless: true,
    args: ['--use-gl=angle', '--use-angle=gl-egl', '--enable-webgl', '--ignore-gpu-blocklist'],
  },
)
