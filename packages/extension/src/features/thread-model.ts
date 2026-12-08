/**
 * M60 (milestones/M60.md) — the thread model: the conversation outline
 * with stable IDs per turn/block.
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Thread model via `ResponseModel` with stable IDs per turn/block."
 *   - "Rail items: prompts, H2/H3, code blocks with filenames; collapsible;
 *      search within rail."
 *   - "Keyboard navigation (next/prev prompt, next/prev code block)."
 *   - "Handles pruned/virtualized turns."
 *
 * Acceptance criterion pinned here (quoted verbatim): "100% of turns
 * navigable regardless of virtualization" — a turn whose children are
 * detached (the M59 last resort) still surfaces its prompt item, built
 * from the M59 plain-text index label, so the rail and the keyboard walk
 * reach every turn without restoring anything.
 *
 * The pre-M60 rail numbered its ticks by render index: ids were unstable
 * across rebuilds (the active-tick tracking reset on every refresh), only
 * prompts surfaced, and navigation was DOM-position based. The model makes
 * the outline explicit — `turn:<ordinal>` / `turn:<ordinal>:block:<index>`
 * — so rail state (current item, collapsed groups, search hits) survives
 * refreshes and works over detached turns.
 *
 * Site knowledge stays out: blocks come from the M49 ResponseModel
 * (adapters/response-model.ts), labels from the M59 turn index; this
 * module is pure over its inputs and never touches the DOM.
 */
import type { ResponseBlock } from '../adapters/response-model.ts'

/** The rail item kinds: prompts plus the H2/H3 + code outline blocks. */
export type ThreadItemKind = 'prompt' | 'heading' | 'code'

/** One rail item. `id` is the stable key every rail consumer tracks. */
export interface ThreadItem {
  /** `turn:<ordinal>` for prompts, `turn:<ordinal>:block:<blockIndex>` below. */
  id: string
  kind: ThreadItemKind
  /** 0-based turn ordinal in document order (the M59 index contract). */
  turnOrdinal: number
  /** The ResponseModel block index (headings/code only). */
  blockIndex: number | null
  /** Prompt / heading label (≤ 72 chars, whitespace-collapsed). */
  label: string
  /** Heading level (heading items only). */
  level?: number
  /** Language tag of the code block (code items). */
  language?: string | null
  /** Filename inferred from the block's leading filename comment (code items). */
  filename?: string | null
  /** The item's anchor element; absent for detached turns (no DOM). */
  anchor?: HTMLElement | null
  /** True when the turn's children are detached (virtualized). */
  detached: boolean
}

/** One turn's rail group: the prompt plus its outline children. */
export interface ThreadGroup {
  turnOrdinal: number
  promptId: string
  /** The prompt item itself (collapseRail reads it without a re-scan). */
  prompt: ThreadItem
  label: string
  detached: boolean
  children: readonly ThreadItem[]
}

export interface ThreadModel {
  groups: readonly ThreadGroup[]
  /** Flattened, document order: prompts interleaved with their children. */
  items: readonly ThreadItem[]
  turnCount: number
}

export interface ThreadTurnInput {
  ordinal: number
  /** Prompt preview: the live user text, or the M59 indexed text head. */
  label: string
  /** The turn's ResponseModel blocks (empty for detached turns). */
  blocks?: readonly ResponseBlock[]
  /**
   * Per-block source elements aligned with `blocks` by index (the M49
   * builder's `anchors` out-param) — the rail scrolls to the exact
   * heading/code node on activation. Absent entries degrade to the turn
   * root jump.
   */
  blockAnchors?: readonly (HTMLElement | null)[]
  /** The prompt anchor element (absent for detached turns). */
  anchor?: HTMLElement | null
  /** True when the turn's children are detached (virtualized). */
  detached: boolean
}

/** Heading outline depth: the scope pins H2/H3 ("prompts, H2/H3, code blocks"). */
const RAIL_HEADING_MIN = 2
const RAIL_HEADING_MAX = 3

/** The rail label cap (the M59 TOC preview contract). */
const LABEL_CAP = 72

/** Rail search result cap: a 1-char query cannot flood the rail. */
const SEARCH_RESULT_CAP = 30

export function collapseLabel(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, LABEL_CAP)
}

/**
 * Display-only filename inference for code rail items: the leading
 * filename comment (`// vite.config.ts`, `# train.py`, a C block comment
 * header, `<!-- index.html -->`, `-- init.sql`) over the block's first
 * lines. NEVER a write-path decision — the M54 ranking / M56 grouping
 * pipeline owns those; the rail only labels.
 */
const FILENAME_COMMENT =
  /^\s*(?:\/\/|#|--|;\s*|\/\*|<!--)\s*([A-Za-z0-9._/-]+\.[A-Za-z0-9]{1,12})\s*(?:\*\/|-->)?\s*$/

export function inferCodeFilename(code: string, _language?: string | null): string | null {
  const lines = code.split('\n').slice(0, 3)
  for (const line of lines) {
    const match = FILENAME_COMMENT.exec(line)
    const candidate = match?.[1]
    if (!candidate) continue
    // A filename has no whitespace, no trailing dot run, and a short tail.
    if (/\s/.test(candidate) || candidate.length > 120) continue
    if (candidate.endsWith('.')) continue
    return candidate
  }
  return null
}

/** The heading/code children of one turn's answer blocks (H2/H3 + code). */
function childrenFromBlocks(
  turnOrdinal: number,
  blocks: readonly ResponseBlock[],
  blockAnchors: readonly (HTMLElement | null)[] | undefined,
  detached: boolean
): ThreadItem[] {
  const children: ThreadItem[] = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!
    if (block.kind === 'heading') {
      const level = block.level ?? 2
      if (level < RAIL_HEADING_MIN || level > RAIL_HEADING_MAX) continue
      const label = collapseLabel(block.text)
      if (!label) continue
      const item: ThreadItem = {
        id: 'turn:' + String(turnOrdinal) + ':block:' + String(i),
        kind: 'heading',
        turnOrdinal,
        blockIndex: i,
        label,
        level,
        detached,
      }
      if (blockAnchors) item.anchor = blockAnchors[i] ?? null
      children.push(item)
      continue
    }
    if (block.kind === 'code') {
      const label = collapseLabel(block.text.split('\n')[0] ?? '')
      const item: ThreadItem = {
        id: 'turn:' + String(turnOrdinal) + ':block:' + String(i),
        kind: 'code',
        turnOrdinal,
        blockIndex: i,
        label,
        language: block.language ?? null,
        filename: inferCodeFilename(block.text, block.language),
        detached,
      }
      if (blockAnchors) item.anchor = blockAnchors[i] ?? null
      children.push(item)
    }
  }
  return children
}

/**
 * Build the model over every turn ("Thread model via ResponseModel with
 * stable IDs per turn/block"). Detached turns keep their prompt item with
 * the indexed label — the 100%-of-turns contract — and simply carry no
 * outline children (their blocks are off-DOM; the M59 index owns their
 * text).
 */
export function buildThreadModel(turns: readonly ThreadTurnInput[]): ThreadModel {
  const groups: ThreadGroup[] = []
  const items: ThreadItem[] = []
  for (const turn of turns) {
    const label = collapseLabel(turn.label)
    const prompt: ThreadItem = {
      id: 'turn:' + String(turn.ordinal),
      kind: 'prompt',
      turnOrdinal: turn.ordinal,
      blockIndex: null,
      label,
      detached: turn.detached,
    }
    if (turn.anchor !== undefined) prompt.anchor = turn.anchor
    const children = turn.detached
      ? []
      : childrenFromBlocks(turn.ordinal, turn.blocks ?? [], turn.blockAnchors, false)
    groups.push({
      turnOrdinal: turn.ordinal,
      promptId: prompt.id,
      prompt,
      label,
      detached: turn.detached,
      children,
    })
    items.push(prompt, ...children)
  }
  return { groups, items, turnCount: groups.length }
}

/** One flattened rail node: the item plus its tree depth (1 = prompt). */
export interface RailNode {
  item: ThreadItem
  /** aria-level: prompts are 1, their outline children 2. */
  depth: number
  id: string
}

/**
 * The collapse decision table ("collapsible"): a collapsed turn renders
 * its prompt only; expanded turns render prompt + children. The collapsed
 * set keys on stable group ids, so state survives rebuilds.
 */
export function collapseRail(
  model: ThreadModel,
  collapsed: ReadonlySet<string>
): readonly RailNode[] {
  const nodes: RailNode[] = []
  for (const group of model.groups) {
    nodes.push({ item: group.prompt, depth: 1, id: group.promptId })
    if (collapsed.has(group.promptId)) continue
    for (const child of group.children) {
      nodes.push({ item: child, depth: 2, id: child.id })
    }
  }
  return nodes
}

/**
 * Case-insensitive search over labels and filenames ("search within
 * rail"), bounded to `limit` results (default 30). Empty/whitespace
 * queries match nothing — "no query yet", not "no results".
 */
export function searchThreadItems(
  model: ThreadModel,
  query: string,
  limit = SEARCH_RESULT_CAP
): readonly ThreadItem[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const hits: ThreadItem[] = []
  for (const item of model.items) {
    const haystack = [item.filename ?? '', item.label].join(' ').toLowerCase()
    if (haystack.includes(needle)) {
      hits.push(item)
      if (hits.length >= limit) return hits
    }
  }
  return hits
}

/** The stable ids of every rail item, document order (test/diag helper). */
export function railIds(model: ThreadModel): readonly string[] {
  return model.items.map((item) => item.id)
}

// ---------------------------------------------------------------------------
// Keyboard navigation ("next/prev prompt, next/prev code block") — pure
// steps over the flattened model, so the walk crosses detached turns
// exactly like connected ones (the 100%-of-turns acceptance criterion).
// ---------------------------------------------------------------------------

const isPrompt = (item: ThreadItem): boolean => item.kind === 'prompt'
const isCode = (item: ThreadItem): boolean => item.kind === 'code'

/**
 * Per-model walk memo: the qualifying id sequence plus each id's position.
 * A 200-step keyboard walk must stay O(n) overall (the M60 bench pins a
 * 398-step walk ≤ 1 ms p95) — re-filtering the item list per step would be
 * quadratic. WeakMap keeps the cache invisible to consumers (the model
 * stays a plain value).
 */
interface WalkMemo {
  ids: readonly string[]
  positions: ReadonlyMap<string, number>
}
const walkMemos = new WeakMap<ThreadModel, Record<'prompt' | 'code', WalkMemo>>()

function walkMemoOf(model: ThreadModel, kind: 'prompt' | 'code'): WalkMemo {
  let memos = walkMemos.get(model)
  if (!memos) {
    memos = {
      prompt: { ids: [], positions: new Map() },
      code: { ids: [], positions: new Map() },
    }
    walkMemos.set(model, memos)
  }
  const memo = memos[kind]
  if (memo.ids.length === 0) {
    const matches = model.items.filter((item) =>
      kind === 'prompt' ? isPrompt(item) : isCode(item)
    )
    memo.ids = matches.map((item) => item.id)
    memo.positions = new Map(matches.map((item, index) => [item.id, index]))
  }
  return memo
}

function step(
  model: ThreadModel,
  fromId: string | undefined,
  kind: 'prompt' | 'code',
  direction: 1 | -1
): string | undefined {
  const { ids, positions } = walkMemoOf(model, kind)
  if (ids.length === 0) return undefined
  if (fromId === undefined) {
    return direction === 1 ? ids[0] : ids[ids.length - 1]
  }
  const at = positions.get(fromId)
  if (at === undefined) {
    // Unknown/current-missing id: fall back to the walk's first item so a
    // stale id (turn deleted mid-session) never dead-ends the keyboard.
    return direction === 1 ? ids[0] : ids[ids.length - 1]
  }
  return ids[at + direction]
}

/** Step to the next prompt (undefined at the thread's end). */
export function nextPrompt(model: ThreadModel, fromId: string | undefined): string | undefined {
  return step(model, fromId, 'prompt', 1)
}

/** Step to the previous prompt (undefined at the thread's start). */
export function prevPrompt(model: ThreadModel, fromId: string | undefined): string | undefined {
  return step(model, fromId, 'prompt', -1)
}

/** Step to the next code block (headings skipped; undefined at the end). */
export function nextCodeBlock(model: ThreadModel, fromId: string | undefined): string | undefined {
  return step(model, fromId, 'code', 1)
}

/** Step to the previous code block (undefined at the thread's start). */
export function prevCodeBlock(model: ThreadModel, fromId: string | undefined): string | undefined {
  return step(model, fromId, 'code', -1)
}

/** The rail item for a stable id (the activation/current-item lookup). */
export function threadItemById(model: ThreadModel, id: string | undefined): ThreadItem | undefined {
  if (id === undefined) return undefined
  return model.items.find((item) => item.id === id)
}
