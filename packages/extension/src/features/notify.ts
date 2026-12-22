/**
 * M33 (milestones/M33.md) — the notification centre.
 *
 * ROADMAP.md §P2, M33 scope lines pinned here (quoted verbatim):
 *   "`notify({kind, title, detail, actions, ttl})` API; kinds:
 *   info/success/warning/error/progress."
 *   "Queue with stacking, dedupe by key, pause on hover/focus, error
 *   TTL >= 8 s or sticky."
 *   "Undo/Retry action support with timeouts (used by save and paste)."
 *   "History drawer (last 50) accessible from the popup and a shortcut."
 *   "Progress notifications for long operations (pack, install)."
 *
 * BUG-04's structural-severity contract (M0.3) rides the M30 vx-toast
 * primitive; what this module replaces is the one-global-toast surface:
 * notifications now STACK (an error is never hidden by a later success),
 * dedupe by key, and pause their timers while the user hovers or focuses
 * them. Errors are never auto-dismissed within 8 s (clamped in the queue,
 * not left to call sites). Every notification is recorded into a last-50
 * history ring (the drawer, Alt+N) and mirrored to the background worker
 * over the typed RPC wire so the popup can list it.
 *
 * The queue is pure logic with an injectable clock (unit-tested without a
 * DOM); the surface is a thin shell over the shared primitives. The regex
 * severity logic BUG-04 punished was deleted in M0.3 — kinds stay
 * structural and every call site passes one explicitly (AST test).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { rpc } from '@vexel/protocol'
import { getShortcutCenter } from './shortcut-center'
import type { VxToastHostElement, VxToastElement } from '@vexel/ui'
import {
  NotificationQueue,
  type NotifyHandle,
  type NotifyInput,
  type QueuedNotification,
} from './notify-queue'

// The pure queue core lives in `./notify-queue` (no DOM, no i18n); the
// public surface re-exports it under the single `features/notify` seam.
export {
  NOTIFY_KINDS,
  NotificationQueue,
  resolveTtl,
  systemClock,
  type HistoryEntry,
  type NotifyAction,
  type NotifyFn,
  type NotifyHandle,
  type NotifyInput,
  type NotifyKind,
  type NotificationQueueOptions,
  type QueuedNotification,
  type QueueClock,
} from './notify-queue'

// ---------------------------------------------------------------------------
// The DOM surface: queued pills over the M30 primitives + the history drawer.
// ---------------------------------------------------------------------------

const ACTION_BUTTON_STYLE: Record<string, string> = {
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  color: 'var(--vx-accent, #1a73e8)',
  font: 'inherit',
  fontSize: '12px',
  fontWeight: '600',
  letterSpacing: '-0.01em',
  padding: '2px 4px',
  borderRadius: '999px',
  cursor: 'pointer',
  flexShrink: '0',
}

const DRAWER_CSS = `
.drawer {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483647;
  width: min(360px, calc(100vw - 32px));
  max-height: min(70vh, 480px);
  display: flex;
  flex-direction: column;
  background: var(--vx-surface, #fff);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 14px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12.5px;
  overflow: hidden;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px 8px;
  font-weight: 600;
}
.rows { overflow-y: auto; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 6px; }
.row {
  display: flex;
  gap: 8px;
  align-items: baseline;
  padding: 7px 9px;
  border: 1px solid var(--vx-border-subtle, #eceff1);
  border-radius: 10px;
}
.stamp { color: var(--vx-on-surface-muted, #80868b); font-variant-numeric: tabular-nums; flex-shrink: 0; }
.kind { font-weight: 600; flex-shrink: 0; }
.empty { color: var(--vx-on-surface-muted, #80868b); padding: 8px 2px; }
`

let surface: {
  queue: NotificationQueue
  host: VxToastHostElement | null
  drawer: HTMLElement | null
  elementByItem: Map<number, HTMLElement>
  elementByKey: Map<string, number>
  offPush: () => void
  offExpire: () => void
  onKeyDown: (ev: Event) => void
  document: Document
  disposed: boolean
} | null = null

/** M37: the Alt+N history binding's central-keymap registration. */
let offHistoryShortcut: (() => void) | null = null

/** Initialize the shared surface (idempotent; boot calls this once). */
export function initNotificationSurface(doc: Document = document): void {
  if (surface && !surface.disposed) return
  const queue = new NotificationQueue()
  surface = {
    queue,
    host: null,
    drawer: null,
    elementByItem: new Map(),
    elementByKey: new Map(),
    offPush: () => undefined,
    offExpire: () => undefined,
    onKeyDown: () => undefined,
    document: doc,
    disposed: false,
  }

  surface.offPush = queue.onPush((item) => renderNotification(item))
  surface.offExpire = queue.onExpire((item) => removeElement(item.id))
  // M37: the Alt+N history shortcut lives in the central keymap now — the
  // center's editable guard is STRICTER than the old data-vexel-ui-only
  // check (it also covers the host composer, the BUG-07-class hazard the
  // plan calls out) and the remap applies live from the settings schema.
  offHistoryShortcut = getShortcutCenter().register('notify.history', () => toggleHistoryDrawer())
  surface.onKeyDown = (ev) => {
    const key = (ev as KeyboardEvent).key
    if (key === 'Escape' && surface?.drawer) {
      ev.preventDefault()
      hideHistoryDrawer()
    }
  }
  doc.addEventListener('keydown', surface.onKeyDown, true)
}

/** Tear the surface down (tests; feature dispose). */
export function disposeNotificationSurface(): void {
  if (!surface) return
  surface.offPush()
  surface.offExpire()
  surface.document.removeEventListener('keydown', surface.onKeyDown, true)
  offHistoryShortcut?.()
  offHistoryShortcut = null
  surface.host?.remove()
  surface.drawer?.remove()
  surface.disposed = true
  surface = null
}

/**
 * The toast family registers through a LAZY module: `@vexel/ui` is
 * sideEffects:false, so a bare import never carries the custom-element
 * registration into the production bundle, and toast.ts would blow the M11
 * boot budget if registered eagerly (notify is on the boot path). The first
 * notification loads it; the already-connected `<vx-toast-host>` upgrades in
 * place and the notification re-renders.
 */
let toastPrimitive: Promise<unknown> | null = null

function ensureToastPrimitive(): Promise<unknown> {
  toastPrimitive ??= import('./ui-toast').catch(() => null)
  return toastPrimitive
}

function toastHost(doc: Document): VxToastHostElement | null {
  if (!surface) return null
  if (surface.host && surface.host.isConnected) return surface.host
  const target = doc.body || doc.documentElement
  if (!target) return null
  if (!surface.host) {
    surface.host = doc.createElement('vx-toast-host') as VxToastHostElement
    surface.host.id = 'vexel-toast-host'
    // M33: hovering or focusing the region pauses the timers (the user is
    // reading — nothing may vanish under the pointer).
    surface.host.addEventListener('pointerenter', () => surface?.queue.pause())
    surface.host.addEventListener('pointerleave', () => surface?.queue.resume())
    surface.host.addEventListener('focusin', () => surface?.queue.pause())
    surface.host.addEventListener('focusout', () => surface?.queue.resume())
    target.append(surface.host)
  } else {
    target.append(surface.host)
  }
  return surface.host
}

function renderNotification(item: QueuedNotification): void {
  if (!surface) return
  removeElement(item.id, true)
  if (item.key !== null) {
    const existingId = surface.elementByKey.get(item.key)
    if (existingId !== undefined) removeElement(existingId)
  }
  const host = toastHost(surface.document)
  if (!host) return
  if (typeof host.push !== 'function') {
    // Not upgraded yet: load the primitive once, then re-render this item.
    // Content-script isolated worlds have no custom-element registry
    // (customElements is null in Chromium) and DOM-less node realms do not
    // bind the identifier at all — the load could never upgrade the host,
    // so it is skipped there. The typeof check reads the realm without
    // touching an unbound identifier (the bare read throws ReferenceError).
    if (
      typeof customElements !== 'undefined' &&
      customElements !== null &&
      toastPrimitive === null
    ) {
      void ensureToastPrimitive().then(() => renderNotification(item))
    }
    return
  }
  const text = item.detail ? item.title + ' — ' + item.detail : item.title
  const toast = host.push(text, { kind: item.kind, duration: item.ttlMs }) as HTMLElement &
    VxToastElement
  for (const action of item.actions) {
    const button = surface.document.createElement('button')
    button.type = 'button'
    button.dataset.vexelAction = 'true'
    button.textContent = action.label
    Object.assign(button.style, ACTION_BUTTON_STYLE)
    button.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      action.run()
      surface?.queue.dismiss(item.id)
      removeElement(item.id)
    })
    toast.append(button)
  }
  toast.addEventListener('vx-dismiss', () => {
    surface?.queue.dismiss(item.id)
    removeElement(item.id)
  })
  surface.elementByItem.set(item.id, toast)
  if (item.key !== null) surface.elementByKey.set(item.key, item.id)
  // Mirror into the background ring (fire-and-forget; the popup reads it).
  void rpc('notify.push', { kind: item.kind, title: item.title, detail: item.detail, at: item.at })
}

function removeElement(id: number, keepKey = false): void {
  if (!surface) return
  const element = surface.elementByItem.get(id)
  if (element) {
    surface.elementByItem.delete(id)
    element.remove()
  }
  if (!keepKey) {
    for (const [key, keyedId] of surface.elementByKey) {
      if (keyedId === id) surface.elementByKey.delete(key)
    }
  }
}

function toggleHistoryDrawer(): void {
  if (surface?.drawer) hideHistoryDrawer()
  else showHistoryDrawer()
}

function hideHistoryDrawer(): void {
  surface?.drawer?.remove()
  if (surface) surface.drawer = null
}

function showHistoryDrawer(): void {
  if (!surface) return
  const doc = surface.document
  const target = doc.body || doc.documentElement
  if (!target) return
  const drawer = doc.createElement('div')
  drawer.setAttribute('data-vexel-ui', 'true')
  drawer.setAttribute('data-vexel-notify-history', '')
  drawer.setAttribute('role', 'dialog')
  drawer.setAttribute('aria-label', t`Notifications`)
  const style = doc.createElement('style')
  style.textContent = DRAWER_CSS
  const head = doc.createElement('div')
  head.className = 'head'
  const title = doc.createElement('span')
  title.textContent = t`Notifications`
  const close = doc.createElement('button')
  close.type = 'button'
  close.dataset.vexelHistoryClose = ''
  close.setAttribute('aria-label', t`Close`)
  close.textContent = '×'
  Object.assign(close.style, ACTION_BUTTON_STYLE)
  close.addEventListener('click', () => hideHistoryDrawer())
  head.append(title, close)
  const rows = doc.createElement('div')
  rows.className = 'rows'
  const history = surface.queue.history()
  if (history.length === 0) {
    const empty = doc.createElement('div')
    empty.className = 'empty'
    empty.textContent = t`No notifications yet`
    rows.append(empty)
  }
  for (const entry of history) {
    const row = doc.createElement('div')
    row.className = 'row'
    row.setAttribute('data-vexel-history-row', '')
    const stamp = doc.createElement('span')
    stamp.className = 'stamp'
    stamp.setAttribute('data-vexel-history-stamp', '')
    stamp.textContent = formatStamp(entry.at)
    const kind = doc.createElement('span')
    kind.className = 'kind'
    kind.textContent = entry.kind
    const label = doc.createElement('span')
    label.textContent = entry.detail ? entry.title + ' — ' + entry.detail : entry.title
    row.append(stamp, kind, label)
    rows.append(row)
  }
  drawer.append(style, head, rows)
  target.append(drawer)
  surface.drawer = drawer
}

/** `HH:MM:SS` on the local clock — the history timestamp. */
function formatStamp(at: number): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
}

/**
 * The singleton `notify` — the seam features are wired with
 * (`ui.notify`). Lazily boots the surface so any entry point works.
 */
export function notify(input: NotifyInput): NotifyHandle {
  initNotificationSurface()
  const s = surface
  if (!s) {
    // No document at all (worker contexts): degrade to a history-less no-op.
    return {
      id: 0,
      update: () => undefined,
      complete: () => undefined,
      fail: () => undefined,
      dismiss: () => undefined,
    }
  }
  const item = s.queue.push(input)
  return {
    id: item.id,
    update: (patch) => s.queue.update(item.id, patch),
    complete: (patch) => s.queue.complete(item.id, patch),
    fail: (detail) => s.queue.fail(item.id, detail),
    dismiss: () => {
      s.queue.dismiss(item.id)
      removeElement(item.id)
    },
  }
}
