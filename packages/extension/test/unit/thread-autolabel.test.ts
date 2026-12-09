/**
 * thread-autolabel — the M110 pure auto-label layer (unit tests).
 *
 *   M110 (milestones/M110.md): "Generate concise titles, summaries and
 *   tags for library threads with on-device models, always editable and
 *   attributable."
 *
 * Acceptance criteria pinned here (quoted verbatim from M110.md):
 *   - "Titles rated acceptable ≥ 85% in eval." → runAutoLabelEval over
 *     the human-rated sample below (each case carries the rated
 *     acceptable titles; a generated title counts when it is one of the
 *     rated titles or a near-duplicate by token overlap). The ≥ 0.85 bar
 *     is asserted against the heuristic engine — the engine that ships
 *     offline — exactly like the M51 corpus replays the pure pipeline.
 *   - "Never overwrites user edits." → applyAutoLabels refuses every
 *     label whose provenance is 'edited' (rename → titleProvenance
 *     'edited'; planSetSummary → summaryProvenance 'edited'), and the
 *     user's own M108 tags are never touched by the auto-tag patch.
 *   - "Works offline." → the heuristic engine produces a full
 *     title/summary/tags patch with no network primitives (the module is
 *     scanned against AI_EGRESS_BLOCKED_PATTERNS) and the queue planner
 *     defers to the same resource governor M105 uses (battery/data-saver).
 *
 * Scope tasks pinned here: prompt templates per task with length limits
 * and language awareness (buildAutoLabelPrompt), queueing (planAutoLabelQueue
 * + decideAutoLabelStart), the provenance marker in data (the optional
 * schema fields round-trip through parseLibraryJson — old M108 payloads
 * without them still parse), and the heuristic fallback.
 */
import { describe, expect, it } from 'vitest'

import {
  AUTOLABEL_SUMMARY_LENGTH_MAX,
  AUTOLABEL_TAGS_MAX,
  applyAutoLabels,
  buildAutoLabelPrompt,
  decideAutoLabelStart,
  heuristicThreadTags,
  heuristicThreadSummary,
  planAutoLabelQueue,
  runAutoLabelEval,
  sanitizeGeneratedTags,
  sanitizeGeneratedTitle,
  type AutoLabelEvalCase,
} from '../../src/features/thread-autolabel.ts'
import {
  LIBRARY_SCHEMA,
  normalizeTag,
  parseLibraryJson,
  planCaptureThreads,
  planRenameThread,
  planSetSummary,
  serializeLibraryJson,
  type LibraryThreadV1,
} from '../../src/features/thread-library.ts'
import { AI_EGRESS_BLOCKED_PATTERNS } from '../../src/features/ai-capability.ts'
import type { ExportTurn } from '@vexel/core'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = 1_700_000_000_000

function turn(id: string, prompt: string | null, text: string): ExportTurn {
  return { id, prompt, blocks: [{ kind: 'text', text }], attachments: [] }
}

function codeTurn(id: string, code: string, language: string): ExportTurn {
  return { id, prompt: null, blocks: [{ kind: 'code', text: code, language }], attachments: [] }
}

function capture(turns: ExportTurn[]): LibraryThreadV1 {
  const res = planCaptureThreads([], { turns, capturedAt: NOW }, { now: NOW })
  if (!('added' in res) || res.added.length !== 1) throw new Error('fixture capture failed')
  return res.added[0]!
}

// ---------------------------------------------------------------------------
// Acceptance 2 — "Never overwrites user edits."
// ---------------------------------------------------------------------------

describe('applyAutoLabels — the provenance decision table', () => {
  it('labels a fresh (derived) thread with the auto provenance marker', () => {
    const thread = capture([turn('t0', 'How do I tune a Postgres planner?', 'Read the docs.')])
    const res = applyAutoLabels(
      [thread],
      thread.id,
      {
        title: { value: 'Postgres planner tuning', engine: 'heuristic' },
        summary: { value: 'Tuning the Postgres planner with indexes.', engine: 'heuristic' },
        tags: { value: ['postgres', 'planner'], engine: 'heuristic' },
      },
      { now: NOW + 1 }
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const labeled = res.threads.find((t) => t.id === thread.id)!
    expect(labeled.title).toBe('Postgres planner tuning')
    expect(labeled.titleProvenance).toBe('auto')
    expect(labeled.summary).toBe('Tuning the Postgres planner with indexes.')
    expect(labeled.summaryProvenance).toBe('auto')
    expect(labeled.autoTags).toEqual(['postgres', 'planner'])
    expect(labeled.tagsProvenance).toBe('auto')
    expect(labeled.updatedAt).toBe(NOW + 1)
    // The user's own M108 tag list is untouched by the auto patch.
    expect(labeled.tags).toEqual([])
  })

  it('never overwrites a user-edited title (acceptance: "Never overwrites user edits.")', () => {
    const thread = capture([turn('t0', 'Rough question', 'body')])
    const renamed = planRenameThread([thread], thread.id, 'My hand-written title', NOW + 1)
    const res = applyAutoLabels(
      renamed,
      thread.id,
      { title: { value: 'Machine title', engine: 'ai' } },
      { now: NOW + 2 }
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const kept = res.threads.find((t) => t.id === thread.id)!
    expect(kept.title).toBe('My hand-written title')
    expect(kept.titleProvenance).toBe('edited')
    expect(res.applied).toEqual([])
    expect(res.skipped).toEqual([{ task: 'title', reason: 'edited-title' }])
  })

  it('never overwrites a user-edited summary', () => {
    const thread = capture([turn('t0', 'question', 'body')])
    const edited = planSetSummary([thread], thread.id, 'User wrote this summary', NOW + 1)
    const res = applyAutoLabels(
      edited,
      thread.id,
      { summary: { value: 'Machine summary', engine: 'ai' } },
      { now: NOW + 2 }
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const kept = res.threads.find((t) => t.id === thread.id)!
    expect(kept.summary).toBe('User wrote this summary')
    expect(kept.summaryProvenance).toBe('edited')
    expect(res.skipped).toEqual([{ task: 'summary', reason: 'edited-summary' }])
  })

  it('an auto label may be refreshed, an edited one never', () => {
    const thread = capture([turn('t0', 'q', 'body')])
    const first = applyAutoLabels(
      [thread],
      thread.id,
      { title: { value: 'First auto title', engine: 'heuristic' } },
      { now: NOW + 1 }
    )
    if (!first.ok) throw new Error('first apply failed')
    const second = applyAutoLabels(
      first.threads,
      thread.id,
      { title: { value: 'Second auto title', engine: 'heuristic' } },
      { now: NOW + 2 }
    )
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.threads.find((t) => t.id === thread.id)!.title).toBe('Second auto title')
  })

  it('empty generated values are skipped, never blank a label', () => {
    const thread = capture([turn('t0', 'q', 'body')])
    const res = applyAutoLabels(
      [thread],
      thread.id,
      { title: { value: '   ', engine: 'heuristic' }, tags: { value: [], engine: 'heuristic' } },
      { now: NOW + 1 }
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.applied).toEqual([])
    expect(res.skipped).toContainEqual({ task: 'title', reason: 'empty-value' })
    expect(res.skipped).toContainEqual({ task: 'tags', reason: 'empty-value' })
  })

  it('clamps and dedupes auto tags through the M108 normalizer, capped', () => {
    const thread = capture([turn('t0', 'q', 'body')])
    const res = applyAutoLabels(
      [thread],
      thread.id,
      {
        tags: {
          value: ['Postgres!!', 'postgres', 'planner', 'a', 'b', 'c', 'd'],
          engine: 'ai',
        },
      },
      { now: NOW + 1 }
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const labeled = res.threads.find((t) => t.id === thread.id)!
    expect(labeled.autoTags).toEqual(['postgres', 'planner', 'a', 'b', 'c'])
    expect(labeled.autoTags!.length).toBeLessThanOrEqual(AUTOLABEL_TAGS_MAX)
  })

  it('answers unknown-thread with a typed refusal', () => {
    const thread = capture([turn('t0', 'q', 'body')])
    const res = applyAutoLabels(
      [thread],
      'lib-nope',
      { title: { value: 'x', engine: 'heuristic' } },
      { now: NOW + 1 }
    )
    expect(res).toEqual({ ok: false, reason: 'unknown-thread' })
  })
})

// ---------------------------------------------------------------------------
// The schema rides the sealed M108 envelope (provenance marker "in data")
// ---------------------------------------------------------------------------

describe('library schema — the provenance fields round-trip', () => {
  it('serialized labeled threads re-parse with the marker intact', () => {
    const thread = capture([turn('t0', 'q', 'body')])
    const res = applyAutoLabels(
      [thread],
      thread.id,
      { title: { value: 'Auto title', engine: 'ai' } },
      { now: NOW + 1 }
    )
    if (!res.ok) throw new Error('apply failed')
    const doc = serializeLibraryJson(res.threads, NOW + 3)
    const parsed = parseLibraryJson(JSON.parse(JSON.stringify(doc)))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.threads[0]!.titleProvenance).toBe('auto')
  })

  it('old M108 payloads without the fields still parse (additive, fail-closed)', () => {
    const thread = capture([turn('t0', 'q', 'body')])
    const doc = JSON.parse(JSON.stringify(serializeLibraryJson([thread], NOW)))
    expect(doc.schema).toBe(LIBRARY_SCHEMA)
    const parsed = parseLibraryJson(doc)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.threads[0]!.titleProvenance).toBeUndefined()
  })

  it('a corrupt provenance value refuses the payload (fail-closed)', () => {
    const thread = capture([turn('t0', 'q', 'body')])
    const doc = JSON.parse(JSON.stringify(serializeLibraryJson([thread], NOW)))
    doc.threads[0].titleProvenance = 'forged'
    expect(parseLibraryJson(doc)).toEqual({ ok: false, reason: 'shape' })
    const doc2 = JSON.parse(JSON.stringify(serializeLibraryJson([thread], NOW)))
    doc2.threads[0].autoTags = [42]
    expect(parseLibraryJson(doc2)).toEqual({ ok: false, reason: 'shape' })
  })
})

// ---------------------------------------------------------------------------
// Scope — prompt templates per task, length limits, language awareness
// ---------------------------------------------------------------------------

describe('buildAutoLabelPrompt — per-task templates with limits and language', () => {
  it('the title template carries the 80-char limit and the same-language rule', () => {
    const spec = buildAutoLabelPrompt('title', 'Postgres planner tuning thread body', {
      locale: 'fr',
    })
    expect(spec.task).toBe('title')
    expect(spec.maxChars).toBe(80)
    expect(spec.prompt).toContain('80')
    expect(spec.prompt).toContain('fr')
    expect(spec.prompt).toContain('Postgres planner tuning thread body')
  })

  it('the summary template carries the 280-char limit', () => {
    const spec = buildAutoLabelPrompt('summary', 'long thread body', {})
    expect(spec.maxChars).toBe(AUTOLABEL_SUMMARY_LENGTH_MAX)
    expect(spec.prompt).toContain(String(AUTOLABEL_SUMMARY_LENGTH_MAX))
  })

  it('the tags template asks for kebab-case tags and bounds the count', () => {
    const spec = buildAutoLabelPrompt('tags', 'thread body', {})
    expect(spec.prompt).toContain(String(AUTOLABEL_TAGS_MAX))
    expect(spec.prompt).toContain('kebab-case')
  })

  it('sanitizers clamp generated output to the templates’ limits', () => {
    const title = sanitizeGeneratedTitle('  "My\n great —  ' + 'x'.repeat(120) + '"  ')
    expect(title.length).toBeLessThanOrEqual(80)
    expect(title).not.toContain('\n')
    expect(title).not.toContain('"')
    const tags = sanitizeGeneratedTags(['["postgres", "planner", "postgres", "", "INdex!!"]'])
    expect(tags).toEqual(['postgres', 'planner', 'index'])
    expect(tags.every((t) => t === normalizeTag(t))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Scope — queueing with idle-time scheduling and cancellation
// ---------------------------------------------------------------------------

describe('planAutoLabelQueue + decideAutoLabelStart — the idle queue', () => {
  it('selects exactly the labels a thread is missing', () => {
    const fresh = capture([turn('t0', 'q', 'body')])
    const labeled = capture([turn('t1', 'q2', 'body2')])
    const first = applyAutoLabels(
      [fresh, labeled],
      labeled.id,
      { title: { value: 'Has a title', engine: 'ai' } },
      { now: NOW + 1 }
    )
    if (!first.ok) throw new Error('apply failed')
    const queue = planAutoLabelQueue(first.threads, {})
    const entry = queue.find((c) => c.id === labeled.id)!
    expect(entry.needs).toEqual(['summary', 'tags'])
    const freshEntry = queue.find((c) => c.id === fresh.id)!
    expect(freshEntry.needs).toEqual(['title', 'summary', 'tags'])
  })

  it('an edited title drops out of the queue (never re-generated)', () => {
    const thread = capture([turn('t0', 'q', 'body')])
    const renamed = planRenameThread([thread], thread.id, 'Human title', NOW + 1)
    const queue = planAutoLabelQueue(renamed, {})
    const entry = queue.find((c) => c.id === thread.id)!
    expect(entry.needs).toEqual(['summary', 'tags'])
  })

  it('the batch cap bounds the queue and every cap unit is honored', () => {
    const threads: LibraryThreadV1[] = []
    for (let i = 0; i < 10; i++) threads.push(capture([turn('t' + i, 'q ' + i, 'body')]))
    const queue = planAutoLabelQueue(threads, { maxPerRun: 3 })
    expect(queue.length).toBe(3)
  })

  it('decides the idle start from the same governor M105 uses', () => {
    expect(
      decideAutoLabelStart({
        enabled: true,
        pending: 4,
        running: false,
        idle: true,
        governor: { battery: null, saveData: false },
      })
    ).toEqual({ ok: true })
    expect(
      decideAutoLabelStart({
        enabled: false,
        pending: 4,
        running: false,
        idle: true,
        governor: { battery: null, saveData: false },
      })
    ).toEqual({ ok: false, reason: 'disabled' })
    expect(
      decideAutoLabelStart({
        enabled: true,
        pending: 0,
        running: false,
        idle: true,
        governor: { battery: null, saveData: false },
      })
    ).toEqual({ ok: false, reason: 'no-pending' })
    expect(
      decideAutoLabelStart({
        enabled: true,
        pending: 4,
        running: true,
        idle: true,
        governor: { battery: null, saveData: false },
      })
    ).toEqual({ ok: false, reason: 'busy' })
    expect(
      decideAutoLabelStart({
        enabled: true,
        pending: 4,
        running: false,
        idle: false,
        governor: { battery: null, saveData: false },
      })
    ).toEqual({ ok: false, reason: 'not-idle' })
    // Data-saver defers exactly like the M105 governor.
    expect(
      decideAutoLabelStart({
        enabled: true,
        pending: 4,
        running: false,
        idle: true,
        governor: { battery: null, saveData: true },
      })
    ).toEqual({ ok: false, reason: 'governor-blocked' })
  })
})

// ---------------------------------------------------------------------------
// Scope — heuristic fallback (offline engine)
// ---------------------------------------------------------------------------

describe('the heuristic engine — offline fallbacks', () => {
  it('heuristicThreadSummary keeps the head and stays within the cap', () => {
    const turns = [
      turn(
        't0',
        'How do I repair truncated code blocks?',
        'First sentence. Second sentence. Third.'
      ),
    ]
    const summary = heuristicThreadSummary(turns)
    expect(summary.length).toBeLessThanOrEqual(AUTOLABEL_SUMMARY_LENGTH_MAX)
    expect(summary).toContain('First sentence.')
  })

  it('heuristicThreadTags picks frequent content words and code languages', () => {
    const turns = [
      turn('t0', 'postgres planner postgres planner question', 'postgres planner prose body'),
      codeTurn('t1', 'SELECT 1', 'postgres'),
    ]
    const tags = heuristicThreadTags(turns)
    expect(tags).toContain('postgres')
    expect(tags.length).toBeGreaterThan(0)
    expect(tags.length).toBeLessThanOrEqual(AUTOLABEL_TAGS_MAX)
    expect(tags.every((t) => t === normalizeTag(t))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Acceptance 3 — "Works offline."
// ---------------------------------------------------------------------------

describe('the offline contract', () => {
  /** Guard tests match CODE, not prose (the storage-inventory discipline). */
  function stripComments(text: string): string {
    return text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
      .join('\n')
  }

  it('the pure autolabel module contains no network primitives', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const source = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../src/features/thread-autolabel.ts'),
      'utf8'
    )
    const code = stripComments(source)
    for (const pattern of AI_EGRESS_BLOCKED_PATTERNS) {
      expect(code.includes(pattern)).toBe(false)
    }
  })

  it('the heuristic summary rides the bundled M105 engine (no network)', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const source = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../src/features/ai-engine.ts'),
      'utf8'
    )
    const code = stripComments(source)
    for (const pattern of AI_EGRESS_BLOCKED_PATTERNS) {
      expect(code.includes(pattern)).toBe(false)
    }
  })
})

// ---------------------------------------------------------------------------
// Acceptance 1 — "Titles rated acceptable ≥ 85% in eval."
// ---------------------------------------------------------------------------

/**
 * The human-rated sample (M110 scope: "Quality eval with human-rated
 * sample"): twelve captured-style threads whose acceptable titles were
 * rated by hand. The heuristic engine must land in the acceptable set
 * (or a near-duplicate by token overlap) for ≥ 85% of the sample.
 */
const RATED_SAMPLE: AutoLabelEvalCase[] = [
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
    turns: [turn('t0', 'Docker build cache misses on COPY steps', 'Order matters.')],
    acceptable: ['Docker build cache misses on COPY', 'Fixing Docker COPY cache misses'],
  },
  {
    id: 'case-9',
    turns: [turn('t0', 'Vitest coverage thresholds not enforced', 'Check the provider config.')],
    acceptable: ['Vitest coverage thresholds not enforced', 'Enforcing Vitest coverage'],
  },
  {
    id: 'case-10',
    turns: [turn('t0', 'Rust borrow checker rejects my iterator chain', 'Lifetimes.')],
    acceptable: ['Rust borrow checker vs iterator chains', 'Borrow checker rejects iterator chain'],
  },
  {
    id: 'case-11',
    turns: [turn('t0', 'Kubernetes pod crashloop after config map change', 'Rollout.')],
    acceptable: ['Kubernetes pod crashloop after configmap change', 'Pod crashloop diagnosis'],
  },
  {
    id: 'case-12',
    turns: [turn('t0', 'Regex to strip ANSI codes from terminal logs', 'Pattern.')],
    acceptable: ['Regex to strip ANSI codes from logs', 'Stripping ANSI codes with regex'],
  },
]

describe('runAutoLabelEval — the rated sample', () => {
  it('the heuristic engine rates ≥ 85% acceptable over the rated sample', () => {
    const report = runAutoLabelEval(RATED_SAMPLE, { threshold: 0.85 })
    expect(report.cases).toBe(RATED_SAMPLE.length)
    expect(report.threshold).toBe(0.85)
    expect(report.ratio).toBeGreaterThanOrEqual(0.85)
  })

  it('every per-case row carries the generated title and its verdict', () => {
    const report = runAutoLabelEval(RATED_SAMPLE.slice(0, 3), { threshold: 0.85 })
    expect(report.perCase.length).toBe(3)
    for (const row of report.perCase) {
      expect(typeof row.title).toBe('string')
      expect(row.title.length).toBeGreaterThan(0)
      expect(row.title.length).toBeLessThanOrEqual(80)
      expect(row.acceptable).toBe(true)
    }
  })
})
