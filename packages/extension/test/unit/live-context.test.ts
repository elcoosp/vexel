/**
 * M100 — the live-context model suite (pure half), quoting the row:
 * "Subscribe to files/packs and offer one-click update attachments or
 * send-only-the-diff for changed files during an ongoing conversation."
 * Pinned: the thread key, the version cache, the nudge aggregation
 * ("N files changed since attached", deduped per path), the delta plan
 * ("Delta attachments reproduce current file when applied to the old
 * version" — apply the composed body's delta to the base) and the
 * refresh fallback (the line-budget refusal).
 */
import { describe, expect, it } from 'vitest'
import { applyLineDelta } from '@vexel/core'
import { unfence } from '@vexel/core'
import {
  emptyLiveContextState,
  liveThreadKeyFromLocation,
  planAttachDiffs,
  planNudgeCard,
  planRefresh,
  planSubscribeParams,
  withAttachedVersions,
  withMuted,
  type LiveNudge,
} from '../../src/features/live-context.ts'

const BASE = 'export const answer = 42\nfunction main() {}\n'
const state0 = emptyLiveContextState('live:/search?udm=50')
const state = withAttachedVersions(state0, [
  { relPath: 'src/index.ts', content: BASE },
  { relPath: 'a.ts', content: 'const a = 1\n' },
  { relPath: 'b.ts', content: 'const b = 2\n' },
])

const nudge = (relPath: string, kind: LiveNudge['kind'] = 'changed'): LiveNudge => ({
  threadKey: 'live:/search?udm=50',
  relPath,
  kind,
  hasVersion: true,
})

describe('M100 live-context model', () => {
  it('derives the thread key from the conversation URL', () => {
    expect(liveThreadKeyFromLocation({ pathname: '/search', search: '?udm=50&q=x' })).toBe(
      'live:/search?udm=50&q=x'
    )
    expect(planSubscribeParams(state)).toEqual({
      threadKey: 'live:/search?udm=50',
      relPaths: ['src/index.ts', 'a.ts', 'b.ts'], // insertion order (the cache preserves it)
    })
  })

  it('aggregates nudges: dedupe per path, sorted, delta eligibility', () => {
    const plan = planNudgeCard(state, [nudge('b.ts'), nudge('a.ts'), nudge('a.ts')])
    expect(plan.count).toBe(2)
    expect(plan.items.map((i) => i.relPath)).toEqual(['a.ts', 'b.ts'])
    expect(plan.items.every((i) => i.hasVersion && i.deltaEligible)).toBe(true) // both paths cached
    // A path without a cached base is refresh-only.
    const bare = planNudgeCard(emptyLiveContextState('live:/search?udm=50'), [nudge('x.ts')])
    expect(bare.items[0]?.deltaEligible).toBe(false)
    // Muted threads render nothing.
    expect(planNudgeCard(withMuted(state, true), [nudge('a.ts')]).muted).toBe(true)
    // Other threads' nudges never leak into this card.
    expect(planNudgeCard(state, [{ ...nudge('a.ts'), threadKey: 'live:other' }]).count).toBe(0)
  })

  it('plans the delta and the delta applies to the old version', () => {
    const next = BASE + 'export const extra = 1\n'
    const plan = planAttachDiffs(state, { 'src/index.ts': { content: next } })
    const item = plan.items[0]
    expect(item?.mode).toBe('delta')
    expect(item?.label).toBe('delta-src-index.ts.md') // the composer prefixes delta-
    expect(item?.body).toContain('### Delta: src/index.ts')
    // The plan's acceptance: apply the delta body to the old version and
    // the current file comes back out — the body is header + blank line +
    // the core fence, and core unfence inverts the fence exactly.
    const deltaText = unfence(item!.body.slice(item!.body.indexOf('\n\n') + 2))
    const applied = applyLineDelta(BASE, deltaText)
    expect(applied.ok).toBe(true)
    if (applied.ok) expect(applied.text).toBe(next)
    // The version cache moved to the new content.
    expect(plan.nextState.versions['src/index.ts']?.content).toBe(next)
  })

  it('falls back to refresh over the line budget and skips identical content', () => {
    const huge = Array.from({ length: 2500 }, (_, i) => 'line ' + String(i)).join('\n')
    const plan = planAttachDiffs(state, { 'src/index.ts': { content: huge } })
    expect(plan.items[0]?.mode).toBe('refresh')
    expect(plan.items[0]?.body).toBe(huge)
    const same = planAttachDiffs(state, { 'src/index.ts': { content: BASE } })
    expect(same.items[0]?.mode).toBe('skipped')
    expect(same.items[0]?.body).toBe('')
  })

  it('refresh re-attaches full content regardless of eligibility', () => {
    const next = BASE + 'export const extra = 2\n'
    const plan = planRefresh(state, { 'src/index.ts': { content: next } })
    expect(plan.items[0]?.mode).toBe('refresh')
    expect(plan.items[0]?.body).toBe(next)
  })
})
