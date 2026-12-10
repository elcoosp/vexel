/**
 * M160 (milestones/M160.md) — the copilot.microsoft.com selector table.
 *
 *   "Adapters for 4 additional sites with minimal feature sets."
 *
 * This file is the ONLY module allowed to hold copilot.microsoft.com-
 * specific selector literals (the M7 no-obfuscated-selectors discipline,
 * extended per adapter: site knowledge stays inside the adapter that owns
 * it). Every entry documents:
 *   - what it anchors and why it exists,
 *   - whether it is a PRIMARY anchor (structural/ARIA/semantic element
 *     names and app-owned attributes, stable) or a FALLBACK (modeled
 *     shape, expected to drift),
 *   - the `date verified` stamp — the copilot corpus is GENERATED (the
 *     M8 capture workflow has not run against the live site yet), so
 *     every stamp reads `pending live canary (M160)` until the first
 *     live drill refreshes it.
 *
 * Rule (AGENTS.md §3B + M7 locale-neutral): never match on visible text or
 * `aria-label` TEXT — only roles, relationships and attribute presence.
 * The copilot anchors below are the app's SEMANTIC custom attributes
 * (`data-testid` hooks) and generic element semantics.
 */

export const COPILOT_ANCHORS = {
  // ---- turn structure ----------------------------------------------------
  /**
   * PRIMARY (generic semantics). The per-exchange container: the app
   * renders every exchange (user message + response + the post-completion
   * action row) as one article — the chatgpt container rule (an article
   * qualifies as a turn only when it hosts an answer). date verified:
   * pending live canary (M160 — generated corpus).
   */
  turnRoot: 'article',
  /**
   * PRIMARY. The user prompt inside an exchange (the app-owned semantic
   * test hook). The turn's user handle; the text lives in the element
   * itself. date verified: pending live canary (M160 — generated corpus).
   */
  userMessage: '[data-testid="user-query"]',
  /**
   * PRIMARY. The assistant response (the same app-owned hook vocabulary).
   * An article without one is not a turn. date verified: pending live
   * canary (M160 — generated corpus).
   */
  answerMessage: '[data-testid="ai-response"]',
  /**
   * PRIMARY. The answer content subtree inside a response (prose, lists,
   * tables and code). The M49 response-model walker starts here — the
   * M160 minimal set keeps the walker seam out of the adapter, but the
   * answer body still scopes the turn's answer handle. date verified:
   * pending live canary (M160 — generated corpus).
   */
  answerBody: '[data-testid="response-content"]',
  /**
   * PRIMARY (generic semantics). An element that continues the thread —
   * its presence AFTER an article proves that exchange finished even
   * while the action row has not rendered yet (the AI-Mode
   * following-response rule, mirrored). date verified: pending live
   * canary (M160 — generated corpus).
   */
  followingTurn: 'article',
  /**
   * FALLBACK. The post-completion action row an exchange hosts once it
   * finished streaming (copy / feedback affordances). Modeled from the
   * generated corpus: while an answer streams the row has not rendered,
   * so its presence is the per-turn completion corroboration. The M9
   * state machine (quiescence + composer affordance) owns the dynamic
   * verdict — this anchor only stamps the static `complete` flag.
   * date verified: pending live canary (M160 — generated corpus).
   */
  completeActions: '[data-testid="turn-actions"]',

  // ---- composer ----------------------------------------------------------
  /**
   * PRIMARY. The composer editable: the app-owned element id on the
   * composer textarea. The palette dock mount and the paste pipeline
   * scope through it. date verified: pending live canary (M160 —
   * generated corpus).
   */
  composerEditable: 'textarea#userInput',
  /**
   * PRIMARY (generic semantics). The composer editable fallback set:
   * textarea and every contenteditable variant — `true`,
   * `plaintext-only` and the empty value (BUG-06 parity with the other
   * site adapters' generic editable). date verified: pending live canary
   * (M160 — generated corpus).
   */
  genericEditable:
    'textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""]',
  /**
   * PRIMARY. The composer host region (the form the app wraps the composer
   * in). The affordance scan reads THROUGH it — a page-wide button scan
   * would match answer-side chrome (M7 relationship rule). date verified:
   * pending live canary (M160 — generated corpus).
   */
  composerRegion: 'form',
  /**
   * PRIMARY. The transient stop control the composer hosts while an
   * answer streams (the app's own semantic test hook). The affordance is
   * locale-neutral by construction: a stop control present means `stop`,
   * its absence with a submit control means `send`. Labels are never
   * read (M7 locale-neutral rule). date verified: pending live canary
   * (M160 — generated corpus).
   */
  composerStop: '[data-testid="stop-button"]',
  /**
   * PRIMARY. The idle submit control (the same app-owned semantic hook
   * vocabulary). date verified: pending live canary (M160 — generated
   * corpus).
   */
  composerSend: '[data-testid="submit-button"]',

  // ---- code cards --------------------------------------------------------
  /**
   * FALLBACK. The code-card wrapper the app renders around a fenced block
   * (header chrome + pre). Modeled from the generated corpus; the adapter
   * falls back to the generic ancestor chain when the wrapper is absent.
   * date verified: pending live canary (M160 — generated corpus).
   */
  codeCardContainer: '.code-card',
  /**
   * PRIMARY (generic). The fenced code block itself (`pre code`) —
   * shared semantics across sites, centralized in each adapter's table.
   * date verified: pending live canary (M160 — generated corpus).
   */
  codeBlock: 'pre code',
} as const

export type CopilotAnchors = typeof COPILOT_ANCHORS
