/**
 * M173 (milestones/M173.md) — "No hard-coded strings (lint)."
 *
 * BUG-31's guard (no-fr-literals.test.ts) protects one language. With 24
 * locales the failure class generalizes: ANY non-ASCII letter inside a
 * shipped string literal is user-visible text that bypassed the catalogs —
 * Russian UI copy pasted into a template literal, an Arabic label in a
 * panel, French prose in a bridge error. The catalogs themselves live under
 * src/locales/ and are excluded; tests are excluded; comments are stripped
 * before scanning. Punctuation and box-drawing symbols (em dash, ellipsis,
 * arrows, ✓) are fine — only LETTERS trip the guard.
 *
 * Guard mechanics reuse the no-fr-literals tokenizer: string literals are
 * extracted with a light JS tokenizer that skips regex literals (their
 * character classes legitimately contain non-ASCII letters for multilingual
 * prose detection) and tracks template-expression depth.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOTS = [
  path.resolve(import.meta.dirname, '../../src'),
  path.resolve(import.meta.dirname, '../../../bridge/src'),
]

function listSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory() && entry.name !== 'locales') listSourceFiles(full, acc)
    else if (/\.(ts|tsx)$/.test(entry.name)) acc.push(full)
  }
  return acc
}

function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
    .join('\n')
}

/** A '/' starts a regex literal after these characters (standard heuristic). */
const REGEX_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '\n'])

/**
 * Extract string-literal contents (', ", `) skipping regex literals and
 * template expressions. Good enough for a guard: worst case a mis-detected
 * literal still has to contain a non-ASCII LETTER to fail the scan.
 */
function extractStringLiterals(text: string): string[] {
  const literals: string[] = []
  let i = 0
  let quote = ''
  let current = ''
  for (; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\') {
        i++
        current += text[i] ?? ''
        continue
      }
      if (quote === '`' && ch === '$' && text[i + 1] === '{') {
        // Template expression: scan back to the matching brace, keeping any
        // nested string literals inside it.
        let depth = 1
        i += 2
        const start = i
        while (i < text.length && depth > 0) {
          const c = text[i]
          if (c === '{') depth++
          else if (c === '}') depth--
          else if (c === '"' || c === "'" || c === '`') {
            const nested = extractStringLiterals(text.slice(i))
            literals.push(...nested)
            const q = c
            i++
            while (i < text.length) {
              if (text[i] === '\\') {
                i += 2
                continue
              }
              if (text[i] === q) break
              if (q === '`' && text[i] === '$' && text[i + 1] === '{') {
                let d2 = 1
                i += 2
                while (i < text.length && d2 > 0) {
                  if (text[i] === '{') d2++
                  else if (text[i] === '}') d2--
                  i++
                }
                continue
              }
              i++
            }
            continue
          }
          i++
        }
        current += ' '
        void start
        continue
      }
      if (ch === quote) {
        literals.push(current)
        current = ''
        quote = ''
        continue
      }
      current += ch
      continue
    }
    if (ch === '/') {
      let prev = ''
      for (let j = i - 1; j >= 0; j--) {
        const c = text[j]
        if (c === ' ' || c === '\t') continue
        prev = c
        break
      }
      if (prev === '' || REGEX_PRECEDERS.has(prev)) {
        i++
        let inClass = false
        for (; i < text.length; i++) {
          const r = text[i]
          if (r === '\\') {
            i++
            continue
          }
          if (r === '[') inClass = true
          else if (r === ']') inClass = false
          else if (r === '/' && !inClass) break
          else if (r === '\n') break // not a regex after all — bail out
        }
        continue
      }
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      current = ''
      continue
    }
  }
  return literals
}

/** A non-ASCII LETTER (punctuation, box drawing and symbols never trip it). */
function hasNonAsciiLetter(s: string): boolean {
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0
    if (code > 127 && /\p{L}/u.test(ch)) return true
  }
  return false
}

describe('M173 — no hard-coded non-ASCII strings outside the catalogs', () => {
  it('shipped sources carry no locale-letter literals in any language', () => {
    const offenders: string[] = []
    for (const root of SRC_ROOTS) {
      for (const file of listSourceFiles(root)) {
        const literals = extractStringLiterals(stripComments(fs.readFileSync(file, 'utf8')))
        for (const literal of literals) {
          if (hasNonAsciiLetter(literal)) {
            offenders.push(`${path.relative(process.cwd(), file)}: ${literal.slice(0, 60)}`)
          }
        }
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([])
  })
})
