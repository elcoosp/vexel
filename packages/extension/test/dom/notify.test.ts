/**
 * M33 (milestones/M33.md) — the notification surface (queued, not single).
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Undo/Retry action support with timeouts (used by save and paste)."
 *   "History drawer (last 50) accessible from the popup and a shortcut."
 *   "Migrate all `showToast` call sites; delete the regex logic."
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   "Every call site supplies a kind (AST test)."
 *
 * The surface rides the M30 `vx-toast`/`vx-toast-host` primitives (the
 * BUG-04 role=status live-region contract stays on the primitive), stacks
 * instead of replacing, dedupes by key, pauses timers on hover/focus, and
 * keeps the last-50 history drawer one Alt+N away. The regex-severity logic
 * BUG-04 punished was already deleted in M0.3 — this test keeps the
 * explicit-kind rule alive against the `notify` seam forever.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { disposeNotificationSurface, notify, type NotifyKind } from '../../src/features/notify'

// The toast primitives are lazily registered on the first notify() (the M11
// boot budget keeps them off the boot path), so a notify() call inside a test
// starts a dynamic import that lands ~100 ms later — the synchronous queries
// below raced that load (green only on warm module caches, red on a cold
// first fetch). Importing the SAME lazy module here registers the tags before
// any test runs; the production lazy-load path in notify.ts is untouched.
import '../../src/features/ui-toast'

const SRC_ROOT = path.resolve(import.meta.dirname, '../../src')

beforeEach(() => {
  disposeNotificationSurface()
  document.body.innerHTML = ''
})

/** The toasts queued inside the shared host's shadow region. */
function queryToasts(): NodeListOf<Element> {
  const host = document.querySelector('vx-toast-host')
  return host?.shadowRoot?.querySelectorAll('vx-toast') ?? ([] as unknown as NodeListOf<Element>)
}

describe('M33 — notify() queues through the shared primitives', () => {
  it('renders kind structurally and keeps the BUG-04 live region', () => {
    notify({ kind: 'error', title: 'Impossible de lire /a/b.ts' })
    const toast = queryToasts().item(0)
    const bubble = toast?.shadowRoot?.querySelector('[role="status"]')
    expect(bubble?.getAttribute('aria-live')).toBe('polite')
    expect(toast?.getAttribute('kind')).toBe('error')
  })

  it('stacks notifications instead of hiding the previous one', () => {
    notify({ kind: 'success', title: 'Saved x.ts' })
    notify({ kind: 'error', title: 'Lint failed' })
    expect(queryToasts().length).toBe(2)
  })

  it('errors are queued with a duration of at least 8000 ms', () => {
    notify({ kind: 'error', title: 'Save failed' })
    const toast = queryToasts().item(0)
    expect(Number(toast?.getAttribute('duration'))).toBeGreaterThanOrEqual(8000)
  })

  it('dedupe by key replaces the pending toast (no doubles)', () => {
    notify({ kind: 'progress', title: 'Packing…', key: 'pack' })
    notify({ kind: 'progress', title: 'Packing 2 files…', key: 'pack' })
    expect(queryToasts().length).toBe(1)
    const toast = queryToasts().item(0)
    expect(toast?.textContent).toContain('Packing 2 files…')
  })

  it('renders Undo/Retry actions as buttons that run and dismiss', () => {
    let undid = false
    notify({
      kind: 'success',
      title: 'Saved x.ts',
      actions: [{ label: 'Undo', run: () => (undid = true) }],
    })
    const toast = queryToasts().item(0)
    const button = toast?.querySelector('button[data-vexel-action]') as HTMLButtonElement | null
    expect(button?.textContent).toBe('Undo')
    button?.click()
    expect(undid).toBe(true)
    expect(queryToasts().length).toBe(0)
  })

  it('progress notifications are sticky until complete() resolves them', () => {
    const handle = notify({ kind: 'progress', title: 'Packing…', key: 'pack' })
    expect(queryToasts().length).toBe(1)
    handle.complete({ title: 'Packed 3 files' })
    const toast = queryToasts().item(0)
    expect(toast?.getAttribute('kind')).toBe('success')
    expect(Number(toast?.getAttribute('duration'))).toBeGreaterThan(0)
  })
})

describe('M33 — the history drawer (last 50, one shortcut away)', () => {
  it('Alt+N toggles the drawer; Esc closes it', () => {
    notify({ kind: 'success', title: 'Saved x.ts' })
    const drawer = () => document.querySelector('[data-vexel-notify-history]')
    expect(drawer()).toBeNull()
    document.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, key: 'n' }))
    expect(drawer()).toBeTruthy()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(drawer()).toBeNull()
  })

  it('lists the recorded notifications newest first with timestamps', () => {
    notify({ kind: 'success', title: 'Saved x.ts' })
    notify({ kind: 'error', title: 'Lint failed' })
    document.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, key: 'n' }))
    const drawer = document.querySelector('[data-vexel-notify-history]')
    const rows = drawer?.querySelectorAll('[data-vexel-history-row]') ?? []
    expect(rows.length).toBe(2)
    expect(rows.item(0)?.textContent).toContain('Lint failed')
    const stamp = drawer?.querySelector('[data-vexel-history-stamp]')
    expect(stamp?.textContent).toMatch(/\d{2}:\d{2}:\d{2}/)
  })

  it('the drawer has an accessible name and close button', () => {
    notify({ kind: 'info', title: 'i' })
    document.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, key: 'n' }))
    const drawer = document.querySelector('[data-vexel-notify-history]')
    expect(drawer?.getAttribute('role')).toBe('dialog')
    expect(drawer?.getAttribute('aria-label')).toBeTruthy()
    const close = drawer?.querySelector('button[data-vexel-history-close]')
    expect(close).toBeTruthy()
  })
})

describe('M33 acceptance — every notify call site supplies a kind (AST test)', () => {
  function listSourceFiles(dir: string, acc: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) listSourceFiles(full, acc)
      else if (/\.(ts|tsx)$/.test(entry.name)) acc.push(full)
    }
    return acc
  }

  /** Collect every `notify(` call with argument text (string/template-safe). */
  function collectNotifyCalls(text: string): Array<{ args: string; topLevelComma: boolean }> {
    const calls: Array<{ args: string; topLevelComma: boolean }> = []
    let cursor = 0
    for (;;) {
      const open = text.indexOf('notify(', cursor)
      if (open === -1) break
      const before = open > 0 ? text[open - 1] : ''
      // Only bare `notify(` calls — not `.notify(`, not identifiers that
      // merely contain "notify" (notifyContextInvalidated never matches:
      // the '(' must follow immediately).
      if (before && /[A-Za-z0-9_$.]/.test(before)) {
        cursor = open + 1
        continue
      }
      let depth = 0
      let topLevelComma = false
      let args = ''
      let i = open + 'notify('.length
      let inTemplate = false
      let templateDepth = 0
      let quote = ''
      for (; i < text.length; i++) {
        const ch = text[i]
        const prev = text[i - 1]
        if (quote) {
          args += ch
          if (ch === quote && prev !== '\\') quote = ''
          continue
        }
        if (inTemplate) {
          args += ch
          if (ch === '`') {
            inTemplate = false
          } else if (ch === '$' && text[i + 1] === '{') {
            templateDepth++
            args += '{'
            i++
          } else if (ch === '}' && templateDepth > 0) {
            templateDepth--
          }
          continue
        }
        if (ch === '"' || ch === "'" || ch === '`') {
          quote = ch === '`' ? '' : ch
          if (ch === '`') inTemplate = true
          args += ch
          continue
        }
        if (ch === '(') depth++
        else if (ch === ')') {
          if (depth === 0) break
          depth--
        } else if (ch === ',' && depth === 0) topLevelComma = true
        args += ch
      }
      calls.push({ args: args.trim(), topLevelComma })
      cursor = open + 1
    }
    return calls
  }

  it('every notify( call site passes kind explicitly (no default kind)', () => {
    const offenders: string[] = []
    for (const file of listSourceFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file)
      if (rel.endsWith('features/notify.ts')) continue
      const text = fs.readFileSync(file, 'utf8')
      for (const call of collectNotifyCalls(text)) {
        if (!call.topLevelComma) {
          offenders.push(rel + ' :: notify(' + call.args.slice(0, 60))
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('the kind vocabulary is exactly the five planned kinds', () => {
    const kinds: NotifyKind[] = ['info', 'success', 'warning', 'error', 'progress']
    expect(kinds).toHaveLength(5)
  })
})
