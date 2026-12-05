/**
 * core/fence — collision-safe markdown code fences.
 *
 * M1 (milestones/M1.md): "Add core/fence.ts (`fence(content, lang)` picks a
 * backtick run longer than any run in content; `unfence`)."
 *
 * The canonical form produced here is what the bridge /pack-folder document
 * and any future response-model writer emit, so nested fences in user code
 * can never terminate the wrapper early.
 */

/** Length of the longest backtick run in `content` (0 when none). */
export function maxBacktickRun(content: string): number {
  let max = 0
  let current = 0
  for (const ch of content) {
    if (ch === '`') {
      current += 1
      if (current > max) max = current
    } else {
      current = 0
    }
  }
  return max
}

/**
 * Wrap `content` in a fenced block whose opening run is longer than every
 * backtick run inside the content (minimum three). The body is always
 * terminated by exactly one newline before the closing run, so
 * `unfence(fence(x)) === x` for every input.
 */
export function fence(content: string, lang = ''): string {
  const run = '`'.repeat(Math.max(3, maxBacktickRun(content) + 1))
  return run + lang + '\n' + content + '\n' + run
}

/**
 * Inverse of {@link fence}: strip the opening fence line (and language tag)
 * plus the closing run, removing exactly the one newline `fence` added.
 * Returns the input unchanged when it is not a fenced block.
 */
export function unfence(block: string): string {
  const m = /^(`{3,})[^\n]*\n([\s\S]*)\n(`{3,})[ \t]*$/.exec(block.trim())
  if (!m) return block
  return m[2]
}
