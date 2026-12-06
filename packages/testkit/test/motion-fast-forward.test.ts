/**
 * M32 (milestones/M32.md) — motion test utilities.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Add motion test utilities (fast-forward) for deterministic tests."
 *
 * `installMotionFastForward` fast-forwards every WAAPI animation in a realm
 * to its end state: `Element.prototype.animate` is wrapped so the returned
 * animation is driven to completion immediately (`finish()` when the realm
 * supports it, zero duration otherwise). DOM tests stop waiting on real
 * animation time without feature code knowing. The default realm is
 * `globalThis`; tests pass an explicit realm object so the utility itself
 * is deterministic under `node`.
 */
import { describe, expect, it } from 'vitest'
import {
  installMotionFastForward,
  type MotionRealm,
} from '../../testkit/src/motion-fast-forward.ts'

/** A controllable fake WAAPI animation: `finished` resolves on finish(). */
class FakeAnimation {
  finished: Promise<void>
  #finish?: () => void
  constructor() {
    this.finished = new Promise((resolve) => {
      this.#finish = resolve
    })
  }
  finish(): void {
    this.#finish?.()
  }
  cancel(): void {}
}

interface RecordedCall {
  frames: unknown
  options: Record<string, unknown> | undefined
  animation: FakeAnimation
}

interface FakeElementLike {
  animate(frames: unknown, options?: Record<string, unknown>): FakeAnimation
}

function makeRealm(): {
  realm: MotionRealm
  FakeElement: new () => FakeElementLike
  calls: RecordedCall[]
} {
  const calls: RecordedCall[] = []
  class FakeElementImpl implements FakeElementLike {
    animate(frames: unknown, options?: Record<string, unknown>): FakeAnimation {
      const animation = new FakeAnimation()
      calls.push({ frames, options, animation })
      return animation
    }
  }
  const realm: MotionRealm = { Element: FakeElementImpl as unknown as MotionRealm['Element'] }
  return { realm, FakeElement: FakeElementImpl, calls }
}

describe('M32 — motion fast-forward test utility', () => {
  it('resolves finished without waiting for the real animation clock', async () => {
    const { realm, FakeElement } = makeRealm()
    const ff = installMotionFastForward(realm)
    const el = new FakeElement()
    const animation = el.animate({ opacity: 1 }, { duration: 30_000 })
    await animation.finished
    ff.uninstall()
    expect(animation.finished).toBeInstanceOf(Promise)
  })

  it('wraps animate with a zero duration (the engine jumps to the end state)', async () => {
    const { realm, FakeElement, calls } = makeRealm()
    const ff = installMotionFastForward(realm)
    const el = new FakeElement()
    await el.animate({ opacity: 1 }, { duration: 30_000 }).finished
    ff.uninstall()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.options?.['duration']).toBe(0)
  })

  it('uninstall restores the original animate implementation', () => {
    const { realm, FakeElement } = makeRealm()
    const original = FakeElement.prototype.animate
    const ff = installMotionFastForward(realm)
    expect(FakeElement.prototype.animate).not.toBe(original)
    ff.uninstall()
    expect(FakeElement.prototype.animate).toBe(original)
  })

  it('degrades to a no-op in realms without WAAPI (linkedom)', () => {
    const ff = installMotionFastForward({})
    ff.uninstall()
    expect(true).toBe(true)
  })
})
