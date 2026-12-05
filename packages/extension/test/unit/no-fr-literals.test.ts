/**
 * M0.3 (milestones/M0.md, BUG-31 + M0.7 guards) — no hard-coded French
 * strings outside the catalogs, anywhere in the shipped sources.
 *
 * M0.md BUG-31 pins:
 *   "Hard-coded **French** strings (8) bypass Lingui: preview header/buttons,
 *   bridge-generated skill footer that is injected into prompts, errors,
 *   startup log. Accents were also stripped ("References", "Pret")."
 *   → "Move to catalogs; bridge strings become error codes + English
 *   defaults; test that no non-catalog French literals exist outside locales."
 *
 * Guard mechanics: string literals are extracted with a light JS tokenizer
 * that skips regex literals (their character classes legitimately contain
 * accented letters for multilingual prose detection); the word scan matches
 * whole words so `isConnected` or `extractLastExchange` never trip it.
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
    if (entry.isDirectory()) listSourceFiles(full, acc)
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
 * Extract string-literal contents (', ", `) skipping regex literals. Good
 * enough for a guard: worst case a mis-detected regex still has to contain
 * FRENCH prose to fail the scan.
 */
function extractStringLiterals(text: string): string[] {
  const literals: string[] = []
  let i = 0
  let quote = ''
  let current = ''
  let templateDepth = 0
  let templateExprDepth = 0
  for (; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\') {
        i++
        current += text[i] ?? ''
        continue
      }
      if (quote === '`' && ch === '$' && text[i + 1] === '{') {
        templateExprDepth++
        i++
        continue
      }
      if (quote === '`' && ch === '}' && templateExprDepth > 0) {
        templateExprDepth--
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
    // Regex literal (or plain division): detect and skip the body.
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
      if (ch === '`') templateDepth++
      continue
    }
  }
  void templateDepth
  return literals
}

function accentedOffenders(literal: string): boolean {
  for (const ch of literal) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x80) continue
    if (code >= 0x2500 && code <= 0x27ff) continue // box drawing, shapes, dingbats
    if ('×—–·↓↑←→✓✗✘•…'.includes(ch)) continue
    return true
  }
  return false
}

const FRENCH_WORDS = [
  'demarre',
  'inconnu',
  'pret sur',
  'arrete',
  'garder',
  'epingle',
  'dernier',
  'echange',
  'lecture',
  'echec',
  'erreur',
  'bloque',
  'impossible de',
  'reussi',
  'disponibl',
  'economiser',
  'demande-moi',
]

describe('M0.3 BUG-31 — shipped sources contain no non-catalog French literals', () => {
  it('no accented French prose inside string literals', () => {
    const offenders: string[] = []
    for (const root of SRC_ROOTS) {
      for (const file of listSourceFiles(root)) {
        const text = stripComments(fs.readFileSync(file, 'utf8'))
        for (const literal of extractStringLiterals(text)) {
          if (accentedOffenders(literal)) {
            offenders.push(
              path.relative(root, file) + ' :: ' + JSON.stringify(literal.slice(0, 60))
            )
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('no known French words inside string literals', () => {
    const offenders: string[] = []
    for (const root of SRC_ROOTS) {
      for (const file of listSourceFiles(root)) {
        const text = stripComments(fs.readFileSync(file, 'utf8'))
        for (const literal of extractStringLiterals(text)) {
          const lowered = literal.toLowerCase()
          for (const word of FRENCH_WORDS) {
            const re = new RegExp('(^|[^a-z])' + word + '([^a-z]|$)', 'i')
            if (re.test(lowered)) {
              offenders.push(path.relative(root, file) + ' :: ' + word)
            }
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
