import { t } from '@lingui/core/macro'
import { initLocaleSync } from './i18n'
import { animate } from 'motion'
import { onContextInvalidated } from '@vexel/protocol'
import { initOnboarding } from './features/onboarding'
import { initCodeSave } from './features/code-save'
import { initCodeRepair } from './features/code-repair'
import { initDomBooster } from './features/dom-booster'
import {
  MAX_SAFE_LENGTH,
  getProjectedInputLength,
  interceptLargePaste,
  resolvePromptInput,
} from './features/file-upload'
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
    if (getProjectedInputLength(promptInput, pasted) > MAX_SAFE_LENGTH) {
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

onContextInvalidated(() => {
  disposeAllFeatures(bootDisposers)
  showReloadNotice()
})

if (window === window.top) {
  initLocaleSync()
  bootDisposers.push(initDomBooster())
  const bootUi = () => {
    bootDisposers.push(initAutoFilePaste())
    bootDisposers.push(initCommandPalette(showToast))
    scheduleBackground(() => {
      bootDisposers.push(initThreadTools(showToast))
      bootDisposers.push(initCodeRepair(showToast))
      bootDisposers.push(initCodeSave(showToast))
      bootDisposers.push(initOnboarding(showToast))
    })
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootUi, { once: true })
  } else {
    bootUi()
  }
}
