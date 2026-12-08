/**
 * M58 helper — flatten the per-line tokenizer output into the corpus
 * golden shape (source-global spans with '\n' plain runs between lines),
 * matching highlight-corpus.ts spansFromGolden().
 */
import {
  tokenizeCode,
  type HighlightLineTokens,
} from '../packages/extension/src/features/highlight/tokenizer.ts'

export type Pair = [kind: string | null, text: string]

export function flattenTokensForDerivation(source: string, lines: HighlightLineTokens[]): Pair[] {
  const flat: Pair[] = []
  let offset = 0
  lines.forEach((line, index) => {
    if (index > 0) {
      flat.push([null, '\n'])
      offset += 1
    }
    for (const tok of line.tokens) {
      flat.push([tok.kind, source.slice(offset + tok.start, offset + tok.end)])
    }
    offset += line.tokens[line.tokens.length - 1]?.end ?? 0
  })
  // The metric's view (flattenLineTokens): adjacent plain runs — including
  // the joiner '\n' characters — merge into ONE span, exactly like the
  // renderer's plainBuf accumulates across lines.
  const out: Pair[] = []
  for (const [kind, text] of flat) {
    if (kind === null && out.length > 0 && out[out.length - 1]![0] === null) {
      out[out.length - 1] = [null, out[out.length - 1]![1] + text]
    } else {
      out.push([kind, text])
    }
  }
  return out
}

export { tokenizeCode }
