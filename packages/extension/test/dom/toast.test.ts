/**
 * M0.3 (milestones/M0.md, BUG-04) — toast severity is structural, not guessed
 * from localized text.
 *
 * M0.md BUG-04 pins:
 *   "`showToast(message, {kind})`; remove regex; add `role=status`. Test:
 *   every `showToast` call site passes a kind (AST test)."
 *
 * Today content.ts regexes the localized message (/failed|error|…|échec|erreur/)
 * so in de/es/pt-BR/ja/zh-CN/ko every failure renders with the green success
 * check, and the toast has no accessible live-region role. The toast moves to
 * its own module with an explicit `kind`, a `role="status"` live region, and a
 * source scan that keeps every call site honest forever.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { showToast, type ToastFn, type ToastKind } from '../../src/features/toast'

const SRC_ROOT = path.resolve(import.meta.dirname, '../../src')

function listSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) listSourceFiles(full, acc)
    else if (/\.(ts|tsx)$/.test(entry.name)) acc.push(full)
  }
  return acc
}

/**
 * Collect every `showToast(` call with argument text, skipping string and
 * template-literal contents so parens/commas inside messages never confuse
 * the balance (e.g. `t\`Attached file: ${f} (${n} chars)\``).
 */
function collectShowToastCalls(text: string): Array<{ args: string; topLevelComma: boolean }> {
  const calls: Array<{ args: string; topLevelComma: boolean }> = []
  let cursor = 0
  for (;;) {
    const open = text.indexOf('showToast(', cursor)
    if (open === -1) break
    let depth = 0
    let topLevelComma = false
    let args = ''
    let i = open + 'showToast('.length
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

describe('M0.3 BUG-04 — showToast takes an explicit kind and is a live region', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('exposes a ToastFn contract features can be wired with', () => {
    const fn: ToastFn = showToast
    expect(typeof fn).toBe('function')
    const kinds: ToastKind[] = ['success', 'error', 'info']
    expect(kinds.length).toBe(3)
  })

  /** M30: toasts queue inside the shared host's shadow region. */
  function queryToasts(): NodeListOf<Element> {
    const host = document.querySelector('vx-toast-host')
    return host?.shadowRoot?.querySelectorAll('vx-toast') ?? ([] as unknown as NodeListOf<Element>)
  }

  it('renders kind from the explicit option, never from a locale regex', () => {
    showToast('Impossible de lire /a/b.ts', { kind: 'error' })
    // M30 migration: the toast surface renders through the shared vx-toast
    // primitive (packages/ui); the BUG-04 live-region contract rides the
    // primitive itself (role=status + aria-live=polite).
    const toasts = queryToasts()
    const toast = toasts.item(0)
    expect(toast).toBeTruthy()
    const bubble = toast?.shadowRoot?.querySelector('[role="status"]')
    expect(bubble).toBeTruthy()
    expect(bubble?.getAttribute('aria-live')).toBe('polite')
    expect(toast?.getAttribute('kind')).toBe('error')

    showToast('Sauvegardé', { kind: 'success' })
    expect(queryToasts().length).toBe(1)
  })

  it('defaults to the neutral info kind (no green success for plain messages)', () => {
    showToast('Packing src/…')
    const toast = queryToasts().item(0)
    expect(toast?.shadowRoot?.querySelector('[role="status"]')).toBeTruthy()
    expect(toast?.getAttribute('kind')).toBe('info')
  })

  it('every showToast call site in features passes an explicit kind option', () => {
    const offenders: string[] = []
    for (const file of listSourceFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file)
      if (rel.endsWith('features/toast.ts')) continue
      const text = fs.readFileSync(file, 'utf8')
      for (const call of collectShowToastCalls(text)) {
        // A single-argument call means the site relies on the default kind.
        // BUG-04 requires an explicit kind at every call site.
        if (!call.topLevelComma) {
          offenders.push(rel + ' :: showToast(' + call.args.slice(0, 60))
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
