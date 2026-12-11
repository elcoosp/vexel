/**
 * M70 (milestones/M70.md) — the host-side event broker.
 *
 * "Event stream to extension (`workspace.changed`)" — the daemon owns one
 * broker; the watcher emits batches, every session that negotiated the
 * `workspace` capability at minor >= 1 receives the frames
 * (packages/companion/src/host-session.ts forwards them as `event`
 * envelopes). Subscriptions are fail-closed against runaway growth: the
 * subscriber count is capped and the emit path never throws into the
 * publisher (a faulting subscriber is dropped, not propagated).
 */

export type CompanionEventListener = (name: string, payload: unknown) => void

export interface CompanionEventBroker {
  subscribe(cb: CompanionEventListener): () => void
  emit(name: string, payload: unknown): void
  subscriberCount(): number
}

export interface EventBrokerOptions {
  /** Upper bound on concurrent subscribers (default 1024). */
  cap?: number
}

const DEFAULT_SUBSCRIBER_CAP = 1024

export function createEventBroker(opts: EventBrokerOptions = {}): CompanionEventBroker {
  const cap = opts.cap ?? DEFAULT_SUBSCRIBER_CAP
  const listeners = new Set<CompanionEventListener>()

  return {
    subscribe(cb: CompanionEventListener): () => void {
      if (listeners.size >= cap) {
        throw new Error('event broker subscriber cap reached (' + String(cap) + ')')
      }
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    emit(name: string, payload: unknown): void {
      for (const cb of Array.from(listeners)) {
        try {
          cb(name, payload)
        } catch {
          // A faulting subscriber is dropped from the fan-out; the publisher
          // (the watcher tick) never learns about it.
          listeners.delete(cb)
        }
      }
    },
    subscriberCount(): number {
      return listeners.size
    },
  }
}
