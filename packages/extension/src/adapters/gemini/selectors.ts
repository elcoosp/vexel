/**
 * M156 (milestones/M156.md) — the gemini selector table.
 *
 *   "Fixtures and canary for Gemini pages." / "Adapter implementation with
 *    ResponseModel."
 *
 * This file is the ONLY module allowed to hold gemini.google.com-specific
 * selector literals (the M7 no-obfuscated-selectors discipline, extended
 * per adapter: site knowledge stays inside the adapter that owns it).
 * Every entry documents:
 *   - what it anchors and why it exists,
 *   - whether it is a PRIMARY anchor (structural/ARIA/semantic element
 *     names, stable) or a FALLBACK (modeled shape, expected to drift),
 *   - the `date verified` stamp — the gemini corpus is GENERATED (the M8
 *     capture workflow has not run against the live site yet), so every
 *     stamp reads `pending live canary (M156)` until the first live drill
 *     refreshes it.
 *
 * Rule (AGENTS.md §3B + M7 locale-neutral): never match on visible text or
 * `aria-label` TEXT — only roles, relationships and attribute presence.
 * The gemini anchors below are the app's SEMANTIC custom elements and
 * app-owned attributes (no obfuscated classes, no jsname-style handles).
 */

export const GEMINI_ANCHORS = {
  // ---- turn structure ----------------------------------------------------
  /**
   * PRIMARY. The response side of a conversation exchange, rendered as the
   * app's semantic custom element. Present on every answer once the shell
   * appears; the turn-pair walk pairs it with the preceding user-query.
   * date verified: pending live canary (M156 — generated corpus).
   */
  turnRoot: 'model-response',
  /**
   * PRIMARY. The prompt side of the exchange (the sibling immediately
   * BEFORE its model-response in document order). The adapter reads it as
   * the turn's user handle; text lives in the inner query-text wrapper.
   * date verified: pending live canary (M156 — generated corpus).
   */
  turnUser: 'user-query',
  /**
   * PRIMARY (generic semantics). An element that continues the exchange —
   * its presence AFTER a model-response proves that response finished even
   * while the footer affordance has not rendered yet (the AI-Mode
   * following-response rule, mirrored for gemini).
   * date verified: pending live canary (M156 — generated corpus).
   */
  followingTurn: 'user-query, model-response',
  /**
   * PRIMARY. The answer body subtree inside a model-response (prose, lists,
   * tables and code). The M49 response-model walker starts here.
   * date verified: pending live canary (M156 — generated corpus).
   */
  answerBody: 'message-content',
  /**
   * PRIMARY. The prompt's inner text wrapper inside user-query.
   * date verified: pending live canary (M156 — generated corpus).
   */
  userText: 'query-text',
  /**
   * FALLBACK. The post-completion actions row a model-response hosts once
   * it finished streaming (copy / feedback affordances). Modeled from the
   * generated corpus: while an answer streams the row has not rendered, so
   * its presence is the per-turn completion corroboration. The M9 state
   * machine (quiescence + composer affordance) owns the dynamic verdict —
   * this anchor only stamps the static `complete` flag.
   * date verified: pending live canary (M156 — generated corpus).
   */
  completeFooter: '.response-footer',

  // ---- composer ----------------------------------------------------------
  /**
   * PRIMARY. The composer's own semantic custom element hosting the
   * editable. The palette dock mount and the paste pipeline scope through
   * it. date verified: pending live canary (M156 — generated corpus).
   */
  composerPlate: 'rich-textarea',
  /**
   * PRIMARY (generic semantics). The composer editable set: textarea and
   * every contenteditable variant — `true`, `plaintext-only` and the empty
   * value (BUG-06 parity with the AI-Mode adapter's generic editable).
   * date verified: pending live canary (M156 — generated corpus).
   */
  composerEditable:
    'textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""]',
  /**
   * PRIMARY. The composer host region (the input area shell). The
   * submit/affordance scan is scoped THROUGH it — a page-wide button scan
   * would match answer-side chrome (M7 relationship rule).
   * date verified: pending live canary (M156 — generated corpus).
   */
  composerRegion: 'input-area-container',
  /**
   * PRIMARY (generic semantics). The composer's action buttons — the M9
   * stop/send affordance signal, read strictly by ROLE AND POSITION: the
   * idle shape hosts exactly one action button (send); while an answer
   * streams the composer additionally hosts the transient stop control, so
   * MORE THAN ONE action button means `stop`. Never resolved by label text
   * (M7 locale-neutral rule). Modeled from the generated corpus states;
   * NOTE the known drift risk: extra persistent composer tools (mic,
   * model toggles) would break the count — the canary drill owns the
   * refresh and the quiescence-only classification degrades safely.
   * date verified: pending live canary (M156 — generated corpus).
   */
  composerActionButtons: 'button, [role="button"]',
  /**
   * PRIMARY (generic). The composer's attachment file input.
   * date verified: pending live canary (M156 — generated corpus).
   */
  composerFileInput: 'input[type="file"]',
  /**
   * FALLBACK. Attachment chips inside the composer region — role=listitem
   * rows scoped THROUGH the composer region (M41 rule: never page-wide,
   * never matched by chip label text).
   * date verified: pending live canary (M156 — generated corpus).
   */
  composerAttachmentChips: '[role="listitem"]',
  /**
   * FALLBACK. The remove affordance inside an attachment chip — the LAST
   * button/role=button in the row (modeled like the AI-Mode chip shape).
   * The adapter verifies the removal instead of trusting the click.
   * date verified: pending live canary (M156 — generated corpus).
   */
  attachmentRemoveControl: 'button, [role="button"]',

  // ---- code cards --------------------------------------------------------
  /**
   * FALLBACK. The code-card wrapper gemini renders around a fenced block
   * (header chrome + pre). Modeled from the generated corpus; the adapter
   * falls back to the generic ancestor chain when the wrapper is absent.
   * date verified: pending live canary (M156 — generated corpus).
   */
  codeCardContainer: '.code-container',
  /**
   * PRIMARY (generic). The fenced code block itself (`pre code`) — shared
   * semantics across sites, centralized in each adapter's table.
   * date verified: pending live canary (M156 — generated corpus).
   */
  codeBlock: 'pre code',
} as const

export type GeminiAnchors = typeof GEMINI_ANCHORS
