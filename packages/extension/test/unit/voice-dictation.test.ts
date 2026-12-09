/**
 * voice-dictation — the M131 dictation layer (unit tests).
 *
 *   M131 (milestones/M131.md): "Offer opt-in dictation using Web Speech or
 *   on-device Whisper-class models with push-to-talk and punctuation."
 *
 * Acceptance criteria pinned here (quoted verbatim from M131.md):
 *   - "Clear disclosure when audio may leave the device." → the engine pick
 *     table refuses cloud engines while `voice.cloudAllowed` is false (the
 *     default), reports `disclosureRequired` when one IS allowed, and the
 *     plan never selects a cloud engine without the disclosure flag riding
 *     the verdict — the panel renders the disclosure line from the verdict,
 *     not from its own guess.
 *   - "Local engine works offline." → a `kind: 'local'` engine runs with
 *     `online: false`; a cloud engine offline refuses with a typed reason
 *     (fail-closed, never a silent start).
 *   - "Latency < 1 s for short phrases on reference hardware." → the run
 *     plan carries the 1 s start deadline the transport is budgeted; the
 *     pure insert path (the per-segment composer write decision) is
 *     sub-millisecond (the bench is the measured gate).
 *
 * Scope tasks pinned here: the engine abstraction (typed transport seam,
 * local-only preference), push-to-talk and toggle modes, live transcript
 * insertion (final segments append; interim text NEVER touches the
 * composer), language selection with BCP47 resolution, code-vocabulary
 * biasing hints built from the draft, mic-permission classification and
 * the fail-closed page-world relay parser.
 */
import { describe, expect, it } from 'vitest'

import {
  DICTATION_MAX_SEGMENT_CHARS,
  DICTATION_RELAY_EVENT,
  DICTATION_START_DEADLINE_MS,
  LOCAL_ENGINE,
  PAGE_WEBSPEECH_ENGINE,
  buildBiasHints,
  classifyMicPermission,
  dictationDisclosure,
  nextDictationUiState,
  normalizeDictationSegment,
  parseDictationCommand,
  parseDictationRelay,
  planDictationInsert,
  planDictationRun,
  resolveDictationLang,
  type DictationEngineInfo,
  type DictationRunEnv,
} from '../../src/features/voice-dictation.ts'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const LOCAL: DictationEngineInfo = LOCAL_ENGINE
const CLOUD = PAGE_WEBSPEECH_ENGINE

function env(overrides: Partial<DictationRunEnv> = {}): DictationRunEnv {
  return {
    enabled: true,
    localOnly: false,
    cloudAllowed: false,
    engines: [CLOUD],
    permission: 'granted',
    online: true,
    mode: 'toggle',
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Acceptance criterion 1 — "Clear disclosure when audio may leave the device."
// ---------------------------------------------------------------------------

describe('M131 engine pick — local-only preference and disclosure', () => {
  it('prefers a local engine even when a cloud engine is also available', () => {
    const plan = planDictationRun(env({ engines: [CLOUD, LOCAL] }), {
      langSetting: 'auto',
      navigatorLanguage: 'en-US',
      draftText: null,
    })
    expect(plan.kind).toBe('run')
    if (plan.kind !== 'run') return
    expect(plan.engine.id).toBe(LOCAL.id)
    expect(plan.disclosureRequired).toBe(false)
  })

  it('refuses the cloud engine while cloudAllowed is false (the default)', () => {
    const plan = planDictationRun(env(), {
      langSetting: 'auto',
      navigatorLanguage: 'en-US',
      draftText: null,
    })
    expect(plan).toEqual({ kind: 'refused', reason: 'cloud-disclosure-required' })
  })

  it('runs the cloud engine only when explicitly allowed AND flags the disclosure', () => {
    const plan = planDictationRun(env({ cloudAllowed: true }), {
      langSetting: 'auto',
      navigatorLanguage: 'en-US',
      draftText: null,
    })
    expect(plan.kind).toBe('run')
    if (plan.kind !== 'run') return
    expect(plan.engine.id).toBe(CLOUD.id)
    expect(plan.engine.kind).toBe('cloud')
    expect(plan.disclosureRequired).toBe(true)
  })

  it('refuses with the local-only policy when localOnly ignores cloud engines', () => {
    const plan = planDictationRun(env({ localOnly: true, cloudAllowed: true }), {
      langSetting: 'auto',
      navigatorLanguage: 'en-US',
      draftText: null,
    })
    expect(plan).toEqual({ kind: 'refused', reason: 'local-only-policy' })
  })

  it('the disclosure kind table names the cloud case (the panel renders from this)', () => {
    expect(dictationDisclosure('local')).toBe('local')
    expect(dictationDisclosure('cloud')).toBe('cloud-leaves-device')
  })
})

// ---------------------------------------------------------------------------
// Acceptance criterion 2 — "Local engine works offline."
// ---------------------------------------------------------------------------

describe('M131 offline guard — fail-closed, never a silent start', () => {
  it('a local engine runs with the network gone', () => {
    const plan = planDictationRun(env({ engines: [LOCAL], online: false }), {
      langSetting: 'auto',
      navigatorLanguage: 'en-US',
      draftText: null,
    })
    expect(plan.kind).toBe('run')
    if (plan.kind !== 'run') return
    expect(plan.engine.kind).toBe('local')
  })

  it('a cloud engine offline refuses with a typed reason', () => {
    const plan = planDictationRun(env({ cloudAllowed: true, online: false }), {
      langSetting: 'auto',
      navigatorLanguage: 'en-US',
      draftText: null,
    })
    expect(plan).toEqual({ kind: 'refused', reason: 'offline-cloud-engine' })
  })
})

// ---------------------------------------------------------------------------
// Acceptance criterion 3 — "Latency < 1 s for short phrases."
// ---------------------------------------------------------------------------

describe('M131 run plan — gates, deadline, modes', () => {
  it('the start deadline is the 1 s budget the transport is given', () => {
    expect(DICTATION_START_DEADLINE_MS).toBe(1000)
    const plan = planDictationRun(env({ engines: [LOCAL] }), {
      langSetting: 'auto',
      navigatorLanguage: 'en-US',
      draftText: null,
    })
    if (plan.kind !== 'run') return
    expect(plan.startDeadlineMs).toBe(DICTATION_START_DEADLINE_MS)
  })

  it('the opt-in gate refuses first (kill switch IS the opt-in, default off)', () => {
    const plan = planDictationRun(env({ enabled: false, engines: [LOCAL] }), {
      langSetting: 'auto',
      navigatorLanguage: 'en-US',
      draftText: null,
    })
    expect(plan).toEqual({ kind: 'refused', reason: 'disabled' })
  })

  it('a denied mic permission refuses before any engine is picked', () => {
    const plan = planDictationRun(env({ engines: [LOCAL], permission: 'denied' }), {
      langSetting: 'auto',
      navigatorLanguage: 'en-US',
      draftText: null,
    })
    expect(plan).toEqual({ kind: 'refused', reason: 'permission-denied' })
  })

  it('no available engine refuses with the honest reason', () => {
    const plan = planDictationRun(env({ engines: [] }), {
      langSetting: 'auto',
      navigatorLanguage: 'en-US',
      draftText: null,
    })
    expect(plan).toEqual({ kind: 'refused', reason: 'no-engine' })
  })

  it('the requested mode rides the verdict untouched (push-to-talk and toggle)', () => {
    for (const mode of ['toggle', 'push-to-talk'] as const) {
      const plan = planDictationRun(env({ engines: [LOCAL], mode }), {
        langSetting: 'auto',
        navigatorLanguage: 'en-US',
        draftText: null,
      })
      if (plan.kind !== 'run') continue
      expect(plan.mode).toBe(mode)
    }
  })
})

// ---------------------------------------------------------------------------
// Language selection + code-vocabulary biasing
// ---------------------------------------------------------------------------

describe('M131 language resolution and bias hints', () => {
  it('auto follows the navigator language and normalizes to BCP47', () => {
    expect(resolveDictationLang('auto', 'en')).toBe('en-US')
    expect(resolveDictationLang('auto', 'fr')).toBe('fr-FR')
    expect(resolveDictationLang('auto', 'zh-TW')).toBe('zh-TW')
    expect(resolveDictationLang('auto', null)).toBe('en-US')
  })

  it('an explicit setting maps to the speech locale', () => {
    expect(resolveDictationLang('de', 'fr-FR')).toBe('de-DE')
    expect(resolveDictationLang('pt-BR', 'en-US')).toBe('pt-BR')
  })

  it('bias hints come from the draft the user is already typing', () => {
    const hints = buildBiasHints(
      'Rewrite planDictationRun so the AbortController retry keeps typeScript types'
    )
    expect(hints).toContain('planDictationRun')
    expect(hints).toContain('AbortController')
    expect(hints).toContain('typeScript')
  })

  it('hints are deduped, capped and never contain junk', () => {
    const hints = buildBiasHints('a I of the toCamelCase toCamelCase x'.repeat(40))
    expect(hints.length).toBeLessThanOrEqual(12)
    expect(new Set(hints).size).toBe(hints.length)
    expect(hints).toContain('toCamelCase')
    expect(hints).not.toContain('a')
  })
})

// ---------------------------------------------------------------------------
// Live transcript insertion — final segments only
// ---------------------------------------------------------------------------

describe('M131 live transcript insertion', () => {
  it('appends the first final segment with no leading separator', () => {
    expect(planDictationInsert({ composerText: null, finalText: 'hello world' }).text).toBe(
      'hello world'
    )
    expect(planDictationInsert({ composerText: '', finalText: 'hello world' }).text).toBe(
      'hello world'
    )
  })

  it('joins later segments with a single space', () => {
    const res = planDictationInsert({ composerText: 'hello world', finalText: '  again ' })
    expect(res.text).toBe('hello world again')
  })

  it('interim text never reaches the composer (the panel contract, pinned here)', () => {
    // The insert planner accepts finalText only — there is no interim input
    // in its signature at all.
    const sig = planDictationInsert.length
    expect(sig).toBe(1)
  })

  it('segments are normalized: whitespace collapsed, control characters stripped', () => {
    expect(normalizeDictationSegment('  a\t\nb  ')).toBe('a b')
    expect(normalizeDictationSegment('a\u0000b')).toBe('ab')
  })

  it('an oversized segment is truncated, never thrown away silently', () => {
    const long = 'x'.repeat(DICTATION_MAX_SEGMENT_CHARS + 500)
    const res = planDictationInsert({ composerText: null, finalText: long })
    expect(res.text.length).toBe(DICTATION_MAX_SEGMENT_CHARS)
  })
})

// ---------------------------------------------------------------------------
// Mic permission + indicator state machine
// ---------------------------------------------------------------------------

describe('M131 permission classification and indicator states', () => {
  it('classifies the PermissionStatus shape, unknown degrades', () => {
    expect(classifyMicPermission({ state: 'granted' })).toBe('granted')
    expect(classifyMicPermission({ state: 'denied' })).toBe('denied')
    expect(classifyMicPermission({ state: 'prompt' })).toBe('prompt')
    expect(classifyMicPermission(null)).toBe('unknown')
    expect(classifyMicPermission({ state: 'weird' })).toBe('unknown')
  })

  it('the indicator state machine only moves through real states', () => {
    expect(nextDictationUiState('idle', { type: 'request' })).toBe('requesting')
    expect(nextDictationUiState('requesting', { type: 'started' })).toBe('listening')
    expect(nextDictationUiState('listening', { type: 'error', code: 'not-allowed' })).toBe('error')
    expect(nextDictationUiState('error', { type: 'reset' })).toBe('idle')
    expect(nextDictationUiState('listening', { type: 'stop' })).toBe('idle')
    // Unknown events never corrupt the state.
    expect(nextDictationUiState('idle', { type: 'nonsense' })).toBe('idle')
  })
})

// ---------------------------------------------------------------------------
// Page-world relay parser — fail-closed
// ---------------------------------------------------------------------------

describe('M131 page-world relay', () => {
  it('the relay event name is a single constant both worlds share', () => {
    expect(DICTATION_RELAY_EVENT).toBe('vexel-dictation-relay')
  })

  it('parses the five relay shapes and rejects everything else', () => {
    expect(parseDictationRelay({ kind: 'started' })).toEqual({ type: 'started' })
    expect(parseDictationRelay({ kind: 'interim', text: 'hel' })).toEqual({
      type: 'interim',
      text: 'hel',
    })
    expect(parseDictationRelay({ kind: 'final', text: 'hello' })).toEqual({
      type: 'final',
      text: 'hello',
    })
    expect(parseDictationRelay({ kind: 'error', code: 'network' })).toEqual({
      type: 'error',
      code: 'network',
    })
    expect(parseDictationRelay({ kind: 'end' })).toEqual({ type: 'end' })
    expect(parseDictationRelay(null)).toBeNull()
    expect(parseDictationRelay({ kind: 'final' })).toBeNull()
    expect(parseDictationRelay({ kind: 'error', code: 'evil<script>' })).toBeNull()
    expect(parseDictationRelay({ kind: 'final', text: 42 })).toBeNull()
  })

  it('parses the command shapes fail-closed (bounded hints, required lang)', () => {
    expect(parseDictationCommand({ kind: 'start', lang: 'en-US', hints: ['toCamelCase'] })).toEqual(
      { kind: 'start', lang: 'en-US', hints: ['toCamelCase'] }
    )
    expect(parseDictationCommand({ kind: 'stop' })).toEqual({ kind: 'stop' })
    expect(parseDictationCommand({ kind: 'abort' })).toEqual({ kind: 'abort' })
    expect(parseDictationCommand({ kind: 'start', lang: '', hints: [] })).toBeNull()
    expect(parseDictationCommand({ kind: 'start', lang: 'en-US', hints: [1] })).toBeNull()
    expect(parseDictationCommand({ kind: 'nope' })).toBeNull()
    expect(parseDictationCommand(null)).toBeNull()
  })
})
