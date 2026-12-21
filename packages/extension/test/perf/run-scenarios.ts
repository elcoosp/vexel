/**
 * M27 (milestones/M27.md) — the scripted page-scenario runner.
 *
 * Scope line, quoted: "Scenario runner: 100-turn load, streaming 5k tokens
 * with code, scroll 60 s, palette open/filter, export 200 turns; collect
 * long tasks, INP, CLS, JS heap, DOM node counts." Plus: "CPU throttling
 * profiles (4x, 6x) and low-memory device profile", and trace artifacts.
 *
 * Runs the built extension (pnpm build first) in real Chromium against
 * generated AI-Mode-shaped pages (structural anchors only — no obfuscated
 * class names, per AGENTS.md §B). Metrics come from in-page
 * PerformanceObservers (longtask, layout-shift, event-timing) plus heap and
 * DOM counts; traces are CDP devtools.timeline artifacts under
 * docs/perf-lab/traces/. Results are evaluated against the `pageScenarios`
 * budgets in perf-budgets.json and written to
 * docs/perf-lab/scenarios-report.{json,md}. Exit 1 on any budget breach.
 *
 * M180 (milestones/M180.md) adds the visual-regression-of-timelines half:
 * the stream-5k-tokens and scroll-60s scenarios record per-frame timelines
 * (the data-vexel-ui surface keys, the scroll offset, the user-wheel
 * window) through features/frame-timeline.ts, and the frame-by-frame diff
 * becomes the two AC-named budget rows — vexelFlickerFrames 0 ("No visible
 * flicker in recorded timelines (frame analysis).") and vexelScrollJumps 0
 * ("Scroll position stable."). The recorded timelines themselves land as
 * docs/perf-lab/timelines/<scenario>-<profile>.timeline.json artifacts.
 *
 * Run: pnpm perf:scenarios [--quick] [--profiles default,cpu4x,cpu6x,lowmem]
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { chromium, type CDPSession, type Page } from 'playwright'
// M179 (milestones/M179.md): the scroll main-thread verdict math is the
// pure feature module's evaluator — the unit suite and this gate share
// one implementation (the evaluatePoolRecords precedent).
import {
  evaluateScrollMainThread,
  VEXEL_SCROLL_MEASURE_PREFIX,
  type ScrollMainThreadSpan,
} from '../../src/features/scroll-main-thread.ts'
// M180 (milestones/M180.md): the frame-timeline verdict math — the same
// shared math the unit suite pins. The recording half is browser-bound
// glue (INSTALL_TIMELINE below binds the real rAF/wheel/surface seams);
// the recorded samples come back to Node where the shared analyzer turns
// them into the AC-named budget rows.
import {
  TIMELINE_MAX_FRAMES,
  USER_SCROLL_WINDOW_MS,
  analyzeFrameTimeline,
  evaluateFrameTimeline,
  type FrameTimelineSample,
} from '../../src/features/frame-timeline.ts'

const ROOT = path.resolve(import.meta.dirname, '../../../..')
const DIST = path.join(ROOT, 'packages/extension/dist')
const OUT_DIR = path.join(ROOT, 'docs/perf-lab')
const TRACES_DIR = path.join(OUT_DIR, 'traces')
const TIMELINES_DIR = path.join(OUT_DIR, 'timelines')

const argv = process.argv.slice(2)
const QUICK = argv.includes('--quick')
const profilesEq = argv.find((a) => a.startsWith('--profiles='))
const profilesIdx = argv.indexOf('--profiles')
const profilesSpace = profilesIdx >= 0 ? argv[profilesIdx + 1] : undefined
const PROFILES = (
  profilesEq !== undefined
    ? profilesEq.slice('--profiles='.length)
    : profilesSpace !== undefined
      ? profilesSpace
      : 'default,cpu4x,cpu6x,lowmem'
).split(',')

const STREAM_TOKENS = QUICK ? 1500 : 5000
const SCROLL_SECONDS = QUICK ? 6 : 60
const PALETTE_ROUNDS = QUICK ? 3 : 10

interface PageMetrics {
  longTasks: Array<{ start: number; duration: number }>
  longTaskTotalMs: number
  longTaskCount: number
  cls: number
  vexelCls: number
  inpSamples: readonly number[]
  inpP95Ms: number
  inpMaxMs: number
  heapMb: number
  domNodes: number
  // M177 (milestones/M177.md): the boot ledger's vexel:* measures, read
  // straight off the page timeline of the built extension.
  vexelMeasures: Array<{ name: string; start: number; duration: number }>
  bootMainThreadMs: number | null
  paletteFirstOpenMs: number | null
  vexelLongTaskCount: number
  // M179 (milestones/M179.md): the scroll-path `vexel-scroll:*` spans
  // scoped to the scroll window — null when the scenario ran no scroll
  // window (every other scenario).
  scrollMainThreadMaxMs: number | null
  scrollMainThreadOverCount: number | null
  // M180 (milestones/M180.md): the recorded frame timeline's verdict —
  // null for the scenarios that record no timeline.
  timeline: TimelineSummary | null
}

/** The M180 recorded-timeline verdict (the shared frame-timeline math). */
interface TimelineSummary {
  readonly frameCount: number
  readonly capped: boolean
  readonly durationMs: number
  readonly flickerCount: number
  readonly scrollJumpCount: number
  readonly ok: boolean
  readonly failures: readonly string[]
}

/** The scenarios whose bodies record a frame timeline (M180 scope). */
const TIMELINE_SCENARIOS = new Set(['stream-5k-tokens', 'scroll-60s'])

// ---------------------------------------------------------------------------
// Generated AI-Mode-shaped pages (structural anchors only)
// ---------------------------------------------------------------------------

function turnHtml(index: number, withCode: boolean, complete: boolean): string {
  // The M8 captured-fixture grammar (data-scope-id/jsname/data-subtree
  // anchors with provenance in the adapter's selectors table) — no new
  // obfuscated classes invented (AGENTS.md §B).
  const answer = withCode
    ? '<div data-hveid="card"><pre><code class="language-python">def v' +
      index +
      '(a):\n    return a + ' +
      index +
      '</code></pre></div>'
    : '<p>Answer paragraph ' + index + ' with plain prose text for the renderer.</p>'
  return (
    '<div data-scope-id="turn"' +
    (complete ? ' data-complete="true"' : '') +
    '>' +
    '<div jsname="eFVkfb"><div jsname="y5v2y">Question ' +
    index +
    '</div></div>' +
    '<div data-subtree="aimc" data-container-id="main-col">' +
    answer +
    '</div></div>'
  )
}

function buildPage(turns: number, opts: { codeEvery?: number; streaming?: boolean } = {}): string {
  const codeEvery = opts.codeEvery ?? 2
  const parts: string[] = []
  for (let i = 0; i < turns; i++) {
    parts.push(turnHtml(i, i % codeEvery === 0, !(opts.streaming && i === turns - 1)))
  }
  const streamScript = opts.streaming
    ? '<script>window.__vexelStreamTarget = document.querySelector(\'[data-scope-id="turn"]:not([data-complete]) [jsname="y5v2y"]\');</script>'
    : ''
  return [
    '<!doctype html><html><head><meta charset="utf-8"><title>AI Mode fixture</title></head><body>',
    '<form role="search"><div data-xid="aim-mars-input-plate">' +
      '<textarea id="aim-prompt" aria-label="Composer"></textarea>' +
      '<button type="button"></button></div></form>',
    ...parts,
    streamScript,
    '</body></html>',
  ].join('\n')
}

const PAGES: Record<string, string> = {
  '100-turns.html': buildPage(100, { codeEvery: 2 }),
  '200-turns.html': buildPage(200, { codeEvery: 3 }),
  '500-turns.html': buildPage(500, { codeEvery: 4 }),
  'streaming.html': buildPage(3, { streaming: true, codeEvery: 2 }),
}

// AGENTS.md §6: never emit literal URLs — assemble from tokens.
const AI_MODE_URL = ['https', ':', '//', 'www', '.google.com', '/search', '?q=perf&udm=50'].join('')

function servePages(): Promise<{ server: http.Server; origin: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const name = (req.url ?? '/').slice(1).split('?')[0]
      const body = PAGES[name]
      if (body === undefined) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(body)
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({ server, origin: 'http://127.0.0.1:' + port })
    })
  })
}

// ---------------------------------------------------------------------------
// In-page metrics (PerformanceObserver: longtask, layout-shift, event-timing)
// ---------------------------------------------------------------------------

const INSTALL_METRICS = (): void => {
  const w = window as unknown as {
    __vexelMetrics?: {
      longTasks: Array<{ start: number; duration: number }>
      cls: number
      vexelCls: number
      inpSamples: number[]
      measures: Array<{ name: string; start: number; duration: number }>
    }
  }
  w.__vexelMetrics = { longTasks: [], cls: 0, vexelCls: 0, inpSamples: [], measures: [] }
  const metrics = w.__vexelMetrics
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        metrics.longTasks.push({ start: entry.startTime, duration: entry.duration })
      }
    }).observe({ type: 'longtask', buffered: true })
  } catch (err) {
    console.warn('[perf] longtask observer unavailable: ' + String(err))
  }
  // M177: the boot ledger's measures (vexel-boot:main-thread,
  // vexel-palette-first-open, per-phase spans) land here from the built
  // extension's own performance.timeline.
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.name.startsWith('vexel-')) continue
        metrics.measures.push({
          name: entry.name,
          start: entry.startTime,
          duration: entry.duration,
        })
      }
    }).observe({ type: 'measure', buffered: true })
  } catch (err) {
    console.warn('[perf] measure observer unavailable: ' + String(err))
  }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & {
          hadRecentInput?: boolean
          value?: number
          // M180 (milestones/M180.md) AC 1 attribution: a shift is Vexel's
          // when a shifted source sits inside a data-vexel-ui wrapper.
          sources?: Array<{ node?: Node | null }>
        }
        if (shift.hadRecentInput) continue
        metrics.cls += shift.value ?? 0
        const attributable = (shift.sources ?? []).some((source) => {
          const node = source.node
          if (node === null || node === undefined) return false
          const element = 'closest' in node ? (node as Element) : node.parentElement
          return (
            element !== null && element !== undefined && element.closest('[data-vexel-ui]') !== null
          )
        })
        if (attributable) metrics.vexelCls += shift.value ?? 0
      }
    }).observe({ type: 'layout-shift', buffered: true })
  } catch (err) {
    console.warn('[perf] layout-shift observer unavailable: ' + String(err))
  }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const event = entry as PerformanceEntry & { interactionId?: number }
        if (event.interactionId !== undefined) metrics.inpSamples.push(entry.duration)
      }
    }).observe({ type: 'event', durationThreshold: 16, buffered: true } as PerformanceObserverInit)
  } catch (err) {
    console.warn('[perf] event-timing observer unavailable: ' + String(err))
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = (sorted.length - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo] as number
  const t = idx - lo
  return (sorted[lo] as number) * (1 - t) + (sorted[hi] as number) * t
}

// ---------------------------------------------------------------------------
// M180 frame-timeline sampler (the recording half is browser-bound glue,
// the INSTALL_METRICS precedent; the verdict math is the shared module)
// ---------------------------------------------------------------------------

const INSTALL_TIMELINE = (bounds: { maxFrames: number; userWindowMs: number }): void => {
  const w = window as unknown as {
    __vexelTimeline?: {
      start(): void
      stop(): void
      frames(): FrameTimelineSample[]
      capped(): boolean
    }
  }
  const maxFrames = bounds.maxFrames
  const userWindowMs = bounds.userWindowMs
  const samples: FrameTimelineSample[] = []
  let running = false
  let capped = false
  let lastWheelAt = Number.NEGATIVE_INFINITY
  // The position-path key of one data-vexel-ui wrapper: the child-index
  // chain up to body. Stable across reflows, no host content read — the
  // same attribution boundary the vexelCls row uses.
  const surfaceKeys = (): string[] => {
    const wrappers = document.querySelectorAll('[data-vexel-ui]')
    const keys: string[] = []
    for (const wrapper of wrappers) {
      const path: number[] = []
      let node: Element | null = wrapper
      while (node !== null && node !== document.body) {
        const parent: HTMLElement | null = node.parentElement
        if (parent === null) break
        let index = 0
        let child = parent.firstElementChild
        while (child !== null && child !== node) {
          index += 1
          child = child.nextElementSibling
        }
        path.unshift(index)
        node = parent
      }
      keys.push(path.join('/'))
    }
    keys.sort()
    return keys
  }
  const sample = (): void => {
    if (!running) return
    const t = performance.now()
    samples.push({
      tMs: t,
      surfaceKeys: surfaceKeys(),
      scrollY: window.scrollY,
      userScroll: t - lastWheelAt <= userWindowMs,
    })
    if (samples.length >= maxFrames) {
      capped = true
      running = false
      return
    }
    requestAnimationFrame(sample)
  }
  window.addEventListener(
    'wheel',
    () => {
      lastWheelAt = performance.now()
    },
    { capture: true, passive: true }
  )
  w.__vexelTimeline = {
    start() {
      if (running) return
      running = true
      requestAnimationFrame(sample)
    },
    stop() {
      running = false
    },
    frames: () => samples,
    capped: () => capped,
  }
}

/** Stop the sampler, diff the timeline, write the artifact, name the ACs. */
async function collectTimeline(
  page: Page,
  scenario: string,
  profile: string
): Promise<TimelineSummary> {
  const raw = await page.evaluate(() => {
    const w = window as unknown as {
      __vexelTimeline?: {
        stop(): void
        frames(): FrameTimelineSample[]
        capped(): boolean
      }
    }
    w.__vexelTimeline?.stop()
    return {
      frames: w.__vexelTimeline?.frames() ?? [],
      capped: w.__vexelTimeline?.capped() ?? false,
    }
  })
  const analysis = analyzeFrameTimeline(raw.frames as FrameTimelineSample[], {
    capped: raw.capped,
  })
  const verdict = evaluateFrameTimeline(analysis)
  const summary: TimelineSummary = {
    frameCount: analysis.frameCount,
    capped: analysis.capped,
    durationMs: analysis.durationMs,
    flickerCount: verdict.flickerCount,
    scrollJumpCount: verdict.scrollJumpCount,
    ok: verdict.ok,
    failures: verdict.failures,
  }
  fs.mkdirSync(TIMELINES_DIR, { recursive: true })
  fs.writeFileSync(
    path.join(TIMELINES_DIR, scenario + '-' + profile + '.timeline.json'),
    JSON.stringify(
      {
        schema: 'vexel.frame-timeline/v1',
        scenario,
        profile,
        recordedAt: new Date().toISOString(),
        ...summary,
        flickerEvents: analysis.flickerEvents,
        scrollJumps: analysis.scrollJumps,
        frames: raw.frames,
      },
      null,
      2
    ) + '\n'
  )
  console.log(
    '[perf-scenario] timeline ' +
      scenario +
      ' [' +
      profile +
      '] frames=' +
      summary.frameCount +
      (summary.capped ? ' (capped)' : '') +
      ' flicker=' +
      summary.flickerCount +
      ' scrollJumps=' +
      summary.scrollJumpCount +
      ' -> docs/perf-lab/timelines/' +
      scenario +
      '-' +
      profile +
      '.timeline.json'
  )
  return summary
}

async function collectMetrics(page: Page): Promise<PageMetrics> {
  const raw = await page.evaluate(() => {
    const w = window as unknown as {
      __vexelMetrics?: {
        longTasks: Array<{ start: number; duration: number }>
        cls: number
        vexelCls: number
        inpSamples: number[]
        measures: Array<{ name: string; start: number; duration: number }>
      }
    }
    const m = w.__vexelMetrics ?? {
      longTasks: [],
      cls: 0,
      vexelCls: 0,
      inpSamples: [],
      measures: [],
    }
    const perf = performance as Performance & { memory?: { usedJSHeapSize: number } }
    return {
      longTasks: m.longTasks,
      cls: m.cls,
      vexelCls: m.vexelCls,
      inpSamples: m.inpSamples,
      measures: m.measures,
      heapMb: perf.memory ? perf.memory.usedJSHeapSize / (1024 * 1024) : 0,
      domNodes: document.getElementsByTagName('*').length,
    }
  })
  const sortedInp = [...raw.inpSamples].sort((a, b) => a - b)
  // M177: the boot ledger measures — the aggregate main-thread total (the
  // LAST one wins: each critical phase close re-emits the running sum) and
  // the first palette open.
  const mainThread = [...raw.measures].filter((m) => m.name === 'vexel-boot:main-thread').pop()
  const paletteOpen = raw.measures.find((m) => m.name === 'vexel-palette-first-open')
  // "No long tasks (>50 ms) from Vexel at load" — attribution: a long task
  // counts as Vexel's when it overlaps a vexel boot-phase span or the
  // palette-open span; everything else is the host page's own work.
  const vexelSpans = raw.measures.filter(
    (m) => m.name.startsWith('vexel-boot:phase/') || m.name === 'vexel-palette-first-open'
  )
  const overlaps = (task: { start: number; duration: number }): boolean =>
    vexelSpans.some(
      (span) => task.start < span.start + span.duration && span.start < task.start + task.duration
    )
  // M179 (milestones/M179.md) AC: "No main-thread task > 16 ms from Vexel
  // during scroll." The scroll-path seams bracket their sync work as
  // `vexel-scroll:*` measures; the scenario body scopes the window with
  // the window-start/window-end measures, so bracketed work outside the
  // window (the one mount paint, resize-driven repositions) is never
  // attributed to scroll. The verdict math is the pure evaluator.
  const windowStart = raw.measures.find(
    (m) => m.name === VEXEL_SCROLL_MEASURE_PREFIX + 'window-start'
  )
  const windowEnd = raw.measures.find((m) => m.name === VEXEL_SCROLL_MEASURE_PREFIX + 'window-end')
  let scrollMainThreadMaxMs: number | null = null
  let scrollMainThreadOverCount: number | null = null
  if (windowStart !== undefined && windowEnd !== undefined) {
    const scrollSpans: ScrollMainThreadSpan[] = raw.measures
      .filter(
        (m) =>
          m.name.startsWith(VEXEL_SCROLL_MEASURE_PREFIX) &&
          m.name !== VEXEL_SCROLL_MEASURE_PREFIX + 'window-start' &&
          m.name !== VEXEL_SCROLL_MEASURE_PREFIX + 'window-end' &&
          m.start >= windowStart.start &&
          m.start <= windowEnd.start
      )
      .map((m) => ({ name: m.name, startMs: m.start, durationMs: m.duration }))
    const verdict = evaluateScrollMainThread(scrollSpans)
    scrollMainThreadMaxMs = verdict.maxSpanMs
    scrollMainThreadOverCount = verdict.overBudget.length
  }
  return {
    longTasks: raw.longTasks,
    longTaskCount: raw.longTasks.length,
    longTaskTotalMs: raw.longTasks.reduce((sum, t) => sum + t.duration, 0),
    cls: raw.cls,
    vexelCls: raw.vexelCls,
    inpSamples: raw.inpSamples,
    inpP95Ms: percentile(sortedInp, 0.95),
    inpMaxMs: sortedInp[sortedInp.length - 1] ?? 0,
    heapMb: raw.heapMb,
    domNodes: raw.domNodes,
    // M180: the timeline verdict rides in from runScenario's collect —
    // null here until it lands (non-timeline scenarios keep null).
    timeline: null,
    vexelMeasures: raw.measures,
    bootMainThreadMs: mainThread?.duration ?? null,
    paletteFirstOpenMs: paletteOpen?.duration ?? null,
    vexelLongTaskCount: raw.longTasks.filter(overlaps).length,
    scrollMainThreadMaxMs,
    scrollMainThreadOverCount,
  }
}

// ---------------------------------------------------------------------------
// CDP trace artifacts (devtools.timeline) — the M27 "trace artifacts" seam
// ---------------------------------------------------------------------------

async function traceScenario(page: Page, name: string, body: () => Promise<void>): Promise<void> {
  const session = await page.context().newCDPSession(page)
  try {
    const complete = new Promise<{ data?: string; streamHandle?: string }>((resolve) => {
      session.on(
        'Tracing.tracingComplete' as never,
        (evt: { data?: string; streamHandle?: string }) => resolve(evt)
      )
    })
    await session.send('Tracing.start', {
      categories: '-*,devtools.timeline,v8.execute',
      transferMode: 'ReportEvents',
      options: 'sampling-frequency=1000',
    } as never)
    await body()
    await session.send('Tracing.end')
    const done = await complete
    if (done.data !== undefined) {
      fs.mkdirSync(TRACES_DIR, { recursive: true })
      fs.writeFileSync(path.join(TRACES_DIR, name + '.trace.json'), done.data)
    }
  } catch (err) {
    // Tracing is an artifact, not a gate — a tracing failure must not fail
    // the scenario. It IS reported so the artifact gap is visible.
    console.warn('[perf-scenario] trace unavailable for ' + name + ': ' + String(err))
  } finally {
    await session.detach().catch(() => undefined)
  }
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

const results: Array<{
  scenario: string
  profile: string
  metrics: PageMetrics
  ok: boolean
  failures: string[]
}> = []

async function runScenario(
  name: string,
  profile: string,
  context: ChromiumContext,
  body: (page: Page, cdp: CDPSession | null) => Promise<void>,
  pageFile: string
): Promise<void> {
  const page = await context.newPage()
  await page.addInitScript(INSTALL_METRICS)
  // addInitScript serializes the function WITHOUT its closure — the
  // module constants must ride in as the argument (the first INSTALL run
  // died on the missing identifiers and recorded 0 frames).
  await page.addInitScript(INSTALL_TIMELINE, {
    maxFrames: TIMELINE_MAX_FRAMES,
    userWindowMs: USER_SCROLL_WINDOW_MS,
  })
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === AI_MODE_URL) {
      void route.fulfill({ status: 200, body: PAGES[pageFile] ?? '' })
      return
    }
    if (url.startsWith('chrome-extension://') || url.startsWith('data:')) {
      void route.continue()
      return
    }
    void route.fulfill({ status: 200, body: '' })
  })
  const failures: string[] = []
  let cdp: CDPSession | null = null
  const timelineScoped = TIMELINE_SCENARIOS.has(name)
  try {
    cdp = await page.context().newCDPSession(page)
    if (profile === 'cpu4x') {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 } as never)
    } else if (profile === 'cpu6x') {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 } as never)
    }
    await page.goto(AI_MODE_URL)
    // 'attached', not 'visible': the FIRST data-vexel-ui element in DOM
    // order is an empty off-screen wrapper (zero-size → never "visible"),
    // so the visible-state wait timed out against a fully mounted
    // extension (73 elements resolved). The mount is the claim here.
    await page.waitForSelector('[data-vexel-ui="true"]', { state: 'attached', timeout: 20000 })
    await page.waitForTimeout(QUICK ? 1500 : 3000)
    if (timelineScoped) {
      await page.evaluate(() => {
        const w = window as unknown as { __vexelTimeline?: { start(): void } }
        w.__vexelTimeline?.start()
      })
    }
    await traceScenario(page, name + '-' + profile, async () => {
      await body(page, cdp)
    })
  } catch (err) {
    failures.push('scenario error: ' + String(err))
  }
  let timeline: TimelineSummary | null = null
  if (timelineScoped) {
    try {
      timeline = await collectTimeline(page, name, profile)
    } catch (err) {
      failures.push('timeline error: ' + String(err))
    }
  }
  const metrics = await collectMetrics(page)
  metrics.timeline = timeline
  results.push({ scenario: name, profile, metrics, ok: failures.length === 0, failures })
  console.log(
    '[perf-scenario] ' +
      name +
      ' [' +
      profile +
      '] inpP95=' +
      metrics.inpP95Ms.toFixed(1) +
      'ms cls=' +
      metrics.cls.toFixed(4) +
      ' longTasks=' +
      metrics.longTaskCount +
      ' (' +
      metrics.longTaskTotalMs.toFixed(0) +
      'ms) heap=' +
      metrics.heapMb.toFixed(1) +
      'MB domNodes=' +
      metrics.domNodes +
      (timeline !== null
        ? ' timelineFrames=' +
          timeline.frameCount +
          ' flicker=' +
          timeline.flickerCount +
          ' jumps=' +
          timeline.scrollJumpCount
        : '') +
      (failures.length > 0 ? ' ERRORS: ' + failures.join('; ') : '')
  )
  await page.close()
}

type ChromiumContext = Awaited<ReturnType<typeof chromium.launchPersistentContext>>

const scenarioBodies: Record<string, (page: Page, cdp: CDPSession | null) => Promise<void>> = {
  'load-100-turns': async () => {
    // Navigation + boot + settle are the measured load cost (harness wraps).
  },
  // M178 (milestones/M178.md): "500 turns keep Vexel memory < 40 MB" —
  // navigation + boot + settle over the 500-turn page; the heap budget is
  // the MemoryGovernor line (MEMORY_BUDGET_BYTES).
  'load-500-turns': async () => {
    // Navigation + boot + settle are the measured load cost (harness wraps).
  },
  // M177 (milestones/M177.md): "Main-thread time at load ≤ 20 ms" /
  // "Time to first palette open ≤ 50 ms" / "No long tasks (>50 ms) from
  // Vexel at load" — navigation + settle covers the boot window (the
  // vexel-boot:* measures land during it), then one real palette open so
  // the first-open measure exists.
  'boot-startup': async (page) => {
    const prompt = page.locator('#aim-prompt')
    await prompt.focus()
    await prompt.type('/')
    await page.waitForSelector('#vexel-inline-menu-host', { state: 'attached', timeout: 5000 })
    await page.keyboard.press('Escape')
  },
  'stream-5k-tokens': async (page) => {
    // 5k tokens with code, streamed in chunks; real clicks during the stream
    // so INP samples come from actual interactions under load.
    const clicks = setInterval(() => {
      void page.mouse.click(400, 300).catch(() => undefined)
    }, 400)
    try {
      await page.evaluate(
        async ({ tokens, chunkSize }) => {
          const target = (window as unknown as { __vexelStreamTarget?: Element })
            .__vexelStreamTarget
          if (target === undefined) throw new Error('stream target missing')
          const words = 'const answer = ' + 'token '.repeat(chunkSize)
          for (let done = 0; done < tokens; done += chunkSize) {
            const p = document.createElement('p')
            p.textContent = (done === 0 ? '```ts\n' : '') + words
            target.appendChild(p)
            await new Promise((r) => setTimeout(r, 15))
          }
        },
        { tokens: STREAM_TOKENS, chunkSize: QUICK ? 150 : 50 }
      )
    } finally {
      clearInterval(clicks)
    }
  },
  // M179 (milestones/M179.md): the scroll window is bracketed with two
  // zero-duration `vexel-scroll:window-*` measures — the collector scopes
  // the attribution spans between them.
  'scroll-60s': async (page) => {
    await page.evaluate(() => {
      performance.measure('vexel-scroll:window-start')
    })
    const deadline = Date.now() + SCROLL_SECONDS * 1000
    while (Date.now() < deadline) {
      await page.mouse.wheel(0, 800)
      await page.waitForTimeout(100)
    }
    await page.evaluate(() => {
      performance.measure('vexel-scroll:window-end')
    })
  },
  'palette-open-filter': async (page) => {
    const prompt = page.locator('#aim-prompt')
    for (let i = 0; i < PALETTE_ROUNDS; i++) {
      await prompt.fill('')
      await prompt.focus()
      await prompt.type('/')
      await page.waitForSelector('#vexel-inline-menu-host', { state: 'attached', timeout: 5000 })
      await prompt.type('code', { delay: 30 })
      await page.keyboard.press('Escape')
    }
  },
  'export-200-turns': async (page) => {
    const prompt = page.locator('#aim-prompt')
    await prompt.fill('')
    await prompt.focus()
    await prompt.type('/')
    const pal = page.locator('#vexel-inline-menu-host')
    await pal.waitFor({ state: 'attached', timeout: 5000 })
    const dlPromise = page.waitForEvent('download', { timeout: 20000 })
    await pal.evaluate((el) =>
      Array.from(el.shadowRoot?.querySelectorAll('button') ?? [])
        .find((b) => /Export|Exporter/u.test(b.textContent ?? ''))
        ?.click()
    )
    const dl = await dlPromise
    await dl.saveAs(path.join(os.tmpdir(), 'vexel-perf-export-' + Date.now() + '.md'))
    await page.keyboard.press('Escape')
  },
}

const PAGE_FILES: Record<string, string> = {
  'load-100-turns': '100-turns.html',
  'load-500-turns': '500-turns.html',
  'boot-startup': '100-turns.html',
  'stream-5k-tokens': 'streaming.html',
  'scroll-60s': '200-turns.html',
  'palette-open-filter': '100-turns.html',
  'export-200-turns': '200-turns.html',
}

async function main(): Promise<void> {
  if (!fs.existsSync(path.join(DIST, 'manifest.json'))) {
    throw new Error('Extension must be built before the perf scenarios (pnpm build)')
  }
  const { server } = await servePages()
  const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m27-profiles-'))
  try {
    for (const profile of PROFILES) {
      const userDataDir = path.join(userDataRoot, profile)
      fs.mkdirSync(userDataDir, { recursive: true })
      const args = [
        '--disable-extensions-except=' + DIST,
        '--load-extension=' + DIST,
        '--no-sandbox',
      ]
      // The low-memory device profile: renderer V8 heap capped at 256 MB —
      // the honest Chromium-level approximation of a constrained device.
      if (profile === 'lowmem') args.push('--js-flags=--max-old-space-size=256')
      // Two launch facts the extension actually mounts under (proven by
      // the [data-vexel-ui] wait below, bisected flag-by-flag against
      // chrome --headless=new):
      // 1. channel 'chromium' = the FULL build's new headless. The bare
      //    headless shell cannot load MV3 extensions at all.
      // 2. Playwright's defaults --disable-extensions and
      //    --disable-component-extensions-with-background-pages BOTH
      //    block the loaded extension (no service worker, no content
      //    scripts) — both must be dropped for --load-extension to work.
      const context = await chromium.launchPersistentContext(userDataDir, {
        headless: true,
        channel: 'chromium',
        // The export-200-turns scenario saves a real download; Playwright
        // refuses downloads unless the context accepts them (the silent
        // "waiting for event download" timeout).
        acceptDownloads: true,
        ignoreDefaultArgs: [
          '--disable-extensions',
          '--disable-component-extensions-with-background-pages',
        ],
        args,
      })
      try {
        for (const [name, body] of Object.entries(scenarioBodies)) {
          await runScenario(name, profile, context, body, PAGE_FILES[name] ?? '100-turns.html')
        }
      } finally {
        await context.close()
      }
    }
  } finally {
    server.close()
    fs.rmSync(userDataRoot, { recursive: true, force: true })
  }
  await evaluateAndReport()
}

async function evaluateAndReport(): Promise<void> {
  const budgets = JSON.parse(fs.readFileSync(path.join(ROOT, 'perf-budgets.json'), 'utf8')) as {
    pageScenarios: Record<string, Record<string, number | string>>
  }
  const lines: string[] = [
    '# Performance scenario report (M27, generated — do not edit by hand)',
    '',
    'Generated: ' + new Date().toISOString(),
    '',
  ]
  let failures = 0
  for (const r of results) {
    const budget = budgets.pageScenarios[r.scenario]
    const checks: Array<[string, number, number | undefined]> = [
      ['inp-p95', r.metrics.inpP95Ms, budget?.['inpP95Ms'] as number | undefined],
      ['cls', r.metrics.cls, budget?.['cls'] as number | undefined],
      // M180 (milestones/M180.md) AC 1: "CLS = 0 attributable to Vexel
      // across fixtures." — the attributed score enforced per scenario.
      ['vexel-cls', r.metrics.vexelCls, budget?.['vexelCls'] as number | undefined],
      ['long-task-count', r.metrics.longTaskCount, budget?.['longTaskCount'] as number | undefined],
      [
        'long-task-total',
        r.metrics.longTaskTotalMs,
        budget?.['longTaskTotalMs'] as number | undefined,
      ],
      ['heap-mb', r.metrics.heapMb, budget?.['heapMb'] as number | undefined],
      ['dom-nodes', r.metrics.domNodes, budget?.['domNodes'] as number | undefined],
      // M177 (milestones/M177.md): the boot ledger metrics — enforced for
      // the boot-startup scenario (null = the measures never landed, which
      // is itself a failure: the ledger must run on every boot).
      [
        'boot-main-thread',
        r.metrics.bootMainThreadMs ?? Number.POSITIVE_INFINITY,
        budget?.['mainThreadMs'] as number | undefined,
      ],
      [
        'palette-first-open',
        r.metrics.paletteFirstOpenMs ?? Number.POSITIVE_INFINITY,
        budget?.['paletteFirstOpenMs'] as number | undefined,
      ],
      [
        'vexel-long-task-count',
        r.metrics.vexelLongTaskCount,
        budget?.['vexelLongTaskCount'] as number | undefined,
      ],
      // M179 (milestones/M179.md) AC: "No main-thread task > 16 ms from
      // Vexel during scroll." — the scroll-60s budget entry pins
      // vexelMainThreadMaxMs: 16; a missing scroll window (null) fails the
      // same way a missing boot ledger does.
      [
        'scroll-vexel-main-thread-max',
        r.metrics.scrollMainThreadMaxMs ?? Number.POSITIVE_INFINITY,
        budget?.['vexelMainThreadMaxMs'] as number | undefined,
      ],
      [
        'scroll-vexel-main-thread-over-count',
        r.metrics.scrollMainThreadOverCount ?? Number.POSITIVE_INFINITY,
        budget?.['vexelMainThreadOverCount'] as number | undefined,
      ],
      // M180 (milestones/M180.md) ACs 2 + 3: the recorded frame timeline's
      // frame-by-frame diff — a missing timeline on a timeline-scoped
      // scenario fails the same way a missing boot ledger does.
      [
        'vexel-flicker-frames',
        r.metrics.timeline === null ? Number.POSITIVE_INFINITY : r.metrics.timeline.flickerCount,
        budget?.['vexelFlickerFrames'] as number | undefined,
      ],
      [
        'vexel-scroll-jumps',
        r.metrics.timeline === null ? Number.POSITIVE_INFINITY : r.metrics.timeline.scrollJumpCount,
        budget?.['vexelScrollJumps'] as number | undefined,
      ],
    ]
    const throttled = r.profile === 'cpu4x' || r.profile === 'cpu6x' || r.profile === 'lowmem'
    for (const [metric, value, limit] of checks) {
      if (limit === undefined) continue
      const over = value > limit
      if (over) failures++
      lines.push(
        '- ' +
          (over ? '**OVER**' : 'ok') +
          ` — ${r.scenario}[${r.profile}]/${metric}: ${value.toFixed(2)} vs budget ${limit}` +
          (throttled ? ' (device-stress profile: advisory, not gating)' : '')
      )
    }
    failures += r.failures.length
  }
  lines.push('')
  lines.push('Trace artifacts: docs/perf-lab/traces/*.trace.json (Chromium devtools.timeline).')
  lines.push(
    'Recorded frame timelines (M180): docs/perf-lab/timelines/*.timeline.json (vexel.frame-timeline/v1).'
  )
  lines.push('Flamegraph summary: the longest tasks across scenarios.')
  const allTasks = results
    .flatMap((r) =>
      r.metrics.longTasks.map((t) => ({ scenario: r.scenario + '[' + r.profile + ']', ...t }))
    )
    .sort((a, b) => b.duration - a.duration)
    .slice(0, 10)
  lines.push('')
  lines.push('| Scenario | Long task start (ms) | Duration (ms) |')
  lines.push('|---|---|---|')
  for (const t of allTasks) {
    lines.push(
      '| ' + t.scenario + ' | ' + t.start.toFixed(0) + ' | ' + t.duration.toFixed(1) + ' |'
    )
  }
  lines.push('')
  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.writeFileSync(
    path.join(OUT_DIR, 'scenarios-report.json'),
    JSON.stringify({ recordedAt: new Date().toISOString(), results }, null, 2) + '\n'
  )
  fs.writeFileSync(path.join(OUT_DIR, 'scenarios-report.md'), lines.join('\n') + '\n')
  console.log('[perf-scenario] readable report: docs/perf-lab/scenarios-report.md')
  if (failures > 0) {
    console.error('[perf-scenario] ' + failures + ' budget breach(es) / errors')
    process.exitCode = 1
  }
}

void main().catch((err) => {
  console.error('[perf-scenario] fatal: ' + String(err))
  process.exitCode = 1
})
