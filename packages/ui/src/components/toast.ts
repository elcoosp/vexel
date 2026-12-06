/**
 * M30 (milestones/M30.md) — Toast primitive (+ host queue).
 *
 * BUG-04's contract becomes the primitive's own: severity is a structural
 * `kind` (never guessed from localized text) and every toast is a
 * `role=status aria-live=polite` region so assistive tech announces it.
 * `vx-toast-host` queues toasts bottom-right and dismisses them after
 * `duration` ms (0 = sticky); the icon set is inline so the package stays
 * dependency-free.
 *
 * M33 (milestones/M33.md) grows the kind vocabulary from the M0.3 trio to
 * the notification centre's five kinds — info / success / warning / error /
 * progress — so the queued notification surface can express warnings and
 * long-running operations without leaving the shared primitive. `progress`
 * is sticky by contract (the caller resolves it via the queue lifecycle).
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'

export type VxToastKind = 'success' | 'error' | 'info' | 'warning' | 'progress'

const ICONS: Record<VxToastKind, string> = {
  success:
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  error:
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4m0 4h.01"/></svg>',
  info: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4m0-4h.01"/></svg>',
  warning:
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4m0 4h.01"/></svg>',
  progress:
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.22-8.56"/></svg>',
}

const TOAST_CSS = `
:host { display: inline-flex; }
:host([hidden]) { display: none; }
.toast {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  max-width: min(420px, calc(100vw - 44px));
  background: var(--vx-surface, rgba(255, 255, 255, 0.98));
  backdrop-filter: blur(18px);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  padding: 8px 14px 8px 9px;
  border-radius: var(--vx-radius-pill, 999px);
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12.5px;
  font-weight: 500;
  letter-spacing: -0.01em;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.05));
  overflow: hidden;
}
.badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: var(--vx-radius-pill, 999px);
  flex-shrink: 0;
}
:host([kind='success']) .badge { background: var(--vx-success-soft, #e6f4ea); color: var(--vx-success, #137333); }
:host([kind='error']) .badge { background: var(--vx-danger-soft, #fce8e6); color: var(--vx-danger, #c5221f); }
:host([kind='info']) .badge { background: var(--vx-surface-hover, #f1f3f4); color: var(--vx-on-surface-secondary, #3c4043); }
:host([kind='warning']) .badge { background: var(--vx-warning-soft, #fef7e0); color: var(--vx-warning, #b45309); }
:host([kind='progress']) .badge { background: var(--vx-accent-soft, #e8f0fe); color: var(--vx-accent, #1a73e8); }
:host([kind='error']) .toast { border-color: rgba(197, 34, 31, 0.24); }
.label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

export class VxToastElement extends VxElement {
  static override vxProps: VxProps = {
    kind: { type: 'string', reflect: true, default: 'info' },
    duration: { type: 'number' },
  }

  #timer: number | undefined
  #bubble: HTMLDivElement | null = null

  protected override vxRender(): void {
    const root = this.vxShadow(TOAST_CSS)
    const doc = this.ownerDocument
    const bubble = doc.createElement('div')
    bubble.className = 'toast'
    bubble.setAttribute('part', 'toast')
    // BUG-04: a toast is a status live region so assistive tech announces
    // it; severity rides the structural `kind`, never the message text.
    bubble.setAttribute('role', 'status')
    bubble.setAttribute('aria-live', 'polite')
    const badge = doc.createElement('span')
    badge.className = 'badge'
    badge.innerHTML = ICONS[String(this.vxValue('kind') ?? 'info') as VxToastKind]
    const label = doc.createElement('span')
    label.className = 'label'
    label.setAttribute('part', 'label')
    label.append(doc.createElement('slot'))
    bubble.append(badge, label)
    root.append(bubble)
    this.#bubble = bubble
    this.#schedule()
  }

  protected override vxDisconnected(): void {
    if (this.#timer !== undefined) {
      globalThis.clearTimeout(this.#timer)
      this.#timer = undefined
    }
  }

  #schedule(): void {
    const duration = Number(this.vxValue('duration') ?? 0)
    if (!Number.isFinite(duration) || duration <= 0) return
    if (this.#timer !== undefined) globalThis.clearTimeout(this.#timer)
    this.#timer = globalThis.setTimeout(() => this.dismiss(), duration) as unknown as number
  }

  /** Remove the toast from the host queue and announce dismissal. */
  dismiss(): void {
    if (this.#timer !== undefined) {
      globalThis.clearTimeout(this.#timer)
      this.#timer = undefined
    }
    this.emit('vx-dismiss')
    this.remove()
  }

  protected override vxChanged(name: string): void {
    if (name === 'duration') this.#schedule()
    if (name === 'kind' && this.#bubble) {
      const badge = this.#bubble.querySelector('.badge')
      if (badge) badge.innerHTML = ICONS[String(this.vxValue('kind') ?? 'info') as VxToastKind]
    }
  }
}

defineVxElement('vx-toast', VxToastElement)

const HOST_CSS = `
:host { display: contents; }
.region {
  position: fixed;
  bottom: 22px;
  right: 22px;
  z-index: 2147483647;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}
`

export class VxToastHostElement extends VxElement {
  static override vxProps: VxProps = {}

  #region: HTMLDivElement | null = null

  protected override vxRender(): void {
    const root = this.vxShadow(HOST_CSS)
    this.#region = this.ownerDocument.createElement('div')
    this.#region.className = 'region'
    this.#region.setAttribute('part', 'region')
    this.#region.setAttribute('role', 'region')
    this.#region.setAttribute('aria-label', 'Notifications')
    root.append(this.#region)
  }

  /**
   * Queue a toast. `duration` ms until auto-dismiss (0 = sticky until
   * dismiss()). Returns the created toast element.
   */
  push(message: string, opts?: { kind?: VxToastKind; duration?: number }): HTMLElement {
    if (!this.#region) throw new Error('vx-toast-host not rendered (not connected)')
    const toast = this.ownerDocument.createElement('vx-toast') as HTMLElement & VxToastElement
    toast.setAttribute('data-vexel-ui', 'true')
    toast.setAttribute('kind', opts?.kind ?? 'info')
    toast.setAttribute('duration', String(opts?.duration ?? 2900))
    toast.textContent = message
    this.#region.append(toast)
    return toast
  }
}

defineVxElement('vx-toast-host', VxToastHostElement)
