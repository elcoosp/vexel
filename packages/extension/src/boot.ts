import { t } from '@lingui/core/macro'
import { initLocaleSync } from './i18n'
import { onContextInvalidated, rpc } from '@vexel/protocol'
import { initPageTheme } from '@vexel/ui'
import { bindKeyboardInset, initViewport } from './features/viewport'
import { getSettingsController, getSettingsSnapshot, initLiveSettings } from './settings/store'
import { getVexelStores } from './storage/namespaces'
import { createLogger } from './logging/logger'
import { createHealthMirror } from './logging/health'
import { notify } from './features/notify'
import { createFeatureHost, type FeatureContext } from './features/host'
import { VEXEL_FEATURES } from './features/registry'
import { createAdapterForPage } from './adapters/registry'
import { isCurrentOriginGranted } from './adapters/site-access'
import { createGoogleAiModeAdapter, setActiveAdapter } from './adapters/google-ai-mode/index'
import { animate } from './features/waapi'
import { UI_COLORS, UI_FONT_SANS, UI_RADII, UI_SHADOWS } from './features/ui-tokens'
import { purgePageFsDatabases } from './fs-host/page-purge'

/**
 * M11 (milestones/M11.md): boot.ts is the AI-Mode boot module — the chunk
 * the M11 content loader (`content.ts`) dynamically imports from
 * `chrome.runtime.getURL('boot.js')` once the page passes the activation
 * gate (an AI Mode conversation; M156/M157 widen the gate to the registry's
 * adapter hosts — gemini.google.com, chatgpt.com). Everything that used to
 * run unconditionally at `document_start` on every Google search page
 * lives here now; the loader runs nothing but the URL gate.
 *
 * The M6 contract still holds: this module builds the FeatureContext
 * services, boots the feature host over the VEXEL_FEATURES registry and
 * owns exactly two runtime concerns — the M5 health mirror and the M2
 * reload notice. Which features run, in which order, behind which kill
 * switches, lives in features/registry.ts and features/host.ts (M6
 * acceptance: "content.ts contains no feature-specific logic" — now
 * enforced against both the loader and this module by
 * test/unit/content-bundle-diet.test.ts).
 */

let reloadNoticeShown = false

function showReloadNotice(): void {
  if (reloadNoticeShown) return
  reloadNoticeShown = true
  const target = document.body || document.documentElement
  if (!target) return
  const notice = document.createElement('div')
  notice.dataset.vexelUi = 'true'
  notice.setAttribute('role', 'status')
  notice.textContent = t`Vexel was updated — reload the page to re-enable it.`
  Object.assign(notice.style, {
    position: 'fixed',
    bottom: '22px',
    right: '22px',
    maxWidth: 'min(420px, calc(100vw - 44px))',
    backgroundColor: UI_COLORS.surface,
    color: UI_COLORS.text,
    border: '1px solid ' + UI_COLORS.border,
    padding: '10px 14px',
    borderRadius: UI_RADII.pill,
    fontSize: '12.5px',
    fontWeight: '500',
    fontFamily: UI_FONT_SANS,
    boxShadow: UI_SHADOWS.floating,
    zIndex: '2147483647',
    opacity: '0',
    transform: 'translateY(8px) scale(0.97)',
  })
  target.append(notice)
  animate(notice, { opacity: 1, y: 0, scale: 1 }, { preset: 'enter' })
}

const scheduleBackground = (fn: () => void): void => {
  const sched = (
    globalThis as unknown as {
      scheduler?: { postTask?: (cb: () => void, opts?: { priority?: string }) => void }
    }
  ).scheduler
  if (typeof sched?.postTask === 'function') {
    sched.postTask(fn, { priority: 'background' })
  } else if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(fn, { timeout: 300 })
  } else {
    window.setTimeout(fn, 120)
  }
}

/**
 * M5 (milestones/M5.md): the structured logger + health mirror publish the
 * degraded state for the popup indicator; the logger's level comes from
 * `advanced.debugLogging`.
 */
const logger = createLogger({
  getLevel: () => (getSettingsController().snapshot().advanced.debugLogging ? 'debug' : 'warn'),
})

/**
 * M6 (milestones/M6.md): the FeatureContext services — `settings`, `log`,
 * `rpc`, `adapter`, `scheduler`, `ui`. The `adapter` slot is filled by the
 * site adapter for THIS page (the M156/M157/M158/M159 registry dispatch —
 * gemini, chatgpt, claude, perplexity, AI Mode); until one registers,
 * features fall back to generic DOM behavior.
 */
// M7 (milestones/M7.md): the site adapter is the ONLY code that knows the
// site DOM. It backs the feature `when` predicates (site-scoped activation
// through `ctx.adapter?.detect()`), and the health mirror reads its anchor
// report. M156/M157/M158/M159: the registry picks the adapter from the page
// host — the loader gate only boots hosts the registry knows, so the
// fallback below is a degenerate-environment guard (no window), keeping the
// M7 google-ai-mode default instead of leaving features adapter-less.
// M9 (milestones/M9.md): the adapter's turn-state decision log rides the M5
// logger (debug-level) so false streaming positives are diagnosable from the
// diagnostics bundle.
// M158/M159: the claude/perplexity adapters ride the M11 lazy-chunk pattern
// (registry note), so the dispatch resolves through a promise — the boot
// flow below moves inside one async IIFE and awaits it (awaiting a sync
// adapter is free; the google-ai-mode default stays static so the AI-Mode
// hot path pays no chunk fetch).
void (async () => {
  // M160 (milestones/M160.md): the site-access ledger verdict for THIS
  // origin ("New origins require explicit permission") — only the generic
  // fallback consults it (unknown host + granted → the composer-only
  // heuristic adapter; the known-host table never does, the injection
  // layer already owns whether the page booted at all).
  const originGranted = await isCurrentOriginGranted()
  const adapter =
    (await createAdapterForPage({ logger, originGranted })) ?? createGoogleAiModeAdapter({ logger })
  setActiveAdapter(adapter)

  const ctx: FeatureContext = {
    settings: getSettingsController(),
    log: logger,
    rpc,
    adapter,
    scheduler: scheduleBackground,
    ui: { notify },
  }

  const host = createFeatureHost({
    features: VEXEL_FEATURES,
    ctx,
    url: () => (typeof window !== 'undefined' ? (window.location?.href ?? '') : ''),
  })

  /**
   * M11: preload hints for the likely-next chunks (M11.md: "Split chunks per
   * feature ... with preload hints for the likely next one"). The composer-
   * critical chunks — the palette dock mounts on the first `/` / `@` press and
   * the repair scanner runs on the first streamed turn — start fetching here,
   * overlapping the fetch with the settings/locale boot work below. The
   * FeatureHost imports the same chunks through features/registry.ts a tick
   * later; the module cache makes the second import free.
   */
  void import('./features/palette.ts').catch(() => {
    logger.warn('boot', 'palette chunk preload failed; the registry will retry on boot')
  })
  void import('./features/code-repair.ts').catch(() => {
    logger.warn('boot', 'repair chunk preload failed; the registry will retry on boot')
  })

  /**
   * M2 (milestones/M2.md): on CONTEXT_INVALIDATED the host disposes every
   * booted feature in reverse order (BUG-23: no orphaned content script) and
   * the M5 health mirror stops mirroring.
   */
  let activeHealthMirror: ReturnType<typeof createHealthMirror> | null = null

  onContextInvalidated(() => {
    host.dispose()
    adapter.dispose()
    if (activeHealthMirror) {
      activeHealthMirror.dispose()
      activeHealthMirror = null
    }
    showReloadNotice()
  })

  if (window === window.top) {
    initLocaleSync()
    // M21: one-time purge of the LEGACY page-origin handle databases (the
    // SEC-10 stop-gap store); the live handle now lives in the extension
    // origin (fs-host document). Delete-only, best-effort, never wedges boot.
    void purgePageFsDatabases({
      getFlag: async () => {
        const area = getVexelStores().areas.local
        const raw = (await area.get('vexel:page-fs-purge-done')) as unknown
        return raw === true
      },
      setFlag: async () => {
        await getVexelStores().areas.local.set('vexel:page-fs-purge-done', true)
      },
    })
    // M4: the settings snapshot must exist before features read it; the async
    // load applies stored values to subscribers the moment it resolves.
    initLiveSettings()
    // M29 (milestones/M29.md): theme engine — preference source is the
    // settings controller (`general.theme`: system/light/dark/high-contrast),
    // detection is page luminance + prefers-color-scheme (forced-colors
    // always answers high-contrast), and every change re-themes live (the
    // tokens scope off `data-vexel-theme` on <html> — no reload). Page
    // lifetime: the engine lives as long as the page, no teardown hook.
    initPageTheme({
      doc: document,
      preference: () => getSettingsSnapshot().general.theme,
      onPreferenceChange: (cb) => getSettingsController().subscribe(() => cb()),
    })
    // M154 (milestones/M154.md): the viewport engine — tier/density/motion
    // published on <html> (one attribute set re-lays every surface) and the
    // virtual-keyboard inset on the visualViewport resize stream (no-op
    // without visualViewport — the M154 API gate). Page lifetime, like the
    // theme engine.
    initViewport()
    bindKeyboardInset()
    // M5: publish degraded features + crash counters + the redacted log tail
    // so the popup can show "N features degraded" and copy diagnostics.
    activeHealthMirror = createHealthMirror({
      logger,
      guard: host.guard,
      area: getVexelStores().areas.local,
    })
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => host.boot(), { once: true })
    } else {
      host.boot()
    }
  }
})()
