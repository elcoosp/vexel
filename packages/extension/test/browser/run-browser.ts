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
 *
 * M174 (milestones/M174.md): "scope all surfaces" + "Regression guard
 * additions" — the sweep covers EVERY surface the M174 registry registers
 * (all seven MV3 pages, the M30 gallery and the stamped AI-Mode overlay),
 * and `VEXEL_AXE_REPORT=1` writes `docs/a11y/axe-results.json` (the
 * `vexel.axe-report/v1` artifact) for the conformance engine
 * (`packages/core/src/a11y-conformance.ts`): any serious/critical
 * violation becomes an open remediation finding and fails
 * `pnpm a11y:report`.
 */
interface AxeViolationRow {
  id: string
  impact?: string
  nodes: number
  /** Sample targets (first node) for remediation traceability. */
  targets?: readonly string[]
}

async function runAxe(page: Page, include?: readonly string[]): Promise<AxeViolationRow[]> {
  await page.addScriptTag({ content: AXE_SOURCE })
  // Context scoping (M174): the content overlay is audited ONLY where Vexel
  // stamped its UI ([data-vexel-ui] hosts + the rail root) — the host
  // page's own DOM (Google's) is outside Vexel's control and outside the
  // plan's responsibility (ROADMAP principle 4: only the adapter knows the
  // site). Extension pages sweep the whole document (context = document).
  // axe.run(context, options) — the context is the FIRST argument; an
  // include selector is a path (array of selectors) per element.
  const options = JSON.stringify({
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
  })
  const axeResult = (await page.evaluate(
    include
      ? 'axe.run({ include: ' + JSON.stringify(include.map((s) => [s])) + ' }, ' + options + ')'
      : 'axe.run(document, ' + options + ')'
  )) as {
    violations: Array<{ impact?: string; id: string; nodes: Array<{ target: string[] }> }>
  }
  return axeResult.violations
    .map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.length,
      targets: v.nodes[0]?.target.slice(0, 3) ?? [],
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

async function expectNoSeriousViolations(page: Page, surface: string): Promise<void> {
  const violations = await runAxe(page)
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
  if (serious.length > 0) {
    throw new Error(
      surface +
        ' axe serious/critical: ' +
        serious.map((v) => v.id + ' (' + v.nodes + ')').join(', ')
    )
  }
}

/** The registered MV3 pages the sweep loads by URL (M174 registry order). */
const AXE_PAGES: ReadonlyArray<{ id: string; file: string; waitFor: string }> = [
  { id: 'popup', file: 'popup.html', waitFor: 'body' },
  { id: 'options', file: 'options.html', waitFor: 'body' },
  { id: 'side-panel', file: 'side-panel.html', waitFor: 'body' },
  { id: 'devtools-panel', file: 'devtools-panel.html', waitFor: 'body' },
  // The M21 visible pick window: the UI is rendered by renderPickUi().
  { id: 'fs-host', file: 'fs-host.html?mode=pick', waitFor: '#fs-pick' },
  { id: 'deep-link', file: 'deep-link.html', waitFor: 'body' },
]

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

      // M31/M174 axe gate over the content overlay: the fixture page with
      // Vexel's stamped UI (the ai-mode-overlay surface in the registry).
      const axeArtifact = {
        schema: 'vexel.axe-report/v1',
        generatedBy: 'packages/extension/test/browser/run-browser.ts (VEXEL_AXE_REPORT=1)',
        surfaces: [] as Array<{ surface: string; violations: AxeViolationRow[] }>,
      }
      try {
        const stamped = await page.evaluate(
          `document.querySelectorAll('[data-vexel-ui="true"], #vexel-toc-host').length`
        )
        if (stamped === 0) throw new Error('no Vexel UI stamped for the overlay sweep')
        const violations = await runAxe(page, ['[data-vexel-ui="true"]', '#vexel-toc-host'])
        axeArtifact.surfaces.push({ surface: 'ai-mode-overlay', violations })
        const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
        if (serious.length > 0)
          throw new Error(
            'ai-mode-overlay axe serious/critical: ' +
              serious.map((v) => v.id + ' (' + String(v.nodes) + ')').join(', ')
          )
        record('axe: 0 serious/critical on the ai-mode-overlay surface', tag)
      } catch (err) {
        record('axe: 0 serious/critical on the ai-mode-overlay surface', tag, err)
      }

      // M174 "scope all surfaces": every registered MV3 page. MV3 pages run
      // script-src 'self': bypass CSP via CDP BEFORE each navigation so the
      // test instrumentation (axe only) can inject — the shipped pages
      // themselves are unchanged.
      try {
        const swUrl = chrome.serviceWorkers()[0]?.url() ?? ''
        const extId = swUrl.match(/chrome-extension:\/\/([^/]+)/)?.[1]
        if (!extId) throw new Error('no extension id for the axe sweep')
        for (const surface of AXE_PAGES) {
          const sweep = await chrome.newPage()
          try {
            const cdp = await chrome.newCDPSession(sweep)
            await cdp.send('Page.setBypassCSP', { enabled: true })
            await sweep.goto('chrome-extension://' + extId + '/' + surface.file)
            await sweep.waitForSelector(surface.waitFor, { timeout: 10000 })
            // Async mounts settle (options/side-panel hydrate after load).
            await sweep.waitForTimeout(300)
            const violations = await runAxe(sweep)
            axeArtifact.surfaces.push({ surface: surface.id, violations })
            const serious = violations.filter(
              (v) => v.impact === 'serious' || v.impact === 'critical'
            )
            if (serious.length > 0) {
              throw new Error(
                surface.id +
                  ' axe serious/critical: ' +
                  serious.map((v) => v.id + ' (' + String(v.nodes) + ')').join(', ')
              )
            }
            record('axe: 0 serious/critical on the ' + surface.id + ' surface', tag)
          } catch (err) {
            record('axe: 0 serious/critical on the ' + surface.id + ' surface', tag, err)
          } finally {
            await sweep.close()
          }
        }
      } catch (err) {
        record('axe: 0 serious/critical surface sweep', tag, err)
      }

      // M31 axe gate, the M30 component gallery (every primitive in its
      // interactive states), served by the testkit gallery server.
      let galleryServer: { close(): void } | null = null
      try {
        await buildGallery()
        const gallery = await serveGallery()
        galleryServer = gallery
        const page = await chrome.newPage()
        await page.goto(gallery.origin + '/gallery.html', { waitUntil: 'load' })
        await page.waitForSelector('vx-button', { timeout: 10000 })
        const violations = await runAxe(page)
        axeArtifact.surfaces.push({ surface: 'component-gallery', violations })
        await expectNoSeriousViolations(page, 'gallery')
        record('axe: 0 serious/critical on the M30 gallery', tag)
      } catch (err) {
        record('axe: 0 serious/critical on the M30 gallery', tag, err)
      } finally {
        galleryServer?.close()
      }

      // M174: persist the machine-readable sweep artifact for the
      // conformance engine (registry-ordered, rule-sorted — deterministic).
      if (process.env['VEXEL_AXE_REPORT'] === '1') {
        const reportPath = path.join(ROOT, 'docs', 'a11y', 'axe-results.json')
        fs.mkdirSync(path.dirname(reportPath), { recursive: true })
        fs.writeFileSync(reportPath, JSON.stringify(axeArtifact, null, 2) + '\n')
        console.log('axe report written: ' + reportPath)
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
