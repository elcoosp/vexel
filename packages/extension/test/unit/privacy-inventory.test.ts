/**
 * M20 (milestones/M20.md) — the authoritative data inventory is machine
 * readable and enforced, and the privacy docs are GENERATED from it:
 *
 *   "docs/privacy/inventory.yml: every key, purpose, location, retention,
 *    user control."
 *   "Test: every storage key and IndexedDB store must be listed; unknown
 *    keys fail CI."
 *   Acceptance criteria: "Inventory equals runtime reality (test)." and
 *   "Privacy docs generated from inventory."
 *
 * This supersedes the M0.2 hand-written PRIVACY.md table checks (the
 * inventory.yml is now the single source of truth; PRIVACY.md and the store
 * listing's privacy section are generated artifacts pinned by tests).
 */
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'
import {
  loadInventory,
  renderPrivacyMd,
  renderStorePrivacy,
} from '../../../../scripts/generate-privacy-docs.mjs'

const SRC_ROOT = path.resolve(import.meta.dirname, '../../src')
const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..')
const INVENTORY_PATH = path.join(REPO_ROOT, 'docs', 'privacy', 'inventory.yml')
const PRIVACY_MD = path.join(REPO_ROOT, 'PRIVACY.md')
const STORE_LISTING = path.join(REPO_ROOT, 'store-listing.yml')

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

const STORAGE_KEY_PATTERN = /['"`](vexel:[\w:-]+|vexel_[\w:-]+|bridgeAuth|bridgeToken)['"`]/g
/** Only database-name-shaped literals: `vexel-*-db` and the legacy purge target. */
const IDB_NAME_PATTERN = /['"`](vexel-[\w-]+-db|vexel-local-fs)['"`]/g
/**
 * M74: the Native-Messaging host name rides `connectNative('<name>')` and
 * is NOT a chrome.storage key — subtract those literals from the storage
 * scan so the host id does not have to masquerade as an inventory entry.
 * Every `vexel_*` storage key still fails the scan below.
 */
const NATIVE_HOST_PATTERN = /connectNative\(\s*['"`]([^'"`]+)['"`]\s*\)/g

function scanNativeHosts(): Set<string> {
  const found = new Set<string>()
  for (const file of SOURCE_FILES) {
    const text = stripComments(fs.readFileSync(file, 'utf8'))
    let match: RegExpExecArray | null
    while ((match = NATIVE_HOST_PATTERN.exec(text)) !== null) found.add(match[1])
  }
  return found
}

function scanLiterals(pattern: RegExp): Set<string> {
  const found = new Set<string>()
  for (const file of SOURCE_FILES) {
    const text = stripComments(fs.readFileSync(file, 'utf8'))
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text)) !== null) found.add(match[1])
  }
  return found
}

function loadRawInventory(): Record<string, unknown> {
  return loadInventory(fs.readFileSync(INVENTORY_PATH, 'utf8')) as Record<string, unknown>
}

describe('M20 — privacy inventory equals runtime reality', () => {
  it('inventory.yml exists and is well-formed (every entry carries purpose/location/retention/userControl)', () => {
    const inv = loadRawInventory()
    expect(inv.format).toBe('vexel-privacy-inventory@1')
    const localKeys = (inv.chromeStorage as Record<string, unknown[]>).local as Array<
      Record<string, unknown>
    >
    for (const entry of localKeys) {
      expect(entry.key, 'every chrome.storage entry names its key').toBeTruthy()
      expect(entry.purpose, entry.key + ' must state its purpose').toBeTruthy()
      expect(entry.retention, entry.key + ' must state its retention').toBeTruthy()
      expect(entry.userControl, entry.key + ' must state its user control').toBeTruthy()
    }
  })

  it('every chrome.storage key literal in code is listed in the inventory (unknown keys fail)', () => {
    const inv = loadRawInventory()
    const listed = new Set<string>()
    for (const area of ['local', 'session'] as const) {
      for (const entry of (inv.chromeStorage as Record<string, unknown[]>)[area] ?? []) {
        listed.add((entry as Record<string, unknown>).key as string)
      }
    }
    const used = scanLiterals(STORAGE_KEY_PATTERN)
    for (const host of scanNativeHosts()) used.delete(host)
    const missing = [...used].filter((key) => !listed.has(key))
    expect(
      missing,
      'M20: new storage key without an inventory entry in docs/privacy/inventory.yml'
    ).toEqual([])
  })

  it('every inventory key still exists in code (stale entries fail)', () => {
    const inv = loadRawInventory()
    const listed = new Set<string>()
    for (const area of ['local', 'session'] as const) {
      for (const entry of (inv.chromeStorage as Record<string, unknown[]>)[area] ?? []) {
        listed.add((entry as Record<string, unknown>).key as string)
      }
    }
    const allSource = SOURCE_FILES.map((f) => stripComments(fs.readFileSync(f, 'utf8'))).join('\n')
    const stale = [...listed].filter((key) => !allSource.includes(key))
    expect(stale, 'the inventory lists keys the code no longer uses').toEqual([])
  })

  it('every IndexedDB database name in code is listed in the inventory (both directions)', () => {
    const inv = loadRawInventory()
    const idbEntries = (inv.indexedDb ?? []) as Array<Record<string, unknown>>
    const listed = new Set(idbEntries.map((e) => e.database as string))
    const used = scanLiterals(IDB_NAME_PATTERN)
    const missing = [...used].filter((name) => !listed.has(name))
    expect(missing, 'M20: IndexedDB database without an inventory entry').toEqual([])
    const allSource = SOURCE_FILES.map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    const stale = [...listed].filter((name) => !allSource.includes(name))
    expect(stale, 'the inventory lists IndexedDB databases the code no longer opens').toEqual([])
    for (const entry of idbEntries) {
      expect(
        entry.origin,
        entry.database + ' must state its origin (extension or page)'
      ).toBeTruthy()
    }
  })
})

describe('M20 — privacy docs are generated from the inventory', () => {
  it('PRIVACY.md generated region is byte-identical to the renderer output', () => {
    const inv = loadRawInventory()
    const privacy = fs.readFileSync(PRIVACY_MD, 'utf8')
    const begin = privacy.indexOf('<!-- BEGIN GENERATED: privacy-inventory -->')
    const end = privacy.indexOf('<!-- END GENERATED: privacy-inventory -->')
    expect(begin, 'PRIVACY.md carries the generated-region markers').toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(begin)
    const generated = privacy.slice(
      begin + '<!-- BEGIN GENERATED: privacy-inventory -->'.length,
      end
    )
    expect(generated).toBe(renderPrivacyMd(inv))
  })

  it('store-listing.yml still parses as YAML after generation', () => {
    expect(() => parse(fs.readFileSync(STORE_LISTING, 'utf8'))).not.toThrow()
  })

  it('PRIVACY.md documents the data-flow diagram (generated region contains it)', () => {
    const inv = loadRawInventory()
    const rendered = renderPrivacyMd(inv)
    expect(rendered).toContain('Data flow')
    expect(rendered).toContain('127.0.0.1:49152')
  })

  it('store-listing.yml privacy section is generated from the inventory', () => {
    const inv = loadRawInventory()
    const listing = fs.readFileSync(STORE_LISTING, 'utf8')
    const begin = listing.indexOf('# BEGIN GENERATED: privacy-inventory')
    const end = listing.indexOf('# END GENERATED: privacy-inventory')
    expect(begin, 'store-listing.yml carries the generated-region markers').toBeGreaterThanOrEqual(
      0
    )
    expect(end).toBeGreaterThan(begin)
    const generated = listing.slice(begin + '# BEGIN GENERATED: privacy-inventory'.length, end)
    expect(generated).toBe(renderStorePrivacy(inv))
  })

  it('the encrypted thread cache is documented as encrypted at rest', () => {
    const raw = fs.readFileSync(INVENTORY_PATH, 'utf8')
    expect(raw).toMatch(/AES-GCM/)
    expect(raw).toMatch(/non-extractable/)
  })
})
