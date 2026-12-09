# AGENTS.md — Vexel Engineering & Agent Guide

This repository contains **Vexel** (`@vexel/extension` + `@vexel/bridge`, plus the shared `@vexel/core` and `@vexel/protocol` libraries), a browser extension (Chrome, Edge, Firefox) and local HTTP companion bridge that supercharges Google AI Mode with local workspace `@file` context, `/skill` commands, one-click code saving, DOM virtualization, and real-time broken code-block repair & syntax highlighting.

---

## 1. Repository Map

```text
vexel/
├── packages/
│   ├── core/                       # @vexel/core (M1): zero-dep pure TS — ignore, fence, frontmatter, path-policy, pack, tokens, bridge-auth (M15 signing primitives), workspace (M16 registry/policy/platform rules), write-plan (M17 WritePlan verdicts + unified diff), secrets (M18 147-rule scanner/redaction engine), git-diff (M19 -z parsers + context-safe diff builder), skill-trust (M23 v2 receipt/quarantine verdict + warning rule list), fuzzy (M36 fzf-v2 scorer + typed-array index + exponential-decay frecency), keymap (M37 combo parse/match, reservation matrix, conflicts, cheat-sheet listing), tokens (M42 calibrated BPE-lite estimator: 5 content families, gpt2-referenced corpus, incremental counting — docs/tokens-calibration.md), context-engine (M43 planContext: ContextPlan → ContextBundle with ordering, budget packing, truncation, reasons), repo-map (M44 buildRepoMap: OutlineExtractor seam, regex fallback tables, FNV-1a content-hash cache, PageRank-like reference ranking, budgeted signature-only map rendering — bridge tree-sitter loader in packages/bridge), context-pack (M45 ContextPackV1: rules-only schema, slug ids, path-safety refusal, packToPlanInput, attach snapshots + FNV freshness with the 20% confirm ratio), git-context (M46 GitContextRequest validate/parse/build for the five selector modes — staged, worktree, branch, range, commit — with ref/pathspec safety, stat-only degradation markers, untracked/conflict/submodule notes and count-only deny filtering), context-format (M47 attachment formats: collision-safe markdown over fence(), CDATA-safe xml, plain banner, line-number gutter, the `[… N lines omitted …]` payload marker and per-format structural validity — BUG-13 fix; the M43 planner renders its file blocks through it), apply-plan (M54 inferApplyPaths ranked candidates with provenance scores, classifyDiskState, merge3 with verbatim conflict blocks over the session's last Vexel-written base, symbol patch-in-place over the M44 outlines, planApply decision table through the M17 verdict, planBatch/advanceBatch/batchProgress queue), patch (M55 parsePatch for unified/git/** Begin Patch styles with hostile-header denial, applyPatchFile fuzzy hunk matching with offset + whitespace tolerance and confidence, acceptedHunks review, reversePatch, renderRejReport, planPatchWrites M17 routing with delete/rename blocked for the M82 seam), multi-file (M56 planMultiFileAnswer: detection + grouping of one answer's files by inferred paths and headers, duplicate-target / suspicious-path / policy-blocked warnings with last-block-wins dedupe, buildFileTree dir-first skeleton, planBatchApply atomic upfront gate through the M17 verdict + planBatchUndo inverse steps, runBatchApply ordered writes with reverse-order rollback over the BatchExecutor transport seam, buildZip deterministic STORE-method zip sharing the M17 path policy), `packages/core/src/export.ts` (M61 Export v2: buildExportDocument selection — "100% of selected turns" — with include/exclude code, citations and attachments, serializeExportMarkdown with YAML front matter and stable demoted heading levels, serializeExportHtml with the embedded offline stylesheet + print rules + the trusted `highlight` seam, serializeExportJson over the versioned `vexel.export/v1` schema with the fail-closed parseExportJson re-import validator (the M108 contract), and exportChunks — the streaming primitive whose concatenation is byte-identical to the serializers)
│   ├── protocol/                   # @vexel/protocol (M2): typed RPC schema DSL, catalogue v1, rpc() client, background router; M65 adds src/companion.ts (the companion transport prototype: Native-Messaging framing with the 1 MiB cap and fail-closed decoder, envelope grammar over the M2 schema DSL, hello/ready version+capability negotiation with the min-minor downgrade rule, seq-chunked transfers with totalBytes verification, typed-cancellation sessions over the CompanionTransport port — spec docs/companion-protocol.md, ADR 0033, conformance over a real stdio host in packages/protocol/test)
│   ├── ui/                         # @vexel/ui (M29+M30+M32): semantic design tokens (palette → generated tokens.css + docs/design-tokens.md), WCAG contrast math, theme engine (data-vexel-theme + shared adoptedStyleSheets); M30 Shadow-DOM primitives (VxElement base + Button/IconButton/Menu/Listbox/Popover/Dialog/Tooltip/Toast/Tabs/Input/Switch/Chip, flip/shift/size position engine, ADR 0018); M31 a11y seam (focus trap/restore manager, live-region service, reduced-motion switch); M32 motion token layer (src/motion.ts: six presets — press/release/enter/exit/slide/shake — durations/easings emitted as --vx-motion-* vars into tokens.css, spring solver, compositor-only preset seam)
│   ├── extension/                  # @vexel/extension (MV3 WebExtension, Vite + TypeScript + Lingui)
│   │   ├── public/                 # manifest.json, popup.html, icons/, _locales/
│   │   ├── src/
│   │   │   ├── content.ts          # M11 AI-Mode-gated loader (classic script, zero static imports): URL gate → import() boot.js; dormant (0 nodes/0 listeners) elsewhere
│   │   │   ├── boot.ts             # M11 AI-Mode boot module (dynamically imported by content.ts): FeatureContext, health mirror, reload notice, chunk preloads
│   │   │   ├── background.ts       # Service worker / background messaging & bridge proxy
│   │   │   ├── popup.ts            # Extension popup (language switcher, status, settings)
│   │   │   ├── options.ts          # M4 extension options page (schema-driven settings UI)
│   │   │   ├── i18n.ts             # Lingui runtime setup & live locale hot-swap
│   │   │   ├── storage/            # M3 versioned storage facade (defineStore, namespaces, quotas, locks; M53 adds vexel:code-toolbar-prefs:v1 — the toolbar's per-language display prefs; M105 adds vexel:ai-models:v1 — the model manager's metadata records; M108 adds vexel:thread-library:v1 — the opt-in library's ONE sealed envelope; M106 adds vexel:embeddings:v1 — the local embedding vectors' ONE sealed envelope)
│   │   │   ├── settings/           # M4 typed settings schema + live controller (defaults, patch/import validation, managed overlay; M18 secrets.scanMode); M63 adds profiles.ts (named profiles + per-site override engine, base ← profile ← site precedence, `*.suffix` origin patterns), profiles-store.ts (the versioned `vexel:settings-profiles:v1` controller) and search.ts (the label+path+description conjunctive haystack — every setting reachable by search)
│   │   │   ├── privacy/            # M20 privacy inventory enforcement, AES-GCM vault core + background client, Forget-everything engine (docs/privacy/inventory.yml is the source of truth)
│   │   │   ├── fs-host/            # M21 extension-origin filesystem host: core (policy-gated ops over ports), page/offscreen document, background client, one-time page-origin purge migration
│   │   │   ├── vault/              # M20 offscreen vault document (vault.html): non-extractable AES-GCM cache key in extension-origin IndexedDB
│   │   │   ├── adapters/           # M7 SiteAdapter layer: types.ts contract + google-ai-mode (selectors.ts provenance table, detect/composer/turns/health) — the ONLY site-DOM-aware code; M41 adds the optional attachment seam (`attachments()`, verified `removeAttachment()`); M49 adds the optional response-model seam (`responseModel()`: ordered heading/text/list/table/citation/code blocks with authoritative-vs-reconstructed provenance over adapters/response-model.ts — payload-first over the documented TgQPHd carrier, card-local, canary-reported coverage)
│   │   │   ├── logging/            # M5 structured logging (redacting ring buffer), feature guard, diagnostics bundle, health mirror
│   │   │   ├── doctor/             # M38 doctor: pure check engine (10 failure modes with fix actions, unit-tested over ports) + options-page surface binding the real ports (health probe, pairing, fs.status, storage estimate, MV3, health mirror)
│   │   │   ├── locales/            # Compiled & source .po message catalogs
│   │   │   └── features/
│   │   │       ├── host.ts             # M6 FeatureHost: topo boot, reverse dispose, kill switches (?vexel=off, features.* settings)
│   │   │       ├── code-toolbar/       # M53 code block toolbar: variants.ts (pure copy variants — raw byte-exact, fence via the M1 core fence, filename header via the M52 registry's comment token, formatted deduped-when-identical), prefs.ts (pure per-language wrap/collapse/lineNumbers map, LANGUAGE_CAP 24, insertion-order eviction), toolbar-core.ts (the shadow-root DOM core — role="toolbar" real buttons, scroll-synced gutter, guard-attr idempotency, labels injected) and toolbar.ts (the i18n wrapper rendering the catalog strings; repair attaches through it)
│   │   │       ├── registry.ts         # M6 VEXEL_FEATURES + M11 lazyChunk seam: every feature module loads through import() (one chunk per feature); sync init/dispose contract preserved
│   │   │       ├── waapi.ts             # M11 Web Animations helper (tween/spring/bezier, `.finished`, cancel-on-replace); M32 preset form `animate(el, keyframes, { preset })` resolves durations/easings from @vexel/ui motion tokens (compositor-only; width/height stay on the raw form for content-sized surfaces)
│   │   │       ├── observer-hub.ts     # M10 shared scheduler: ONE MutationObserver, per-frame dirty roots, lanes (user-visible/idle/lazy), hidden pause, perf counters
│   │   │       ├── code-repair.ts      # Truncated code reassembly, heredoc/heading recovery, FollowUp renderer (M10: hub-driven dirty-root scans); M50 rewires it over the pure stage pipeline (payload path via the M49 readPayloadCarrier seam, content-hash signatures, max-3 re-scan loop guard, debug bundle v2 on demand)
│   │   │       ├── repair/             # M50 pure stage pipeline: pure.ts (detect → assemble → validate, the RepairAssembler seam with the verbatim reconstructed decision table + the authoritative payload assembler, validateAssembled, fnv1a content-hash signatures, RescanBudget max-3 loop guard; the M0-era pure classifiers live here and code-repair.ts re-exports them) and transaction.ts (capture anchors → render → commit/rollback, reused by the tail render and the follow-up card replacement); M51 adds verify.ts (the ValidityOracle seam: bridge engine over POST /v1/repair/verify — real tree-sitter parse — with the heuristic fallback whose `reasons` names the refusing check; the pill's verified-syntax badge reads the verdict, zero false positives)
│   │   │       ├── code-highlight.ts   # Zero-dependency tokenizer & structural indentation reconstructor
│   │   │       ├── highlight/          # M52 grammar registry + M58 coverage expansion: grammar-registry.ts (42 canonical grammars — the M58 scope languages Dockerfile/Makefile/XML/INI/Scala/Elixir/Haskell/OCaml/R/Julia/PowerShell/Perl/Clojure/Elm/Solidity/GraphQL/protobuf plus the formatter-covered set; scala/kotlin un-folded from the java alias; `fallbackTier` documents exact→alias→default), tokenizer.ts (one scanner), service.ts/worker.ts/virtual.ts; docs/languages.md pins the merged highlight+formatter capability matrix (scripts/capability-matrix.ts) and docs/language-coverage.md the highlight rows — both docs-match-code via `pnpm highlight:coverage`
│   │   │       ├── code-save.ts        # One-click "Save to file" drawer; M54 ranked inference (top-1 of the core inferApplyPaths ranking, recents mirror as workspace hints) + the Merge action on diverged overwrites (session lastWritten base, fs.read disk, core merge3 preview, apply through fs.write/fs.writeConfirm) + the M55 Apply-patch affordance; M55 hunk-review panel in apply-patch.ts; M56 hosts the multi-file batch panel (multi-file.ts) when the turn root carries ≥2 code blocks
│   │   │       ├── apply-patch.ts     # M55 patch-review panel: per-hunk accept/reject checkboxes with confidence badges, conflict display + .rej report for failed hunks, delete/rename preview-only rows, writes through the M17 pipeline
│   │   │       ├── multi-file.ts      # M56 multi-file answer panel inside the save drawer: collectTurnBlocks (turn-root blocks minus Vexel UI/patch-shaped blocks), the tree view with New/Overwrite badges from settled disk reads, per-file diff previews, Apply all over the core atomic batch (fs.write → fs.writeConfirm → reverse fs.undo rollback) with the Undo-all action, and Download zip over the core builder (M18 outbound scan, warn)
│   │   │       ├── dom-booster.ts      # Long-thread offscreen virtualization for smooth scrolling; M59 rewires the prune pass over the windowing policy (content-visibility default, DOM detach a last resort for ≥ 300 turns via virtualization.aggressiveness, fixed-popover opt-out), rebuilds the turn text index on boot/render/prune (pre-detach captures), compensates scroll on restore (scroll-anchoring.ts) and exposes domBoosterDiagnostics() (telemetry-free index stats + detach threshold)
│   │   │       ├── instant-preview.ts  # Live attachment / snippet preview
│   │   │       ├── local-fs.ts         # M21 pure RPC client for the zero-server folder seam (no IDB/picker — the fs-host owns handles)
│   │   │       ├── palette.ts          # M34 palette feature wrapper: DOM events → machine events (357-line composition shell)
│   │   │       ├── palette/            # M34 headless palette: state.ts (state/event/effect contract), machine.ts (reducer + debounces), activate.ts (activation semantics), selection.ts (selectable-order math), rows.ts (row model + >200-item windowing), view.ts + view-rows.ts (M30-primitive view), providers.ts (epoch-cancelled sources), effects.ts (bridge runner), outbound-guard.ts (M18 attach gate), inserter.ts (attach-vs-inline decision table), composer.ts (trigger strip)
│   │   │       ├── palette-ui.ts       # Shadow-DOM palette CSS + shared types (+.recovery-btn from M34 error states)
│   │   │       ├── palette-files.ts    # File tree indexing & fuzzy matching
│   │   │       ├── fuzzy-worker.ts     # M36 fuzzy engine Worker body (typed index + frecency ledger, message protocol)
│   │   │       ├── fuzzy-search.ts     # M36 worker manager: lazy start + 30 s keep-warm, cancellable queries (epochs), frecency persistence
│   │   │       ├── shortcut-center.ts  # M37 central keymap dispatcher: resolveShortcut decision table, live settings remaps, editable/IME guards (BUG-07)
│   │   │       ├── cheat-sheet.ts      # M37 cheat-sheet overlay from the live registry (M31 focus seam) + chrome.commands bridge
│   │   │       ├── onboarding.ts       # M38 onboarding v2: machine-driven tour (vx-dialog shell), popup re-open bridge (`onboarding-open` tab message), contextual-tips mount
│   │   │       ├── onboarding-steps.ts # M38 pure tour-step machine: per-step verifiable completion checks, skip escape, verifiedCount (binds sandbox-skill to BUILTIN_SKILLS)
│   │   │       ├── sandbox-skill.ts    # M38 pure sandbox-composer verifier factory (BUG-30 honesty rule is a property of this function; headless-runnable)
│   │   │       ├── tips.ts             # M38 pure contextual-tips controller: max 1 per session, dismissible, never in streaming (pill rides the M33 notify surface)
│   │   │       ├── paste-plan.ts       # M39 pure paste plan: canonical fallback chain, `paste-<sha256 short id><ext>` naming + M40 inference hook, chunk planning
│   │   │       ├── paste-detect.ts     # M40 smart paste: pure detector pipeline (fence/JSON/stack-trace/diff/log/url/table/code tokens + confidence), `planPasteNaming` threshold decision (`input.smartPasteConfidence`)
│   │   │       ├── paste-chip.ts       # M40 preview chip: Shadow-DOM pill with first lines/size/tokens, Rename/Remove/Undo/Paste-inline actions, 8 s undo window
│   │   │       ├── attachment-ledger.ts # M41 pure ledger: file-input + host-chip merge with de-dup, per-item size/tokens/secret status, budget meter math, bounded reorder
│   │   │       ├── attachment-panel.ts # M41 attachment manager: Shadow-DOM dialog (dock trigger in the composer toolbar), ≤300 ms push sync (scoped MutationObserver), remove via the M40 file seam or the adapter's verified chip removal
│   │   │       ├── intake.ts           # M48 pure intake plan: drop type routing (text/code/image attach, archive/executable reject with explanation slugs), the 100-file budget plan over the shared M42 estimator (the plan never exceeds the budget), bounded folder-entry planning for the M43 planner, container-level EXIF stripping (JPEG APP1 / PNG eXIf+tEXt / WebP EXIF, memcpy-bound), clipboard PNG/WebP normalization policy, screenshot crop geometry + the 1 s attach budget
│   │   │       ├── intake-drop.ts      # M48 intake executor: drop zone over the composer with type routing, File System Access folder walk into planContext (one folder-<name>-<hash>.md per dropped folder), clipboard image paste normalization, and the region screenshot — protocol `intake.capture` (background captureVisibleTab, activeTab on the opening gesture) → Shadow-DOM crop overlay (arrow/box/blur annotations) → metadata-stripped screenshot attach
│   │   │       ├── file-upload.ts      # M39 paste pipeline v2: adapter-scoped composer/upload-input targeting (form membership verified), DataTransfer merge, 1.5 s chip-evidence verification with caret restore, composedPath targeting; M40 smart naming + undo chip wired into the pipeline; uploadAsTextFile stays the palette attach seam
│   │   │       ├── secrets-scan.ts      # M18 outbound scan decision (paste/export) over @vexel/core
│   │   │       ├── notify-queue.ts      # M33 pure notification queue (injectable clock, dedupe by key, error TTL ≥ 8 s clamp, last-50 history ring)
│   │   │       ├── notify.ts            # M33 notification centre surface: stacked vx-toast pills over the M30 primitives, hover/focus pause, Undo/Retry actions, progress lifecycle, Alt+N history drawer (M37: via the central keymap), background mirror via notify.push
│   │   │       ├── skill-review.ts      # M23 skills trust review dialog (rendered SKILL.md, file list, warning hits, diff-on-update; explicit trust/reject)
│   │       ├── secrets-dialog.ts    # M18 attach findings dialog (redact / never-for-this-file)
│   │       ├── builtin-skills.ts   # Built-in prompt skills
│   │   │       ├── windowing-policy.ts  # M59 pure decision table: resolveDetachThreshold (conservative 600 / balanced 300 / aggressive 120 — "only detach DOM as a last resort for ≥ 300 turns"), decideWindowing (visible for recent/fixed-descendant turns, contain below the threshold, detach offscreen past it), OPT_OUT_SELECTORS (popover/menu opt-out list)
│   │   │       ├── turn-index.ts       # M59 plain-text index of every turn ("for search, TOC and export independent of DOM state"): buildTurnIndex (12k-char per-turn cap), searchTurnIndex (case-insensitive, bounded snippets — the Ctrl+F surface for detached turns), turnTextAt, turnIndexStats (coverage/truncation), the setActiveTurnIndex/getActiveTurnIndex snapshot seam
│   │   │       ├── scroll-anchoring.ts # M59 pure math: compensateScroll (keep the reading anchor at the same viewport position when restore grows/shrinks content above it), clampScroll, anchorDelta
│   │   │       ├── thread-model.ts     # M60 pure thread outline: stable IDs (vexel-turn-<n>-block-<m>) over the M49 ResponseModel (or the M59 index for detached turns), rail items (prompts, H2/H3, code blocks with filenames), search-within-rail and the resolveRailNavigation decision table (next/prev prompt, next/prev code block)
│   │   │       ├── thread-rail.ts      # M60 navigation rail v2: the outline as an ARIA tree (role=tree/treeitem/group, aria-level/aria-expanded, roving tabindex, ArrowUp/Down + n/p/c/C keyboard model), collapsible groups, search filter, observer-hub-driven refresh (no timers), detached turns jump to their root
│   │   │       ├── copy-model.ts       # M62 pure copy model: turnToMarkdown over the M49/M60 block shapes (collision-safe fences, GFM tables, citations), copyAsContext through the M47 attachment formats, planCopyActions decision table, clipboardWritePlan fallback chain + the KB size/large-copy rules
│   │   │       ├── prompt-history.ts       # M94 pure prompt-history semantics: the capture decision table (created/bumped/versioned via re-run marking), ranked search with favorites boost + exponential recency decay (10k entries ≤ 50 ms acceptance — 0.8 ms p95 in the bench), retention TTL + favorites-first cap, version LCS diff, fork, and convert-to-skill (SkillItem-valid + M38 verifier seam)
│   │       ├── prompt-history-panel.ts  # M94 panel + capture seam: adapter-only capture (submit-button click / composer Enter, 1.5 s double-fire guard, descriptor-only attachments), the Shadow-DOM dialog over the history.* routes (search, favorites filter, Re-run/Copy/Favorite/Fork/Delete, between-versions diff, Convert-to-skill → SKILL.md written into <workspace>/.vexel/skills via the M17 pipeline), kill switch = the opt-in (killSwitchPath history.enabled, default off)
│   │       ├── thread-library.ts       # M108 pure thread-library semantics: LibraryThreadV1 schema v1 over the M61 ExportTurn blocks, capture with structural content-hash dedupe (fnv1a64 over turns, ids excluded — a re-capture dedupes onto its stored twin), normalized tags (cap 12) + collections + pin/archive, retention (pinned first), the query ranking, the fail-closed vexel.library/v1 round-trip (parseLibraryJson) + the M61 re-import seam (threadFromExportDoc), Markdown export through the M61 serializer, and threadSummary (the list wire carries no turn bodies)
│   │       ├── thread-library-panel.ts  # M108 panel + capture seam: the Shadow-DOM dialog over the library.* routes (search, all/pinned/archived views, per-thread Pin/Archive/Tag/Export/Delete, Import file + Export JSON/Markdown + the double-click clear-all), capture on demand through the M61 seam (collectExportSource → buildExportDocument → library.capture) and the auto-capture streaming→complete edge over the M10 hub (library.autoCapture, a second opt-in; ≥ 5 s apart), kill switch = the opt-in (killSwitchPath library.enabled, default off)
│   │       ├── library-search.ts       # M109 pure library search: tokenizeForSearch (Unicode words + light multilingual suffix table + stopwords + CJK bigrams), buildLibraryIndex/updateLibraryIndex (the runtime inverted index — postings as flat [docIdx, tf] pairs, content-hash keyed surgical updates, docTerms-based rebuild on removals), BM25 scoring, searchLibrary (filters: view/tag/collection/codeLanguage/hasCode/date range → BM25 top-200 → optional M106-cosine semantic rank → reciprocal-rank fusion 0.7/0.3 k=60 → summary hits with bounded ≤ 200-char snippets and <mark> ranges — never turn bodies) and librarySearchCodeLanguages
│   │       ├── ai-capability.ts        # M105 pure capability layer: normalizeAvailability over both built-in AI vocabularies (available/downloadable/unavailable + legacy readily/after-download/no), detectCapabilities (typed matrix + the engine that would serve now), planAiRun (opt-in gate → input guard → resource governor → native → bundled fallback → consent-required → no-capability), decideGovernor (battery < 20 % not charging, data-saver) + shouldIdleUnload, planModelDownload (consent AND size-shown gates) + verifyModelRecord (browser-managed vs sha256), and AI_EGRESS_BLOCKED_PATTERNS (the engine sources' egress scan list)
│   │       ├── ai-engine.ts            # M105 bundled fallback engine body: the deterministic extractive summarizer (stopword-light frequency + first-sentence prior, original order kept, capped) — no network primitives (egress-scanned), swappable behind the Worker seam without moving it (the neural engine class stays a maintainer-gated dependency decision per ROADMAP §4.1.7/§11.7)
│   │       ├── ai-engine-worker.ts     # M105 engine Worker body: one request/reply loop over the pure engine, created from the extension package (lazy, never remote code)
│   │       ├── ai-manager.ts           # M105 background-side manager over ports: globalThisNativeAiPort (defensive probes/runs of Summarizer/Writer/Rewriter/LanguageModel), createEngineWorkerManager (lazy start, AbortSignal deadline, idle unload after ai.idleUnloadSeconds), capabilities/models/download/remove/verify over the vexel:ai-models:v1 records, and the run executor (plan → native port or bundled Worker → typed degradation, never a throw)
│   │       ├── ai-manager-panel.ts     # M105 model manager dialog: the typed capability matrix, model rows with the always-rendered size line (bytes or the browser-managed notice), the consent checkbox driving ai.modelAct download/remove/verify, navigator.storage.estimate() usage, and the on-device privacy statement; mounted from the options page's "On-device AI" section
│   │       ├── embeddings.ts           # M106 pure embedding layer: tokenizeForEmbedding (words + boundary trigrams + CJK bigrams), chunkText, the hashing embedder (embedText/embedChunks/embedDocument, 512-dim L2-normalized), symmetric int8 quantization with the scale-cancelling cosineQuantized (int8 dot over cached norms, zero-norm → 0 never NaN), the vexel.embeddings/v1 store (upsert/remove/parse fail-closed), planEmbedBatch, planEmbedRun (opt-in × the M105 governor), planReEmbedBatch (store-derived done/total/percent progress; a model upgrade flips EVERY entry to todo), runRetrievalEval (recall@k harness), threadEmbeddingText and EMBEDDING_ENGINE (the neural ≤ 60 MB tier stays maintainer-gated per ROADMAP §11.7)
│   │       ├── embeddings-worker.ts    # M106 engine Worker body: one request/reply loop over the pure engine (batch of texts → base64 int8 vectors + norms), created from the extension package (lazy, never remote code, egress-scanned)
│   │       ├── embeddings-manager.ts   # M106 background-side manager over ports: the vector store rides the sealed vexel:embeddings:v1 envelope through the vault, createEmbeddingWorkerManager (lazy start, shouldIdleUnload at the 60 s budget), syncSources executing planReEmbedBatch batch-by-batch with per-batch saves + stale cleanup + the completion model flip, embedTexts, removeSources/clear, and the getEmbeddingsManager() production singleton
│   │       ├── embeddings-manager-panel.ts # M106 model manager dialog: the engine row with the always-rendered size line ("Bundled in the extension package — no download."), the vector store's version badge (up to date / needs re-embed / off) + byte estimate + entry count, the Re-embed progress loop over embeddings.reembed (done/total/percent each turn until complete), Clear vectors, and the sealed-at-rest privacy statement; mounted from the options page's "Manage embeddings" button
│   │       ├── thread-autolabel.ts      # M110 pure auto-label layer: buildAutoLabelPrompt (per-task templates with length limits + language awareness), sanitizeGeneratedTitle/Tags/Summary (the reply never lands raw), the heuristic engine (the M108 title heuristic, first-sentences summary, term-frequency + code-language tags), planAutoLabelQueue (needs = the absent labels; edited NEVER re-queued) + decideAutoLabelStart (the M105 governor + idle), applyAutoLabels (the provenance decision table — `edited` labels are refused, empty values skipped, machine tags land in `autoTags`), markLabelAttempt (attempted ≠ pending, nothing fabricated) and runAutoLabelEval (the rated-sample replay, ≥ 85% acceptable bar)
│   │       ├── autolabel-manager.ts     # M110 background-side manager over ports: bounded batches (default 8) driven by the AI tier through the M105 ai.run seam with the heuristic fallback (offline by construction), epoch cancellation (stale results dropped before the seal), maybeStartScheduled over chrome.idle idle edges, and the reembed-shaped progress table
│   │       ├── prompt-rewrite.ts       # M113 pure rewrite-assist layer: analyzePromptClarity (the three deterministic clarity checks — a prompt with no findings gets NO suggestion), splitPromptSegments (prose vs verbatim fences/@file//command tokens), scaffoldRewrite (the user's prose byte-identical, missing-structure fill-ins, verbatim fences under Attached context), buildRewritePrompt (the AI tier's verbatim-ruled, language-preserving template), verifyVerbatimSegments (an AI reply that dropped a segment is discarded), planRewriteRun (opt-in gate + the 2 s deadline clamp), planRewriteDecision (the ONLY path to composer text: explicit accept) and the capped accept/reject feedback ledger (codes only, tuneFindings suppresses a code under the 25 % accept-rate floor)
│   │       ├── prompt-rewrite-panel.ts  # M113 rewrite card + shortcut seam: Alt+Shift+R (kill switch = the ai.rewriteAssist opt-in), the composer draft read through the adapter seam, the M94 LCS diff + localized rationale, Accept/Reject over planRewriteDecision (the composer is written ONLY inside Accept; Reject leaves the draft byte-identical), and the rewrite.feedback verdict report
│   │       ├── prompt-lint.ts          # M114 pure pre-send linter: the four-rule engine (missing-context via the M113 clarity checks, oversized via lint.maxPromptChars, secrets via the M18 scanner, pii via the INJECTED detector seam — absent detector ⇒ silent, fail-open), decidePromptSend ('blocked' = EMPTY content, ONLY when a rule is configured to block; warn default = the non-blocking default), planLintFix (atomic whole-text before/after pairs — apply `after`, undo `before`), LINT_MAX_PROMPT_CHARS (the 32 kB latency cap) and lintFindingsSummary
│   │       ├── prompt-lint-card.ts  # M114 send-time interception + findings card: the M94 capture seam (adapter submit click / composer Enter), lintConfigFromSettings over the lint.* section (M63 profiles carry it), warn = deduped toast + Review action, block = preventDefault + the card (fix / Send-anyway one-shot override / Undo), per-item checkboxes for the M115 PII findings (re-lint after every fix), and the thread detector installed at init / disposed with the feature
│   │       ├── pii-redact.ts           # M115 pure PII engine: the published-structure/checksum rule table (email IDN, E.164 + US phones, IBAN mod-97, IPv4 ≤255 + IPv6 full-form, US SSN / FR NIR / BR CPF / UK NINO / DE Steuer-IdNr ISO 7064 / JP My Number / CA SIN Luhn), the optional PiiNerModel seam (names/addresses never fabricated; fail-open), the thread-stable reversible <KIND_N> placeholder map (value-keyed, idempotent, restorePii), redactPiiSelected (the per-item override), runPiiEval (the ≥ 90/85 eval gate) and makeThreadPiiDetector (the M114 seam adapter — memory-only, no storage key, no logs, no egress)
│   │       ├── pii-restore.ts          # M116 pure restore layer: the thread-map registry (publishPiiRestoreMap — the M115 detector's watch seam — + subscribers), planPiiRestoreSave (merge + TTL + newest-first cap at 50 threads), wipePiiRestoreRecord (the thread-deletion wipe), sealPiiRestoreLedger/openPiiRestoreLedger (ONE {enc:{iv,ct},updatedAt} envelope via injected vault-shaped ports — null seal SKIPS the write, unseal failure answers an EMPTY ledger, records shape-checked on read), planPiiOverlay (plain/restored segments — the DOM layer never regexes; unknown placeholders never fabricated) and applyPiiRestorePolicy/applyCurrentPiiRestorePolicy (the copy/export mode seam — keep-placeholders verbatim, restore-values re-substitutes, identity while disabled)
│   │       ├── pii-restore-overlay.ts  # M116 answer-side wiring: the registered feature (kill switch = the piiRestore.enabled opt-in, default off), the <vexel-pii-value> indicator elements (role=note + aria label; the showRawPlaceholders toggle flips spans to the raw <KIND_N> token), the byte-exact teardown (touched text nodes keep their ORIGINAL value; inserted runs + hosts + indicator style removed on dispose), the M10 hub subscription (the M60 rail's lane — no second MutationObserver) + the boot pass, the sealed ledger load/persist over vaultEncrypt/vaultDecrypt (null seal skips the write) and syncPiiRestorePolicy (the settings → copy/export policy state)
│   │       ├── citations.ts            # M121 pure citations layer: collectCitations (the M49 citation blocks via the M60 ThreadTurnSource — dedupe by normalized URL, fragments stripped, fragment-only anchors skipped, deterministic ids), groupCitationsByDomain, qualityHint (HTTPS flag + cited ×n + 'domain age NOT fetched'), citationsToMarkdown (numbered link list) and citationsToBibtex (@misc, balanced braces, stable ASCII keys — pinned by the suite AND the bench gate) and planCitationAction (ONLY reader/dead-link are network ops)
│   │       ├── citations-panel.ts      # M121 panel wiring: the registered feature (kill switch features.citations, default on) listening for the rail's vexel-citations-open event, the Shadow-DOM card (domain groups, per-row Open/Copy/Check/Reader actions, the Markdown/BibTeX copy buttons), threadTurnSources (the M60 seam over the adapter's M49 model) and the guarded net dispatch (planCitationAction consulted BEFORE the 'citations' internal channel — fetch ONLY on the explicit click)
│   │       ├── compare-answers.ts      # M122 pure compare layer: alignParagraphs (normalized-paragraph LCS anchors + token-similarity pairing for reworded paragraphs), diffLines (prefix/suffix trim + bounded Int32Array LCS, 4M-cell degrade guard, golden-pinned rows with per-side line numbers), uniquePoints (changed/only texts per side), language-keyed code-block pairing with per-pair diffs, buildCompareReport (similarity + counts), exportCompareMarkdown (summary line, marked rows, fenced diffs) and planCompareNavigation (the M60-style keyboard decision table)
│   │       ├── compare-panel.ts        # M122 panel wiring: the registered feature (kill switch features.compare, default on) listening for the rail's vexel-compare-open event, the Shadow-DOM side-by-side card (two <select> side pickers over this thread's M60 turns or two M108 library threads via library.query/library.thread with a per-open cache), the per-row kind badges + aria-labels, code diffs rendered through the M52 tokenizeCode seam, the clipboard Markdown export and the roving keyboard highlight over the pure table
│   │       ├── branch-tree.ts          # M123 pure branch-tree layer: normalizeBranchUrl (origin+path+udm/q kept in fixed order, volatile params dropped — the grouping key), buildBranchTree (families by URL else first-prompt, the prompt trie with chain compression, fork/leaf emission, earliest-child capturedAt back-pass), planBranchNavigation (next/prev/into/out/leaf jumps — the M60 contract) and planBranchAction (favorite=pin/prune=delete+confirm/annotate=rename routed onto the M108 library seams — the library IS the persistence)
│   │       ├── branch-panel.ts         # M123 panel wiring: the registered feature (kill switch features.branches, default on) listening for the rail's vexel-branches-open event, the Shadow-DOM ARIA tree (role=tree/treeitem, aria-level/aria-expanded, roving selection) over the background's branches.tree flat projection (never turn bodies), leaf-only Jump/Favorite/Prune actions (the armed double-press for prune) + the annotate input, all routed through library.act
│   │       ├── context-budget.ts       # M124 pure context-budget model: the accumulation over per-turn inputs (prompt + answer + attachment tokens through the M42 estimator — no private counting), the ±p95 uncertainty band (BUDGET_CALIBRATION_P95 pinned to docs/tokens-calibration.md), buildBudgetModel fractions/bands against the assumed window, the dismissible threshold warning table (stable ids 50/70/90%), planBudgetActions (summarize / carry-over / trim-attachments via the M105+M62+M41 seams), budgetBarFractions (the rail's relative bars) and the memoized rail-refresh estimator
│   │       ├── budget-panel.ts         # M124 panel wiring: the registered feature (kill switch features.budget, default on) listening for the rail's vexel-budget-open event, the Shadow-DOM card (gauge with the 50/70/90% markers, the ±20% labeled ranges, per-turn rows), the dismissible warning cards whose actions ride ai.run summarize (bundled extractive fallback), the clipboard carry-over + fresh udm=50 thread URL (ai-mode-url seam) and the M41 attachment manager opener — nothing stored, no wire route
│   │       ├── snippet-library.ts      # M127 pure snippet-library semantics: SnippetV1 schema v1 over the M61 block shapes, the fnv1a64 content-hash dedupe ("Duplicates flagged." — the verdict answers the EXISTING id, force-adds only on confirm), auto-tagSnippet (language + content shapes: json/url/variables/markdown), the {{name}} variable seam (snippetVariables/expandSnippet — plain identifiers only, all-or-nothing expansion, the M87 hand-off contract), the scored search (title > tags > auto-tags > content, usage recency on empty; 200-entry cap, 0.25 ms p95 vs the 30 ms acceptance), planSnippetAct (rename/tag/untag/delete/use), the fail-closed vexel.snippets/v1 round-trip and snippetSkillItems (the palette's /snippet rows with local content)
│   │       ├── snippet-panel.ts        # M127 panel wiring: the registered feature (kill switch features.snippets, default on) listening for the rail's vexel-snippets-open event, the Shadow-DOM manage card (the scored search + kind filter, the variable inputs with the all-or-nothing expansion, inline tag flow, delete, JSON export/import) and this thread's code blocks as one-click saves over the M49 model; the toolbar's Save snippet action rides the toolbar-core saveSnippet dep through snippets.save
│   │       ├── palette/snippets-source.ts # M127 palette source: fetchSnippetRows (snippets.query → snippetSkillItems /snippet rows with local content; a refused kill switch degrades to zero rows, never a skills failure)
│   │       ├── copy-actions.ts     # M62 copy DOM shell: the role=menu per-turn action surface (ArrowUp/Down/Escape), the async-clipboard → execCommand fallback write and the copy outcome notifications; the rail mounts the hover Copy affordance and the M62 global shortcuts (Alt+Shift+C turn, Alt+Shift+X context)
│   │   │       ├── thread-tools.ts     # Thread export (.md) & prompt utilities; M60 delegates the TOC to thread-rail.ts (the dot-tick rail and its fixed-delay refresh bursts are gone); M61 keeps export/copy on the M18 outbound scan and adds collectExportTurns (the export dialog's full-thread ExportTurn[] over buildResponseModel, detached turns through the M59 index)
│   │   │       ├── export-panel.ts     # M61 export dialog over the core builders: format (Markdown/HTML/JSON), include code/citations/attachments switches, per-turn selection, the M18 outbound scan with secrets.scanMode and the chunked download (exportChunks between macrotasks); the HTML format feeds the core highlight seam with the M52 pure tokenizer
│   │   │       ├── icons.ts            # Inline SVG Lucide icon builders
│   │   │       └── ui-tokens.ts        # Legacy TS design-token constants still feeding the surfaces’ own row/panel CSS (controls migrated to @vexel/ui primitives in M30; deleted when the last surface CSS role leaves)
│   │   └── test/
│   │       ├── unit/               # Pure logic unit tests (Vitest project: unit) — palette machine golden scripts/property in palette-machine.test.ts, rows/windowing in palette-rows.test.ts, module budget (<400 lines) in palette-module-budget.test.ts
│   │       ├── dom/                # Happy-DOM / LinkeDOM integration tests (Vitest project: dom)
│   │       └── e2e/run-e2e.ts      # Full-stack Playwright + real bridge E2E suite
│   └── bridge/                     # @vexel/bridge (Node.js local HTTP server on 127.0.0.1:49152)
│       ├── src/
│       │   ├── server.ts           # M14 facade: createBridgeServer (legacy shim), installSignalHandlers, startBridge (pidfile, EADDRINUSE remedy, --port 0), pair/revoke subcommands (M15)
│       │   ├── engine.ts           # M14 route engine shared by both facades; M19: GitRepoError validation + core-builder diff docs (deny filter, caps, branch/HEAD)
│       │   ├── security.ts         # M0.1 gate: credential state file, Host allowlist, origin pinning, bearer shim, error sanitization
│       │   ├── v2/                 # M14 router: routes.ts (single route table + docs source), router.ts (createServer middleware chain), errors.ts (status taxonomy), lifecycle.ts (pidfile, CLI args), docs.ts (bridge-api.md generator), pairing.ts + auth-middleware.ts (M15 HMAC pairing), workspaces.ts (M16 WorkspaceRegistry + FsGuard confinement), write-pipeline.ts (M17 atomic writes, journal ring, plan → confirm → undo), secrets.ts (M18 outbound scan policy + /v1/secrets/allow), repo-map/ (M44 tree-sitter-outline.ts: lazy+cached web-tree-sitter grammar loader, per-language queries, generic walk, regex-fallback degradation) serving POST /v1/repo/map; the M45 pack routes over <workspace>/.vexel/packs (POST /v1/packs save, GET list/:id, POST :id/attach + :id/freshness + :id/delete); the M46 POST /v1/git/context route (mode-aware git context over the M0.1/M19 hardened runner: staged/worktree/branch/range/commit, pathspec filter, stat-only + cap degradation) and the M47 format/lineNumbers override on POST /v1/context/plan
│       │   ├── git-runner.ts       # M0.1/M19 hardened git runner (fsmonitor/hooksPath/protocol.allow, truncation flag)
│       │   ├── formatter.ts        # Native CLI formatter routing over stdin/stdout (Rust, Python, TS, C++, Go, etc.); M57 adds the per-tool exit taxonomy (classifyExit + EXIT_TAXONOMY table — usage errors regardless of exit code, signal exits are crashes), mode-marked specs (format vs fix), the explicit spawn policy (isolated temp cwd default, workspace-root opt-in with absolute-root validation), Windows tree kill (taskkill /T /F) and `.cmd` shim resolution, and per-binary tool-version capture
│       │   ├── formatter-service.ts # M57 formatter service: shared concurrency-2 queue (parallel 50 requests never exceed 2 processes — measured by fake-tool start/end logs), content-hash LRU keyed sha256(lang|code|tool-version|config-hash) with hit-rate metrics, per-request deadline budgets shared across the fallback chain, `format`/`fix` modes (autofix only on explicit request), getSharedFormatterService() powering the format.code routes
│       │   ├── skill-installer.ts  # M23 native skill installer: pinned GitHub tarball (no shell), born-quarantined v2 receipts, review verdict + diff-first update flow
│       │   ├── tarball.ts          # M23 fail-closed ustar parser (size/file caps, no symlinks/executables, text-extension allowlist)
│       │   └── skills-registry.ts  # Remote GitHub skill search + receipt-guarded trash removal (install moved to skill-installer.ts)
│       └── test/                   # Bridge unit & security sandbox tests (v2 router/taxonomy/lifecycle, M15 pairing-auth)
├── packages/testkit/src/repair-corpus.ts  # M51 repair accuracy corpus: 729 entries across 22 languages (capture-fixture / authored / mechanically derived), the input contract head + spill chunks + payload → expected with per-case provenance, and the input-side divergence rules
├── packages/testkit/src/repair-accuracy.ts # M51 accuracy metric: runAccuracyCorpus over the pure pipeline — HIT / false-positive (mutated-but-not-a-prefix) / divergence definitions, per-language rows
├── examples/                       # Runnable, dependency-free examples for @vexel/core, @vexel/protocol and the supply-chain/trust surfaces (supply-chain.mts, skill-trust.mts)
├── SECURITY.md                     # M13 security policy (private reporting, 90-day disclosure, safe harbour)
├── docs/security/threat-model.md   # M13 STRIDE threat model (T-001…T-012, registry-checked in CI)
├── scripts/repair-accuracy-report.ts # M51 accuracy gate: replays the corpus through planRepair, regenerates docs/repair-accuracy.md, fails CI below 99% accuracy or on any false positive (pnpm repair:report)
├── scripts/check-size-budgets.mjs  # M11 bundle budget gate (loader ≤ 3 kB gz, boot ≤ 60 kB gz, chunk ≤ 25 kB gz) + docs/bundle-budgets.md generator
├── scripts/check-supply-chain.ts   # M22 supply-chain gate: workflow action pinning + `pnpm audit --prod` (high/critical) + SPDX license allowlist, fail-closed
├── scripts/generate-sbom.ts        # M22 CycloneDX 1.5 SBOM from the pnpm lock (prod-reachable graph), byte-deterministic output
├── scripts/verify-reproducible.ts  # M22 byte-identity gate for the store archives (--full: two pnpm builds)
├── scripts/build-store-zips.ts     # M22 deterministic store zips (sorted entries, fixed epoch) over the testkit builders
├── scripts/
│   ├── build-store-zips.ts         # Builds Chrome/Edge zip, Firefox AMO zip, AMO source zip & 300x300 icon
│   ├── capture-live-assets.ts      # Automated Playwright screenshot/video capture
│   └── generate-store-assets.ts    # Deterministic store promo card generator
├── docs/                           # Store assets, demo media, store-deploy-env.md
└── .github/workflows/ci.yml        # CI pipeline (unit + dom + xvfb Playwright e2e)
```

---

## 2. Mandatory Validation Pyramid

Before committing or pushing any change, run the full validation pyramid in order:

```bash
pnpm fmt
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm test:dom
pnpm size
pnpm security
(lsof -ti :49152 | xargs -r kill -9 2>/dev/null || true) && pnpm test:e2e
```

M22 adds the CI-side supply gates (run by the `supply-chain` CI job; locally
available with network): `pnpm supply:check` (workflow action pinning + prod
audit + license allowlist), `pnpm sbom` (CycloneDX SBOM) and
`pnpm release:verify [--full]` (byte-identity of the store archives).

- **`pnpm fmt`**: Formats all files with `oxfmt`.
- **`pnpm typecheck`**: Runs `tsc --noEmit` against both root `tsconfig.json` and `packages/extension/tsconfig.json`.
- **`pnpm lint`**: Runs `oxlint --deny-warnings -D typescript/no-explicit-any`. **Explicit `any` and warnings are strictly forbidden.**
- **`pnpm test:unit`**: Fast pure-function and `@vexel/bridge` tests (`vitest --project unit`), including `@vexel/core` and `@vexel/protocol` suites.
- **`pnpm size`**: M11 bundle budgets against the built dist (`content.js` loader ≤ 3 kB gz, `boot.js` initial payload ≤ 60 kB gz, on-demand chunks ≤ 25 kB gz); regenerates `docs/bundle-budgets.md` and the README build-output block.
- **`pnpm security`**: M13 security harness — replays every M0.1 lockdown probe against a hardened bridge (symlink farm, malicious git repo, rogue origins), checks the threat registry against the repo; exits 1 on any regression (< 60 s).
- **`pnpm bench`**: M1/M2/M14 performance gates — rpc validation path ≤ 0.3 ms p95 (M2), the pack planner on a 60-file fixture, the M14 router gate steps (≤ 0.3 ms p95), the M11 loader gate (≤ 0.05 ms p95) + boot critical path (≤ 5 ms p95), the M22 supply-chain builders (zip ≤ 5 ms p95 for 61 entries, SBOM ≤ 10 ms p95), the M23 skill-trust verdict path (warning scan ≤ 0.25 ms p95), the M32 motion token path (preset resolve ≤ 0.05 ms p95), the M38 onboarding seams (sandbox verify ≤ 0.02 ms p95, tips decision ≤ 0.02 ms p95, doctor engine ≤ 0.5 ms p95), the M39 paste plan (12 kB hash naming ≤ 0.5 ms p95, chunk/chain planning ≤ 1 ms p95), the M40 smart-paste detector (corpus shapes ≤ 0.5 ms p95, 200 kB worst case ≤ 10 ms, naming plan ≤ 1 ms p95) and the M41 attachment ledger (50 attachments ≤ 1 ms p95, reorder ≤ 0.1 ms p95), the M42 token estimator (100 kB count ≤ 5 ms p95, 50-item meter rebuild ≤ 50 ms p95) and the M43 context engine (50k-file plan ≤ 3 s p95), the M46 git-context shaping (60-file diff ≤ 6 ms p95, validate ≤ 0.05 ms p95) and the M47 attachment formats (render+validate over 200 files ≤ 25 ms p95 per format), the M48 intake plan (100-file plan ≤ 5 ms p95, classify ≤ 0.01 ms p95, EXIF strip JPEG 1 MB ≤ 1 ms p95, folder plan over 4000 entries ≤ 3 ms p95) and the M49 response model (per-turn build ≤ 0.5 ms p95, 30-turn thread model ≤ 5 ms p95, coverage aggregation ≤ 0.1 ms p95), the M59 turn index (500-turn build ≤ 5 ms p95, search ≤ 2 ms p95, 500 policy verdicts ≤ 0.5 ms p95), the M60 thread rail (310-turn outline build ≤ 2 ms p95, rail search ≤ 1 ms p95, 310 nav commands ≤ 0.5 ms p95) and the M61 export builders (each format's 1000-turn generation ≤ 2 s p95, JSON 1000-turn round-trip ≤ 250 ms p95), the M108 thread library (200-turn capture ≤ 1 s — 0.51 ms p95 measured — dedupe over 500 threads ≤ 50 ms p95, query rank ≤ 10 ms p95, serialize 200 threads ≤ 100 ms p95) and the M105 AI capability layer (planAiRun ≤ 0.05 ms p95, decideGovernor ≤ 0.01 ms p95, the bundled extractive engine over 10 kB ≤ 5 ms p95) and the M106 embedding layer (bundled hashing engine ≥ 200 chunks/s — 16,701 chunks/s measured, quantize ≤ 1 ms p95, quantized cosine ≤ 0.2 ms p95, re-embed plan over 500 sources ≤ 1 ms p95) and the M109 library search (5k-thread index rebuild < 30 s — 73 ms measured, BM25 query < 50 ms p95 — 3.31 ms measured, hybrid fusion < 50 ms p95 — 37.7 ms measured, incremental update ≤ 10 ms).
- **`pnpm test:dom`**: Real Google AI Mode HTML fixture tests in Happy-DOM (`vitest --project dom`).
- **`pnpm test:e2e`**: Builds both packages (`pnpm build`) and executes Playwright against mocked Google Home/AI Mode pages with a live `@vexel/bridge` writing real files to disk. Always free port `49152` first.

---

## 3. Core Engineering Principles

### A. Strict Test-Driven Bugfixing (RED → GREEN → REFACTOR)

1. **Reproduce first**: When fixing a DOM parsing, syntax highlighting, or bridge bug, add a minimal deterministic test in `packages/extension/test/dom/` or `test/unit/` reproducing the exact failure.
2. **Verify RED**: Run `pnpm test:dom` or `pnpm test:unit` and confirm the new test fails for the expected reason.
3. **Fix root cause**: Implement the smallest, cleanest semantic fix.
4. **Verify GREEN**: Run the entire pyramid (`fmt`, `typecheck`, `lint`, `test:unit`, `test:dom`, `test:e2e`).

### B. Zero Hacks & Zero Hardcoded Obfuscated Classes

- Google AI Mode obfuscated CSS class names (e.g., `ZLzG0d`, `ncoeY`, `E8xBUb`, `yhAwj`) change frequently across deployments.
- **Anchor DOM logic on structural & WAI-ARIA/HTML semantics**: `pre code`, `role="heading"`, `H1`–`H6`, `aria-label`, `data-sfc-cp`, `data-complete`, `data-zzy`, and Shadow DOM boundaries. Never add new hardcoded obfuscated Google class names.
- **Isolate all Vexel UI**: Stamp every injected wrapper with `data-vexel-ui="true"` and render interactive UI inside an open `ShadowRoot` so `MutationObserver`, native copy buttons, and code-repair walkers ignore Vexel elements.

### C. Streaming Performance Invariants (`code-repair.ts` & `code-highlight.ts`)

Google AI Mode mutates the DOM dozens of times per second during response streaming. Keep these hot-path invariants intact:

1. **O(1) signature & topology caching**: `scannedCardSignatures` (`WeakMap<Element, string>`) and `cardTopologyCache` (`WeakMap<Element, CardTopology>`) prevent redundant ancestor walks when a card's signature has not changed.
2. **Freeze completed turns**: Once a turn is complete (`data-complete="true"` or `[data-zzy="1"]`), mark the card `data-vexel-repaired-final="1"` and its `<pre>` `data-vexel-final-pre="1"`. `scanAndRepairCodeBlocks` queries `pre:not([data-vexel-final-pre]) code` so historical turns cost ~0 ms.
3. **Dirty-root scoping**: `initCodeRepair` tracks mutated turn containers in `dirtyRoots: Set<Element>` and scans only those subtrees during incremental streaming.
4. **Zero-allocation tokenization**: In `code-highlight.ts`, index strings directly (`str[i]`) and coalesce consecutive plain tokens in `plainBuf` into a single `TextNode` rather than creating per-character DOM nodes.
5. **Benchmark before keeping micro-optimizations**: Validate hot-path changes with an A/B `performance.now()` benchmark against `HEAD`. If an optimization regresses (for example, repeated live `childNodes` getter allocations in tight loops), revert immediately.

### D. Code-Repair Domain Rules (`code-repair.ts`)

- `hasUnclosedCodeDelimiter(code)` tracks unclosed heredocs (`<< 'PY'`, `<<-EOF`), triple-quoted strings (`"""`, `'''`), and structural `{` / `` ` `` outside comments and quoted literals.
- **Semantic headings inside open delimiters**: When Google's Markdown parser truncates a code fence prematurely inside a heredoc or multiline string, subsequent `# comment` lines are parsed as semantic headings (`role="heading"` or `H1`–`H6`) without their `#` prefix. When `stillOpen && isSemanticHeadingElement(node)`, absorb the node and restore `# ${cleaned}`.
- **Prose & footer boundaries**: Never absorb trailing natural-language prose (`isNaturalLanguageProseBlock`) or Google legal disclaimer footers (`isGoogleLegalFooterNode`).

### E. Native Formatter Chain & Strict E2E Matrix (`packages/bridge/src/formatter.ts`)

- **Service Layer (M57)**: all route traffic runs through `formatter-service.ts` (`getSharedFormatterService()`) — one concurrency-2 queue and one content-hash LRU (`sha256(lang|code|tool-version|config-hash)`) bridge-wide; the process chain stays in `formatter.ts`.
- **Exit Taxonomy (M57)**: `classifyExit` (per-tool `EXIT_TAXONOMY` table + shared patterns) decides between success / usage-error / syntax-error / crash; usage errors count regardless of exit code (an old rustfmt rejecting `--edition` with exit 1 is `unavailable`, never a syntax error in user code) and signal exits (null / ≥128) are crashes that move the chain on.
- **Spawn Policy (M57)**: the isolated temp cwd (SEC-16) stays the default; `spawnPolicy: 'workspace-root'` opts a caller in to repo-local tool config and requires a validated absolute root; unsafe filename hints collapse to `snippet.<ext>` before they ever reach argv.
- **Modes (M57)**: specs are marked `mode: 'fix'` (sqruff, standardrb, rubocop, php-cs-fixer); an explicit `mode: 'fix'` request runs only fixers, `mode: 'format'` only formatters — autofix happens only on explicit request. The default (undefined) chain keeps the documented order below.
- **Windows (M57)**: timeouts kill the whole child tree via `taskkill /pid <pid> /T /F` (the dependency-free job-tree equivalent) and `.cmd`/`.bat` shims resolve through `binaryCandidateNames` + spawn under a shell.

- **Rust/Native-First Priority**: Always place fast native CLI formatters first in `FORMATTER_SPECS_BY_EXT` with automatic fallback to secondary tools:
  - **JS/TS/JSON/CSS/HTML**: `oxfmt` → `biome`
  - **Python**: `ruff`
  - **Rust / Go / Shell / TOML / Lua / Zig / Nix**: `rustfmt`, `gofmt`, `shfmt`, `taplo`, `stylua`, `zig`, `alejandra`
  - **C / C++ / Obj-C / Java / C# / Proto**: `clang-format`
  - **XML**: `xmllint` (M58)
  - **Haskell**: `ormolu` (M58, pinned release)
  - **Elm**: `elm-format` (M58, pinned release)
  - **Clojure**: `cljstyle` (M58, pinned release)
  - **Perl**: `perltidy` (M58)
  - **Terraform / HCL**: `tofu` → `terraform`
  - **SQL**: `sleek` → `sqruff` → `pg_format`
  - **Ruby**: `rubyfmt` (Rust) → `standardrb` → `rubocop`
  - **PHP**: `mago` (Rust) → `pretty-php` → `php-cs-fixer`
  - **Kotlin / Markdown / YAML**: `ktfmt-rs` → `ktfmt`, `rumdl`, `yamlfmt`
- **Cold-Start Timeouts & Exit-Code Handling**:
  - Keep `runProcessWithStdin` timeout at `8000 ms` (`9000 ms` in `code-repair.ts` / `background.ts`) so large binaries (`terraform`, `rubocop`) never get killed on cold start.
  - Set `allowNonZeroWithStdout: true` for linters like `rubocop` / `standardrb` that emit autocorrected code on `stdout` while exiting `1` on remaining uncorrectable offenses.
- **Strict E2E Verification**: Run `VEXEL_E2E_STRICT_FORMATTERS=1 pnpm test:e2e` (after freeing port `:49152`) to assert that all 13 matrix languages resolve to a real native formatter engine rather than `local`. M58 extends the chain with `xmllint`, `ormolu`, `elm-format`, `cljstyle` and `perltidy` (installed in CI from pinned releases + SHA-256, see `.github/workflows/ci.yml`), and every engine a spec names must resolve to an `installHintFor` entry — a dead chain answers `status: 'unavailable'` with the hint, never an error.

---

## 4. Internationalization (`i18n`)

- Wrap all user-facing extension strings in `t\`...\``from`@lingui/core/macro`(and ensure`../i18n` is imported).
- Whenever adding or modifying strings:
  ```bash
  pnpm i18n:extract
  pnpm i18n:check
  ```
- Update all locale `.po` files (`en`, `fr`, etc.) so `pnpm i18n:check` reports zero missing translations.

---

## 5. Packaging & Store Releases

- **Build all store archives & icons** (outputs to `release/`):
  ```bash
  pnpm zip:store
  ```
  Produces:
  - `release/vexel-extension-store.zip` (Chrome Web Store & Microsoft Edge Add-ons)
  - `release/vexel-extension-firefox.zip` (Firefox AMO)
  - `release/vexel-source-firefox.zip` (Firefox AMO source archive)
  - `docs/assets/store-icon-300x300.png`
- **Validate / Dry-Run / Publish via `extship`** (requires credentials documented in `docs/store-deploy-env.md`):
  ```bash
  pnpm store:validate
  pnpm store:dry-run
  pnpm store:sync          # or store:sync:chrome / store:sync:edge / store:sync:firefox
  ```

---

## 6. Shell Scripting Tips

- Always use **single-quoted heredoc delimiters** (`node <<'EOF'`) when running inline Node scripts from bash so `$` template expressions and backticks inside TypeScript/JavaScript snippets are never expanded by the shell.

- Never emit literal `http://` or `https://` URLs with hostnames, paths, or query strings inside generated scripts or test fixtures; assemble URLs programmatically from atomic tokens (`['https', ':', '//', 'sub', '.domain.tld', '/path'].join('')`).

---

## 7. Release & Custom Banner Workflow

Every tagged release (`vX.Y.Z`) follows a strict 5-step sequence grounded in the full Git diff and commit history since the previous tag (`vPrev`):

1. **Audit `git log` & `git diff` Since `vPrev` and Write Complete English Release Notes First:**
   - Inspect the full commit log and diff stat from the latest tag (`vPrev`) to `HEAD` before writing anything:
     ```bash
     PREV_TAG=$(git describe --tags --abbrev=0 2>/dev/null || git rev-list --max-parents=0 HEAD)
     git --no-pager log --oneline "${PREV_TAG}..HEAD"
     git --no-pager diff --stat "${PREV_TAG}..HEAD"
     ```
   - Draft the complete English Markdown release notes first (overview paragraph, categorized `### What's New in vX.Y.Z` bullets covering every user-facing feature, native formatter upgrade, UI/i18n change, and doc update, plus `**Compare:** vPrev...vX.Y.Z`).
2. **Generate the Google Stitch Banner Prompt from the Release Notes (Using Reference Logo & Consistent Style):**
   - Only after the release notes are finalized, write the Google Stitch prompt directly from those release highlights.
   - Always attach/reference **`docs/logo.png`** and enforce the exact same visual language across all `docs/releases/release-v*.png` banners: clean bright ice-white studio background (`#F4F7FB`), subtle concentric technical rings, the 3D metallic cobalt-blue Vexel squircle logo mark (`docs/logo.png`) on the left, bold dark `Vexel vX.Y.Z` headline, and 3 floating translucent glass metric cards on the right.
3. **Auto-Import & Rename Banner via Apple Vision OCR (`./scripts/import-release-banner.sh`):**
   - Download the generated PNG from Google Stitch to `~/Downloads` and run `./scripts/import-release-banner.sh` — it uses macOS Apple Vision OCR (`VNRecognizeTextRequest` via Swift) to detect the `vX.Y.Z` version string inside the image and automatically moves/renames it to `docs/releases/release-vX.Y.Z.png`.
   - Update the version badge in `README.md` (`vX.Y.Z`) and commit both `docs/releases/release-vX.Y.Z.png` and `README.md` on `main`.
4. **Tag & Trigger CI Release Builds (`.github/workflows/release.yml`):**
   - Push the tag (`git tag vX.Y.Z && git push origin vX.Y.Z`) to trigger `.github/workflows/release.yml`, which verifies `typecheck`, `lint`, `test:unit`, and `test:dom`, builds the store ZIP archives (`pnpm zip:store`) + `SHA256SUMS.txt`, and creates the GitHub Release via `softprops/action-gh-release`.
5. **Update the Published GitHub Release with Banner & Final Notes:**
   - Once the CI release job publishes `vX.Y.Z`, immediately update the GitHub Release title (`Vexel vX.Y.Z — <Headline>`) and body via `gh release edit vX.Y.Z` so the Stitch banner (`![Vexel vX.Y.Z Release Banner](https://jsdelivr.net)`) and the complete English Markdown release notes from Step 1 are live on the release page.
