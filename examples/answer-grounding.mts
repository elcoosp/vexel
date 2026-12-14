/**
 * M117 — the answer grounding engine without a browser: the language
 * packs (TS/JS, Python, Rust, Go), the reference extraction, the
 * resolution against a workspace port (index + declared dependencies),
 * the non-blocking annotations with confidence labels and the
 * nearest-symbol suggestion, and the manifest dependency parser.
 *
 * Run: node examples/answer-grounding.mts
 */
import {
  detectGroundingLanguage,
  extractGroundingRefs,
  groundCodeBlock,
  parseManifestDependencies,
  type GroundingIndexPort,
} from '../packages/core/src/answer-grounding.ts'

// 1. Language detection: paths and bare code-card tokens.
for (const path of ['src/a.ts', 'm.py', 'lib.rs', 'cmd/x.go', 'notes.md', 'python']) {
  console.log('[language]', path, '→', detectGroundingLanguage(path))
}

// 2. Extraction (syntax only — resolution lives in groundCodeBlock).
const refs = extractGroundingRefs(
  [
    "import { estimateTokens } from './ghost-util.ts'",
    "import { thing } from 'leftpad'",
    'const total = estimateTokenz(input)',
    "const raw = read('src/missing/file.ts')",
  ].join('\n'),
  'ts'
)
console.log('[refs]', refs)

// 3. Resolution over a workspace port (the M71 index + manifests, here
//    in-memory): definitive misses flag, unknowns stay silent.
const files = new Set(['src/tokens/estimator.ts', 'README.md'])
const symbols = new Set(['estimateTokens', 'read'])
const port: GroundingIndexPort = {
  hasPath: (p) => files.has(p),
  hasSymbol: (n) => symbols.has(n),
  knownDependencies: () => ['leftpad'],
  knownSymbols: () => [...symbols],
}
const result = groundCodeBlock(
  {
    code: [
      "import { estimateTokens } from './ghost-util.ts'",
      "import { thing } from 'leftpad'",
      'const total = estimateTokenz(read(input))',
    ].join('\n'),
    path: 'src/app.ts',
  },
  port
)
console.log('[grounding]', {
  language: result.language,
  skipped: result.skipped,
  checked: result.checked,
  elapsedMs: result.elapsedMs,
})
for (const a of result.annotations) {
  console.log(
    '[annotation]',
    a.kind,
    'L' + a.line,
    a.text,
    '(' + a.confidence + ')',
    a.message,
    a.suggestion ? '→ ' + a.suggestion : ''
  )
}

// 4. Declared dependencies from the four root manifests.
console.log(
  '[package.json]',
  parseManifestDependencies(
    'package.json',
    JSON.stringify({
      name: 'demo',
      dependencies: { leftpad: '^1' },
      devDependencies: { vitest: '^3' },
    })
  )
)
console.log(
  '[Cargo.toml]',
  parseManifestDependencies('Cargo.toml', '[dependencies]\ntokio = "1"\nserde = { version = "1" }')
)
console.log(
  '[go.mod]',
  parseManifestDependencies(
    'go.mod',
    'module demo.local/x\n\nrequire (\n\tgithub.com/pkg/errors v0.9.1\n)'
  )
)
console.log(
  '[pyproject]',
  parseManifestDependencies(
    'pyproject.toml',
    '[project]\ndependencies = ["requests>=2.0", "Beautiful_Soup4"]'
  )
)
