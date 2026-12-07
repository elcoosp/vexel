/**
 * M0.3 (milestones/M0.md, BUG-30) — onboarding is AI-Mode-only, honest about
 * the real built-in skills, and an accessible dialog.
 *
 * M0.md BUG-30 pins:
 *   "Tour opens on every Google **search** page, not only AI Mode; step 1
 *   advertises `/explain-architecture` and `/fix-bug` which are **not
 *   built-in skills** (real ones: review-pr, debug-root-cause, architect,
 *   refactor-clean, test-suite, sql-perf). No `role="dialog"`/focus trap."
 *   → "Gate by AI-Mode detection; derive demo from `BUILTIN_SKILLS`; a11y."
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { isAiModeConversationUrl } from '../../src/features/ai-mode-url'
import { BUILTIN_SKILLS } from '../../src/features/builtin-skills'
import {
  initOnboarding,
  mountTips,
  openOnboardingModal,
  type TipsPorts,
} from '../../src/features/onboarding'
import type { SiteAdapter } from '../../src/adapters/types'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

function installChrome(onboarded: boolean): void {
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { id: 'test-ext' },
    storage: {
      local: {
        get: (keys: string[] | string, cb: (res: Record<string, unknown>) => void) => {
          queueMicrotask(() => cb(onboarded ? { vexel_onboarded_v1: true } : {}))
          void keys
        },
        set: () => undefined,
      },
    },
  }
}

describe('M0.3 BUG-30 — AI-Mode URL gate', () => {
  it('recognises AI Mode conversations and rejects plain search pages', () => {
    expect(isAiModeConversationUrl('https://www.google.com/search?q=x&udm=50')).toBe(true)
    expect(isAiModeConversationUrl('https://www.google.com/search?q=x&atvm=1')).toBe(true)
    expect(isAiModeConversationUrl('https://www.google.com/search?q=plain+web+search')).toBe(false)
    expect(isAiModeConversationUrl('https://www.google.com/imghp?q=x')).toBe(false)
    expect(isAiModeConversationUrl('about:blank')).toBe(false)
  })
})

describe('M0.3 BUG-30 — the tour opens only on AI Mode pages', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    installChrome(false)
  })

  it('does not open on a plain Google search page', async () => {
    const dispose = initOnboarding(() => {}, {
      href: 'https://www.google.com/search?q=web+search',
    })
    expect(dispose).toBeUndefined()
    await wait(800)
    expect(document.getElementById('vexel-onboarding-host')).toBeNull()
  })

  it('opens on an AI Mode page for a not-yet-onboarded profile', async () => {
    const dispose = initOnboarding(() => {}, {
      href: 'https://www.google.com/search?q=x&udm=50',
    })
    expect(dispose).toBeDefined()
    await wait(800)
    expect(document.getElementById('vexel-onboarding-host')).not.toBeNull()
  })
})

describe('M0.3 BUG-30 — dialog semantics and real skill demos', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    installChrome(false)
  })

  it('renders role=dialog with aria-modal and a label inside the shadow root', () => {
    openOnboardingModal(() => {})
    const host = document.getElementById('vexel-onboarding-host')
    expect(host).not.toBeNull()
    // M30 migration: the modal shell is the shared vx-dialog primitive —
    // the BUG-30 semantics (role, modal state, name) ride the primitive's
    // box; the tour renders its content as slotted light DOM.
    const dialog = host!.shadowRoot!.querySelector('vx-dialog')
    expect(dialog).not.toBeNull()
    const box = dialog!.shadowRoot!.querySelector('[part="dialog"]')
    expect(box?.getAttribute('role')).toBe('dialog')
    expect(box?.getAttribute('aria-modal')).toBe('true')
    expect(box?.getAttribute('aria-label')?.length ?? 0).toBeGreaterThan(0)
  })

  it('demo chips are real built-in skills, never invented ones', () => {
    openOnboardingModal(() => {})
    const host = document.getElementById('vexel-onboarding-host')
    const chips = Array.from(host!.shadowRoot!.querySelectorAll('vx-chip')).map(
      (c) => c.textContent || ''
    )
    expect(chips.length).toBeGreaterThan(0)
    const realNames = new Set(BUILTIN_SKILLS.map((s) => '/' + s.name))
    for (const chip of chips) expect(realNames.has(chip)).toBe(true)
    expect(chips).not.toContain('/explain-architecture')
    expect(chips).not.toContain('/fix-bug')
  })

  it('Escape finishes the tour; Tab does not', async () => {
    openOnboardingModal(() => {})
    const host = document.getElementById('vexel-onboarding-host')
    expect(host).not.toBeNull()
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    )
    expect(document.getElementById('vexel-onboarding-host')).not.toBeNull()
    // Escape flows through the primitive: vx-cancel → vx-close(reason
    // escape) → the tour finishes (persist + teardown).
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
    await wait(250)
    expect(document.getElementById('vexel-onboarding-host')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// M38 (milestones/M38.md) — onboarding v2: verifiable steps, re-open from
// the popup, contextual tips.
//
// M38.md scope lines pinned here (quoted verbatim):
//   "Gate by adapter detection; run once per profile with re-open from the
//    popup."
//   "Steps: try `/` on a built-in skill in a sandbox composer, connect a
//    folder or pair the bridge, learn shortcuts; each step verifies success."
//   "Contextual tips (max 1 per session, dismissible, never in streaming)."
// ---------------------------------------------------------------------------

/** Whether the tour's Next control is disabled (null when absent). */
function nextDisabled(): boolean | null {
  const host = document.getElementById('vexel-onboarding-host')
  const btn = host?.shadowRoot?.querySelector('vx-button.next')
  if (!btn) return null
  const inner = (btn as unknown as { button?: HTMLButtonElement }).button
  return inner ? inner.disabled : btn.hasAttribute('disabled')
}

function sandboxComposer(): HTMLTextAreaElement | null {
  const host = document.getElementById('vexel-onboarding-host')
  return host?.shadowRoot?.querySelector<HTMLTextAreaElement>('textarea.sandbox-composer') ?? null
}

describe('M38 — the sandbox composer verifies step 1', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    installChrome(false)
  })

  it('typing a real built-in skill verifies the step and unlocks Next', () => {
    openOnboardingModal(() => {})
    const box = sandboxComposer()
    expect(box).not.toBeNull()
    expect(nextDisabled()).toBe(true)
    box!.value = '/review-pr the retry loop breaks on 429'
    box!.dispatchEvent(new Event('input', { bubbles: true }))
    expect(nextDisabled()).toBe(false)
    const badge = document
      .getElementById('vexel-onboarding-host')!
      .shadowRoot!.querySelector('[data-verified="true"]')
    expect(badge).not.toBeNull()
  })

  it('typing a non-existent skill never verifies (BUG-30 stays impossible)', () => {
    openOnboardingModal(() => {})
    const box = sandboxComposer()!
    box.value = '/fix-bug'
    box.dispatchEvent(new Event('input', { bubbles: true }))
    expect(nextDisabled()).toBe(true)
  })

  it('the per-step skip escape ("Not now") unblocks Next without verifying', () => {
    openOnboardingModal(() => {})
    expect(nextDisabled()).toBe(true)
    const skipStep = document
      .getElementById('vexel-onboarding-host')!
      .shadowRoot!.querySelector('vx-button.not-now')
    expect(skipStep).not.toBeNull()
    skipStep!.click()
    expect(nextDisabled()).toBe(false)
  })
})

describe('M38 — re-open from the popup', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('the onboarding-open message opens the tour even for an onboarded profile', () => {
    const listeners: Array<(message: unknown) => void> = []
    ;(globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: {
        id: 'test-ext',
        onMessage: {
          addListener: (fn: (message: unknown) => void) => listeners.push(fn),
          removeListener: () => undefined,
        },
      },
      storage: {
        local: {
          get: (keys: string[] | string, cb: (res: Record<string, unknown>) => void) => {
            queueMicrotask(() => cb({ vexel_onboarded_v1: true }))
            void keys
          },
          set: () => undefined,
        },
      },
    }
    const dispose = initOnboarding(() => {}, {
      href: 'https://www.google.com/search?q=x&udm=50',
    })
    expect(dispose).toBeDefined()
    expect(document.getElementById('vexel-onboarding-host')).toBeNull()
    expect(listeners.length).toBe(1)
    listeners[0]({ type: 'onboarding-open' })
    expect(document.getElementById('vexel-onboarding-host')).not.toBeNull()
  })
})

describe('M38 — contextual tips (max 1 per session, never in streaming)', () => {
  it('the first completed turn shows one tip and the session cap stops the rest', () => {
    document.body.innerHTML = ''
    const shown: string[] = []
    const notify = (input: { title: string }): void => {
      shown.push(input.title)
    }
    let streaming = false
    const completions: Array<() => void> = []
    const adapter = {
      isStreaming: (): boolean => streaming,
      onTurnComplete: (cb: () => void): (() => void) => {
        completions.push(cb)
        return () => undefined
      },
    } as unknown as SiteAdapter
    const dispose = mountTips(notify, { adapter } as TipsPorts)
    try {
      expect(completions.length).toBe(1)
      streaming = true
      completions[0]()
      expect(shown.length).toBe(0)
      streaming = false
      completions[0]()
      expect(shown.length).toBe(1)
      completions[0]()
      expect(shown.length).toBe(1)
    } finally {
      dispose()
    }
  })

  it('without an adapter the mount still works (tips stay silent)', () => {
    document.body.innerHTML = ''
    let calls = 0
    const dispose = mountTips(() => {
      calls += 1
    })
    try {
      expect(calls).toBe(0)
    } finally {
      dispose()
    }
  })
})
