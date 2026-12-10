/**
 * M156 example — the Gemini adapter end to end, without a browser.
 *
 * Builds the adapter over a synthetic gemini.google.com page shape (the
 * same structural vocabulary the committed fixture corpus uses), then
 * walks the deployment path boot.ts follows: registry dispatch by host,
 * detect, turns, code cards, the M9 turn-state machine quiesced, the M49
 * ResponseModel and the standardized health projection. The adapter
 * targets are PURE — constructed over an injected Document, so this
 * example stays dependency-free (linkedom ships with the repo's dev
 * toolchain; the same import the unit suite uses).
 *
 * Run: node examples/adapter-gemini.mts
 */
import { parseHTML } from 'linkedom'

import { detectGeminiFromUrl } from '../packages/extension/src/adapters/gemini/index.ts'
import {
  createAdapterForPage,
  detectAdapterFromUrl,
} from '../packages/extension/src/adapters/registry.ts'
import { standardHealth, toV2 } from '../packages/extension/src/adapters/v2/contract.ts'
import {
  conformanceVerdict,
  runConformance,
} from '../packages/extension/src/adapters/v2/conformance.ts'

const GEMINI_PAGE = `<!doctype html><html><body>
<chat-window>
  <conversation-container>
    <user-query data-turn-visible="true">
      <query-text>How do I write quicksort in Python?</query-text>
    </user-query>
    <model-response>
      <response-container>
        <message-content>
          <p>Here is a quicksort implementation.</p>
          <div class="code-container">
            <pre><code class="language-python">def quicksort(xs):
    if len(xs) &lt;= 1:
        return xs</code></pre>
          </div>
        </message-content>
        <div class="response-footer">
          <button data-test-id="copy-button"></button>
        </div>
      </response-container>
    </model-response>
  </conversation-container>
  <input-area-container>
    <rich-textarea>
      <div class="ql-editor" contenteditable="true" role="textbox"></div>
    </rich-textarea>
    <div class="button-container">
      <button aria-label="Send message"></button>
    </div>
  </input-area-container>
</chat-window>
</body></html>`

// 1. The registry dispatch — boot.ts picks the adapter from the page host.
const href = 'https://gemini.google.com/app'
console.log('registry dispatch:', detectAdapterFromUrl(href), '/', detectGeminiFromUrl(href))
const doc = parseHTML(GEMINI_PAGE).document
// M158/M159: await normalizes the lazy-chunk dispatch (sync adapters await free).
const resolved = await createAdapterForPage({ href, doc })
console.log('constructed adapter:', resolved?.id)

if (!resolved) throw new Error('registry did not construct the gemini adapter')
const adapter = resolved

// 2. Detection: URL rule first, structural probe second (fixtures carry
//    no URL context, so the structural answer works everywhere).
console.log('detect() over the synthetic page:', adapter.detect())

// 3. The conversation: turns oldest first, user/answer handles paired.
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

// 5. The quiesced M9 state machine (no mutations since construction).
console.log('turnState(last):', adapter.turnState(turns[turns.length - 1]!))
console.log('composerAffordance():', adapter.composerAffordance().value)

// 6. The M49 ResponseModel — features consume blocks, never the DOM.
const model = adapter.responseModel()
console.log(
  'response model:',
  model.adapter,
  '- blocks:',
  model.turns[0]?.blocks.length,
  '- coverage:',
  JSON.stringify(model.coverage)
)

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
