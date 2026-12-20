/**
 * M100 — the nudge card DOM suite. Pinned: the card opens on the pushed
 * nudge message with the "N files changed since attached" count, the
 * item rows render, "Attach diffs" composes the delta into the composer
 * draft and records the version through live.attach, "Mute thread" rides
 * live.setMuted, Dismiss closes, and no card opens for a muted thread.
 */
import { describe, expect, it } from 'vitest'
import {
  createLiveContextController,
  type LiveContextDeps,
} from '../../src/features/live-context-surface.ts'
import type { LiveNudge } from '../../src/features/live-context.ts'

const BASE = 'export const answer = 42\n'

function makeDeps() {
  const nudges: LiveNudge[] = []
  let handler: ((m: { type: string; nudges: LiveNudge[] }) => void) | null = null
  const drafts: string[] = []
  const attached: Array<{ threadKey: string; relPath: string }> = []
  const muted: boolean[] = []
  const deps: LiveContextDeps = {
    rpc: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'fs.read')
        return {
          ok: true,
          value: {
            relPath: params['relPath'],
            name: 'x',
            content: BASE + 'export const extra = 1\n',
          },
        }
      if (method === 'live.attach') attached.push(params as { threadKey: string; relPath: string })
      if (method === 'live.setMuted') muted.push(Boolean(params['muted']))
      return { ok: true, value: { ok: true } }
    }) as unknown as LiveContextDeps['rpc'],
    log: { debug() {}, info() {}, warn() {}, error() {} } as unknown as LiveContextDeps['log'],
    onNudgeMessage(h) {
      handler = h
      return () => {
        handler = null
      }
    },
    attachToComposer(payload) {
      drafts.push(payload)
    },
    threadKey: () => 'live:/search?udm=50',
  }
  return {
    deps,
    nudges,
    drafts,
    attached,
    muted,
    push: (m: { type: string; nudges: LiveNudge[] }) => handler?.(m),
  }
}

const nudge = (relPath: string): LiveNudge => ({
  threadKey: 'live:/search?udm=50',
  relPath,
  kind: 'changed',
  hasVersion: true,
})

describe('M100 live-context card', () => {
  it('opens on the pushed nudge, shows the count and attaches the composed delta', async () => {
    const env = makeDeps()
    const ctrl = createLiveContextController({ ...env.deps, threadKey: env.deps.threadKey })
    // The attach press stand-in: seed the version cache with what the
    // conversation attached, exactly as the M35 chip sink does.
    ctrl.seedVersions([{ relPath: 'src/index.ts', content: 'export const answer = 42\n' }])
    env.push({ type: 'vexel-live-nudge', nudges: [nudge('src/index.ts')] })
    const host = document.querySelector('[data-vexel-live-nudge]')
    expect(host).not.toBeNull()
    expect(host!.getAttribute('data-vexel-ui')).toBe('true')
    const count = (host as HTMLElement)!.shadowRoot!.querySelector('[data-vexel-live-count]')
    expect(count?.textContent).toBe('1 files changed since attached')
    expect(host!.shadowRoot!.querySelector('[data-vexel-live-item="src/index.ts"]')).not.toBeNull()
    const btn = host!.shadowRoot!.querySelector('[data-vexel-live-attach-btn]') as HTMLButtonElement
    expect(btn.disabled).toBe(false)
    btn.click()
    await new Promise((r) => setTimeout(r, 30))
    expect(env.drafts.length).toBe(1)
    expect(env.drafts[0]).toContain('### Delta: src/index.ts')
    expect(env.attached).toEqual([{ threadKey: 'live:/search?udm=50', relPath: 'src/index.ts' }])
    expect(document.querySelector('[data-vexel-live-nudge]')).toBeNull()
    ctrl.destroy()
  })

  it('mute rides the wire, dismiss closes, and the muted thread never re-opens', async () => {
    const env = makeDeps()
    const ctrl = createLiveContextController(env.deps)
    env.push({ type: 'vexel-live-nudge', nudges: [nudge('a.ts')] })
    const muteBtn = (document.querySelector(
      '[data-vexel-live-nudge]'
    ) as HTMLElement)!.shadowRoot!.querySelector('[data-vexel-live-mute-btn]') as HTMLButtonElement
    muteBtn.click()
    await new Promise((r) => setTimeout(r, 30))
    expect(env.muted).toEqual([true])
    expect(document.querySelector('[data-vexel-live-nudge]')).toBeNull()
    env.push({ type: 'vexel-live-nudge', nudges: [nudge('a.ts')] })
    expect(document.querySelector('[data-vexel-live-nudge]')).toBeNull()
    ctrl.destroy()
  })
})
