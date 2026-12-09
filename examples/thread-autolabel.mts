/**
 * M110 example — the thread auto-label engine without a browser.
 *
 * Drives the pure tables the background route and the library panel share:
 * the per-task prompt templates with length limits and language awareness,
 * the sanitizers clamping the model's reply, the heuristic engine (the
 * offline fallback that works with zero network), the queue planner with
 * the idle-start decision (the M105 governor), the provenance apply table
 * ("Never overwrites user edits." — M110 acceptance criterion 2), and the
 * quality eval over the human-rated sample ("Titles rated acceptable
 * ≥ 85% in eval." — acceptance criterion 1).
 *
 * A real deployment runs the AI tier through the M105 `ai.run` seam in the
 * background service worker on chrome.idle edges; this example runs the
 * identical pure path offline (aiEnabled: false), which is exactly what
 * ships on a browser with no built-in model.
 *
 * Run: node examples/thread-autolabel.mts
 */
import {
  applyAutoLabels,
  autoLabelThreadText,
  buildAutoLabelPrompt,
  decideAutoLabelStart,
  heuristicThreadSummary,
  heuristicThreadTags,
  heuristicThreadTitle,
  planAutoLabelQueue,
  runAutoLabelEval,
  sanitizeGeneratedTags,
  sanitizeGeneratedTitle,
  type AutoLabelEvalCase,
} from '../packages/extension/src/features/thread-autolabel.ts'
import {
  planCaptureThreads,
  planRenameThread,
} from '../packages/extension/src/features/thread-library.ts'
import type { ExportTurn } from '@vexel/core'

const NOW = 1_700_000_000_000

const TURNS: ExportTurn[] = [
  {
    id: 'turn-0',
    prompt: 'How do I tune the Postgres planner for jsonb queries?',
    blocks: [
      { kind: 'text', text: 'Use GIN indexes and partial indexes. Watch the planner estimates.' },
      {
        kind: 'code',
        text: 'CREATE INDEX ON threads USING GIN (meta jsonb_path_ops);',
        language: 'postgres',
      },
    ],
    attachments: [],
  },
]

// 1. Capture produces a derived-state thread (the M108 heuristic title).
const captured = planCaptureThreads([], { turns: TURNS, capturedAt: NOW }, { now: NOW })
if (!('added' in captured) || captured.added.length !== 1) throw new Error('capture failed')
let threads = [captured.added[0]!]
console.log('captured title (derived):', threads[0]!.title)
console.log('provenance:', threads[0]!.titleProvenance ?? 'derived (absent)')

// 2. The prompt templates: per-task length limits and language awareness.
const text = autoLabelThreadText(TURNS)
for (const task of ['title', 'summary', 'tags'] as const) {
  const spec = buildAutoLabelPrompt(task, text, { locale: 'fr' })
  console.log(`\n${task} template (maxChars ${spec.maxChars}):\n` + spec.prompt.split('\n')[0])
}

// 3. The sanitizers clamp whatever the model replies.
console.log('\nsanitized AI title:', sanitizeGeneratedTitle('  "Postgres\n planner —  tuning…  "'))
console.log(
  'sanitized AI tags:',
  sanitizeGeneratedTags(['["Postgres!!", "planner", "postgres", "", "GIN index"]'])
)

// 4. The heuristic engine — the offline fallback ("Works offline.").
const heuristic = {
  title: heuristicThreadTitle(TURNS),
  summary: heuristicThreadSummary(TURNS),
  tags: heuristicThreadTags(TURNS),
}
console.log('\nheuristic labels:', heuristic)

// 5. The queue planner + the idle-start decision (the M105 governor).
const queue = planAutoLabelQueue(threads, {})
console.log('\nqueue:', queue)
console.log(
  'idle start (idle, governor ok):',
  decideAutoLabelStart({
    enabled: true,
    pending: queue.length,
    running: false,
    idle: true,
    governor: { battery: { level: 0.9, charging: true }, saveData: false },
  })
)
console.log(
  'idle start (data-saver):',
  decideAutoLabelStart({
    enabled: true,
    pending: queue.length,
    running: false,
    idle: true,
    governor: { battery: null, saveData: true },
  })
)

// 6. The apply table lands the labels with the auto provenance marker.
const applied = applyAutoLabels(
  threads,
  threads[0]!.id,
  {
    title: { value: 'AI generated title', engine: 'ai' },
    summary: { value: heuristic.summary, engine: 'heuristic' },
    tags: { value: heuristic.tags, engine: 'heuristic' },
  },
  { now: NOW + 1 }
)
if (!applied.ok) throw new Error('apply failed')
threads = applied.threads
console.log(
  '\napplied:',
  applied.applied,
  '— title now:',
  threads[0]!.title,
  `(${threads[0]!.titleProvenance})`
)

// 7. Acceptance 2: a user rename is sacred — the queue drops it and the
// apply table refuses every further machine title.
const renamed = planRenameThread(threads, threads[0]!.id, 'My hand-written title', NOW + 2)
const refused = applyAutoLabels(
  renamed,
  threads[0]!.id,
  { title: { value: 'Machine title', engine: 'ai' } },
  { now: NOW + 3 }
)
if (!refused.ok) throw new Error('refused check failed')
console.log(
  '\nafter rename:',
  refused.threads[0]!.title,
  `(${refused.threads[0]!.titleProvenance})`
)
console.log('machine patch verdict:', refused.applied, refused.skipped)
console.log('queue after rename:', planAutoLabelQueue(refused.threads, {}))

// 8. Acceptance 1: the rated-sample eval replays the heuristic engine.
const evalCases: AutoLabelEvalCase[] = [
  {
    id: 'case-1',
    turns: [
      {
        id: 't0',
        prompt: 'How do I tune the Postgres planner for jsonb queries?',
        blocks: [{ kind: 'text', text: 'Use GIN indexes.' }],
        attachments: [],
      },
    ],
    acceptable: ['Postgres planner tuning for jsonb queries', 'Tuning the Postgres jsonb planner'],
  },
  {
    id: 'case-2',
    turns: [
      {
        id: 't1',
        prompt: 'Chrome extension service worker keeps dying',
        blocks: [{ kind: 'text', text: 'Use alarms instead of timers.' }],
        attachments: [],
      },
    ],
    acceptable: ['Chrome extension service worker lifecycle', 'Fixing a dying service worker'],
  },
]
const report = runAutoLabelEval(evalCases, { threshold: 0.85 })
console.log('\neval over the rated sample:', {
  cases: report.cases,
  acceptable: report.acceptable,
  ratio: report.ratio,
  threshold: report.threshold,
})
for (const row of report.perCase)
  console.log(
    ' -',
    row.id,
    JSON.stringify(row.title),
    row.acceptable ? 'acceptable' : 'not acceptable'
  )
