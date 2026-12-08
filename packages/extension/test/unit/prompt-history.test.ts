import { describe, expect, it } from 'vitest'

import { DEFAULT_SETTINGS } from '../../src/settings/schema'
import {
  PROMPT_HISTORY_MAX_ENTRIES,
  PROMPT_HISTORY_TEXT_MAX,
  applyRetention,
  diffPromptVersions,
  isHistoryEnabled,
  planCapture,
  planDelete,
  planFavorite,
  planFork,
  planSkillFromPrompt,
  searchHistory,
  type PromptHistoryEntry,
} from '../../src/features/prompt-history'
import { createSkillVerifier } from '../../src/features/sandbox-skill'

/**
 * M94 (milestones/M94.md) — prompt history and versioning, acceptance
 * criteria pinned verbatim:
 *   "Opt-in default off; data inventory updated."
 *   "Search < 50 ms over 10k prompts."
 *   "Convert-to-skill produces valid skill."
 * (The inventory update itself is enforced by privacy-inventory.test.ts;
 * this suite pins the pure semantics the store, the background handlers and
 * the panel share.)
 */

const T0 = 1_700_000_000_000

function entryOf(
  id: string,
  text: string,
  over: Partial<PromptHistoryEntry> = {}
): PromptHistoryEntry {
  return {
    id,
    versions: [{ text, at: T0 }],
    attachments: [],
    favorite: false,
    useCount: 1,
    createdAt: T0,
    lastUsedAt: T0,
    ...over,
  }
}

describe('M94 opt-in default off (acceptance 1)', () => {
  it('the history feature defaults to disabled in the settings schema', () => {
    expect(DEFAULT_SETTINGS.history.enabled).toBe(false)
  })

  it('isHistoryEnabled is true only for an explicit true (SEC-14 rule)', () => {
    expect(isHistoryEnabled(undefined)).toBe(false)
    expect(isHistoryEnabled(false)).toBe(false)
    expect(isHistoryEnabled('yes')).toBe(false)
    expect(isHistoryEnabled(true)).toBe(true)
  })
})

describe('M94 capture decision table', () => {
  it('creates a new entry for fresh text', () => {
    const res = planCapture([], { text: 'Explain the observer hub', attachments: [], now: T0 })
    expect(res.entries).toHaveLength(1)
    expect(res.entries[0]?.versions[0]?.text).toBe('Explain the observer hub')
    expect(res.capture.kind).toBe('created')
  })

  it('bumps an existing entry when the normalized text matches (dedupe, no version)', () => {
    const base = planCapture([], { text: 'Explain the observer hub', attachments: [], now: T0 })
    const again = planCapture(base.entries, {
      text: '  Explain   the observer hub  \n',
      attachments: [],
      now: T0 + 1000,
    })
    expect(again.entries).toHaveLength(1)
    expect(again.capture.kind).toBe('bumped')
    expect(again.entries[0]?.useCount).toBe(2)
    expect(again.entries[0]?.versions).toHaveLength(1)
    expect(again.entries[0]?.lastUsedAt).toBe(T0 + 1000)
  })

  it('appends a version when an edited re-run of an entry is captured', () => {
    const base = planCapture([], { text: 'Explain the observer hub', attachments: [], now: T0 })
    const id = base.entries[0]!.id
    const rerun = planCapture(base.entries, {
      text: 'Explain the observer hub and its dirty roots',
      attachments: [],
      now: T0 + 2000,
      reRunOfId: id,
    })
    expect(rerun.capture.kind).toBe('versioned')
    expect(rerun.entries[0]?.versions).toHaveLength(2)
    expect(rerun.entries[0]?.versions[1]?.text).toBe('Explain the observer hub and its dirty roots')
    expect(rerun.entries[0]?.useCount).toBe(2)
  })

  it('a re-run identical to the current version only bumps (no duplicate version)', () => {
    const base = planCapture([], { text: 'Same prompt', attachments: [], now: T0 })
    const id = base.entries[0]!.id
    const rerun = planCapture(base.entries, {
      text: 'Same prompt',
      attachments: [],
      now: T0 + 500,
      reRunOfId: id,
    })
    expect(rerun.capture.kind).toBe('bumped')
    expect(rerun.entries[0]?.versions).toHaveLength(1)
  })

  it('stores attachment descriptors only, never attachment content', () => {
    const res = planCapture([], {
      text: 'Review this',
      attachments: [{ name: 'plan.md', relPath: 'docs/plan.md', tokens: 120 }],
      now: T0,
    })
    expect(res.entries[0]?.attachments).toEqual([
      { name: 'plan.md', relPath: 'docs/plan.md', tokens: 120 },
    ])
  })

  it('caps stored text at PROMPT_HISTORY_TEXT_MAX with an ellipsis marker', () => {
    const long = 'x'.repeat(PROMPT_HISTORY_TEXT_MAX + 100)
    const res = planCapture([], { text: long, attachments: [], now: T0 })
    expect(res.entries[0]?.versions[0]?.text.length).toBe(PROMPT_HISTORY_TEXT_MAX)
    expect(res.entries[0]?.versions[0]?.text.endsWith('…')).toBe(true)
  })

  it('ignores blank captures', () => {
    const res = planCapture([], { text: '   \n\t ', attachments: [], now: T0 })
    expect(res.entries).toHaveLength(0)
    expect(res.capture.kind).toBe('skipped')
  })
})

describe('M94 search (acceptance 2: < 50 ms over 10k prompts)', () => {
  it('ranks substring matches and honors the favorites filter', () => {
    const entries = [
      entryOf('a', 'Explain the observer hub dirty roots'),
      entryOf('b', 'Write a Fibonacci function', { favorite: true }),
      entryOf('c', 'observer hub tests please', { lastUsedAt: T0 + 5000 }),
    ]
    const res = searchHistory(entries, 'observer hub', 'all', 10)
    expect(res.map((e) => e.id)).toEqual(['c', 'a']) // both match; fresher first
    const favs = searchHistory(entries, '', 'favorites', 10)
    expect(favs.map((e) => e.id)).toEqual(['b'])
    const recent = searchHistory(entries, '', 'all', 10)
    expect(recent[0]?.id).toBe('c')
  })

  it('searches 10k entries well under the 50 ms budget', () => {
    const entries: PromptHistoryEntry[] = Array.from({ length: 10_000 }, (_, i) =>
      entryOf('id' + i, 'Prompt number ' + i + ' about testing the ' + (i % 7) + 'th subsystem', {
        lastUsedAt: T0 + i * 1000,
        useCount: (i % 5) + 1,
      })
    )
    const t0 = performance.now()
    const res = searchHistory(entries, 'testing the 3th subsystem', 'all', 50)
    const elapsed = performance.now() - t0
    expect(res.length).toBeGreaterThan(0)
    expect(elapsed).toBeLessThan(50)
  })
})

describe('M94 versions, fork and retention', () => {
  it('diffs two versions line-by-line (same/added/removed)', () => {
    const diff = diffPromptVersions(
      ['Fix the bug', 'in the walker', 'today'].join('\n'),
      ['Fix the bug', 'in the repair walker', 'today', 'carefully'].join('\n')
    )
    expect(diff).toEqual([
      { kind: 'same', text: 'Fix the bug' },
      { kind: 'removed', text: 'in the walker' },
      { kind: 'added', text: 'in the repair walker' },
      { kind: 'same', text: 'today' },
      { kind: 'added', text: 'carefully' },
    ])
  })

  it('produces an empty diff for identical versions', () => {
    expect(diffPromptVersions('same', 'same')).toEqual([])
  })

  it('forks a new prompt from any version without mutating the source entry', () => {
    const base = planCapture([], { text: 'v1', attachments: [], now: T0 })
    const id = base.entries[0]!.id
    const edited = planCapture(base.entries, {
      text: 'v2 with edits',
      attachments: [],
      now: T0 + 1000,
      reRunOfId: id,
    })
    const fork = planFork(edited.entries, id, 0, T0 + 2000)
    expect(fork.forkId).not.toBe(id)
    const forked = fork.entries.find((e) => e.id === fork.forkId)!
    expect(forked.versions[0]?.text).toBe('v1')
    expect(forked.useCount).toBe(0)
    expect(forked.favorite).toBe(false)
    const source = fork.entries.find((e) => e.id === id)!
    expect(source.versions).toHaveLength(2)
  })

  it('favorites are pinned through the retention TTL but still capped', () => {
    const day = 24 * 60 * 60 * 1000
    const stale = entryOf('stale', 'old prompt', { lastUsedAt: T0 - 40 * day })
    const pinned = entryOf('pinned', 'important prompt', {
      favorite: true,
      lastUsedAt: T0 - 40 * day,
    })
    const fresh = entryOf('fresh', 'new prompt', { lastUsedAt: T0 - day })
    const kept = applyRetention([stale, pinned, fresh], T0, { retentionDays: 30, maxEntries: 10 })
    expect(kept.map((e) => e.id).sort()).toEqual(['fresh', 'pinned'])
    // The cap keeps favorites first, then most recently used.
    const many: PromptHistoryEntry[] = Array.from(
      { length: PROMPT_HISTORY_MAX_ENTRIES + 5 },
      (_, i) => entryOf('e' + i, 'prompt ' + i, { lastUsedAt: T0 + i })
    )
    const capped = applyRetention(many, T0, {
      retentionDays: 30,
      maxEntries: PROMPT_HISTORY_MAX_ENTRIES,
    })
    expect(capped).toHaveLength(PROMPT_HISTORY_MAX_ENTRIES)
    expect(capped.some((e) => e.id === 'e0')).toBe(false) // oldest dropped
  })

  it('deletes and favorites entries immutably', () => {
    const base = [entryOf('a', 'one'), entryOf('b', 'two')]
    expect(planDelete(base, 'a').map((e) => e.id)).toEqual(['b'])
    const faved = planFavorite(base, 'b', true)
    expect(faved.find((e) => e.id === 'b')?.favorite).toBe(true)
    expect(base.find((e) => e.id === 'b')?.favorite).toBe(false)
  })
})

describe('M94 convert-to-skill (acceptance 3)', () => {
  it('produces a palette-valid skill whose name passes the M38 verifier seam', () => {
    const base = planCapture([], {
      text: 'Review this diff for race conditions\n\nFocus on async boundaries.',
      attachments: [],
      now: T0,
    })
    const skill = planSkillFromPrompt(base.entries[0]!)
    // SkillItem contract (palette-ui.ts): metadata + local injectable content.
    expect(skill.id).toBeTruthy()
    expect(skill.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    expect(skill.name.length).toBeLessThanOrEqual(32)
    expect(skill.smartContent).toContain('Review this diff')
    expect(skill.smartLength).toBe(skill.smartContent.length)
    expect(skill.fullLength).toBe(skill.fullContent.length)
    expect(skill.refCount).toBe(0)
    // The M38 verifier over exactly the produced name must verify /<name>.
    const verifier = createSkillVerifier([skill.name])
    expect(verifier('/' + skill.name + ' with args')).toEqual({ ok: true, skill: skill.name })
    // And a foreign token must not verify (the honesty rule stays intact).
    expect(verifier('/not-a-skill').ok).toBe(false)
  })
})
