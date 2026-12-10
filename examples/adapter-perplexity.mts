/**
 * M159 example — the Perplexity adapter end to end, without a browser.
 *
 * Builds the adapter over a synthetic perplexity.ai page shape (the same
 * structural vocabulary the committed fixture corpus uses), then walks
 * the deployment path boot.ts follows: registry dispatch by host, detect,
 * turns (one thread item per exchange), code cards, the M9 turn-state
 * machine quiesced (the stop/submit hooks this composer reads instead of
 * the count rule), the M49 ResponseModel with the M159 citation emphasis
 * (the answer's sources tray surfaces as ordered citation blocks — the
 * payload the M121 citations panel consumes) and the standardized health
 * projection. The adapter targets are PURE — constructed over an
 * injected Document, so this example stays dependency-free (linkedom
 * ships with the repo's dev toolchain; the same import the unit suite
 * uses).
 *
 * Run: node examples/adapter-perplexity.mts
 */
import { parseHTML } from 'linkedom'

import { detectPerplexityFromUrl } from '../packages/extension/src/adapters/perplexity/index.ts'
import {
  createAdapterForPage,
  detectAdapterFromUrl,
} from '../packages/extension/src/adapters/registry.ts'
import { standardHealth, toV2 } from '../packages/extension/src/adapters/v2/contract.ts'
import {
  conformanceVerdict,
  runConformance,
} from '../packages/extension/src/adapters/v2/conformance.ts'

const PERPLEXITY_PAGE = `<!doctype html><html><body>
<main class="thread-container">
  <div data-testid="thread-item">
    <div data-testid="thread-item-query">Serialize this payload in Python for me.</div>
    <div data-testid="thread-item-answer">
      <p>The sorted-keys serializer below keeps the output stable.</p>
      <div class="code-block-container">
        <pre><code class="language-python">import json

def dump(payload):
    return json.dumps(payload, sort_keys=True)</code></pre>
      </div>
      <div data-testid="citation-sources" role="list">
        <div role="listitem"><a href="/source/perplexity-docs">Perplexity docs</a></div>
        <div role="listitem"><a href="/source/python-json">Python json docs</a></div>
      </div>
    </div>
    <div data-testid="thread-item-actions">
      <button data-testid="copy-action"></button>
    </div>
  </div>
  <form>
    <div data-testid="composer-textbox" contenteditable="true" role="textbox"></div>
    <button data-testid="submit-button"></button>
  </form>
</main>
</body></html>`

// 1. The registry dispatch — boot.ts picks the adapter from the page host.
const href = 'https://perplexity.ai/search?q=json'
console.log('registry dispatch:', detectAdapterFromUrl(href), '/', detectPerplexityFromUrl(href))
const doc = parseHTML(PERPLEXITY_PAGE).document
// M158/M159: await normalizes the lazy-chunk dispatch (sync adapters await free).
const resolved = await createAdapterForPage({ href, doc })
console.log('constructed adapter:', resolved?.id)

if (!resolved) throw new Error('registry did not construct the perplexity adapter')
const adapter = resolved

// 2. Detection: URL rule first, structural probe second (fixtures carry
//    no URL context, so the structural answer works everywhere).
console.log('detect() over the synthetic page:', adapter.detect())

// 3. The conversation: turns oldest first, query/answer handles inside
//    the thread-item container.
const turns = adapter.turns()
console.log(
  'turns:',
  turns.length,
  '- user:',
  turns[0]?.user?.textContent?.trim(),
  '- complete:',
  turns[0]?.complete
)

// 4. Code cards (the repair/export features consume these).
const cards = adapter.codeCards()
console.log('code cards:', cards.length, '- lang:', cards[0]?.lang)

// 5. The quiesced M9 state machine (no mutations since construction) —
//    the affordance reads the app's stop/submit hooks (the count rule
//    does not transfer to a composer that can host extra tools).
console.log('turnState(last):', adapter.turnState(turns[turns.length - 1]!))
console.log('composerAffordance():', adapter.composerAffordance().value)

// 6. The M49 ResponseModel with the M159 citation emphasis — the sources
//    tray inside the answer body surfaces as ordered citation blocks,
//    the payload the M121 citations panel renders.
const model = adapter.responseModel()
const citations = model.turns[0]?.blocks.filter((block) => block.kind === 'citation') ?? []
console.log(
  'response model:',
  model.adapter,
  '- blocks:',
  model.turns[0]?.blocks.length,
  '- citations:',
  citations.map((block) => block.text + ' → ' + block.href)
)
console.log('coverage:', JSON.stringify(model.coverage))

// 7. The M155 conformance suite + standardized health (the deployment
//    gates the bootstrap path runs on every new adapter). The ledger is
//    read BEFORE the suite — the conformance dispose rule legitimately
//    resets it (the M7 "queries run so far" contract).
const health = standardHealth(toV2(adapter), adapter.health())
console.log('health:', health.band, '-', String(health.score))
const report = runConformance(toV2(adapter))
console.log(
  'conformance:',
  conformanceVerdict(report).passed ? 'PASS' : 'FAIL',
  '-',
  report.rules.length,
  'rules'
)
adapter.dispose()
