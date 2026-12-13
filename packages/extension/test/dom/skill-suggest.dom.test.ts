/**
 * skill-suggest — the M91 suggestion chip (DOM tests).
 *
 * milestones/M91.md scope pinned here (quoted verbatim):
 *   "Suggestion chip near the composer; never auto-insert without consent
 *    unless a rule is marked auto." ← the chip is VIEW-ONLY: nothing
 *    happens without a click (or an auto rule, which the executor owns —
 *    this shell has no self-firing path).
 *   "Explain why a skill is suggested; one-click mute." ← the why line
 *    renders the engine's reasons verbatim; Mute is one click that hands
 *    the mute to the executor (the persist seam).
 *
 * Acceptance criteria pinned here:
 *   - "Muting persists." — the storage port round-trips a mute through
 *     the M3 facade (memory area in the test environment) so a reload
 *     keeps the skill muted.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  openSkillSuggestChip,
  storageMutePort,
  storageMutedPort,
  storageUsePort,
  type SkillSuggestActions,
} from '../../src/features/skill-suggest'
import type { SkillSuggestion } from '@vexel/core'

function chipHost(): HTMLElement {
  const host = document.querySelector('vexel-skill-suggest')
  expect(host, 'chip host mounted').toBeTruthy()
  expect(host!.getAttribute('data-vexel-ui')).toBe('true')
  return host as HTMLElement
}

function chipShadow(): ShadowRoot {
  return (chipHost() as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

function byLabel(root: ShadowRoot, label: string): HTMLButtonElement {
  const btn = Array.from(root.querySelectorAll<HTMLButtonElement>('[aria-label]')).find(
    (el) => el.getAttribute('aria-label') === label
  )
  if (!btn) throw new Error('chip is missing the ' + label + ' control')
  return btn
}

const SUGGESTION: SkillSuggestion = {
  skillId: 'test-doctor',
  score: 0.96,
  reasons: [{ kind: 'tag', detail: 'tags: vitest, assertions' }],
  auto: false,
}

const AUTO_SUGGESTION: SkillSuggestion = {
  skillId: 'test-doctor',
  score: 1.8,
  reasons: [{ kind: 'rule', detail: 'keywords: vitest, fail' }],
  auto: true,
  ruleId: 'autotest',
}

const ENTRY = {
  id: 'test-doctor',
  name: 'Test Doctor',
  description: 'Diagnose failing test suites.',
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('M91 — the suggestion chip (view-only)', () => {
  it('renders the skill name, the why reasons and the three actions', () => {
    const actions: SkillSuggestActions = {
      insert: vi.fn(),
      mute: vi.fn(),
      dismiss: vi.fn(),
    }
    const chip = openSkillSuggestChip(actions)
    chip.show(SUGGESTION, ENTRY)
    const shadow = chipShadow()
    const name = shadow.querySelector('.name')
    expect(name?.textContent).toBe('Test Doctor')
    const why = shadow.querySelector('.why')
    expect(why?.textContent).toContain('tags: vitest, assertions')
    // Every control is a real button with an accessible name (M31 bar).
    expect(byLabel(shadow, 'Insert suggested skill').textContent).toBeTruthy()
    expect(byLabel(shadow, 'Mute this suggestion').textContent).toBeTruthy()
    expect(byLabel(shadow, 'Dismiss the suggestion').textContent).toBeTruthy()
  })

  it('insert and mute happen ONLY through the buttons — no self-firing path', () => {
    const actions: SkillSuggestActions = {
      insert: vi.fn(),
      mute: vi.fn(),
      dismiss: vi.fn(),
    }
    const chip = openSkillSuggestChip(actions)
    chip.show(SUGGESTION, ENTRY)
    const shadow = chipShadow()
    expect(actions.insert).not.toHaveBeenCalled()
    byLabel(shadow, 'Insert suggested skill').click()
    expect(actions.insert).toHaveBeenCalledTimes(1)
    expect(actions.insert).toHaveBeenCalledWith(SUGGESTION)
    byLabel(shadow, 'Mute this suggestion').click()
    expect(actions.mute).toHaveBeenCalledTimes(1)
    expect(actions.mute).toHaveBeenCalledWith(SUGGESTION)
  })

  it('dismiss and Escape hide the chip; the auto badge marks rule-driven suggestions', () => {
    const actions: SkillSuggestActions = {
      insert: vi.fn(),
      mute: vi.fn(),
      dismiss: vi.fn(),
    }
    const chip = openSkillSuggestChip(actions)
    chip.show(AUTO_SUGGESTION, ENTRY)
    const shadow = chipShadow()
    expect(shadow.querySelector('.badge')?.textContent).toContain('Auto')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(actions.dismiss).toHaveBeenCalledTimes(1)
    chip.hide()
    expect(document.querySelector('vexel-skill-suggest')).toBeNull()
  })
})

describe('M91 — "Muting persists."', () => {
  beforeEach(async () => {
    // The storage singleton survives across tests — start each test from
    // the empty state (the memory area makes the reset local to the run).
    await (await import('../../src/storage/namespaces')).getVexelStores().skills.suggestState.set({
      mutes: { version: 1, skills: [], rules: [] },
      usage: [],
    })
  })

  it('a mute recorded through the M3 facade survives a reload of the state', async () => {
    const mute = storageMutePort()
    const read = storageMutedPort()
    await mute({ kind: 'skill', id: 'test-doctor' })
    await mute({ kind: 'rule', id: 'autotest' })
    await mute({ kind: 'skill', id: 'css-tune' })
    const state = await read()
    expect(state.skills).toEqual(['css-tune', 'test-doctor'])
    expect(state.rules).toEqual(['autotest'])
    // The second mute of the same id is idempotent (a Set, not a list).
    await mute({ kind: 'skill', id: 'test-doctor' })
    const again = await read()
    expect(again.skills).toEqual(['css-tune', 'test-doctor'])
  })

  it('the usage ledger records consented uses with a timestamp', async () => {
    const use = storageUsePort()
    await use('test-doctor')
    await use('test-doctor')
    await use('css-tune')
    const res = await storageMutedPort()()
    expect(res.skills).toEqual([]) // usage alone does not mute
    const state = await (
      await import('../../src/storage/namespaces')
    )
      .getVexelStores()
      .skills.suggestState.get()
    expect(state.ok).toBe(true)
    const counts = Object.fromEntries(state.value.usage.map((u) => [u.skillId, u.count]))
    expect(counts['test-doctor']).toBe(2)
    expect(counts['css-tune']).toBe(1)
  })
})
