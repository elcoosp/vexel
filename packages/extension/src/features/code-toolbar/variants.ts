/**
 * M53 (milestones/M53.md) — the pure copy-variant builders.
 *
 * Scope line pinned here (quoted verbatim): "Copy variants: raw,
 * formatted (if available), as Markdown fence, with filename header."
 * Acceptance criterion: "Copy output byte-exact per mode."
 *
 * Pure decision table — the toolbar view (./toolbar.ts) renders these
 * into actions, the writers stay injected. Two seams are reused, not
 * re-implemented: the fence variant is the M1 collision-safe core fence
 * (`unfence(fence(x)) === x`), and the filename header's comment token
 * comes from the M52 grammar registry (no hardcoded per-language table).
 *
 * The formatted variant exists only when a DISTINCT formatted text is
 * supplied — on repaired cards the record already carries the formatter
 * output, so offering "formatted" identical to "raw" would be noise.
 */
import { fence } from '@vexel/core'
import { resolveGrammar } from '../highlight/grammar-registry.ts'

export type CopyVariantId = 'raw' | 'formatted' | 'fence' | 'path-header'

export interface CopyVariant {
  id: CopyVariantId
  /** The exact bytes the copy action must write. */
  text: string
}

export interface CopyVariantsInput {
  source: string
  lang: string
  /** Filename header target (relative path when known). */
  path?: string
  /** Formatter output, when it exists AND differs from the source. */
  formatted?: string
}

/** The comment token a language uses for the path header (null = none). */
export function commentTokenFor(lang: string): string | null {
  const grammar = resolveGrammar(lang)
  if (grammar.lineComments.length > 0) return grammar.lineComments[0]
  const block = grammar.blockComments?.[0]
  return block ? block.open : null
}

/** Build the copy variants, in stable display order. */
export function buildCopyVariants(input: CopyVariantsInput): CopyVariant[] {
  const variants: CopyVariant[] = [{ id: 'raw', text: input.source }]
  if (input.formatted !== undefined && input.formatted !== input.source) {
    variants.push({ id: 'formatted', text: input.formatted })
  }
  variants.push({ id: 'fence', text: fence(input.source, input.lang) })
  if (input.path) {
    const token = commentTokenFor(input.lang)
    if (token !== null) {
      const header = token + ' path: ' + input.path
      // Idempotent: a source that already starts with the header is
      // offered as-is (re-copying a header variant must not stack).
      const text = input.source.startsWith(header + '\n')
        ? input.source
        : header + '\n' + input.source
      variants.push({ id: 'path-header', text })
    }
  }
  return variants
}
