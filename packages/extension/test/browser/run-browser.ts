/**
 * M25 (milestones/M25.md) — the real-browser suite.
 *
 * "pnpm test:browser using Playwright with fixtures from M8 served locally;
 *  helpers for streaming replay." Chromium loads the built MV3 extension
 * (content boot, background service worker, popup, options); Firefox runs
 * the engine-parity half over the same served fixtures (Playwright cannot
 * load MV3 extensions there). See docs/testing.md.
 *
 * M25 (milestones/M25.md) — the layout-conversion stage: the three
 * layout-dependent claims PAT-07 called out (booster content-visibility,
 * diagnostic-popover positioning, pinpoint error-line highlight) are
 * asserted here against a real renderer — the linkedom DOM layer can pin
 * structure, but rects and computed styles need an engine. The popover and
 * marker half runs the REAL content→background→bridge→native-formatter
 * chain (the only syntax-diagnostics producer), so it is gated:
 *   - VEXEL_BROWSER_STRICT_FORMATTERS=1 (CI): the stage MUST run — a
 *     missing engine or bridge failure fails the suite (a gate cannot
 *     silently pass);
 *   - unset: the stage runs opportunistically when `rustfmt` answers
 *     `--version`, and is otherwise recorded as an explicit not-run row.
 *
 * Run: pnpm test:browser  (builds first; CI wraps it in xvfb-run — the
 * Chromium half runs HEADED because Chrome-for-Testing 137+ ignores
 * --load-extension in headless). `--repeat N` = flake detector.
 * Exit code 1 on any failure or budget breach.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { chromium, firefox, type Browser, type BrowserContext, type Page } from 'playwright'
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
/** M25: stages that legitimately did not run (no formatter engines, not strict). */
const notRun: string[] = []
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
async function loadAiModeFixture(page: Page, fixture: string): Promise<void> {
  await page.route('**://www.google.com/search?*', async (route) => {
    const html = fs.readFileSync(path.join(FIXTURES, fixture), 'utf8')
    await route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
  })
  await page.goto('https://www.google.com/search?q=vexel+browser+suite&udm=50', {
    waitUntil: 'domcontentloaded',
  })
}

/**
 * M25 strict-layout seam: the real bridge (the syntax-diagnostics producer).
 * The spawn recipe mirrors test/e2e/run-e2e.ts — one-off credential via
 * VEXEL_BRIDGE_TOKEN, isolated M15 state dir (a previously paired machine
 * can never skip pairing), fresh workspace root.
 */
interface BridgeHandle {
  proc: ChildProcess
  pairingCode: string
  stateDir: string
  workspaceDir: string
}

const STRICT_FORMATTERS = process.env['VEXEL_BROWSER_STRICT_FORMATTERS'] === '1'
const rustfmtAvailable = (): boolean => spawnSync('rustfmt', ['--version']).status === 0

async function startBridgeForLayout(): Promise<BridgeHandle> {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m25-bridge-state-'))
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m25-bridge-ws-'))
  const proc = spawn(process.execPath, ['packages/bridge/src/server.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      VEXEL_PORT: '49152',
      VEXEL_ROOT_DIR: workspaceDir,
      VEXEL_BRIDGE_TOKEN: randomBytes(32).toString('base64url'),
      VEXEL_STATE_DIR: stateDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const stdout = await new Promise<string>((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => {
      proc.kill('SIGKILL')
      reject(new Error('bridge startup timeout on :49152'))
    }, 8000)
    proc.stdout?.on('data', (c: Buffer) => {
      out += c.toString()
      if (out.includes('Pairing code:')) {
        clearTimeout(timer)
        resolve(out)
      }
    })
    proc.stderr?.on('data', (c: Buffer) => {
      out += c.toString()
    })
  })
  const codeMatch = stdout.match(/Pairing code: ([A-Z2-9]{4}-[A-Z2-9]{4})/)
  if (!codeMatch) {
    proc.kill('SIGKILL')
    throw new Error('bridge printed no M15 pairing code')
  }
  return { proc, pairingCode: codeMatch[1], stateDir, workspaceDir }
}

/** M15 pairing through the REAL popup UI (the one-time console code). */
async function pairExtensionThroughPopup(
  chrome: BrowserContext,
  pairingCode: string
): Promise<void> {
  const sw =
    chrome.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://')) ??
    (await chrome.waitForEvent('serviceworker', { timeout: 8000 }))
  const extId = new URL(sw.url()).host
  const popup = await chrome.newPage()
  await popup.goto('chrome-extension://' + extId + '/popup.html', { waitUntil: 'domcontentloaded' })
  await popup.locator('#pair-row.visible').waitFor({ timeout: 5000 })
  await popup.locator('#pair-input').fill(pairingCode)
  await popup.locator('#pair-btn').click()
  await popup
    .locator('#bridge-title')
    .filter({ hasText: /Local Bridge Connected/ })
    .waitFor({ timeout: 5000 })
  await popup.close()
}

// One bridge per run (the fixed :49152 port cannot rebind across repeats);
// pairing happens per iteration because each repeat gets a fresh profile.
const layoutMode: 'strict' | 'opportunistic' | 'off' = STRICT_FORMATTERS
  ? 'strict'
  : rustfmtAvailable()
    ? 'opportunistic'
    : 'off'
let layoutBridge: BridgeHandle | null = null
if (layoutMode !== 'off') {
  try {
    layoutBridge = await startBridgeForLayout()
  } catch (err) {
    if (STRICT_FORMATTERS) {
      record(
        'strict layout: bridge spawn (demanded by VEXEL_BROWSER_STRICT_FORMATTERS)',
        'chromium',
        err
      )
    } else {
      notRun.push(
        'layout conversion (popover/error-line): bridge spawn failed — ' +
          String((err as Error)?.message ?? err)
      )
    }
    layoutBridge = null
  }
} else {
  notRun.push(
    'layout conversion (popover/error-line geometry): no formatter engines on PATH and VEXEL_BROWSER_STRICT_FORMATTERS unset — the DOM layer keeps the structural pins, the geometry claims are not-run here'
  )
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
        // HEADED, under the CI job's xvfb-run. Chrome-for-Testing 137+
        // (playwright chromium ≥ chromium-1200) silently ignores
        // --load-extension in headless — the extension never registers and
        // every stage fails (verified on chromium-1200/CFT 143: the profile
        // registers zero extensions). The e2e suite runs headed under
        // xvfb-run for the same reason; the browser job wraps this script
        // the same way.
        headless: false,
        channel: 'chromium',
        args: ['--disable-extensions-except=' + DIST, '--load-extension=' + DIST, '--no-sandbox'],
      })
      const tag = repeat > 1 ? 'chromium#' + (iteration + 1) : 'chromium'

      // Content boot: the loader activates on AI-Mode URLs only (M11) and
      // stamps injected UI with data-vexel-ui (AGENTS.md §B).
      const page = await chrome.newPage()
      await loadAiModeFixture(page, 'basic-1-turn.html')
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

      // M25: pair the layout bridge early (the real M15 popup flow) so the
      // strict layout stage at the end of the half talks to a paired
      // extension through the real content→background→bridge chain.
      if (layoutBridge) {
        try {
          await pairExtensionThroughPopup(chrome, layoutBridge.pairingCode)
          record('strict layout: bridge paired via popup pairing code', tag)
        } catch (err) {
          if (STRICT_FORMATTERS) {
            record(
              'strict layout: bridge pairing (demanded by VEXEL_BROWSER_STRICT_FORMATTERS)',
              tag,
              err
            )
          } else {
            notRun.push(
              'layout conversion (popover/error-line geometry): pairing failed — ' +
                String((err as Error)?.message ?? err)
            )
          }
          layoutBridge.proc.kill()
          layoutBridge = null
        }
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

      // ---------- M25 layout conversion (1/3): the DOM booster ----------
      // PAT-07: "Virtualization, popovers and scroll behavior cannot be
      // validated without a real engine." linkedom can parse the fast-load
      // style block; only a real renderer resolves the cascade (the
      // :nth-last-of-type(-n+3) exemptions, the !important last-turn
      // override) into computed content-visibility per turn.
      {
        const boosterPage = await chrome.newPage()
        try {
          await loadAiModeFixture(boosterPage, 'long-30-turn.html')
          await boosterPage.waitForSelector('[data-vexel-ui="true"]', { timeout: 15000 })
          // The first-paint freeze (`html.vexel-booting`) holds mid turns at
          // `content-visibility: hidden !important` for 1200 ms (dom-booster);
          // the invariant pins the POST-BOOT steady state, so wait for the
          // real boot phase to end before reading the cascade.
          await boosterPage.waitForFunction(
            () => !document.documentElement.classList.contains('vexel-booting'),
            undefined,
            { timeout: 15000 }
          )
          const cv = (await boosterPage.evaluate(() => {
            const turns = Array.from(
              document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]')
            )
            const read = (el: HTMLElement): string => getComputedStyle(el).contentVisibility
            return {
              count: turns.length,
              mid: turns.length > 5 ? read(turns[5]) : 'missing',
              last: turns.length > 0 ? read(turns[turns.length - 1]) : 'missing',
              cssBlocks: document.querySelectorAll('#vexel-fast-load-css').length,
            }
          })) as { count: number; mid: string; last: string; cssBlocks: number }
          if (cv.count < 4 || cv.cssBlocks !== 1)
            throw new Error('fixture precondition failed: ' + JSON.stringify(cv))
          if (cv.mid !== 'auto')
            throw new Error(
              'mid-conversation turn must lay out with content-visibility: auto, got ' + cv.mid
            )
          if (cv.last !== 'visible')
            throw new Error('last turn must stay content-visibility: visible, got ' + cv.last)
          record(
            'booster layout: computed content-visibility auto/visible split over 30 real turns',
            tag
          )
        } catch (err) {
          record(
            'booster layout: computed content-visibility auto/visible split over 30 real turns',
            tag,
            err
          )
        } finally {
          await boosterPage.close()
        }
      }

      // ---------- M25 characterization (2/3): the palette trigger ----------
      // Real key events through the trigger seam (palette-trigger.ts): '/'
      // at input start opens the skills menu, Escape closes it (the BUG-19
      // suppress handshake), ' @' after whitespace re-opens in files mode.
      // The bridge content is NOT pinned here (it may be unpaired) — the
      // characterization pins the trigger→machine→view lifecycle.
      {
        const palettePage = await chrome.newPage()
        try {
          await loadAiModeFixture(palettePage, 'basic-1-turn.html')
          await palettePage.waitForSelector('[data-vexel-ui="true"]', { timeout: 15000 })
          await palettePage.locator('textarea[aria-label="Composer"]').click()
          const hostState = 'vexel-inline-menu-host'
          await palettePage.keyboard.type('/')
          await palettePage.waitForFunction(
            (hostId) => {
              const pop = document.getElementById(hostId)?.shadowRoot?.querySelector('.popover')
              return Boolean(pop?.classList.contains('open'))
            },
            hostState,
            { timeout: 5000 }
          )
          await palettePage.keyboard.press('Escape')
          await palettePage.waitForFunction(
            (hostId) => {
              const pop = document.getElementById(hostId)?.shadowRoot?.querySelector('.popover')
              return Boolean(pop) && !pop?.classList.contains('open')
            },
            hostState,
            { timeout: 5000 }
          )
          await palettePage.keyboard.type(' @')
          await palettePage.waitForFunction(
            (hostId) => {
              const pop = document.getElementById(hostId)?.shadowRoot?.querySelector('.popover')
              return Boolean(pop?.classList.contains('open'))
            },
            hostState,
            { timeout: 5000 }
          )
          record(
            'palette: / opens, Escape closes, " @" re-opens (real key events, shadow view)',
            tag
          )
        } catch (err) {
          record(
            'palette: / opens, Escape closes, " @" re-opens (real key events, shadow view)',
            tag,
            err
          )
        } finally {
          await palettePage.close()
        }
      }

      // ---------- M25 characterization (3/3): the onboarding tour ----------
      // The tour mounts on the first AI-Mode visit (the content-boot page
      // hosts it), skip dismisses, and the dismissal persists across pages
      // through the versioned M3 storage namespace — a real remount check,
      // not a module-level flag read.
      {
        try {
          const host = page.locator('#vexel-onboarding-host')
          await host.waitFor({ state: 'attached', timeout: 5000 })
          const chipCount = await page.evaluate(() => {
            const el = document.getElementById('vexel-onboarding-host')
            // M25 characterization over the M30/M38 tour rebuild: the chips
            // are vx-chip primitives — the click listener lives on the
            // shadow `button.chip`, so a host click never reaches it; skip
            // is the `vx-button.skip` host and its listener sits on the host.
            const chips = el?.shadowRoot?.querySelectorAll('vx-chip').length ?? 0
            const chip = el?.shadowRoot?.querySelectorAll<HTMLElement>('vx-chip')[1]
            chip?.shadowRoot?.querySelector<HTMLButtonElement>('button.chip')?.click()
            el?.shadowRoot?.querySelector<HTMLElement>('vx-button.skip')?.click()
            return chips
          })
          if (chipCount < 1) throw new Error('tour mounted without demo chips')
          await host.waitFor({ state: 'hidden', timeout: 10000 })
          const revisit = await chrome.newPage()
          try {
            await loadAiModeFixture(revisit, 'basic-1-turn.html')
            await revisit.waitForSelector('[data-vexel-ui="true"]', { timeout: 15000 })
            // Features mount asynchronously after the boot stamp settles.
            await revisit.waitForTimeout(1000)
            const remounted = await revisit.evaluate(() =>
              Boolean(document.getElementById('vexel-onboarding-host'))
            )
            if (remounted) throw new Error('dismissed tour remounted on a fresh AI-Mode page')
            record('onboarding: tour mounts, skip dismisses, dismissal persists across pages', tag)
          } finally {
            await revisit.close()
          }
        } catch (err) {
          record(
            'onboarding: tour mounts, skip dismisses, dismissal persists across pages',
            tag,
            err
          )
        }
      }

      // ---------- M25 layout conversion: popover + error-line geometry ----------
      // The real diagnostics chain (content → background → bridge → rustfmt)
      // produces the syntax_error record; the assertions then pin the REAL
      // geometry contracts of code-repair.ts positionPopover() and the
      // pinpoint marker — rect claims the linkedom layer cannot make:
      //   above-placement clamp: badge deep below the fold → popover pinned
      //     to bottom: 12px (never chases the badge off-screen);
      //   below-placement: after the badge scrolls near the top edge, the
      //     pinned popover re-anchors to badge.bottom + 6 and stays inside
      //     the viewport with the 12px side margins;
      //   marker: non-degenerate rect inside the <pre> it highlights.
      if (!layoutBridge) {
        if (STRICT_FORMATTERS) {
          record(
            'layout conversion: popover/error-line geometry (strict mode demanded it)',
            tag,
            new Error('bridge unavailable under VEXEL_BROWSER_STRICT_FORMATTERS=1')
          )
        }
        // Non-strict: the not-run row was already recorded before the loop.
      } else {
        const layoutPage = await chrome.newPage()
        try {
          await loadAiModeFixture(layoutPage, 'basic-1-turn.html')
          await layoutPage.waitForSelector('[data-vexel-ui="true"]', { timeout: 15000 })
          // The e2e injection recipe (broken Rust + spilled continuation);
          // the 2500px spacer puts the card below the fold so the first
          // popover placement exercises the above-clamp branch.
          await layoutPage.evaluate((turnId) => {
            const main = document.querySelector('main')
            if (!main) return
            const spacer = document.createElement('div')
            spacer.style.height = '2500px'
            main.appendChild(spacer)
            const nl = String.fromCharCode(10)
            const turn = document.createElement('div')
            turn.className = 'CKgc1d'
            turn.setAttribute('data-scope-id', 'turn')
            turn.setAttribute('data-complete', 'true')
            turn.setAttribute('data-hveid', turnId)
            const aimc = document.createElement('div')
            aimc.className = 'pWvJNd'
            aimc.setAttribute('data-subtree', 'aimc')
            const card = document.createElement('div')
            card.setAttribute('data-hveid', turnId + '-card')
            const header = document.createElement('div')
            header.className = 'a2TNg'
            header.textContent = 'rust'
            const pre = document.createElement('pre')
            const code = document.createElement('code')
            code.className = 'language-rust'
            code.textContent = ['fn broken_demo() {', '    let ok_val = 42;'].join(nl)
            pre.appendChild(code)
            const footer = document.createElement('div')
            const btnWrap = document.createElement('div')
            const copyBtn = document.createElement('button')
            copyBtn.type = 'button'
            copyBtn.setAttribute('aria-label', 'Copy code')
            btnWrap.appendChild(copyBtn)
            footer.appendChild(btnWrap)
            card.append(header, pre, footer)
            const sib = document.createElement('div')
            sib.className = 'n6owBd awi2gc spilled-m25'
            sib.setAttribute('data-sfc-cp', '')
            sib.innerHTML = ['let bad_expr = ;', '}'].join('<br>')
            aimc.append(card, sib)
            turn.appendChild(aimc)
            main.appendChild(turn)
          }, 'turn-m25-layout-err')
          await layoutPage.locator('.spilled-m25').waitFor({ state: 'hidden', timeout: 8000 })
          await layoutPage.waitForFunction(
            () => {
              const badge = document.querySelector('[data-vexel-format-badge="true"]')
              const txt =
                badge?.shadowRoot?.querySelector('[data-vexel-pill-label="true"]')?.textContent ||
                ''
              return /Check syntax|Vérifier la syntaxe/.test(txt) && /L\d+/.test(txt)
            },
            { timeout: 20000 }
          )

          const readGeometry = (): Promise<{
            display: string
            left: number
            right: number
            top: number
            bottom: number
            badgeTop: number
            badgeBottom: number
            innerWidth: number
            innerHeight: number
            text: string
          } | null> =>
            layoutPage.evaluate(() => {
              const portal = document.querySelector('[data-vexel-diag-portal="true"]')
              const pop = portal?.shadowRoot?.querySelector<HTMLElement>(
                '[data-vexel-diag-popover="true"]'
              )
              const badge = document.querySelector('[data-vexel-format-badge="true"]')
              if (!pop || !badge) return null
              const pr = pop.getBoundingClientRect()
              const br = badge.getBoundingClientRect()
              return {
                display: pop.style.display,
                left: pr.left,
                right: pr.right,
                top: pr.top,
                bottom: pr.bottom,
                badgeTop: br.top,
                badgeBottom: br.bottom,
                innerWidth: window.innerWidth,
                innerHeight: window.innerHeight,
                text: (pop.textContent || '').slice(0, 60),
              }
            })

          // The pinpoint marker: real rect, inside the <pre> it highlights.
          const marker = (await layoutPage.evaluate(() => {
            const m = document.querySelector<HTMLElement>('[data-vexel-error-line-marker="true"]')
            const card = document
              .querySelector('[data-vexel-format-badge="true"]')
              ?.closest('[data-hveid]')
            const pre = card?.querySelector('pre')
            if (!m || !pre) return null
            const mr = m.getBoundingClientRect()
            const prr = pre.getBoundingClientRect()
            return {
              line: m.getAttribute('data-line'),
              w: mr.width,
              h: mr.height,
              top: mr.top,
              bottom: mr.bottom,
              preTop: prr.top,
              preBottom: prr.bottom,
            }
          })) as {
            line: string | null
            w: number
            h: number
            top: number
            bottom: number
            preTop: number
            preBottom: number
          } | null
          if (!marker || !marker.line || Number(marker.line) < 1)
            throw new Error('pinpoint error-line marker must mount with a line number')
          if (!(marker.w > 0 && marker.h > 0))
            throw new Error('marker has degenerate geometry: ' + JSON.stringify(marker))
          if (marker.top < marker.preTop - 1 || marker.bottom > marker.preBottom + 1)
            throw new Error('marker escapes the code block it highlights')
          record(
            'error-line highlight: pinpoint marker renders with real geometry inside the code block',
            tag
          )

          // Open the popover (badge below the fold) → above-clamp branch.
          const badgeLoc = layoutPage.locator('[data-vexel-format-badge="true"]')
          await badgeLoc.evaluate((el) => {
            ;(el.shadowRoot?.querySelector('button') as HTMLButtonElement | null)?.click()
          })
          const above = await readGeometry()
          if (!above || above.display !== 'flex')
            throw new Error('pill click must open the diagnostic popover')
          if (!above.text.includes('rustfmt'))
            throw new Error('popover must carry the real rustfmt diagnostic, got: ' + above.text)
          // Badge far below the fold → bottom clamps to 12px (stays on screen).
          if (Math.abs(above.bottom - (above.innerHeight - 12)) > 1.5)
            throw new Error(
              'above-placement clamp: expected popover bottom at innerHeight-12, got ' +
                String(above.bottom) +
                ' (innerHeight ' +
                String(above.innerHeight) +
                ')'
            )
          if (above.top < 0 || above.left < 11 || above.right > above.innerWidth - 11)
            throw new Error('popover escapes the viewport margins: ' + JSON.stringify(above))
          record(
            'popover positioning: above-placement clamps inside the viewport (real rects)',
            tag
          )

          // Scroll the badge near the top edge → the pinned popover
          // repositions through the real scroll listener into the
          // below-placement branch (badge.bottom + 6).
          await layoutPage.evaluate(() => {
            const badge = document.querySelector('[data-vexel-format-badge="true"]')
            const r = (badge as HTMLElement).getBoundingClientRect()
            window.scrollBy(0, r.top - 60)
          })
          await layoutPage.waitForTimeout(300)
          const below = await readGeometry()
          if (!below || below.display !== 'flex')
            throw new Error('pinned popover must survive the scroll (reposition, not hide)')
          if (below.badgeTop > 170)
            throw new Error('scroll precondition failed: badge not near the top edge')
          if (Math.abs(below.top - (below.badgeBottom + 6)) > 2.5)
            throw new Error(
              'below-placement: expected popover top at badge.bottom+6, got ' +
                String(below.top) +
                ' (badge.bottom ' +
                String(below.badgeBottom) +
                ')'
            )
          if (
            below.bottom > below.innerHeight + 0.5 ||
            below.left < 11 ||
            below.right > below.innerWidth - 11
          )
            throw new Error(
              'popover escapes the viewport after repositioning: ' + JSON.stringify(below)
            )
          record(
            'popover positioning: scroll reposition re-anchors to badge.bottom+6 below-placement',
            tag
          )
        } catch (err) {
          record(
            'layout conversion: popover/error-line geometry over the real bridge chain',
            tag,
            err
          )
        } finally {
          await layoutPage.close()
        }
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
    let fx: Browser | null = null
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
    if (layoutBridge) {
      layoutBridge.proc.kill()
      fs.rmSync(layoutBridge.stateDir, { recursive: true, force: true })
      fs.rmSync(layoutBridge.workspaceDir, { recursive: true, force: true })
      layoutBridge = null
    }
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
for (const nr of notRun) console.log('NOT-RUN: ' + nr)
if (anyFail) {
  console.log('FAILURES:')
  for (const f of failures) console.log('  [' + f.engine + '] ' + f.name + ': ' + f.detail)
}
process.exit(anyFail ? 1 : 0)
