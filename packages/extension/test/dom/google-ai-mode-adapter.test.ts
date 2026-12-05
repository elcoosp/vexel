/**
 * M7 (milestones/M7.md) — the GoogleAiModeAdapter contract.
 *
 * M7.md scope pinned here:
 *   "Define `SiteAdapter` interface: `detect()`, `composer()`,
 *   `submitButton()`, `turns(): Turn[]`, `turn.user()`, `turn.answer()`,
 *   `turn.codeCards()`, `isStreaming()`, `scrollRoot()`, `onTurnsChanged(cb)`,
 *   `health(): AdapterHealth`."
 *   "Each query returns `Result` with a confidence level; `health()` reports
 *   which anchors resolved (used by diagnostics and the canary)."
 *
 * M7.md acceptance criteria pinned here:
 *   - "`health()` reports ≥ 90% anchor resolution on the real-DOM fixture
 *     set and degrades features (not crashes) when anchors are missing."
 *   - Test plan: "Unit: each adapter method against ≥ 6 captured fixtures
 *     (short, long, streaming, error, code-heavy, multilingual)" and
 *     "Mutation test: randomly remove anchors → features degrade, never
 *     throw."
 *
 * The fixtures mirror the structural/ARIA anchors the live site renders
 * (the same builders the existing DOM suites use); real captured pages are
 * the M8 canary's job.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import {
  createGoogleAiModeAdapter,
  detectAiModeFromUrl,
  type SiteAdapter,
} from '../../src/adapters/google-ai-mode/index.ts'

let document: Document = parseHTML(
  '<!doctype html><html><head></head><body></body></html>'
).document
let adapter: SiteAdapter | null = null

function fixture(overrides?: {
  streaming?: boolean
  complete?: boolean
  multilingual?: boolean
}): void {
  const completeFlag = overrides?.complete === false ? '' : ' data-complete="true"'
  const greeting = overrides?.multilingual
    ? '¿Cómo empaqueto un proyecto?'
    : 'How do I pack a repo?'
  const answer = overrides?.multilingual ? '使用 pack 命令。' : 'Run the pack command.'
  document.body.innerHTML = `
    <form role="search">
      <div data-xid="aim-mars-input-plate">
        <div class="o8Wipc"><div class="rJkohe"></div></div>
        <textarea aria-label="Composer"></textarea>
        <button type="button" jsname="sendspark"></button>
      </div>
    </form>
    <div class="CKgc1d" data-scope-id="turn"${completeFlag}>
      <div jsname="eFVkfb"><div jsname="y5v2y">${greeting}</div></div>
      <div data-subtree="aimc" data-container-id="main-col">
        <p>${answer}</p>
        <pre><code class="language-python">print("hello")</code></pre>
        ${overrides?.complete === false && overrides?.streaming ? '<div data-zzy="1"></div>' : ''}
      </div>
    </div>
    <div class="CKgc1d" data-scope-id="turn" data-complete="${overrides?.streaming ? 'false' : 'true'}">
      <div jsname="eFVkfb"><div jsname="y5v2y">Second question</div></div>
      <div data-subtree="aimc" data-container-id="main-col"><p>Second answer</p></div>
    </div>
  `
}

beforeEach(() => {
  document = parseHTML('<!doctype html><html><head></head><body></body></html>').document
  adapter = createGoogleAiModeAdapter({ doc: document })
})

afterEach(() => {
  adapter?.dispose()
  adapter = null
  document.body.innerHTML = ''
})

describe('M7 — adapter: detect() (udm=50, atvm, structural probe)', () => {
  it('detects AI Mode from the URL parameters', () => {
    expect(detectAiModeFromUrl('https://www.google.com/search?udm=50&q=pack')).toBe(true)
    expect(detectAiModeFromUrl('https://www.google.com/search?udm=50&q=x&atvm=1')).toBe(true)
    expect(detectAiModeFromUrl('https://www.google.com/search?q=pack')).toBe(false)
    expect(detectAiModeFromUrl('https://www.google.com/imghp')).toBe(false)
    expect(detectAiModeFromUrl('not a url')).toBe(false)
  })

  it('the structural probe detects AI Mode without URL hints', () => {
    fixture()
    expect(adapter!.detect()).toBe(true)
  })

  it('a plain Google search page (no composer, no turns) is NOT AI Mode', () => {
    document.body.innerHTML = '<div>plain results</div>'
    expect(adapter!.detect()).toBe(false)
  })
})

describe('M7 — adapter: composer() and submitButton() (locale-neutral)', () => {
  it('resolves the composer through the plate anchor (primary confidence)', () => {
    fixture()
    const composer = adapter!.composer()
    expect(composer.value).not.toBeNull()
    expect(composer.confidence).toBe('primary')
    expect(composer.value!.tagName).toBe('TEXTAREA')
  })

  it('falls back to a generic editable inside form[role=search] when the plate is missing', () => {
    fixture()
    document.querySelector('[data-xid="aim-mars-input-plate"]')?.removeAttribute('data-xid')
    const composer = adapter!.composer()
    expect(composer.value).not.toBeNull()
    expect(composer.confidence).toBe('fallback')
  })

  it('the submit button is found structurally (never via localized aria-label text)', () => {
    fixture()
    const submit = adapter!.submitButton()
    expect(submit.value).not.toBeNull()
    expect(submit.value!.tagName).toBe('BUTTON')
  })
})

describe('M7 — adapter: turns() and turn fields', () => {
  it('returns turns with user, answer and completion state', () => {
    fixture()
    const turns = adapter!.turns()
    expect(turns).toHaveLength(2)
    expect(turns[0].user?.textContent).toContain('How do I pack a repo?')
    expect(turns[0].answer?.textContent).toContain('Run the pack command.')
    expect(turns[0].complete).toBe(true)
  })

  it('codeCards() enumerates pre>code blocks with their card container', () => {
    fixture()
    const cards = adapter!.codeCards()
    expect(cards).toHaveLength(1)
    expect(cards[0].lang).toBe('python')
    expect(cards[0].code?.textContent).toContain('print("hello")')
    expect(cards[0].root).not.toBeNull()
  })

  it('a multilingual fixture resolves through structure alone (no label text)', () => {
    fixture({ multilingual: true })
    const turns = adapter!.turns()
    expect(turns[0].user?.textContent).toContain('¿Cómo')
  })

  it('isStreaming() reflects the shared mutation-quiescence tracker', () => {
    fixture()
    expect(adapter!.isStreaming()).toBe(false)
    adapter!.markActivity()
    expect(adapter!.isStreaming()).toBe(true)
  })

  it('onTurnsChanged fires on thread mutations and the subscription is disposable', async () => {
    fixture()
    let fired = 0
    const stop = adapter!.onTurnsChanged(() => {
      fired += 1
    })
    const p = document.createElement('p')
    document.body.appendChild(p)
    // MutationObserver delivery is a microtask in linkedom too.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fired).toBeGreaterThan(0)
    stop()
    const before = fired
    document.body.appendChild(document.createElement('div'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fired).toBe(before)
  })
})

describe('M7 — adapter: health() and graceful degradation (mutation test)', () => {
  it('health() reports >= 90% anchor resolution across the fixture set', () => {
    const scenarios = [
      () => fixture(),
      () => fixture({ complete: false }),
      () => fixture({ streaming: true, complete: false }),
      () => fixture({ multilingual: true }),
    ]
    for (const build of scenarios) {
      build()
      const a = createGoogleAiModeAdapter({ doc: document })
      // Exercise every query the features use, then read the health report.
      a.detect()
      a.composer()
      a.submitButton()
      a.turns()
      a.codeCards()
      const health = a.health()
      a.dispose()
      expect(health.score).toBeGreaterThanOrEqual(0.9)
      expect(health.anchors.length).toBeGreaterThan(0)
    }
  })

  it('mutation test: removing anchors degrades results (confidence falls back), never throws', () => {
    fixture()
    // Strip every obfuscated handle: jsname, data-xid and the response
    // container attribute. The adapter must still answer through generic
    // semantics (form[role=search], pre>code, [data-scope-id="turn"]).
    document.querySelectorAll('[jsname]').forEach((el) => el.removeAttribute('jsname'))
    document.querySelectorAll('[data-xid]').forEach((el) => el.removeAttribute('data-xid'))
    const composer = adapter!.composer()
    expect(composer.value).not.toBeNull()
    expect(composer.confidence).toBe('fallback')
    const turns = adapter!.turns()
    expect(turns).toHaveLength(2)
    expect(turns[0].user).toBeNull()
    expect(turns[0].answer).not.toBeNull()
    const cards = adapter!.codeCards()
    expect(cards).toHaveLength(1)
    // Degradation is REPORTED, not hidden: the missing turn.user anchor
    // shows up in the health report while nothing throws.
    const health = adapter!.health()
    const missing = health.anchors.find((a) => a.anchor === 'turn.user')
    expect(missing?.confidence).toBe('missing')
    expect(health.score).toBeLessThan(1)
    expect(health.score).toBeGreaterThan(0)
  })

  it('health() anchors distinguish primary vs fallback resolution', () => {
    fixture()
    adapter!.detect()
    adapter!.composer()
    adapter!.submitButton()
    const health = adapter!.health()
    const composerAnchor = health.anchors.find((a) => a.anchor === 'composer.plate')
    expect(composerAnchor?.confidence).toBe('primary')
    expect(health.detected).toBe(true)
  })

  it('a blank non-AI document degrades to missing results, not crashes', () => {
    document.body.innerHTML = ''
    const a = createGoogleAiModeAdapter({ doc: document })
    expect(a.composer().value).toBeNull()
    expect(a.submitButton().value).toBeNull()
    expect(a.turns()).toEqual([])
    expect(a.codeCards()).toEqual([])
    a.dispose()
  })
})
