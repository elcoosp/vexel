/**
 * core/tokens-stub — shared token estimation.
 *
 * M1 (milestones/M1.md design notes): "Layout:
 * core/src/{ignore,fence,frontmatter,path-policy,pack,tokens-stub}.ts".
 * The len/4 heuristic is what both the bridge and the extension use today;
 * M42 (token estimation engine) replaces this stub with the real model.
 */

/** Rough token estimate: ~4 chars per token, minimum 1. */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.round(text.length / 4))
}
