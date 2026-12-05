/**
 * M9 (milestones/M9.md) — the `no-text-label-match` guard.
 *
 * M9.md acceptance criterion pinned here (quoted verbatim):
 *   - "No text-based label match remains in the repo (lint test)."
 *
 * The scan runs over the extension SOURCE only (tests may build localized
 * decoys on purpose — that is how the locale matrix proves the detector
 * never reads them). Banned: substring/prefix/suffix aria-label matching
 * operators, and the localized stop/copy label literals that BUG-08-style
 * detectors (and the pre-M9 copy override) matched on. Attribute presence
 * (`[aria-label]`) and Vexel writing its OWN labels (`setAttribute('aria-label', t`…`)`)
 * are fine — matching localized label TEXT is not.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = path.resolve(import.meta.dirname, '../../src')

const BANNED_PATTERNS: Array<[RegExp, string]> = [
  [/aria-label\*=/, 'aria-label substring match (locale-text)'],
  [/aria-label\^=/, 'aria-label prefix match (locale-text)'],
  [/aria-label\$=/, 'aria-label suffix match (locale-text)'],
  [/aria-label\|=/, 'aria-label dash-match (locale-text)'],
  [/['"`]copier['"`]/, 'localized copy label literal (fr) — replaced by the copy event (M9)'],
  [/includes\(['"]copy['"]\)/, 'localized copy label match — replaced by the copy event (M9)'],
  [/Arrêter/, 'localized stop label (fr)'],
  [/Interrompre/, 'localized stop label (fr)'],
  [/生成を停止/, 'localized stop label (ja)'],
  [/생성 중지/, 'localized stop label (ko)'],
  [/停止生成/, 'localized stop label (zh)'],
  [/Generierung stoppen/, 'localized stop label (de)'],
  [/Interrompar resposta/, 'localized stop label (pt-BR)'],
]

function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}

/** Strip comments so documented labels (this header, anchors docs) pass. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
    .join('\n')
}

describe('M9 — no-text-label-match guard', () => {
  it('no localized label text match remains in the extension source', () => {
    const offenders: string[] = []
    for (const file of walk(SRC_ROOT)) {
      const src = stripComments(readFileSync(file, 'utf8'))
      for (const [pattern, what] of BANNED_PATTERNS) {
        if (pattern.test(src)) offenders.push(`${path.relative(SRC_ROOT, file)}: ${what}`)
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([])
  })
})
