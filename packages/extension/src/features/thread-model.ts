/**
 * M60 (milestones/M60.md) — the thread model and the navigation rail v2.
 *
 *   "Thread model via `ResponseModel` with stable IDs per turn/block."
 *   "Rail items: prompts, H2/H3, code blocks with filenames; collapsible;
 *    search within rail."
 *   "Keyboard navigation (next/prev prompt, next/prev code block)."
 *   "Handles pruned/virtualized turns."
 *   "100% of turns navigable regardless of virtualization."
 *
 * This module is the PURE seam between the M49 adapter response model and
 * the rail surface (features/thread-rail.ts): the caller maps the adapter's
 * `responseModel()` turns — or, for detached (≥ 300-turn last resort) turns,
 * the M59 plain-text index — into `ThreadTurnSource`s, and the outline
 * builder derives the rail entries. No DOM access here, so the outline,
 * the rail search and the navigation decision table are unit-testable and
 * bench-able without a page (the module-budget rule of the M34 decomposition).
 *
 * Stable IDs (`vexel-turn-<ordinal>`, `vexel-turn-<ordinal>-block-<index>`)
 * are keyed on the thread ordinal (the M59 index uses the same 0-based
 * ordinal), so they survive observer-driven rebuilds — the rail can
 * reconcile incrementally and keyboard navigation can resolve targets
 * across refreshes.
 */
import { commentTokenFor } from './code-toolbar/variants.ts'

export type RailEntryKind = 'prompt' | 'heading' | 'code' | 'answer'

/** One navigable rail item. `blockIndex` is null for prompt/answer entries. */
export interface RailEntry {
  id: string
  kind: RailEntryKind
  /** The thread position (0-based, the M59 turn-index ordinal). */
  turnOrdinal: number
  blockIndex: number | null
  /** Bounded rail display text (also the search haystack). */
  label: string
  /** Heading level 2–3 (heading entries). */
  headingLevel?: number
  /** Language tag (code entries without a filename). */
  language?: string | null
  /** True when the turn's children are detached (jump targets the root). */
  detached: boolean
}

export interface ThreadOutline {
  entries: readonly RailEntry[]
  turnCount: number
  codeBlockCount: number
}

/** Stable per-turn id (0-based thread ordinal). */
export function threadTurnId(turnOrdinal: number): string {
  return 'vexel-turn-' + String(turnOrdinal)
}

/** Stable per-block id (the block's index within its turn's model). */
export function threadBlockId(turnOrdinal: number, blockIndex: number): string {
  return threadTurnId(turnOrdinal) + '-block-' + String(blockIndex)
}

/**
 * The block subset of the M49 ResponseBlock the outline needs (structural
 * typing: a ResponseBlock satisfies it as-is). Detached turns carry one
 * synthesized `text` block built from the M59 index. M62: the citation
 * `href` rides along for the copy model (the outline itself ignores it).
 */
export interface OutlineBlockSource {
  kind: 'text' | 'heading' | 'code' | 'table' | 'list' | 'citation'
  text: string
  level?: number
  language?: string | null
  /** Citation target (citation blocks; M62 copy seam). */
  href?: string | null
}

/**
 * One turn for the outline builder: the caller maps a live
 * `ResponseTurnModel` (prompt + answer blocks) or a detached turn (one
 * index-text block) into this shape.
 */
export interface ThreadTurnSource {
  ordinal: number
  detached: boolean
  prompt: string | null
  blocks: readonly OutlineBlockSource[]
}

const MAX_LABEL_CHARS = 72

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function bound(text: string): string {
  return collapse(text).slice(0, MAX_LABEL_CHARS)
}

/** The rail label for one code block: filename → language → generic. */
export function codeBlockLabel(
  code: string,
  language: string | null
): { filename: string | null; label: string } {
  const token = commentTokenFor(language ?? '')
  for (const line of code.split('\n')) {
    const trimmed = collapse(line)
    if (!trimmed) continue
    if (!token || !trimmed.startsWith(token)) break
    const candidate = collapse(trimmed.slice(token.length)).replace(/^["'`]|["'`]$/g, '')
    if (
      /^[^\s'"`]+\.[A-Za-z0-9]{1,8}$/.test(candidate) ||
      (/^[^\s'"`]+\/[^\s'"`]+$/.test(candidate) && !candidate.includes('.'))
    ) {
      return { filename: candidate, label: candidate }
    }
    break
  }
  return { filename: null, label: language ?? 'code' }
}

/**
 * Build the outline: one prompt entry per turn that has a prompt, one entry
 * per H2/H3 heading and per code block, and a bounded answer fallback for
 * turns that would otherwise have no entry at all — so every turn stays
 * navigable ("100% of turns navigable regardless of virtualization").
 */
export function buildThreadOutline(turns: readonly ThreadTurnSource[]): ThreadOutline {
  const entries: RailEntry[] = []
  let codeBlockCount = 0
  for (const turn of turns) {
    let hasEntry = false
    if (turn.prompt && collapse(turn.prompt)) {
      entries.push({
        id: threadTurnId(turn.ordinal),
        kind: 'prompt',
        turnOrdinal: turn.ordinal,
        blockIndex: null,
        label: bound(turn.prompt),
        detached: turn.detached,
      })
      hasEntry = true
    }
    for (let i = 0; i < turn.blocks.length; i++) {
      const block = turn.blocks[i]
      if (block.kind === 'heading' && (block.level === 2 || block.level === 3)) {
        entries.push({
          id: threadBlockId(turn.ordinal, i),
          kind: 'heading',
          turnOrdinal: turn.ordinal,
          blockIndex: i,
          label: bound(block.text),
          headingLevel: block.level,
          detached: turn.detached,
        })
        hasEntry = true
        continue
      }
      if (block.kind === 'code') {
        codeBlockCount++
        const { filename, label } = codeBlockLabel(block.text, block.language ?? null)
        entries.push({
          id: threadBlockId(turn.ordinal, i),
          kind: 'code',
          turnOrdinal: turn.ordinal,
          blockIndex: i,
          label: bound(filename ?? label),
          language: block.language ?? null,
          detached: turn.detached,
        })
        hasEntry = true
      }
    }
    if (!hasEntry) {
      const label = bound(turn.blocks[0]?.text ?? turn.prompt ?? '')
      entries.push({
        id: threadTurnId(turn.ordinal),
        kind: 'answer',
        turnOrdinal: turn.ordinal,
        blockIndex: null,
        label,
        detached: turn.detached,
      })
    }
  }
  return { entries, turnCount: turns.length, codeBlockCount }
}

/**
 * "Search within rail" — case-insensitive substring over the entry labels.
 * An empty/whitespace query matches nothing (the same contract as the M59
 * turn-index search: no query ≠ no results).
 */
export function searchRail(outline: ThreadOutline, query: string): readonly RailEntry[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  return outline.entries.filter((entry) => entry.label.toLowerCase().includes(needle))
}

/** The rail keyboard commands (the scope's "next/prev prompt, next/prev code block"). */
export type RailNavCommand =
  | 'next'
  | 'prev'
  | 'next-prompt'
  | 'prev-prompt'
  | 'next-code'
  | 'prev-code'

/**
 * The navigation decision table: from the current entry id (null = before
 * the start) resolve the target, or null at the boundary / on an empty
 * outline. Unknown ids resolve from the start, never throw.
 */
export function resolveRailNavigation(
  outline: ThreadOutline,
  currentId: string | null,
  command: RailNavCommand
): RailEntry | null {
  const entries = outline.entries
  if (entries.length === 0) return null
  let index = currentId === null ? -1 : entries.findIndex((entry) => entry.id === currentId)
  if (currentId !== null && index === -1) index = -1
  const forward = command === 'next' || command === 'next-prompt' || command === 'next-code'
  const step = forward ? 1 : -1
  for (let at = index + step; at >= 0 && at < entries.length; at += step) {
    const candidate = entries[at]
    const kind = candidate.kind
    if (command === 'next-prompt' || command === 'prev-prompt') {
      if (kind === 'prompt') return candidate
      continue
    }
    if (command === 'next-code' || command === 'prev-code') {
      if (kind === 'code') return candidate
      continue
    }
    return candidate
  }
  return null
}
