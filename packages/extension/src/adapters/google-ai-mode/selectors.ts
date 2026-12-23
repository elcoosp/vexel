/**
 * M7 (milestones/M7.md) — the google-ai-mode selector table.
 *
 *   "Implement `google-ai-mode` adapter using only: `data-scope-id`,
 *   `data-subtree`, `data-complete`, `data-zzy`, WAI-ARIA roles/labels
 *   (locale-neutral via structure, not label text), `pre code`, heading
 *   roles, form roles; where unavoidable, isolate a fallback selector table
 *   in `adapters/google-ai-mode/selectors.ts` with a comment per entry
 *   stating *why* and *date verified*."
 *
 * This file is the ONLY module in the repository allowed to hold
 * Google-specific selector literals (enforced by the hard-failing
 * `no-obfuscated-selectors` guard test; marker: @vexel-adapter-selector).
 * Every entry documents:
 *   - what it anchors and why it exists,
 *   - whether it is a PRIMARY anchor (structural/ARIA semantics, stable) or
 *     a FALLBACK (obfuscated handle, expected to drift),
 *   - the `date verified` stamp against the live corpus.
 *
 * Rule (AGENTS.md §3B + M7 locale-neutral): never match on visible text or
 * `aria-label` TEXT — only roles, relationships and attribute presence.
 */

export const AI_MODE_ANCHORS = {
  // ---- turn structure ----------------------------------------------------
  /**
   * PRIMARY. The per-turn container attribute Google stamps on every
   * conversation turn; stable across locales and deployments.
   * date verified: 2026-12-05 (live corpus + all DOM fixtures).
   */
  turnRoot: '[data-scope-id="turn"]',
  /**
   * FALLBACK. Obfuscated turn-container handles: the `.CKgc1d` wrapper class
   * and the `CS7uPe` jsname both appear on turn blocks when the attribute is
   * absent (early streaming frames). Union-matched with `turnRoot`.
   * date verified: 2026-12-05 (thread-tools extraction paths).
   */
  turnRootFallback: '.CKgc1d[data-scope-id="turn"], [jsname="CS7uPe"]',
  /**
   * FALLBACK (full scan). Turn-container handles plus the `[data-turn-id]`
   * variant seen on older deploys — the widest turn scan (thread-tools TOC).
   * date verified: 2026-12-05.
   */
  turnRootScan: '.CKgc1d[data-scope-id="turn"], [jsname="CS7uPe"], [data-turn-id]',
  /**
   * FALLBACK. The turn wrapper class alone (closest() walks from an inner
   * element out to the turn root). date verified: 2026-12-05.
   */
  turnRootClass: '.CKgc1d',
  /**
   * PRIMARY. Composite: the newest turn (attribute pair, not a class).
   * date verified: 2026-12-05 (dom-booster scroll target).
   */
  turnLast: '[data-scope-id="turn"][data-last-turn="true"]',
  /**
   * PRIMARY. Marker stamped on the newest turn; dom-booster uses it to keep
   * the last turn expanded. date verified: 2026-12-05.
   */
  turnLastFlag: '[data-last-turn="true"]',
  /**
   * FALLBACK. User-prompt handles inside a turn: `eFVkfb` (prompt wrapper),
   * `.VndcI.veK2kb` / `.tbIZh.Odbbif` (prompt row variants). Tried in order;
   * replaced by semantic markers when Google ships them.
   * date verified: 2026-12-05 (thread-tools + dom-booster scroll target).
   */
  userPromptPrimary: '[jsname="eFVkfb"], .VndcI.veK2kb, .tbIZh.Odbbif',
  /**
   * FALLBACK (extended). Adds the semantic `[data-user-query]` marker and the
   * `.ryAKYc` variant for prompt discovery when turn containers are missing.
   * date verified: 2026-12-05 (thread-tools standalone scan).
   */
  userPromptExtended: '[jsname="eFVkfb"], .VndcI.veK2kb, .tbIZh.Odbbif, [data-user-query], .ryAKYc',
  /**
   * FALLBACK (standalone scan). Same handles without `.ryAKYc`, used when
   * scanning the whole document for nested-dedup of user prompts.
   * date verified: 2026-12-05.
   */
  userPromptStandalone: '[jsname="eFVkfb"], .VndcI.veK2kb, .tbIZh.Odbbif, [data-user-query]',
  /**
   * FALLBACK (single handle). The prompt wrapper itself — the scroll target
   * inside a turn (dom-booster Option+ArrowDown / auto-scroll).
   * date verified: 2026-12-05.
   */
  userPromptWrapper: '[jsname="eFVkfb"]',
  /**
   * FALLBACK. The prompt's inner text node wrapper (`y5v2y`); the prompt row
   * also carries attachments, so text extraction prefers this inner element.
   * date verified: 2026-12-05 (thread-tools markdown export).
   */
  userText: '[jsname="y5v2y"]',
  /**
   * FALLBACK (attribute form). Google-wide render container attribute name
   * for `hasAttribute` checks (code-repair card topology).
   * date verified: 2026-12-05.
   */
  codeCardContainerAttr: 'data-hveid',
  /**
   * FALLBACK (attribute form). The response container id attribute name
   * (decides the outer host for cleaned follow-up cards).
   * date verified: 2026-12-05 (code-repair).
   */
  containerIdAttr: 'data-container-id',
  /**
   * FALLBACK. Export paragraph sweep: paragraphs plus the hveid blocks that
   * hold answer prose. date verified: 2026-12-05 (thread-tools export).
   */
  exportParagraph: 'p, div[data-hveid]',
  /**
   * PRIMARY. The AI answer body subtree (`aimc` = AI Mode conversation);
   * locale-independent and present on every answer.
   * date verified: 2026-12-05 (all DOM fixtures).
   */
  answerBody: '[data-subtree="aimc"]',
  /**
   * PRIMARY. Google's "another response exists" marker — its presence below
   * a turn proves the turn finished even while `data-complete` is missing.
   * date verified: 2026-12-05 (code-repair finalization rule).
   */
  followingResponse: '[data-zzy="1"]',
  /** PRIMARY attribute names (attribute presence, not values). */
  completeAttr: 'data-complete',
  scopeIdAttr: 'data-scope-id',
  scopeIdTurnValue: 'turn',
  /**
   * Vexel-stamped attribute name backing `turnLast`/`turnLastFlag`: the
   * captured Google DOM never carries it — dom-booster stamps it on the
   * current last turn so the last-turn exemption survives Vexel's own
   * trailing UI hosts (the `:nth-last-of-type` clause alone misses them).
   */
  lastTurnAttr: 'data-last-turn',

  // ---- code cards --------------------------------------------------------
  /**
   * FALLBACK. Google-wide render container attribute; the nearest ancestor
   * with it is the code-card wrapper (pre + language header + footer chrome).
   * date verified: 2026-12-05 (code-repair, code-save, thread-tools).
   */
  codeCardContainer: '[data-hveid]',
  /**
   * FALLBACK. AI-Mode response-chunk block; bounds the tail-absorption walk
   * so repair never crosses into a sibling chunk.
   * date verified: 2026-12-05 (code-repair absorption boundaries).
   */
  responseChunk: '[data-sfc-cp]',
  /** FALLBACK (attribute form). Attribute name for hasAttribute() checks. */
  responseChunkAttr: 'data-sfc-cp',
  /**
   * FALLBACK. Inline answer-block marker stripped when extracting clean
   * sibling code. date verified: 2026-12-05.
   */
  amicBlock: '[data-amic]',
  /**
   * FALLBACK. Embedded Wiz payload comment: Google serializes the full code
   * (`lang|||code`) inside an HTML comment on the card; repair prefers it
   * over the truncated visible text. The marker string starts the payload.
   * date verified: 2026-12-05 (code-repair extractWizFullCodeFromCard).
   */
  wizCodeMarker: 'TgQPHd|||[[',
  /**
   * FALLBACK. The response container id pair: `main-col` wraps the answer
   * body, `rhs-col` the side rail (stripped from exports).
   * date verified: 2026-12-05 (thread-tools markdown export).
   */
  mainCol: '[data-container-id="main-col"]',
  rhsCol: '[data-container-id="rhs-col"]',
  /**
   * FALLBACK. Google's "don't copy" marker on decorative chrome.
   * date verified: 2026-12-05 (thread-tools export strip list).
   */
  exportIgnore: '[data-ignore-copy]',
  /**
   * FALLBACK. Export strip list additions: Google feedback bar handle.
   * date verified: 2026-12-05.
   */
  exportFeedback: '[data-xid="Gd7Hsc"]',
  /**
   * FALLBACK. Attachment list container in user prompts (file chips).
   * date verified: 2026-12-05 (thread-tools attachment extraction).
   */
  attachmentsList: '[data-sn-container] [role="listitem"]',
  /**
   * FALLBACK. The composer's own attachment chip tray — role=listitem rows
   * inside the composer plate (M41: the attachment manager lists these).
   * Scoped THROUGH the plate/form by the adapter, never page-wide, and
   * never matched by chip label text (M7 locale-neutral rule).
   * date verified: 2026-12-07 (generated corpus, adapter + attachment-panel suites).
   */
  composerAttachmentChips: '[role="listitem"]',
  /**
   * FALLBACK. The remove affordance inside a composer attachment chip —
   * the LAST button/role=button in the row (the X sits last in the tray's
   * chip shape; modeled from the composer corpus like the M9 affordance).
   * The adapter verifies the removal instead of trusting the click.
   * date verified: 2026-12-07 (generated corpus, attachment-panel suite).
   */
  attachmentRemoveControl: 'button, [role="button"]',

  // ---- composer ----------------------------------------------------------
  /**
   * PRIMARY (generic semantics). The composer plate's action buttons —
   * M9's stop/send affordance signal, read strictly by ROLE AND POSITION:
   * the idle shape hosts exactly one action button (send); while an answer
   * streams the plate additionally hosts the transient stop control, so
   * MORE THAN ONE action button means `stop`. Never resolved by label
   * text (M7 locale-neutral rule). Modeled from the M9 corpus states
   * (streaming / stopped-by-user); the M8 canary verifies the shape every
   * six hours and the decision log reports which branch fired, so a drift
   * degrades to the quiescence-only classification instead of mis-detecting.
   * date verified: 2026-12-05 (generated corpus, adapter + repair suites).
   */
  composerActionButtons: 'button, [role="button"]',
  /**
   * FALLBACK. The composer plate: Google's input area wrapper. Primary for
   * the palette dock mount and paste/file-input scoping.
   * date verified: 2026-12-05 (palette, code-repair follow-up card).
   */
  composerPlate: '[data-xid="aim-mars-input-plate"]',
  /**
   * FALLBACK (alternate). Older/variant plate class seen on some deploys.
   * date verified: 2026-12-05 (palette findInputPlate).
   */
  composerPlateAlt: '.AgWCw',
  /** Union of both plate handles. */
  composerPlateSelector: '[data-xid="aim-mars-input-plate"], .AgWCw',
  /**
   * FALLBACK. The composer's toolbar row (hosts the Vexel dock button).
   * date verified: 2026-12-05 (palette mountDockIntoInput).
   */
  toolbarRow: '.o8Wipc',
  /**
   * FALLBACK. The chips container inside the toolbar row; the dock inserts
   * itself before it. date verified: 2026-12-05.
   */
  toolbarChips: '.rJkohe',
  /**
   * PRIMARY. ARIA form role — the semantic composer form anchor.
   * date verified: 2026-12-05.
   */
  searchForm: 'form[role="search"]',

  // ---- generic semantics (allowed everywhere, centralized here) ----------
  /**
   * PRIMARY (generic). The composer editable set: textarea and every
   * contenteditable variant — `true`, `plaintext-only` and the empty value
   * (BUG-06: the old selector only knew `"true"`, so large pastes silently
   * bypassed the feature on the other variants).
   * date verified: 2026-12-05 (file-upload resolvePromptInput matrix).
   */
  genericEditable:
    'textarea, input[type="text"], [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""]',
  /**
   * PRIMARY (generic). Tighter editable set for answer-side scans where text
   * inputs would be noise. date verified: 2026-12-05 (code-repair scoping).
   */
  composerEditable: 'textarea, [contenteditable="true"]',
  /**
   * PRIMARY (generic). The composer's attachment file input, found inside
   * the prompt's form (BUG-05a: picking the first file input on the page
   * used to target the Lens/image-search input).
   * date verified: 2026-12-05 (file-upload findComposerFileInput).
   */
  composerFileInput: 'input[type="file"]',

  // ---- footer / legal ----------------------------------------------------
  /**
   * FALLBACK. Google's legal footer terminal boundary: the disclaimer links
   * block prose absorption in code repair. Matched by href host, not text.
   * date verified: 2026-12-05 (code-repair isGoogleLegalFooterNode).
   */
  legalFooterLinks: 'a[href*="support.google.com"], a[href*="policies.google.com"]',

  // ---- lifecycle ---------------------------------------------------------
  /**
   * FALLBACK. Site-fired render events the content script listens to as
   * hub accelerators (M10: "optional hints only, never as the sole
   * trigger"). date verified: 2026-12-05 (code-repair, dom-booster).
   */
  renderCompleteEvent: 'aimRenderComplete',
  bodyCompleteEvent: 'aimBodyComplete',
} as const

export type AiModeAnchors = typeof AI_MODE_ANCHORS

/**
 * M188 — the bundled table's revision: the floor every hot-patch must
 * exceed (the decision table's "revision-not-newer" rule). Bumped ONLY
 * when the bundled table itself changes (a release that ships new
 * selectors supersedes older patches).
 */
export const BUNDLED_ANCHOR_REVISION = 1

/* ------------------------------------------------------------------ */
/* M188 (milestones/M188.md) — the drift hot-patch seam.               */

/**
 * M188: the ACTIVE drift hot-patch overrides (module-level so every
 * adapter created after an applied patch resolves through the patched
 * selectors; null = the bundled table). Written ONLY by the drift
 * channel manager (`adapters/drift-updates.ts`) after a signature-
 * verified decision — the bundled table above stays the source of truth
 * and the fallback ("Bundled fallback always works.").
 */
let activeAnchorOverrides: Readonly<Record<string, string>> | null = null

/** Install (or clear with null) the active drift hot-patch overrides. */
export function setCurrentAiModeAnchorOverrides(
  overrides: Readonly<Record<string, string>> | null
): void {
  activeAnchorOverrides = overrides
}

/**
 * The effective anchor table: the bundled table with the drift patch's
 * overrides applied ON TOP, restricted to the table's own slots. Unknown
 * slot keys are ignored here even though the M188 decision table already
 * vocabulary-checks them — the adapter never trusts a name it does not
 * own. With no overrides (the default, a rejected patch, a rollback or
 * the kill switch) this IS the bundled table.
 */
export function resolveAiModeAnchors(
  overrides?: Readonly<Record<string, string>> | null
): AiModeAnchors {
  const source = overrides ?? activeAnchorOverrides
  if (!source) return AI_MODE_ANCHORS
  let applied = 0
  const merged = { ...AI_MODE_ANCHORS } as Record<string, unknown>
  for (const [slot, selector] of Object.entries(source)) {
    if (slot in merged && typeof selector === 'string' && selector.length > 0) {
      merged[slot] = selector
      applied++
    }
  }
  // Nothing applied (unknown slots only): the effective table IS the
  // bundled one — same reference, not a copy.
  if (applied === 0) return AI_MODE_ANCHORS
  return merged as AiModeAnchors
}
