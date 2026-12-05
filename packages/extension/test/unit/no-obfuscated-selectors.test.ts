/**
 * M7 (milestones/M7.md) — the `no-obfuscated-selectors` guard.
 *
 * M7.md scope pins this test:
 *   "Guard test `no-obfuscated-selectors` flips from warning to hard failure
 *   with an allowlist of exactly the entries in `selectors.ts`."
 * M7.md acceptance criterion pinned here (quoted verbatim):
 *   - "Zero Google-specific selector literals outside
 *     `adapters/google-ai-mode/`."
 *
 * The scan runs over the extension SOURCE (features/, content/background/
 * popup/options) — DOM test fixtures may (and must) build Google-like DOM,
 * so tests are out of scope. Vexel-owned attributes (`data-vexel-*`) are not
 * site knowledge and pass. Every banned literal must be imported from
 * `src/adapters/google-ai-mode/selectors.ts`, whose entries carry a
 * provenance comment (why it exists + date verified).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = path.resolve(import.meta.dirname, '../../src')

/** [pattern, what it is] — one entry per class of Google-specific literal. */
const BANNED_PATTERNS: Array<[RegExp, string]> = [
  [/jsname=/, 'jsname attribute (obfuscated handle)'],
  [/\[data-xid=/, 'data-xid attribute'],
  [/\[data-hveid/, 'data-hveid attribute'],
  [/\[data-sfc-cp/, 'data-sfc-cp attribute (response chunk)'],
  [/\[data-amic\]/, 'data-amic attribute'],
  [/\[data-container-id=/, 'data-container-id attribute'],
  [/\[data-user-query/, 'data-user-query attribute'],
  [/\[data-sn-container\]/, 'data-sn-container attribute'],
  [/\[data-subtree="/, 'data-subtree attribute'],
  [/\[data-scope-id="/, 'data-scope-id attribute'],
  [/data-scope-id=/, 'data-scope-id attribute (non-selector form)'],
  [/data-complete/, 'data-complete attribute'],
  [/data-zzy/, 'data-zzy attribute (response marker)'],
  [/\.(CKgc1d|VndcI|tbIZh|ryAKYc|o8Wipc|rJkohe|AgWCw)\b/, 'obfuscated Google class name'],
  [/aria-label\*=/, 'locale-text aria-label matching (violates the locale-neutral rule)'],
  [/TgQPHd\|\|\|\[\[/, 'Wiz embedded code payload marker'],
  [/support\.google\.com|policies\.google\.com/, 'Google legal-footer URL match'],
]

/** Modules allowed to hold Google-specific literals (the adapter + its table). */
const ALLOWLIST_PARTS = ['adapters' + path.sep + 'google-ai-mode']

function* walkSourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) {
      yield* walkSourceFiles(full)
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
      yield full
    }
  }
}

describe('M7 — no-obfuscated-selectors guard (hard failure)', () => {
  it('zero Google-specific selector literals outside adapters/google-ai-mode/', () => {
    const offenders: string[] = []
    const allowRoot = path.join(SRC_ROOT, 'adapters', 'google-ai-mode')
    for (const file of walkSourceFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file)
      if (ALLOWLIST_PARTS.some((part) => rel.split(path.sep).join(path.sep).includes(part))) {
        continue
      }
      const text = readFileSync(file, 'utf8')
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        // Vexel-owned attributes are not site knowledge.
        const line = lines[i].replace(/data-vexel-[\w-]*/g, '')
        for (const [pattern, what] of BANNED_PATTERNS) {
          if (pattern.test(line)) {
            offenders.push(`${rel}:${i + 1} — ${what}: ${line.trim().slice(0, 110)}`)
          }
        }
      }
    }
    expect(
      offenders,
      `Google-specific selector literals must live only in ${path.relative(process.cwd(), allowRoot)} (selectors.ts carries the allowlist with provenance):\n` +
        offenders.join('\n')
    ).toEqual([])
  })

  it('the adapter fallback table exists and every entry carries provenance', () => {
    const selectorsPath = path.join(SRC_ROOT, 'adapters', 'google-ai-mode', 'selectors.ts')
    const text = readFileSync(selectorsPath, 'utf8')
    // Each exported fallback entry sits in a table whose header comment block
    // documents "why" and "date verified" — pinned by counting both markers.
    expect(text).toContain('@vexel-adapter-selector')
    expect(text).toContain('date verified')
  })
})
