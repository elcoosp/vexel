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
 * This module is pure typing: no DOM access, no runtime imports (the M49
 * ResponseModel rides in as a type-only import).
 */

import type { ResponseModel } from './response-model.ts'

/**
 * M156/M157/M158/M159/M160 (milestones/M156.md, M157.md, M158.md, M159.md,
 * M160.md) — the adapter id vocabulary. Each id names the site adapter that
 * owns it (the M7 "the adapter is the only code allowed to know a site's
 * DOM" rule, keyed); the union grows with every M155 bootstrapped adapter.
 * `google-ai-mode` keeps the pre-M156 default position in the union. M160
 * adds the four long-tail sites and `generic` — the heuristic fallback
 * adapter that only ever runs on an explicitly granted origin (the M160
 * permission gate), never on a known adapter host.
 */
export type AdapterId =
  | 'google-ai-mode'
  | 'gemini'
  | 'chatgpt'
  | 'claude'
  | 'perplexity'
  | 'copilot'
  | 'mistral'
  | 'deepseek'
  | 'grok'
  | 'generic'

/**
 * The runtime vocabulary (the M161 site filter's options, the matrix
 * consumers) — the ONE list, kept next to the type it mirrors. A new
 * adapter adds itself here in the same PR as the union (the registry's
 * `Record<AdapterId, …>` shape fails the build otherwise).
 */
export const ADAPTER_IDS: readonly AdapterId[] = [
  'google-ai-mode',
  'gemini',
  'chatgpt',
  'claude',
  'perplexity',
  'copilot',
  'mistral',
  'deepseek',
  'grok',
  'generic',
]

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

/**
 * M9 (milestones/M9.md) — the per-turn lifecycle state produced by
 * `adapter.turnState(turn)`:
 *
 *   "Expose `adapter.turnState(turn)` … producing a reliable
 *    `idle | streaming | complete` state per turn."
 */
export type TurnState = 'idle' | 'streaming' | 'complete'

/**
 * M9 — the affordance state of the composer's action slot, read by ROLE AND
 * POSITION (never by localized label text): while an answer streams the
 * composer hosts the transient stop control, so the slot carries more than
 * one action button; the idle shape is exactly one (send). `unknown` means
 * the composer plate did not resolve — the signal abstains.
 */
export type ComposerAffordance = 'send' | 'stop' | 'unknown'

/**
 * M9 — structural subset of the M5 logger the adapter needs for the
 * decision log. Declared here so `types.ts` stays import-free (pure
 * typing): the real logger satisfies it structurally.
 */
export interface TurnStateDecisionLog {
  debug(scope: string, msg: string, data?: Record<string, unknown>): void
}

export interface AdapterHealth {
  adapter: AdapterId
  /** Whether the page was detected as AI Mode at the last detect() call. */
  detected: boolean
  /** resolved / attempted anchor ratio over the queries run so far (0..1). */
  score: number
  /** One report per anchor attempted since the last dispose(). */
  anchors: AdapterAnchorReport[]
}

/**
 * M41 (milestones/M41.md) — one composer attachment, as the adapter sees
 * it. `file` is present only for file-input-backed attachments (the paste
 * pipeline's own); host chips carry their DOM handle and (when the host
 * renders one) the remove control. The name is READ as data (title /
 * aria-label / text) — matching on it is still forbidden (M7 rule).
 */
export interface AdapterAttachment {
  /** The chip element (role=listitem in the tray) or the file input. */
  root: HTMLElement
  /** Best-effort display name; null when the host exposes none. */
  name: string | null
  /** The backing File when the attachment lives in the composer input. */
  file: File | null
  /** The host's remove affordance inside the chip, when present. */
  removeControl: HTMLElement | null
}

export interface SiteAdapter {
  /** The owning site adapter id (the health ledger's key; see AdapterId). */
  readonly id: AdapterId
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
  /** Locale-independent streaming state (derived page-level signal, M9). */
  isStreaming(): boolean
  /** Record user-visible activity for the quiescence tracker. */
  markActivity(): void
  /**
   * M9 — the per-turn lifecycle state, combining the completion anchors
   * (authoritative), the adaptive mutation-quiescence window and the
   * composer's stop/send affordance (role + position, never label text).
   * Completion is re-derived from `turn.root` anchors, never trusted from a
   * cached flag.
   */
  turnState(turn: AdapterTurn): TurnState
  /**
   * M9 — the composer affordance signal: `stop` while the plate's action
   * slot hosts the transient stop control, `send` for the idle shape,
   * `unknown` when the composer plate did not resolve.
   */
  composerAffordance(): AdapterResult<ComposerAffordance>
  /**
   * M9 — the `turn:complete` event: fires once per turn transitioning into
   * the `complete` state, evaluated on adapter-observed mutations. Returns
   * the unsubscribe function.
   */
  onTurnComplete(cb: (turn: AdapterTurn) => void): () => void
  /** The scrolling container of the thread. */
  scrollRoot(): AdapterResult<HTMLElement | Document>
  /** Subscribe to thread mutations (M10's observer hub replaces this). */
  onTurnsChanged(cb: () => void): () => void
  /** Anchor-resolution report (diagnostics + canary payload). */
  health(): AdapterHealth
  /**
   * M41 (milestones/M41.md) — "Adapter API to list composer attachments
   * and remove them." Optional so pre-M41 adapters (and every test double
   * built against the M7 shape) keep satisfying the contract; features
   * degrade when absent. Returns the composer's chips plus the composer
   * file input's files (one truth for the attachment manager).
   */
  attachments?(): AdapterAttachment[]
  /**
   * M41 — remove a host-chip attachment by clicking the host's own remove
   * control (the risk mitigation: "simulate user click on host remove
   * control via adapter, verify"). Resolves false when the chip survives
   * (fail-closed — the caller keeps the row); input-backed attachments
   * have no host control and resolve false (the file seam removes them).
   */
  removeAttachment?(attachment: AdapterAttachment): Promise<boolean>
  /**
   * M49 (milestones/M49.md) — "API for features to consume blocks without
   * touching DOM." Builds the structured ResponseModel (turns → ordered
   * heading/text/list/table/citation/code blocks) over the current turns,
   * with per-block provenance (`authoritative` = backed by the page's own
   * data-layer payload, `reconstructed` = built from DOM text) and the
   * quantified payload coverage. Optional like the M41 seam so pre-M49
   * adapters and M7-shape test doubles keep satisfying the contract.
   */
  responseModel?(): ResponseModel
  /** Disconnect the tracker + observer and reset the health ledger. */
  dispose(): void
}
