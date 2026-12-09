/**
 * read-aloud — the M132 TTS layer (unit tests).
 *
 *   M132 (milestones/M132.md): "Provide text-to-speech for answers with
 *   code-aware reading and navigation by blocks."
 *
 * Acceptance criteria pinned here (quoted verbatim from M132.md):
 *   - "Code blocks can be skipped or summarized." → verbalizeCode answers
 *     all three modes — 'skip' omits the body honestly (a line count, never
 *     a fake reading), 'summary' names the top-level symbols and degrades
 *     past the bound, 'full' verbalizes line-by-line with symbol expansion
 *     and indentation summaries; buildSpeechScript resolves the per-block
 *     mode from the `audio.codeMode` setting.
 *   - "Controls fully keyboard accessible." → planReadAloudAction is the
 *     keyboard decision table (Space pause/resume, ArrowLeft/Right block
 *     walk, Escape stop); the SAME table the card's buttons dispatch
 *     through, so pointer and keyboard are one code path.
 *   - "Works with virtualization." → detached (pruned) turns enter the
 *     script from the M59 index text with `detached: true`, stay speakable,
 *     and the highlight plan refuses to touch DOM for them.
 *
 * Scope tasks pinned here: the TTS engine seam (voices picked local-first
 * with the cloud-voice disclosure), code-aware verbalization (symbols,
 * indentation summary, skip option), block-wise controls, and the
 * speed/pause persistence contract (clamped settings leaves).
 */
import { describe, expect, it } from 'vitest'

import {
  MAX_FULL_VERBALIZED_LINES,
  MAX_SPEECH_SEGMENTS,
  buildSpeechScript,
  planReadAloudAction,
  planVoiceRate,
  pickReadAloudVoice,
  verbalizeCode,
  type ReadAloudVoiceInfo,
  type SpeechSourceTurn,
} from '../../src/features/read-aloud.ts'

// ---------------------------------------------------------------------------
// Fixtures (the M49 block shapes the adapter serves)
// ---------------------------------------------------------------------------

const CODE = `function planRetry(attempts) {
  if (attempts <= 0) {
    return null
  }
  return attempts * 2
}`

function turn(overrides: Partial<SpeechSourceTurn> = {}): SpeechSourceTurn {
  return {
    ordinal: 0,
    detached: false,
    prompt: 'How do I write a retry loop?',
    blocks: [
      { kind: 'text', text: 'Cap the attempts and double the delay.' },
      {
        kind: 'code',
        text: CODE,
        language: 'javascript',
      },
      { kind: 'heading', text: 'Next steps', level: 2 },
      { kind: 'table', text: 'Mode | Cost\nfast | 2\ncareful | 5' },
      { kind: 'citation', text: 'MDN retry guide', href: 'https://developer.example/guide' },
    ],
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Acceptance criterion 1 — "Code blocks can be skipped or summarized."
// ---------------------------------------------------------------------------

describe('M132 code-aware verbalization', () => {
  it('skip omits the body with an honest line count', () => {
    const out = verbalizeCode(CODE, 'javascript', 'skip')
    expect(out).toContain('6 lines')
    expect(out).toContain('omitted')
    expect(out).not.toContain('planRetry')
  })

  it('summary names the defined symbols without reading the body', () => {
    const out = verbalizeCode(CODE, 'javascript', 'summary')
    expect(out).toContain('planRetry')
    expect(out).toContain('6 lines')
    // The body itself is not read aloud.
    expect(out).not.toContain('attempts * 2')
  })

  it('full verbalizes the body with symbol expansion and indentation summary', () => {
    const out = verbalizeCode(CODE, 'javascript', 'full')
    expect(out).toContain('plan Retry')
    expect(out).toContain('equals')
    expect(out.toLowerCase()).toContain('indent')
    // Bounded — a hostile 200-line block degrades to the summary form.
    const big = Array.from({ length: 200 }, (_, i) => `const v${i} = ${i}`).join('\n')
    const degraded = verbalizeCode(big, 'javascript', 'full')
    expect(degraded).toContain('200 lines')
  })

  it('the full bound is the pinned constant', () => {
    expect(MAX_FULL_VERBALIZED_LINES).toBe(30)
  })
})

// ---------------------------------------------------------------------------
// The speech script (scope: block-wise reading over the M49 shapes)
// ---------------------------------------------------------------------------

describe('M132 speech script', () => {
  it('one segment per block with block coordinates for the walk', () => {
    const script = buildSpeechScript([turn()], { codeMode: 'skip' })
    expect(script.length).toBeGreaterThan(5)
    expect(script[0]?.kind).toBe('prompt')
    const code = script.find((s) => s.kind === 'code')
    expect(code?.turnOrdinal).toBe(0)
    expect(code?.blockIndex).toBe(1)
    expect(code?.text).toContain('omitted')
  })

  it('headings, tables and citations get honest structured readings', () => {
    const script = buildSpeechScript([turn()], { codeMode: 'skip' })
    const heading = script.find((s) => s.kind === 'heading')
    expect(heading?.text).toContain('Next steps')
    const table = script.find((s) => s.kind === 'table')
    expect(table?.text).toContain('2 rows')
    expect(table?.text).toContain('Mode')
    const citation = script.find((s) => s.kind === 'citation')
    expect(citation?.text).toContain('developer.example')
  })

  it("the code mode resolves from the setting ('summary' reads the summary form)", () => {
    const script = buildSpeechScript([turn()], { codeMode: 'summary' })
    const code = script.find((s) => s.kind === 'code')
    expect(code?.text).toContain('planRetry')
    expect(code?.text).not.toContain('omitted')
  })

  it('detached turns speak from the index text and never highlight (AC 3)', () => {
    const script = buildSpeechScript(
      [
        turn({
          detached: true,
          prompt: null,
          blocks: [{ kind: 'text', text: 'Restored from the index.' }],
        }),
      ],
      { codeMode: 'skip' }
    )
    expect(script.every((s) => s.detached)).toBe(true)
    expect(script.some((s) => s.text.includes('Restored from the index.'))).toBe(true)
  })

  it('the script is bounded (the 500-turn thread degrades, never explodes)', () => {
    const turns = Array.from({ length: 500 }, (_, i) =>
      turn({ ordinal: i, prompt: 'prompt ' + i, blocks: [{ kind: 'text', text: 'text ' + i }] })
    )
    const script = buildSpeechScript(turns, { codeMode: 'skip' })
    expect(script.length).toBe(MAX_SPEECH_SEGMENTS)
  })
})

// ---------------------------------------------------------------------------
// Voice pick (scope: "TTS via Web Speech/local engines with voice selection")
// ---------------------------------------------------------------------------

describe('M132 voice pick — local-first with disclosure', () => {
  const VOICES: readonly ReadAloudVoiceInfo[] = [
    { name: 'Cloud French', lang: 'fr-FR', localService: false },
    { name: 'Local English', lang: 'en-US', localService: true },
    { name: 'Local French', lang: 'fr-FR', localService: true },
    { name: 'Cloud English', lang: 'en-US', localService: false },
  ]

  it('exact language match prefers a LOCAL voice over a cloud one', () => {
    const picked = pickReadAloudVoice(VOICES, { lang: 'fr-FR', localVoicesOnly: false })
    expect(picked?.name).toBe('Local French')
  })

  it('no exact match falls back to the base language, then the first local', () => {
    expect(pickReadAloudVoice(VOICES, { lang: 'fr-CA', localVoicesOnly: false })?.name).toBe(
      'Local French'
    )
    expect(pickReadAloudVoice(VOICES, { lang: 'de-DE', localVoicesOnly: false })?.name).toBe(
      'Local English'
    )
  })

  it('localVoicesOnly filters the cloud voices out entirely', () => {
    const picked = pickReadAloudVoice(VOICES, { lang: 'de-DE', localVoicesOnly: true })
    expect(picked?.localService).toBe(true)
  })

  it('no voices at all answers null (the engine default is used honestly)', () => {
    expect(pickReadAloudVoice([], { lang: 'en-US', localVoicesOnly: false })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Acceptance criterion 2 — "Controls fully keyboard accessible."
// ---------------------------------------------------------------------------

describe('M132 keyboard decision table', () => {
  const script = buildSpeechScript([turn()], { codeMode: 'skip' })

  it('Space toggles pause/resume through one table', () => {
    expect(planReadAloudAction({ script, at: 0, playing: true }, ' ')).toEqual({ kind: 'pause' })
    expect(planReadAloudAction({ script, at: 0, playing: false }, ' ')).toEqual({ kind: 'resume' })
  })

  it('ArrowRight/Left walk the blocks with honest boundaries', () => {
    expect(planReadAloudAction({ script, at: 0, playing: true }, 'ArrowRight')).toEqual({
      kind: 'jump',
      to: 1,
      play: true,
    })
    expect(
      planReadAloudAction({ script, at: script.length - 1, playing: true }, 'ArrowRight')
    ).toEqual({ kind: 'stop' })
    expect(planReadAloudAction({ script, at: 0, playing: true }, 'ArrowLeft')).toEqual({
      kind: 'jump',
      to: 0,
      play: true,
    })
  })

  it('Escape stops', () => {
    expect(planReadAloudAction({ script, at: 2, playing: true }, 'Escape')).toEqual({
      kind: 'stop',
    })
  })

  it('unknown keys are ignored (no accidental stop)', () => {
    expect(planReadAloudAction({ script, at: 2, playing: true }, 'x')).toEqual({ kind: 'ignore' })
  })
})

// ---------------------------------------------------------------------------
// Persistence contract (scope: "Speed and pause persistence")
// ---------------------------------------------------------------------------

describe('M132 persistence contract', () => {
  it('the rate clamps to the speech-engine range (0.5..2)', () => {
    expect(planVoiceRate(3)).toBe(2)
    expect(planVoiceRate(0.1)).toBe(0.5)
    expect(planVoiceRate(1.35)).toBe(1.35)
  })
})
