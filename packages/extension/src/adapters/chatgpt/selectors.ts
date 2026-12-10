/**
 * M157 (milestones/M157.md) — the chatgpt selector table.
 *
 *   "Fixtures/canary." / "Adapter with composer, attachments, turns, code
 *    blocks."
 *
 * This file is the ONLY module allowed to hold chatgpt.com-specific
 * selector literals (the M7 no-obfuscated-selectors discipline, extended
 * per adapter: site knowledge stays inside the adapter that owns it).
 * Every entry documents:
 *   - what it anchors and why it exists,
 *   - whether it is a PRIMARY anchor (structural/ARIA/semantic element
 *     names and app-owned attributes, stable) or a FALLBACK (modeled
 *     shape, expected to drift),
 *   - the `date verified` stamp — the chatgpt corpus is GENERATED (the
 *     M8 capture workflow has not run against the live site yet), so
 *     every stamp reads `pending live canary (M157)` until the first
 *     live drill refreshes it.
 *
 * Rule (AGENTS.md §3B + M7 locale-neutral): never match on visible text or
 * `aria-label` TEXT — only roles, relationships and attribute presence.
 * The chatgpt anchors below are the app's SEMANTIC custom attributes and
 * app-owned ids/test hooks (no obfuscated utility-class matching).
 */

export const CHATGPT_ANCHORS = {
  // ---- turn structure ----------------------------------------------------
  /**
   * PRIMARY. The per-exchange semantic container: the app renders every
   * exchange as an <article> holding the user message, the assistant
   * message and (once finished) the action row. Semantic HTML element,
   * scoped by the adapter (an article qualifies as a turn only when it
   * hosts an assistant message). date verified: pending live canary
   * (M157 — generated corpus).
   */
  turnRoot: 'article',
  /**
   * PRIMARY. The message-role attribute the app stamps on every message
   * element — attribute VALUE matching on an app-owned semantic hook
   * (not locale text, not an obfuscated handle). The user prompt.
   * date verified: pending live canary (M157 — generated corpus).
   */
  userMessage: '[data-message-author-role="user"]',
  /**
   * PRIMARY. The assistant response (same semantic hook, assistant role).
   * The turn's answer handle; an article without one is not a turn.
   * date verified: pending live canary (M157 — generated corpus).
   */
  answerMessage: '[data-message-author-role="assistant"]',
  /**
   * PRIMARY. An element that continues the conversation — its presence
   * AFTER an article proves the exchange finished even while the action
   * row has not rendered yet (the AI-Mode following-response rule,
   * mirrored). date verified: pending live canary (M157 — generated
   * corpus).
   */
  followingTurn: 'article',
  /**
   * PRIMARY. The answer content subtree inside an assistant message (the
   * markdown wrapper — prose, lists, tables and code). The M49
   * response-model walker starts here. date verified: pending live
   * canary (M157 — generated corpus).
   */
  answerBody: '.markdown',

  // ---- completion affordance ---------------------------------------------
  /**
   * FALLBACK. The post-completion action row an exchange hosts once it
   * finished streaming (copy / feedback affordances). Modeled from the
   * generated corpus: while an answer streams the row has not rendered,
   * so its presence is the per-turn completion corroboration. The M9
   * state machine (quiescence + composer affordance) owns the dynamic
   * verdict — this anchor only stamps the static `complete` flag.
   * date verified: pending live canary (M157 — generated corpus).
   */
  completeActions: '.conversation-actions',

  // ---- composer ----------------------------------------------------------
  /**
   * PRIMARY. The composer editable: the app-owned stable element id on a
   * contenteditable host. The palette dock mount and the paste pipeline
   * scope through it. date verified: pending live canary (M157 —
   * generated corpus).
   */
  composerEditable: '#prompt-textarea',
  /**
   * PRIMARY (generic semantics). The composer editable fallback set:
   * textarea and every contenteditable variant — `true`,
   * `plaintext-only` and the empty value (BUG-06 parity with the
   * google-ai-mode adapter's generic editable).
   * date verified: pending live canary (M157 — generated corpus).
   */
  genericEditable:
    'textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""]',
  /**
   * PRIMARY. The composer host region (the composer form). The
   * affordance scan and the attachment scope read THROUGH it — a
   * page-wide button scan would match answer-side chrome (M7
   * relationship rule). date verified: pending live canary (M157 —
   * generated corpus).
   */
  composerRegion: 'form',
  /**
   * PRIMARY. The transient stop control the composer hosts while an
   * answer streams. ChatGPT's composer permanently hosts EXTRA tools
   * (mic, dictation, model pickers), so the M9 COUNT rule (idle shape =
   * one button) does NOT transfer — the app's own semantic test hooks
   * are the locale-neutral signal instead: a stop control present means
   * `stop`, its absence with a send control means `send`. Labels are
   * never read (M7 locale-neutral rule). date verified: pending live
   * canary (M157 — generated corpus).
   */
  composerStop: '[data-testid="stop-button"]',
  /**
   * PRIMARY. The idle send control (the same app-owned semantic hook
   * vocabulary). date verified: pending live canary (M157 — generated
   * corpus).
   */
  composerSend: '[data-testid="send-button"]',
  /**
   * PRIMARY (generic). The composer's attachment file input.
   * date verified: pending live canary (M157 — generated corpus).
   */
  composerFileInput: 'input[type="file"]',
  /**
   * FALLBACK. Attachment chips inside the composer region — role=listitem
   * rows scoped THROUGH the composer region (M41 rule: never page-wide,
   * never matched by chip label text).
   * date verified: pending live canary (M157 — generated corpus).
   */
  composerAttachmentChips: '[role="listitem"]',
  /**
   * FALLBACK. The remove affordance inside an attachment chip — the LAST
   * button/role=button in the row (modeled like the AI-Mode chip shape).
   * The adapter verifies the removal instead of trusting the click.
   * date verified: pending live canary (M157 — generated corpus).
   */
  attachmentRemoveControl: 'button, [role="button"]',

  // ---- code cards --------------------------------------------------------
  /**
   * FALLBACK. The code-card wrapper the app renders around a fenced
   * block (header chrome + pre). Modeled from the generated corpus; the
   * adapter falls back to the generic ancestor chain when the wrapper is
   * absent. date verified: pending live canary (M157 — generated
   * corpus).
   */
  codeCardContainer: '.code-block-container',
  /**
   * PRIMARY (generic). The fenced code block itself (`pre code`) —
   * shared semantics across sites, centralized in each adapter's table.
   * date verified: pending live canary (M157 — generated corpus).
   */
  codeBlock: 'pre code',
} as const

export type ChatGptAnchors = typeof CHATGPT_ANCHORS
