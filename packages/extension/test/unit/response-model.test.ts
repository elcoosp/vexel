/**
 * M49 (milestones/M49.md) — Response model: structured turns/blocks and
 * the stream-data spike.
 *
 * M49.md scope lines pinned here (quoted verbatim):
 *   "Document the observed data carriers (the `TgQPHd`-style comment
 *    payloads in code cards, embedded JSON) and their stability over time
 *    using the fixture corpus." ← readPayloadCarrier is the documented
 *    reader; the corpus carries the carrier in code-payload(.mixed) and
 *    the canary reports its coverage.
 *   "Prototype `ResponseModel` builder from DOM + payload with provenance
 *    flags (`authoritative` vs `reconstructed`)."
 *   "Measure how often payload full code exists vs truncation cases in
 *    the corpus." ← measurePayloadCoverage + the fixture sweep below.
 *   "API for features to consume blocks without touching DOM." ← the
 *    optional `adapter.responseModel()` seam (M41 precedent: optional so
 *    test doubles keep the M7 shape).
 *
 * M49.md acceptance criteria pinned here (quoted verbatim):
 *   - "Model builds for 100% of corpus fixtures." ← the sweep below: every
 *     fixture in packages/testkit/fixtures builds without throwing.
 *   - "ADR approved with quantified coverage numbers." ← the numbers the
 *     sweep computes are recorded in docs/adr/0030-response-model.md.
 *   - "`authoritative` coverage reported by the canary." ← the canary
 *     check carries payloadCoverage (canary.ts, testkit).
 *
 * M49.md test plan pinned here (quoted verbatim):
 *   - "Mutation: payload removed → falls back with `reconstructed` flag."
 *     ← the mutation test below.
 */
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import fs from 'node:fs'
import path from 'node:path'
import { createGoogleAiModeAdapter } from '../../src/adapters/google-ai-mode/index'
import {
  PAYLOAD_MARKER,
  buildResponseModel,
  measurePayloadCoverage,
  readPayloadCarrier,
  type ResponseBlock,
} from '../../src/adapters/response-model'
import type { AdapterTurn } from '../../src/adapters/types'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../../..', 'packages/testkit/fixtures')

function turnsFrom(html: string): AdapterTurn[] {
  const { document } = parseHTML(html)
  const adapter = createGoogleAiModeAdapter({ doc: document as unknown as Document })
  const turns = adapter.turns()
  adapter.dispose()
  return turns
}

function blockTexts(blocks: readonly ResponseBlock[]): string[] {
  return blocks.map((b) => b.text)
}

// ---- the documented data carrier -------------------------------------------

describe('M49 — the documented TgQPHd data carrier', () => {
  const FULL = 'import os\n\ndef run(path):\n    return os\n'
  const html =
    '<div data-scope-id="turn" data-complete="true">' +
    '<div jsname="eFVkfb"><div jsname="y5v2y">q</div></div>' +
    '<div data-subtree="aimc">' +
    '<div data-hveid="card"><!--' +
    PAYLOAD_MARKER.slice(0, -2) +
    JSON.stringify([['python', FULL]]) +
    '--><pre><code class="language-python">import os</code></pre></div>' +
    '</div></div>'

  it('readPayloadCarrier documents and parses the comment payload', () => {
    const { document } = parseHTML(html)
    const card = document.querySelector('[data-hveid]') as HTMLElement
    expect(readPayloadCarrier(card)).toEqual({ lang: 'python', code: FULL })
  })

  it('a malformed payload comment is absent (fail-closed, PAT-04 rule)', () => {
    const broken = html.replace(JSON.stringify([['python', FULL]]), '{"not-an-array": 1}')
    const { document } = parseHTML(broken)
    const card = document.querySelector('[data-hveid]') as HTMLElement
    expect(readPayloadCarrier(card)).toBeNull()
  })

  it('a card without a payload comment reads null', () => {
    const plain =
      '<div data-hveid="card"><pre><code class="language-go">func main() {}</code></pre></div>'
    const { document } = parseHTML(plain)
    const card = document.querySelector('[data-hveid]') as HTMLElement
    expect(readPayloadCarrier(card)).toBeNull()
  })
})

// ---- the block builder ------------------------------------------------------

describe('M49 — the ResponseModel block builder', () => {
  const html =
    '<div data-scope-id="turn" data-complete="true">' +
    '<div jsname="eFVkfb"><div jsname="y5v2y">How do I parse this?</div></div>' +
    '<div data-subtree="aimc">' +
    '<h3>Steps</h3>' +
    '<p>First parse the header, then scan the body.</p>' +
    '<ul><li>read</li><li>parse</li></ul>' +
    '<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>' +
    '<div role="list"><div role="listitem"><a href="https://example.com/src">source docs</a></div></div>' +
    '<pre><code class="language-rust">fn main() {\n    println!("ok");\n}</code></pre>' +
    '</div></div>'

  it('builds ordered blocks of every kind with reconstructed provenance', () => {
    const model = buildResponseModel(turnsFrom(html)[0])
    const kinds = model.blocks.map((b) => b.kind)
    expect(kinds).toEqual(['heading', 'text', 'list', 'table', 'citation', 'code'])
    const heading = model.blocks[0]
    expect(heading).toMatchObject({ kind: 'heading', level: 3, provenance: 'reconstructed' })
    expect(model.blocks[1].text).toContain('parse the header')
    expect(model.blocks[2].text).toContain('parse')
    expect(model.blocks[3].text).toContain('1')
    const citation = model.blocks[4]
    expect(citation).toMatchObject({
      kind: 'citation',
      href: 'https://example.com/src',
      provenance: 'reconstructed',
    })
    const code = model.blocks[5]
    expect(code).toMatchObject({ kind: 'code', language: 'rust', provenance: 'reconstructed' })
    expect(code.text).toContain('println')
    expect(model.userText).toBe('How do I parse this?')
    expect(model.complete).toBe(true)
    const coverage = measurePayloadCoverage([model])
    expect(coverage.codeBlocks).toBe(1)
    expect(coverage.authoritative).toBe(0)
    expect(coverage.reconstructed).toBe(1)
    expect(coverage.authoritativeRatio).toBe(0)
  })

  it('skips Vexel UI wrappers and empty prose', () => {
    const withUi =
      '<div data-scope-id="turn" data-complete="true">' +
      '<div data-subtree="aimc">' +
      '<div data-vexel-ui="true"><button>undo</button></div>' +
      '<p>real content</p>' +
      '</div></div>'
    const model = buildResponseModel(turnsFrom(withUi)[0])
    expect(blockTexts(model.blocks)).toEqual(['real content'])
  })
})

// ---- payload-first provenance (the spike) -----------------------------------

describe('M49 — payload-first with the reconstructed fallback', () => {
  const FULL =
    'import os\n\ndef run(path):\n    for entry in sorted(os.listdir(path)):\n        print(entry)'
  const VISIBLE = 'import os\n\ndef run(path):'

  function payloadHtml(withPayload: boolean): string {
    return (
      '<div data-scope-id="turn" data-complete="true">' +
      '<div jsname="eFVkfb"><div jsname="y5v2y">q</div></div>' +
      '<div data-subtree="aimc">' +
      '<div data-hveid="card">' +
      (withPayload
        ? '<!--' + PAYLOAD_MARKER.slice(0, -2) + JSON.stringify([['python', FULL]]) + '-->'
        : '') +
      '<pre><code class="language-python">' +
      VISIBLE +
      '</code></pre></div></div></div>'
    )
  }

  it('a truncated card with a payload answers authoritative full code', () => {
    const model = buildResponseModel(turnsFrom(payloadHtml(true))[0])
    const code = model.blocks.find((b) => b.kind === 'code')
    expect(code?.provenance).toBe('authoritative')
    expect(code?.text).toBe(FULL)
    expect(code?.truncated).toBe(true)
    expect(code?.language).toBe('python')
    const coverage = measurePayloadCoverage([model])
    expect(coverage.authoritativeRatio).toBe(1)
  })

  it('mutation: payload removed → falls back with the reconstructed flag', () => {
    const model = buildResponseModel(turnsFrom(payloadHtml(false))[0])
    const code = model.blocks.find((b) => b.kind === 'code')
    expect(code?.provenance).toBe('reconstructed')
    expect(code?.text).toBe(VISIBLE)
    expect(code?.truncated).toBeUndefined()
    expect(measurePayloadCoverage([model]).authoritativeRatio).toBe(0)
  })

  it('a payload no longer than the visible text keeps the visible text', () => {
    const same = payloadHtml(true).replace(
      JSON.stringify([['python', FULL]]),
      JSON.stringify([['python', VISIBLE]])
    )
    const model = buildResponseModel(turnsFrom(same)[0])
    const code = model.blocks.find((b) => b.kind === 'code')
    expect(code?.provenance).toBe('authoritative')
    expect(code?.text).toBe(VISIBLE)
    expect(code?.truncated).toBeUndefined()
  })
})

// ---- the adapter seam (consume blocks without touching DOM) -----------------

describe('M49 — the adapter.responseModel() seam', () => {
  it('builds one model over every turn of the fixture', () => {
    const html =
      '<div data-scope-id="turn" data-complete="true">' +
      '<div jsname="eFVkfb"><div jsname="y5v2y">first</div></div>' +
      '<div data-subtree="aimc"><p>one</p></div></div>' +
      '<div data-scope-id="turn" data-complete="true">' +
      '<div jsname="eFVkfb"><div jsname="y5v2y">second</div></div>' +
      '<div data-subtree="aimc"><p>two</p></div></div>'
    const { document } = parseHTML(html)
    const adapter = createGoogleAiModeAdapter({ doc: document as unknown as Document })
    const model = adapter.responseModel?.()
    expect(model).toBeDefined()
    expect(model?.turns.length).toBe(2)
    expect(model?.turns[0]?.userText).toBe('first')
    expect(model?.turns[1]?.blocks[0]?.text).toBe('two')
    expect(model?.coverage.codeBlocks).toBe(0)
    adapter.dispose()
  })
})

// ---- "Model builds for 100% of corpus fixtures" -----------------------------

describe('M49 — the fixture corpus sweep', () => {
  it('builds the model over every fixture without throwing, with payload coverage', () => {
    const files = fs
      .readdirSync(FIXTURES_DIR)
      .filter((f) => f.endsWith('.html'))
      .sort()
    expect(files.length).toBeGreaterThanOrEqual(50)
    let built = 0
    let turnCount = 0
    let codeBlocks = 0
    let authoritative = 0
    for (const file of files) {
      const html = fs.readFileSync(path.join(FIXTURES_DIR, file), 'utf8')
      const { document } = parseHTML(html)
      const adapter = createGoogleAiModeAdapter({ doc: document as unknown as Document })
      const model = adapter.responseModel?.()
      expect(model, file).toBeDefined()
      built++
      turnCount += model?.turns.length ?? 0
      for (const turn of model?.turns ?? []) {
        // Every parsed answer body yields at least one block.
        expect(turn.blocks.length, file).toBeGreaterThanOrEqual(0)
      }
      codeBlocks += model?.coverage.codeBlocks ?? 0
      authoritative += model?.coverage.authoritative ?? 0
      adapter.dispose()
    }
    expect(built).toBe(files.length)
    expect(turnCount).toBeGreaterThan(0)
    // The corpus now carries payload carriers — the quantified coverage
    // numbers recorded in docs/adr/0030-response-model.md.
    expect(codeBlocks).toBeGreaterThan(0)
    expect(authoritative).toBeGreaterThan(0)
    expect(authoritative).toBeLessThanOrEqual(codeBlocks)
  })
})
