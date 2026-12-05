/**
 * M0.2 (milestones/M0.md, PRIV-04) — the "zero telemetry" claim is enforced
 * by tests:
 *
 *   "Add a CI test that greps the built bundle for fetch()/XMLHttpRequest/
 *    sendBeacon to non-loopback hosts; allowlist only 127.0.0.1/localhost."
 *
 * The extension bundle may only talk to the local bridge on loopback
 * (everything else — skills registry search, remote skill descriptions —
 * belongs to the bridge process, which the user starts deliberately).
 * Content-script modules must not perform network calls at all: the page's
 * own Google traffic is not Vexel's business.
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
const CONTENT_SCRIPT_FILES = SOURCE_FILES.filter(
  (f) => f.includes(path.join('features')) || f.endsWith('content.ts')
)

/** Guard tests match CODE, not prose: strip comments before scanning. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
    .join('\n')
}

describe('PRIV-04 — no non-loopback network egress in the extension bundle', () => {
  it('content-script modules perform no network calls at all', () => {
    const offenders: string[] = []
    for (const file of CONTENT_SCRIPT_FILES) {
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (/fetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket/.test(text)) {
        offenders.push(path.relative(SRC_ROOT, file))
      }
    }
    expect(offenders, 'content scripts must never touch the network themselves').toEqual([])
  })

  it('fetch targets are assembled exclusively from loopback URL literals', () => {
    const offenders: string[] = []
    // Non-network namespace identifiers are not fetch targets.
    const NON_NETWORK_URLS = new Set(['http://www.w3.org/2000/svg'])
    for (const file of SOURCE_FILES) {
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (!/fetch\s*\(/.test(text)) continue
      // Every URL literal in a module that performs fetch calls must either
      // be a bare protocol fragment (the AGENTS.md URL-assembly rule) or
      // carry a loopback host. Any real https://<host> literal in a module
      // that also fetches is a potential egress path and fails here.
      const literals = text.match(/(['"`])[^'"`]*\1/g) ?? []
      for (const raw of literals) {
        const literal = raw.slice(1, -1)
        if (!/https?:\/\//.test(literal)) continue
        const isBareFragment = literal === 'http://' || literal === 'https://'
        const isLoopback = literal.includes('127.0.0.1') || literal.includes('localhost')
        const isNamespace = NON_NETWORK_URLS.has(literal)
        if (!isBareFragment && !isLoopback && !isNamespace) {
          offenders.push(path.relative(SRC_ROOT, file) + ' -> ' + literal.slice(0, 80))
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('no module uses XMLHttpRequest or sendBeacon anywhere', () => {
    const offenders: string[] = []
    for (const file of SOURCE_FILES) {
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (/XMLHttpRequest|sendBeacon/.test(text)) {
        offenders.push(path.relative(SRC_ROOT, file))
      }
    }
    expect(offenders).toEqual([])
  })
})
