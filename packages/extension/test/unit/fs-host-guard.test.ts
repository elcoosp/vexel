/**
 * M21 (milestones/M21.md) — the security guards the milestone pins:
 *
 *   Acceptance criterion: "No IndexedDB usage in content scripts (guard
 *   test)."
 *   Scope: "Remove all IDB code from content scripts and popup; popup
 *   queries `fs.status`." / "Delete snapshot feature and webkitdirectory
 *   fallback."
 *
 * After M21 the ONLY IndexedDB callers are extension-origin service
 * contexts: the vault document (M20 key store), the fs-host document
 * (handle store), the options page (Forget-everything deletes), and the
 * one-time page-origin purge migration (deleteDatabase only). The content
 * script's zero-server seam (local-fs.ts) is a pure RPC client — no IDB, no
 * picker, no snapshot.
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

/** Guard tests match CODE, not prose: strip comments before scanning. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
    .join('\n')
}

/**
 * Extension-origin seams only — content-script modules are NOT on this
 * list. M141 adds the plugin sandbox bootstrap (shadows the worker-global
 * primitives; never opens or transacts on a database).
 */
const IDB_SEAMS = new Set([
  path.join('vault', 'main.ts'),
  path.join('fs-host', 'main.ts'),
  path.join('fs-host', 'page-purge.ts'),
  path.join('options.ts'),
  path.join('plugins', 'plugin-worker-entry.ts'),
])

describe('M21 — no IndexedDB / no picker / no snapshot in content scripts', () => {
  it('no module outside the extension-origin service seams touches indexedDB', () => {
    const offenders: string[] = []
    for (const file of listSourceFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file)
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (/indexedDB/.test(text) && !IDB_SEAMS.has(rel)) offenders.push(rel)
    }
    expect(offenders, 'M21: handle storage moved to the extension origin').toEqual([])
  })

  it('the page-origin purge migration only DELETES databases (never opens one)', () => {
    const text = stripComments(
      fs.readFileSync(path.resolve(SRC_ROOT, 'fs-host', 'page-purge.ts'), 'utf8')
    )
    expect(text).not.toMatch(/indexedDB\.(open|transaction|databases)/)
    expect(text).toMatch(/deleteDatabase/)
  })

  it('no module uses the webkitdirectory input fallback (deleted by M21)', () => {
    const offenders: string[] = []
    for (const file of listSourceFiles(SRC_ROOT)) {
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (/webkitdirectory|webkitRelativePath/.test(text)) {
        offenders.push(path.relative(SRC_ROOT, file))
      }
    }
    expect(offenders).toEqual([])
  })

  it('showDirectoryPicker exists only inside the fs-host document', () => {
    const offenders: string[] = []
    for (const file of listSourceFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file)
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      // M151 exception: features/browser-compat.ts is the parity PROBE
      // module — it answers typeof showDirectoryPicker === 'function'
      // (detection, never invocation) so the Doctor can name the platform
      // limit. Any other non-fs-host reference is still an offender.
      const probeModule = rel === path.join('features', 'browser-compat.ts')
      if (/showDirectoryPicker/.test(text) && !rel.startsWith('fs-host') && !probeModule) {
        offenders.push(rel)
      }
    }
    expect(offenders).toEqual([])
  })

  it('the content-script zero-server seam (local-fs.ts) is a pure RPC client', () => {
    const text = stripComments(
      fs.readFileSync(path.resolve(SRC_ROOT, 'features', 'local-fs.ts'), 'utf8')
    )
    expect(text).not.toMatch(/indexedDB/)
    expect(text).not.toMatch(/showDirectoryPicker/)
    expect(text).not.toMatch(/sessionSnapshot/)
    expect(text).toMatch(/rpc\('fs\.pick'/)
    expect(text).toMatch(/rpc\('fs\.list'/)
    expect(text).toMatch(/rpc\('fs\.readLocal'/)
    expect(text).toMatch(/rpc\('fs\.writeLocal'/)
    expect(text).toMatch(/rpc\('fs\.packLocal'/)
    expect(text).toMatch(/rpc\('fs\.status'/)
  })

  it('the popup queries fs.status instead of reading a mirrored folder key', () => {
    const text = stripComments(fs.readFileSync(path.resolve(SRC_ROOT, 'popup.ts'), 'utf8'))
    expect(text).not.toMatch(/connectedFolderName/)
    expect(text).toMatch(/fs\.status/)
  })

  it('no module persists a file-content snapshot (SEC-10 stays fixed)', () => {
    const offenders: string[] = []
    for (const file of listSourceFiles(SRC_ROOT)) {
      const text = fs.readFileSync(file, 'utf8')
      if (/project-snapshot|StoredFileSnapshot|SessionSnapshot/.test(text)) {
        offenders.push(path.relative(SRC_ROOT, file))
      }
    }
    expect(offenders).toEqual([])
  })
})
