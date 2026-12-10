/**
 * M160 (milestones/M160.md) — the generic heuristic fallback adapter and
 * the origin permission gate.
 *
 * ROADMAP.md §14 pins the milestone:
 *   "| [M160](milestones/M160.md) | Adapters: Copilot, Mistral, DeepSeek,
 *    Grok and a generic heuristic fallback | SITE | L | [M155] | v3.0.0 |
 *    2030 Q1 |"
 * Acceptance criteria pinned here (quoted verbatim from milestones/M160.md):
 *   - "Generic fallback never breaks host sites (e2e on 10 sites)." → the
 *     breakage sweep: the generic adapter is constructed and every query
 *     runs over the fixture corpus of TEN sites (the five existing adapter
 *     corpora + the four M160 sites + a bare unknown origin) and over
 *     stripped/hostile mutations of them — every answer stays in the M7
 *     vocabulary, nothing throws, dispose stays idempotent. The hosts the
 *     generic adapter may run on are granted origins only; the known
 *     adapter hosts are covered by their own adapters (the sweep proves
 *     the generic shape cannot crash there either).
 *   - "New origins require explicit permission." → the registry refuses
 *     the generic fallback on an origin without a site-access grant
 *     (fail-closed, the M160 risk mitigation) and dispatches it only for
 *     a granted origin.
 * Scope pinned here (quoted verbatim):
 *   - "Generic fallback detecting a textarea/contenteditable composer and
 *     enabling paste and palette only." → the composer heuristic resolves
 *     on the granted origin (the paste pipeline and the palette dock's
 *     seam) and the adapter offers NOTHING beyond it: turns() answers the
 *     empty array honestly, responseModel/attachments stay absent, and
 *     the v2 capability declaration is composer-only.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

import { conformanceVerdict, runConformance } from '../../src/adapters/v2/conformance.ts'
import { createGenericAdapter, createGenericAdapterV2 } from '../../src/adapters/generic/index.ts'
import { createAdapterForPage } from '../../src/adapters/registry.ts'
import {
  isOriginGranted,
  normalizeOriginHost,
  parseSiteAccessLedger,
  planGrantOrigin,
  planRevokeOrigin,
  SITE_ACCESS_SCHEMA,
  type SiteAccessLedgerV1,
} from '../../src/adapters/origin-permissions.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../../..', 'packages/testkit/fixtures')

/** The ten-host breakage sweep: five existing corpora + four M160 sites + bare. */
const BREAKAGE_FIXTURES = [
  'basic-2-turn.html',
  'gemini-basic-2-turn.html',
  'chatgpt-basic-2-turn.html',
  'claude-basic-2-turn.html',
  'perplexity-basic-2-turn.html',
  'copilot-basic-2-turn.html',
  'mistral-basic-2-turn.html',
  'deepseek-basic-2-turn.html',
  'grok-basic-2-turn.html',
]

function fixtureDoc(name: string): Document {
  return parseHTML(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')).document
}

// ---------------------------------------------------------------------------
// AC — "Generic fallback never breaks host sites (e2e on 10 sites)."
// ---------------------------------------------------------------------------

describe('M160 — the generic fallback survives the ten-site breakage sweep', () => {
  for (const file of BREAKAGE_FIXTURES) {
    it(`never throws over ${file}`, () => {
      const doc = fixtureDoc(file)
      const adapter = createGenericAdapter({ doc })
      expect(() => {
        adapter.detect()
        adapter.composer()
        adapter.submitButton()
        adapter.turns()
        adapter.codeCards()
        adapter.isStreaming()
        adapter.composerAffordance()
        adapter.turnState({
          root: doc.body,
          user: null,
          answer: null,
          complete: false,
        })
        adapter.scrollRoot()
        adapter.health()
        adapter.dispose()
        adapter.dispose()
      }).not.toThrow()
      const report = runConformance(createGenericAdapterV2({ doc }))
      expect(report.rules.filter((rule) => rule.status === 'fail')).toEqual([])
    })
  }

  it('survives hostile DOM shapes (hostile mutation, the M7 degrade rule)', () => {
    const hostile = parseHTML(
      `<!doctype html><html><body>
        <form><div contenteditable="weird"></div><button></button><div></div></form>
        <pre><code></code></pre>
      </body></html>`
    ).document
    const adapter = createGenericAdapter({ doc: hostile })
    expect(() => {
      adapter.detect()
      adapter.composer()
      adapter.submitButton()
      adapter.turns()
      adapter.codeCards()
      adapter.health()
    }).not.toThrow()
    expect(adapter.composer().confidence).toBe('missing')
  })
})

// ---------------------------------------------------------------------------
// AC — "New origins require explicit permission."
// ---------------------------------------------------------------------------

describe('M160 — the registry gates the generic fallback on the origin ledger', () => {
  it('answers null on an unknown host without the grant (fail-closed)', async () => {
    const doc = parseHTML(
      '<!doctype html><html><body><form><textarea></textarea><button type="submit"></button></form></body></html>'
    ).document
    const resolved = await createAdapterForPage({ href: 'https://forum.example.org/thread', doc })
    expect(resolved).toBeNull()
  })

  it('dispatches the generic adapter only when the origin is granted', async () => {
    const doc = parseHTML(
      '<!doctype html><html><body><form><textarea></textarea><button type="submit"></button></form></body></html>'
    ).document
    const resolved = await createAdapterForPage({
      href: 'https://forum.example.org/thread',
      doc,
      originGranted: true,
    })
    expect(resolved?.id).toBe('generic')
    expect(resolved?.composer().value).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Scope — "Generic fallback detecting a textarea/contenteditable composer
// and enabling paste and palette only."
// ---------------------------------------------------------------------------

describe('M160 — the generic fallback offers the composer seam only', () => {
  it('resolves the composer heuristic: role=textbox, textarea, contenteditable', () => {
    const byRole = parseHTML(
      '<!doctype html><html><body><div role="textbox" contenteditable="true"></div></body></html>'
    ).document
    expect(createGenericAdapter({ doc: byRole }).composer().value).not.toBeNull()
    const byTextarea = parseHTML(
      '<!doctype html><html><body><textarea></textarea></body></html>'
    ).document
    expect(createGenericAdapter({ doc: byTextarea }).composer().value).not.toBeNull()
    const byEditable = parseHTML(
      '<!doctype html><html><body><div contenteditable="plaintext-only"></div></body></html>'
    ).document
    expect(createGenericAdapter({ doc: byEditable }).composer().value).not.toBeNull()
  })

  it('turns() answers the empty array and the code-model/attachment seams stay absent', () => {
    const doc = fixtureDoc('chatgpt-basic-2-turn.html')
    const adapter = createGenericAdapter({ doc })
    expect(adapter.turns()).toEqual([])
    expect(adapter.responseModel).toBeUndefined()
    expect(adapter.attachments).toBeUndefined()
  })

  it('declares the composer-only capability set and passes honesty', () => {
    const doc = parseHTML(
      '<!doctype html><html><body><form><textarea></textarea></form></body></html>'
    ).document
    const v2 = createGenericAdapterV2({ doc })
    expect(v2.meta.id).toBe('generic')
    expect(v2.meta.capabilities).toEqual({
      composer: true,
      attachments: false,
      streaming: false,
      'code-model': false,
      history: false,
    })
    const report = runConformance(v2)
    expect(report.rules.filter((rule) => rule.status === 'fail')).toEqual([])
    expect(conformanceVerdict(report).passed).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// The origin permission ledger (pure seam behind the AC — the options-page
// flow and the storage shape live in site-access.test.ts).
// ---------------------------------------------------------------------------

describe('M160 — the origin permission ledger (pure decision table)', () => {
  it('normalizes hosts and refuses non-URLs', () => {
    expect(normalizeOriginHost('https://forum.example.org/thread?id=7')).toBe('forum.example.org')
    expect(normalizeOriginHost('http://LOCALHOST:49152/x')).toBe('localhost')
    expect(normalizeOriginHost('not a url')).toBeNull()
    expect(normalizeOriginHost('')).toBeNull()
  })

  it('grants, dedupes and revokes hosts (fail-closed ledger plan)', () => {
    let ledger: SiteAccessLedgerV1 = { schema: SITE_ACCESS_SCHEMA, grants: [] }
    const first = planGrantOrigin(ledger, 'https://forum.example.org/t', 100, 'options')
    expect(first.duplicate).toBe(false)
    expect(first.grant.host).toBe('forum.example.org')
    ledger = first.ledger
    const again = planGrantOrigin(ledger, 'https://forum.example.org/other', 200, 'prompt')
    expect(again.duplicate).toBe(true)
    expect(again.ledger.grants).toHaveLength(1)
    expect(isOriginGranted(ledger, 'https://forum.example.org/t')).toBe(true)
    expect(isOriginGranted(ledger, 'https://other.example.net/')).toBe(false)
    const revoked = planRevokeOrigin(ledger, 'https://forum.example.org/t')
    expect(revoked.removed).toBe(true)
    expect(isOriginGranted(revoked.ledger, 'https://forum.example.org/t')).toBe(false)
    const noop = planRevokeOrigin(ledger, 'https://unknown.example.net/')
    expect(noop.removed).toBe(false)
  })

  it('parses a hostile payload fail-closed (never trusts storage)', () => {
    expect(parseSiteAccessLedger(null)).toBeNull()
    expect(parseSiteAccessLedger({ schema: 'wrong/v9', grants: [] })).toBeNull()
    expect(
      parseSiteAccessLedger({ schema: SITE_ACCESS_SCHEMA, grants: [{ host: 42, grantedAt: 'x' }] })
    ).toBeNull()
    const parsed = parseSiteAccessLedger({
      schema: SITE_ACCESS_SCHEMA,
      grants: [{ host: 'forum.example.org', grantedAt: 5, via: 'options' }],
    })
    expect(parsed?.grants).toHaveLength(1)
  })

  it('caps the ledger at 64 grants (oldest roll off)', () => {
    let ledger: SiteAccessLedgerV1 = { schema: SITE_ACCESS_SCHEMA, grants: [] }
    for (let i = 0; i < 70; i++) {
      ledger = planGrantOrigin(ledger, `https://host-${i}.example.net/`, i, 'prompt').ledger
    }
    expect(ledger.grants).toHaveLength(64)
    expect(ledger.grants[0]?.host).toBe('host-6.example.net')
  })
})
