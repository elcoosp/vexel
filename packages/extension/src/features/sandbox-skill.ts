/**
 * M38 (milestones/M38.md) — the sandbox-composer skill check.
 *
 * M38.md scope line pinned here (quoted verbatim):
 *   "Steps: try `/` on a built-in skill in a sandbox composer …; each step
 *    verifies success."
 *
 * PURE and dependency-free (importable headless by `examples/` and by the
 * bench): the verifier is FACTORY-built over a skill-name set, and the
 * extension binds its instance to `BUILTIN_SKILLS`
 * (`features/onboarding-steps.ts`). The BUG-30 honesty rule — the tour can
 * only ever verify the skills that really exist — is a property of this
 * function, not of any copy.
 */

export interface SandboxSkillCheck {
  ok: boolean
  /** The invoked skill name, or null when nothing matched. */
  skill: string | null
}

export type SandboxSkillVerifier = (text: string) => SandboxSkillCheck

/** One canonical implementation over an injected skill-name set. */
export function createSkillVerifier(skillNames: Iterable<string>): SandboxSkillVerifier {
  const names = new Set(skillNames)
  return (text: string): SandboxSkillCheck => {
    if (!text.startsWith('/')) return { ok: false, skill: null }
    const token = text.slice(1).split(/\s/, 1)[0] ?? ''
    if (token === '' || !names.has(token)) return { ok: false, skill: null }
    return { ok: true, skill: token }
  }
}
