import { t } from '@lingui/core/macro'
import '../i18n'
import { animate } from './waapi'
import { createLucideIcon, type LucideIconName } from './icons'
import { UI_COLORS, UI_FONT_SANS, UI_RADII, UI_SHADOWS } from './ui-tokens'

/**
 * M0.3 (milestones/M0.md, BUG-04): toast severity is a structural fact, not
 * a guess from localized text.
 *
 *   "`showToast(message, {kind})`; remove regex; add `role=status`."
 *
 * The old renderer regexed the localized message (EN+FR keywords), so in
 * de/es/pt-BR/ja/zh-CN/ko every failure rendered with the green success
 * check, and the toast had no live-region role. Every call site passes an
 * explicit `kind` (enforced by test/unit/toast.test.ts); the default is the
 * neutral info kind.
 */

export type ToastKind = 'success' | 'error' | 'info'

export type ToastFn = (message: string, opts?: { kind?: ToastKind }) => void

let activeToastEl: HTMLDivElement | null = null
let activeToastTimer: number | undefined

const KIND_STYLE: Record<
  ToastKind,
  { bg: string; fg: string; border: string; icon: LucideIconName }
> = {
  success: {
    bg: UI_COLORS.successSoft,
    fg: UI_COLORS.success,
    border: UI_COLORS.border,
    icon: 'check',
  },
  error: {
    bg: UI_COLORS.dangerSoft,
    fg: UI_COLORS.danger,
    border: 'rgba(197, 34, 31, 0.24)',
    icon: 'alert-circle',
  },
  info: {
    bg: UI_COLORS.surfaceHover,
    fg: UI_COLORS.textSecondary,
    border: UI_COLORS.border,
    icon: 'info',
  },
}

export function showToast(message: string, opts?: { kind?: ToastKind }): void {
  const kind: ToastKind = opts?.kind ?? 'info'
  const target = document.body || document.documentElement
  if (!target) return
  if (activeToastTimer) {
    globalThis.clearTimeout(activeToastTimer)
    activeToastTimer = undefined
  }
  if (activeToastEl) {
    activeToastEl.remove()
    activeToastEl = null
  }
  const style = KIND_STYLE[kind]
  const toast = document.createElement('div')
  toast.dataset.vexelUi = 'true'
  // BUG-04: a toast is a status live region so assistive tech announces it.
  toast.setAttribute('role', 'status')
  toast.setAttribute('aria-live', 'polite')
  const badge = document.createElement('span')
  Object.assign(badge.style, {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    height: '20px',
    borderRadius: UI_RADII.pill,
    backgroundColor: style.bg,
    color: style.fg,
    flexShrink: '0',
  })
  badge.append(createLucideIcon(style.icon, 12, 'currentColor'))

  const label = document.createElement('span')
  label.textContent = t`Vexel: ${message}`
  Object.assign(label.style, {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  })

  toast.append(badge, label)
  Object.assign(toast.style, {
    position: 'fixed',
    bottom: '22px',
    right: '22px',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '9px',
    maxWidth: 'min(420px, calc(100vw - 44px))',
    backgroundColor: UI_COLORS.surface,
    backdropFilter: 'blur(18px)',
    color: UI_COLORS.text,
    border: `1px solid ${style.border}`,
    padding: '8px 14px 8px 9px',
    borderRadius: UI_RADII.pill,
    fontSize: '12.5px',
    fontWeight: '500',
    letterSpacing: '-0.01em',
    fontFamily: UI_FONT_SANS,
    boxShadow: UI_SHADOWS.floating,
    zIndex: '2147483647',
    opacity: '0',
    transform: 'translateY(8px) scale(0.97)',
  })
  target.append(toast)
  activeToastEl = toast
  animate(
    toast,
    { opacity: 1, y: 0, scale: 1 },
    { type: 'spring', stiffness: 520, damping: 34, mass: 0.7 }
  )
  activeToastTimer = globalThis.setTimeout(() => {
    animate(toast, { opacity: 0, y: 6, scale: 0.98 }, { duration: 0.18 }).finished.then(() => {
      toast.remove()
      if (activeToastEl === toast) activeToastEl = null
    })
  }, 2900)
}
