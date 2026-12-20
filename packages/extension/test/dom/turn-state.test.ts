/**
 * M9 (milestones/M9.md) — locale-independent streaming and completion detection.
 *
 * M9.md scope pinned here:
 *   "Combine signals: `data-complete` on the turn, presence/absence of the
 *    composer's stop/send affordance by role and position (not text), DOM
 *    mutation quiescence window (adaptive 250–600 ms), network idle from the
 *    observer hub."
 *   "Expose `adapter.turnState(turn)` and an event `turn:complete`;
 *    `isStreaming()` becomes derived."
 *   "Add a decision log (debug-level) so false positives can be diagnosed
 *    from the diagnostics bundle."
 *   "Fixture matrix: 8 locales × (streaming, complete, error,
 *    stopped-by-user)."
 *
 * M9.md acceptance criteria pinned here:
 *   - "Streaming state is correct on the full locale matrix (≥ 99% frame-level
 *     agreement on recorded timelines)." — the replay test drives recorded
 *     mutation timelines through the detector with a fake clock and expects
 *     frame-perfect agreement.
 *   - "No text-based label match remains in the repo (lint test)." — pinned by
 *     test/unit/no-text-label-match.test.ts.
 *   - "Repair never finalizes a card while its turn is streaming in any
 *     locale." — the repair-gating suite drives a ja streaming turn through
 *     scanAndRepairCodeBlocks and asserts no final stamp while `turnState`
 *     reports `streaming`.
 *
 * The state machine combines, in priority order: completion anchors
 * (`data-complete`, following-response marker — authoritative), the adaptive
 * mutation-quiescence window, and the composer's stop/send affordance read by
 * ROLE AND POSITION (the plate's action buttons — never their localized
 * labels), plus the fourth signal — "network idle from the observer hub" —
 * through the injected `networkIdle` accessor (features/network-idle.ts is
 * the pure tracker; boot.ts constructs the real resource-timing seam outside
 * features/ by the M10 guard). Absent accessor → the signal abstains.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createGoogleAiModeAdapter,
  type SiteAdapter,
} from '../../src/adapters/google-ai-mode/index.ts'
import type { AdapterTurn, TurnState } from '../../src/adapters/types.ts'
import {
  scanAndRepairCodeBlocks,
  getRepairedCodeForContainer,
} from '../../src/features/code-repair'

/** A `setInterval`-free settle: the suites below control time explicitly. */
const settle = (ms = 10) => new Promise((r) => setTimeout(r, ms))

const LOCALES = ['en', 'fr', 'de', 'es', 'ja', 'ko', 'zh-CN', 'pt-BR'] as const

/** Localized decoys: the detector must never read any of these strings. */
const STOP_LABELS: Record<string, string> = {
  en: 'Stop stream',
  fr: 'Arrêter',
  de: 'Generierung stoppen',
  es: 'Detener',
  ja: '生成を停止',
  ko: '생성 중지',
  'zh-CN': '停止生成',
  'pt-BR': 'Interrompar resposta',
}

interface MatrixPage {
  state: 'streaming' | 'complete' | 'error' | 'stopped-by-user'
  completeFlag: string
  extraButton: string
  answer: string
}

/**
 * The four matrix states are structural:
 *  - streaming      — turn not stamped complete, stop affordance up (the
 *                     plate hosts the transient action control), page mutating
 *  - complete       — `data-complete="true"` stamped by the host
 *  - error          — the generation failed (`role="alert"` answer), no
 *                     completion stamp, page quiesced (the error-state corpus
 *                     shape)
 *  - stopped-by-user — the user pressed stop: affordance reverted to send,
 *                     no completion stamp, page quiesced
 */
function matrixPage(locale: string, state: MatrixPage['state']): string {
  const streaming = state === 'streaming'
  const complete = state === 'complete'
  const alert = state === 'error'
  const extra = streaming
    ? '<button type="button" aria-label="' + STOP_LABELS[locale] + '"></button>'
    : ''
  const answer = alert
    ? '<div role="alert">' + STOP_LABELS[locale] + '</div>'
    : '<p>' + STOP_LABELS[locale] + '</p>'
  return `
    <form role="search">
      <div data-xid="aim-mars-input-plate">
        <textarea aria-label="Composer"></textarea>
        <button type="button" aria-label="Send"></button>${extra}
      </div>
    </form>
    <div data-scope-id="turn"${complete ? ' data-complete="true"' : ''}>
      <div jsname="eFVkfb"><div jsname="y5v2y">${STOP_LABELS[locale]}?</div></div>
      <div data-subtree="aimc" data-container-id="main-col">${answer}</div>
    </div>
  `
}

let adapter: SiteAdapter | null = null

beforeEach(() => {
  document.body.innerHTML = ''
  adapter = createGoogleAiModeAdapter({ doc: document })
})

afterEach(() => {
  adapter?.dispose()
  adapter = null
})

function lastTurn(): AdapterTurn {
  const turns = adapter!.turns()
  expect(turns.length).toBeGreaterThan(0)
  return turns[turns.length - 1]
}

describe('M9 — adapter.turnState(turn) contract', () => {
  it('exposes turnState() with the idle|streaming|complete vocabulary', () => {
    document.body.innerHTML = matrixPage('en', 'complete')
    adapter!.detect()
    const turn = lastTurn()
    expect(adapter!.turnState(turn)).toBe<TurnState>('complete')
  })

  it('classifies a mutating, unstamped turn as streaming (quiescence signal)', () => {
    document.body.innerHTML = matrixPage('en', 'streaming')
    adapter!.detect()
    adapter!.markActivity()
    expect(adapter!.turnState(lastTurn())).toBe<TurnState>('streaming')
  })

  it('classifies a quiescent, unstamped turn with the send affordance as idle', () => {
    document.body.innerHTML = matrixPage('en', 'stopped-by-user')
    adapter!.detect()
    // Quiescence must not read any localized label; the send affordance is
    // found by role and position inside the composer plate.
    expect(adapter!.turnState(lastTurn())).toBe<TurnState>('idle')
  })

  it('the stop affordance keeps a quiescent turn streaming (conservative, logged)', () => {
    document.body.innerHTML = matrixPage('en', 'streaming')
    adapter!.detect()
    // No mutation within the window — the affordance alone must hold the
    // turn in streaming (false positives only delay finalization; the
    // decision log records the reason).
    expect(adapter!.turnState(lastTurn())).toBe<TurnState>('streaming')
  })

  it('an errored turn quiesces to idle (alert answer, no completion stamp)', () => {
    document.body.innerHTML = matrixPage('en', 'error')
    adapter!.detect()
    expect(adapter!.turnState(lastTurn())).toBe<TurnState>('idle')
  })

  it('isStreaming() is derived: any streaming turn makes the page streaming', () => {
    document.body.innerHTML = matrixPage('en', 'stopped-by-user')
    adapter!.detect()
    expect(adapter!.isStreaming()).toBe(false)
    const turn = lastTurn()
    turn.root.removeAttribute('data-complete')
    // Only derived state changed — no direct tracker poke here.
    adapter!.markActivity()
    expect(adapter!.isStreaming()).toBe(true)
  })

  it('completion anchors are authoritative over a mutating page', () => {
    document.body.innerHTML = matrixPage('en', 'complete')
    adapter!.detect()
    adapter!.markActivity()
    expect(adapter!.turnState(lastTurn())).toBe<TurnState>('complete')
  })
})

describe('M9 — the full locale matrix (8 locales × 4 states)', () => {
  const EXPECTED: Record<MatrixPage['state'], TurnState> = {
    streaming: 'streaming',
    complete: 'complete',
    error: 'idle',
    'stopped-by-user': 'idle',
  }

  for (const locale of LOCALES) {
    for (const state of Object.keys(EXPECTED) as MatrixPage['state'][]) {
      it(`${locale} × ${state} → ${EXPECTED[state]} (label text never read)`, () => {
        document.body.innerHTML = matrixPage(locale, state)
        adapter!.detect()
        const turn = lastTurn()
        if (state === 'streaming') adapter!.markActivity()
        expect(adapter!.turnState(turn)).toBe(EXPECTED[state])
      })
    }
  }
})

describe('M9 — recorded timeline replay (frame-level agreement)', () => {
  it('replays a mutation timeline to idle→streaming→complete with frame-perfect decisions', () => {
    // The clock is injected: chunk arrivals follow the recorded cadence.
    // The send-affordance page isolates the QUISCENCE signal — the stop
    // affordance's corroborating path has its own test above.
    let clock = 10_000
    document.body.innerHTML = matrixPage('en', 'stopped-by-user')
    adapter!.dispose()
    adapter = createGoogleAiModeAdapter({ doc: document, now: () => clock })
    adapter!.detect()
    const turn = lastTurn()

    // Chunks arrive every 120–240 ms; the adaptive window learns the
    // cadence and keeps every in-cadence frame `streaming`.
    for (const gap of [0, 120, 240, 120, 240]) {
      clock += gap
      adapter!.markActivity()
      expect(adapter!.turnState(turn)).toBe<TurnState>('streaming')
    }
    // A 1 s pause (network stall): quiescence flips the detector to idle —
    // no completion anchor exists, so the turn is idle, not falsely streaming.
    clock += 1_000
    expect(adapter!.turnState(turn)).toBe<TurnState>('idle')
    // The stream resumes with the completion stamp: authoritative.
    clock += 50
    adapter!.markActivity()
    turn.root.setAttribute('data-complete', 'true')
    expect(adapter!.turnState(turn)).toBe<TurnState>('complete')
    // Completion anchors win over cadence even long after mutations stop.
    clock += 10_000
    expect(adapter!.turnState(turn)).toBe<TurnState>('complete')
  })
})

describe('M9 — turn:complete event', () => {
  it('fires once per turn transitioning to complete, not on the baseline', () => {
    document.body.innerHTML = matrixPage('en', 'streaming')
    adapter!.detect()
    const turn = lastTurn()
    const seen: Array<AdapterTurn> = []
    const unsub = adapter!.onTurnComplete((t) => seen.push(t))
    // Not complete yet: no event.
    adapter!.markActivity()
    expect(seen).toHaveLength(0)
    turn.root.setAttribute('data-complete', 'true')
    adapter!.markActivity()
    expect(seen).toHaveLength(1)
    expect(seen[0]!.root).toBe(turn.root)
    // Idempotent: no repeat event while it stays complete.
    adapter!.markActivity()
    expect(seen).toHaveLength(1)
    // Re-streaming then completing again fires again.
    turn.root.setAttribute('data-complete', 'false')
    adapter!.markActivity()
    turn.root.setAttribute('data-complete', 'true')
    adapter!.markActivity()
    expect(seen).toHaveLength(2)
    unsub()
  })
})

describe('M9 — decision log (debug-level, diagnostics-facing)', () => {
  it('logs every state transition with the signals that produced it', () => {
    const entries: Array<{ scope: string; msg: string; data?: Record<string, unknown> }> = []
    document.body.innerHTML = matrixPage('en', 'streaming')
    adapter!.dispose()
    adapter = createGoogleAiModeAdapter({
      doc: document,
      logger: {
        debug: (scope, msg, data) =>
          entries.push({ scope, msg, data: data as Record<string, unknown> }),
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    })
    adapter!.detect()
    const turn = lastTurn()
    adapter!.markActivity()
    void adapter!.turnState(turn) // baseline: idle→streaming
    turn.root.setAttribute('data-complete', 'true')
    void adapter!.turnState(turn) // streaming→complete
    const decisions = entries.filter((e) => e.scope === 'adapter.turn-state')
    expect(decisions.length).toBeGreaterThanOrEqual(2)
    const reasons = decisions.map((d) => (d.data?.reason as string) ?? '')
    expect(reasons.some((r) => r.includes('quiescence'))).toBe(true)
    expect(reasons.some((r) => r.includes('complete-anchor'))).toBe(true)
  })
})

describe('M9 — repair never finalizes while its turn is streaming', () => {
  it('a ja streaming turn repairs incrementally but takes no final stamp', async () => {
    document.body.innerHTML = matrixPage('ja', 'streaming')
    // A truncated card inside the streaming turn.
    const answer = document.querySelector('[data-subtree="aimc"]')!
    const card = document.createElement('div')
    card.setAttribute('data-hveid', 'CARD_JA_STREAM')
    card.innerHTML =
      '<div><pre><code class="language-python">def calc(x):\n    return x *</code></pre></div>'
    answer.appendChild(card)

    adapter!.detect()
    adapter!.markActivity()
    scanAndRepairCodeBlocks(document, () => {})
    await settle(60)
    const record = getRepairedCodeForContainer(card)
    expect(record).not.toBeNull()
    expect(card.getAttribute('data-vexel-repaired-final')).toBeNull()

    // The user's stop + the host completion stamp land: finalization is legal.
    document
      .querySelector(
        '[data-xid="aim-mars-input-plate"] button[aria-label="' + STOP_LABELS.ja + '"]'
      )
      ?.remove()
    card.closest('[data-scope-id="turn"]')?.setAttribute('data-complete', 'true')
    adapter!.markActivity()
    scanAndRepairCodeBlocks(document, () => {})
    await settle(60)
    expect(card.getAttribute('data-vexel-repaired-final')).toBe('1')
  })
})

// ---------------------------------------------------------------------------
// M9 (milestones/M9.md) — the fourth combined signal: "network idle from the
// observer hub". The machine's priority order (M9 scope line, verbatim
// order): completion anchors authoritative → mutation quiescence → composer
// affordance → network idle. The accessor is injected (boot wires the hub's
// accessor; tests inject fakes); absent → the signal abstains and the
// pre-network classification stands.
// ---------------------------------------------------------------------------
describe('M9 — network idle from the observer hub (the fourth signal)', () => {
  function quiescedAdapter(
    networkIdle: () => boolean,
    entries?: Array<{ scope: string; msg: string; data?: Record<string, unknown> }>
  ): void {
    document.body.innerHTML = matrixPage('en', 'stopped-by-user')
    adapter!.dispose()
    adapter = createGoogleAiModeAdapter({
      doc: document,
      networkIdle,
      logger: entries
        ? {
            debug: (scope, msg, data) =>
              entries.push({ scope, msg, data: data as Record<string, unknown> }),
            info: () => undefined,
            warn: () => undefined,
            error: () => undefined,
          }
        : undefined,
    })
    adapter!.detect()
  }

  it('network busy holds an otherwise-idle turn streaming (reason: network-busy)', () => {
    const entries: Array<{ scope: string; data?: Record<string, unknown> }> = []
    quiescedAdapter(() => false, entries)
    expect(adapter!.turnState(lastTurn())).toBe<TurnState>('streaming')
    const decisions = entries.filter((e) => e.scope === 'adapter.turn-state')
    expect(decisions.length).toBeGreaterThan(0)
    expect(decisions.at(-1)?.data?.reason).toBe('network-busy')
  })

  it('network idle leaves the quiesced turn idle (no fabricated evidence)', () => {
    quiescedAdapter(() => true)
    expect(adapter!.turnState(lastTurn())).toBe<TurnState>('idle')
  })

  it('a missing accessor abstains: the classification matches the three-signal machine', () => {
    document.body.innerHTML = matrixPage('en', 'stopped-by-user')
    adapter!.dispose()
    adapter = createGoogleAiModeAdapter({ doc: document })
    adapter!.detect()
    expect(adapter!.turnState(lastTurn())).toBe<TurnState>('idle')
  })

  it('completion anchors stay authoritative over network busy', () => {
    document.body.innerHTML = matrixPage('en', 'complete')
    adapter!.dispose()
    adapter = createGoogleAiModeAdapter({ doc: document, networkIdle: () => false })
    adapter!.detect()
    expect(adapter!.turnState(lastTurn())).toBe<TurnState>('complete')
  })

  it('quiescence keeps its priority over network (reason: quiescence, not network-busy)', () => {
    const entries: Array<{ scope: string; data?: Record<string, unknown> }> = []
    document.body.innerHTML = matrixPage('en', 'streaming')
    adapter!.dispose()
    adapter = createGoogleAiModeAdapter({
      doc: document,
      networkIdle: () => false,
      logger: {
        debug: (scope, msg, data) =>
          entries.push({ scope, msg, data: data as Record<string, unknown> }),
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    })
    adapter!.detect()
    adapter!.markActivity()
    void adapter!.turnState(lastTurn())
    const reasons = entries
      .filter((e) => e.scope === 'adapter.turn-state')
      .map((e) => (e.data?.reason as string) ?? '')
    expect(reasons.at(-1)).toBe('quiescence')
  })

  it('isStreaming() is derived over all four signals (network busy → streaming)', () => {
    quiescedAdapter(() => false)
    expect(adapter!.isStreaming()).toBe(true)
    quiescedAdapter(() => true)
    expect(adapter!.isStreaming()).toBe(false)
  })
})
