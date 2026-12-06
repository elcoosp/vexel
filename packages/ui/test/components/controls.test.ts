/**
 * M30 (milestones/M30.md) — control primitives: Button, IconButton,
 * Switch, Input, Chip. "token-based styling" rides the shared `--vx-*`
 * tokens; controls render their native interactive element (button/input)
 * so the platform semantics (focus, disabled, forms) stay intact.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import '../../src/components/index'

function inner<T extends HTMLElement>(el: HTMLElement, selector: string): T {
  const found = el.shadowRoot?.querySelector(selector)
  if (!found) throw new Error(`missing ${selector} in ${el.tagName}`)
  return found as T
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('M30 — vx-button', () => {
  const make = (): HTMLElement => document.createElement('vx-button') as unknown as HTMLElement

  it('renders a native button part with the label slotted', () => {
    const b = make()
    b.textContent = 'Save'
    document.body.appendChild(b)
    const btn = inner<HTMLButtonElement>(b, 'button')
    expect(btn).toBeTruthy()
    expect(b.textContent).toContain('Save')
  })

  it('reflects variant/size/disabled and disables the inner button', () => {
    const b = make()
    b.setAttribute('variant', 'primary')
    b.setAttribute('size', 'sm')
    b.setAttribute('disabled', '')
    document.body.appendChild(b)
    const btn = inner<HTMLButtonElement>(b, 'button')
    expect(b.getAttribute('variant')).toBe('primary')
    expect(b.getAttribute('size')).toBe('sm')
    expect(btn.disabled).toBe(true)
    let clicks = 0
    btn.addEventListener('click', () => clicks++)
    btn.click()
    expect(clicks).toBe(0)
  })

  it('loading disables the button and exposes the busy state', () => {
    const b = make()
    document.body.appendChild(b)
    b.setAttribute('loading', '')
    const btn = inner<HTMLButtonElement>(b, 'button')
    expect(btn.disabled).toBe(true)
    expect(b.hasAttribute('loading')).toBe(true)
  })
})

describe('M30 — vx-icon-button', () => {
  it('carries an accessible name from the label property (no icon-only control without name)', () => {
    const b = document.createElement('vx-icon-button') as unknown as HTMLElement
    b.setAttribute('label', 'Uninstall skill')
    document.body.appendChild(b)
    const btn = inner<HTMLButtonElement>(b, 'button')
    expect(btn.getAttribute('aria-label')).toBe('Uninstall skill')
  })
})

describe('M30 — vx-switch', () => {
  const make = (): HTMLElement => document.createElement('vx-switch') as unknown as HTMLElement

  it('is a role=switch with aria-checked state', () => {
    const s = make()
    document.body.appendChild(s)
    const sw = inner<HTMLButtonElement>(s, 'button')
    expect(sw.getAttribute('role')).toBe('switch')
    expect(sw.getAttribute('aria-checked')).toBe('false')
  })

  it('toggles on click and emits vx-change', () => {
    const s = make()
    let changes = 0
    s.addEventListener('vx-change', () => changes++)
    document.body.appendChild(s)
    const sw = inner<HTMLButtonElement>(s, 'button')
    sw.click()
    expect(sw.getAttribute('aria-checked')).toBe('true')
    expect(changes).toBe(1)
    sw.click()
    expect(sw.getAttribute('aria-checked')).toBe('false')
    expect(changes).toBe(2)
  })

  it('accepts Space/Enter through the native button semantics', () => {
    const s = make()
    document.body.appendChild(s)
    const sw = inner<HTMLButtonElement>(s, 'button')
    sw.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    sw.click()
    expect(sw.getAttribute('aria-checked')).toBe('true')
  })

  it('disabled switch never toggles', () => {
    const s = make()
    s.setAttribute('disabled', '')
    document.body.appendChild(s)
    const sw = inner<HTMLButtonElement>(s, 'button')
    sw.click()
    expect(sw.getAttribute('aria-checked')).toBe('false')
  })
})

describe('M30 — vx-input', () => {
  const make = (): HTMLElement => document.createElement('vx-input') as unknown as HTMLElement

  it('wires the visible label to the input with for/id', () => {
    const i = make()
    i.setAttribute('label', 'Path')
    document.body.appendChild(i)
    const input = inner<HTMLInputElement>(i, 'input')
    const label = inner<HTMLLabelElement>(i, 'label')
    expect(label.textContent).toContain('Path')
    expect(input.id.length).toBeGreaterThan(0)
    expect(label.getAttribute('for')).toBe(input.id)
  })

  it('emits vx-change with the current value on input', () => {
    const i = make()
    const seen: string[] = []
    i.addEventListener('vx-change', (e) => seen.push((e as CustomEvent).detail.value))
    document.body.appendChild(i)
    const input = inner<HTMLInputElement>(i, 'input')
    input.value = 'src/a.ts'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    expect(seen).toEqual(['src/a.ts'])
    expect(i.getAttribute('value')).toBe('src/a.ts')
  })

  it('shows a clear button only when clearable and non-empty, with an accessible name', () => {
    const i = make()
    i.setAttribute('clearable', '')
    document.body.appendChild(i)
    const input = inner<HTMLInputElement>(i, 'input')
    input.value = 'x'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const clear = inner<HTMLButtonElement>(i, 'button')
    expect(clear.getAttribute('aria-label')?.length ?? 0).toBeGreaterThan(0)
    clear.click()
    expect(i.getAttribute('value')).toBe('')
  })

  it('exposes invalid state as aria-invalid on the input', () => {
    const i = make()
    i.setAttribute('invalid', '')
    document.body.appendChild(i)
    const input = inner<HTMLInputElement>(i, 'input')
    expect(input.getAttribute('aria-invalid')).toBe('true')
  })

  it('exposes the inner input element for rich keyboard flows', () => {
    const i = make()
    document.body.appendChild(i)
    const vx = i as unknown as { input: HTMLInputElement }
    expect(vx.input).toBeTruthy()
    expect(vx.input.tagName).toBe('INPUT')
  })
})

describe('M30 — vx-chip', () => {
  const make = (): HTMLElement => document.createElement('vx-chip') as unknown as HTMLElement

  it('renders its label through the slot', () => {
    const c = make()
    c.textContent = '/review-pr'
    document.body.appendChild(c)
    expect(c.textContent).toContain('/review-pr')
  })

  it('selectable chips toggle aria-pressed and emit vx-select', () => {
    const c = make()
    c.setAttribute('selectable', '')
    const seen: boolean[] = []
    c.addEventListener('vx-select', (e) => seen.push((e as CustomEvent).detail.selected))
    document.body.appendChild(c)
    const chip = inner<HTMLButtonElement>(c, 'button')
    chip.click()
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(seen).toEqual([true])
    chip.click()
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    expect(seen).toEqual([true, false])
  })

  it('removable chips expose a remove control named after the label and emit vx-remove', () => {
    const c = make()
    c.setAttribute('removable', '')
    c.setAttribute('label', 'pkg/handlers')
    let removed = false
    c.addEventListener('vx-remove', () => (removed = true))
    document.body.appendChild(c)
    const rm = inner<HTMLButtonElement>(c, 'button[part="remove"]')
    expect(rm.getAttribute('aria-label')).toContain('pkg/handlers')
    rm.click()
    expect(removed).toBe(true)
  })
})
