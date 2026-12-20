import { adoptVexelTheme } from '@vexel/ui'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import { t } from '@lingui/core/macro'
import '../i18n'
import { rpc } from '@vexel/protocol'
import { getSettingsSnapshot } from '../settings/store'
import { createLightCodeCardElement, mirrorSemanticTokenStyles } from './code-highlight'
import type { CachedTurnSnapshot } from './preview-cache'
import { getSharedObserverHub } from './observer-hub'
import { extractLastExchangeMarkdown } from './thread-tools'

const ALLOWED_TAGS = new Set([
  'P',
  'BR',
  'STRONG',
  'B',
  'EM',
  'I',
  'CODE',
  'PRE',
  'UL',
  'OL',
  'LI',
  'H1',
  'H2',
  'H3',
  'H4',
  'BLOCKQUOTE',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'TH',
  'TD',
  'HR',
  'A',
])

/**
 * BUG-21 (M0.3): the cache key is derived from the CURRENT conversation URL,
 * never captured once at init — a SPA navigation to another thread must not
 * save the new exchange under the old key. Exported so the derivation rules
 * stay pinned by unit tests.
 */
export function getConversationCacheKey(href?: string): string | null {
  try {
    // Guarded: window.location does not exist in non-browser test DOMs.
    const raw = href ?? (typeof window !== 'undefined' ? (window.location?.href ?? '') : '')
    if (!raw) return null
    const url = new URL(raw)
    if (!url.pathname.startsWith('/search')) return null
    const elids = url.searchParams.get('elids')
    if (elids) return 'elids:' + elids
    const mstk = url.searchParams.get('mstk')
    if (mstk) return 'mstk:' + mstk
    const udm = url.searchParams.get('udm')
    const atvm = url.searchParams.get('atvm')
    const q = (url.searchParams.get('q') || '').trim().slice(0, 120)
    if ((udm === '50' || atvm === '1') && q) return 'q:' + q
    return null
  } catch {
    return null
  }
}

const sanitizeNodeTree = (node: Node, targetDoc: Document): Node | null => {
  if (node.nodeType === Node.TEXT_NODE) return targetDoc.createTextNode(node.textContent || '')
  if (node.nodeType !== Node.ELEMENT_NODE) return null
  const el = node as HTMLElement
  if (!ALLOWED_TAGS.has(el.tagName)) {
    const frag = targetDoc.createDocumentFragment()
    el.childNodes.forEach((c) => {
      const clean = sanitizeNodeTree(c, targetDoc)
      if (clean) frag.appendChild(clean)
    })
    return frag
  }
  const cleanEl = targetDoc.createElement(el.tagName.toLowerCase())
  if (el.tagName === 'A') {
    const href = el.getAttribute('href') || ''
    if (/^https?:\/\//i.test(href)) {
      cleanEl.setAttribute('href', href)
      cleanEl.setAttribute('target', '_blank')
      cleanEl.setAttribute('rel', 'noopener noreferrer')
    }
  }
  if (el.tagName === 'CODE') {
    const lang = Array.from(el.classList).find((c) => c.startsWith('language-'))
    if (lang) cleanEl.dataset.lang = lang.replace('language-', '')
  }
  el.childNodes.forEach((c) => {
    const clean = sanitizeNodeTree(c, targetDoc)
    if (clean) cleanEl.appendChild(clean)
  })
  return cleanEl
}

/**
 * M11 (milestones/M11.md): "evaluate `marked` → minimal Markdown renderer
 * for the preview" — `marked` (~40 kB) now loads as its own on-demand chunk
 * the first time the preview actually renders Markdown, instead of shipping
 * inside the always-on payload. The module promise is memoized so every
 * later render is an already-resolved import; a failed chunk load leaves
 * the container untouched.
 */
let markedModule: Promise<(typeof import('marked'))['marked']> | null = null

function loadMarked(): Promise<(typeof import('marked'))['marked']> {
  markedModule ??= import('marked').then((mod) => mod.marked)
  return markedModule
}

const renderMarkdown = async (container: HTMLElement, md: string) => {
  let rawHtml: string
  try {
    const marked = await loadMarked()
    rawHtml = marked.parse(md, { gfm: true, breaks: true, async: false }) as string
  } catch {
    return
  }
  const parsed = new DOMParser().parseFromString(rawHtml, 'text/html')
  parsed.body.childNodes.forEach((node) => {
    const clean = sanitizeNodeTree(node, document)
    if (clean) container.appendChild(clean)
  })
  container.querySelectorAll('pre').forEach((pre) => {
    const existingCode = pre.querySelector('code')
    const lang = existingCode?.dataset.lang || 'code'
    const codeText = (existingCode?.textContent || pre.textContent || '').replace(/\n$/, '')
    if (!codeText.trim()) return
    pre.replaceWith(createLightCodeCardElement(document, codeText, lang))
  })
}

/**
 * M6 (milestones/M6.md): the preview cache is a registered feature with a
 * full Disposable — the MutationObserver, the settle/stop timers, the
 * `aimRenderComplete` listener and the mounted preview host all have a
 * teardown now (previously this init registered globals and returned void,
 * which the leak harness pins against). `opts.href` exists for tests exactly
 * like `initOnboarding`; production reads the live document URL.
 */
export const initInstantThreadCache = (opts?: { href?: string }): (() => void) => {
  const cacheKey = getConversationCacheKey(
    opts?.href ?? (typeof window !== 'undefined' ? window.location?.href : undefined)
  )
  if (!cacheKey) return () => undefined

  // M6: every global this init registers gets a teardown here.
  const teardowns: Array<() => void> = []

  let previewHost: HTMLElement | null = null
  let previewDismissed = false
  let previewPinned = false
  let userInteracted = false

  const dismissPreview = (force = false) => {
    if (!force && (previewPinned || userInteracted)) return
    previewDismissed = true
    if (!previewHost) return
    const el = previewHost
    previewHost = null
    el.style.transition = 'opacity 180ms ease'
    el.style.opacity = '0'
    window.setTimeout(() => el.remove(), 190)
  }

  const isRealLastTurnStable = (): boolean => {
    if (document.documentElement.classList.contains('vexel-booting')) return false
    const turns = document.querySelectorAll<HTMLElement>(A.turnRoot)
    if (turns.length < 2) return false
    const last = turns[turns.length - 1]
    const answerEl = last.querySelector<HTMLElement>(A.answerBody)
    if ((answerEl?.textContent || '').trim().length < 80) return false
    const rect = last.getBoundingClientRect()
    return rect.height > 100 && rect.width > 240
  }

  const mountPreview = (snap: CachedTurnSnapshot) => {
    if (previewDismissed || previewHost || document.getElementById('vexel-instant-preview-host'))
      return
    if (isRealLastTurnStable()) return

    const host = document.createElement('div')
    host.id = 'vexel-instant-preview-host'
    host.setAttribute('data-vexel-ui', 'true')
    Object.assign(host.style, {
      position: 'fixed',
      left: '50%',
      bottom: '148px',
      transform: 'translateX(-50%)',
      width: 'min(740px, calc(100vw - 48px))',
      maxHeight: 'calc(100vh - 220px)',
      borderRadius: 'var(--vx-radius-card)',
      zIndex: '2147483640',
      pointerEvents: 'auto',
    })

    const sr = host.attachShadow({ mode: 'open' })
    adoptVexelTheme(sr)
    mirrorSemanticTokenStyles(document, sr)

    const style = document.createElement('style')
    style.textContent = [
      '.card{background:' +
        'var(--vx-surface-solid)' +
        ';border:1px solid ' +
        'var(--vx-border)' +
        ';border-radius:' +
        'var(--vx-radius-card)' +
        ';box-shadow:' +
        'var(--vx-shadow-floating)' +
        ';font-family:' +
        'var(--vx-font-sans)' +
        ';color:' +
        'var(--vx-on-surface)' +
        ';display:flex;flex-direction:column;max-height:calc(100vh - 220px);overflow:hidden}',
      '.hdr{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 14px;background:' +
        'var(--vx-surface-header)' +
        ';border-bottom:1px solid ' +
        'var(--vx-border-subtle)' +
        ';font-size:12px;color:' +
        'var(--vx-on-surface-secondary)' +
        ';font-weight:500}',
      '.hdr-left{display:flex;align-items:center;gap:8px;min-width:0}',
      '.hdr-actions{display:flex;align-items:center;gap:6px}',
      '.dot{width:7px;height:7px;border-radius:50%;background:#1a73e8;flex-shrink:0}',
      '.pill-btn,.close{border:1px solid ' +
        'var(--vx-border)' +
        ';background:' +
        'var(--vx-surface-solid)' +
        ';color:' +
        'var(--vx-on-surface-secondary)' +
        ';cursor:pointer;font-size:11px;line-height:1.2;padding:3px 9px;border-radius:' +
        'var(--vx-radius-pill)' +
        '}',
      '.pill-btn.active{background:#e8f0fe;color:#1a73e8;border-color:#aecbfa}',
      '.close{border:none;background:transparent;font-size:16px;padding:2px 6px;border-radius:6px}',
      '.close:hover,.pill-btn:hover{background:' + 'var(--vx-surface-hover)' + '}',
      '.body{padding:14px 18px;overflow-y:auto;overscroll-behavior:contain;font-size:13.5px;line-height:1.6;display:flex;flex-direction:column;gap:12px}',
      '.prompt{align-self:flex-end;background:' +
        'var(--vx-surface-hover)' +
        ';color:' +
        'var(--vx-on-surface)' +
        ';padding:8px 13px;border-radius:14px;font-size:13px;max-width:85%}',
      '.answer{color:' + 'var(--vx-on-surface)' + '}',
      '.answer p{margin:0 0 8px}.answer p:last-child{margin-bottom:0}',
      '.answer h1,.answer h2,.answer h3,.answer h4{font-size:14px;font-weight:600;margin:10px 0 6px;color:' +
        'var(--vx-on-surface)' +
        '}',
      '.answer ul,.answer ol{margin:4px 0 8px;padding-inline-start:20px}.answer li{margin-bottom:4px}',
      '.answer code{background:' +
        'var(--vx-surface-hover)' +
        ';color:' +
        'var(--vx-on-surface)' +
        ';padding:1px 5px;border-radius:4px;font-family:' +
        'var(--vx-font-mono)' +
        ';font-size:12px}',
      '.answer pre code{background:transparent;padding:0;color:inherit}',
      '.code-box{background:' +
        'var(--vx-surface-subtle)' +
        ';color:' +
        'var(--vx-on-surface)' +
        ';border:1px solid ' +
        'var(--vx-border-subtle)' +
        ';border-radius:' +
        'var(--vx-radius-row)' +
        ';overflow:hidden;margin:8px 0}',
      '.code-hdr{display:flex;justify-content:space-between;align-items:center;padding:6px 12px;background:' +
        'var(--vx-surface-header)' +
        ';border-bottom:1px solid ' +
        'var(--vx-border-subtle)' +
        ';font-family:' +
        'var(--vx-font-sans)' +
        ';font-size:11.5px;font-weight:500;color:' +
        'var(--vx-on-surface-secondary)' +
        '}',
      '.copy-btn{border:1px solid ' +
        'var(--vx-border)' +
        ';background:' +
        'var(--vx-surface-solid)' +
        ';color:' +
        'var(--vx-on-surface-secondary)' +
        ';border-radius:6px;padding:2px 8px;font-size:11px;cursor:pointer}',
      '.copy-btn:hover{background:' +
        'var(--vx-surface-hover)' +
        ';color:' +
        'var(--vx-on-surface)' +
        '}',
      'pre{margin:0;padding:10px 12px;font-family:' +
        'var(--vx-font-mono)' +
        ';font-size:12px;line-height:1.5;overflow-x:auto;white-space:pre}',
    ].join('')

    const card = document.createElement('div')
    card.className = 'card'

    const hdr = document.createElement('div')
    hdr.className = 'hdr'
    const hdrLeft = document.createElement('div')
    hdrLeft.className = 'hdr-left'
    const dot = document.createElement('span')
    dot.className = 'dot'
    const label = document.createElement('span')
    // BUG-31 (M0.3): hard-coded French strings go through Lingui like every
    // other user-facing string.
    label.textContent = t`Cached last exchange (${snap.turnCount} turns)`
    hdrLeft.append(dot, label)

    const hdrActions = document.createElement('div')
    hdrActions.className = 'hdr-actions'
    const pinBtn = document.createElement('button')
    pinBtn.className = 'pill-btn'
    pinBtn.type = 'button'
    pinBtn.textContent = t`Keep`
    pinBtn.addEventListener('click', () => {
      previewPinned = !previewPinned
      pinBtn.classList.toggle('active', previewPinned)
      pinBtn.textContent = previewPinned ? t`Pinned` : t`Keep`
    })

    const closeBtn = document.createElement('button')
    closeBtn.className = 'close'
    closeBtn.type = 'button'
    closeBtn.textContent = '×'
    closeBtn.addEventListener('click', () => dismissPreview(true))

    hdrActions.append(pinBtn, closeBtn)
    hdr.append(hdrLeft, hdrActions)

    const body = document.createElement('div')
    body.className = 'body'
    body.addEventListener(
      'wheel',
      () => {
        userInteracted = true
        label.textContent = t`Cached last exchange (${snap.turnCount} turns) • Reading`
      },

      { passive: true }
    )
    if (snap.prompt) {
      const pEl = document.createElement('div')
      pEl.className = 'prompt'
      pEl.textContent = snap.prompt
      body.appendChild(pEl)
    }
    if (snap.answerMarkdown) {
      const aEl = document.createElement('div')
      aEl.className = 'answer'
      renderMarkdown(aEl, snap.answerMarkdown)
      body.appendChild(aEl)
    }
    card.append(hdr, body)
    sr.append(style, card)
    const attach = () => {
      if (previewDismissed || !document.body) return
      document.body.appendChild(host)
      previewHost = host
    }
    if (document.body) attach()
    else {
      document.addEventListener('DOMContentLoaded', attach, { once: true })
      teardowns.push(() => document.removeEventListener('DOMContentLoaded', attach))
    }
  }
  // SEC-14 (M0.2) + M4 + M20: the cache is opt-in with a settings-driven TTL.
  // Nothing is read or written unless `privacy.threadCacheOptIn` is on (the
  // v0.3.x popup flag seeds the setting during migration). M20: the snapshot
  // rides the rpc wire to the background, which seals it through the offscreen
  // vault document (AES-GCM, non-extractable key) before anything touches
  // chrome.storage — the content script never writes prompt/answer bytes
  // itself, and an unavailable vault degrades to no cache, never plaintext.
  const readCacheFlag = (): boolean => getSettingsSnapshot().privacy.threadCacheOptIn
  const saveSnapshot = () => {
    // BUG-21 (M0.3): recompute the key from the CURRENT url — the thread may
    // have changed without a page load since init (cross-thread
    // contamination).
    const cacheKey = getConversationCacheKey()
    if (!cacheKey) return
    const extracted = extractLastExchangeMarkdown()
    if (!extracted) return
    if (!readCacheFlag()) return
    void rpc('cache.put', { key: cacheKey, snapshot: extracted }).then((res) => {
      if (!res.ok) {
        console.warn('[Vexel] Thread cache write not persisted:', res.error.code)
      }
    })
  }
  if (readCacheFlag()) {
    const cacheKey = getConversationCacheKey()
    if (cacheKey) {
      void rpc('cache.get', { key: cacheKey }).then((res) => {
        if (!res.ok) return
        const snap = res.value.snapshot
        if (snap && (snap.prompt || snap.answerMarkdown)) mountPreview(snap)
      })
    }
  }
  const waitRealTurns = () => {
    if (!document.body) return
    // M10 (milestones/M10.md): the private body MutationObserver + 900 ms
    // settle loop is a hub subscription on the idle lane — the settle is
    // the idle cadence itself, and the observer is the page's ONE shared
    // observer. The 25 s stop timer stays: the preview hand-off is a
    // bounded-lifetime concern.
    const hub = getSharedObserverHub()
    let unsubHub: (() => void) | undefined
    const onDelivery = (): void => {
      if (isRealLastTurnStable()) {
        unsubHub?.()
        unsubHub = undefined
        dismissPreview(false)
        saveSnapshot()
      }
    }
    unsubHub = hub?.subscribe({ priority: 'idle', label: 'instant-preview' }, onDelivery)
    const stopTimer = window.setTimeout(() => {
      unsubHub?.()
      unsubHub = undefined
    }, 25000)
    teardowns.push(() => {
      window.clearTimeout(stopTimer)
      unsubHub?.()
      unsubHub = undefined
    })
  }
  if (document.body) waitRealTurns()
  else {
    document.addEventListener('DOMContentLoaded', waitRealTurns, { once: true })
    teardowns.push(() => document.removeEventListener('DOMContentLoaded', waitRealTurns))
  }
  const onAimRenderComplete = (): void => {
    window.setTimeout(() => {
      if (isRealLastTurnStable()) dismissPreview(false)
    }, 500)
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(saveSnapshot, { timeout: 1000 })
    } else {
      window.setTimeout(saveSnapshot, 300)
    }
  }
  document.addEventListener('aimRenderComplete', onAimRenderComplete, true)
  teardowns.push(() => {
    document.removeEventListener('aimRenderComplete', onAimRenderComplete, true)
  })
  const finalSaveTimer = window.setTimeout(saveSnapshot, 6500)
  teardowns.push(() => window.clearTimeout(finalSaveTimer))
  // M6 dispose() contract: drop the preview host, then every tracked global.
  return () => {
    dismissPreview(true)
    for (const teardown of teardowns) {
      try {
        teardown()
      } catch {
        // One teardown must never block the others (M2 contract).
      }
    }
    teardowns.length = 0
  }
}
