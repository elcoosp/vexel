/**
 * M3 (milestones/M3.md) — "remove every use of page-origin
 * `localStorage`/`sessionStorage`/`IndexedDB` from content-script code" +
 * M0.7 guard: "test/unit/no-page-storage.test.ts — forbids
 * `localStorage|sessionStorage|indexedDB` in content-script modules."
 *
 * M21 state: the interim handle seam is GONE — `local-fs.ts` is a pure RPC
 * client and content scripts have ZERO IndexedDB usage (M21 acceptance).
 * The remaining callers are extension-origin service contexts only:
 * `vault/main.ts` (M20 key store), `fs-host/main.ts` (handle store),
 * `fs-host/page-purge.ts` (deleteDatabase-only migration) and `options.ts`
 * (Forget-everything deletes those databases).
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

/**
 * Extension-origin IndexedDB seams: plan-owned modules only (M20/M21).
 * M141 adds the plugin sandbox bootstrap: it SHADOWS the worker-global
 * primitives (it is the one module whose job is to remove them — it
 * never opens or transacts on a database).
 */
const IDB_SEAMS = new Set([
  path.join('vault', 'main.ts'),
  path.join('fs-host', 'main.ts'),
  path.join('fs-host', 'page-purge.ts'),
  path.join('options.ts'),
  path.join('plugins', 'plugin-worker-entry.ts'),
])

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

  it('confines indexedDB to the extension-origin service seams (M21: none in content scripts)', () => {
    const offenders: string[] = []
    for (const file of listSourceFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file)
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (/indexedDB/.test(text) && !IDB_SEAMS.has(rel)) {
        offenders.push(rel)
      }
    }
    expect(offenders).toEqual([])
  })

  it('options.ts only deletes databases (no open/transaction in the forget path)', () => {
    const text = stripComments(fs.readFileSync(path.resolve(SRC_ROOT, 'options.ts'), 'utf8'))
    expect(text).not.toMatch(/indexedDB\.(open|transaction)/)
    expect(text).toMatch(/indexedDB\.deleteDatabase/)
  })
})
