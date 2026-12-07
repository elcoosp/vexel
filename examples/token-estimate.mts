/**
 * M42 example — the calibrated token estimator (@vexel/core).
 *
 * The engine behind every "~N tokens" surface (pack documents, palette
 * preview, paste chip, attachment meter): content-family detection,
 * per-language calibration tables, incremental counting for streaming
 * edits, and the reference-corpus error stats.
 *
 * Run: node examples/token-estimate.mts
 */
import {
  createIncrementalEstimator,
  estimateTokens,
  estimateTokensDetailed,
} from '../packages/core/src/index.ts'

const SAMPLES = [
  {
    label: 'TypeScript module (code family, .ts calibration)',
    hint: 'mod.ts',
    text:
      'export function planFolderPack(candidates: readonly string[]): PackResult {\n' +
      '  const kept = candidates.filter((rel) => !rel.startsWith("."))\n' +
      '  return { folderName: "demo", fileCount: kept.length, tokensEst: 0, content: "", body: "", tree: [], candidates: kept }\n' +
      '}\n',
  },
  {
    label: 'Python module (code family, .py calibration)',
    hint: 'report.py',
    text:
      '@dataclasses.dataclass\nclass FileReport:\n    path: pathlib.Path\n    lines: int = 0\n\n' +
      '    def describe(self) -> str:\n        return f"{self.path.name}: {self.lines} lines"\n',
  },
  {
    label: 'JSON config',
    hint: 'package.json',
    text: JSON.stringify({
      name: '@vexel/core',
      version: '0.3.0',
      exports: { '.': './src/index.ts' },
    }),
  },
  {
    label: 'YAML workspace policy',
    hint: 'policy.yaml',
    text: 'workspaces:\n  - name: demo\n    readonly: false\n    deny_globs:\n      - ".git/**"\n',
  },
  {
    label: 'Prose',
    text:
      'Vexel prepares exactly the right context for your AI chat, verifies what comes ' +
      'back, and applies it safely with undo — all on-device.',
  },
]

console.log('=== family detection + calibrated estimates ===')
for (const sample of SAMPLES) {
  const detail = estimateTokensDetailed(sample.text, { hint: sample.hint })
  const len4 = Math.max(1, Math.round(sample.text.length / 4))
  console.log(
    detail.family.padEnd(8),
    String(detail.tokens).padStart(4) + ' tok',
    '(multiplier ' + detail.multiplier + ', len/4 would say ' + len4 + ')',
    '— ' + sample.label
  )
}

console.log('\n=== incremental counting for streaming edits ===')
const stream = createIncrementalEstimator('stream.ts')
const chunks = ['export function counter(state: number): number {\n', '  return state + 1\n', '}\n']
for (const chunk of chunks) {
  stream.push(chunk)
  console.log(
    'pushed',
    JSON.stringify(chunk.slice(0, 24)) + '…',
    '→ closed-run count',
    stream.value
  )
}
stream.flush()
const streamed = stream.value
const batched = estimateTokens(chunks.join(''), 'stream.ts')
console.log(
  'flushed stream total:',
  streamed,
  '| batch total:',
  batched,
  '| exact:',
  streamed === batched
)

console.log('\n=== calibration in CI ===')
console.log(
  'The corpus (packages/core/test/tokens-corpus.ts) carries gpt2 reference counts;' +
    ' the test asserts median error <= 8% and p95 <= 20% (milestones/M42.md).' +
    ' This sample text estimates at',
  estimateTokens(SAMPLES[0]!.text, 'mod.ts'),
  'tokens.'
)
