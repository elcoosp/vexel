/**
 * prompt-lint-card — the M114 send-time interception + findings card (DOM
 * tests).
 *
 *   M114 (milestones/M114.md): "Send-time interception through adapter with
 *   non-blocking default." / "Rule engine with severities and quick fixes."
 *
 * Acceptance criteria pinned here (quoted verbatim from M114.md):
 *   - "Blocking rules prevent send only when configured." → with every rule
 *     at its default 'warn' the submit click is NEVER prevented (the send
 *     proceeds, findings ride a toast); with `lint.secrets: 'block'` the
 *     capture-phase listener calls preventDefault + stopPropagation and the
 *     card opens.
 *   - "Quick fixes applied atomically and undoable." → the Redact fix
 *     writes the WHOLE redacted text through the composer seam in ONE write
 *     (one input event), and the card's Undo restores the `before` text
 *     verbatim.
 *
 * The settings ride the real controller over an in-memory storage port
 * (the settings-virtualization.test.ts seam); the interception runs through
 * initPromptLint with the same document-level capture listeners the M94
 * capture seam uses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiteAdapter } from '../../src/adapters/types'
import {
  closePromptLintCard,
  getOpenPromptLintCard,
  initPromptLint,
  lintConfigFromSettings,
  adapterAttachments,
  lintFindingsSummary,
  openPromptLintCard,
  planPromptInterception,
  setPromptLintPiiDetector,
} from '../../src/features/prompt-lint-card'
import { detectPii, makeThreadPiiDetector } from '../../src/features/pii-redact'
import { initLiveSettings } from '../../src/settings/store'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'

const SECRET = 'AWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2'
const DRAFT = 'Deploy the staging worker. The credential is ' + SECRET + '. Check why it fails.'

/** An in-memory storage port so the settings controller runs without Chrome. */
function memoryPorts(initial: Record<string, unknown> = {}) {
  const raw = initial
  return {
    area: {
      async get(key: string) {
        return raw[key]
      },
      async set(key: string, value: unknown) {
        raw[key] = value
      },
      async remove(key: string) {
        delete raw[key]
      },
      onChange() {
        return () => undefined
      },
    },
  }
}

/** A contenteditable composer + structural submit button (no label text). */
function adapterWithDraft(draft: string, withAttachments = false): SiteAdapter {
  const composer = document.createElement('div')
  composer.contentEditable = 'true'
  composer.textContent = draft
  const submit = document.createElement('button')
  const tray = document.createElement('div')
  document.body.append(composer, submit, tray)
  const adapter = {
    detect: () => true,
    composer: () => ({ ok: true as const, value: composer }),
    submitButton: () => ({ ok: true as const, value: submit }),
    attachments: () =>
      withAttachments
        ? [
            {
              root: tray,
              name: 'huge.log',
              file: new File(['x'.repeat(40_000)], 'huge.log'),
              removeControl: null,
            },
          ]
        : [],
  }
  return adapter as unknown as SiteAdapter
}

function featureCtx(adapter: SiteAdapter) {
  const notify = vi.fn()
  return {
    ctx: {
      settings: undefined as unknown as never,
      log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
      rpc: vi.fn(),
      adapter,
      scheduler: (fn: () => void) => fn(),
      ui: { notify },
    } as unknown as Parameters<typeof initPromptLint>[0],
    notify,
  }
}

/** Dispatch a cancelable click on the submit button (capture phase). */
function clickSubmit(submit: HTMLElement): { prevented: boolean } {
  const ev = new Event('click', { bubbles: true, cancelable: true, composed: true })
  submit.dispatchEvent(ev)
  return { prevented: ev.defaultPrevented }
}

describe('M114 — the settings → config mapping', () => {
  it('lintConfigFromSettings maps the lint.* section 1:1 (defaults warn, nothing blocking)', () => {
    const config = lintConfigFromSettings(DEFAULT_SETTINGS)
    expect(config.modes).toEqual({
      secrets: 'warn',
      pii: 'warn',
      oversized: 'warn',
      'missing-context': 'warn',
    })
    expect(config.maxPromptChars).toBe(32768)
  })

  it('adapterAttachments maps file-backed chips to sizes, unknown files to 0', () => {
    const adapter = adapterWithDraft('', true)
    const sizes = adapterAttachments(adapter)
    expect(sizes).toEqual([{ name: 'huge.log', chars: 40_000 }])
    const bare = adapterAttachments(adapterWithDraft('', false))
    expect(bare).toEqual([])
  })

  it('lintFindingsSummary renders the rule ×count shape', () => {
    expect(
      lintFindingsSummary([
        { ruleId: 'secrets', code: 'a', severity: 'warn', where: 'l', masked: '', docsSlug: 'd' },
        { ruleId: 'secrets', code: 'b', severity: 'warn', where: 'l', masked: '', docsSlug: 'd' },
        { ruleId: 'pii', code: 'name', severity: 'warn', where: 'l', masked: '', docsSlug: 'd' },
      ])
    ).toBe('secrets ×2, pii')
  })
})

describe('M114 — planPromptInterception (the seam the listeners call)', () => {
  it('answers null without an adapter, an empty composer or a disabled linter', () => {
    expect(planPromptInterception(undefined, DEFAULT_SETTINGS)).toBe(null)
    const empty = adapterWithDraft('')
    expect(planPromptInterception(empty, DEFAULT_SETTINGS)).toBe(null)
    const adapter = adapterWithDraft(DRAFT)
    const disabled = {
      ...DEFAULT_SETTINGS,
      lint: { ...DEFAULT_SETTINGS.lint, enabled: false },
    }
    expect(planPromptInterception(adapter, disabled)).toBe(null)
  })

  it('default modes are non-blocking: findings answer, the send rides along', () => {
    const adapter = adapterWithDraft(DRAFT)
    const plan = planPromptInterception(adapter, DEFAULT_SETTINGS)
    expect(plan).not.toBe(null)
    expect(plan!.decision.action).toBe('send')
    expect(plan!.decision.content).toBe(DRAFT)
    expect(plan!.decision.findings.map((f) => f.ruleId)).toContain('secrets')
  })

  it("lint.secrets 'block' turns the same draft into a blocked decision", () => {
    const adapter = adapterWithDraft(DRAFT)
    const settings = {
      ...DEFAULT_SETTINGS,
      lint: { ...DEFAULT_SETTINGS.lint, secrets: 'block' as const },
    }
    const plan = planPromptInterception(adapter, settings)
    expect(plan!.decision.action).toBe('blocked')
    expect(plan!.decision.content).toBe('')
  })
})

describe('M114 — the interception listeners (acceptance: blocking only when configured)', () => {
  let dispose: (() => void) | undefined
  let disposeSettings: (() => void) | undefined

  beforeEach(() => {
    document.body.innerHTML = ''
    dispose = undefined
    disposeSettings = undefined
  })

  afterEach(() => {
    dispose?.()
    disposeSettings?.()
    closePromptLintCard()
    document.body.innerHTML = ''
  })

  it('defaults never prevent the send — warn findings ride the notify toast', async () => {
    const settings = initLiveSettings({ ports: memoryPorts() })
    await settings.ready()
    void settings
    const adapter = adapterWithDraft(DRAFT)
    const { ctx, notify } = featureCtx(adapter)
    dispose = initPromptLint(ctx)
    const submit = adapter.submitButton().value as HTMLElement
    const result = clickSubmit(submit)
    expect(result.prevented).toBe(false)
    expect(getOpenPromptLintCard()).toBe(null)
    expect(notify).toHaveBeenCalled()
    const input = notify.mock.calls[0]?.[0] as {
      kind: string
      actions: { label: string; run: () => void }[]
    }
    expect(input.kind).toBe('warning')
    expect(input.actions.length).toBeGreaterThan(0)
  })

  it("lint.secrets 'block' prevents the send in the capture phase and opens the card", async () => {
    const settings = initLiveSettings({ ports: memoryPorts() })
    await settings.ready()
    void settings
    await settings.applyPatch({ lint: { secrets: 'block' } })
    const adapter = adapterWithDraft(DRAFT)
    const { ctx } = featureCtx(adapter)
    dispose = initPromptLint(ctx)
    const submit = adapter.submitButton().value as HTMLElement
    const result = clickSubmit(submit)
    expect(result.prevented).toBe(true)
    const handle = getOpenPromptLintCard()
    expect(handle).not.toBe(null)
    // The card carries the blocked finding with its explanation.
    const card = document.querySelector('vexel-prompt-lint')
    expect(card?.shadowRoot?.querySelectorAll('.finding').length).toBeGreaterThan(0)
  })
})

describe('M114 — the card fixes (acceptance: atomic + undoable)', () => {
  afterEach(() => {
    closePromptLintCard()
    setPromptLintPiiDetector(null)
    document.body.innerHTML = ''
  })

  function composerOf(adapter: SiteAdapter): HTMLElement {
    return adapter.composer().value as HTMLElement
  }

  function inputEventCount(el: HTMLElement): () => number {
    let count = 0
    el.addEventListener('input', () => (count += 1))
    return () => count
  }

  it('Redact secrets writes the whole fixed text in ONE write; Undo restores verbatim', () => {
    const adapter = adapterWithDraft(DRAFT)
    const composer = composerOf(adapter)
    const writes = inputEventCount(composer)
    const decision = {
      action: 'blocked' as const,
      content: '',
      findings: [
        {
          ruleId: 'secrets' as const,
          code: 'aws-access-key-id',
          severity: 'block' as const,
          where: 'line 1',
          masked: 'AKIA••••••••••2Q',
          docsSlug: 'prompt-lint#secrets',
          fix: { kind: 'redact-secrets' as const },
        },
      ],
    }
    openPromptLintCard({ adapter, notify: vi.fn() }, DRAFT, decision)
    const shadow = document.querySelector('vexel-prompt-lint')!.shadowRoot!
    const fixBtn = [...shadow.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Redact')
    )
    expect(fixBtn).toBeTruthy()
    fixBtn!.dispatchEvent(new Event('click', { bubbles: true, composed: true, cancelable: true }))
    // ONE input event = ONE composer write (atomic).
    expect((composer.textContent ?? '').includes(SECRET)).toBe(false)
    expect(composer.textContent).toContain('<REDACTED:aws-access-key-id>')
    expect(writes()).toBe(1)
    // The re-lint after the fix re-rendered the card (no stale findings).
    expect(shadow.querySelectorAll('.finding').length).toBeGreaterThan(0)
    // Undo restores the ORIGINAL text verbatim.
    const undoBtn = shadow.querySelector('[data-vexel-undo]')
    expect(undoBtn).toBeTruthy()
    undoBtn!.dispatchEvent(new Event('click', { bubbles: true, composed: true, cancelable: true }))
    expect(composer.textContent).toBe(DRAFT)
  })

  it('the M115 per-item override: unchecking a PII finding skips its redaction', () => {
    const DRAFT_WITH_PII = 'Email jane.doe@example-corp.io or call +1 415 555 0132.'
    const adapter = adapterWithDraft(DRAFT_WITH_PII)
    const composer = composerOf(adapter)
    const writes = inputEventCount(composer)
    // The decision rides the REAL detection — the refs are the live ids.
    const detection = detectPii(DRAFT_WITH_PII)
    const decision = {
      action: 'blocked' as const,
      content: '',
      findings: detection.findings.map((f) => ({
        ruleId: 'pii' as const,
        code: f.kind,
        severity: 'warn' as const,
        where: f.where,
        masked: f.masked,
        docsSlug: 'prompt-lint#pii',
        fix: { kind: 'redact-pii' as const },
        ref: f.id,
      })),
    }
    expect(decision.findings.length).toBe(2)
    // The thread detector is normally installed by initPromptLint; the
    // card tests open the card directly, so install it here.
    setPromptLintPiiDetector(makeThreadPiiDetector())
    openPromptLintCard({ adapter, notify: vi.fn() }, DRAFT_WITH_PII, decision)
    const shadow = document.querySelector('vexel-prompt-lint')!.shadowRoot!
    // The per-item override renders a checkbox per PII finding.
    const boxes = [...shadow.querySelectorAll<HTMLInputElement>('[data-vexel-pii-ref]')]
    expect(boxes.length).toBe(2)
    // Uncheck the phone finding — the override is the user's say.
    const phoneBox = boxes.find((b) =>
      (b.getAttribute('data-vexel-pii-ref') ?? '').startsWith('phone:')
    )!
    expect(phoneBox).toBeTruthy()
    phoneBox!.checked = false
    const fixBtn = [...shadow.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Redact personal data')
    )
    expect(fixBtn).toBeTruthy()
    fixBtn!.dispatchEvent(new Event('click', { bubbles: true, composed: true, cancelable: true }))
    // Only the CHECKED finding was redacted; the phone stayed verbatim.
    expect(composer.textContent).toContain('<EMAIL_1>')
    expect(composer.textContent).toContain('+1 415 555 0132')
    expect(writes()).toBe(1)
  })

  it("'Send anyway' closes the card and lets the next send through", async () => {
    const settings = initLiveSettings({ ports: memoryPorts() })
    await settings.ready()
    await settings.applyPatch({ lint: { secrets: 'block' } })
    const adapter = adapterWithDraft(DRAFT)
    const { ctx } = featureCtx(adapter)
    const disposeLint = initPromptLint(ctx)
    try {
      const submit = adapter.submitButton().value as HTMLElement
      expect(clickSubmit(submit).prevented).toBe(true)
      const shadow = document.querySelector('vexel-prompt-lint')!.shadowRoot!
      const anyway = [...shadow.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Send anyway')
      )
      expect(anyway).toBeTruthy()
      anyway!.dispatchEvent(new Event('click', { bubbles: true, composed: true, cancelable: true }))
      expect(getOpenPromptLintCard()).toBe(null)
      // The override is one-shot: the NEXT send is not prevented.
      expect(clickSubmit(submit).prevented).toBe(false)
    } finally {
      disposeLint()
    }
  })
})
