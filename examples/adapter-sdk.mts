/**
 * M155 example — the Adapter SDK v2 bootstrap path without a browser.
 *
 * Walks the "a new adapter can be bootstrapped in a day" path end to end:
 * defineAdapter with an explicit capability declaration, the conformance
 * suite over the adapter's own API (here a synthetic fixture built from
 * an honest stub and a lying stub — "Failures produce actionable
 * diagnostics."), the standardized health projection and the generated
 * feature matrix. The google-ai-mode adapter rides the same path via
 * its URL-detection vocabulary.
 *
 * A real deployment constructs the adapter against a captured M8 fixture
 * (packages/testkit/fixtures — the fixture capture workflow); this
 * example keeps the fixture synthetic so it stays dependency-free.
 *
 * Run: node examples/adapter-sdk.mts
 */
import {
  defineAdapter,
  standardHealth,
  toV2,
  type AdapterCapabilities,
} from '../packages/extension/src/adapters/v2/contract.ts'
import {
  conformanceVerdict,
  formatConformanceDiagnostics,
  runConformance,
} from '../packages/extension/src/adapters/v2/conformance.ts'
import {
  buildAdapterFeatureMatrix,
  renderMatrixMarkdown,
} from '../packages/extension/src/adapters/v2/matrix.ts'
import { detectAiModeFromUrl } from '../packages/extension/src/adapters/google-ai-mode/index.ts'
import type { AdapterHealth, SiteAdapter } from '../packages/extension/src/adapters/types.ts'

// A minimal element-like stand-in (the conformance rules only observe the
// adapter's own answers — the runner never touches the site DOM).
const element = { querySelector: () => null } as unknown as HTMLElement

/** The honest v1 adapter — the "~40 lines to bootstrap" evidence. */
function honestAdapter(): SiteAdapter {
  return {
    id: 'example-search',
    detect: () => true,
    composer: () => ({ value: element, confidence: 'primary', via: 'composer.plate' }),
    submitButton: () => ({ value: element, confidence: 'primary', via: 'composer.submit' }),
    turns: () => [{ root: element, user: element, answer: element, complete: true }],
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
    scrollRoot: () => ({ value: element, confidence: 'primary', via: 'scroll.root' }),
    onTurnsChanged: () => () => undefined,
    health: (): AdapterHealth => ({
      adapter: 'example-search',
      detected: true,
      score: 1,
      anchors: [{ anchor: 'composer.plate', resolved: true, confidence: 'primary' }],
    }),
    dispose: () => undefined,
  } as SiteAdapter
}

// 1. The v2 bootstrap: declare the capabilities, freeze them.
const caps: AdapterCapabilities = {
  composer: true,
  attachments: false,
  streaming: true,
  'code-model': false,
  history: false,
}
const adapter = defineAdapter(
  { id: 'example-search', label: 'Example Search', capabilities: caps },
  honestAdapter()
)
console.log('declared capabilities:', JSON.stringify(adapter.meta.capabilities))

// 2. The conformance suite over the honest adapter.
const report = runConformance(adapter)
const verdict = conformanceVerdict(report)
console.log(
  'honest adapter verdict:',
  verdict.passed ? 'PASS' : 'FAIL',
  '-',
  report.rules.length,
  'rules'
)

// 3. A lying adapter (declares the code model without responseModel())
//    fails with an actionable diagnostic.
const lying = defineAdapter(
  { id: 'example-search', label: 'Example Search', capabilities: { ...caps, 'code-model': true } },
  honestAdapter()
)
const lyingReport = runConformance(lying)
console.log('lying adapter verdict:', conformanceVerdict(lyingReport).passed ? 'PASS' : 'FAIL')
console.log(formatConformanceDiagnostics(lyingReport))

// 4. The standardized health projection (the M7 bands).
const health = standardHealth(adapter, honestAdapter().health())
console.log('health:', health.band, '-', String(health.score))

// 5. The generated feature matrix (docs-match-code with docs/adapters.md).
const realShim = toV2({
  ...(honestAdapter() as SiteAdapter),
  id: 'google-ai-mode',
  attachments: () => [],
  responseModel: () => ({
    adapter: 'google-ai-mode',
    turns: [],
    coverage: { codeBlocks: 0, authoritative: 0, reconstructed: 0, authoritativeRatio: 0 },
  }),
})
console.log('\n' + renderMatrixMarkdown(buildAdapterFeatureMatrix([adapter, realShim])))

// 6. The M8 URL-detection vocabulary the bootstrap path reuses.
console.log(
  '\nAI Mode URL probe:',
  detectAiModeFromUrl('https://www.google.com/search?udm=50&q=pack')
)
