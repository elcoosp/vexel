/**
 * M4 (milestones/M4.md) — live propagation of the virtualization setting.
 *
 * M4.md acceptance criteria pinned here:
 *   - "Changing a setting in the options page changes behavior in an open AI
 *     Mode tab within 200 ms without reload."
 *   - "Live propagation: content features read via `settings.watch` and apply
 *     without reload (toggle virtualization mid-session must restore pruned
 *     turns)."
 *
 * The options page writes through the settings controller; the content
 * runtime subscribes and applies — this test drives the exact same seam
 * (`applyPatch` -> subscribers) with an in-memory storage port, so the
 * propagation contract is verified without Chrome. The fixtures cross the
 * M59 detach threshold ("only detach DOM as a last resort for ≥ 300
 * turns") because that is the only regime where detach exists to
 * propagate; below 300 turns nothing detaches under any position.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initDomBooster, pruneOldTurnsNow } from '../../src/features/dom-booster'
import { countPrunedTurns, restoreAllPrunedTurns } from '../../src/features/pruned-turns'
import { initLiveSettings } from '../../src/settings/store'

const TURN_COUNT = 310
const KEEP_RECENT = 8

function buildTurn(index: number): string {
  return `
    <div class="CKgc1d" data-scope-id="turn" id="turn-${index}">
      <div jsname="eFVkfb"><div jsname="y5v2y">Question ${index} about vite config</div></div>
      <div data-subtree="aimc" data-container-id="main-col">
        <p>Answer ${index} with details about vite config.</p>
      </div>
    </div>
  `
}

function stubAboveViewport(): void {
  const turns = document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]')
  for (const turn of turns) {
    turn.getBoundingClientRect = () =>
      ({ bottom: -1200, top: -1420, height: 220, width: 500 }) as DOMRect
  }
}

/** An in-memory storage port so the controller runs without chrome.storage. */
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

describe('M4 — toggling virtualization off restores pruned turns mid-session', () => {
  let disposeBooster: (() => void) | undefined
  let disposeSettings: (() => void) | undefined

  beforeEach(() => {
    document.head.innerHTML = ''
    document.body.innerHTML = Array.from({ length: TURN_COUNT }, (_, i) => buildTurn(i + 1)).join(
      ''
    )
    // The prune registry is module-level; drop entries from the previous
    // fixture (their elements are disconnected — same cleanup a real
    // navigation gets from restoreAllPrunedTurns).
    restoreAllPrunedTurns()
    disposeBooster = undefined
    disposeSettings = undefined
  })

  it(
    'a ' +
      String(TURN_COUNT) +
      '-turn thread detaches past keep-N, and disabling virtualization restores ALL turns',
    async () => {
      const settings = initLiveSettings({ ports: memoryPorts() })
      await settings.ready()
      disposeBooster = initDomBooster()
      stubAboveViewport()

      // Defaults: keep 8 recent turns; the ≥ 300-turn thread detaches the
      // offscreen rest (302).
      pruneOldTurnsNow()
      expect(countPrunedTurns()).toBe(TURN_COUNT - KEEP_RECENT)
      const pruned = document.querySelectorAll<HTMLElement>('[data-vexel-pruned]')
      expect(pruned.length).toBe(TURN_COUNT - KEEP_RECENT)

      // The options-page write path: patch -> subscribers fire -> restore all.
      const res = await settings.applyPatch({ virtualization: { enabled: false } })
      expect(res.ok).toBe(true)
      expect(countPrunedTurns()).toBe(0)
      expect(document.querySelectorAll('[data-vexel-pruned]').length).toBe(0)
      // Every turn's content is back in the DOM (export/TOC see the full thread).
      const turns = document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]')
      for (const turn of turns) {
        expect((turn.textContent || '').includes('about vite config')).toBe(true)
      }
      // And pruning stays off while the setting says so.
      pruneOldTurnsNow()
      expect(countPrunedTurns()).toBe(0)
    }
  )

  it('re-enabling virtualization resumes pruning without a reload', async () => {
    const settings = initLiveSettings({ ports: memoryPorts() })
    await settings.ready()
    disposeBooster = initDomBooster()
    stubAboveViewport()

    await settings.applyPatch({ virtualization: { enabled: false } })
    expect(countPrunedTurns()).toBe(0)
    await settings.applyPatch({ virtualization: { enabled: true } })
    pruneOldTurnsNow()
    expect(countPrunedTurns()).toBe(TURN_COUNT - KEEP_RECENT)
  })

  it('keepRecentTurns is a live setting: lowering it prunes deeper without a reload', async () => {
    const settings = initLiveSettings({ ports: memoryPorts() })
    await settings.ready()
    disposeBooster = initDomBooster()
    stubAboveViewport()

    pruneOldTurnsNow()
    expect(countPrunedTurns()).toBe(TURN_COUNT - KEEP_RECENT)

    await settings.applyPatch({ virtualization: { keepRecentTurns: 2 } })
    // The keep-N line drops to 2: 6 more turns join the detached set.
    pruneOldTurnsNow()
    expect(countPrunedTurns()).toBe(TURN_COUNT - 2)
  })

  it('the live snapshot updates synchronously for hot-path reads after a patch', async () => {
    const settings = initLiveSettings({ ports: memoryPorts() })
    await settings.ready()
    await settings.applyPatch({ input: { pasteThreshold: 12345 } })
    const { getSettingsSnapshot } = await import('../../src/settings/store')
    expect(getSettingsSnapshot().input.pasteThreshold).toBe(12345)
  })

  afterEach(() => {
    disposeBooster?.()
    disposeSettings?.()
    disposeBooster = undefined
    disposeSettings = undefined
  })
})
