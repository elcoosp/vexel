/**
 * M7 example — the google-ai-mode adapter, pure parts.
 *
 * The adapter is the ONLY code that knows Google AI Mode's DOM
 * (docs/adapters.md). The DOM-querying half runs in the extension (see the
 * DOM contract suite); this example exercises the pure half under plain
 * node: URL detection (`udm=50` / `atvm`), the selector table with its
 * provenance markers, and the confidence/health vocabulary features consume.
 *
 * Run: node examples/adapter-google-ai-mode.mts
 */
import {
  AI_MODE_ANCHORS,
  detectAiModeFromUrl,
} from '../packages/extension/src/adapters/google-ai-mode/index.ts'

console.log('AI Mode URL detection:')
const urls = [
  'https://www.google.com/search?udm=50&q=pack+a+repo',
  'https://www.google.com/search?q=pack&atvm=1',
  'https://www.google.com/search?q=pack',
  'https://www.google.com/imghp?hl=fr',
  'definitely not a url',
]
for (const u of urls) {
  console.log('  ', detectAiModeFromUrl(u) ? 'AI Mode' : 'not AI  ', '<-', u.slice(0, 48))
}

console.log('\nAnchor table (primary vs fallback, all with provenance):')
const groups: Array<[string, string[]]> = [
  [
    'turn structure',
    ['turnRoot', 'turnRootFallback', 'answerBody', 'followingResponse', 'completeAttr'],
  ],
  ['code cards', ['codeCardContainer', 'responseChunk', 'wizCodeMarker']],
  ['composer', ['composerPlate', 'composerPlateAlt', 'searchForm', 'genericEditable']],
]
for (const [group, keys] of groups) {
  console.log(' ', group + ':')
  for (const key of keys) {
    console.log(
      `    ${key.padEnd(20)} = ${JSON.stringify(AI_MODE_ANCHORS[key as keyof typeof AI_MODE_ANCHORS])}`
    )
  }
}

console.log('\nConfidence contract (AdapterResult):')
console.log('  primary  — the documented anchor resolved (structural/ARIA)')
console.log('  fallback — the generic semantic path resolved (form roles, pre>code)')
console.log('  missing  — nothing resolved: features degrade, never crash')
console.log('  health() — { detected, score, anchors[] } read by diagnostics + canary')
