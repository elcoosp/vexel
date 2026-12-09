/**
 * M137 (milestones/M137.md) — reading mode and answer actions.
 *
 *   "Offer one-click TL;DR, outline and extraction of TODOs/commands/links
 *    from long answers using on-device models with heuristics fallback."
 *
 * Acceptance criteria pinned here (quoted verbatim from the milestone):
 *   - "Actions work offline." → the whole pure layer runs on the thread
 *     model alone; the TL;DR decision table degrades to the bundled
 *     heuristic engine whenever the AI tier is off/absent — no network
 *     primitive anywhere (the egress rule of M105/M20).
 *   - "Extractors precise on fixtures." → extractReadingItems runs the
 *     labeled fixture corpus below and the eval gate refuses precision
 *     < 0.9 or ANY false positive on the negative corpus (the M51/M110
 *     accuracy-gate discipline); the first test of this file IS that gate.
 *   - "Summaries labeled as generated." → every TL;DR verdict carries
 *     generated: true plus the engine line (native model or bundled
 *     heuristic); the AI reply never lands raw (sanitizeTldrReply).
 *
 * Scope pinned here (quoted verbatim):
 *   - "Action bar per answer with local summarization." → planTldr is the
 *     per-answer decision table (ai gate → heuristic fallback → empty).
 *   - "Outline generation from headings/semantic." → buildReadingOutline
 *     over the M60 turn sources (headings, lists, code blocks) with jump
 *     coordinates — the risk mitigation's "source jump links".
 *   - "Extractors for TODOs, commands (display only), links." → the three
 *     kinds; commands carry displayOnly: true forever (Vexel never
 *     executes an extracted command — ROADMAP principle 2).
 *   - "Copy/insert results." → exportReadingMarkdown is the digest the
 *     card copies; planReadingAction is THE keyboard decision table.
 */
import { describe, expect, it } from 'vitest'

import type { ThreadTurnSource } from '../../src/features/thread-model.ts'
import {
  MAX_EXTRACTED_ITEMS,
  MAX_OUTLINE_ENTRIES,
  MAX_TLDR_SOURCE_CHARS,
  buildReadingOutline,
  buildTldrPrompt,
  collectTldrSource,
  exportReadingMarkdown,
  extractReadingItems,
  heuristicTldr,
  planReadingAction,
  planTldr,
  runReadingEval,
  sanitizeTldrReply,
} from '../../src/features/reading-mode.ts'

// ---------------------------------------------------------------------------
// Fixtures (the eval corpus AND the per-suite shapes)
// ---------------------------------------------------------------------------

/** A canonical long answer: prose, TODO list, shell block, links. */
const CANONICAL: ThreadTurnSource = {
  ordinal: 0,
  detached: false,
  prompt: 'How do I ship the migration?',
  blocks: [
    {
      kind: 'heading',
      text: 'Migration plan',
      level: 2,
    },
    {
      kind: 'text',
      text:
        'Ship the schema change first, then flip the feature flag. ' +
        'TODO: rotate the signing key before Friday. ' +
        'The flag lives in settings.migrations. See https://docs.example/migrations for the rollout order.',
    },
    {
      kind: 'list',
      text: '- [x] Snapshot the database\n- [ ] Run the backfill script\n- [ ] TODO: announce the window',
    },
    {
      kind: 'code',
      text: '# apply the schema change\nvexel migrate apply --plan rollout\n\nvexel migrate status',
      language: 'bash',
    },
    {
      kind: 'citation',
      text: 'Vexel migration guide',
      href: 'https://docs.example/guide',
    },
  ],
}

/** Prose that must NOT extract anything (the negative corpus). */
const NEGATIVE: ThreadTurnSource = {
  ordinal: 1,
  detached: false,
  prompt: 'Summarize the approach',
  blocks: [
    {
      kind: 'text',
      text:
        'Everyone did their todo list yesterday. The autopilot method is automatic; ' +
        'a methodological note: the methodology ships in the autodoc. No commands below — ' +
        'the word bash appears in prose, and methodically so.',
    },
  ],
}

function turnAt(ordinal: number, blocks: ThreadTurnSource['blocks']): ThreadTurnSource {
  return { ordinal, detached: false, prompt: 'Prompt ' + String(ordinal), blocks }
}

// ---------------------------------------------------------------------------
// AC 2 — "Extractors precise on fixtures." (the FIRST test: the eval gate)
// ---------------------------------------------------------------------------

describe('M137 — extractors precise on fixtures (eval gate)', () => {
  it('extracts the canonical fixture exactly and passes the eval gate with zero false positives', () => {
    const items = extractReadingItems([CANONICAL])
    const todos = items.filter((item) => item.kind === 'todo')
    const commands = items.filter((item) => item.kind === 'command')
    const links = items.filter((item) => item.kind === 'link')

    // The text block's explicit TODO plus the checkbox list's two open
    // items (the announced one is BOTH a checkbox and the explicit marker
    // — one item, not two).
    expect(todos.map((item) => item.text)).toEqual([
      'TODO: rotate the signing key before Friday.',
      'Run the backfill script',
      'TODO: announce the window',
    ])
    expect(todos.every((item) => !item.displayOnly)).toBe(true)

    // Commands: the shell block's two invocations, display only forever.
    expect(commands.map((item) => item.text)).toEqual([
      'vexel migrate apply --plan rollout',
      'vexel migrate status',
    ])
    expect(commands.every((item) => item.displayOnly)).toBe(true)
    expect(commands[0]?.detail).toBe('bash')

    // Links: the citation plus the inline URL — deduped, href preserved.
    expect(links.map((item) => item.detail)).toEqual([
      'https://docs.example/migrations',
      'https://docs.example/guide',
    ])

    // Every extraction carries its jump coordinates.
    for (const item of items) {
      expect(item.turnOrdinal).toBe(0)
      expect(item.blockIndex).toBeGreaterThanOrEqual(0)
    }

    // The gate: precision ≥ 0.9 per kind AND zero false positives.
    const report = runReadingEval([
      { name: 'canonical', turns: [CANONICAL], expected: { todo: 3, command: 2, link: 2 } },
      { name: 'negative', turns: [NEGATIVE], expected: { todo: 0, command: 0, link: 0 } },
    ])
    expect(report.gate.passed).toBe(true)
    expect(report.gate.falsePositives).toBe(0)
    expect(report.gate.precision.todo).toBeGreaterThanOrEqual(0.9)
    expect(report.gate.precision.command).toBeGreaterThanOrEqual(0.9)
    expect(report.gate.precision.link).toBeGreaterThanOrEqual(0.9)
  })

  it('never extracts from prose lookalikes (the negative corpus, item level)', () => {
    const items = extractReadingItems([NEGATIVE])
    expect(items).toEqual([])
  })

  it('bounds the extraction at MAX_EXTRACTED_ITEMS honestly', () => {
    const blocks = Array.from({ length: 80 }, (_, i) => ({
      kind: 'list' as const,
      text: '- [ ] item ' + String(i) + '\n- [ ] other ' + String(i),
    }))
    const items = extractReadingItems([turnAt(0, blocks)])
    expect(items.length).toBe(MAX_EXTRACTED_ITEMS)
  })
})

// ---------------------------------------------------------------------------
// Scope — "Outline generation from headings/semantic."
// ---------------------------------------------------------------------------

describe('M137 — reading outline', () => {
  it('builds jump-addressable outline entries from headings, lists and code', () => {
    const outline = buildReadingOutline([CANONICAL])
    expect(outline.truncated).toBe(false)
    expect(outline.entries.map((entry) => entry.kind)).toEqual(['heading', 'list', 'code'])
    const heading = outline.entries[0]
    expect(heading?.label).toBe('Migration plan')
    expect(heading?.level).toBe(2)
    expect(heading?.turnOrdinal).toBe(0)
    expect(heading?.blockIndex).toBe(0)
    const code = outline.entries[2]
    expect(code?.label).toBe('bash')
    expect(code?.blockIndex).toBe(3)
  })

  it('bounds the outline at MAX_OUTLINE_ENTRIES with the honest truncation flag', () => {
    const blocks = Array.from({ length: MAX_OUTLINE_ENTRIES + 20 }, (_, i) => ({
      kind: 'heading' as const,
      text: 'Section ' + String(i),
      level: 2,
    }))
    const outline = buildReadingOutline([turnAt(0, blocks)])
    expect(outline.entries.length).toBe(MAX_OUTLINE_ENTRIES)
    expect(outline.truncated).toBe(true)
  })

  it('marks detached turns honestly (no fabricated anchors)', () => {
    const outline = buildReadingOutline([
      {
        ordinal: 3,
        detached: true,
        prompt: null,
        blocks: [{ kind: 'heading', text: 'H', level: 2 }],
      },
    ])
    expect(outline.entries[0]?.detached).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Scope — "Action bar per answer with local summarization." + AC 3
// ---------------------------------------------------------------------------

describe('M137 — TL;DR decision table', () => {
  it('collects prose only (code never enters the summarizer source)', () => {
    const source = collectTldrSource(CANONICAL)
    expect(source).toContain('Ship the schema change first')
    expect(source).toContain('Run the backfill script')
    expect(source).not.toContain('vexel migrate apply')
    expect(source.length).toBeLessThanOrEqual(MAX_TLDR_SOURCE_CHARS)
  })

  it('plans the heuristic fallback while the AI tier is off — actions work offline', () => {
    const plan = planTldr(CANONICAL, { aiEnabled: false, governorOk: true })
    expect(plan.kind).toBe('heuristic')
    if (plan.kind !== 'heuristic') throw new Error('unreachable')
    const verdict = heuristicTldr(plan)
    expect(verdict.generated).toBe(true)
    expect(verdict.engine).toBe('heuristic')
    expect(verdict.text.split(/(?<=[.!?])\s+/).length).toBeLessThanOrEqual(plan.maxSentences)
    expect(verdict.turnOrdinal).toBe(0)
  })

  it('plans the on-device tier when enabled and governed, capped and bounded', () => {
    const plan = planTldr(CANONICAL, { aiEnabled: true, governorOk: true })
    expect(plan.kind).toBe('ai')
    if (plan.kind !== 'ai') throw new Error('unreachable')
    expect(plan.maxSentences).toBeGreaterThan(0)
    expect(buildTldrPrompt(plan.input)).toContain('Do not invent')
  })

  it('answers empty honestly for a prose-less answer', () => {
    const codeOnly: ThreadTurnSource = {
      ordinal: 2,
      detached: false,
      prompt: null,
      blocks: [{ kind: 'code', text: 'ls -la', language: 'sh' }],
    }
    expect(planTldr(codeOnly, { aiEnabled: true, governorOk: true })).toEqual({
      kind: 'empty',
      reason: 'no-prose',
    })
  })

  it('sanitizes the AI reply — never raw, never longer than the cap, no fabrication', () => {
    const raw =
      'Sure! Here is the summary:\n\n## Summary\n\n- Ship the schema first.\n- Then flip the flag.\n\nLet me know!'
    const clean = sanitizeTldrReply(raw, 2)
    expect(clean).not.toBeNull()
    expect(clean).not.toContain('#')
    expect(clean).not.toContain('Sure')
    expect(clean).not.toContain('Let me know')
    expect((clean ?? '').split(/(?<=[.!?])\s+/).length).toBeLessThanOrEqual(2)
    expect(sanitizeTldrReply('   ', 2)).toBeNull()
  })

  it('runs the heuristic engine over the collected source deterministically', () => {
    const a = heuristicTldr({
      kind: 'heuristic',
      input: collectTldrSource(CANONICAL),
      maxSentences: 3,
    })
    const b = heuristicTldr({
      kind: 'heuristic',
      input: collectTldrSource(CANONICAL),
      maxSentences: 3,
    })
    expect(a.text).toBe(b.text)
    expect(a.text.length).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// Scope — "Copy/insert results."
// ---------------------------------------------------------------------------

describe('M137 — digest export and the keyboard table', () => {
  it('exports the digest with the generated-summary label, outline and extractions', () => {
    const md = exportReadingMarkdown({
      turnOrdinal: 0,
      tldr: {
        text: 'Ship the schema change first.',
        engine: 'heuristic',
        generated: true,
        turnOrdinal: 0,
      },
      outline: buildReadingOutline([CANONICAL]),
      items: extractReadingItems([CANONICAL]),
    })
    expect(md).toContain('## TL;DR')
    expect(md).toContain('generated')
    expect(md).toContain('## Outline')
    expect(md).toContain('## TODOs')
    expect(md).toContain('## Commands (display only)')
    expect(md).toContain('## Links')
    expect(md).toContain('vexel migrate apply --plan rollout')
    expect(md).toContain('https://docs.example/guide')
  })

  it('exports an honest digest when nothing was produced', () => {
    const md = exportReadingMarkdown({
      turnOrdinal: 1,
      tldr: null,
      outline: { entries: [], truncated: false },
      items: [],
    })
    expect(md).toContain('Nothing extracted')
  })

  it('drives the card from one keyboard decision table (tab, walk, copy, close)', () => {
    const state = { tab: 'tldr' as const, itemAt: 0, itemCount: 4 }
    expect(planReadingAction(state, 'ArrowRight')).toEqual({ kind: 'tab', to: 'outline' })
    expect(planReadingAction(state, 'l')).toEqual({ kind: 'tab', to: 'outline' })
    expect(planReadingAction(state, 'ArrowLeft')).toEqual({ kind: 'tab', to: 'extract' })
    expect(planReadingAction(state, 'j')).toEqual({ kind: 'item', to: 1 })
    expect(planReadingAction({ ...state, itemAt: 3 }, 'j')).toEqual({ kind: 'none' })
    expect(planReadingAction({ ...state, itemAt: 1 }, 'k')).toEqual({ kind: 'item', to: 0 })
    expect(planReadingAction({ ...state, itemAt: 0 }, 'k')).toEqual({ kind: 'none' })
    expect(planReadingAction(state, 'c')).toEqual({ kind: 'copy' })
    expect(planReadingAction(state, 't')).toEqual({ kind: 'tab', to: 'tldr' })
    expect(planReadingAction(state, 'o')).toEqual({ kind: 'tab', to: 'outline' })
    expect(planReadingAction(state, 'e')).toEqual({ kind: 'tab', to: 'extract' })
    expect(planReadingAction(state, 'Escape')).toEqual({ kind: 'close' })
    expect(planReadingAction(state, 'x')).toEqual({ kind: 'none' })
  })
})
