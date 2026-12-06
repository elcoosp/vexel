/**
 * M32 (milestones/M32.md) — motion test utilities.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Add motion test utilities (fast-forward) for deterministic tests."
 *
 * `installMotionFastForward` fast-forwards every WAAPI animation in a realm
 * to its end state: `Element.prototype.animate` is wrapped so the returned
 * animation is driven to completion immediately (`finish()` when the realm
 * supports it, zero duration otherwise). DOM and browser tests stop waiting
 * on real animation time without feature code knowing; uninstall restores
 * the realm exactly.
 *
 * The utility never throws in realms without WAAPI (linkedom fixtures, node
 * unit projects) — it degrades to a no-op whose uninstall is still safe.
 */

/** The slice of a realm the fast-forward needs (a `globalThis` or test stub). */
export interface MotionRealm {
  Element?: { prototype: { animate?: (...args: never[]) => unknown } }
}

export interface MotionFastForward {
  uninstall(): void
}

/** Marker kept on the wrapped function so double-install is a no-op. */
const FAST_FORWARD_MARK = Symbol('vexel-motion-fast-forward')

interface FastForwardableFunction {
  (...args: never[]): unknown
  [FAST_FORWARD_MARK]?: true
}

export function installMotionFastForward(realm: MotionRealm = globalThis): MotionFastForward {
  const ElementCtor = realm.Element
  const proto = ElementCtor?.prototype
  const original = proto?.animate as FastForwardableFunction | undefined
  if (typeof original !== 'function' || original[FAST_FORWARD_MARK]) {
    // No WAAPI in this realm (linkedom) or already fast-forwarded: nothing
    // to patch, uninstall stays idempotent.
    return { uninstall() {} }
  }

  const fastForwarded = function fastForwardAnimate(
    this: unknown,
    frames: never,
    options: never
  ): unknown {
    const opts = (options ?? {}) as { duration?: number }
    // Zero duration: the underlying engine (or its stub) jumps to the end
    // state instead of running the real clock.
    const animation = original.call(this, frames, { ...opts, duration: 0 } as never) as {
      finished?: Promise<unknown>
      finish?: () => void
      cancel?: () => void
    }
    // Real WAAPI animations expose finish(): drive to the end state now so
    // `finished` resolves deterministically on the next microtask.
    if (typeof animation?.finish === 'function') {
      try {
        animation.finish()
      } catch {
        // Some engines reject finish() on fill:none animations; the zero
        // duration above already bounds the wait in that case.
      }
    }
    return animation
  } as FastForwardableFunction
  fastForwarded[FAST_FORWARD_MARK] = true
  ;(proto as { animate: unknown }).animate = fastForwarded

  return {
    uninstall() {
      const current = (proto as { animate?: FastForwardableFunction } | undefined)?.animate
      if (current === fastForwarded) {
        ;(proto as { animate: unknown }).animate = original
      }
    },
  }
}
