/**
 * M7 (milestones/M7.md) — the SiteAdapter contract.
 *
 *   "Define `SiteAdapter` interface: `detect()`, `composer()`,
 *   `submitButton()`, `turns(): Turn[]`, `turn.user()`, `turn.answer()`,
 *   `turn.codeCards()`, `isStreaming()`, `scrollRoot()`, `onTurnsChanged(cb)`,
 *   `health(): AdapterHealth`."
 *
 * Design (M7.md §Design notes):
 * - Adapters return lightweight handles rather than caching elements.
 * - Locale-neutral rule: never match on visible text or `aria-label` text —
 *   only roles, relationships and attribute presence.
 * - Every query returns an `AdapterResult` with a confidence level
 *   (`primary` = the documented anchor resolved, `fallback` = the generic
 *   semantic path resolved, `missing` = nothing resolved) so features
 *   degrade instead of crashing when Google changes (mutation-tested).
 * - `health()` reports which anchors resolved — the payload the M5
 *   diagnostics and the M8 canary read.
 *
 * This module is pure typing: no DOM access, no imports.
 */

export type AdapterConfidence = 'primary' | 'fallback' | 'missing'

export interface AdapterResult<T> {
  /** The resolved handle, or null when the anchor is missing. */
  value: T | null
  confidence: AdapterConfidence
  /** Which anchor produced the result (diagnostics-facing, stable key). */
  via: string
}

export interface AdapterTurn {
  /** The turn container (the adapter's primary turn anchor or its fallback). */
  root: HTMLElement
  /** The user prompt element inside the turn (null when unresolved). */
  user: HTMLElement | null
  /** The answer body inside the turn (null when unresolved). */
  answer: HTMLElement | null
  /** Turn finished: the adapter's completion rule (complete attribute or a following-response marker). */
  complete: boolean
}

export interface AdapterCodeCard {
  /** The card container (the ancestor holding the <pre> and its chrome). */
  root: HTMLElement | null
  pre: HTMLPreElement | null
  code: HTMLElement | null
  /** `language-*` class on the code element, when present. */
  lang: string | null
}

export interface AdapterAnchorReport {
  /** Stable anchor key, e.g. `composer.plate`, `turn.user`. */
  anchor: string
  resolved: boolean
  confidence: AdapterConfidence
}

export interface AdapterHealth {
  adapter: 'google-ai-mode'
  /** Whether the page was detected as AI Mode at the last detect() call. */
  detected: boolean
  /** resolved / attempted anchor ratio over the queries run so far (0..1). */
  score: number
  /** One report per anchor attempted since the last dispose(). */
  anchors: AdapterAnchorReport[]
}

export interface SiteAdapter {
  readonly id: 'google-ai-mode'
  /** AI Mode? URL params (`udm=50`, `atvm`) first, then a structural probe. */
  detect(): boolean
  /** The composer editable (textarea / contenteditable) with its plate. */
  composer(): AdapterResult<HTMLElement>
  /** The send button, found structurally (never via localized label text). */
  submitButton(): AdapterResult<HTMLElement>
  /** The conversation turns, oldest first. */
  turns(): AdapterTurn[]
  /** Code cards as `pre>code` blocks plus their card container. */
  codeCards(root?: ParentNode): AdapterCodeCard[]
  /** Locale-independent streaming state (shared mutation-quiescence tracker). */
  isStreaming(): boolean
  /** Record user-visible activity for the quiescence tracker. */
  markActivity(): void
  /** The scrolling container of the thread. */
  scrollRoot(): AdapterResult<HTMLElement | Document>
  /** Subscribe to thread mutations (M10's observer hub replaces this). */
  onTurnsChanged(cb: () => void): () => void
  /** Anchor-resolution report (diagnostics + canary payload). */
  health(): AdapterHealth
  /** Disconnect the tracker + observer and reset the health ledger. */
  dispose(): void
}
