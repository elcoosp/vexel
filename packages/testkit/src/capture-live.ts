/**
 * M8 — the live half of the capture CLI (`pnpm capture:dom`).
 *
 *   "Create `packages/testkit` with a capture CLI (`pnpm capture:dom`) that
 *    snapshots the AI Mode page … and records adapter health."
 *
 * Launch pattern copied from scripts/capture-live-assets.ts: reuse a Chrome
 * already exposing CDP when present, otherwise launch Playwright's chromium
 * with a persistent profile (scripts/.chrome-profile) that needs no login.
 * Captures require the operator to pass VEXEL_CAPTURE_LIVE=1 — the sandbox
 * guard keeps CI and contributors from accidentally driving google.com.
 * The captured page goes through buildFixtureFromHtml (sanitize + adapter
 * sidecar), so a live capture lands in the corpus with the same contract
 * format as the generated fixtures (source: 'captured').
 */
import fs from 'node:fs'
import path from 'node:path'
import { chromium, type Browser, type BrowserContext } from 'playwright'
import { buildFixtureFromHtml } from './capture.ts'
import { writeSidecar } from './sidecar.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const OUT_DIR = path.join(ROOT, 'packages', 'testkit', 'fixtures')
const PROFILE = path.join(ROOT, 'scripts', '.chrome-profile')
const CDP_PORT = process.env.CDP_PORT || '9222'

/** AI Mode URL assembled from tokens (AGENTS.md §6: never a literal). */
export function aiModeUrl(): string {
  return ['https', ':', '//', 'www', '.google', '.com', '/search?', 'udm=50'].join('')
}

async function connectOrLaunch(): Promise<{ browser: Browser; context: BrowserContext | null }> {
  try {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:' + CDP_PORT)
    return { browser, context: browser.contexts()[0] ?? null }
  } catch {
    fs.mkdirSync(PROFILE, { recursive: true })
    const context = await chromium.launchPersistentContext(PROFILE, {
      headless: false,
      viewport: { width: 1440, height: 810 },
      args: ['--disable-blink-features=AutomationControlled'],
    })
    return { browser: context.browser() as Browser, context }
  }
}

export interface CapturedLive {
  fixtureName: string
  sidecarName: string
  health: { score: number; anchors: Array<{ anchor: string; resolved: boolean }> }
}

/**
 * Capture the live AI Mode page into the corpus. `slug` names the fixture;
 * the sidecar is computed by the real adapter over the sanitized DOM.
 */
export async function captureLiveFixture(
  slug = 'capture-' + new Date().toISOString().slice(0, 13).replace(/\D/g, '')
): Promise<CapturedLive> {
  const { browser, context } = await connectOrLaunch()
  try {
    const page = context?.pages()[0] ?? (await browser.newPage())
    await page.setViewportSize({ width: 1440, height: 810 })
    await page.goto(aiModeUrl(), { waitUntil: 'domcontentloaded', timeout: 45000 })
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {})
    await page.waitForTimeout(1500)
    const html = await page.content()
    const built = buildFixtureFromHtml(html, {
      scenario: slug,
      kind: 'captured',
      lang: 'en',
      viewport: 'desktop',
      theme: 'light',
    })
    // Recorded adapter health (the sidecar already carries it; re-expose for
    // the console summary the canary prints).
    const { parseHTML } = await import('linkedom')
    const { createGoogleAiModeAdapter } =
      await import('../../extension/src/adapters/google-ai-mode/index.ts')
    const { document } = parseHTML(built.fixtureHtml)
    const adapter = createGoogleAiModeAdapter({ doc: document })
    adapter.detect()
    adapter.turns()
    adapter.codeCards()
    const health = adapter.health()
    adapter.dispose()
    fs.mkdirSync(OUT_DIR, { recursive: true })
    fs.writeFileSync(path.join(OUT_DIR, built.fixtureName), built.fixtureHtml, 'utf8')
    writeSidecar(path.join(OUT_DIR, built.sidecarName), {
      ...built.sidecar,
      source: 'captured',
    })
    return {
      fixtureName: built.fixtureName,
      sidecarName: built.sidecarName,
      health: { score: health.score, anchors: health.anchors },
    }
  } finally {
    await browser.close()
  }
}

/** CLI entry: refuses to touch the live site without the explicit env flag. */
export async function main(argv: readonly string[]): Promise<void> {
  const slugArg = argv.indexOf('--slug') >= 0 ? argv[argv.indexOf('--slug') + 1] : undefined
  if (process.env.VEXEL_CAPTURE_LIVE !== '1') {
    console.log('[capture:dom] dry run — set VEXEL_CAPTURE_LIVE=1 to drive a real browser.')
    console.log('[capture:dom] target: ' + aiModeUrl())
    console.log('[capture:dom] output dir: ' + OUT_DIR)
    console.log('[capture:dom] slug: ' + (slugArg ?? 'auto (timestamp)'))
    return
  }
  const captured = await captureLiveFixture(slugArg)
  console.log('[capture:dom] wrote ' + captured.fixtureName + ' + ' + captured.sidecarName)
  console.log('[capture:dom] adapter health: score ' + captured.health.score.toFixed(2))
  for (const anchor of captured.health.anchors) {
    if (!anchor.resolved) console.log('[capture:dom] MISSING ANCHOR: ' + anchor.anchor)
  }
}
