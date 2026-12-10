/**
 * M159 (milestones/M159.md) — the perplexity.ai selector table.
 *
 *   "Fixtures/canary." / "Adapter with citation blocks."
 *
 * This file is the ONLY module allowed to hold perplexity.ai-specific
 * selector literals (the M7 no-obfuscated-selectors discipline, extended
 * per adapter: site knowledge stays inside the adapter that owns it).
 * Every entry documents:
 *   - what it anchors and why it exists,
 *   - whether it is a PRIMARY anchor (structural/ARIA/semantic element
 *     names and app-owned attributes, stable) or a FALLBACK (modeled
 *     shape, expected to drift),
 *   - the `date verified` stamp — the perplexity corpus is GENERATED (the
 *     M8 capture workflow has not run against the live site yet), so
 *     every stamp reads `pending live canary (M159)` until the first
 *     live drill refreshes it.
 *
 * Rule (AGENTS.md §3B + M7 locale-neutral): never match on visible text or
 * `aria-label` TEXT — only roles, relationships and attribute presence.
 * The perplexity anchors below are the app's SEMANTIC custom attributes
 * (`data-testid` hooks) and generic element semantics.
 *
 * Citations (the M159 emphasis): the app renders each answer's sources
 * tray as a SEMANTIC LIST whose items carry links, inside the answer body
 * (`answerBody` below hosts it). The shared M49 block walker already
 * classifies exactly that shape — a role=list container whose items carry
 * `a[href]` — as ordered citation blocks (text + href), so the adapter
 * needs NO citation-specific walk: resolving the answer body correctly IS
 * the citation seam. The tray anchor below scopes the M121 panel's
 * "open sources" affordance and documents the shape for the canary.
 */

export const PERPLEXITY_ANCHORS = {
  // ---- turn structure ----------------------------------------------------
  /**
   * PRIMARY. The per-exchange container: the app renders every exchange
   * (query + answer + the post-completion action row) as one thread item
   * stamped with an app-owned semantic test hook — the chatgpt container
   * rule (article per exchange), mirrored. date verified: pending live
   * canary (M159 — generated corpus).
   */
  turnRoot: '[data-testid="thread-item"]',
  /**
   * PRIMARY. The query side inside a thread item (the app-owned semantic
   * hook). The turn's user handle; the text lives in the element itself.
   * date verified: pending live canary (M159 — generated corpus).
   */
  turnUser: '[data-testid="thread-item-query"]',
  /**
   * PRIMARY. The answer content subtree inside a thread item (prose,
   * lists, tables, code and the sources tray). The M49 response-model
   * walker starts here — and because the app hosts its citation tray
   * INSIDE this subtree as a role=list with links, the shared walker's
   * list-with-links rule yields the citation blocks (the M159 emphasis).
   * date verified: pending live canary (M159 — generated corpus).
   */
  answerBody: '[data-testid="thread-item-answer"]',
  /**
   * PRIMARY (generic semantics). An element that continues the thread —
   * its presence AFTER a thread item proves that exchange finished even
   * while the action row has not rendered yet (the AI-Mode
   * following-response rule, mirrored). date verified: pending live
   * canary (M159 — generated corpus).
   */
  followingTurn: '[data-testid="thread-item"]',
  /**
   * PRIMARY. The answer's sources tray: a semantic list (role=list) whose
   * items carry `a[href]` — the citation shape the shared M49 walker
   * classifies. Scoped per answer THROUGH the answer body (never
   * page-wide — another answer's sources must not leak into this one's
   * model, the M7 relationship rule). date verified: pending live canary
   * (M159 — generated corpus).
   */
  citationSources: '[data-testid="citation-sources"]',
  /**
   * FALLBACK. The post-completion action row a thread item hosts once it
   * finished streaming (copy / share affordances). Modeled from the
   * generated corpus: while an answer streams the row has not rendered,
   * so its presence is the per-turn completion corroboration. The M9
   * state machine (quiescence + composer affordance) owns the dynamic
   * verdict — this anchor only stamps the static `complete` flag.
   * date verified: pending live canary (M159 — generated corpus).
   */
  completeActions: '[data-testid="thread-item-actions"]',

  // ---- composer ----------------------------------------------------------
  /**
   * PRIMARY. The composer editable: the app-owned stable test hook on the
   * contenteditable host. The palette dock mount and the paste pipeline
   * scope through it. date verified: pending live canary (M159 —
   * generated corpus).
   */
  composerEditable: '[data-testid="composer-textbox"]',
  /**
   * PRIMARY (generic semantics). The composer editable fallback set:
   * textarea and every contenteditable variant — `true`,
   * `plaintext-only` and the empty value (BUG-06 parity with the other
   * site adapters' generic editable).
   * date verified: pending live canary (M159 — generated corpus).
   */
  genericEditable:
    'textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""]',
  /**
   * PRIMARY (generic semantics). The composer host region (the form the
   * app wraps the composer in). The affordance scan and the attachment
   * scope read THROUGH it — a page-wide button scan would match
   * answer-side chrome (M7 relationship rule). date verified: pending
   * live canary (M159 — generated corpus).
   */
  composerRegion: 'form',
  /**
   * PRIMARY. The transient stop control the composer hosts while an
   * answer streams (the app's own semantic test hook). The affordance is
   * locale-neutral by construction: a stop control present means `stop`,
   * its absence with a submit control means `send`. Labels are never
   * read (M7 locale-neutral rule). date verified: pending live canary
   * (M159 — generated corpus).
   */
  composerStop: '[data-testid="stop-button"]',
  /**
   * PRIMARY. The idle submit control (the same app-owned semantic hook
   * vocabulary). date verified: pending live canary (M159 — generated
   * corpus).
   */
  composerSend: '[data-testid="submit-button"]',
  /**
   * PRIMARY (generic). The composer's attachment file input.
   * date verified: pending live canary (M159 — generated corpus).
   */
  composerFileInput: 'input[type="file"]',
  /**
   * FALLBACK. Attachment chips inside the composer region — role=listitem
   * rows scoped THROUGH the composer region (M41 rule: never page-wide,
   * never matched by chip label text).
   * date verified: pending live canary (M159 — generated corpus).
   */
  composerAttachmentChips: '[role="listitem"]',
  /**
   * FALLBACK. The remove affordance inside an attachment chip — the LAST
   * button/role=button in the row (modeled like the chatgpt chip shape).
   * The adapter verifies the removal instead of trusting the click.
   * date verified: pending live canary (M159 — generated corpus).
   */
  attachmentRemoveControl: 'button, [role="button"]',

  // ---- code cards --------------------------------------------------------
  /**
   * FALLBACK. The code-card wrapper the app renders around a fenced block
   * (header chrome + pre). Modeled from the generated corpus; the adapter
   * falls back to the generic ancestor chain when the wrapper is absent.
   * date verified: pending live canary (M159 — generated corpus).
   */
  codeCardContainer: '.code-block-container',
  /**
   * PRIMARY (generic). The fenced code block itself (`pre code`) —
   * shared semantics across sites, centralized in each adapter's table.
   * date verified: pending live canary (M159 — generated corpus).
   */
  codeBlock: 'pre code',
} as const

export type PerplexityAnchors = typeof PERPLEXITY_ANCHORS
