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
import { initOnboarding, openOnboardingModal } from '../../src/features/onboarding'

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
