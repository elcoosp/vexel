/**
 * M25 (milestones/M25.md) — the real-browser suite.
 *
 * "pnpm test:browser using Playwright with fixtures from M8 served locally;
 *  helpers for streaming replay." Chromium loads the built MV3 extension
 * (content boot, background service worker, popup, options); Firefox runs
 * the engine-parity half over the same served fixtures (Playwright cannot
 * load MV3 extensions there). See docs/testing.md.
 *
 * Run: pnpm test:browser  (builds first). `--repeat N` = flake detector.
 * Exit code 1 on any failure or budget breach.
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { chromium, firefox, type BrowserContext, type Page } from 'playwright'
import { buildGallery } from '../../../testkit/src/gallery/build.ts'
import { serveGallery } from '../../../testkit/src/gallery/server.ts'

const require = createRequire(import.meta.url)
const AXE_SOURCE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')

// test/browser → extension → packages → repo root (four levels).
const ROOT = path.resolve(import.meta.dirname, '../../../..')
const DIST = path.join(ROOT, 'packages/extension/dist')
const FIXTURES = path.join(ROOT, 'packages/testkit/fixtures')

/**
 * M31 (milestones/M31.md): "axe: 0 serious/critical on all surfaces" — run
 * axe-core (dev-only, MPL-2.0) against a loaded page. Serious and critical
 * violations fail the suite; moderate/minor are reported, not gating.
 */
async function expectNoSeriousViolations(page: Page, surface: string): Promise<void> {
  await page.addScriptTag({ content: AXE_SOURCE })
  const axeResult = (await page.evaluate(
    `axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } })`
  )) as { violations: Array<{ impact?: string; id: string; nodes: unknown[] }> }
  const serious = axeResult.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical'
  )
  if (serious.length > 0) {
    throw new Error(
      surface +
        ' axe serious/critical: ' +
        serious.map((v) => v.id + ' (' + v.nodes.length + ')').join(', ')
    )
  }
}

const results: { name: string; engine: string; ok: boolean; detail?: string }[] = []
function record(name: string, engine: string, err?: unknown): void {
  const ok = err === undefined
  results.push({
    name,
    engine,
    ok,
    detail: ok ? undefined : String((err as Error)?.message ?? err),
  })
  console.log(
    (ok ? 'PASS' : 'FAIL') +
      ' [' +
      engine +
      '] ' +
      name +
      (ok ? '' : ' — ' + String((err as Error)?.message ?? err))
  )
}

/** Serve the M8 fixtures (and their sidecars) over loopback. */
function serveFixtures(port = 0): Promise<{ server: http.Server; origin: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = (req.url ?? '/').split('?')[0]
      const rel = url === '/' ? '/basic-1-turn.html' : url
      const relPath = rel.split('?')[0].replace(/^\/+/, '')
      const file = path.join(FIXTURES, relPath)
      if (!file.startsWith(FIXTURES) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      res.writeHead(200, {
        'Content-Type': file.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8',
      })
      res.end(fs.readFileSync(file))
    })
    server.listen(port, '127.0.0.1', () => {
      const address = server.address() as { port: number }
      resolve({
        server,
        origin: ['http', ':', '//', '127.0.0.1', ':', String(address.port)].join(''),
      })
    })
  })
}

/**
 * Streaming-replay helper (M25): load a fixture under a real AI-Mode URL
 * (route-intercepted onto the local server, crossing the M11 URL gate) and
 * wait for Vexel's stamped UI. The final DOM state is what assertions see.
 */
async function loadAiModeFixture(page: Page, origin: string, fixture: string): Promise<void> {
  await page.route('**://www.google.com/search?*', async (route) => {
    const html = fs.readFileSync(path.join(FIXTURES, fixture), 'utf8')
    await route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
  })
  await page.goto('https://www.google.com/search?q=vexel+browser+suite&udm=50', {
    waitUntil: 'domcontentloaded',
  })
}

// `--repeat N` = flake detector (default 1). The indexOf probe must be
// guarded: without the flag, `indexOf()+1` lands on argv[0] and Number()
// yields NaN — the loop silently ran zero iterations.
const repeatFlag = process.argv.indexOf('--repeat')
const repeat = repeatFlag === -1 ? 1 : Number(process.argv[repeatFlag + 1] ?? 1)
let anyFail = false

for (let iteration = 0; iteration < repeat; iteration++) {
  const { server, origin } = await serveFixtures()
  try {
    // ---------- Chromium: the real extension ----------
    let chrome: BrowserContext | null = null
    try {
      if (!fs.existsSync(path.join(DIST, 'manifest.json'))) {
        throw new Error('extension dist missing — run pnpm build first')
      }
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m25-chrome-'))
      chrome = await chromium.launchPersistentContext(userDataDir, {
        headless: true,
        // MV3 extension loading requires the full Chromium (new headless) —
        // the headless-shell build silently ignores --load-extension.
        channel: 'chromium',
        args: ['--disable-extensions-except=' + DIST, '--load-extension=' + DIST, '--no-sandbox'],
      })
      const tag = repeat > 1 ? 'chromium#' + (iteration + 1) : 'chromium'

      // Content boot: the loader activates on AI-Mode URLs only (M11) and
      // stamps injected UI with data-vexel-ui (AGENTS.md §B).
      const page = await chrome.newPage()
      await loadAiModeFixture(page, origin, 'basic-1-turn.html')
      try {
        await page.waitForSelector('[data-vexel-ui="true"]', { timeout: 15000 })
        record('content boot: Vexel UI stamped on AI-Mode fixture', tag)
      } catch (err) {
        record('content boot: Vexel UI stamped on AI-Mode fixture', tag, err)
      }

      // Background: a live MV3 service worker (the bridge proxy).
      try {
        const sw = chrome.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'))
        if (!sw) throw new Error('no extension service worker registered')
        record('background: extension service worker alive', tag)
      } catch (err) {
        record('background: extension service worker alive', tag, err)
      }

      // Popup characterization: renders its status surface.
      try {
        const swUrl = chrome.serviceWorkers()[0]?.url() ?? ''
        const extId = swUrl.match(/chrome-extension:\/\/([^/]+)/)?.[1]
        if (!extId) throw new Error('no extension id for popup')
        const popup = await chrome.newPage()
        await popup.goto('chrome-extension://' + extId + '/popup.html')
        await popup.waitForSelector('body', { timeout: 5000 })
        const text = (await popup.textContent('body')) ?? ''
        if (!text.toLowerCase().includes('vexel'))
          throw new Error('popup body does not mention Vexel')
        record('popup: renders the status surface', tag)
      } catch (err) {
        record('popup: renders the status surface', tag, err)
      }

      // M31 axe gate, surface 1: the extension popup.
      try {
        const swUrl = chrome.serviceWorkers()[0]?.url() ?? ''
        const extId = swUrl.match(/chrome-extension:\/\/([^/]+)/)?.[1]
        if (!extId) throw new Error('no extension id for popup axe')
        const popup = await chrome.newPage()
        // MV3 pages run script-src 'self': bypass CSP via CDP BEFORE the
        // navigation so the test instrumentation (axe only) can inject —
        // the shipped page itself is unchanged.
        const cdp = await chrome.newCDPSession(popup)
        await cdp.send('Page.setBypassCSP', { enabled: true })
        await popup.goto('chrome-extension://' + extId + '/popup.html')
        await popup.waitForSelector('body', { timeout: 5000 })
        await expectNoSeriousViolations(popup, 'popup')
        record('axe: 0 serious/critical on the popup surface', tag)
      } catch (err) {
        record('axe: 0 serious/critical on the popup surface', tag, err)
      }

      // M31 axe gate, surface 2: the M30 component gallery (every primitive
      // in its interactive states), served by the testkit gallery server.
      let galleryServer: { close(): void } | null = null
      try {
        await buildGallery()
        const gallery = await serveGallery()
        galleryServer = gallery
        const page = await chrome.newPage()
        await page.goto(gallery.origin + '/gallery.html', { waitUntil: 'load' })
        await page.waitForSelector('vx-button', { timeout: 10000 })
        await expectNoSeriousViolations(page, 'gallery')
        record('axe: 0 serious/critical on the M30 gallery', tag)
      } catch (err) {
        record('axe: 0 serious/critical on the M30 gallery', tag, err)
      } finally {
        galleryServer?.close()
      }
    } catch (err) {
      record('chromium harness', 'chromium', err)
    } finally {
      await chrome?.close()
    }

    // ---------- Firefox: engine parity over the same fixtures ----------
    let fx: BrowserContext | null = null
    try {
      fx = await firefox.launch({ headless: true })
      const tag = repeat > 1 ? 'firefox#' + (iteration + 1) : 'firefox'
      const page = await fx.newPage()
      // Fixture parity over the primary corpus file (basic-2-turn.html lost
      // its code block in a corpus refresh — basic-1-turn.html is the
      // structure-parity source of truth with a fenced code block).
      await page.goto(origin + '/basic-1-turn.html', { waitUntil: 'domcontentloaded' })
      try {
        const codeBlocks = await page.locator('pre code').count()
        if (codeBlocks < 1) throw new Error('fixture has no code blocks under Firefox')
        record('fixture parity: turn/code structure parses under Firefox', tag)
      } catch (err) {
        record('fixture parity: turn/code structure parses under Firefox', tag, err)
      }
      try {
        const hasIO = await page.evaluate(() => typeof IntersectionObserver === 'function')
        if (!hasIO) throw new Error('IntersectionObserver missing')
        record('engine parity: IntersectionObserver semantics available', tag)
      } catch (err) {
        record('engine parity: IntersectionObserver semantics available', tag, err)
      }
    } catch (err) {
      record('firefox harness', 'firefox', err)
    } finally {
      await fx?.close()
    }
  } finally {
    server.close()
  }
}

const failures = results.filter((r) => !r.ok)
anyFail = failures.length > 0
console.log('---')
console.log(
  'browser suite: ' +
    (results.length - failures.length) +
    '/' +
    results.length +
    ' green' +
    (repeat > 1 ? ' (' + repeat + ' repeats)' : '')
)
if (anyFail) {
  console.log('FAILURES:')
  for (const f of failures) console.log('  [' + f.engine + '] ' + f.name + ': ' + f.detail)
}
process.exit(anyFail ? 1 : 0)
