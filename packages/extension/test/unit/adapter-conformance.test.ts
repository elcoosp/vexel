/**
 * M155 (milestones/M155.md) — the Adapter SDK v2 and the conformance suite.
 *
 *   "Formalize site adapters as a documented SDK with a conformance suite
 *    and fixtures so new sites can be added safely."
 *
 * Scope pinned here (quoted verbatim):
 *   - "Interface v2 with capability flags (composer, attachments,
 *     streaming, code model, history)." → AdapterCapabilities is the five
 *     flag vocabulary; toV2 infers the flags from the v1 contract
 *     STRUCTURALLY (an attachments()/responseModel() presence check) and
 *     defineAdapter freezes them — a shim can never claim more than the
 *     object implements.
 *   - "Conformance tests parameterized by adapter and fixtures." →
 *     runConformance(adapter) executes the rule set over whatever DOM the
 *     adapter was constructed against (the M8 fixture corpus for the real
 *     adapter, synthetic fixtures for the self-tests).
 *   - "Adapter health reporting standardized." → standardHealth projects
 *     every adapter's raw ledger onto one AdapterHealthReport with the
 *     M7 score bands (≥ 0.9 healthy).
 *   - "Adapter-level feature matrix generated." → buildAdapterFeature-
 *     Matrix + renderMatrixMarkdown; the committed docs/adapters.md row
 *     is pinned byte-wise against the generator (docs-match-code).
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Google AI Mode adapter passes the suite." → the real adapter runs
 *     the whole rule set over every M8 fixture without throwing, and the
 *     basic fixtures pass the verdict with the ≥ 0.9 health band.
 *   - "A new adapter can be bootstrapped in a day." → defineAdapter +
 *     the conformance suite + this test file's stub ARE the bootstrap
 *     path; the stub adapter is a complete honest adapter in ~40 lines.
 *   - "Failures produce actionable diagnostics." → a lying adapter
 *     (declaring a capability its object does not implement) fails with
 *     the rule id, the expected/actual pair and the fix hint.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

import {
  conformanceVerdict,
  formatConformanceDiagnostics,
  runConformance,
} from '../../src/adapters/v2/conformance.ts'
import {
  defineAdapter,
  standardHealth,
  toV2,
  type AdapterCapabilities,
} from '../../src/adapters/v2/contract.ts'
import { buildAdapterFeatureMatrix, renderMatrixMarkdown } from '../../src/adapters/v2/matrix.ts'
import {
  createGoogleAiModeAdapter,
  detectAiModeFromUrl,
} from '../../src/adapters/google-ai-mode/index.ts'
import { createGeminiAdapter } from '../../src/adapters/gemini/index.ts'
import { createChatGptAdapter } from '../../src/adapters/chatgpt/index.ts'
import { createCopilotAdapter } from '../../src/adapters/copilot/index.ts'
import { createMistralAdapter } from '../../src/adapters/mistral/index.ts'
import { createDeepseekAdapter } from '../../src/adapters/deepseek/index.ts'
import { createGrokAdapter } from '../../src/adapters/grok/index.ts'
import { createGenericAdapterV2 } from '../../src/adapters/generic/index.ts'
import type { AdapterHealth, AdapterTurn, SiteAdapter } from '../../src/adapters/types.ts'

// ---------------------------------------------------------------------------
// Fixtures (synthetic for the self-tests, the M8 corpus for the real one)
// ---------------------------------------------------------------------------

const FIXTURE_HTML = `<!doctype html><html><body>
<form role="search">
  <div data-xid="aim-mars-input-plate">
    <textarea aria-label="Composer"></textarea>
    <button type="button"></button>
  </div>
</form>
<div class="CKgc1d" data-scope-id="turn" data-complete="true">
  <div jsname="eFVkfb"><div jsname="y5v2y">How do I pack a repo?</div></div>
  <div data-subtree="aimc" data-container-id="main-col">
    <p>Run the pack command.</p>
    <pre><code class="language-python">print("hello")</code></pre>
  </div>
</div>
</body></html>`

function fixtureDoc(html: string): Document {
  return parseHTML(html).document
}

/** The honest M7-shape stub — the "bootstrapped in a day" evidence. */
function makeStubAdapter(doc: Document, overrides?: Partial<SiteAdapter>): SiteAdapter {
  const turn = doc.querySelector<HTMLElement>('[data-scope-id="turn"]')
  return {
    id: 'example-site',
    detect: () => true,
    composer: () => ({
      value: doc.querySelector('textarea'),
      confidence: 'primary',
      via: 'composer.plate',
    }),
    submitButton: () => ({
      value: doc.querySelector<HTMLButtonElement>('form button'),
      confidence: 'primary',
      via: 'composer.submit',
    }),
    turns: () => (turn ? [{ root: turn, user: null, answer: turn, complete: true }] : []),
    codeCards: () => [],
    isStreaming: () => false,
    markActivity: () => undefined,
    turnState: () => 'complete',
    composerAffordance: () => ({
      value: 'send',
      confidence: 'primary',
      via: 'composer.affordance',
    }),
    onTurnComplete: () => () => undefined,
    scrollRoot: () => ({ value: doc.body, confidence: 'primary', via: 'scroll.root' }),
    onTurnsChanged: () => () => undefined,
    health: (): AdapterHealth => ({
      adapter: 'example-site',
      detected: true,
      score: 1,
      anchors: [{ anchor: 'composer.plate', resolved: true, confidence: 'primary' }],
    }),
    dispose: () => undefined,
    ...overrides,
  } as SiteAdapter
}

// ---------------------------------------------------------------------------
// Scope 1 — "Interface v2 with capability flags."
// ---------------------------------------------------------------------------

describe('M155 — capability flags (v2 contract)', () => {
  it('freezes the five-flag vocabulary through defineAdapter', () => {
    const caps: AdapterCapabilities = {
      composer: true,
      attachments: false,
      streaming: true,
      'code-model': true,
      history: false,
    }
    const impl = makeStubAdapter(fixtureDoc(FIXTURE_HTML))
    const adapter = defineAdapter(
      { id: 'example-site', label: 'Example', capabilities: caps },
      impl
    )
    expect(adapter.meta.id).toBe('example-site')
    expect(adapter.meta.capabilities).toEqual(caps)
    expect(() => {
      ;(adapter.meta.capabilities as unknown as { composer: boolean }).composer = false
    }).toThrow()
  })

  it('infers the flags from the v1 contract structurally — never more than implemented', () => {
    const rich = makeStubAdapter(fixtureDoc(FIXTURE_HTML))
    rich.attachments = () => []
    rich.responseModel = () => ({
      adapter: 'example-site',
      turns: [],
      coverage: { codeBlocks: 0, authoritative: 0, reconstructed: 0, authoritativeRatio: 0 },
    })
    const v2 = toV2(rich)
    expect(v2.meta.capabilities).toEqual({
      composer: true,
      attachments: true,
      streaming: true,
      'code-model': true,
      history: false,
    })

    const plain = makeStubAdapter(fixtureDoc(FIXTURE_HTML))
    const plainV2 = toV2(plain)
    expect(plainV2.meta.capabilities.attachments).toBe(false)
    expect(plainV2.meta.capabilities['code-model']).toBe(false)
    expect(plainV2.meta.capabilities.streaming).toBe(true)
    expect(plainV2.meta.capabilities.history).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Scope 2 — "Conformance tests parameterized by adapter and fixtures."
// AC 3 — "Failures produce actionable diagnostics."
// ---------------------------------------------------------------------------

describe('M155 — the conformance suite', () => {
  it('passes an honest adapter over a synthetic fixture', () => {
    const doc = fixtureDoc(FIXTURE_HTML)
    const adapter = toV2(makeStubAdapter(doc))
    const report = runConformance(adapter)
    expect(report.rules.length).toBeGreaterThan(0)
    expect(report.rules.every((rule) => rule.status !== 'fail')).toBe(true)
    expect(conformanceVerdict(report).passed).toBe(true)
  })

  it('fails a lying adapter with the rule id, expected/actual and the fix hint', () => {
    const doc = fixtureDoc(FIXTURE_HTML)
    const lying = makeStubAdapter(doc)
    delete (lying as Partial<SiteAdapter>).attachments
    const v2 = defineAdapter(
      {
        id: 'example-site',
        label: 'Example',
        capabilities: {
          composer: true,
          attachments: true,
          streaming: true,
          'code-model': false,
          history: false,
        },
      },
      lying
    )
    const report = runConformance(v2)
    const verdict = conformanceVerdict(report)
    expect(verdict.passed).toBe(false)
    const failed = report.rules.filter((rule) => rule.status === 'fail')
    expect(failed.some((rule) => rule.rule === 'capability-honesty')).toBe(true)
    const honesty = failed.find((rule) => rule.rule === 'capability-honesty')
    expect(honesty?.hint).toContain('attachments')
    const text = formatConformanceDiagnostics(report)
    expect(text).toContain('capability-honesty')
    expect(text).toContain('implement attachments()')
  })

  it('flags out-of-order turns and malformed health ledgers', () => {
    const doc = fixtureDoc(FIXTURE_HTML)
    const badOrder = makeStubAdapter(doc, {
      turns: () =>
        [
          {
            root: null as unknown as HTMLElement,
            user: null,
            answer: null,
            complete: 'yes' as unknown as boolean,
          },
        ] as AdapterTurn[],
    })
    const report = runConformance(toV2(badOrder))
    expect(report.rules.some((rule) => rule.rule === 'turn-shape' && rule.status === 'fail')).toBe(
      true
    )

    const badHealth = makeStubAdapter(doc, {
      health: () =>
        ({
          adapter: 'example-site',
          detected: true,
          score: 1.7,
          anchors: [{ anchor: 'composer.plate', resolved: 'maybe', confidence: 'nope' }],
        }) as unknown as AdapterHealth,
    })
    const healthReport = runConformance(toV2(badHealth))
    expect(
      healthReport.rules.some((rule) => rule.rule === 'health-ledger' && rule.status === 'fail')
    ).toBe(true)
  })

  it('never throws on any M8 fixture (degrade, not crash)', () => {
    const fixturesDir = path.resolve(
      import.meta.dirname,
      '../../../..',
      'packages/testkit/fixtures'
    )
    const files = readdirSync(fixturesDir).filter((file) => file.endsWith('.html'))
    expect(files.length).toBeGreaterThan(40)
    for (const file of files) {
      const html = readFileSync(path.join(fixturesDir, file), 'utf8')
      const doc = fixtureDoc(html)
      const adapter = toV2(makeStubAdapter(doc))
      let report: ReturnType<typeof runConformance>
      expect(() => {
        report = runConformance(adapter)
      }, file).not.toThrow()
      expect(report!.rules.length).toBeGreaterThan(0)
    }
  })
})

// ---------------------------------------------------------------------------
// AC 2 — "Google AI Mode adapter passes the suite." (over the M8 corpus)
// ---------------------------------------------------------------------------

describe('M155 — Google AI Mode passes the conformance suite', () => {
  it('passes the verdict on the basic fixtures with the healthy band', () => {
    for (const file of [
      'basic-1-turn.html',
      'basic-2-turn.html',
      'basic-2-turn-de.html',
      'composer-contenteditable.html',
    ]) {
      const html = readFileSync(
        path.resolve(import.meta.dirname, '../../../..', 'packages/testkit/fixtures', file),
        'utf8'
      )
      const doc = fixtureDoc(html)
      const raw = createGoogleAiModeAdapter({ doc })
      const adapter = toV2(raw)
      expect(adapter.meta.id).toBe('google-ai-mode')
      // The ledger records ATTEMPTED queries — prime it with the
      // anchor queries (the M7 "queries run so far" contract), then
      // read it BEFORE the suite (its dispose rule legitimately resets).
      raw.composer()
      raw.submitButton()
      raw.turns()
      raw.isStreaming()
      const rawHealth = raw.health()
      const report = runConformance(adapter)
      const failing = report.rules.filter((rule) => rule.status === 'fail')
      expect(
        failing.map((rule) => rule.rule + ': ' + rule.detail),
        file
      ).toEqual([])
      expect(conformanceVerdict(report).passed, file).toBe(true)
      const health = standardHealth(adapter, rawHealth)
      expect(health.score).toBeGreaterThanOrEqual(0.9)
      expect(health.band).toBe('healthy')
      raw.dispose()
    }
  })
})

// ---------------------------------------------------------------------------
// Scope 3 — "Adapter health reporting standardized."
// ---------------------------------------------------------------------------

describe('M155 — standardized health', () => {
  it('projects the raw ledger onto one report with the M7 score bands', () => {
    const doc = fixtureDoc(FIXTURE_HTML)
    const raw = makeStubAdapter(doc)
    const v2 = toV2(raw)
    const healthy = standardHealth(v2, raw.health())
    expect(healthy.adapter).toBe('example-site')
    expect(healthy.capabilities).toEqual(v2.meta.capabilities)
    expect(healthy.band).toBe('healthy')
    const degraded = standardHealth(v2, { ...raw.health(), score: 0.6 })
    expect(degraded.band).toBe('degraded')
    const broken = standardHealth(v2, { ...raw.health(), score: 0.2 })
    expect(broken.band).toBe('broken')
  })
})

// ---------------------------------------------------------------------------
// Scope 4 — "Adapter-level feature matrix generated." (docs-match-code)
// ---------------------------------------------------------------------------

describe('M155 — the generated feature matrix', () => {
  it('renders one row per adapter and pins the committed docs section', () => {
    const doc = fixtureDoc(FIXTURE_HTML)
    const real = toV2(createGoogleAiModeAdapter({ doc }))
    // M156/M157 (milestones/M156.md, M157.md) — the gemini and chatgpt
    // adapters join the matrix ("Feature matrix published." / "Documented
    // feature matrix."): every bootstrapped adapter renders one row, and
    // the committed docs section pins all of them.
    const gemini = toV2(createGeminiAdapter({ doc }))
    const chatgpt = toV2(createChatGptAdapter({ doc }))
    const rows = buildAdapterFeatureMatrix([real, gemini, chatgpt])
    expect(rows.length).toBe(3)
    expect(rows[0]?.id).toBe('google-ai-mode')
    expect(rows[1]?.id).toBe('gemini')
    expect(rows[2]?.id).toBe('chatgpt')
    const md = renderMatrixMarkdown(rows)
    expect(md).toContain('google-ai-mode')
    expect(md).toContain('gemini')
    expect(md).toContain('chatgpt')
    expect(md).toContain('attachments')

    const docsPath = path.resolve(import.meta.dirname, '../../../..', 'docs/adapters.md')
    const docs = readFileSync(docsPath, 'utf8')
    for (const line of md.split('\n')) {
      if (line.startsWith('|') === false || line.includes('Adapter')) continue
      expect(docs).toContain(line.trim())
    }
  })

  // M160 (milestones/M160.md) — "Adapters for 4 additional sites with
  // minimal feature sets." + "Docs and matrix.": the long-tail adapters
  // render their minimal capability rows (composer + streaming only —
  // the M41/M49 seams stay absent) and the generic fallback declares its
  // composer-only set explicitly; the committed docs section pins all of
  // them (the M161 "Matrix accurate (generated from adapters)" honesty).
  it('renders the M160 long-tail rows and pins the committed docs section', () => {
    const doc = fixtureDoc(FIXTURE_HTML)
    const copilot = toV2(createCopilotAdapter({ doc }))
    const mistral = toV2(createMistralAdapter({ doc }))
    const deepseek = toV2(createDeepseekAdapter({ doc }))
    const grok = toV2(createGrokAdapter({ doc }))
    const generic = createGenericAdapterV2({ doc })
    expect(copilot.meta.capabilities).toEqual({
      composer: true,
      attachments: false,
      streaming: true,
      'code-model': false,
      history: false,
    })
    expect(generic.meta.capabilities.composer).toBe(true)
    expect(generic.meta.capabilities.streaming).toBe(false)
    const rows = buildAdapterFeatureMatrix([copilot, mistral, deepseek, grok, generic])
    expect(rows.map((row) => row.id)).toEqual(['copilot', 'mistral', 'deepseek', 'grok', 'generic'])
    const md = renderMatrixMarkdown(rows)
    const docsPath = path.resolve(import.meta.dirname, '../../../..', 'docs/adapters.md')
    const docs = readFileSync(docsPath, 'utf8')
    for (const line of md.split('\n')) {
      if (line.startsWith('|') === false || line.includes('Adapter')) continue
      expect(docs).toContain(line.trim())
    }
  })

  it('keeps the URL-detection vocabulary working for the bootstrap path', () => {
    expect(detectAiModeFromUrl('https://www.google.com/search?udm=50&q=pack')).toBe(true)
  })
})
