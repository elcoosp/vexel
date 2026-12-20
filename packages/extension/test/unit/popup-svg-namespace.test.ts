import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * BUG-02 (docs/audits/m0-ledger.md, M0.3) — the popup SVG icons were built
 * with the wrong namespace ('http://w3.org' — never rendered; the correct
 * SVG namespace is 'http://www.w3.org/2000/svg', which the PRIV-04 egress
 * guard also depends on). popup.ts is a popup-entry module (top-level
 * chrome wiring), so the pin is the repo's source-contract guard style
 * (cf. no-network-egress.test.ts, no-fr-literals.test.ts): every
 * createElementNS call in the popup entry must carry the real SVG
 * namespace, and the malformed one must never reappear.
 */
const POPUP_SRC = fs.readFileSync(
  path.resolve(import.meta.dirname, '..', '..', 'src', 'popup.ts'),
  'utf8'
)

describe('BUG-02 — popup SVG icons use the real SVG namespace', () => {
  it('binds the namespace const to the real SVG namespace', () => {
    // makeSvgIcon binds `const ns = '…'` once and passes it to every call.
    expect(POPUP_SRC).toMatch(/const ns = 'http:\/\/www\.w3\.org\/2000\/svg'/)
  })

  it('creates every popup SVG element via createElementNS with that namespace', () => {
    const calls = [...POPUP_SRC.matchAll(/createElementNS\(([^,]+),/g)].map((m) => m[1].trim())
    expect(calls.length).toBeGreaterThan(0)
    for (const nsArg of calls) {
      // Either the correct literal or the `ns` const bound above.
      expect(["'http://www.w3.org/2000/svg'", 'ns']).toContain(nsArg)
    }
  })
})
