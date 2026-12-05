import { t } from '@lingui/core/macro'
import { initLocaleSync } from './i18n'
import { animate } from 'motion'
import { onContextInvalidated } from '@vexel/protocol'
import { initOnboarding } from './features/onboarding'
import { initCodeSave } from './features/code-save'
import { initCodeRepair } from './features/code-repair'
import { initDomBooster } from './features/dom-booster'
import {
  getProjectedInputLength,
  interceptLargePaste,
  resolvePromptInput,
} from './features/file-upload'
import { getSettingsSnapshot, initLiveSettings, subscribeToSettings } from './settings/store'
import { getVexelStores } from './storage/namespaces'
import { createLogger } from './logging/logger'
import { createFeatureGuard } from './logging/guard'
import { createHealthMirror } from './logging/health'
import { showToast } from './features/toast'
import { initCommandPalette } from './features/palette'
import { initThreadTools } from './features/thread-tools'
import { UI_COLORS, UI_FONT_SANS, UI_RADII, UI_SHADOWS } from './features/ui-tokens'

/**
 * M2 (milestones/M2.md): features own a dispose() contract. Every init
 * returns a teardown (or undefined when it owns nothing global) and the
 * content runtime tears the page down exactly once when the rpc client
 * reports CONTEXT_INVALIDATED (BUG-23: an orphaned content script after an
 * extension update).
 */
type FeatureDispose = (() => void) | undefined

let contextInvalidated = false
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
  animate(
    notice,
    { opacity: 1, y: 0, scale: 1 },
    { type: 'spring', stiffness: 520, damping: 34, mass: 0.7 }
  )
}

function disposeAllFeatures(disposers: FeatureDispose[]): void {
  if (contextInvalidated) return
  contextInvalidated = true
  for (const dispose of disposers) {
    if (!dispose) continue
    try {
      dispose()
    } catch {
      // Teardown of one feature must never block the others.
    }
  }
}

function initAutoFilePaste(): FeatureDispose {
  // BUG-05d (M0.3): the paste is prevented only AFTER an attachment surface
  // verifiably accepted the file. Otherwise the paste flows through and the
  // user's text is never lost.
  const onPaste = (e: ClipboardEvent): void => {
    const promptInput = resolvePromptInput(e.target as HTMLElement | null)
    if (!promptInput) return
    const pasted = e.clipboardData?.getData('text/plain') || ''
    if (!pasted) return
    // M4: the threshold is the `input.pasteThreshold` setting (default: the
    // historical MAX_SAFE_LENGTH = 8000) — read live on every paste.
    const threshold = getSettingsSnapshot().input.pasteThreshold
    if (getProjectedInputLength(promptInput, pasted) > threshold) {
      if (interceptLargePaste(promptInput, pasted, showToast) === 'attached') {
        e.preventDefault()
        e.stopPropagation()
      }
    }
  }
  document.addEventListener('paste', onPaste, true)
  return () => {
    document.removeEventListener('paste', onPaste, true)
  }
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

let bootDisposers: FeatureDispose[] = []

/**
 * M5 (milestones/M5.md): every feature boots behind an error boundary — a
 * throw in one init logs (once per signature, English developer logs) and
 * degrades that feature while the others keep working. The logger's level
 * comes from `advanced.debugLogging`; the health mirror publishes the
 * degraded state + redacted log tail for the popup indicator.
 */
const logger = createLogger({
  getLevel: () => (getSettingsSnapshot().advanced.debugLogging ? 'debug' : 'warn'),
})
const guard = createFeatureGuard({ logger })

/**
 * M4 live propagation: the repair feature is the one whose lifecycle is
 * settings-driven — toggling `repair.enabled` disposes/re-inits it
 * mid-session; `repair.scanIntervalMs` and `repair.autoFormat` are read
 * inside the feature on every use.
 */
let repairDispose: FeatureDispose = undefined

function applyRepairEnabled(enabled: boolean): void {
  if (!enabled && repairDispose) {
    repairDispose()
    repairDispose = undefined
  } else if (enabled && !repairDispose && !contextInvalidated) {
    repairDispose = guard.runInit('code-repair', () => initCodeRepair(showToast))
  }
}

onContextInvalidated(() => {
  disposeAllFeatures(bootDisposers)
  if (repairDispose) {
    try {
      repairDispose()
    } catch {
      // Teardown must never block the reload notice.
    }
    repairDispose = undefined
  }
  showReloadNotice()
})

if (window === window.top) {
  initLocaleSync()
  // M4: the settings snapshot must exist before features read it; the async
  // load applies stored values to subscribers the moment it resolves.
  initLiveSettings()
  // M5: publish degraded features + crash counters + the redacted log tail
  // so the popup can show "N features degraded" and copy diagnostics.
  const healthMirror = createHealthMirror({
    logger,
    guard,
    area: getVexelStores().areas.local,
  })
  bootDisposers.push(() => healthMirror.dispose())
  bootDisposers.push(guard.runInit('dom-booster', () => initDomBooster()))
  const bootUi = () => {
    bootDisposers.push(guard.runInit('paste', () => initAutoFilePaste()))
    bootDisposers.push(guard.runInit('palette', () => initCommandPalette(showToast)))
    scheduleBackground(() => {
      bootDisposers.push(guard.runInit('thread-tools', () => initThreadTools(showToast)))
      // M4: repair starts only when enabled; the subscription flips it live.
      subscribeToSettings((next, prev) => {
        if (next.repair.enabled !== prev.repair.enabled) applyRepairEnabled(next.repair.enabled)
      })
      applyRepairEnabled(getSettingsSnapshot().repair.enabled)
      bootDisposers.push(guard.runInit('code-save', () => initCodeSave(showToast)))
      bootDisposers.push(guard.runInit('onboarding', () => initOnboarding(showToast)))
    })
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootUi, { once: true })
  } else {
    bootUi()
  }
}
