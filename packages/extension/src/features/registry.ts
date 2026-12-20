/**
 * M6 (milestones/M6.md) — the Vexel feature registry.
 *
 *   "Model every capability (paste, palette, repair, save, virtualization,
 *   export, preview) as a registered feature with `init(ctx)`/`dispose()`,
 *   dependency declarations and a local kill switch, replacing the ad-hoc
 *   boot sequence in `content.ts`."
 *
 * This array is the ONLY place that knows which capabilities Vexel runs on a
 * page; `boot.ts` builds the FeatureContext and boots the host over it, so
 * the boot module contains no feature-specific logic (M6 acceptance
 * criterion 3). Every entry converts an existing init:
 * - `recents` promotes the hidden `initRecentFilesCache()` call (previously
 *   fired inside both palette and code-save) to a registered capability the
 *   other two declare as a dependency — the M6 risk mitigation "coupling
 *   surfaced as declared deps".
 * - `repair` and `virtualization` keep their pre-existing dedicated switches
 *   (`repair.enabled`, `virtualization.enabled`) as the kill-switch path —
 *   one source of truth, no duplicated boolean.
 * - `preview` was previously booted as a hidden call inside dom-booster;
 *   promoting it makes its kill switch and its dispose (leak harness)
 *   explicit.
 *
 * M11 (milestones/M11.md) — "Split chunks per feature (paste, palette,
 * repair, save, export, preview, onboarding) with preload hints for the
 * likely next one." Every feature module now loads through `import()` —
 * Rollup emits one chunk per feature with the shared modules factored out —
 * and the M6 sync contract is preserved exactly:
 * - `init` still returns (or voids) a dispose SYNCHRONOUSLY; the chunk
 *   resolves in the background and the real init runs then;
 * - a dispose called before the chunk resolved cancels the pending init, so
 *   a kill switch flip or a CONTEXT_INVALIDATED during the load window
 *   leaks nothing (the M2 dispose-everything contract);
 * - a failed or throwing chunk load is logged through the M5 logger (the
 *   guard's `degraded()` set is synchronous and cannot record async
 *   failures — documented tradeoff, revisited when the bridge v2 work
 *   hardens the guard API).
 */
import type { FeatureContext, FeatureDefinition } from './host.ts'
import type { TasksCaptureDetail } from './task-capture.ts'

/**
 * M7 (milestones/M7.md): "Add AI-Mode detection (`udm=50`, `atvm`, structural
 * probe) used by feature `when` predicates; non-AI-Mode Google pages stay
 * untouched." The page-modifying capabilities gate on the adapter's detect();
 * paste/virtualization/recents stay generic (they are inert without a
 * composer, turns or site anchors).
 */
const aiModeOnly = (ctx: FeatureContext): boolean => ctx.adapter?.detect() ?? true

/**
 * M166 (milestones/M166.md): the GitHub pages get the Ask-AI menu — the
 * content.js loader boots there, the page-modifying features stay
 * AI-Mode-only (the M7 discipline), and this menu is the ONLY github.com
 * surface (canary-anchored; a missing shape stays inactive).
 */
const githubOnly = (_ctx: FeatureContext): boolean => {
  try {
    return new URL(location.href).hostname === 'github.com'
  } catch {
    return false
  }
}

/**
 * M167 (milestones/M167.md): the three forge hosts get the same Ask-AI
 * menu — the content.js loader boots there, the page-modifying features
 * stay AI-Mode-only (the M7 discipline), and this menu is the ONLY forge
 * surface (canary-anchored; a missing shape stays inactive).
 */
const forgeOnly = (_ctx: FeatureContext): boolean => {
  try {
    return ['gitlab.com', 'bitbucket.org', 'gitea.com'].includes(new URL(location.href).hostname)
  } catch {
    return false
  }
}

/**
 * The M11 chunk-load seam. Resolves `chunk`, runs the feature's real init,
 * and hands the host a synchronous dispose that works in both orderings.
 * Chunk/module failures land in the M5 logger under the feature id.
 */
function lazyChunk<M extends object>(
  ctx: FeatureContext,
  chunk: Promise<M>,
  run: (module: M) => (() => void) | void
): (() => void) | void {
  let resolved = false
  let cancelled = false
  let dispose: (() => void) | void
  void chunk
    .then((m) => {
      if (cancelled) return
      resolved = true
      dispose = run(m)
    })
    .catch(() => {
      ctx.log.warn('registry', 'feature chunk failed to load or init threw')
    })
  return () => {
    cancelled = true
    if (resolved) dispose?.()
  }
}

export const VEXEL_FEATURES: readonly FeatureDefinition[] = [
  {
    id: 'recents',
    init: (ctx) =>
      lazyChunk(ctx, import('./palette-files.ts'), (m) => {
        void m.initRecentFilesCache()
      }),
  },
  {
    // M171: the local error capture — the window hooks feed the
    // background's sealed, retention-planned store over the internal wire.
    // The kill switch IS the opt-out (`features.errorLog`, default on:
    // capture is local-only; nothing is ever transmitted automatically).
    id: 'error-capture',
    killSwitchPath: 'features.errorLog',
    init: (ctx) =>
      lazyChunk(ctx, import('./error-capture-feature.ts'), (m) => m.initErrorCapture(ctx)),
  },
  {
    id: 'paste',
    init: (ctx) =>
      lazyChunk(ctx, import('./file-upload.ts'), (m) =>
        // M39: the whole ctx feeds the pipeline — the adapter drives composer
        // targeting and the upload-input scope.
        m.initPasteInterception(ctx)
      ),
  },
  {
    // M41: the attachment manager panel over the M7 adapter's attachment
    // seam; the composer must exist, so AI-Mode only (like the palette).
    when: aiModeOnly,
    id: 'attachments',
    init: (ctx) =>
      lazyChunk(ctx, import('./attachment-panel.ts'), (m) => m.initAttachmentManager(ctx)),
  },
  {
    // M94: the opt-in prompt history — capture on send through the adapter's
    // submit affordances plus the Alt+Shift+H panel. The kill switch IS the
    // opt-in (`history.enabled`, default off): a disabled history disposes
    // the capture listeners live and the background refuses the wire.
    when: aiModeOnly,
    id: 'prompt-history',
    killSwitchPath: 'history.enabled',
    init: (ctx) =>
      lazyChunk(ctx, import('./prompt-history-panel.ts'), (m) => m.initPromptHistory(ctx)),
  },
  {
    // M108: the opt-in local thread library — capture on demand from the
    // panel plus the streaming→complete auto-capture edge over the M10 hub,
    // and the Alt+Shift+L panel. The kill switch IS the opt-in
    // (`library.enabled`, default off): a disabled library disposes the
    // capture listeners live and the background refuses the wire.
    when: aiModeOnly,
    id: 'thread-library',
    killSwitchPath: 'library.enabled',
    init: (ctx) =>
      lazyChunk(ctx, import('./thread-library-panel.ts'), (m) => m.initThreadLibrary(ctx)),
  },
  {
    // M113: the opt-in prompt rewrite assist — the Alt+Shift+R card over
    // the composer draft (clarity findings, the M94 LCS diff, explicit
    // accept/reject). The kill switch IS the opt-in (`ai.rewriteAssist`,
    // default off): a disabled assist disposes the shortcut live and the
    // background refuses the wire.
    when: aiModeOnly,
    id: 'prompt-rewrite',
    killSwitchPath: 'ai.rewriteAssist',
    init: (ctx) =>
      lazyChunk(ctx, import('./prompt-rewrite-panel.ts'), (m) => m.initPromptRewrite(ctx)),
  },
  {
    // M131: the opt-in voice dictation — the Alt+Shift+D card over the
    // composer (the page-world relay is the only engine bridge; the pure
    // plan table refuses cloud engines until both gates move). The kill
    // switch IS the opt-in (`voice.enabled`, default off): a disabled
    // dictation disposes the shortcut live and never injects the relay.
    when: aiModeOnly,
    id: 'voice-dictation',
    killSwitchPath: 'voice.enabled',
    init: (ctx) =>
      lazyChunk(ctx, import('./voice-dictation-panel.ts'), (m) => m.initVoiceDictation(ctx)),
  },
  {
    // M132: the read-aloud card — text-to-speech for answers with the
    // code-aware verbalizer and the block-wise keyboard walk (Alt+Shift+A).
    // The M6 kill switch `features.readAloud` is default ON: the card never
    // speaks without an explicit action, exactly like the citations panel.
    when: aiModeOnly,
    id: 'read-aloud',
    killSwitchPath: 'features.readAloud',
    init: (ctx) => lazyChunk(ctx, import('./read-aloud-panel.ts'), (m) => m.initReadAloud(ctx)),
  },
  {
    // M114: the pre-send prompt linter — send-time interception through the
    // M94 capture seam (adapter submit affordances), per-rule modes over the
    // `lint.*` settings (warn default, block only when configured) and the
    // findings card with one-click atomic+undoable fixes. The composer must
    // exist, so AI-Mode only. The kill switch is `lint.enabled` (default on
    // — the linter is non-blocking by construction).
    when: aiModeOnly,
    id: 'prompt-lint',
    killSwitchPath: 'lint.enabled',
    init: (ctx) => lazyChunk(ctx, import('./prompt-lint-card.ts'), (m) => m.initPromptLint(ctx)),
  },
  {
    // M116: the reversible-redaction restore layer — the answer overlay
    // re-substitutes the M115 placeholders with the original values (the
    // visual indicator marks every restored span; the raw-placeholder
    // toggle flips the view), the sealed per-thread map ledger persists
    // with a TTL, and the copy/export policy rides the registry the copy
    // model and the export collector consult. Opt-in (default off — the
    // overlay renders on the host page): the kill switch IS the opt-in
    // (`piiRestore.enabled`). The composer must exist, so AI-Mode only.
    when: aiModeOnly,
    id: 'pii-restore',
    killSwitchPath: 'piiRestore.enabled',
    init: (ctx) => lazyChunk(ctx, import('./pii-restore-overlay.ts'), (m) => m.initPiiRestore(ctx)),
  },
  {
    // M121: the citations and sources panel — the M60 rail header's Sources
    // button dispatches `vexel-citations-open` and this feature listens
    // (the M6 kill switch `features.citations`, default on): the panel
    // extracts the M49 citation blocks into deduped domain groups with
    // Markdown/BibTeX export, and the reader view / dead-link check ride
    // the internal 'citations' net channel — fetch ONLY on an explicit
    // click, with the optional per-origin permission requested on demand.
    when: aiModeOnly,
    id: 'citations',
    init: (ctx) => lazyChunk(ctx, import('./citations-panel.ts'), (m) => m.initCitations(ctx)),
  },
  {
    // M135: the diagram viewer — "Render diagram code blocks locally into
    // SVG with pan/zoom, export and edit-and-rerender." Detection rides the
    // M49 ResponseModel (the M10 hub's idle lane, one stamped pass per
    // turn); rendering goes through the pure engine → sanitizer pipeline
    // before any injection, and PlantUML degrades honestly (its renderer
    // rides the companion/WASM tier per the plan). The M6 kill switch
    // `features.diagrams` is default on; nothing is stored, no egress.
    when: aiModeOnly,
    id: 'diagrams',
    init: (ctx) => lazyChunk(ctx, import('./diagram-panel.ts'), (m) => m.initDiagrams(ctx)),
  },
  {
    // M137: the reading card — one-click TL;DR, outline and extraction of
    // TODOs/commands/links from long answers. The M60 rail header's Read
    // button dispatches `vexel-reading-open` and this feature listens (the
    // M6 kill switch `features.reading`, default on): the TL;DR rides the
    // M105 ai.run seam with the bundled heuristic fallback and is always
    // labeled generated, the outline jumps over the M49 block anchors, and
    // extracted commands are display-only forever. Local by construction.
    when: aiModeOnly,
    id: 'reading',
    init: (ctx) => lazyChunk(ctx, import('./reading-panel.ts'), (m) => m.initReading(ctx)),
  },
  {
    // M136: the structured content viewer — math blocks render to safe
    // MathML behind the MathEngine seam (ADR 0052, the KaTeX-budget
    // precedent), GFM tables get sticky headers with sort/filter/copy
    // CSV+Markdown tools (byte-exact restore on dispose), and JSON code
    // blocks get a bounded ARIA tree with search and copy-path. The M6
    // kill switch `features.structured` is default on; nothing stored.
    when: aiModeOnly,
    id: 'structured',
    init: (ctx) => lazyChunk(ctx, import('./structured-panel.ts'), (m) => m.initStructured(ctx)),
  },
  {
    // M122: the compare-answers panel — the M60 rail header's Compare
    // button dispatches `vexel-compare-open` and this feature listens
    // (the M6 kill switch `features.compare`, default on): the panel pairs
    // two answers (this thread's M60 turns or two M108 library threads)
    // into the pure semantic alignment with per-hunk code diffs (the M52
    // tokenizer), unique-point badges, a Markdown export and the keyboard
    // navigation table — local by construction, nothing is stored.
    when: aiModeOnly,
    id: 'compare',
    init: (ctx) => lazyChunk(ctx, import('./compare-panel.ts'), (m) => m.initCompare(ctx)),
  },
  {
    // M123: the conversation branch tree — the M60 rail header's Branches
    // button dispatches `vexel-branches-open` and this feature listens
    // (the M6 kill switch `features.branches`, default on): the panel
    // renders the background's `branches.tree` projection (the pure
    // buildBranchTree over the M108 captures — fork points, labels,
    // previews) as an ARIA tree with jump/favorite/prune/annotate, all of
    // which route through `library.act` — the library IS the persistence.
    when: aiModeOnly,
    id: 'branches',
    init: (ctx) => lazyChunk(ctx, import('./branch-panel.ts'), (m) => m.initBranches(ctx)),
  },
  {
    // M85: the task capture — the surface dispatches `vexel-tasks-capture`
    // with the detected selection and this feature lands the clipboard
    // target (the M6 kill switch `features.taskCapture`, default on). The
    // TODO.md/tasks-file target rides the EXISTING fs.write preview →
    // confirm pipeline (no new wire method, least privilege) and the
    // GitHub-issue target stays hidden until the M86 keychain holds the
    // companion-side reference — the pure plans (file merge, dispatch
    // queue, rate limit) live in the same module, unit-pinned.
    when: aiModeOnly,
    id: 'task-capture',
    init: (ctx) =>
      lazyChunk(ctx, import('./task-capture.ts'), (m) => {
        const onCapture = (event: Event): void => {
          const detail = (event as CustomEvent<TasksCaptureDetail>).detail
          if (!detail || !Array.isArray(detail.selected) || detail.selected.length === 0) return
          void m
            .captureTasksToClipboard(detail, navigator.clipboard)
            .then((res) => {
              if (res.ok) {
                ctx.ui.notify({
                  kind: 'success',
                  title: 'Tasks captured to the clipboard.',
                })
              } else {
                ctx.ui.notify({ kind: 'warning', title: res.reason ?? 'Task capture failed.' })
              }
            })
            .catch(() => {
              ctx.ui.notify({ kind: 'warning', title: 'Clipboard write failed.' })
            })
        }
        document.addEventListener(m.TASKS_CAPTURE_EVENT, onCapture)
        return () => document.removeEventListener(m.TASKS_CAPTURE_EVENT, onCapture)
      }),
  },
  {
    // M124: the context-budget meter — the M60 rail header's Budget button
    // dispatches `vexel-budget-open` and this feature listens (the M6 kill
    // switch `features.budget`, default on): the panel shows the M42-
    // estimated cumulative cost against `budget.assumedContextTokens` with
    // the ±p95 calibration range, the dismissible threshold warnings and
    // their actions (M105 summarize, clipboard carry-over + fresh `udm=50`
    // thread, the M41 manager for large attachments); the rail's per-turn
    // cost bars ride the same pure model. Estimates only — nothing stored.
    when: aiModeOnly,
    id: 'context-budget',
    init: (ctx) => lazyChunk(ctx, import('./budget-panel.ts'), (m) => m.initContextBudget(ctx)),
  },
  {
    // M127: the snippet library — the M60 rail header's Snippets button
    // dispatches `vexel-snippets-open` and this feature listens (the M6
    // kill switch `features.snippets`, default on): the panel manages the
    // tagged library (the scored search, the all-or-nothing {{variable}}
    // expansion, per-snippet tag/delete, the JSON export/import) and saves
    // this thread's code blocks; the palette's /snippet rows and the code
    // toolbar's save action ride the same store through the snippets.*
    // routes. Every write is an explicit save, sealed at rest.
    when: aiModeOnly,
    id: 'snippets',
    init: (ctx) => lazyChunk(ctx, import('./snippet-panel.ts'), (m) => m.initSnippets(ctx)),
  },
  {
    // M129: the web clipper — the background's `clip-page` command is the
    // ONLY producer (the user gesture on the page being clipped); this
    // feature listens for the wire message and opens the preview card
    // (the M6 kill switch `features.clipper`, default on): editable
    // Markdown, the sensitive-page confirmation and the M18 outbound scan
    // ride the pure web-clipper seam before anything reaches the composer.
    when: aiModeOnly,
    id: 'clipper',
    init: (ctx) => lazyChunk(ctx, import('./clipper-panel.ts'), (m) => m.initClipper(ctx)),
  },
  {
    // M166: the GitHub context menu (the kill switch
    // `features.githubContext`, default on) — the canary-anchored Ask-AI
    // actions on github.com; a click rides the background's github-net
    // handler (the ONLY producer seam). GitHub pages only.
    when: githubOnly,
    id: 'githubContext',
    init: (ctx) => lazyChunk(ctx, import('./github-buttons.ts'), (m) => m.initGithubButtons(ctx)),
  },
  {
    // M166: the AI-Mode-side receiver — the background focuses (or opens)
    // the assistant tab and broadcasts the composed payload; THIS feature
    // inserts it at append through the clipper card's insert path. The
    // composer must exist, so AI-Mode only.
    when: aiModeOnly,
    id: 'githubReceiver',
    init: (ctx) => lazyChunk(ctx, import('./github-receiver.ts'), (m) => m.initGithubReceiver(ctx)),
  },
  {
    // M167: the forge context menu (the kill switch
    // `features.forgeContext`, default on) — the canary-anchored Ask-AI
    // actions on gitlab.com / bitbucket.org / gitea.com; a click rides
    // the background's forge-net handler (the ONLY producer seam). The
    // three forge hosts only.
    when: forgeOnly,
    id: 'forgeContext',
    init: (ctx) => lazyChunk(ctx, import('./forge-buttons.ts'), (m) => m.initForgeButtons(ctx)),
  },
  {
    // M167: the AI-Mode-side forge receiver — the background focuses (or
    // opens) the assistant tab and broadcasts the composed payload; THIS
    // feature inserts it at append through the clipper card's insert
    // path. The composer must exist, so AI-Mode only.
    when: aiModeOnly,
    id: 'forgeReceiver',
    init: (ctx) => lazyChunk(ctx, import('./forge-receiver.ts'), (m) => m.initForgeReceiver(ctx)),
  },
  {
    // M170: the DevTools panel's content-side receiver — the panel composes
    // and gates the capture report (the pure devtools-capture seam), the
    // background relay broadcasts it, and THIS feature inserts it into the
    // composer of the tab being debugged (the M6 kill switch
    // `features.devtools`, default on). AI-Mode only: the composer must exist.
    when: aiModeOnly,
    id: 'devtools',
    init: (ctx) =>
      lazyChunk(ctx, import('./devtools-receiver.ts'), (m) => m.initDevtoolsReceiver(ctx)),
  },
  {
    // M48: rich intake — drop zone with type routing, folder drops through
    // the M43 planner, clipboard image normalization and the region
    // screenshot. The composer must exist, so AI-Mode only.
    when: aiModeOnly,
    id: 'intake',
    init: (ctx) => lazyChunk(ctx, import('./intake-drop.ts'), (m) => m.initIntakeDrop(ctx)),
  },
  {
    id: 'virtualization',
    killSwitchPath: 'virtualization.enabled',
    init: (ctx) => lazyChunk(ctx, import('./dom-booster.ts'), (m) => m.initDomBooster()),
  },
  {
    when: aiModeOnly,
    id: 'palette',
    deps: ['recents'],
    init: (ctx) =>
      lazyChunk(ctx, import('./palette.ts'), (m) => m.initCommandPalette(ctx.ui.notify)),
  },
  {
    when: aiModeOnly,
    id: 'export',
    init: (ctx) =>
      lazyChunk(ctx, import('./thread-tools.ts'), (m) =>
        // M60: the thread rail rides the adapter's M49 response model.
        m.initThreadTools(ctx)
      ),
  },
  {
    when: aiModeOnly,
    id: 'repair',
    killSwitchPath: 'repair.enabled',
    init: (ctx) =>
      lazyChunk(ctx, import('./code-repair.ts'), (m) => m.initCodeRepair(ctx.ui.notify)),
  },
  {
    when: aiModeOnly,
    id: 'code-save',
    deps: ['recents'],
    init: (ctx) => lazyChunk(ctx, import('./code-save.ts'), (m) => m.initCodeSave(ctx.ui.notify)),
  },
  {
    when: aiModeOnly,
    id: 'preview',
    init: (ctx) =>
      lazyChunk(ctx, import('./instant-preview.ts'), (m) => m.initInstantThreadCache()),
  },
  {
    when: aiModeOnly,
    id: 'onboarding',
    init: (ctx) =>
      lazyChunk(ctx, import('./onboarding.ts'), (m) =>
        // M38: the adapter rides along for the contextual-tips streaming
        // probe and the turn-completion trigger (mountTips).
        m.initOnboarding(ctx.ui.notify, { adapter: ctx.adapter })
      ),
  },
  {
    // M194: the tutorial framework — interactive in-product tutorials over
    // the sandbox composer with local-only progress. User-invoked: the
    // panel mounts only through the `tutorials-open` tab message, nothing
    // auto-opens; the kill switch stays the M6 default (`features.tutorials`).
    when: aiModeOnly,
    id: 'tutorials',
    init: (ctx) =>
      lazyChunk(ctx, import('./tutorial-panel.ts'), (m) => m.initTutorials(ctx.ui.notify)),
  },
  {
    when: aiModeOnly,
    id: 'cheatSheet',
    init: (ctx) =>
      lazyChunk(ctx, import('./cheat-sheet.ts'), (m) => m.initCheatSheet(ctx.ui.notify)),
  },
  {
    // M185: the page half of the omnibus quick actions — the background
    // omnibox WRITES prepared content (pack bundle insert, workflow start);
    // no page content is ever read (the M185 privacy acceptance).
    id: 'omniboxBridge',
    killSwitchPath: 'features.workflows',
    init: (ctx) => lazyChunk(ctx, import('./omnibox-bridge.ts'), (m) => m.initOmniboxBridge(ctx)),
  },
  {
    // M87: the prompt template insertion — the surface dispatches
    // `vexel-template-insert` with the template source, its declared
    // inputs, the collected form values and the workspace snapshot it
    // already holds; this feature validates through the core tables,
    // renders through the M87 engine and lands the text (inline into the
    // reachable composer, clipboard fallback otherwise — the preview IS
    // the payload). The M6 kill switch is `features.promptTemplates`,
    // default on.
    when: aiModeOnly,
    id: 'prompt-templates',
    killSwitchPath: 'features.promptTemplates',
    init: (ctx) =>
      lazyChunk(ctx, import('./prompt-template.ts'), (m) => m.initPromptTemplateInsertion(ctx)),
  },
  {
    // M93: the session modes bar — mode definitions are skills with
    // `mode: true`; the bar composes the scoped instructions with the
    // composer draft (never sends), remembers the mode per thread and
    // feeds the M61 export guard. Generic (no adapter requirement): the
    // composer seam degrades to the clipboard like prompt-template does.
    id: 'session-modes',
    killSwitchPath: 'features.sessionModes',
    init: (ctx) => lazyChunk(ctx, import('./session-modes-bar.ts'), (m) => m.initSessionModes(ctx)),
  },
  {
    // M95: the workflow runner — multi-step prompt sequences with
    // branch-on-user-choice decision points; the runner INSERTS the next
    // step prompt (never sends), the runs persist per thread through the
    // sealed `workflow.run.*` wire and the built-in library ships in the
    // panel.
    id: 'workflows',
    killSwitchPath: 'features.workflows',
    init: (ctx) =>
      lazyChunk(ctx, import('./workflow-runner-panel.ts'), (m) => m.initWorkflowRunner(ctx)),
  },
  {
    // M89: the skill authoring surface — the editor dialog (schema-aware
    // frontmatter form, Markdown body, variables palette, live preview
    // with sample inputs and the M42 token meter) rides the SAME core
    // chain the companion `skills save` command uses: lint through
    // parseSkillV2, preview through the M87 engine ("preview equals
    // inserted"), save through planSkillSave ("Invalid skills cannot be
    // saved without override."). Test-run dispatches the M87
    // `vexel-template-insert` seam — there is no send seam here. The M6
    // kill switch is `features.skillEditor`, default on; the composer
    // must exist for the test-run to land, so AI-Mode only.
    when: aiModeOnly,
    id: 'skill-editor',
    killSwitchPath: 'features.skillEditor',
    init: (ctx) => lazyChunk(ctx, import('./skill-editor.ts'), (m) => m.initSkillEditor(ctx)),
  },
  {
    // M91: the context-aware suggestion chip — the core engine
    // (core/skill-suggest.ts) scores the installed catalog and the
    // `.vexel/rules/*.md` auto-rules against the composer draft; the chip
    // renders the top suggestion with its explain reasons, Insert rides
    // the M87 `vexel-template-insert` seam (never the send button), Mute
    // persists through the M3 facade (`vexel:skill-suggest:v1`, ids only),
    // and an auto-attach fires ONLY through a rule parsed with
    // `auto: true`, once per session per skill. The M6 kill switch is
    // `features.skillSuggest`, default on; the chip hugs the composer,
    // so AI-Mode only.
    when: aiModeOnly,
    id: 'skill-suggest',
    killSwitchPath: 'features.skillSuggest',
    init: (ctx) => lazyChunk(ctx, import('./skill-suggest.ts'), (m) => m.initSkillSuggest(ctx)),
  },
  {
    // M92: the project-instructions ingestion surface — the core planner
    // (core/project-instructions.ts) discovers AGENTS.md / CLAUDE.md /
    // GEMINI.md / .cursorrules over the M2 read-only fs seams (root +
    // two directory levels, ≤ 64 browses), applies the documented
    // precedence and dedupe with the conflict display, and warns about
    // imperative exfil patterns before anything attaches. Attach rides
    // the M87 `vexel-template-insert` seam (never the send button). The
    // M6 kill switch is `features.projectInstructions` and its default is
    // OFF — "Untrusted instructions require explicit enable." — so this
    // feature is opt-in per workspace by construction.
    id: 'project-instructions',
    killSwitchPath: 'features.projectInstructions',
    init: (ctx) =>
      lazyChunk(ctx, import('./project-instructions.ts'), (m) => m.initProjectInstructions(ctx)),
  },
  {
    // M111: the memory notes surface — the editor panel, the on-device
    // suggestion approval and the budgeted preamble attach ride the ONE
    // sealed store (`vexel:memory-notes:v1`). The M6 kill switch is
    // `features.memoryNotes`, default on: the store holds only what the
    // user typed or approved, and nothing attaches that the panel does
    // not render (the visibility acceptance).
    id: 'memory-notes',
    killSwitchPath: 'features.memoryNotes',
    init: (ctx) => lazyChunk(ctx, import('./memory-notes.ts'), (m) => m.initMemoryNotes(ctx)),
  },
  {
    // M138: the personalization surface — the preference rule store with
    // evidence counts, the extraction over text the user explicitly pastes
    // into the panel (the M111 consent model — never a background scan),
    // the threshold-gated suggestions with the preview-equals-payload
    // adopt, and the application THROUGH the M111 memory store (every
    // applied preference is a visible, removable memory note; a note
    // removed in the M111 editor detaches its rule — never a silent
    // resurrection). The ONE sealed store (`vexel:personalization:v1`)
    // holds the rules at rest. The M6 kill switch is
    // `features.personalization`, default on: nothing runs without the
    // user's explicit paste or click, and everything stays local.
    id: 'personalization',
    killSwitchPath: 'features.personalization',
    init: (ctx) =>
      lazyChunk(ctx, import('./personalization.ts'), (m) => m.initPersonalization(ctx)),
  },
  {
    // M117: the answer grounding surface — completed turns' code cards
    // ride the `grounding.check` wire method (the companion resolves over
    // the M71 index and the root manifests) and answer with an inline
    // annotation footer. The M6 kill switch is `features.answerGrounding`,
    // default on; the checks are strictly non-blocking (they never alter
    // or hold the answer) and a missing companion degrades to silence.
    id: 'answer-grounding',
    killSwitchPath: 'features.answerGrounding',
    init: (ctx) =>
      lazyChunk(ctx, import('./answer-grounding.ts'), (m) => m.initAnswerGrounding(ctx)),
  },
  {
    // M118: the Verify action surface — supported code cards get a Verify
    // trigger (USER-initiated spawn) that rides the `verify.block` wire
    // method (the companion verifies the snippet in an isolated temp
    // workspace under the resource limits) and answers with a result
    // badge, expandable diagnostics and a link to apply. The M6 kill
    // switch is `features.verifyBlock`, default on; the real workspace is
    // never touched and a missing companion degrades to the honest
    // `unavailable` badge.
    id: 'verify-block',
    killSwitchPath: 'features.verifyBlock',
    init: (ctx) => lazyChunk(ctx, import('./verify-block.ts'), (m) => m.initVerifyBlock(ctx)),
  },
  {
    // M119: the package sanity surface — completed turns' answer text
    // rides the `packages.check` wire method (the companion reads the
    // local lockfiles and owns the registry port with its offline mode)
    // and flagged packages answer an inline warnings footer with the
    // evidence and the safer alternatives. The M6 kill switch is
    // `features.packageSanity`, default on; the network registry
    // lookups ride the separate `features.packageSanityNetwork` opt-in
    // (default OFF — zero registry calls without it) and a failed call
    // degrades to silence.
    id: 'package-sanity',
    killSwitchPath: 'features.packageSanity',
    init: (ctx) => lazyChunk(ctx, import('./package-sanity.ts'), (m) => m.initPackageSanity(ctx)),
  },
  {
    // M120: the security lint surface — completed turns' code cards are
    // scanned LOCALLY (the core's bundled pattern rules for common CWE
    // classes; pure string work, no spawn, no cloud, no companion round
    // trip) and flagged blocks answer an inline findings footer with the
    // severity, the explanation and the fix hint, plus the per-block
    // suppress action persisted through the `vexel:security-lint:v1`
    // store. The save/apply drawer (code-save) warns on unsuppressed
    // findings — warn, never block. The M6 kill switch is
    // `features.securityLint`, default on; a clean block renders nothing.
    id: 'security-lint',
    killSwitchPath: 'features.securityLint',
    init: (ctx) => lazyChunk(ctx, import('./security-lint.ts'), (m) => m.initSecurityLint(ctx)),
  },
  {
    // M125: the thread carry-over surface — the budget panel's carry-over
    // action opens the editable summary panel (goals / decisions / open
    // questions / key code, derived on device from the M49 response
    // model) and hands it to a fresh thread through the persisted pending
    // envelope: the fresh page's own instance consumes it once the
    // adapter's composer answers ready, and the fresh thread's first
    // library capture stamps the additive carriedFrom link in the
    // background. The M6 kill switch is `features.threadCarryover`,
    // default on; the manual clipboard copy stays as the fallback.
    id: 'thread-carryover',
    killSwitchPath: 'features.threadCarryover',
    init: (ctx) =>
      lazyChunk(ctx, import('./carryover-panel.ts'), (m) => m.initThreadCarryover(ctx)),
  },
  {
    // M126: the local usage insights dashboard — the M60 rail header's
    // Insights button dispatches `vexel-usage-insights-open` and this
    // feature listens: the panel derives the three insight card kinds
    // from the OPT-IN counters store plus the M91 suggester ledger and
    // the composer's pending attachments, routes every card to the
    // surface that fixes it (skill editor, M41 manager), and offers the
    // one-click wipe and the JSON self-export. The M6 kill switch is
    // `features.usageInsights`, default OFF — the plan's "Opt-in
    // toggle.": nothing is recorded and nothing opens while disabled.
    when: aiModeOnly,
    id: 'usage-insights',
    killSwitchPath: 'features.usageInsights',
    init: (ctx) => lazyChunk(ctx, import('./usage-insights.ts'), (m) => m.initUsageInsights(ctx)),
  },
  {
    // M133: notebook mode — the code toolbar's Run affordance dispatches
    // `vexel-notebook-run` and this feature listens: the panel opens the
    // cell card, plans every run through the core gate (grants, the M77
    // no-network profile, dependency allowlists, caps), executes JS cells
    // on a dedicated Worker and renders capped, sanitized outputs. The M6
    // kill switch is `features.notebook`, default OFF — running code is
    // the command-runner risk class (M76's opt-in precedent): nothing
    // executes and no card opens while disabled.
    id: 'notebook',
    killSwitchPath: 'features.notebook',
    init: (ctx) => lazyChunk(ctx, import('./notebook-panel.ts'), (m) => m.initNotebook(ctx)),
  },
  {
    // M100: the live-context nudge card — the background relay pushes
    // `vexel-live-nudge` messages into this tab and the card aggregates
    // them ("N files changed since attached"), with Attach diffs (the
    // one-click delta/refresh composer through the core seam) and the
    // per-thread mute. The attach press ties the daemon registry to the
    // thread and pack through the palette sink. The M6 kill switch is
    // `features.liveContext`, default ON — the card is passive until a
    // file the conversation attached actually changes.
    when: aiModeOnly,
    id: 'live-context',
    killSwitchPath: 'features.liveContext',
    init: (ctx) =>
      lazyChunk(ctx, import('./live-context-surface.ts'), (m) => m.initLiveContext(ctx)),
  },
]
