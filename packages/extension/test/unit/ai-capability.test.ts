/**
 * M105 (milestones/M105.md) — the on-device AI capability layer, unit suite.
 *
 * Acceptance criteria pinned here (quoted verbatim from the milestone):
 *   "Every AI feature degrades gracefully when no model is available."
 *     → planAiRun answers the typed `degraded` plan, never throws.
 *   "Downloads require explicit consent and show size."
 *     → planModelDownload refuses without consent AND without a displayed
 *       size — both gates, independently tested.
 *   "Egress test proves no network calls during inference."
 *     → the dynamic half runs the fallback engine under a recording fetch
 *       and asserts zero calls; the static half scans the engine sources
 *       for network primitives (the M20 built-chunk scan discipline).
 *
 * Scope line pinned here: "Capability detection with typed result
 * (`available|downloadable|unavailable`) per API and per browser." — the
 * matrix tests drive both generations of the built-in AI vocabulary
 * (`available/downloadable/unavailable` and the legacy
 * `readily/after-download/no`) through mocked probe objects.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AI_EGRESS_BLOCKED_PATTERNS,
  decideGovernor,
  detectCapabilities,
  normalizeAvailability,
  planAiRun,
  planModelDownload,
  shouldIdleUnload,
  verifyModelRecord,
  type AiApiId,
  type AiModelRecord,
} from '../../src/features/ai-capability'
import { runExtractiveEngine } from '../../src/features/ai-engine'

afterEach(() => {
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// Capability detection (the "capability matrix tests with mocked APIs" plan)
// ---------------------------------------------------------------------------

describe('M105 — capability detection with typed results', () => {
  it('normalizes both built-in AI vocabulary generations', () => {
    // Current proposal vocabulary.
    expect(normalizeAvailability('available')).toBe('available')
    expect(normalizeAvailability('downloadable')).toBe('downloadable')
    expect(normalizeAvailability('unavailable')).toBe('unavailable')
    // Legacy `LanguageModel`/`Prompt` API vocabulary.
    expect(normalizeAvailability('readily')).toBe('available')
    expect(normalizeAvailability('after-download')).toBe('downloadable')
    expect(normalizeAvailability('no')).toBe('unavailable')
    // Anything else (undefined API, foreign values) degrades to unavailable.
    expect(normalizeAvailability(undefined)).toBe('unavailable')
    expect(normalizeAvailability('soon')).toBe('unavailable')
    expect(normalizeAvailability(42)).toBe('unavailable')
  })

  it('maps every API to a typed capability with the engine that would serve it', () => {
    const caps = detectCapabilities(
      {
        summarizer: 'available',
        writer: 'downloadable',
        rewriter: undefined,
        prompt: 'unavailable',
      },
      { available: true }
    )
    expect(caps.summarizer).toEqual({ api: 'summarizer', state: 'available', engine: 'native' })
    // A downloadable model has no engine yet — the manager's consented
    // download has to happen first (the extractive fallback only serves
    // the summarize task, not the Writer surface).
    expect(caps.writer).toEqual({ api: 'writer', state: 'downloadable', engine: 'none' })
    // rewriter absent (Firefox/Safari) → unavailable, no engine.
    expect(caps.rewriter).toEqual({ api: 'rewriter', state: 'unavailable', engine: 'none' })
    expect(caps.prompt).toEqual({ api: 'prompt', state: 'unavailable', engine: 'none' })
  })

  it('the summarizer falls back to the local engine only for the summarize task', () => {
    const caps = detectCapabilities({ summarizer: 'unavailable' }, { available: true })
    expect(caps.summarizer.engine).toBe('fallback')
    // Without the fallback engine the same API answers none.
    const bare = detectCapabilities({ summarizer: 'unavailable' }, { available: false })
    expect(bare.summarizer.engine).toBe('none')
    // A downloadable native model reports the fallback only when one exists.
    const downloadable = detectCapabilities({ summarizer: 'downloadable' }, { available: true })
    expect(downloadable.summarizer.engine).toBe('fallback')
    expect(downloadable.summarizer.state).toBe('downloadable')
  })
})

// ---------------------------------------------------------------------------
// The unified run plan (degradation acceptance criterion)
// ---------------------------------------------------------------------------

const FULLY_CAPABLE = detectCapabilities(
  { summarizer: 'available', writer: 'available', rewriter: 'available', prompt: 'available' },
  { available: true }
)

function runEnv(overrides?: {
  enabled?: boolean
  capabilities?: ReturnType<typeof detectCapabilities>
  fallback?: { available: boolean }
  downloadsConsented?: boolean
  governor?: Parameters<typeof decideGovernor>[0]
}) {
  return {
    enabled: overrides?.enabled ?? true,
    capabilities: overrides?.capabilities ?? FULLY_CAPABLE,
    fallback: overrides?.fallback ?? { available: true },
    downloadsConsented: overrides?.downloadsConsented ?? false,
    governor: overrides?.governor ?? { battery: { level: 0.9, charging: true }, saveData: false },
  }
}

describe('M105 — planAiRun degrades gracefully when no model is available', () => {
  it('plans a native run against an available API with timeout and streaming', () => {
    const plan = planAiRun({ task: 'summarize', input: 'hello world' }, runEnv())
    expect(plan).toEqual({
      kind: 'native',
      api: 'summarizer',
      streaming: false,
      timeoutMs: 30_000,
    })
  })

  it('falls back to the local engine when the native API is unavailable', () => {
    const caps = detectCapabilities({ summarizer: 'unavailable' }, { available: true })
    const plan = planAiRun({ task: 'summarize', input: 'hello' }, runEnv({ capabilities: caps }))
    expect(plan).toEqual({
      kind: 'fallback',
      engine: 'extractive',
      streaming: false,
      timeoutMs: 30_000,
    })
  })

  it('degrades with a typed reason when neither native nor fallback exists', () => {
    const caps = detectCapabilities(
      {
        summarizer: 'unavailable',
        writer: 'unavailable',
        rewriter: 'unavailable',
        prompt: 'unavailable',
      },
      { available: false }
    )
    const plan = planAiRun(
      { task: 'summarize', input: 'hello' },
      runEnv({ capabilities: caps, fallback: { available: false } })
    )
    expect(plan).toEqual({ kind: 'degraded', reason: 'no-capability' })
    // The write task has no local engine, but its native Writer API is
    // available here — it goes native, not degraded.
    expect(planAiRun({ task: 'write', input: 'hello' }, runEnv())).toEqual({
      kind: 'native',
      api: 'writer',
      streaming: false,
      timeoutMs: 30_000,
    })
    // Without the Writer API there is nothing to degrade to: typed verdict.
    const noWriter = detectCapabilities(
      {
        summarizer: 'available',
        writer: 'unavailable',
        rewriter: 'unavailable',
        prompt: 'available',
      },
      { available: true }
    )
    expect(
      planAiRun({ task: 'write', input: 'hello' }, runEnv({ capabilities: noWriter }))
    ).toEqual({ kind: 'degraded', reason: 'no-capability' })
  })

  it('the opt-in gate and the input guard answer typed degradations', () => {
    expect(planAiRun({ task: 'summarize', input: 'x' }, runEnv({ enabled: false }))).toEqual({
      kind: 'degraded',
      reason: 'disabled',
    })
    expect(planAiRun({ task: 'summarize', input: 'x'.repeat(200_001) }, runEnv())).toEqual({
      kind: 'degraded',
      reason: 'input-too-large',
    })
    expect(planAiRun({ task: 'summarize', input: '   ' }, runEnv())).toEqual({
      kind: 'degraded',
      reason: 'input-too-large',
    })
  })

  it('a downloadable-only path needs the explicit download first (consent gate on runs)', () => {
    const caps = detectCapabilities(
      {
        summarizer: 'downloadable',
        writer: 'unavailable',
        rewriter: 'unavailable',
        prompt: 'unavailable',
      },
      { available: false }
    )
    // No fallback engine either: the only path is a model the user has not
    // consented to download — the run degrades until the manager's explicit
    // download completes (run-time never downloads implicitly).
    const plan = planAiRun(
      { task: 'summarize', input: 'hello' },
      runEnv({ capabilities: caps, fallback: { available: false } })
    )
    expect(plan).toEqual({ kind: 'degraded', reason: 'consent-required' })
  })

  it('the resource governor can defer a run (battery / data saver)', () => {
    const plan = planAiRun(
      { task: 'summarize', input: 'hello' },
      runEnv({
        governor: { battery: { level: 0.1, charging: false }, saveData: false },
      })
    )
    expect(plan).toEqual({ kind: 'degraded', reason: 'governor-blocked' })
    const planData = planAiRun(
      { task: 'summarize', input: 'hello' },
      runEnv({ governor: { battery: null, saveData: true } })
    )
    expect(planData).toEqual({ kind: 'degraded', reason: 'governor-blocked' })
  })

  it('honors a caller timeout floor and streaming request', () => {
    const plan = planAiRun(
      { task: 'summarize', input: 'hello', streaming: true, timeoutMs: 5000 },
      runEnv()
    )
    expect(plan).toMatchObject({ kind: 'native', streaming: true, timeoutMs: 5000 })
    // Below the floor it clamps, never passes a 0/negative timeout down.
    const clamped = planAiRun({ task: 'summarize', input: 'hello', timeoutMs: 10 }, runEnv())
    expect(clamped).toMatchObject({ timeoutMs: 1000 })
  })
})

// ---------------------------------------------------------------------------
// The resource governor decision table
// ---------------------------------------------------------------------------

describe('M105 — resource governor', () => {
  it('defers on a low battery that is not charging', () => {
    expect(decideGovernor({ battery: { level: 0.19, charging: false }, saveData: false })).toEqual({
      ok: false,
      reason: 'battery-low',
    })
    // Charging, or above the line, never blocks.
    expect(decideGovernor({ battery: { level: 0.19, charging: true }, saveData: false })).toEqual({
      ok: true,
    })
    expect(decideGovernor({ battery: { level: 0.3, charging: false }, saveData: false })).toEqual({
      ok: true,
    })
    // An unknown battery (desktop without the API) does not block.
    expect(decideGovernor({ battery: null, saveData: false })).toEqual({ ok: true })
  })

  it('defers when the user asked the browser to save data', () => {
    expect(decideGovernor({ battery: null, saveData: true })).toEqual({
      ok: false,
      reason: 'data-saver',
    })
  })

  it('unloads an idle engine but never mid-run or mid-download', () => {
    expect(
      shouldIdleUnload({
        lastUsedAt: 1000,
        now: 1000 + 120_000,
        idleUnloadMs: 120_000,
        busy: false,
      })
    ).toBe(true)
    expect(
      shouldIdleUnload({
        lastUsedAt: 1000,
        now: 1000 + 119_000,
        idleUnloadMs: 120_000,
        busy: false,
      })
    ).toBe(false)
    expect(
      shouldIdleUnload({ lastUsedAt: 1000, now: 1000 + 500_000, idleUnloadMs: 120_000, busy: true })
    ).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Downloads: explicit consent AND a displayed size (acceptance criterion 2)
// ---------------------------------------------------------------------------

const ENGINE_MODEL: AiModelRecord = {
  id: 'engine:extractive',
  kind: 'engine',
  api: null,
  label: 'Local extractive summarizer',
  state: 'registered',
  bytes: 48_000,
  sha256: null,
  updatedAt: 0,
}

describe('M105 — downloads require explicit consent and show size', () => {
  it('refuses a download without explicit consent', () => {
    const res = planModelDownload(ENGINE_MODEL, { consent: false, sizeDisplayed: true })
    expect(res).toEqual({ ok: false, reason: 'consent-required' })
  })

  it('refuses a download whose size was not displayed to the user', () => {
    const res = planModelDownload(ENGINE_MODEL, { consent: true, sizeDisplayed: false })
    expect(res).toEqual({ ok: false, reason: 'size-must-be-shown' })
  })

  it('plans the download only when consent was given AND the size was shown', () => {
    const res = planModelDownload(ENGINE_MODEL, { consent: true, sizeDisplayed: true })
    expect(res).toEqual({
      ok: true,
      record: { ...ENGINE_MODEL, state: 'downloading', updatedAt: ENGINE_MODEL.updatedAt },
    })
  })

  it('unknown models, in-flight and already-ready downloads are refused', () => {
    expect(planModelDownload(undefined, { consent: true, sizeDisplayed: true })).toEqual({
      ok: false,
      reason: 'unknown-model',
    })
    expect(
      planModelDownload(
        { ...ENGINE_MODEL, state: 'downloading' },
        { consent: true, sizeDisplayed: true }
      )
    ).toEqual({ ok: false, reason: 'in-flight' })
    expect(
      planModelDownload({ ...ENGINE_MODEL, state: 'ready' }, { consent: true, sizeDisplayed: true })
    ).toEqual({ ok: false, reason: 'already-ready' })
  })

  it('browser-managed (native) models carry a null size and are marked unverifiable', () => {
    const native: AiModelRecord = {
      id: 'native:summarizer',
      kind: 'native',
      api: 'summarizer',
      label: 'Built-in Summarizer model',
      state: 'registered',
      bytes: null,
      sha256: null,
      updatedAt: 0,
    }
    // The consent + size gates apply equally (the UI shows the
    // browser-managed notice in place of a byte figure).
    expect(planModelDownload(native, { consent: true, sizeDisplayed: true })).toMatchObject({
      ok: true,
    })
    expect(planModelDownload(native, { consent: false, sizeDisplayed: true })).toEqual({
      ok: false,
      reason: 'consent-required',
    })
    // Verification: engine bundles hash-verify; native models are delegated.
    expect(verifyModelRecord(ENGINE_MODEL, 'deadbeef')).toBe('verified')
    expect(verifyModelRecord({ ...ENGINE_MODEL, sha256: 'deadbeef' }, 'cafebabe')).toBe(
      'hash-mismatch'
    )
    expect(verifyModelRecord(native, null)).toBe('browser-managed')
  })
})

// ---------------------------------------------------------------------------
// Egress: "no content leaves the device" (acceptance criterion 3)
// ---------------------------------------------------------------------------

describe('M105 — egress: no network calls during inference', () => {
  it('runs the fallback engine under a recording fetch and observes zero network calls', async () => {
    const calls: string[] = []
    const recorder = vi.fn(async (...args: unknown[]) => {
      calls.push(String(args[0]))
      throw new Error('network disabled in the inference sandbox')
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = recorder as typeof fetch
    try {
      const reply = runExtractiveEngine({
        task: 'summarize',
        input:
          'The observer hub schedules dirty roots. It batches mutations per frame. ' +
          'Lanes decide priority. Hidden roots pause. Counters record the cost.',
        maxSentences: 2,
      })
      expect(reply.ok).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(calls).toEqual([])
      expect(recorder).not.toHaveBeenCalled()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('static scan: the engine sources contain no network primitives', () => {
    const dir = path.resolve(import.meta.dirname, '../../src/features')
    const sources = ['ai-engine.ts', 'ai-engine-worker.ts']
    for (const name of sources) {
      const text = readFileSync(path.join(dir, name), 'utf8')
      for (const pattern of AI_EGRESS_BLOCKED_PATTERNS) {
        expect(text.includes(pattern), `${name} must not contain ${pattern}`).toBe(false)
      }
    }
  })
})

// ---------------------------------------------------------------------------
// The fallback engine (real, deterministic, local)
// ---------------------------------------------------------------------------

describe('M105 — extractive fallback engine', () => {
  it('summarizes deterministically, keeping original sentence order', () => {
    const input =
      'Vexel repairs truncated code blocks. The adapter knows the site DOM. ' +
      'Storage stays in the extension origin. Repair runs through pure stages.'
    const first = runExtractiveEngine({ task: 'summarize', input, maxSentences: 2 })
    const second = runExtractiveEngine({ task: 'summarize', input, maxSentences: 2 })
    expect(first).toEqual(second)
    if (!first.ok) throw new Error(first.message)
    const sentences = first.text.split(/(?<=[.!?])\s+/)
    expect(sentences.length).toBeLessThanOrEqual(2)
    // Every kept sentence comes from the input.
    for (const sentence of sentences) expect(input).toContain(sentence.trim())
  })

  it('degrades with typed reasons for unsupported tasks and empty input', () => {
    expect(runExtractiveEngine({ task: 'write', input: 'x' })).toMatchObject({
      ok: false,
      code: 'unsupported-task',
    })
    expect(runExtractiveEngine({ task: 'summarize', input: '   ' })).toMatchObject({
      ok: false,
      code: 'empty-input',
    })
  })

  it('lists every AI API in the probe matrix (the four built-in surfaces)', () => {
    const apis: AiApiId[] = ['summarizer', 'writer', 'rewriter', 'prompt']
    const caps = detectCapabilities(Object.fromEntries(apis.map((a) => [a, 'available'])), {
      available: false,
    })
    for (const api of apis) expect(caps[api]!.state).toBe('available')
  })
})
