/**
 * tutorial-panel — the M194 registry slot's honest placeholder.
 *
 * ROADMAP §14: "[M194] Education: interactive tutorials and workflow
 * cookbook — OPS, M, Depends on M175, M95." The milestone is NOT built
 * yet, but the M6 feature registry already reserves the lazy chunk (the
 * slot predates the machine and the build resolves it). This module keeps
 * that registration honest: `initTutorials` wires nothing, renders
 * nothing and answers a no-op teardown — no invented UI, no fake steps —
 * until M194 lands the real tutorial machine and the panel replaces this
 * file wholesale.
 */
import type { FeatureContext } from './host'

/** Register the tutorials feature: a no-op until the M194 machine lands. */
export function initTutorials(_notify: FeatureContext['ui']['notify']): () => void {
  return () => {}
}
