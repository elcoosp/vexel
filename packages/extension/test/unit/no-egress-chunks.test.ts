/**
 * M20 (milestones/M20.md) — the M0 no-egress test extended to chunks:
 *
 *   "No-egress test from M0 extended to chunks."
 *
 * Scans the BUILT extension bundle (dist/) when it exists. The M0 source
 * guards (no-network-egress.test.ts) pin the CALL-SHAPE policy: content
 * modules make no network calls and every fetch assembles loopback URLs.
 * This chunk scan pins what the minified artifacts actually carry:
 *   - no inline non-loopback fetch target (`fetch("https://...")`) in any
 *     chunk — scanner RULE patterns (e.g. example webhook URLs inside the
 *     M18 secret patterns) and tab-open literals are not network calls and
 *     are correctly NOT flagged;
 *   - no XMLHttpRequest / sendBeacon / WebSocket anywhere;
 *   - the loader (content.js) and boot (boot.js) chunks are fully
 *     network-free (they may not even contain a fetch call).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const DIST_ROOT = path.resolve(import.meta.dirname, '../../dist')

const NON_NETWORK_URLS = new Set(['http://www.w3.org/2000/svg', 'http://w3.org/2000/svg'])

function listChunkFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) listChunkFiles(full, acc)
    else if (entry.name.endsWith('.js')) acc.push(full)
  }
  return acc
}

function inlineNonLoopbackFetchTargets(text: string): string[] {
  const hits: string[] = []
  const re = /\bfetch\s*\(\s*(['"`])(https?:\/\/[^'"`]+)\1/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const literal = match[2]
    const isLoopback = literal.includes('127.0.0.1') || literal.includes('localhost')
    if (!isLoopback) hits.push('fetch(' + literal.slice(0, 70) + ')')
  }
  return hits
}

function networkApiHits(text: string): string[] {
  const hits: string[] = []
  if (/XMLHttpRequest/.test(text)) hits.push('XMLHttpRequest')
  if (/sendBeacon/.test(text)) hits.push('sendBeacon')
  if (/WebSocket\s*\(/.test(text)) hits.push('WebSocket')
  return hits
}

describe('M20 — no non-loopback egress in the BUILT chunks', () => {
  const distExists = fs.existsSync(DIST_ROOT)

  it(
    'no built chunk carries an inline non-loopback fetch target or a beacon/XHR/WS call',
    { skip: !distExists },
    () => {
      const offenders: string[] = []
      for (const file of listChunkFiles(DIST_ROOT)) {
        const text = fs.readFileSync(file, 'utf8')
        const rel = path.relative(DIST_ROOT, file)
        for (const hit of inlineNonLoopbackFetchTargets(text)) {
          offenders.push(rel + ' -> ' + hit)
        }
        for (const hit of networkApiHits(text)) {
          offenders.push(rel + ' -> ' + hit)
        }
      }
      expect(offenders, 'M20: built chunk with non-loopback network surface').toEqual([])
    }
  )

  it('loader and boot chunks perform no network calls at all', { skip: !distExists }, () => {
    const offenders: string[] = []
    for (const entry of ['content.js', 'boot.js']) {
      const file = path.join(DIST_ROOT, entry)
      if (!fs.existsSync(file)) continue
      const text = fs.readFileSync(file, 'utf8')
      if (/\bfetch\s*\(/.test(text)) offenders.push(entry + ' -> fetch()')
      for (const hit of networkApiHits(text)) offenders.push(entry + ' -> ' + hit)
      for (const raw of text.match(/(['"`])[^'"`]*\1/g) ?? []) {
        const literal = raw.slice(1, -1)
        if (!/^https?:\/\//.test(literal)) continue
        if (NON_NETWORK_URLS.has(literal)) continue
        offenders.push(entry + ' -> ' + literal.slice(0, 70))
      }
    }
    expect(offenders, 'the AI-Mode-only loader must be fully network-free').toEqual([])
  })
})
