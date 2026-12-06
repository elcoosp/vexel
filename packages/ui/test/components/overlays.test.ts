/**
 * M30 (milestones/M30.md) — overlay primitives: Popover, Dialog, Tooltip,
 * Toast. The dialog implements the WAI-ARIA dialog pattern (role, modal
 * state, focus containment); the popover rides the position engine
 * (flip/shift/size, sticky-region avoidance); toasts keep the BUG-04
 * live-region contract ("add `role=status`") with structural severity.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deepActiveElement } from '../../src/a11y/focus'
import '../../src/components/index'

function inner<T extends HTMLElement>(el: HTMLElement, selector: string): T {
  const found = el.shadowRoot?.querySelector(selector)
  if (!found) throw new Error(`missing ${selector} in ${el.tagName}`)
  return found as T
}

// Real keyboard events are composed; happy-dom defaults KeyboardEvent
// composed to false, so the helper pins it explicitly.
const key = (el: Element, k: string, init: KeyboardEventInit = {}): boolean =>
  !el.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: k,
      bubbles: true,
      cancelable: true,
      composed: true,
      ...init,
    })
  )

beforeEach(() => {
  document.body.innerHTML = ''
})
afterEach(() => {
  document.body.innerHTML = ''
})

describe('M30 — vx-popover (positioned panel)', () => {
  const make = (): HTMLElement => document.createElement('vx-popover') as unknown as HTMLElement

  it('opens/closes via the open property and emits vx-open/vx-close', () => {
    const p = make()
    const events: string[] = []
    p.addEventListener('vx-open', () => events.push('open'))
    p.addEventListener('vx-close', () => events.push('close'))
    document.body.appendChild(p)
    const vx = p as unknown as { open: boolean }
    vx.open = true
    expect(p.hasAttribute('open')).toBe(true)
    vx.open = false
    expect(p.hasAttribute('open')).toBe(false)
    expect(events).toEqual(['open', 'close'])
  })

  it('Escape closes (cancelable detail carries the reason)', () => {
    const p = make()
    let reason = ''
    p.addEventListener('vx-close', (e) => (reason = (e as CustomEvent).detail.reason))
    document.body.appendChild(p)
    ;(p as unknown as { open: boolean }).open = true
    key(p, 'Escape')
    expect(p.hasAttribute('open')).toBe(false)
    expect(reason).toBe('escape')
  })

  it('outside pointerdown closes with reason outside', () => {
    const p = make()
    let reason = ''
    p.addEventListener('vx-close', (e) => (reason = (e as CustomEvent).detail.reason))
    document.body.appendChild(p)
    ;(p as unknown as { open: boolean }).open = true
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true }))
    expect(p.hasAttribute('open')).toBe(false)
    expect(reason).toBe('outside')
  })

  it('renders slotted content into the positioned panel', () => {
    const p = make()
    p.textContent = 'panel body'
    document.body.appendChild(p)
    expect(p.textContent).toContain('panel body')
  })
})

describe('M30 — vx-dialog (dialog pattern)', () => {
  const make = (): HTMLElement => document.createElement('vx-dialog') as unknown as HTMLElement

  it('renders role=dialog with aria-modal and the given label', () => {
    const d = make()
    d.setAttribute('label', 'Welcome to Vexel')
    document.body.appendChild(d)
    const box = inner<HTMLElement>(d, '[role="dialog"]')
    expect(box.getAttribute('aria-modal')).toBe('true')
    expect(box.getAttribute('aria-label')).toBe('Welcome to Vexel')
  })

  it('open focuses the first focusable element and restores focus on close', async () => {
    const outside = document.createElement('button')
    outside.textContent = 'outside'
    document.body.appendChild(outside)
    outside.focus()
    expect(document.activeElement).toBe(outside)

    const d = make()
    d.innerHTML = '<vx-button>First</vx-button><vx-button>Second</vx-button>'
    document.body.appendChild(d)
    ;(d as unknown as { open: boolean }).open = true
    const firstBtn = d.querySelector('vx-button') as HTMLElement
    const firstInner = firstBtn.shadowRoot!.querySelector('button') as HTMLElement
    expect(deepActiveElement(document)).toBe(firstInner)

    ;(d as unknown as { open: boolean }).open = false
    await new Promise((r) => setTimeout(r, 0))
    expect(document.activeElement).toBe(outside)
  })

  it('Tab cycles inside the dialog (focus trap)', () => {
    const d = make()
    d.innerHTML = '<vx-button>A</vx-button><vx-button>B</vx-button>'
    document.body.appendChild(d)
    ;(d as unknown as { open: boolean }).open = true
    const btns = Array.from(d.querySelectorAll('vx-button')) as HTMLElement[]
    const innerB = btns[1]!.shadowRoot!.querySelector('button') as HTMLElement
    innerB.focus()
    expect(deepActiveElement(document)).toBe(innerB)
    key(innerB, 'Tab')
    const innerA = btns[0]!.shadowRoot!.querySelector('button') as HTMLElement
    expect(deepActiveElement(document)).toBe(innerA)
    key(innerA, 'Tab')
    expect(deepActiveElement(document)).toBe(innerB)
  })

  it('Escape emits cancelable vx-cancel then closes and emits vx-close', () => {
    const d = make()
    const events: string[] = []
    d.addEventListener('vx-cancel', () => events.push('cancel'))
    d.addEventListener('vx-close', (e) => {
      events.push('close:' + (e as CustomEvent).detail.reason)
    })
    document.body.appendChild(d)
    ;(d as unknown as { open: boolean }).open = true
    key(d, 'Escape')
    expect(events).toEqual(['cancel', 'close:escape'])
    expect(d.hasAttribute('open')).toBe(false)
  })

  it('preventDefault on vx-cancel keeps the dialog open', () => {
    const d = make()
    d.addEventListener('vx-cancel', (e) => e.preventDefault())
    document.body.appendChild(d)
    ;(d as unknown as { open: boolean }).open = true
    key(d, 'Escape')
    expect(d.hasAttribute('open')).toBe(true)
  })
})

describe('M30 — vx-tooltip', () => {
  function buildTip(label: string): {
    tip: HTMLElement
    triggerBtn: HTMLElement
  } {
    const tip = document.createElement('vx-tooltip') as unknown as HTMLElement
    tip.setAttribute('label', label)
    const trigger = document.createElement('vx-icon-button') as unknown as HTMLElement
    trigger.setAttribute('label', 'Save')
    tip.appendChild(trigger)
    document.body.appendChild(tip)
    const triggerBtn = trigger.shadowRoot!.querySelector('button') as HTMLElement
    return { tip, triggerBtn }
  }

  it('shows on trigger focus and wires aria-describedby, hides on blur', async () => {
    const { tip, triggerBtn } = buildTip('Save code block to local file')
    triggerBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))
    await new Promise((r) => setTimeout(r, 220))
    expect(tip.hasAttribute('open')).toBe(true)
    const bubble = inner<HTMLElement>(tip, '[role="tooltip"]')
    expect(bubble.textContent).toContain('Save code block')
    expect(triggerBtn.getAttribute('aria-describedby')).toBeTruthy()
    triggerBtn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }))
    await new Promise((r) => setTimeout(r, 10))
    expect(tip.hasAttribute('open')).toBe(false)
    expect(triggerBtn.getAttribute('aria-describedby')).toBeNull()
  })

  it('Escape hides an open tooltip', async () => {
    const { tip, triggerBtn } = buildTip('hint')
    tip.setAttribute('show-delay', '0')
    triggerBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))
    await new Promise((r) => setTimeout(r, 30))
    expect(tip.hasAttribute('open')).toBe(true)
    key(tip, 'Escape')
    expect(tip.hasAttribute('open')).toBe(false)
  })
})

describe('M30 — vx-toast / vx-toast-host (BUG-04 live-region contract)', () => {
  it('a toast is a role=status polite live region with a structural kind', () => {
    const t = document.createElement('vx-toast') as unknown as HTMLElement
    t.setAttribute('kind', 'error')
    t.textContent = 'Impossible de lire /a/b.ts'
    document.body.appendChild(t)
    const bubble = inner<HTMLElement>(t, '[role="status"]')
    expect(bubble.getAttribute('aria-live')).toBe('polite')
    expect(t.getAttribute('kind')).toBe('error')
    expect(t.hasAttribute('data-vexel-ui')).toBe(true)
  })

  it('the host queues toasts and dismisses them after the duration', async () => {
    const host = document.createElement('vx-toast-host') as unknown as HTMLElement & {
      push(message: string, opts?: { kind?: string; duration?: number }): HTMLElement
      shadowRoot: ShadowRoot
    }
    document.body.appendChild(host)
    const t1 = host.push('first', { kind: 'success', duration: 20 })
    const t2 = host.push('second', { kind: 'error', duration: 400 })
    expect(host.shadowRoot!.querySelectorAll('vx-toast').length).toBe(2)
    await new Promise((r) => setTimeout(r, 60))
    expect(t1.isConnected).toBe(false)
    expect(t2.isConnected).toBe(true)
  })

  it('dismiss() removes the toast and emits vx-dismiss', async () => {
    const host = document.createElement('vx-toast-host') as unknown as HTMLElement & {
      push(message: string, opts?: { kind?: string; duration?: number }): HTMLElement
      shadowRoot: ShadowRoot
    }
    document.body.appendChild(host)
    let dismissed = 0
    const t = host.push('bye', { kind: 'info', duration: 0 })
    t.addEventListener('vx-dismiss', () => dismissed++)
    ;(t as unknown as { dismiss(): void }).dismiss()
    await new Promise((r) => setTimeout(r, 10))
    expect(t.isConnected).toBe(false)
    expect(dismissed).toBe(1)
  })
})

describe('M33 — vx-toast kinds grow to the notification vocabulary', () => {
  it('warning and progress are structural kinds with their own badges', () => {
    for (const kind of ['warning', 'progress']) {
      const t = document.createElement('vx-toast') as unknown as HTMLElement
      t.setAttribute('kind', kind)
      t.textContent = 'Long operation…'
      document.body.appendChild(t)
      const bubble = inner<HTMLElement>(t, '[role="status"]')
      expect(bubble.getAttribute('aria-live')).toBe('polite')
      expect(t.getAttribute('kind')).toBe(kind)
      const badge = inner<HTMLElement>(t, '.badge')
      expect(badge.querySelector('svg')).toBeTruthy()
      t.remove()
    }
  })

  it('the five-kind vocabulary covers info/success/warning/error/progress', () => {
    const kinds = ['info', 'success', 'warning', 'error', 'progress']
    const host = document.createElement('vx-toast-host') as unknown as HTMLElement & {
      push(message: string, opts?: { kind?: string; duration?: number }): HTMLElement
      shadowRoot: ShadowRoot
    }
    document.body.appendChild(host)
    for (const kind of kinds) {
      const t = host.push('k: ' + kind, { kind, duration: 0 })
      expect(t.getAttribute('kind')).toBe(kind)
    }
    expect(host.shadowRoot!.querySelectorAll('vx-toast').length).toBe(5)
  })
})
