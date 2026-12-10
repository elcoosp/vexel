/**
 * M158 (milestones/M158.md) — the claude.ai selector table.
 *
 *   "Fixtures/canary." / "Adapter implementation."
 *
 * This file is the ONLY module allowed to hold claude.ai-specific
 * selector literals (the M7 no-obfuscated-selectors discipline, extended
 * per adapter: site knowledge stays inside the adapter that owns it).
 * Every entry documents:
 *   - what it anchors and why it exists,
 *   - whether it is a PRIMARY anchor (structural/ARIA/semantic element
 *     names and app-owned attributes, stable) or a FALLBACK (modeled
 *     shape, expected to drift),
 *   - the `date verified` stamp — the claude corpus is GENERATED (the
 *     M8 capture workflow has not run against the live site yet), so
 *     every stamp reads `pending live canary (M158)` until the first
 *     live drill refreshes it.
 *
 * Rule (AGENTS.md §3B + M7 locale-neutral): never match on visible text or
 * `aria-label` TEXT — only roles, relationships and attribute presence.
 * The claude anchors below are the app's SEMANTIC custom attributes
 * (`data-testid` hooks) and named library/class handles (no obfuscated
 * utility-class matching beyond the documented content font wrappers).
 */

export const CLAUDE_ANCHORS = {
  // ---- turn structure ----------------------------------------------------
  /**
   * PRIMARY. The assistant response element: the app stamps every message
   * with an app-owned semantic test hook, and the assistant variant is the
   * turn's answer side. Claude does NOT wrap an exchange in a container —
   * user and assistant messages are flat siblings — so the turn root IS
   * the assistant message and the adapter pairs it with the preceding
   * user message (the gemini pair-walk rule, mirrored). date verified:
   * pending live canary (M158 — generated corpus).
   */
  turnRoot: '[data-testid="assistant-message"]',
  /**
   * PRIMARY. The prompt side of the exchange: the sibling user message the
   * adapter walks back to from an assistant message (skipping Vexel UI and
   * non-message nodes). The user handle; text lives in the inner content
   * wrapper. date verified: pending live canary (M158 — generated corpus).
   */
  turnUser: '[data-testid="user-message"]',
  /**
   * PRIMARY (generic semantics). An element that continues the conversation
   * — its presence AFTER an assistant message proves the response finished
   * even while the action row has not rendered yet (the AI-Mode
   * following-response rule, mirrored). date verified: pending live canary
   * (M158 — generated corpus).
   */
  followingTurn: '[data-testid="user-message"], [data-testid="assistant-message"]',
  /**
   * FALLBACK. The answer content subtree inside an assistant message (the
   * app's content font wrapper — prose, lists, tables and code). The M49
   * response-model walker starts here; when the wrapper is absent the
   * whole assistant message degrades into the handle. date verified:
   * pending live canary (M158 — generated corpus).
   */
  answerBody: '.font-claude-message',
  /**
   * FALLBACK. The post-completion action row an assistant message hosts
   * once it finished streaming (copy / feedback affordances). Modeled from
   * the generated corpus: while an answer streams the row has not
   * rendered, so its presence is the per-turn completion corroboration.
   * The M9 state machine (quiescence + composer affordance) owns the
   * dynamic verdict — this anchor only stamps the static `complete` flag.
   * date verified: pending live canary (M158 — generated corpus).
   */
  completeActions: '[data-testid="message-actions"]',

  // ---- composer ----------------------------------------------------------
  /**
   * PRIMARY. The composer editable: the named editor library class on the
   * app's contenteditable host (the library ships the class; it is an
   * app-owned semantic handle, not an obfuscated utility name). The
   * palette dock mount and the paste pipeline scope through it.
   * date verified: pending live canary (M158 — generated corpus).
   */
  composerEditable: '.ProseMirror[contenteditable="true"]',
  /**
   * PRIMARY (generic semantics). The composer editable fallback set:
   * textarea and every contenteditable variant — `true`,
   * `plaintext-only` and the empty value (BUG-06 parity with the other
   * site adapters' generic editable).
   * date verified: pending live canary (M158 — generated corpus).
   */
  genericEditable:
    'textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""]',
  /**
   * PRIMARY (generic semantics). The composer host region (the form the
   * app wraps the composer in). The affordance scan and the attachment
   * scope read THROUGH it — a page-wide button scan would match
   * answer-side chrome (M7 relationship rule). date verified: pending
   * live canary (M158 — generated corpus).
   */
  composerRegion: 'form',
  /**
   * PRIMARY. The transient stop control the composer hosts while an
   * answer streams (the app's own semantic test hook). The affordance is
   * locale-neutral by construction: a stop control present means `stop`,
   * its absence with a send control means `send`. Labels are never read
   * (M7 locale-neutral rule). date verified: pending live canary
   * (M158 — generated corpus).
   */
  composerStop: '[data-testid="stop-button"]',
  /**
   * PRIMARY. The idle send control (the same app-owned semantic hook
   * vocabulary). date verified: pending live canary (M158 — generated
   * corpus).
   */
  composerSend: '[data-testid="send-button"]',
  /**
   * PRIMARY (generic). The composer's attachment file input.
   * date verified: pending live canary (M158 — generated corpus).
   */
  composerFileInput: 'input[type="file"]',
  /**
   * FALLBACK. Attachment chips inside the composer region — role=listitem
   * rows scoped THROUGH the composer region (M41 rule: never page-wide,
   * never matched by chip label text).
   * date verified: pending live canary (M158 — generated corpus).
   */
  composerAttachmentChips: '[role="listitem"]',
  /**
   * FALLBACK. The remove affordance inside an attachment chip — the LAST
   * button/role=button in the row (modeled like the chatgpt chip shape).
   * The adapter verifies the removal instead of trusting the click.
   * date verified: pending live canary (M158 — generated corpus).
   */
  attachmentRemoveControl: 'button, [role="button"]',

  // ---- code cards --------------------------------------------------------
  /**
   * FALLBACK. The code-card wrapper the app renders around a fenced block
   * (header chrome + pre). Modeled from the generated corpus; the adapter
   * falls back to the generic ancestor chain when the wrapper is absent.
   * date verified: pending live canary (M158 — generated corpus).
   */
  codeCardContainer: '.code-block-container',
  /**
   * PRIMARY (generic). The fenced code block itself (`pre code`) —
   * shared semantics across sites, centralized in each adapter's table.
   * date verified: pending live canary (M158 — generated corpus).
   */
  codeBlock: 'pre code',
} as const

export type ClaudeAnchors = typeof CLAUDE_ANCHORS
