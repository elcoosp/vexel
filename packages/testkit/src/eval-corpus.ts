/**
 * eval-corpus — the M139 golden dataset bindings (testkit is the fixtures
 * home per ROADMAP §3: "packages/testkit … fixtures/canary/perf lab").
 *
 *   M139 (milestones/M139.md): "Golden datasets per feature with licensing
 *   review." / "Runner with deterministic seeds and metric reports."
 *
 * The harness contract lives in core (`packages/core/src/eval-harness.ts`:
 * the catalog, the gates, the determinism check, the pins, the upgrade
 * workflow). THIS module binds the four M139-dependency features to their
 * REAL eval runners — no re-implementation, the same corpora the unit
 * suites and benches replay:
 *
 * - autolabel (M110): the human-rated title sample through
 *   `runAutoLabelEval` (extension/thread-autolabel.ts) — the subjective
 *   eval whose goldens were rated by hand.
 * - pii (M115): the labeled rule corpus (`PII_EVAL_SAMPLES`, the
 *   extension's own fixture module) through `runPiiEval`.
 * - grounding (M117): the seeded hallucination corpus below through
 *   `groundCodeBlock` over the in-memory index (detection ≥ 90%,
 *   false positives ≤ 10% — the M117 acceptance, now a release gate).
 * - security-lint (M120): the vulnerable/safe corpus through
 *   `runSecurityLintEval` (detection ≥ 85%, false positives ≤ 15%).
 *
 * Every dataset carries its licensing meta (repo-internal, MIT — the
 * whole repo ships MIT) and the review stamp; the harness refuses to gate
 * an unreviewed dataset (fail-closed licensing).
 *
 * Determinism: every adapter is a pure function of its corpus (the seed
 * parameter is part of the harness contract and is currently unused by
 * these corpus evals — a seed-dependent eval would be rejected by the
 * harness's repetition check the moment one lands).
 *
 * Pure logic only: no `node:` imports, no DOM.
 */
import { groundCodeBlock, type GroundingIndexPort } from '../../core/src/answer-grounding.ts'
import { SECURITY_LINT_EVAL_CORPUS, runSecurityLintEval } from '../../core/src/security-lint.ts'
import {
  runAutoLabelEval,
  heuristicThreadTitle,
  type AutoLabelEvalCase,
} from '../../extension/src/features/thread-autolabel.ts'
import { runPiiEval } from '../../extension/src/features/pii-redact.ts'
import { PII_EVAL_SAMPLES } from '../../extension/test/unit/pii-eval-corpus.ts'
import type { ExportTurn } from '../../core/src/export.ts'
import type { EvalAdapter, GoldenDatasetMeta } from '../../core/src/eval-harness.ts'

// ---------------------------------------------------------------------------
// autolabel (M110) — the human-rated title sample
// ---------------------------------------------------------------------------

function turn(id: string, prompt: string | null, text: string): ExportTurn {
  return { id, prompt, blocks: [{ kind: 'text', text }], attachments: [] }
}

/** The human-rated sample (the M110 scope: "Quality eval with human-rated
 * sample") — captured-style threads whose acceptable titles were rated by
 * hand. The heuristic engine must land in the acceptable set (or a
 * near-duplicate by token overlap) for ≥ 85% of the sample. */
export const AUTO_LABEL_RATED_SAMPLE: readonly AutoLabelEvalCase[] = [
  {
    id: 'case-1',
    turns: [
      turn('t0', 'How do I tune the Postgres planner for jsonb queries?', 'Use GIN indexes.'),
    ],
    acceptable: ['Postgres planner tuning for jsonb queries', 'Tuning the Postgres jsonb planner'],
  },
  {
    id: 'case-2',
    turns: [
      turn('t0', 'Chrome extension service worker keeps dying', 'Use alarms instead of timers.'),
    ],
    acceptable: ['Chrome extension service worker lifecycle', 'Fixing a dying service worker'],
  },
  {
    id: 'case-3',
    turns: [turn('t0', 'Why is my TypeScript generic inference failing?', 'Variance hints.')],
    acceptable: ['TypeScript generic inference failure', 'Debugging generic inference'],
  },
  {
    id: 'case-4',
    turns: [turn('t0', 'Best way to diff two JSON trees in Python', 'Deep compare.')],
    acceptable: ['Diffing JSON trees in Python', 'JSON tree diff in Python'],
  },
  {
    id: 'case-5',
    turns: [turn('t0', 'Git rebase vs merge for feature branches', 'Explain the tradeoffs.')],
    acceptable: ['Git rebase vs merge for feature branches', 'Rebase or merge feature branches'],
  },
  {
    id: 'case-6',
    turns: [turn('t0', 'CSS grid areas not aligning on Safari', 'Check the implicit tracks.')],
    acceptable: ['CSS grid alignment on Safari', 'Safari CSS grid alignment'],
  },
  {
    id: 'case-7',
    turns: [turn('t0', 'How to stream OpenAI responses into a textarea', 'ReadableStream.')],
    acceptable: ['Streaming responses into a textarea', 'Stream AI responses to a textarea'],
  },
  {
    id: 'case-8',
    turns: [turn('t0', 'Vite build leaks env vars into the bundle', 'import.meta.env.')],
    acceptable: ['Vite env var leak in builds', 'Stopping Vite env leaks'],
  },
  {
    id: 'case-9',
    turns: [turn('t0', 'Rust borrow checker rejects my linked list', 'Rc<RefCell<T>>.')],
    acceptable: ['Rust linked list borrow checker fix', 'Fixing a Rust borrow checker refusal'],
  },
  {
    id: 'case-10',
    turns: [turn('t0', 'Playwright test flaky on file downloads', 'waitForEvent.')],
    acceptable: ['Stabilizing Playwright download tests', 'Playwright flaky download test fix'],
  },
  {
    id: 'case-11',
    turns: [turn('t0', 'VS Code extension host crashes on activate', 'activationEvents.')],
    acceptable: ['VS Code extension host activation crash', 'Fixing an extension host crash'],
  },
  {
    id: 'case-12',
    turns: [turn('t0', 'Docker layer caching ignored for pip installs', '--mount=type=cache.')],
    acceptable: ['Docker pip layer caching fix', 'Caching pip installs in Docker'],
  },
]

// ---------------------------------------------------------------------------
// grounding (M117) — the seeded hallucination corpus
// ---------------------------------------------------------------------------

/** The workspace slice the in-memory index serves (the M117 test's seam). */
const WORKSPACE_FILES = [
  'src/app.ts',
  'src/main.py',
  'lib.rs',
  'cmd/server/main.go',
  'src/tokens/estimator.ts',
  'src/panel.ts',
]
const WORKSPACE_SYMBOLS = [
  'estimateTokens',
  'planContext',
  'renderPanel',
  'TcpListener',
  'Serialize',
  'Trainer',
  'BeautifulSoup',
  'client',
  'loadConfig',
  'Path',
]
const WORKSPACE_DEPS = [
  '@vexel/core',
  'vitest',
  'tokio',
  'serde',
  'github.com/vexel/api',
  'requests',
]

export function groundingPort(): GroundingIndexPort {
  const files = new Set(WORKSPACE_FILES)
  const symbols = new Set(WORKSPACE_SYMBOLS)
  return {
    hasPath: (relPath) => (files.has(relPath) ? true : files.size >= 0 ? false : null),
    hasSymbol: (name) => (symbols.has(name) ? true : false),
    knownDependencies: () => WORKSPACE_DEPS,
    knownSymbols: () => WORKSPACE_SYMBOLS,
  }
}

interface GroundingCase {
  path: string
  code: string
  /** Defined = the seeded hallucination this dirty block MUST flag. */
  seeded?: string
}

/** Clean blocks (must stay silent) + dirty blocks (one seeded
 * hallucination each — the M117 labeled eval shape). */
export const GROUNDING_EVAL_BLOCKS: readonly GroundingCase[] = [
  {
    path: 'src/app.ts',
    code: "import { estimateTokens } from './tokens/estimator.ts'\nimport { planContext } from '@vexel/core'\nconst budget = estimateTokens('x')\nrenderPanel(budget)",
  },
  {
    path: 'src/main.py',
    code: 'import requests\nfrom pathlib import Path\n\ndef main():\n    data = requests.get("https://example.local")\n    return Path(data.text)',
  },
  {
    path: 'lib.rs',
    code: 'use tokio::net::TcpListener;\nuse serde::Serialize;\n\npub fn main() {\n    let _ = TcpListener::bind("127.0.0.1:0");\n}',
  },
  {
    path: 'cmd/server/main.go',
    code: 'import (\n\t"fmt"\n\t"github.com/vexel/api/client"\n)\n\nfunc main() {\n\tclient.Run()\n\tfmt.Println("ok")\n}',
  },
  {
    path: 'src/app.ts',
    code: "import { ghost } from './ghost-util.ts'",
    seeded: './ghost-util.ts',
  },
  {
    path: 'src/app.ts',
    code: "import { thing } from 'left-pad-xyz'\nconst t = thing()",
    seeded: 'left-pad-xyz',
  },
  { path: 'src/app.ts', code: 'const total = estimateTokenz(input)', seeded: 'estimateTokenz' },
  {
    path: 'src/app.ts',
    code: "const raw = readWorkspace('src/missing/file.ts')",
    seeded: 'src/missing/file.ts',
  },
  {
    path: 'src/main.py',
    code: 'import BeautifulSoup4\nx = BeautifulSoup4.BeautifulSoup()',
    seeded: 'BeautifulSoup4',
  },
  { path: 'src/main.py', code: 'from rl_lib import Trainer\nTrainer().run()', seeded: 'rl_lib' },
  { path: 'lib.rs', code: 'use imaginary_crate::Thing;\nfn main() {}', seeded: 'imaginary_crate' },
  {
    path: 'lib.rs',
    code: 'fn main() {\n    let reader = make_fake_reader();\n}',
    seeded: 'make_fake_reader',
  },
  {
    path: 'cmd/server/main.go',
    code: 'import (\n\t"github.com/other/ghost-pkg"\n)\n\nfunc main() {}',
    seeded: 'github.com/other/ghost-pkg',
  },
  {
    path: 'cmd/server/main.go',
    code: 'cfg := loadConfig("configs/missing.toml")',
    seeded: 'configs/missing.toml',
  },
]

function runGroundingEval(): { detectionRate: number; falsePositiveRate: number } {
  let seeded = 0
  let detected = 0
  let falsePositives = 0
  let clean = 0
  const port = groundingPort()
  for (const block of GROUNDING_EVAL_BLOCKS) {
    const result = groundCodeBlock({ path: block.path, code: block.code }, port)
    if (block.seeded === undefined) {
      clean += 1
      falsePositives += result.annotations.length
      continue
    }
    seeded += 1
    const seededRef = block.seeded
    if (result.annotations.some((a) => a.text === seededRef || a.text.includes(seededRef))) {
      detected += 1
    }
  }
  return {
    detectionRate: seeded === 0 ? 1 : detected / seeded,
    falsePositiveRate: clean === 0 ? 0 : falsePositives / clean,
  }
}

// ---------------------------------------------------------------------------
// The adapters + the golden dataset registry
// ---------------------------------------------------------------------------

export const EVAL_ADAPTERS: readonly EvalAdapter[] = [
  {
    evalId: 'autolabel/titles',
    run() {
      const report = runAutoLabelEval(AUTO_LABEL_RATED_SAMPLE, { generate: heuristicThreadTitle })
      return { acceptableRatio: report.ratio }
    },
  },
  {
    evalId: 'pii/recall-precision',
    run() {
      const result = runPiiEval(PII_EVAL_SAMPLES)
      return { recall: result.recall, precision: result.precision }
    },
  },
  {
    evalId: 'grounding/hallucinations',
    run() {
      return runGroundingEval()
    },
  },
  {
    evalId: 'security-lint/corpus',
    run() {
      const report = runSecurityLintEval(SECURITY_LINT_EVAL_CORPUS)
      return { detectionRate: report.detectionRate, falsePositiveRate: report.falsePositiveRate }
    },
  },
]

/** The golden dataset registry — licensing reviewed, cases counted, the
 * source module named (the harness refuses to gate without these). */
export const GOLDEN_DATASETS: readonly GoldenDatasetMeta[] = [
  {
    evalId: 'autolabel/titles',
    feature: 'autolabel',
    license: 'MIT (repo-internal, human-rated title sample — rated by hand for M110)',
    reviewed: true,
    cases: AUTO_LABEL_RATED_SAMPLE.length,
    source: 'packages/testkit/src/eval-corpus.ts',
  },
  {
    evalId: 'pii/recall-precision',
    feature: 'pii',
    license: 'MIT (repo-internal, synthetic labeled samples + negative corpus)',
    reviewed: true,
    cases: PII_EVAL_SAMPLES.length,
    source: 'packages/extension/test/unit/pii-eval-corpus.ts',
  },
  {
    evalId: 'grounding/hallucinations',
    feature: 'grounding',
    license: 'MIT (repo-internal, seeded hallucination blocks + clean blocks)',
    reviewed: true,
    cases: GROUNDING_EVAL_BLOCKS.length,
    source: 'packages/testkit/src/eval-corpus.ts',
  },
  {
    evalId: 'security-lint/corpus',
    feature: 'security-lint',
    license: 'MIT (repo-internal, vulnerable/safe code sample corpus)',
    reviewed: true,
    cases: SECURITY_LINT_EVAL_CORPUS.length,
    source: 'packages/core/src/security-lint.ts',
  },
]
