import { t } from '@lingui/core/macro'
import '../i18n'
// M30: the side-effect import registers the primitive custom elements in
// this realm; the classes themselves are only used as types here.
import '@vexel/ui'
import type { VxToastHostElement, VxToastElement } from '@vexel/ui'

/**
 * M0.3 (milestones/M0.md, BUG-04): toast severity is a structural fact, not
 * a guess from localized text — now riding the M30 primitive.
 *
 *   "`showToast(message, {kind})`; remove regex; add `role=status`."
 *
 * M30 (milestones/M30.md) migrates the toast surface to the shared
 * `vx-toast`/`vx-toast-host` primitives: severity stays the structural
 * `kind` (the primitive renders the badge icon and the BUG-04
 * `role="status" aria-live="polite"` live region), and the surface keeps
 * the one-visible-toast behavior every call site relies on. Every call
 * site passes an explicit `kind` (enforced by test/dom/toast.test.ts); the
 * default is the neutral info kind.
 */

export type ToastKind = 'success' | 'error' | 'info'

export type ToastFn = (message: string, opts?: { kind?: ToastKind }) => void

let host: VxToastHostElement | null = null
let activeToast: (HTMLElement & VxToastElement) | null = null

/** The page-level toast host (one per document, created on first use). */
function toastHost(): VxToastHostElement | null {
  if (host && host.isConnected) return host
  const target = document.body || document.documentElement
  if (!target) return null
  if (!host) {
    host = document.createElement('vx-toast-host') as VxToastHostElement
    host.id = 'vexel-toast-host'
    target.append(host)
  } else if (!host.isConnected) {
    target.append(host)
  }
  return host
}

export function showToast(message: string, opts?: { kind?: ToastKind }): void {
  const target = toastHost()
  if (!target) return
  const kind: ToastKind = opts?.kind ?? 'info'
  // One visible toast: a new message replaces the previous one (the
  // surface's contract since M0.3 — keep it through the M30 migration).
  if (activeToast && activeToast.isConnected) activeToast.dismiss()
  const toast = target.push(t`Vexel: ${message}`, { kind, duration: 2900 }) as HTMLElement &
    VxToastElement
  activeToast = toast
  toast.addEventListener('vx-dismiss', () => {
    if (activeToast === toast) activeToast = null
  })
}
