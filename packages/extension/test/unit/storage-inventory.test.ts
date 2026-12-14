/**
 * M0.2 (milestones/M0.md, PRIV-02 + SEC-10 stop-gap) — page-origin storage
 * guards, still enforced after M20 moves the inventory into
 * docs/privacy/inventory.yml (the key ↔ inventory ↔ docs checks live in
 * privacy-inventory.test.ts now):
 *
 *   PRIV-02: the locale override lives in `chrome.storage.local` only — page
 *   `localStorage`/`sessionStorage` are the PAGE's origin (google.com) and
 *   are readable by Google's own scripts (SEC-10).
 *
 * Content-script modules must never touch page-origin storage:
 * - `localStorage` / `sessionStorage`: forbidden anywhere in src/;
 * - `indexedDB`: allowed ONLY in the two extension modules the plan gives a
 *   key/handle store to — `local-fs.ts` (the M0.2 stop-gap handle store,
 *   moved to the extension origin by M21) and `vault/main.ts` (the M20
 *   offscreen vault document that holds the non-extractable AES-GCM cache
 *   key in extension-origin IndexedDB);
 * - no module may persist a file-content snapshot (SEC-10).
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

const SOURCE_FILES = listSourceFiles(SRC_ROOT)

/** Guard tests match CODE, not prose: strip comments before scanning. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
    .join('\n')
}

/** M21: the only modules allowed to touch IndexedDB (extension-origin
 *  service contexts; content scripts have ZERO usage now). M141 adds the
 *  plugin sandbox bootstrap, which SHADOWS the worker-global primitives
 *  and never opens or transacts on a database. */
const IDB_ALLOWED = new Set([
  'vault' + path.sep + 'main.ts',
  'fs-host' + path.sep + 'main.ts',
  'fs-host' + path.sep + 'page-purge.ts',
  'options.ts',
  'plugins' + path.sep + 'plugin-worker-entry.ts',
])

describe('PRIV-02/SEC-10 — page-origin storage guards', () => {
  it('forbids localStorage and sessionStorage anywhere in the extension source', () => {
    const offenders: string[] = []
    for (const file of SOURCE_FILES) {
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (/localStorage/.test(text) || /sessionStorage/.test(text)) {
        offenders.push(path.relative(SRC_ROOT, file))
      }
    }
    expect(offenders, 'page-origin storage is readable by the host page (SEC-10)').toEqual([])
  })

  it('restricts indexedDB to the vault key store and the (pre-M21) handle store', () => {
    const offenders: string[] = []
    for (const file of SOURCE_FILES) {
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      const rel = path.relative(SRC_ROOT, file)
      if (/indexedDB/.test(text) && !IDB_ALLOWED.has(rel)) {
        offenders.push(rel)
      }
    }
    expect(offenders).toEqual([])
  })

  it('no module persists a file-content snapshot in page-origin storage (SEC-10)', () => {
    const offenders: string[] = []
    for (const file of SOURCE_FILES) {
      const text = fs.readFileSync(file, 'utf8')
      if (/project-snapshot|StoredFileSnapshot/.test(text)) {
        offenders.push(path.relative(SRC_ROOT, file))
      }
    }
    expect(offenders, 'the SEC-10 stop-gap deletes the persisted snapshot').toEqual([])
  })
})
