/**
 * M49 (milestones/M49.md) — Response model: structured turns/blocks and
 * the stream-data spike.
 *
 *   "Prototype `ResponseModel` builder from DOM + payload with provenance
 *    flags (`authoritative` vs `reconstructed`)."
 *   "API for features to consume blocks without touching DOM."
 *   "Measure how often payload full code exists vs truncation cases in
 *    the corpus."
 *
 * The audit's root cause (M49.md §Why): repair was removed twice and
 * needed 30+ fixes because it reconstructs truncated code from DOM
 * heuristics. This module makes the structure explicit: a turn becomes
 * ordered blocks (heading/text/list/table/citation/code) and every code
 * block records whether its text comes from the page's own data layer —
 * the documented Wiz comment payload on code cards (the `wizCodeMarker`
 * entry of the selector table, date-verified there; the literal lives
 * ONLY there per the M7 guard) — (`authoritative`) or from the visible
 * DOM text (`reconstructed`).
 * Features consume the model through the adapter seam
 * (`adapter.responseModel()`, optional like the M41 attachment seam) and
 * never touch the DOM; the ADR (docs/adr/0030-response-model.md) records
 * the payload-first decision with the corpus coverage numbers.
 *
 * Site knowledge stays in the selector table (M7 rule): the marker and
 * the card-container anchor are imported from `selectors.ts`, this module
 * only walks generic semantics. No network interception happens here
 * (M49 scope note) — the payload comment already in the DOM is the only
 * data carrier read.
 */
import { AI_MODE_ANCHORS as A } from './google-ai-mode/selectors.ts'
import type { AdapterCodeCard, AdapterId, AdapterTurn } from './types.ts'

export type ResponseBlockKind = 'text' | 'heading' | 'code' | 'table' | 'list' | 'citation'

export type ResponseProvenance = 'authoritative' | 'reconstructed'

export interface ResponseBlock {
  kind: ResponseBlockKind
  provenance: ResponseProvenance
  /** The block text (code: the full source; table: rows of `a | b`). */
  text: string
  /** Heading level 1–6 (heading blocks). */
  level?: number
  /** Language tag of the code element / payload (code blocks). */
  language?: string | null
  /** Citation target (citation blocks). */
  href?: string | null
  /**
   * Code blocks only: the visible DOM text was truncated relative to the
   * payload (the payload supplies the missing tail).
   */
  truncated?: boolean
}

export interface ResponseTurnModel {
  /** The turn container the model was built from (adapter handle). */
  root: HTMLElement
  complete: boolean
  userText: string | null
  blocks: readonly ResponseBlock[]
  /**
   * M60 (milestones/M60.md) — the source element per block, aligned with
   * `blocks` by index: the interactive consumers (the nav rail's block
   * activation) scroll to the exact heading/code node without re-walking
   * the DOM. `null` for blocks assembled from a payload carrier (no single
   * source element) or stripped wrappers. Pure consumers that don't need
   * handles ignore the field.
   */
  anchors?: readonly (HTMLElement | null)[]
}

export interface ResponseCoverage {
  codeBlocks: number
  authoritative: number
  reconstructed: number
  /** authoritative / codeBlocks (0 when there are none). */
  authoritativeRatio: number
}

export interface ResponseModel {
  adapter: AdapterId
  turns: readonly ResponseTurnModel[]
  coverage: ResponseCoverage
}

/**
 * The documented data carrier: Google renders `TgQPHd|||` + the JSON of a
 * Wiz payload array (`[[[lang, fullCode]]]`) inside an HTML comment on the
 * code card; the visible `<pre>` may hold only the truncated stream
 * fragment. Stability tracked via the fixture corpus (`code-payload`,
 * `code-payload-mixed`) and the canary's payload coverage report; the
 * marker literal lives ONLY in the selector table (M7 guard).
 */
export const PAYLOAD_MARKER = A.wizCodeMarker

const PAYLOAD_MIN_TAIL = 12

/**
 * Read the payload carrier from ONE scope (a code card container or the
 * pre's wrapper): the first comment node whose value starts with the
 * documented marker and parses as the Wiz array. A malformed payload is
 * not code (PAT-04: treat as absent, never throw). The search never
 * widens past the given scope — a sibling card's payload must never leak
 * into another card's provenance (the fixture `code-payload-mixed` pins
 * exactly this); the caller decides the fallback scope.
 */
export function readPayloadCarrier(scope: ParentNode): { lang: string; code: string } | null {
  const visit = (node: Node): { lang: string; code: string } | null => {
    if (node.nodeType === 8) {
      const value = node.nodeValue ?? ''
      if (!value.startsWith(PAYLOAD_MARKER)) return null
      try {
        const parsed: unknown = JSON.parse(value.slice(PAYLOAD_MARKER.length - 2))
        const first = Array.isArray(parsed) ? parsed.find(Array.isArray) : null
        const lang =
          typeof (first as string[] | null)?.[0] === 'string' ? (first as string[])[0] : ''
        const code =
          typeof (first as string[] | null)?.[1] === 'string' ? (first as string[])[1] : ''
        if (code.length > 0) return { lang, code }
      } catch {
        // A malformed embedded payload comment is not code — absent.
      }
      return null
    }
    if (node.nodeType !== 1) return null
    if ((node as HTMLElement).hasAttribute('data-vexel-ui')) return null
    for (let child = node.firstChild; child; child = child.nextSibling) {
      const found = visit(child)
      if (found) return found
    }
    return null
  }
  return visit(scope)
}

function isHeading(el: HTMLElement): boolean {
  return el.hasAttribute('role') && el.getAttribute('role') === 'heading'
    ? true
    : /^H[1-6]$/.test(el.tagName.toUpperCase())
}

function headingLevel(el: HTMLElement): number {
  const tag = el.tagName.toUpperCase()
  if (/^H[1-6]$/.test(tag)) return Number(tag.slice(1))
  const aria = el.getAttribute('aria-level')
  return aria ? Number(aria) || 2 : 2
}

function visibleText(el: HTMLElement): string {
  return (el.textContent ?? '').replace(/\u00a0/g, ' ').trim()
}

function listText(el: HTMLElement): string {
  const items = Array.from(el.children).filter((child) => child.matches('li, [role="listitem"]'))
  return items
    .map((item) => visibleText(item as HTMLElement))
    .filter(Boolean)
    .join('\n')
}

function tableText(el: HTMLElement): string {
  const rows = Array.from(el.querySelectorAll('tr'))
  return rows
    .map((row) =>
      Array.from(row.querySelectorAll('th, td'))
        .map((cell) => visibleText(cell as HTMLElement))
        .join(' | ')
    )
    .filter((line) => line.length > 0)
    .join('\n')
}

/** The `language-*` class on a code element (the adapter's own rule). */
function codeLanguage(codeEl: HTMLElement): string | null {
  return (
    Array.from(codeEl.classList)
      .find((c) => c.startsWith('language-'))
      ?.slice(9) ?? null
  )
}

function isCodeContainer(el: HTMLElement): boolean {
  return el.tagName.toUpperCase() === 'PRE' || el.querySelector('pre code') !== null
}

/** The shared provenance rule (payload-first, card-local). */
function provenanceFor(carrier: { lang: string; code: string } | null): ResponseProvenance {
  return carrier ? 'authoritative' : 'reconstructed'
}

function isTruncated(visible: string, carrier: { lang: string; code: string } | null): boolean {
  return carrier !== null && carrier.code.length > visible.length + PAYLOAD_MIN_TAIL
}

/**
 * The canary's cheap path: code-card provenance stats WITHOUT building
 * the full model (no text/list/table walking). One `codeCards()` query +
 * one bounded carrier read per card — microseconds per 30-turn thread,
 * so the M8 contract-pipeline bench keeps its budget.
 */
export function measureCodeProvenance(cards: readonly AdapterCodeCard[]): ResponseCoverage {
  let codeBlocks = 0
  let authoritative = 0
  for (const card of cards) {
    const pre = card.pre
    if (!pre) continue
    const scope = pre.closest<HTMLElement>(A.codeCardContainer) ?? pre.parentElement ?? pre
    const carrier = readPayloadCarrier(scope)
    codeBlocks++
    if (provenanceFor(carrier) === 'authoritative') authoritative++
  }
  return {
    codeBlocks,
    authoritative,
    reconstructed: codeBlocks - authoritative,
    authoritativeRatio: codeBlocks > 0 ? authoritative / codeBlocks : 0,
  }
}

function codeBlockFrom(pre: HTMLPreElement): ResponseBlock {
  const codeEl = pre.querySelector('code') ?? pre
  const visible = (codeEl.textContent ?? '').replace(/\n$/, '').trim()
  // Card-local provenance: the card container is the primary scope; only
  // when the pre has NO container do we fall back to its immediate
  // wrapper — never the shared answer body (a sibling card's payload
  // must not leak, `code-payload-mixed` pins it).
  const card = pre.closest<HTMLElement>(A.codeCardContainer)
  const scope = card ?? pre.parentElement ?? pre
  const carrier = readPayloadCarrier(scope)
  // No runtime `instanceof HTMLElement` here: the builder runs in DOM-less
  // realms too (the fixture sweep, the canary, the bench).
  const language = codeLanguage(codeEl as HTMLElement)
  if (isTruncated(visible, carrier)) {
    return {
      kind: 'code',
      provenance: 'authoritative',
      text: (carrier as { lang: string; code: string }).code.replace(/\n$/, ''),
      language: language ?? ((carrier as { lang: string; code: string }).lang || null),
      truncated: true,
    }
  }
  if (carrier) {
    // The payload backs the block even when the visible text is complete.
    return {
      kind: 'code',
      provenance: 'authoritative',
      text: visible,
      language: language ?? (carrier.lang || null),
    }
  }
  return {
    kind: 'code',
    provenance: provenanceFor(carrier),
    text: visible,
    language,
  }
}

function citationsFrom(el: HTMLElement): ResponseBlock[] {
  const links = Array.from(el.querySelectorAll('a[href]'))
  const blocks: ResponseBlock[] = []
  for (const link of links) {
    const href = link.getAttribute('href') ?? null
    const text = visibleText(link as HTMLElement)
    if (!href || !text) continue
    blocks.push({ kind: 'citation', provenance: 'reconstructed', text, href })
  }
  return blocks
}

function hasLinkInListItems(el: HTMLElement): boolean {
  return el.querySelector('[role="listitem"] a[href], li a[href]') !== null
}

/**
 * The ordered walk: classify each element of the answer body, recurse into
 * unknown containers, skip Vexel UI wrappers and empty prose. This is the
 * block contract the features consume — no DOM below this line. The M60
 * rail rides the parallel `anchors` out-param: each pushed block records
 * the element it was derived from (aligned by index — the caller passes a
 * growable array or ignores the handles entirely).
 */
function walkBlocks(el: HTMLElement, out: ResponseBlock[], anchors?: (HTMLElement | null)[]): void {
  const record = (block: ResponseBlock, anchor: HTMLElement | null): void => {
    out.push(block)
    anchors?.push(anchor)
  }
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 8) continue
    if (node.nodeType !== 1) {
      const text = (node.textContent ?? '').replace(/\u00a0/g, ' ').trim()
      if (text) record({ kind: 'text', provenance: 'reconstructed', text }, el)
      continue
    }
    const child = node as HTMLElement
    if (child.hasAttribute('data-vexel-ui')) continue
    if (child.tagName.toUpperCase() === 'PRE' || isCodeContainer(child)) {
      const pre =
        child.tagName.toUpperCase() === 'PRE'
          ? (child as HTMLPreElement)
          : (child.querySelector('pre') as HTMLPreElement | null)
      if (pre) {
        record(codeBlockFrom(pre), pre)
        continue
      }
    }
    if (isHeading(child)) {
      record(
        {
          kind: 'heading',
          provenance: 'reconstructed',
          text: visibleText(child),
          level: headingLevel(child),
        },
        child
      )
      continue
    }
    if (child.tagName.toUpperCase() === 'TABLE') {
      record({ kind: 'table', provenance: 'reconstructed', text: tableText(child) }, child)
      continue
    }
    if (
      child.tagName.toUpperCase() === 'UL' ||
      child.tagName.toUpperCase() === 'OL' ||
      child.getAttribute('role') === 'list'
    ) {
      // The AI Mode citation shape is a semantic list whose items carry
      // links; a plain bullet list stays a list block (links ride inside
      // its item text).
      if (child.getAttribute('role') === 'list' && hasLinkInListItems(child)) {
        for (const citation of citationsFrom(child)) record(citation, child)
        continue
      }
      const text = listText(child)
      if (text) record({ kind: 'list', provenance: 'reconstructed', text }, child)
      continue
    }
    if (child.tagName.toUpperCase() === 'A' && child.getAttribute('href')) {
      const text = visibleText(child)
      if (text) {
        record(
          {
            kind: 'citation',
            provenance: 'reconstructed',
            text,
            href: child.getAttribute('href'),
          },
          child
        )
      }
      continue
    }
    const text = visibleText(child)
    if (text && (child.tagName.toUpperCase() === 'P' || child.children.length === 0)) {
      record({ kind: 'text', provenance: 'reconstructed', text }, child)
      continue
    }
    // Unknown container: recurse (the answer body nests freely).
    walkBlocks(child, out, anchors)
  }
}

/**
 * Build the model for ONE turn: ordered blocks over the answer body with
 * provenance flags, the prompt text and the completion flag. Never throws
 * on any DOM shape (the 100%-of-corpus contract) — an unresolvable answer
 * yields zero blocks, not an error. Pass `anchors` to receive the per-block
 * source elements (M60 rail activation).
 */
export function buildResponseModel(
  turn: AdapterTurn,
  anchors?: (HTMLElement | null)[]
): ResponseTurnModel {
  const blocks: ResponseBlock[] = []
  if (turn.answer) walkBlocks(turn.answer, blocks, anchors)
  const model: ResponseTurnModel = {
    root: turn.root,
    complete: turn.complete,
    userText: turn.user ? visibleText(turn.user) || null : null,
    blocks,
  }
  if (anchors) model.anchors = anchors
  return model
}

/** Quantified payload coverage over the built turns (the ADR numbers). */
export function measurePayloadCoverage(turns: readonly ResponseTurnModel[]): ResponseCoverage {
  let codeBlocks = 0
  let authoritative = 0
  for (const turn of turns) {
    for (const block of turn.blocks) {
      if (block.kind !== 'code') continue
      codeBlocks++
      if (block.provenance === 'authoritative') authoritative++
    }
  }
  return {
    codeBlocks,
    authoritative,
    reconstructed: codeBlocks - authoritative,
    authoritativeRatio: codeBlocks > 0 ? authoritative / codeBlocks : 0,
  }
}

/**
 * The full model over every turn (the `adapter.responseModel()` payload).
 * `adapterId` names the owning adapter (M156/M157 multi-adapter seam);
 * it defaults to `google-ai-mode` so the pre-M156 call sites keep their
 * provenance unchanged.
 */
export function buildFullResponseModel(
  turns: readonly AdapterTurn[],
  adapterId: AdapterId = 'google-ai-mode'
): ResponseModel {
  const models = turns.map((turn) => buildResponseModel(turn))
  return {
    adapter: adapterId,
    turns: models,
    coverage: measurePayloadCoverage(models),
  }
}
