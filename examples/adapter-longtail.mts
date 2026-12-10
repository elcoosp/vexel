/**
 * M160 example — the long-tail adapters and the generic fallback, without
 * a browser.
 *
 * Walks the full M160 deployment path for one named site (copilot) and
 * one granted unknown origin (the generic fallback): registry dispatch by
 * host, the site-access ledger verdict, detect, turns (one container per
 * exchange), code cards, the M9 turn-state machine quiesced, the honest
 * minimal capability set and the standardized health projection. The
 * adapters are PURE — constructed over an injected Document, so this
 * example stays dependency-free (linkedom ships with the repo's dev
 * toolchain; the same import the unit suite uses).
 *
 * Run: node examples/adapter-longtail.mts
 */
import { parseHTML } from 'linkedom'

import { detectCopilotFromUrl } from '../packages/extension/src/adapters/copilot/index.ts'
import { createGenericAdapterV2 } from '../packages/extension/src/adapters/generic/index.ts'
import { SITE_ACCESS_SCHEMA } from '../packages/extension/src/adapters/origin-permissions.ts'
import {
  createAdapterForPage,
  detectAdapterFromUrl,
} from '../packages/extension/src/adapters/registry.ts'
import { createSiteAccess } from '../packages/extension/src/adapters/site-access.ts'
import { standardHealth, toV2 } from '../packages/extension/src/adapters/v2/contract.ts'
import {
  conformanceVerdict,
  runConformance,
} from '../packages/extension/src/adapters/v2/conformance.ts'

const COPILOT_PAGE = `<!doctype html><html><body>
<main class="thread-container">
  <article>
    <div data-testid="user-query">Serialize this payload in Python for me.</div>
    <div data-testid="ai-response">
      <div data-testid="response-content">
        <p>The sorted-keys serializer below keeps the output stable.</p>
        <div class="code-card"><pre><code class="language-python">import json

def dump(payload):
    return json.dumps(payload, sort_keys=True)</code></pre></div>
      </div>
    </div>
    <div data-testid="turn-actions"><button data-testid="copy-action"></button></div>
  </article>
  <form>
    <textarea id="userInput"></textarea>
    <button data-testid="submit-button"></button>
  </form>
</main>
</body></html>`

const UNKNOWN_ORIGIN_PAGE = `<!doctype html><html><body>
<h1>A forum thread on some other site</h1>
<form>
  <textarea></textarea>
  <button type="submit"></button>
</form>
</body></html>`

// 1. The registry dispatch — boot.ts picks the adapter from the page host.
const copilotHref = 'https://copilot.microsoft.com/chats/abc'
console.log(
  'registry dispatch:',
  detectAdapterFromUrl(copilotHref),
  '/',
  detectCopilotFromUrl(copilotHref)
)
const copilotDoc = parseHTML(COPILOT_PAGE).document
// M158/M159/M160: await normalizes the lazy-chunk dispatch (sync adapters await free).
const copilot = await createAdapterForPage({ href: copilotHref, doc: copilotDoc })
console.log('constructed adapter:', copilot?.id)

if (!copilot) throw new Error('registry did not construct the copilot adapter')

// 2. The conversation walk — one article per exchange (the chatgpt
//    container rule), the minimal feature set (composer + turns + cards).
copilot.detect()
const turns = copilot.turns()
console.log(
  'turns:',
  turns.length,
  '— complete:',
  turns.map((turn) => turn.complete)
)
const cards = copilot.codeCards()
console.log(
  'code cards:',
  cards.map((card) => card.lang)
)

// 3. The M9 turn-state machine over the quiesced frame + the honest
//    minimal capability set through the v2 inference.
const v2 = toV2(copilot)
console.log('capabilities:', JSON.stringify(v2.meta.capabilities))
console.log(
  'turn states:',
  turns.map((turn) => copilot.turnState(turn))
)

// 4. The conformance suite + the standardized health projection (the M7
//    bands: ≥ 0.9 healthy on the fixture). The health snapshot is read
//    BEFORE the suite runs — the conformance dispose rule (a double
//    dispose must be safe) resets the ledger by design.
console.log('health:', standardHealth(v2, copilot.health()))
const report = runConformance(v2)
console.log('conformance:', conformanceVerdict(report).passed ? 'GREEN' : 'FAILED')

// 5. The granted unknown origin — the M160 site-access flow. Without the
//    grant the registry stays dormant (fail-closed); with it, the generic
//    fallback offers the composer seam only ("paste and palette only").
const unknownHref = 'https://forum.example.org/thread'
const storage = new Map<string, unknown>()
const access = createSiteAccess({
  storage: {
    get: async (key) => storage.get(key),
    set: async (key, value) => {
      storage.set(key, value)
    },
  },
  permissions: {
    request: async (origins) => {
      console.log('permission prompt for:', origins)
      return true
    },
    remove: async () => true,
    contains: async () => false,
  },
  contentScripts: {
    register: async (entry) => {
      console.log('loader registered:', entry.id, entry.matches)
    },
    unregister: async () => {},
  },
  now: () => 1_000,
})
console.log(
  'ungranted dispatch:',
  await createAdapterForPage({ href: unknownHref, doc: parseHTML(UNKNOWN_ORIGIN_PAGE).document })
)
const outcome = await access.requestAccess(unknownHref)
console.log('grant outcome:', outcome, '— ledger schema:', SITE_ACCESS_SCHEMA)
const granted = await createAdapterForPage({
  href: unknownHref,
  doc: parseHTML(UNKNOWN_ORIGIN_PAGE).document,
  originGranted: await access.isAccessGranted(unknownHref),
})
console.log('granted dispatch:', granted?.id)
if (!granted) throw new Error('granted origin did not dispatch the generic fallback')
const genericReport = runConformance(
  createGenericAdapterV2({ doc: parseHTML(UNKNOWN_ORIGIN_PAGE).document })
)
console.log('generic conformance:', conformanceVerdict(genericReport).passed ? 'GREEN' : 'FAILED')
console.log('generic turns (honest empty contract):', granted.turns().length)
