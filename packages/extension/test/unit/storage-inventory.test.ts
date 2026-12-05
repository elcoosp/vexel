/**
 * M0.2 (milestones/M0.md, PRIV-01/PRIV-02 + SEC-10 stop-gap) — the privacy
 * inventory is enforced, not just promised:
 *
 *   PRIV-01: "Add a test that fails when a new storage key appears without
 *   an inventory entry."
 *   PRIV-02: the locale override lives in `chrome.storage.local` only — page
 *   `localStorage`/`sessionStorage` are the PAGE's origin (google.com) and
 *   are readable by Google's own scripts (SEC-10).
 *
 * Content-script modules must never touch page-origin storage:
 * - `localStorage` / `sessionStorage`: forbidden anywhere in src/ (the
 *   popup is an extension page; the single chrome.storage source keeps the
 *   inventory honest);
 * - `indexedDB`: allowed ONLY in `local-fs.ts` for the directory handle the
 *   user explicitly picked (full fix lands with M21's extension-origin
 *   document); the persisted `project-snapshot` (250 file contents in the
 *   page origin) is deleted by the SEC-10 stop-gap;
 * - every `chrome.storage.local` key must be listed in PRIVACY.md's
 *   inventory table, and every listed key must exist in code.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = path.resolve(import.meta.dirname, '../../src')
const PRIVACY_MD = path.resolve(import.meta.dirname, '../../../../PRIVACY.md')

function listSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) listSourceFiles(full, acc)
    else if (/\.(ts|tsx)$/.test(entry.name)) acc.push(full)
  }
  return acc
}

const SOURCE_FILES = listSourceFiles(SRC_ROOT)

/**
 * Guard tests match CODE, not prose: strip block and line comments so a
 * comment explaining the policy never trips the guard itself.
 */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
    .join('\n')
}

describe('PRIV-01/PRIV-02/SEC-10 — storage inventory is enforced', () => {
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

  it('restricts indexedDB to the local-fs handle store (M21 exception)', () => {
    const offenders: string[] = []
    for (const file of SOURCE_FILES) {
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (/indexedDB/.test(text) && !file.endsWith('local-fs.ts')) {
        offenders.push(path.relative(SRC_ROOT, file))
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

  it('every chrome.storage.local key in code is listed in PRIVACY.md', () => {
    const privacy = fs.readFileSync(PRIVACY_MD, 'utf8')
    const keyPattern = /['"`](vexel:[\w:-]+|vexel_[\w:-]+|bridgeToken|project-root)['"`]/g
    const used = new Set<string>()
    for (const file of SOURCE_FILES) {
      const text = fs.readFileSync(file, 'utf8')
      let match: RegExpExecArray | null
      while ((match = keyPattern.exec(text)) !== null) {
        used.add(match[1])
      }
    }
    const missing: string[] = []
    for (const key of used) {
      if (!privacy.includes(key)) missing.push(key)
    }
    expect(missing, 'PRIV-01: new storage key without an inventory entry in PRIVACY.md').toEqual([])
  })

  it('every key listed in the PRIVACY.md inventory actually exists in code', () => {
    const privacy = fs.readFileSync(PRIVACY_MD, 'utf8')
    const inventoryStart = privacy.indexOf('## Storage inventory')
    expect(
      inventoryStart,
      'PRIVACY.md must contain a "## Storage inventory" section'
    ).toBeGreaterThanOrEqual(0)
    const inventoryEnd = privacy.indexOf('##', inventoryStart + 8)
    const inventory = privacy.slice(inventoryStart, inventoryEnd === -1 ? undefined : inventoryEnd)
    const listed = new Set<string>()
    const backtick = /`([^`]+)`/g
    let match: RegExpExecArray | null
    while ((match = backtick.exec(inventory)) !== null) {
      const candidate = match[1]
      if (
        candidate.startsWith('vexel:') ||
        candidate.startsWith('vexel_') ||
        candidate === 'bridgeToken' ||
        candidate === 'project-root'
      ) {
        listed.add(candidate)
      }
    }
    expect(listed.size, 'the inventory must list concrete keys').toBeGreaterThan(0)
    const allSource = SOURCE_FILES.map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    const stale: string[] = []
    for (const key of listed) {
      if (!allSource.includes(key)) stale.push(key)
    }
    expect(stale, 'PRIVACY.md lists keys the code no longer uses').toEqual([])
  })
})
