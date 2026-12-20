/**
 * M4 (milestones/M4.md) — the typed settings schema.
 *
 *   "Define `Settings` schema: general (language, theme), input (paste
 *   threshold, trigger characters, trigger mode), context (default ignore,
 *   token budget), repair (enabled, auto-format), virtualization (enabled,
 *   keep-N turns), privacy (thread cache opt-in, TTL), bridge (pairing
 *   status), advanced (debug logging)."
 *
 * Design (ADR 0005):
 * - PURE module: no chrome.*, no DOM — the same schema validates the stored
 *   envelope, the `settings.set` rpc patch, the options-page import and the
 *   enterprise `chrome.storage.managed` overlay.
 * - `SETTINGS_FIELDS` is the single source of truth: defaults, ranges, doc
 *   lines and the generated `docs/settings.md` all derive from it (M4:
 *   "document each in `docs/settings.md` (generated from the schema)").
 * - Every mutation entry point (`validateSettingsPatch`, `importSettings`)
 *   validates the WHOLE resulting document before returning it, so callers
 *   can never apply half of an invalid change (M4 acceptance: "nothing is
 *   partially applied").
 * - The replaced constants keep their identity: `input.pasteThreshold` is the
 *   old `MAX_SAFE_LENGTH` (8000), `virtualization.keepRecentTurns` the old
 *   keep-8 prune budget. (`repair.scanIntervalMs`, the old 900 ms interval,
 *   left the schema in M10: the observer hub replaced repair polling, so
 *   the interval no longer exists to configure.)
 */
import { comboToString, isReservedCombo, parseCombo } from '@vexel/core'

export type TriggerMode = 'newline-slash' | 'anywhere' | 'off'
export type PairingStatus = 'unpaired' | 'paired'
/** M29: the theme engine also answers high-contrast (forced-colors aware). */
export type ThemePreference = 'system' | 'light' | 'dark' | 'high-contrast'
/** M18: off / warn (default) / redact / block — the outbound scan modes. */
export type SecretScanMode = 'off' | 'warn' | 'redact' | 'block'
/** M114: off / warn (default) / block — the pre-send lint rule modes. */
export type LintRuleModeSetting = 'off' | 'warn' | 'block'

/** M116: the copy/export behavior for redacted placeholders. */
export type PiiExportModeSetting = 'keep-placeholders' | 'restore-values'

export interface VexelSettings {
  general: {
    /** 'auto' follows the browser UI language (i18n.ts detectBrowserLocale). */
    language: 'auto' | SettingsLocale
    theme: ThemePreference
  }
  input: {
    pasteThreshold: number
    /**
     * M40 (milestones/M40.md): the smart-paste detection threshold, as a
     * percent (0..100). A paste is named `paste-<kind>[-<lang>]-<id>.<ext>`
     * only when the detector's confidence is at or above this value;
     * below it (and at 0 = off) the M39 `paste-<id>.txt` scheme keeps the
     * honest "unknown type" label.
     */
    smartPasteConfidence: number
    triggerCharacters: string
    triggerMode: TriggerMode
  }
  context: {
    honorIgnore: boolean
    tokenBudget: number
    /**
     * M42 (milestones/M42.md): "Budget meter UI with thresholds configurable
     * per model assumption." The meter warns above this percent of the
     * budget (1..100, default 80) and flags over-budget at 100 — the
     * threshold rides the settings schema instead of the M41 constant so
     * different model budgets can set their own warning line. (Percent so
     * the settings validator's integer rule covers it, like
     * `input.smartPasteConfidence`.)
     */
    warnPercent: number
    /**
     * M42 risk mitigation: "label as estimate; allow user calibration
     * factor." Scales the calibrated estimator's output for the meter
     * (50..200 percent of the raw estimate, default 100) so users can bias
     * toward their actual tokenizer. (Percent keeps the integer rule.)
     */
    calibrationPercent: number
  }
  repair: {
    enabled: boolean
    autoFormat: boolean
  }
  virtualization: {
    enabled: boolean
    keepRecentTurns: number
    /**
     * M59 (milestones/M59.md): "Settings: aggressiveness and keep-N
     * turns" — the detach threshold behind the windowing policy
     * (features/windowing-policy.ts): content-visibility first, DOM
     * detach only as a last resort for ≥ 300 turns at the default.
     */
    aggressiveness: 'conservative' | 'balanced' | 'aggressive'
  }
  /**
   * M94 (milestones/M94.md): the opt-in prompt history. "Opt-in default
   * off" is the acceptance criterion — nothing is captured until this flag
   * is explicitly true; retention is the inventory's TTL row.
   */
  history: {
    enabled: boolean
    /** Days a prompt that is not a favorite stays in history (1..365). */
    retentionDays: number
    /** Maximum stored prompts (50..1000); favorites are kept first. */
    maxEntries: number
  }
  /**
   * M108 (milestones/M108.md): the opt-in local thread library. "Opt-in"
   * is the privacy posture — nothing is captured until this flag is
   * explicitly true, exactly like the M94 history above; autoCapture is a
   * second opt-in on top.
   */
  library: {
    enabled: boolean
    autoCapture: boolean
    /**
     * M110 (milestones/M110.md): generate titles, summaries and tags for
     * captured threads on-device (the AI tier when ai.enabled, the
     * heuristic engine otherwise — offline either way). A second opt-in on
     * top of `enabled`; user-edited labels are never overwritten.
     */
    autoLabel: boolean
    /** Maximum stored threads (50..500); pinned are kept first. */
    maxThreads: number
  }
  /**
   * M105 (milestones/M105.md): the on-device AI capability layer. "Every
   * AI feature degrades gracefully when no model is available" is the
   * acceptance criterion — the layer answers typed degradations, and the
   * opt-in (default off) gates the run route the same way the M94 history
   * opt-in gates capture.
   */
  ai: {
    enabled: boolean
    /** The bundled local extractive engine backs the summarize task. */
    allowFallbackEngine: boolean
    /** Seconds an idle engine instance stays loaded before unload (30..600). */
    idleUnloadSeconds: number
    /**
     * M113 (milestones/M113.md): the prompt rewrite assist — on-device
     * clarity suggestions shown as a diff the user must explicitly accept.
     * The feature opt-in (default off); the AI tier additionally respects
     * ai.enabled, the deterministic scaffold engine works offline.
     */
    rewriteAssist: boolean
  }
  /**
   * M106 (milestones/M106.md): the local embedding engine. "Opt-in" is the
   * privacy posture — vectors of library threads are derived user content,
   * so nothing is embedded until this flag is explicitly true; the vectors
   * ride the same sealed-envelope discipline as the threads themselves.
   */
  embeddings: {
    enabled: boolean
  }
  privacy: {
    threadCacheOptIn: boolean
    threadCacheTtlDays: number
  }
  /**
   * M18 (milestones/M18.md): the secret-scan mode for the extension-side
   * outbound paths (oversized pastes, thread export). The bridge runs the
   * same engine server-side on file/pack/git-diff documents; this setting
   * governs the documents that never cross the bridge.
   */
  secrets: {
    scanMode: SecretScanMode
  }
  /**
   * M114 (milestones/M114.md): the pre-send prompt linter. Every rule has
   * its own mode — 'off' skips it, 'warn' (the default) reports findings
   * and sends anyway (the non-blocking default), 'block' prevents the send
   * ("Blocking rules prevent send only when configured."). `enabled` is the
   * M6 kill switch; `maxPromptChars` caps the prompt/attachment size the
   * `oversized` rule flags.
   */
  lint: {
    enabled: boolean
    missingContext: LintRuleModeSetting
    secrets: LintRuleModeSetting
    pii: LintRuleModeSetting
    oversized: LintRuleModeSetting
    maxPromptChars: number
  }
  /**
   * M116 (milestones/M116.md): the reversible-redaction restore layer.
   * `enabled` is the kill switch AND the opt-in (default off — the overlay
   * renders restored values on the host page, so it starts disabled, the
   * M94 SEC-14 rule); `showRawPlaceholders` is the "show raw placeholders"
   * toggle (the visual-indicator task's inverse view); `exportMode`
   * governs the copy/export behavior ("Copy/export honor the chosen
   * mode."); `ttlDays` bounds the sealed per-thread map ledger.
   */
  piiRestore: {
    enabled: boolean
    showRawPlaceholders: boolean
    exportMode: PiiExportModeSetting
    ttlDays: number
  }
  /**
   * M130 (milestones/M130.md): the on-device image intake. `ocr` is the
   * opt-in (default OFF — the milestone's own risk mitigation "heavy
   * models: lazy download and opt-in"; the bundled deterministic engine is
   * local by construction, and the WASM tier stays maintainer-gated per
   * ROADMAP §11.7, so nothing ever downloads). When on, the screenshot
   * flow offers the recognized text (per-line confidence) before attach.
   */
  imageIntake: {
    ocr: boolean
  }
  /**
   * M131 (milestones/M131.md): voice dictation for the composer. "It must
   * be strictly opt-in because some browser speech engines send audio to
   * the cloud" — `enabled` is BOTH the M6 kill switch and the opt-in
   * (default off, the SEC-14 rule). The local-first posture is the default
   * posture: `localOnly: true` refuses every cloud engine, and a cloud
   * engine additionally needs the explicit `cloudAllowed` — its
   * description IS the disclosure the acceptance criterion pins.
   */
  voice: {
    enabled: boolean
    /** Push-to-talk holds while pressed; toggle flips per activation. */
    mode: VoiceModeSetting
    /** The recognizer language; 'auto' follows the navigator locale. */
    lang: VoiceLangSetting
    /** Refuse every cloud engine (the local-first default). */
    localOnly: boolean
    /**
     * Allow the browser's cloud speech engine — audio leaves the device.
     * Default false; the panel renders the disclosure when this is true.
     */
    cloudAllowed: boolean
  }
  /**
   * M188 (milestones/M188.md): the signed selector hot-patch channel —
   * strictly opt-in ("opt-in channel"), so `enabled` is BOTH the M6 kill
   * switch and the consent gate (default off, the SEC-14 rule). With the
   * channel off (or a rejected patch, or a rollback) the adapter keeps
   * resolving through its bundled anchor table — "Bundled fallback
   * always works."
   */
  driftPatch: {
    enabled: boolean
    /** The signed patch feed URL; required before the channel checks anything. */
    feedUrl: string
  }
  /**
   * M132 (milestones/M132.md): read-aloud preferences — "Speed and pause
   * persistence" is the scope task, so the rate, the between-blocks pause
   * and the code-aware reading mode live here (no separate storage key:
   * the settings envelope is the ONE persistence, PRIV-01 unchanged).
   * The voice name ('' = auto) rides the M131 disclosure discipline: the
   * pick table prefers `localService` voices and `localVoicesOnly` filters
   * cloud voices out entirely.
   */
  audio: {
    /** Speech rate (0.5..2, the Web Speech range). */
    rate: number
    /** Silence between blocks in milliseconds (0..2000). */
    pauseMs: number
    /** How code blocks are read: skipped, summarized, or read in full. */
    codeMode: AudioCodeModeSetting
    /** Filter cloud voices out entirely (on-device voices only). */
    localVoicesOnly: boolean
    /** The preferred voice name; '' = auto (the pick table decides). */
    voice: string
  }
  /**
   * M6 (milestones/M6.md): per-feature kill switches — the popup and options
   * toggles write through here and the feature host disposes the feature
   * live. Features that pre-date this section keep their dedicated switch as
   * the single source of truth (`repair.enabled`, `virtualization.enabled`).
   */
  features: {
    paste: boolean
    attachments: boolean
    palette: boolean
    codeSave: boolean
    export: boolean
    preview: boolean
    onboarding: boolean
    recents: boolean
    /** M121: the citations and sources panel (the M6 default kill switch). */
    citations: boolean
    /** M122: the compare-answers panel (the M6 default kill switch). */
    compare: boolean
    /** M123: the conversation branch tree panel (the M6 default kill switch). */
    branches: boolean
    /** M124: the context-budget meter and its rail bars (the M6 default kill switch). */
    budget: boolean
    /** M127: the snippet library, its toolbar save and its palette rows (the M6 default kill switch). */
    snippets: boolean
    /** M128: the knowledge sources — the palette rows and the provenance attach (the M6 default kill switch). */
    knowledge: boolean
    /** M129: the web clipper (the `clip-page` command's preview card; the M6 default kill switch). */
    clipper: boolean
    /** M132: the read-aloud card (the M6 default kill switch — on; it speaks only on an explicit action). */
    readAloud: boolean
    /** M135: the diagram viewer (the M6 default kill switch — on; renders locally, nothing stored). */
    diagrams: boolean
    /** M136: the structured content viewer — math/tables/JSON (the M6 default kill switch). */
    structured: boolean
    /** M137: the reading card — TL;DR/outline/extract (the M6 default kill switch). */
    reading: boolean
    /**
     * M170: the DevTools capture panel and its content-side receiver
     * (the M6 default kill switch). Off = no collectors answer the wire.
     */
    devtools: boolean
    /**
     * M171: the local error capture (window errors and unhandled
     * rejections into the grouped, SANITIZED store) and the crash viewer.
     * Default on — capture is local-only and the share flow is an explicit,
     * reviewed export; turning it off stops capture and clears nothing.
     */
    errorLog: boolean
    /**
     * M194: the tutorial framework (interactive in-product tutorials over
     * the sandbox composer with local-only progress). Default on — the
     * panel is user-invoked (the `tutorials-open` bridge) and progress is
     * step-state bookkeeping only, stored locally.
     */
    tutorials: boolean
    /**
     * M111: the memory notes store, editor panel, suggestion approval and
     * the budgeted preamble attachment (the M6 default kill switch).
     * Default on — the store holds only what the user typed or approved,
     * the preamble is derived from the visible store (nothing attaches
     * unseen), and every value stays local.
     */
    memoryNotes: boolean
    /**
     * M138: the personalization engine — the preference rule store with
     * evidence counts, the extraction over text the user explicitly offers
     * (the M111 consent model), the threshold-gated suggestions with the
     * preview, and the adoption that rides the M111 memory store (the
     * M6 default kill switch). Default on — nothing runs without the
     * user's explicit paste or click: no background scan, no hidden
     * application (adopt is the only path), every applied preference is
     * a visible, removable M111 memory note, and everything stays local.
     */
    personalization: boolean
    /**
     * M87: the prompt template insertion (the `vexel-template-insert`
     * seam over the M87 engine). Default on — the engine is pure string
     * logic (no code execution), the values ride the snapshot the surface
     * already holds, and nothing is stored.
     */
    promptTemplates: boolean
    /**
     * M89: the skill authoring surface (editor dialog, live preview with
     * sample inputs and the token meter, inline lint, test-run over the
     * M87 insert seam, save through the planSkillSave gate). Default on —
     * the editor writes only through the M17-gated `skills.save` wire and
     * test-run never sends.
     */
    skillEditor: boolean
    githubContext: boolean
    /**
     * M167: the forge context menu over the generalized provider
     * interface (the `forgeContext` registry entry, default on). Default
     * on — the same M166 chain: canary-anchored menu, the optional
     * per-host origin grant, the fail-closed visibility, the M18
     * outbound scan and the no-send insert; the M86 keychain reference
     * is the only token shape.
     */
    forgeContext: boolean
    /**
     * M91: the context-aware skill suggestion chip (the core
     * skill-suggest engine over the installed catalog and the
     * `.vexel/rules/*.md` auto-rules). Default on — the chip is read-only
     * until you click Insert (the M87 seam), mutes persist locally as ids
     * only, and an auto-attach fires only through a rule explicitly
     * marked `auto: true`.
     */
    skillSuggest: boolean
    /**
     * M92: the project-instructions ingestion (AGENTS.md, CLAUDE.md,
     * GEMINI.md, .cursorrules over the read-only fs seams, the documented
     * precedence/dedupe with the conflict display and the exfil
     * warnings). Default OFF — "Untrusted instructions require explicit
     * enable." — the per-workspace toggle IS this switch; the per-thread
     * toggle lives in the panel.
     */
    projectInstructions: boolean
    /**
     * M93: the session modes bar (mode definitions as skills with
     * `mode: true`, the compose/apply seam, the per-thread memory and the
     * export guard). Default on — the bar only ever composes text into
     * the composer (never sends), the memory holds ids and counters only,
     * and the export strips the mode text unless the user opts in.
     */
    sessionModes: boolean
    /**
     * M95: the workflow runner (multi-step prompt sequences with
     * branch-on-user-choice decision points, per-thread resume and the
     * built-in library). Default on — the runner inserts the next step
     * prompt for the user to send (never auto-sends) and every advance
     * requires an explicit human action.
     */
    workflows: boolean
    /**
     * M112: the context optimizer over the attach pipeline (relevance
     * ranking, the compression ladder and the per-change explanation when
     * a planned context bundle lands over budget). Default on — it engages
     * ONLY when the M43 plan exceeds the budget, user selections are
     * pinned (never dropped), the optimized attachment names every change
     * and every excluded path, and the kill switch restores blind
     * truncation verbatim.
     */
    contextOptimizer: boolean
    /**
     * M117: answer grounding checks over code answers (unknown paths,
     * symbols and imports resolved against the workspace index and the
     * declared dependencies). Default on — the annotations are
     * non-blocking (they never alter or block the answer), a reference is
     * flagged only on a definitive index miss (unknowns stay silent), and
     * the footer carries the confidence labels and suggestions.
     */
    answerGrounding: boolean
    /**
     * M118: the Verify action over code answers (typecheck/compile/lint
     * in an isolated temp workspace through the companion). Default on —
     * the spawn is USER-initiated (a click on the Verify trigger), the
     * run never touches the real workspace (the snippet lands only in
     * the temp copy), and the badge answers honestly (pass / fail /
     * timeout / toolchain unavailable).
     */
    verifyBlock: boolean
    /**
     * M119: package sanity checks over suggested dependencies
     * (nonexistent, very-new, typosquat, deprecated, license-blocked
     * verdicts with evidence). Default on in OFFLINE mode — the checks
     * run against local lockfiles and the built-in heuristics only; the
     * registry network lookups ride the separate opt-in below.
     */
    packageSanity: boolean
    /**
     * M119: the explicit network opt-in for package sanity registry
     * lookups. Default OFF ("No registry calls without opt-in") — the
     * answers stay in offline mode (lockfiles + heuristics) until the
     * user turns this on; when on, the request carries allowNetwork and
     * the companion contacts the registries with caching.
     */
    packageSanityNetwork: boolean
    /**
     * M120: the security lint over code answers (bundled lightweight
     * rules for common CWE classes). Default on — the scan is pure
     * pattern matching that runs locally in the page (no cloud, no
     * spawn, comfortably under the plan's 300 ms-per-block budget);
     * findings carry severity, an explanation and a fix hint; the user
     * can suppress per block (persisted) and the Apply gate warns
     * (never blocks) on unsuppressed findings.
     */
    securityLint: boolean
    /**
     * M125: the thread carry-over surface (the compact, editable state
     * summary — goals, decisions, open questions, key code — handed to a
     * fresh thread). Default on — the summary is generated on device
     * (heuristic extraction; the AI tier lands in the same editable
     * fields), the user reviews and edits it BEFORE it moves, the budget
     * gate refuses an over-window hand-off explicitly, and the fresh
     * thread is linked back to the old one in the library.
     */
    threadCarryover: boolean
    /**
     * M126: the local usage insights dashboard (the opt-in counter feed
     * and the insight cards). Default OFF — the plan's "Opt-in toggle."
     * and its mitigation for the perceived-surveillance risk: nothing is
     * recorded until you turn this on, everything stays in
     * chrome.storage.local (vocabulary-only counters, never content), a
     * wipe and a JSON self-export are one click each.
     */
    usageInsights: boolean
    /**
     * M133: notebook mode (runnable cells from answers). Default OFF —
     * running code is the command-runner risk class (M76's opt-in
     * precedent): nothing executes until you turn this on, and every cell
     * still passes the plan gate (exec grants for shell cells, the M77
     * no-network sandbox profile, the dependency allowlists, the timeout
     * and byte caps, sanitized outputs).
     */
    notebook: boolean
    /**
     * M100: the live-context nudge card (N files changed since attached;
     * attach diffs or refresh). Default on — the card only ever offers an
     * action (nothing sends), the deltas ride the M18 secret policy and the
     * M42 token estimate, and the per-thread mute is the finer control.
     * Registered in SETTINGS_FIELDS at the M100 delivery; the
     * DEFAULT_SETTINGS entry was missing until the M162 platform gate
     * caught it — every settings patch over the features group rejected
     * the field and the M64/M140 drills ran red.
     */
    liveContext: boolean
  }
  /**
   * M124 (milestones/M124.md): the context-budget configuration —
   * "Visualization with thresholds configurable per assumed context size."
   * The thresholds themselves stay constants of the pure model; the ASSUMED
   * WINDOW is the user-facing knob.
   */
  budget: {
    /** The assumed context window in tokens the meter measures against. */
    assumedContextTokens: number
  }
  bridge: {
    pairingStatus: PairingStatus
    /**
     * M16 (milestones/M16.md): the picker's saved selection — the workspace
     * id (`w-<kebab>`) the palette and the popup route fs.* with through the
     * `ws` body field. Empty rides the daemon default (the FIRST registered
     * workspace), so a single-root server answers exactly as before the
     * picker existed. The id is validated against the `workspace.list`
     * answer before use; an unknown id falls back to the first workspace.
     */
    workspaceId: string
  }
  /** M37: the remappable global shortcuts (canonical combo strings). */
  shortcuts: {
    /** Scroll to the last user prompt (BUG-07 seam: guarded out of editables). */
    scrollLastPrompt: string
    /** M60: step to the next prompt in the thread rail. */
    nextPrompt: string
    /** M60: step to the previous prompt in the thread rail. */
    prevPrompt: string
    /** M60: step to the next code block in the thread rail. */
    nextCodeBlock: string
    /** M60: step to the previous code block in the thread rail. */
    prevCodeBlock: string
    /** Toggle the notification history drawer. */
    notifyHistory: string
    /** Toggle the keyboard shortcut cheat sheet. */
    cheatSheet: string
    /** M62: copy the current turn as clean Markdown. */
    copyTurn: string
    /** M62: copy the current turn as a prompt-ready context block. */
    copyContext: string
    /** M94: open the prompt history panel. */
    historyOpen: string
    /** M108: open the thread library panel. */
    libraryOpen: string
    /** M113: open the prompt rewrite assist card. */
    rewriteOpen: string
    /** M131: start or stop voice dictation. */
    voiceDictate: string
    /** M132: open the read-aloud card. */
    readAloud: string
  }
  /**
   * M96 (milestones/M96.md): the global automation posture. `enabled` is
   * the kill switch for every automated action Vexel takes on the host
   * site (the attachment-chip remove today, any composer send path that
   * ever lands): automation still requires a recent trusted user gesture
   * and rides the per-minute send cap — the switch is the one control
   * that turns ALL of it off ("Kill switch to disable automation
   * globally." / "Global kill switch works.").
   */
  automation: {
    enabled: boolean
  }
  advanced: {
    debugLogging: boolean
    /** M183: power-user mode — all groups, dense layout, keyboard layer. */
    powerMode: boolean
  }
}

export type SettingsSection = keyof VexelSettings

export interface SettingsField {
  /** Dotted leaf path, e.g. `input.pasteThreshold`. */
  path: string
  section: SettingsSection
  kind: 'boolean' | 'number' | 'enum' | 'string' | 'shortcut' | 'text'
  default: boolean | number | string
  min?: number
  max?: number
  /** M132: allow non-integer numbers (the speech rate 0.5..2). */
  float?: boolean
  options?: readonly string[]
  /** User-facing doc line (options page + docs/settings.md). */
  description: string
  since: '0.4.0'
  stability: 'stable' | 'experimental'
}

/**
 * Settings locales are kept as a local literal union so this module stays
 * dependency-free (the generated docs script compiles under the ROOT
 * tsconfig, which has no chrome/lingui types). `LANGUAGE_OPTIONS` must stay
 * in lockstep with `SUPPORTED_LOCALES` — pinned by settings-schema.test.ts.
 */
export type SettingsLocale =
  | 'en'
  | 'fr'
  | 'es'
  | 'de'
  | 'pt-BR'
  | 'ja'
  | 'zh-CN'
  | 'zh-TW'
  | 'ko'
  | 'it'
  | 'ru'
  | 'tr'
  | 'nl'
  | 'pl'
  | 'id'
  | 'vi'
  | 'th'
  | 'ar'
  | 'he'
  | 'hi'
  | 'uk'
  | 'sv'
  | 'cs'
  | 'pt-PT'

export const LANGUAGE_OPTIONS = [
  'auto',
  'en',
  'fr',
  'es',
  'de',
  'pt-BR',
  'ja',
  'zh-CN',
  'zh-TW',
  'ko',
  'it',
  'ru',
  'tr',
  'nl',
  'pl',
  'id',
  'vi',
  'th',
  'ar',
  'he',
  'hi',
  'uk',
  'sv',
  'cs',
  'pt-PT',
] as const satisfies readonly ('auto' | SettingsLocale)[]

/**
 * M131 (milestones/M131.md): the dictation settings unions, kept local like
 * LANGUAGE_OPTIONS so the generated docs script stays dependency-free
 * (pinned in lockstep with the pure layer by settings-schema.test.ts and
 * voice-dictation.test.ts).
 */
export type VoiceModeSetting = 'toggle' | 'push-to-talk'

export type VoiceLangSetting =
  | 'auto'
  | 'en'
  | 'fr'
  | 'es'
  | 'de'
  | 'pt-BR'
  | 'ja'
  | 'zh-CN'
  | 'zh-TW'
  | 'ko'

/** M132: the code-aware reading modes ("Code blocks can be skipped or summarized."). */
export type AudioCodeModeSetting = 'skip' | 'summary' | 'full'

/**
 * Defaults are the constants M4 replaces — behavior is identical until the
 * user changes a value (M4: "replacing hard-coded constants").
 */
export const DEFAULT_SETTINGS: VexelSettings = {
  general: { language: 'auto', theme: 'system' },
  input: {
    pasteThreshold: 8000,
    smartPasteConfidence: 65,
    triggerCharacters: '/@',
    triggerMode: 'newline-slash',
  },
  context: { honorIgnore: true, tokenBudget: 60000, warnPercent: 80, calibrationPercent: 100 },
  repair: { enabled: true, autoFormat: true },
  virtualization: { enabled: true, keepRecentTurns: 8, aggressiveness: 'balanced' },
  history: { enabled: false, retentionDays: 30, maxEntries: 500 },
  library: { enabled: false, autoCapture: false, autoLabel: false, maxThreads: 200 },
  ai: { enabled: false, allowFallbackEngine: true, idleUnloadSeconds: 120, rewriteAssist: false },
  embeddings: { enabled: false },
  privacy: { threadCacheOptIn: false, threadCacheTtlDays: 7 },
  secrets: { scanMode: 'warn' },
  lint: {
    enabled: true,
    missingContext: 'warn',
    secrets: 'warn',
    pii: 'warn',
    oversized: 'warn',
    maxPromptChars: 32768,
  },
  piiRestore: {
    enabled: false,
    showRawPlaceholders: false,
    exportMode: 'keep-placeholders',
    ttlDays: 7,
  },
  imageIntake: {
    ocr: false,
  },
  // M131 (milestones/M131.md): the strict local-first posture — opt-in off,
  // cloud engines refused until BOTH gates move.
  voice: {
    enabled: false,
    mode: 'toggle',
    lang: 'auto',
    localOnly: true,
    cloudAllowed: false,
  },
  // M188 (milestones/M188.md): the drift channel ships OFF — the bundled
  // selector tables are always the fallback, the patch feed is empty
  // until the user opts in and points it at a signed feed.
  driftPatch: {
    enabled: false,
    feedUrl: '',
  },
  // M132 (milestones/M132.md): the speech defaults — engine-neutral speed,
  // a 400 ms between-blocks pause, code summarized (the honest default), no
  // voice restriction.
  audio: {
    rate: 1,
    pauseMs: 400,
    codeMode: 'summary',
    localVoicesOnly: false,
    voice: '',
  },
  features: {
    paste: true,
    attachments: true,
    palette: true,
    codeSave: true,
    export: true,
    preview: true,
    onboarding: true,
    recents: true,
    citations: true,
    compare: true,
    branches: true,
    budget: true,
    snippets: true,
    knowledge: true,
    clipper: true,
    readAloud: true,
    diagrams: true,
    structured: true,
    reading: true,
    devtools: true,
    errorLog: true,
    tutorials: true,
    memoryNotes: true,
    personalization: true,
    promptTemplates: true,
    skillEditor: true,
    githubContext: true,
    forgeContext: true,
    skillSuggest: true,
    projectInstructions: false,
    sessionModes: true,
    workflows: true,
    contextOptimizer: true,
    answerGrounding: true,
    verifyBlock: true,
    packageSanity: true,
    packageSanityNetwork: false,
    securityLint: true,
    threadCarryover: true,
    // M126: the usage dashboard is OPT-IN (default OFF — the plan's
    // mitigation for the perceived-surveillance risk; see ADR 0098).
    usageInsights: false,
    // M133: notebook mode is OPT-IN (default OFF — running code is the
    // command-runner risk class, M76's precedent; see ADR 0100).
    notebook: false,
    // M100: the live-context nudge card is default-on (it only offers an
    // action, never sends; the M18/M42 budgets ride the composer). The
    // default landed with the M162 platform-gate fix — see the interface
    // note above.
    liveContext: true,
  },
  budget: {
    // M124: the meter needs SOME window to measure against — 128k is the
    // conservative lower bound of current AI Mode deployments; the user
    // raises it to match their model. The panel labels every number an
    // ESTIMATE either way (the ±p95 calibration band, never a promise).
    assumedContextTokens: 128_000,
  },
  bridge: { pairingStatus: 'unpaired', workspaceId: '' },
  /**
   * M37 (milestones/M37.md): the remappable global shortcuts. Values are
   * canonical combo strings validated by @vexel/core's keymap (parse +
   * text-editing reservation matrix + cross-binding conflicts). The
   * palette-open navigation set is fixed UI semantics and intentionally not
   * listed here (cheat-sheet only).
   */
  shortcuts: {
    scrollLastPrompt: 'Alt+ArrowDown',
    nextPrompt: 'Ctrl+Alt+ArrowDown',
    prevPrompt: 'Ctrl+Alt+ArrowUp',
    nextCodeBlock: 'Ctrl+Alt+ArrowRight',
    prevCodeBlock: 'Ctrl+Alt+ArrowLeft',
    notifyHistory: 'Alt+N',
    cheatSheet: 'Alt+/',
    // M62 (milestones/M62.md): the per-turn copy actions ("Keyboard
    // shortcuts" scope task) — registry defaults mirrored in the keymap.
    copyTurn: 'Alt+Shift+C',
    copyContext: 'Alt+Shift+X',
    // M94 (milestones/M94.md): the prompt history panel trigger. Alt+Shift
    // keeps it in the M62 modifier layer, clear of the browser-reserved
    // Ctrl/Meta single-character layer and the M60 navigation set.
    historyOpen: 'Alt+Shift+H',
    // M108 (milestones/M108.md): the thread library panel trigger, same
    // Alt+Shift modifier layer, clear of the M94 H binding.
    libraryOpen: 'Alt+Shift+L',
    // M113 (milestones/M113.md): the rewrite assist card, same Alt+Shift
    // layer, clear of the M94 H / M108 L / M62 C+X bindings.
    rewriteOpen: 'Alt+Shift+R',
    // M131 (milestones/M131.md): the dictation card trigger, same Alt+Shift
    // layer, clear of the H/L/R/C/X bindings.
    voiceDictate: 'Alt+Shift+D',
    // M132 (milestones/M132.md): the read-aloud card trigger, same layer.
    readAloud: 'Alt+Shift+A',
  },
  advanced: { debugLogging: false, powerMode: false },
  // M96: the automation kill switch defaults ON (permitted) — the switch
  // is the OFF position, not an opt-in; the gesture + rate guardrails
  // hold either way.
  automation: { enabled: true },
}

export const SECTION_ORDER: SettingsSection[] = [
  'general',
  'input',
  'shortcuts',
  'context',
  'repair',
  'virtualization',
  'history',
  'library',
  'ai',
  'embeddings',
  'privacy',
  'secrets',
  'lint',
  'piiRestore',
  'imageIntake',
  'voice',
  'driftPatch',
  'audio',
  'budget',
  'features',
  // M96: the global automation posture (the kill switch section; the
  // heading rides the sectionLabels fallback like history/library/ai).
  'automation',
  'bridge',
  'advanced',
]

export const SETTINGS_FIELDS: readonly SettingsField[] = [
  {
    path: 'general.language',
    section: 'general',
    kind: 'enum',
    default: 'auto',
    options: LANGUAGE_OPTIONS,
    description: 'UI language: Auto follows the browser, or pin one of the Vexel locales.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'general.theme',
    section: 'general',
    kind: 'enum',
    default: 'system',
    options: ['system', 'light', 'dark', 'high-contrast'],
    description:
      'UI theme: system follows the host page and OS, or force light, dark or high-contrast (M29).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'input.pasteThreshold',
    section: 'input',
    kind: 'number',
    default: 8000,
    min: 500,
    max: 200000,
    description:
      'Pastes longer than this become .txt attachments instead of text (replaces MAX_SAFE_LENGTH).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'input.smartPasteConfidence',
    section: 'input',
    kind: 'number',
    default: 65,
    min: 0,
    max: 100,
    description:
      'Smart paste (M40): name attachments paste-<kind>-<id>.<ext> only when detection confidence reaches this percent; 0 keeps every attachment .txt.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'input.triggerCharacters',
    section: 'input',
    kind: 'string',
    default: '/@',
    description:
      'Characters that open the palette: first = command trigger, optional second = file trigger.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'input.triggerMode',
    section: 'input',
    kind: 'enum',
    default: 'newline-slash',
    options: ['newline-slash', 'anywhere', 'off'],
    description:
      'When triggers fire: newline-slash (BUG-19), anywhere (pre-0.3.1 rule), or off to disable.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.scrollLastPrompt',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Alt+ArrowDown',
    description: 'Shortcut that scrolls to your last prompt (BUG-07: never fires while typing).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.nextPrompt',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Ctrl+Alt+ArrowDown',
    description: 'Shortcut that steps to the next prompt in the thread rail (M60).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.prevPrompt',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Ctrl+Alt+ArrowUp',
    description: 'Shortcut that steps to the previous prompt in the thread rail (M60).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.nextCodeBlock',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Ctrl+Alt+ArrowRight',
    description: 'Shortcut that steps to the next code block in the thread rail (M60).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.prevCodeBlock',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Ctrl+Alt+ArrowLeft',
    description: 'Shortcut that steps to the previous code block in the thread rail (M60).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.notifyHistory',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Alt+N',
    description: 'Shortcut that opens the notification history drawer.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.cheatSheet',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Alt+/',
    description: 'Shortcut that opens the keyboard shortcut cheat sheet.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.copyTurn',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Alt+Shift+C',
    description: 'Shortcut that copies the current turn as clean Markdown (M62).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.copyContext',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Alt+Shift+X',
    description: 'Shortcut that copies the current turn as a prompt-ready context block (M62).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.historyOpen',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Alt+Shift+H',
    description: 'Shortcut that opens the prompt history panel (M94).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.libraryOpen',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Alt+Shift+L',
    description: 'Shortcut that opens the thread library panel (M108).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'shortcuts.rewriteOpen',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Alt+Shift+R',
    description: 'Shortcut that opens the prompt rewrite assist card (M113).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'shortcuts.voiceDictate',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Alt+Shift+D',
    description: 'Shortcut that starts or stops voice dictation (M131).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'shortcuts.readAloud',
    section: 'shortcuts',
    kind: 'shortcut',
    default: 'Alt+Shift+A',
    description: 'Shortcut that opens the read aloud card (M132).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'context.honorIgnore',
    section: 'context',
    kind: 'boolean',
    default: true,
    description: 'Respect .gitignore and ignore rules when packing workspace context (M43).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'context.tokenBudget',
    section: 'context',
    kind: 'number',
    default: 60000,
    min: 1000,
    max: 500000,
    description: 'Token budget the context packer aims for when assembling @file context (M43).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'context.warnPercent',
    section: 'context',
    kind: 'number',
    default: 80,
    min: 1,
    max: 100,
    description: 'Percent of the token budget where the attachment meter starts warning (M42).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'context.calibrationPercent',
    section: 'context',
    kind: 'number',
    default: 100,
    min: 50,
    max: 200,
    description: 'User calibration percent applied to token estimates for the meter (M42).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'repair.enabled',
    section: 'repair',
    kind: 'boolean',
    default: true,
    description: 'Repair truncated or broken code blocks while answers stream.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'repair.autoFormat',
    section: 'repair',
    kind: 'boolean',
    default: true,
    description: 'Run the native formatter on repaired code before rendering it.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'virtualization.enabled',
    section: 'virtualization',
    kind: 'boolean',
    default: true,
    description:
      'Prune offscreen turns to keep long threads fast; disabling restores pruned turns live.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'virtualization.keepRecentTurns',
    section: 'virtualization',
    kind: 'number',
    default: 8,
    min: 2,
    max: 50,
    description: 'Always keep this many recent turns rendered; older offscreen turns may prune.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'virtualization.aggressiveness',
    section: 'virtualization',
    kind: 'enum',
    default: 'balanced',
    options: ['conservative', 'balanced', 'aggressive'],
    description:
      'DOM detach threshold for very long threads: conservative detaches from 600 turns, balanced from 300 (M59 last resort), aggressive from 120.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'privacy.threadCacheOptIn',
    section: 'privacy',
    kind: 'boolean',
    default: false,
    description: 'Cache the last prompt+answer per thread on this device (SEC-14: opt-in).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'history.enabled',
    section: 'history',
    kind: 'boolean',
    default: false,
    description:
      'Store the prompts you send on this device, encrypted at rest, so they can be searched, re-run and converted to skills (M94: opt-in, default off).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'history.retentionDays',
    section: 'history',
    kind: 'number',
    default: 30,
    min: 1,
    max: 365,
    description:
      'Days a prompt that is not a favorite stays in the local history before expiry (M94 retention).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'history.maxEntries',
    section: 'history',
    kind: 'number',
    default: 500,
    min: 50,
    max: 1000,
    description: 'Maximum stored prompts; favorites are kept first when the cap applies (M94).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'library.enabled',
    section: 'library',
    kind: 'boolean',
    default: false,
    description:
      'Keep a local, encrypted library of the conversations you capture — searchable, taggable, importable and exportable (M108: opt-in, default off).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'library.autoCapture',
    section: 'library',
    kind: 'boolean',
    default: false,
    description:
      'Also capture a thread automatically when a response completes (M108; needs the library enabled).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'library.autoLabel',
    section: 'library',
    kind: 'boolean',
    default: false,
    description:
      'Generate titles, summaries and tags for captured threads on this device — the built-in model or the local heuristic engine, never the network (M110: opt-in, default off; needs the library enabled; your own edits are never overwritten).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'library.maxThreads',
    section: 'library',
    kind: 'number',
    default: 200,
    min: 50,
    max: 500,
    description:
      'Maximum stored threads; pinned threads are kept first when the cap applies (M108 retention).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'ai.enabled',
    section: 'ai',
    kind: 'boolean',
    default: false,
    description:
      'Run AI tasks on this device through the built-in browser model or the bundled local engine (M105: opt-in, default off; nothing ever leaves the device).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'ai.allowFallbackEngine',
    section: 'ai',
    kind: 'boolean',
    default: true,
    description:
      'Let the bundled local extractive engine serve the summarize task when no built-in model is available (M105 fallback).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'ai.idleUnloadSeconds',
    section: 'ai',
    kind: 'number',
    default: 120,
    min: 30,
    max: 600,
    description:
      'Seconds an idle AI engine instance stays loaded before it is unloaded (M105 resource governor).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'ai.rewriteAssist',
    section: 'ai',
    kind: 'boolean',
    default: false,
    description:
      'Offer on-device rewrite suggestions for your draft prompt, shown as a diff you explicitly accept or reject (M113: opt-in, default off; code blocks and file references are preserved verbatim; nothing is applied without your accept).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'embeddings.enabled',
    section: 'embeddings',
    kind: 'boolean',
    default: false,
    description:
      'Embed captured library threads locally (int8-quantized vectors, sealed at rest) so library search can rank semantically (M106: opt-in, default off).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'privacy.threadCacheTtlDays',
    section: 'privacy',
    kind: 'number',
    default: 7,
    min: 1,
    max: 30,
    description: 'Days a cached thread stays on this device before expiry (SEC-14 TTL).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'secrets.scanMode',
    section: 'secrets',
    kind: 'enum',
    default: 'warn',
    options: ['off', 'warn', 'redact', 'block'],
    description:
      'Secret scan for outbound pastes and exports: off, warn (flag findings), redact (replace with <REDACTED:id>), block (refuse to send).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'lint.enabled',
    section: 'lint',
    kind: 'boolean',
    default: true,
    description:
      'Prompt linter before each send: flags missing context, oversized prompts or attachments, secrets and personal data before the draft leaves (M114). Non-blocking by default — a rule only prevents the send when its mode is block.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'lint.missingContext',
    section: 'lint',
    kind: 'enum',
    default: 'warn',
    options: ['off', 'warn', 'block'],
    description:
      'The M113 clarity checks rule: off, warn (flag findings), block (prevent the send).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'lint.secrets',
    section: 'lint',
    kind: 'enum',
    default: 'warn',
    options: ['off', 'warn', 'block'],
    description:
      'Secrets rule at send time (the M18 scanner): off, warn (flag findings), block (prevent the send). The one-click redact fix replaces findings with <REDACTED:id>.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'lint.pii',
    section: 'lint',
    kind: 'enum',
    default: 'warn',
    options: ['off', 'warn', 'block'],
    description:
      'Detects personal data at send time (the M115 detector): off, warn (flag findings), block (prevent the send). The one-click fix replaces findings with stable <KIND_N> placeholders.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'lint.oversized',
    section: 'lint',
    kind: 'enum',
    default: 'warn',
    options: ['off', 'warn', 'block'],
    description:
      'Oversized rule: off, warn (flag findings), block (prevent the send). No auto-fix — the finding links the attach-as-file guidance instead of guessing what to cut.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'lint.maxPromptChars',
    section: 'lint',
    kind: 'number',
    default: 32768,
    min: 1024,
    max: 131072,
    description:
      'Prompt or attachment size above which the oversized rule flags the send (M114). The linter refuses inputs beyond 32768 chars regardless — the latency budget.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'piiRestore.enabled',
    section: 'piiRestore',
    kind: 'boolean',
    default: false,
    description:
      'Restore redacted values in rendered answers (M116): placeholders like <EMAIL_1> are re-substituted locally so the thread stays readable. The value map stays on the device in one sealed (AES-GCM) envelope.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'piiRestore.showRawPlaceholders',
    section: 'piiRestore',
    kind: 'boolean',
    default: false,
    description:
      'Show placeholders verbatim — the raw <KIND_N> tokens — instead of the restored values (M116): the visual indicator stays either way.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'piiRestore.exportMode',
    section: 'piiRestore',
    kind: 'enum',
    default: 'keep-placeholders',
    options: ['keep-placeholders', 'restore-values'],
    description:
      'What copy and export carry for redacted content (M116): keep-placeholders sends the redacted form, restore-values re-substitutes the original values.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'piiRestore.ttlDays',
    section: 'piiRestore',
    kind: 'number',
    default: 7,
    min: 1,
    max: 30,
    description:
      'Days the sealed per-thread placeholder map stays restorable (M116). After the TTL the map is dropped and answers keep their placeholders only.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'imageIntake.ocr',
    section: 'imageIntake',
    kind: 'boolean',
    default: false,
    description:
      'Recognize text in screenshots before attaching (M130): the bundled deterministic engine runs on-device with per-line confidence, blurred regions are excluded, and the result is an editable preview — nothing leaves the device and nothing is stored. Opt-in; the heavier WASM tier stays a maintainer-gated decision.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'voice.enabled',
    section: 'voice',
    kind: 'boolean',
    default: false,
    description:
      'Dictate into the composer (M131). Strictly opt-in — some browser speech engines send audio to the cloud, so nothing records until this is explicitly on.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'driftPatch.enabled',
    section: 'driftPatch',
    kind: 'boolean',
    default: false,
    description:
      'Signed, data-only selector hot-patches (M188): Ed25519-verified against a pinned key; strictly opt-in — off, the bundled selectors always resolve.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'driftPatch.feedUrl',
    section: 'driftPatch',
    kind: 'text',
    default: '',
    max: 2048,
    description:
      'The signed patch feed URL (M188): checked at most every 6 h while the channel is on; empty fetches nothing.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'voice.mode',
    section: 'voice',
    kind: 'enum',
    default: 'toggle',
    options: ['toggle', 'push-to-talk'],
    description:
      'Dictation activation mode (M131): toggle flips per Alt+Shift+D press (the keyboard-friendly default), push-to-talk records while the card mic button is held.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'voice.lang',
    section: 'voice',
    kind: 'enum',
    default: 'auto',
    options: LANGUAGE_OPTIONS,
    description:
      'Recognition language for dictation (M131): Auto follows the browser locale; an explicit locale maps onto its speech tag. Code-vocabulary hints from your draft bias recognition where the engine supports it.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'voice.localOnly',
    section: 'voice',
    kind: 'boolean',
    default: true,
    description:
      'Refuse every cloud speech engine (M131): dictation runs only through engines that can work on-device. Turn off to let the browser engine be considered at all.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'voice.cloudAllowed',
    section: 'voice',
    kind: 'boolean',
    default: false,
    description:
      'Disclosure (M131): allowing the browser cloud speech engine means your audio may LEAVE THE DEVICE while dictating. Requires Local only to be off; the dictation card repeats this warning whenever a cloud engine is active.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'audio.rate',
    section: 'audio',
    kind: 'number',
    default: 1,
    min: 0.5,
    max: 2,
    float: true,
    description:
      'Read aloud speech rate (M132): 0.5 is half speed, 2 is double speed. Persisted per device — the card remembers it.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'audio.pauseMs',
    section: 'audio',
    kind: 'number',
    default: 400,
    min: 0,
    max: 2000,
    description:
      'Read aloud silence between blocks in milliseconds (M132): 0 reads straight through, 400 gives paragraphs room to breathe.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'audio.codeMode',
    section: 'audio',
    kind: 'enum',
    default: 'summary',
    options: ['skip', 'summary', 'full'],
    description:
      'How read aloud treats code blocks (M132): Skip reads a line count only, Summary names the defined symbols and sizes (default), Full reads the code aloud with symbols spoken and indentation summarized — long blocks degrade to the summary form.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'audio.localVoicesOnly',
    section: 'audio',
    kind: 'boolean',
    default: false,
    description:
      'Restrict read aloud to on-device voices (M132): cloud voices are filtered out entirely, so spoken text never leaves the device.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'audio.voice',
    section: 'audio',
    kind: 'text',
    default: '',
    max: 120,
    description:
      'Preferred read aloud voice name (M132): empty picks automatically — on-device voices are preferred over cloud ones. Cloud voices announce themselves in the card.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.paste',
    section: 'features',
    kind: 'boolean',
    default: true,
    description: 'Kill switch: intercept oversized pastes and offer them as .txt attachments.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.liveContext',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the M100 live-context nudge card — N files changed since attached; attach diffs or refresh.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.attachments',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the attachment manager panel (M41) — list, rename, reorder and remove what is attached to the composer.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.palette',
    section: 'features',
    kind: 'boolean',
    default: true,
    description: 'Kill switch: the / skills and @ files command palette and its dock button.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.codeSave',
    section: 'features',
    kind: 'boolean',
    default: true,
    description: 'Kill switch: the "Save to file" button and drawer on code blocks.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.export',
    section: 'features',
    kind: 'boolean',
    default: true,
    description: 'Kill switch: thread export/copy and the turns navigation rail.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.preview',
    section: 'features',
    kind: 'boolean',
    default: true,
    description: 'Kill switch: the instant preview card cached from the last exchange.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.onboarding',
    section: 'features',
    kind: 'boolean',
    default: true,
    description: 'Kill switch: the first-run tour overlay on AI Mode conversations.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.recents',
    section: 'features',
    kind: 'boolean',
    default: true,
    description: 'Kill switch: the recent-files cache the palette and save drawer share.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.citations',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      "Kill switch: the citations and sources panel (M121) — the thread rail's Sources button collects the answer citations into domain groups with Markdown/BibTeX export; reader view and link checks fetch only on an explicit click with a per-origin permission.",
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.compare',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      "Kill switch: the compare-answers panel (M122) — the thread rail's Compare button pairs two answers (this thread's turns or two library threads) with semantic paragraph alignment, per-hunk code diffs, unique-point badges and a Markdown export; local by construction, nothing is stored.",
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.branches',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      "Kill switch: the conversation branch tree panel (M123) — the thread rail's Branches button renders the library captures' fork structure as an ARIA tree with jump/favorite/prune/annotate actions; the tree is a pure projection of the library, no extra storage.",
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.budget',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      "Kill switch: the context-budget meter (M124) — the thread rail's Budget button plus the per-turn cost bars; the estimate rides the M42 calibrated token counter and every number is shown as a labeled range, never a promise.",
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.snippets',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      "Kill switch: the snippet library (M127) — save code blocks and prompt fragments from the code toolbar or the panel, search and insert them via the palette's /snippet rows with {{variable}} expansion; every write is an explicit save, sealed at rest.",
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.knowledge',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the knowledge sources (M128) — attach local documents (PDF, Markdown, HTML, DOCX, EPUB) into the conversation with section/page provenance via the palette rows; extraction, chunking and embeddings run in the companion/bridge locally, nothing leaves the device.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.clipper',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the web clipper (M129) — the browser "Clip page" command harvests the page or selection as clean Markdown and the AI-Mode preview card edits it before attach; the sensitive-site warning and the outbound secret scan gate every attach.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.readAloud',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the read aloud card (M132) — text-to-speech for answers with code-aware reading and block-wise keyboard controls.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.diagrams',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the diagram viewer (M135) — Mermaid flowcharts and Graphviz digraphs render locally into sanitized, theme-aware SVG with pan/zoom, SVG/PNG export and edit-and-rerender; unsupported kinds degrade honestly (PlantUML rides the companion/WASM tier).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.structured',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the structured content viewer (M136) — math blocks render to safe MathML, Markdown tables gain sticky headers with sort/filter and CSV/Markdown copy, and JSON code blocks gain a bounded searchable tree with copy-path.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.reading',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the reading card (M137) — one-click TL;DR, outline and extraction of TODOs/commands/links from long answers; the summary rides the on-device AI tier with a bundled heuristic fallback and is always labeled generated, outline rows jump over the block anchors, and extracted commands are display only.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.devtools',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the DevTools capture panel (M170) — collect console errors, failed requests with sensitive headers always redacted, long tasks and an opt-in bounded DOM snapshot into a provenance-stamped report, then attach it to the composer; attach sizes are bounded and the outbound secret scan gates the report.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.errorLog',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the local error capture (M171) — window errors and unhandled rejections are sanitized (paths scrubbed, content-shaped fields dropped) and grouped by signature into the sealed error-log store; the viewer shows the sanitized groups and the share action builds a bundle YOU review and submit manually — nothing is ever transmitted automatically.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.tutorials',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the interactive tutorials (M194) — step-by-step walkthroughs verified through the sandbox composer, with progress stored locally (step states only, never prompt or answer content). The panel is user-invoked from the popup.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.tutorials',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the interactive tutorials (M194) — step-by-step walkthroughs verified through the sandbox composer, with progress stored locally (step states only, never prompt or answer content). The panel is user-invoked from the popup.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.memoryNotes',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'M111 kill switch: the memory notes store, editor panel, suggestion approval and the budgeted preamble attach. Default on — the store holds only what the user typed or approved, and nothing attaches that the panel does not render.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.personalization',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'M138 kill switch: the personalization engine — the preference rule store with evidence counts, the extraction over text you explicitly paste into the panel (never a background scan), the threshold-gated suggestions with the preview-equals-payload adopt, and the application through the M111 memory store (every applied preference is a visible, removable memory note; local-only, one sealed envelope at rest).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.promptTemplates',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the prompt template insertion (M87) — templates with variables, conditionals, includes and workspace values resolve through the pure M87 engine (no code execution, hard expansion limits) and insert with the preview-equals-payload guarantee; the workspace values ride the snapshot the surface already holds.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.githubContext',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the GitHub context menu (M166) — Ask AI about PR diffs, issue threads, commits, files and failing Actions logs, attached to your assistant composer (never sent).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.forgeContext',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the forge context menu (M167) — the M166 Ask-AI actions generalized to GitLab, Bitbucket and Gitea (diffs, threads, commits, files, failing CI logs), attached to your assistant composer (never sent), tokens riding the keychain by reference.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'features.skillEditor',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the skill authoring surface (M89) — an editor dialog with a schema-aware frontmatter form, Markdown body, variables palette, live preview with sample inputs and the token meter, inline lint through the Skills v2 validator, a test-run that inserts without sending, and a save that refuses invalid drafts unless explicitly overridden.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.skillSuggest',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the context-aware skill suggestion chip (M91) — the installed catalog and your .vexel/rules/*.md auto-rules are scored against the composer draft; the chip explains why a skill surfaced, Insert lands the body through the template-insert seam (never sends), Mute persists locally as ids only, and an auto-attach happens only through a rule explicitly marked auto.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.projectInstructions',
    section: 'features',
    kind: 'boolean',
    default: false,
    description:
      'Project instructions ingestion (M92) — discovers AGENTS.md, CLAUDE.md, GEMINI.md and .cursorrules in the workspace (root and nested scopes), applies the documented precedence and dedupe with the conflict display, and warns about imperative exfil patterns before anything attaches. Off by default: untrusted instructions require explicit enable, and the per-thread toggle lives in the panel.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.sessionModes',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the session modes bar (M93) — switchable thread modes defined as skills with mode: true (the built-in Architect/Reviewer/Debugger plus any installed mode skill); the bar composes the scoped instructions with the composer draft under the chosen placement (first message vs each), remembers the mode per thread (ids and counters only), and the export dialog strips the mode text unless you opt in. Nothing is ever auto-sent.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.workflows',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the workflow runner (M95) — multi-step prompt sequences defined as versioned workflow documents with branch-on-user-choice decision points; the runner inserts the next step prompt into the composer for YOU to send (never auto-sends), captures step answers into template variables, persists the run per thread so a reload resumes exactly where you were, and ships a small built-in library. Nothing runs without a human click.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.contextOptimizer',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the context optimizer (M112) — when a planned context bundle lands over the token budget it is repacked by relevance (query, symbols, recency, semantic similarity) through the compression ladder (full → comments stripped → signatures → summary) instead of blind truncation; your explicit selections are pinned and never dropped, the optimized attachment names every change and every excluded path, and the preview shows before/after token counts.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.answerGrounding',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: answer grounding checks (M117) — code answers are checked against the workspace index and the declared dependencies; references to files, symbols and imports that definitively do not exist get inline annotations with explanations, confidence labels and nearest-symbol suggestions. Annotations are non-blocking (the answer is never altered or held), unknown answers from a partial index stay silent, and the check runs under 200 ms per block.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.verifyBlock',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the Verify action (M118) — a Verify trigger on supported code blocks typechecks/compiles/lints the snippet in an isolated temp workspace through the companion (real toolchains, workspace-local first then PATH) and answers a badge with expandable diagnostics and a link to apply. The spawn is user-initiated (a click), the real workspace is never touched or written (the snippet lands only in the temp copy, removed after every run), timeouts are enforced, and repeats ride the content-hash cache.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.packageSanity',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: package sanity checks (M119) — dependencies suggested in answers are checked against local lockfiles and the built-in heuristics; nonexistent, very-new, typosquat, deprecated and license-blocked packages get inline warnings with the evidence and safer alternatives. Offline by construction: no registry is contacted while this surface runs (the network lookups ride the separate opt-in below).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.packageSanityNetwork',
    section: 'features',
    kind: 'boolean',
    default: false,
    description:
      'Optin (default OFF): network registry lookups for package sanity (M119). While off, the checks answer in offline mode — lockfiles and heuristics only, zero registry calls. Turning it on lets the companion contact the package registries for age, downloads, maintainers, deprecation and license data, cached per package with a TTL; the wire response names the mode it answered in.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.securityLint',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: the security lint of AI code (M120) — code answers are scanned locally (pure pattern rules for common CWE classes: injection, weak crypto, unsafe deserialization, hardcoded secrets, disabled TLS) and flagged findings carry a severity, an explanation and a fix hint. The scan runs in the page with no cloud and no spawn, well under 300 ms per block; suppressions are per block (keyed by the block content hash) and persisted; the save/apply drawer warns on unsuppressed findings and never blocks.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.threadCarryover',
    section: 'features',
    kind: 'boolean',
    default: true,
    description:
      "Kill switch: the thread carry-over (M125) — the budget panel's carry-over action opens a panel that derives a compact, editable state summary (goals, decisions, open questions, key code) from the current thread on device, costs it against your assumed context window, and hands it to a fresh thread: the summary lands in the composer once the new page is ready, the manual copy stays as the fallback, and the fresh thread links back to the old one in the thread library.",
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.usageInsights',
    section: 'features',
    kind: 'boolean',
    default: false,
    description:
      'Optin (default OFF): the local usage insights dashboard (M126). While off, nothing about your actions is recorded. Turning it on keeps counters of which Vexel actions you repeat (apply, export, dashboard opens) on this device only — vocabulary-only feature.action counts in chrome.storage.local, never prompts, answers, paths or file contents. The rail Insights button then opens a dashboard that derives three kinds of cards (repeated manual steps worth recording as skills, skills gone unused for 30+ days, large pending attachments), routes every card to the surface that fixes it, and offers a one-click counter wipe and a JSON self-export.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'features.notebook',
    section: 'features',
    kind: 'boolean',
    default: false,
    description:
      'Optin (default OFF): notebook mode (M133) — run answer code blocks as sandboxed cells. While off, nothing executes and no cell UI appears. Turning it on offers Run/Reset on JS (dedicated Worker, no page DOM handles), Python (Pyodide seam) and shell cells (the companion sandboxed runner under the M77 no-network profile, only with the exec capability grant); every run passes the plan gate first — dependency allowlists (preapproved packages only), timeout and output byte caps, shell chaining refused — and every output lands sanitized (allowlist-cleaned SVG displays, line/byte-capped streams).',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'budget.assumedContextTokens',
    section: 'budget',
    kind: 'number',
    default: 128_000,
    min: 8_192,
    max: 10_000_000,
    description:
      'The assumed context window in tokens the budget meter measures against (M124). Raise it to match your model; the meter bands at 50/70/90% of this window and explains the +/-20% calibration uncertainty on every card.',
    since: '0.4.0',
    stability: 'experimental',
  },
  {
    path: 'bridge.pairingStatus',
    section: 'bridge',
    kind: 'enum',
    default: 'unpaired',
    options: ['unpaired', 'paired'],
    description: 'Mirror of the local bridge pairing state; the token itself never lives here.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'bridge.workspaceId',
    section: 'bridge',
    kind: 'text',
    max: 200,
    default: '',
    description:
      'The workspace the palette and popup operate on (M16 picker). Empty follows the daemon default (the first registered workspace); the value is a workspace id from the workspace.list answer, never a path.',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'advanced.debugLogging',
    section: 'advanced',
    kind: 'boolean',
    default: false,
    description: 'Verbose developer logging (English only, in-memory, never networked).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'advanced.powerMode',
    section: 'advanced',
    kind: 'boolean',
    default: false,
    description:
      'Power user mode: every options group stays available, the page switches to its dense layout, and the keyboard layer activates (slash focuses search, brackets move between groups, Alt+P toggles it).',
    since: '0.4.0',
    stability: 'stable',
  },
  {
    path: 'automation.enabled',
    section: 'automation',
    kind: 'boolean',
    default: true,
    description:
      'Kill switch: every automated action Vexel takes on the host site (M96) — the attachment-chip remove today, any composer send path that ever lands. Automation additionally requires a recent trusted user gesture and rides the per-minute send cap (10/min); flipping this off turns ALL of it off immediately. The policy lives in docs/security/automation-policy.md.',
    since: '0.4.0',
    stability: 'experimental',
  },
]

const FIELD_BY_PATH: Map<string, SettingsField> = new Map(
  SETTINGS_FIELDS.map((field) => [field.path, field])
)

export interface SettingsIssue {
  path: string
  message: string
}

export type SettingsValidation<T> = { ok: true; value: T } | { ok: false; issues: SettingsIssue[] }

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  !!raw && typeof raw === 'object' && !Array.isArray(raw)

/** The stored/serialized doc must be the full, valid document. */
export function validateSettings(raw: unknown): SettingsValidation<VexelSettings> {
  const issues: SettingsIssue[] = []
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ path: '', message: 'settings must be a JSON object' }] }
  }
  for (const key of Object.keys(raw)) {
    if (!SECTION_ORDER.includes(key as SettingsSection)) {
      issues.push({ path: key, message: `unknown setting "${key}"` })
    }
  }
  for (const section of SECTION_ORDER) {
    const value = raw[section]
    if (!isRecord(value)) {
      issues.push({ path: section, message: `section "${section}" must be a JSON object` })
      continue
    }
    const known = new Set(
      SETTINGS_FIELDS.filter((field) => field.section === section).map((field) =>
        leafName(field.path)
      )
    )
    for (const key of Object.keys(value)) {
      if (!known.has(key)) {
        issues.push({
          path: `${section}.${key}`,
          message: `unknown setting "${section}.${key}"`,
        })
      }
    }
  }
  for (const field of SETTINGS_FIELDS) {
    const value = getPath(raw, field.path)
    const issue = checkField(field, value)
    if (issue) issues.push(issue)
  }
  // M37: two remappable shortcuts may not share one combo (same context).
  const combos = new Map<string, string>()
  for (const field of SETTINGS_FIELDS.filter((f) => f.kind === 'shortcut')) {
    const value = getPath(raw, field.path)
    if (typeof value !== 'string' || parseCombo(value) === null) continue
    const combo = comboToString(parseCombo(value, 'other')!)
    const holder = combos.get(combo)
    if (holder) {
      issues.push({
        path: field.path,
        message: `${field.path} conflicts with ${holder} (${combo})`,
      })
    } else {
      combos.set(combo, field.path)
    }
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, value: raw as unknown as VexelSettings }
}

/** Type guard for the M3 facade's StoreDef.validate contract. */
export function isVexelSettings(raw: unknown): raw is VexelSettings {
  return validateSettings(raw).ok
}

/**
 * Validate a partial patch against the current document. Unknown paths and
 * invalid values are reported precisely; the returned value is the merged
 * WHOLE document, validated end-to-end before the caller writes it.
 */
export function validateSettingsPatch(
  base: VexelSettings,
  patch: unknown
): SettingsValidation<VexelSettings> {
  const issues: SettingsIssue[] = []
  if (!isRecord(patch)) {
    return { ok: false, issues: [{ path: '', message: 'settings patch must be a JSON object' }] }
  }
  const merged: Record<string, unknown> = deepClone(base) as unknown as Record<string, unknown>
  for (const [section, value] of Object.entries(patch)) {
    if (!SECTION_ORDER.includes(section as SettingsSection)) {
      issues.push({ path: section, message: `unknown setting "${section}"` })
      continue
    }
    if (!isRecord(value)) {
      issues.push({ path: section, message: `section "${section}" must be a JSON object` })
      continue
    }
    for (const [key, leaf] of Object.entries(value)) {
      const path = `${section}.${key}`
      const field = FIELD_BY_PATH.get(path)
      if (!field) {
        issues.push({ path, message: `unknown setting "${path}"` })
        continue
      }
      const issue = checkField(field, leaf)
      if (issue) {
        issues.push(issue)
        continue
      }
      setPath(merged, path, leaf)
    }
  }
  if (issues.length > 0) return { ok: false, issues }
  // The merged document must be a valid settings doc before it can be applied.
  const whole = validateSettings(merged)
  if (!whole.ok) return whole
  return { ok: true, value: whole.value }
}

export interface SettingsDiffEntry {
  path: string
  before: unknown
  after: unknown
}

/** Leaf-level diff used for the import preview (M4: "diff preview before apply"). */
export function diffSettings(before: VexelSettings, after: VexelSettings): SettingsDiffEntry[] {
  const diff: SettingsDiffEntry[] = []
  for (const field of SETTINGS_FIELDS) {
    const a = getPath(before, field.path)
    const b = getPath(after, field.path)
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      diff.push({ path: field.path, before: a, after: b })
    }
  }
  return diff
}

export type SettingsImportResult = SettingsValidation<VexelSettings> & {
  diff?: SettingsDiffEntry[]
}

/**
 * Import a JSON export: unknown paths and invalid values reject the WHOLE
 * import; absent sections keep the current values; on success the resolved
 * document and its diff preview come back together.
 */
export function importSettings(
  current: VexelSettings,
  raw: unknown
):
  | { ok: true; value: VexelSettings; diff: SettingsDiffEntry[] }
  | { ok: false; issues: SettingsIssue[] } {
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ path: '', message: 'settings export must be a JSON object' }] }
  }
  const merged: Record<string, unknown> = deepClone(current) as unknown as Record<string, unknown>
  const issues: SettingsIssue[] = []
  for (const [section, value] of Object.entries(raw)) {
    if (!SECTION_ORDER.includes(section as SettingsSection)) {
      issues.push({ path: section, message: `unknown setting "${section}"` })
      continue
    }
    if (!isRecord(value)) {
      issues.push({ path: section, message: `section "${section}" must be a JSON object` })
      continue
    }
    for (const [key, leaf] of Object.entries(value)) {
      const path = `${section}.${key}`
      const field = FIELD_BY_PATH.get(path)
      if (!field) {
        issues.push({ path, message: `unknown setting "${path}"` })
        continue
      }
      const issue = checkField(field, leaf)
      if (issue) issues.push(issue)
    }
  }
  if (issues.length > 0) return { ok: false, issues }
  // Absent sections keep current values; present leaves are merged wholesale
  // (they were just validated per-field).
  for (const section of SECTION_ORDER) {
    const incoming = raw[section]
    if (!isRecord(incoming)) continue
    const target = merged[section] as Record<string, unknown>
    for (const [key, leaf] of Object.entries(incoming)) {
      target[key] = deepClone(leaf)
    }
  }
  const whole = validateSettings(merged)
  if (!whole.ok) return whole
  return { ok: true, value: whole.value, diff: diffSettings(current, whole.value) }
}

export interface ManagedOverlayResult {
  settings: VexelSettings
  /** Paths actually pinned by policy (unknown/invalid managed values are ignored). */
  pinned: string[]
}

/**
 * `chrome.storage.managed` read path (M4: "read-only keys so M149 enterprise
 * policy needs no refactor"): valid managed values override the user doc;
 * managed stores are flat maps keyed by dotted path.
 */
export function applyManagedOverlay(base: VexelSettings, managed: unknown): ManagedOverlayResult {
  const result: ManagedOverlayResult = {
    settings: deepClone(base) as VexelSettings,
    pinned: [],
  }
  if (!isRecord(managed)) return result
  for (const field of SETTINGS_FIELDS) {
    if (!(field.path in managed)) continue
    const value = managed[field.path]
    if (checkField(field, value)) continue
    setPath(result.settings as unknown as Record<string, unknown>, field.path, value)
    result.pinned.push(field.path)
  }
  return result
}

/**
 * Generate `docs/settings.md` from the schema (M4: "document each in
 * docs/settings.md (generated from the schema)"). Deterministic output —
 * the docs-match-code test compares it against the committed file.
 */
export function settingsToMarkdown(): string {
  const lines: string[] = [
    '# Vexel settings reference',
    '',
    'Generated from `packages/extension/src/settings/schema.ts` — do not edit by hand.',
    'Every user-tunable constant has a setting, a default and a doc line (M4.md).',
    '',
    '| Path | Type | Default | Description | Since | Stability |',
    '|---|---|---|---|---|---|',
  ]
  const bySection = new Map<SettingsSection, SettingsField[]>()
  for (const field of SETTINGS_FIELDS) {
    const list = bySection.get(field.section) ?? []
    list.push(field)
    bySection.set(field.section, list)
  }
  const escapeCell = (text: string): string => text.replace(/\|/g, '\\|')
  for (const section of SECTION_ORDER) {
    const fields = bySection.get(section) ?? []
    if (fields.length === 0) continue
    lines.push(`## ${section}`, '')
    for (const field of fields) {
      const type =
        field.kind === 'enum'
          ? `enum: ${field.options?.join(' | ') ?? ''}`
          : field.kind === 'number'
            ? `number ${field.min}–${field.max}`
            : field.kind
      lines.push(
        `| \`${field.path}\` | ${escapeCell(type)} | \`${JSON.stringify(field.default)}\` | ${escapeCell(field.description)} | ${field.since} | ${field.stability} |`
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function leafName(path: string): string {
  return path.slice(path.lastIndexOf('.') + 1)
}

function getPath(source: unknown, path: string): unknown {
  let node: unknown = source
  for (const part of path.split('.')) {
    if (!isRecord(node)) return undefined
    node = node[part]
  }
  return node
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.')
  let node: Record<string, unknown> = target
  for (let i = 0; i < parts.length - 1; i++) {
    const next = node[parts[i]]
    if (!isRecord(next)) {
      const fresh: Record<string, unknown> = {}
      node[parts[i]] = fresh
      node = fresh
    } else {
      node = next
    }
  }
  node[parts[parts.length - 1]] = value
}

/**
 * The forward migration for additive settings fields (M3: "forward
 * migrations"): a stored doc written by an older release lacks the new
 * leaf paths, and `validateSettings` rejects missing fields — without this
 * backfill every schema extension would schema-mismatch the whole doc and
 * reset the user's settings to defaults (the M59 `aggressiveness` addition
 * shipped exactly that hole; the M60 shortcut fields close it generically).
 * Missing leaf paths get their documented default; everything the user set
 * is preserved. Exported so the settings store's migration chain rides it.
 */
export function backfillSettingsDefaults(raw: unknown): unknown {
  if (!isRecord(raw)) return raw
  const doc: Record<string, unknown> = structuredClone(raw)
  for (const field of SETTINGS_FIELDS) {
    if (getPath(doc, field.path) !== undefined) continue
    setPath(doc, field.path, field.default)
  }
  return doc
}

function checkField(field: SettingsField, value: unknown): SettingsIssue | null {
  const path = field.path
  switch (field.kind) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        return { path, message: `${path} must be true or false` }
      }
      return null
    case 'number': {
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        (field.float !== true && !Number.isInteger(value))
      ) {
        return {
          path,
          message: field.float === true ? `${path} must be a number` : `${path} must be an integer`,
        }
      }
      if (field.min !== undefined && value < field.min) {
        return { path, message: `${path} must be >= ${field.min}` }
      }
      if (field.max !== undefined && value > field.max) {
        return { path, message: `${path} must be <= ${field.max}` }
      }
      return null
    }
    case 'enum':
      if (typeof value !== 'string' || !field.options?.includes(value)) {
        return {
          path,
          message: `${path} must be one of: ${field.options?.join(', ') ?? ''}`,
        }
      }
      return null
    case 'shortcut': {
      // M37: canonical combo strings validated by the core keymap — parse
      // failure and the text-editing reservation matrix both reject.
      if (typeof value !== 'string' || parseCombo(value) === null) {
        return { path, message: `${path} must be a shortcut like "Alt+ArrowDown"` }
      }
      if (isReservedCombo(parseCombo(value, 'other')!)) {
        return {
          path,
          message: `${path} must not use plain keys or the Ctrl/Cmd browser layer`,
        }
      }
      return null
    }
    case 'string':
      // triggerCharacters: 1-2 punctuation characters, no whitespace/word
      // chars (BUG-19: typing ordinary text must never summon the palette).
      if (typeof value !== 'string' || !/^[^\w\s]{1,2}$/u.test(value)) {
        return {
          path,
          message: `${path} must be 1-2 punctuation characters (no letters, digits or spaces)`,
        }
      }
      return null
    case 'text': {
      // M132: bounded free-form text (voice names) — plain strings with a
      // length cap; control characters are stripped at the seam, never here.
      if (typeof value !== 'string') {
        return { path, message: `${path} must be a string` }
      }
      const cap = field.max ?? 120
      if (value.length > cap) {
        return { path, message: `${path} must be at most ${cap} characters` }
      }
      return null
    }
  }
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
