/**
 * M160 (milestones/M160.md) — the grok.com selector table.
 *
 *   "Adapters for 4 additional sites with minimal feature sets."
 *
 * This file is the ONLY module allowed to hold grok.com-specific selector
 * literals (the M7 no-obfuscated-selectors discipline, extended per
 * adapter: site knowledge stays inside the adapter that owns it). Every
 * entry documents:
 *   - what it anchors and why it exists,
 *   - whether it is a PRIMARY anchor (structural/ARIA/semantic element
 *     names and app-owned attributes, stable) or a FALLBACK (modeled
 *     shape, expected to drift),
 *   - the `date verified` stamp — the grok corpus is GENERATED (the M8
 *     capture workflow has not run against the live site yet), so every
 *     stamp reads `pending live canary (M160)` until the first live
 *     drill refreshes it.
 *
 * Rule (AGENTS.md §3B + M7 locale-neutral): never match on visible text or
 * `aria-label` TEXT — only roles, relationships and attribute presence.
 * The grok anchors below are the app's SEMANTIC custom attributes
 * (`data-testid` hooks) and generic element semantics. The x.com/grok
 * surface is deliberately OUT of scope (the registry answers grok.com
 * only — a different app host with a different DOM; adding it is a
 * canary-backed follow-up, not a guessed table).
 */

export const GROK_ANCHORS = {
  // ---- turn structure ----------------------------------------------------
  /**
   * PRIMARY. The per-exchange container: the app renders every exchange
   * (user message + response + the post-completion action row) as one
   * thread item stamped with an app-owned semantic test hook — the
   * chatgpt container rule, mirrored. date verified: pending live canary
   * (M160 — generated corpus).
   */
  turnRoot: '[data-testid="chat-turn"]',
  /**
   * PRIMARY. The user prompt inside a thread item (the app-owned semantic
   * hook). The turn's user handle; the text lives in the element itself.
   * date verified: pending live canary (M160 — generated corpus).
   */
  userMessage: '[data-testid="user-message"]',
  /**
   * PRIMARY. The answer content subtree inside a thread item (prose,
   * lists, tables and code). The turn's answer handle; a thread item
   * without one is not a turn. date verified: pending live canary
   * (M160 — generated corpus).
   */
  answerBody: '[data-testid="assistant-message"]',
  /**
   * PRIMARY (generic semantics). An element that continues the thread —
   * its presence AFTER a thread item proves that exchange finished even
   * while the action row has not rendered yet (the AI-Mode
   * following-response rule, mirrored). date verified: pending live
   * canary (M160 — generated corpus).
   */
  followingTurn: '[data-testid="chat-turn"]',
  /**
   * FALLBACK. The post-completion action row a thread item hosts once it
   * finished streaming (copy / share affordances). Modeled from the
   * generated corpus: while an answer streams the row has not rendered,
   * so its presence is the per-turn completion corroboration. The M9
   * state machine (quiescence + composer affordance) owns the dynamic
   * verdict — this anchor only stamps the static `complete` flag.
   * date verified: pending live canary (M160 — generated corpus).
   */
  completeActions: '[data-testid="message-actions"]',

  // ---- composer ----------------------------------------------------------
  /**
   * PRIMARY. The composer editable: the app's composer textarea (generic
   * element semantics — the app renders a plain textarea inside its
   * composer shell). The palette dock mount and the paste pipeline scope
   * through it. date verified: pending live canary (M160 — generated
   * corpus).
   */
  composerEditable: 'textarea',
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
  composerSend: '[data-testid="send-button"]',

  // ---- code cards --------------------------------------------------------
  /**
   * FALLBACK. The code-card wrapper the app renders around a fenced block
   * (header chrome + pre). Modeled from the generated corpus; the adapter
   * falls back to the generic ancestor chain when the wrapper is absent.
   * date verified: pending live canary (M160 — generated corpus).
   */
  codeCardContainer: '.code-container',
  /**
   * PRIMARY (generic). The fenced code block itself (`pre code`) —
   * shared semantics across sites, centralized in each adapter's table.
   * date verified: pending live canary (M160 — generated corpus).
   */
  codeBlock: 'pre code',
} as const

export type GrokAnchors = typeof GROK_ANCHORS
