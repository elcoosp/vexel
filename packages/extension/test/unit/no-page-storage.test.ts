/**
 * M3 (milestones/M3.md) — "remove every use of page-origin
 * `localStorage`/`sessionStorage`/`IndexedDB` from content-script code" +
 * M0.7 guard: "test/unit/no-page-storage.test.ts — forbids
 * `localStorage|sessionStorage|indexedDB` in content-script modules."
 *
 * Response to plan drift: the M3 task list says "Delete `localStorage` call
 * sites in i18n.ts, palette.ts, palette-files.ts, popup.ts" — those were
 * already deleted by M0.2's SEC-10/PRIV-02 stop-gap (the inventory guard
 * below was extended to the whole src/). This guard keeps it that way with
 * ZERO allowlist entries: `localStorage`/`sessionStorage` are banned
 * everywhere; `indexedDB` is banned outside the single documented interim
 * seam (`local-fs.ts` persists the user-picked `FileSystemDirectoryHandle`
 * there until M21's extension-origin document lands — a handle cannot be
 * stored in chrome.storage).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = path.resolve(import.meta.dirname, '../../src')

function listSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) listSourceFiles(full, acc)
    else if (/\.(ts|tsx)$/.test(entry.name)) acc.push(full)
  }
  return acc
}

/** Guard tests match CODE, not prose: strip comments first. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
    .join('\n')
}

describe('M3 — no page-origin storage in extension code', () => {
  it('forbids localStorage and sessionStorage everywhere (zero allowlist)', () => {
    const offenders: string[] = []
    for (const file of listSourceFiles(SRC_ROOT)) {
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (/localStorage/.test(text) || /sessionStorage/.test(text)) {
        offenders.push(path.relative(SRC_ROOT, file))
      }
    }
    expect(offenders).toEqual([])
  })

  it('confines indexedDB to the documented M21 interim handle seam', () => {
    const offenders: string[] = []
    for (const file of listSourceFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file)
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (/indexedDB/.test(text) && rel !== path.join('features', 'local-fs.ts')) {
        offenders.push(rel)
      }
    }
    expect(offenders).toEqual([])
  })

  it('local-fs documents why it still needs IndexedDB until M21', () => {
    const text = fs.readFileSync(path.resolve(SRC_ROOT, 'features/local-fs.ts'), 'utf8')
    expect(text).toMatch(/M21/)
  })
})
