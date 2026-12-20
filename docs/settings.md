# Vexel settings reference

Generated from `packages/extension/src/settings/schema.ts` — do not edit by hand.
Every user-tunable constant has a setting, a default and a doc line (M4.md).

| Path | Type | Default | Description | Since | Stability |
|---|---|---|---|---|---|
## general

| `general.language` | enum: auto \| en \| fr \| es \| de \| pt-BR \| ja \| zh-CN \| zh-TW \| ko \| it \| ru \| tr \| nl \| pl \| id \| vi \| th \| ar \| he \| hi \| uk \| sv \| cs \| pt-PT | `"auto"` | UI language: Auto follows the browser, or pin one of the Vexel locales. | 0.4.0 | stable |
| `general.theme` | enum: system \| light \| dark \| high-contrast | `"system"` | UI theme: system follows the host page and OS, or force light, dark or high-contrast (M29). | 0.4.0 | stable |

## input

| `input.pasteThreshold` | number 500–200000 | `8000` | Pastes longer than this become .txt attachments instead of text (replaces MAX_SAFE_LENGTH). | 0.4.0 | stable |
| `input.smartPasteConfidence` | number 0–100 | `65` | Smart paste (M40): name attachments paste-<kind>-<id>.<ext> only when detection confidence reaches this percent; 0 keeps every attachment .txt. | 0.4.0 | stable |
| `input.triggerCharacters` | string | `"/@"` | Characters that open the palette: first = command trigger, optional second = file trigger. | 0.4.0 | stable |
| `input.triggerMode` | enum: newline-slash \| anywhere \| off | `"newline-slash"` | When triggers fire: newline-slash (BUG-19), anywhere (pre-0.3.1 rule), or off to disable. | 0.4.0 | stable |

## shortcuts

| `shortcuts.scrollLastPrompt` | shortcut | `"Alt+ArrowDown"` | Shortcut that scrolls to your last prompt (BUG-07: never fires while typing). | 0.4.0 | stable |
| `shortcuts.nextPrompt` | shortcut | `"Ctrl+Alt+ArrowDown"` | Shortcut that steps to the next prompt in the thread rail (M60). | 0.4.0 | stable |
| `shortcuts.prevPrompt` | shortcut | `"Ctrl+Alt+ArrowUp"` | Shortcut that steps to the previous prompt in the thread rail (M60). | 0.4.0 | stable |
| `shortcuts.nextCodeBlock` | shortcut | `"Ctrl+Alt+ArrowRight"` | Shortcut that steps to the next code block in the thread rail (M60). | 0.4.0 | stable |
| `shortcuts.prevCodeBlock` | shortcut | `"Ctrl+Alt+ArrowLeft"` | Shortcut that steps to the previous code block in the thread rail (M60). | 0.4.0 | stable |
| `shortcuts.notifyHistory` | shortcut | `"Alt+N"` | Shortcut that opens the notification history drawer. | 0.4.0 | stable |
| `shortcuts.cheatSheet` | shortcut | `"Alt+/"` | Shortcut that opens the keyboard shortcut cheat sheet. | 0.4.0 | stable |
| `shortcuts.copyTurn` | shortcut | `"Alt+Shift+C"` | Shortcut that copies the current turn as clean Markdown (M62). | 0.4.0 | stable |
| `shortcuts.copyContext` | shortcut | `"Alt+Shift+X"` | Shortcut that copies the current turn as a prompt-ready context block (M62). | 0.4.0 | stable |
| `shortcuts.historyOpen` | shortcut | `"Alt+Shift+H"` | Shortcut that opens the prompt history panel (M94). | 0.4.0 | stable |
| `shortcuts.libraryOpen` | shortcut | `"Alt+Shift+L"` | Shortcut that opens the thread library panel (M108). | 0.4.0 | stable |
| `shortcuts.rewriteOpen` | shortcut | `"Alt+Shift+R"` | Shortcut that opens the prompt rewrite assist card (M113). | 0.4.0 | experimental |
| `shortcuts.voiceDictate` | shortcut | `"Alt+Shift+D"` | Shortcut that starts or stops voice dictation (M131). | 0.4.0 | experimental |
| `shortcuts.readAloud` | shortcut | `"Alt+Shift+A"` | Shortcut that opens the read aloud card (M132). | 0.4.0 | experimental |

## context

| `context.honorIgnore` | boolean | `true` | Respect .gitignore and ignore rules when packing workspace context (M43). | 0.4.0 | experimental |
| `context.tokenBudget` | number 1000–500000 | `60000` | Token budget the context packer aims for when assembling @file context (M43). | 0.4.0 | experimental |
| `context.warnPercent` | number 1–100 | `80` | Percent of the token budget where the attachment meter starts warning (M42). | 0.4.0 | experimental |
| `context.calibrationPercent` | number 50–200 | `100` | User calibration percent applied to token estimates for the meter (M42). | 0.4.0 | experimental |

## repair

| `repair.enabled` | boolean | `true` | Repair truncated or broken code blocks while answers stream. | 0.4.0 | stable |
| `repair.autoFormat` | boolean | `true` | Run the native formatter on repaired code before rendering it. | 0.4.0 | stable |

## virtualization

| `virtualization.enabled` | boolean | `true` | Prune offscreen turns to keep long threads fast; disabling restores pruned turns live. | 0.4.0 | stable |
| `virtualization.keepRecentTurns` | number 2–50 | `8` | Always keep this many recent turns rendered; older offscreen turns may prune. | 0.4.0 | stable |
| `virtualization.aggressiveness` | enum: conservative \| balanced \| aggressive | `"balanced"` | DOM detach threshold for very long threads: conservative detaches from 600 turns, balanced from 300 (M59 last resort), aggressive from 120. | 0.4.0 | stable |

## history

| `history.enabled` | boolean | `false` | Store the prompts you send on this device, encrypted at rest, so they can be searched, re-run and converted to skills (M94: opt-in, default off). | 0.4.0 | stable |
| `history.retentionDays` | number 1–365 | `30` | Days a prompt that is not a favorite stays in the local history before expiry (M94 retention). | 0.4.0 | stable |
| `history.maxEntries` | number 50–1000 | `500` | Maximum stored prompts; favorites are kept first when the cap applies (M94). | 0.4.0 | stable |

## library

| `library.enabled` | boolean | `false` | Keep a local, encrypted library of the conversations you capture — searchable, taggable, importable and exportable (M108: opt-in, default off). | 0.4.0 | stable |
| `library.autoCapture` | boolean | `false` | Also capture a thread automatically when a response completes (M108; needs the library enabled). | 0.4.0 | stable |
| `library.autoLabel` | boolean | `false` | Generate titles, summaries and tags for captured threads on this device — the built-in model or the local heuristic engine, never the network (M110: opt-in, default off; needs the library enabled; your own edits are never overwritten). | 0.4.0 | experimental |
| `library.maxThreads` | number 50–500 | `200` | Maximum stored threads; pinned threads are kept first when the cap applies (M108 retention). | 0.4.0 | stable |

## ai

| `ai.enabled` | boolean | `false` | Run AI tasks on this device through the built-in browser model or the bundled local engine (M105: opt-in, default off; nothing ever leaves the device). | 0.4.0 | experimental |
| `ai.allowFallbackEngine` | boolean | `true` | Let the bundled local extractive engine serve the summarize task when no built-in model is available (M105 fallback). | 0.4.0 | experimental |
| `ai.idleUnloadSeconds` | number 30–600 | `120` | Seconds an idle AI engine instance stays loaded before it is unloaded (M105 resource governor). | 0.4.0 | experimental |
| `ai.rewriteAssist` | boolean | `false` | Offer on-device rewrite suggestions for your draft prompt, shown as a diff you explicitly accept or reject (M113: opt-in, default off; code blocks and file references are preserved verbatim; nothing is applied without your accept). | 0.4.0 | experimental |

## embeddings

| `embeddings.enabled` | boolean | `false` | Embed captured library threads locally (int8-quantized vectors, sealed at rest) so library search can rank semantically (M106: opt-in, default off). | 0.4.0 | experimental |

## privacy

| `privacy.threadCacheOptIn` | boolean | `false` | Cache the last prompt+answer per thread on this device (SEC-14: opt-in). | 0.4.0 | stable |
| `privacy.threadCacheTtlDays` | number 1–30 | `7` | Days a cached thread stays on this device before expiry (SEC-14 TTL). | 0.4.0 | stable |

## secrets

| `secrets.scanMode` | enum: off \| warn \| redact \| block | `"warn"` | Secret scan for outbound pastes and exports: off, warn (flag findings), redact (replace with <REDACTED:id>), block (refuse to send). | 0.4.0 | stable |

## lint

| `lint.enabled` | boolean | `true` | Prompt linter before each send: flags missing context, oversized prompts or attachments, secrets and personal data before the draft leaves (M114). Non-blocking by default — a rule only prevents the send when its mode is block. | 0.4.0 | experimental |
| `lint.missingContext` | enum: off \| warn \| block | `"warn"` | The M113 clarity checks rule: off, warn (flag findings), block (prevent the send). | 0.4.0 | experimental |
| `lint.secrets` | enum: off \| warn \| block | `"warn"` | Secrets rule at send time (the M18 scanner): off, warn (flag findings), block (prevent the send). The one-click redact fix replaces findings with <REDACTED:id>. | 0.4.0 | experimental |
| `lint.pii` | enum: off \| warn \| block | `"warn"` | Detects personal data at send time (the M115 detector): off, warn (flag findings), block (prevent the send). The one-click fix replaces findings with stable <KIND_N> placeholders. | 0.4.0 | experimental |
| `lint.oversized` | enum: off \| warn \| block | `"warn"` | Oversized rule: off, warn (flag findings), block (prevent the send). No auto-fix — the finding links the attach-as-file guidance instead of guessing what to cut. | 0.4.0 | experimental |
| `lint.maxPromptChars` | number 1024–131072 | `32768` | Prompt or attachment size above which the oversized rule flags the send (M114). The linter refuses inputs beyond 32768 chars regardless — the latency budget. | 0.4.0 | experimental |

## piiRestore

| `piiRestore.enabled` | boolean | `false` | Restore redacted values in rendered answers (M116): placeholders like <EMAIL_1> are re-substituted locally so the thread stays readable. The value map stays on the device in one sealed (AES-GCM) envelope. | 0.4.0 | experimental |
| `piiRestore.showRawPlaceholders` | boolean | `false` | Show placeholders verbatim — the raw <KIND_N> tokens — instead of the restored values (M116): the visual indicator stays either way. | 0.4.0 | experimental |
| `piiRestore.exportMode` | enum: keep-placeholders \| restore-values | `"keep-placeholders"` | What copy and export carry for redacted content (M116): keep-placeholders sends the redacted form, restore-values re-substitutes the original values. | 0.4.0 | experimental |
| `piiRestore.ttlDays` | number 1–30 | `7` | Days the sealed per-thread placeholder map stays restorable (M116). After the TTL the map is dropped and answers keep their placeholders only. | 0.4.0 | experimental |

## imageIntake

| `imageIntake.ocr` | boolean | `false` | Recognize text in screenshots before attaching (M130): the bundled deterministic engine runs on-device with per-line confidence, blurred regions are excluded, and the result is an editable preview — nothing leaves the device and nothing is stored. Opt-in; the heavier WASM tier stays a maintainer-gated decision. | 0.4.0 | experimental |

## voice

| `voice.enabled` | boolean | `false` | Dictate into the composer (M131). Strictly opt-in — some browser speech engines send audio to the cloud, so nothing records until this is explicitly on. | 0.4.0 | experimental |
| `voice.mode` | enum: toggle \| push-to-talk | `"toggle"` | Dictation activation mode (M131): toggle flips per Alt+Shift+D press (the keyboard-friendly default), push-to-talk records while the card mic button is held. | 0.4.0 | experimental |
| `voice.lang` | enum: auto \| en \| fr \| es \| de \| pt-BR \| ja \| zh-CN \| zh-TW \| ko \| it \| ru \| tr \| nl \| pl \| id \| vi \| th \| ar \| he \| hi \| uk \| sv \| cs \| pt-PT | `"auto"` | Recognition language for dictation (M131): Auto follows the browser locale; an explicit locale maps onto its speech tag. Code-vocabulary hints from your draft bias recognition where the engine supports it. | 0.4.0 | experimental |
| `voice.localOnly` | boolean | `true` | Refuse every cloud speech engine (M131): dictation runs only through engines that can work on-device. Turn off to let the browser engine be considered at all. | 0.4.0 | experimental |
| `voice.cloudAllowed` | boolean | `false` | Disclosure (M131): allowing the browser cloud speech engine means your audio may LEAVE THE DEVICE while dictating. Requires Local only to be off; the dictation card repeats this warning whenever a cloud engine is active. | 0.4.0 | experimental |

## driftPatch

| `driftPatch.enabled` | boolean | `false` | Signed, data-only selector hot-patches (M188): Ed25519-verified against a pinned key; strictly opt-in — off, the bundled selectors always resolve. | 0.4.0 | experimental |
| `driftPatch.feedUrl` | text | `""` | The signed patch feed URL (M188): checked at most every 6 h while the channel is on; empty fetches nothing. | 0.4.0 | experimental |

## audio

| `audio.rate` | number 0.5–2 | `1` | Read aloud speech rate (M132): 0.5 is half speed, 2 is double speed. Persisted per device — the card remembers it. | 0.4.0 | experimental |
| `audio.pauseMs` | number 0–2000 | `400` | Read aloud silence between blocks in milliseconds (M132): 0 reads straight through, 400 gives paragraphs room to breathe. | 0.4.0 | experimental |
| `audio.codeMode` | enum: skip \| summary \| full | `"summary"` | How read aloud treats code blocks (M132): Skip reads a line count only, Summary names the defined symbols and sizes (default), Full reads the code aloud with symbols spoken and indentation summarized — long blocks degrade to the summary form. | 0.4.0 | experimental |
| `audio.localVoicesOnly` | boolean | `false` | Restrict read aloud to on-device voices (M132): cloud voices are filtered out entirely, so spoken text never leaves the device. | 0.4.0 | experimental |
| `audio.voice` | text | `""` | Preferred read aloud voice name (M132): empty picks automatically — on-device voices are preferred over cloud ones. Cloud voices announce themselves in the card. | 0.4.0 | experimental |

## budget

| `budget.assumedContextTokens` | number 8192–10000000 | `128000` | The assumed context window in tokens the budget meter measures against (M124). Raise it to match your model; the meter bands at 50/70/90% of this window and explains the +/-20% calibration uncertainty on every card. | 0.4.0 | experimental |

## features

| `features.paste` | boolean | `true` | Kill switch: intercept oversized pastes and offer them as .txt attachments. | 0.4.0 | stable |
| `features.liveContext` | boolean | `true` | Kill switch: the M100 live-context nudge card — N files changed since attached; attach diffs or refresh. | 0.4.0 | experimental |
| `features.attachments` | boolean | `true` | Kill switch: the attachment manager panel (M41) — list, rename, reorder and remove what is attached to the composer. | 0.4.0 | stable |
| `features.palette` | boolean | `true` | Kill switch: the / skills and @ files command palette and its dock button. | 0.4.0 | stable |
| `features.codeSave` | boolean | `true` | Kill switch: the "Save to file" button and drawer on code blocks. | 0.4.0 | stable |
| `features.export` | boolean | `true` | Kill switch: thread export/copy and the turns navigation rail. | 0.4.0 | stable |
| `features.preview` | boolean | `true` | Kill switch: the instant preview card cached from the last exchange. | 0.4.0 | stable |
| `features.onboarding` | boolean | `true` | Kill switch: the first-run tour overlay on AI Mode conversations. | 0.4.0 | stable |
| `features.recents` | boolean | `true` | Kill switch: the recent-files cache the palette and save drawer share. | 0.4.0 | stable |
| `features.citations` | boolean | `true` | Kill switch: the citations and sources panel (M121) — the thread rail's Sources button collects the answer citations into domain groups with Markdown/BibTeX export; reader view and link checks fetch only on an explicit click with a per-origin permission. | 0.4.0 | experimental |
| `features.compare` | boolean | `true` | Kill switch: the compare-answers panel (M122) — the thread rail's Compare button pairs two answers (this thread's turns or two library threads) with semantic paragraph alignment, per-hunk code diffs, unique-point badges and a Markdown export; local by construction, nothing is stored. | 0.4.0 | experimental |
| `features.branches` | boolean | `true` | Kill switch: the conversation branch tree panel (M123) — the thread rail's Branches button renders the library captures' fork structure as an ARIA tree with jump/favorite/prune/annotate actions; the tree is a pure projection of the library, no extra storage. | 0.4.0 | experimental |
| `features.budget` | boolean | `true` | Kill switch: the context-budget meter (M124) — the thread rail's Budget button plus the per-turn cost bars; the estimate rides the M42 calibrated token counter and every number is shown as a labeled range, never a promise. | 0.4.0 | experimental |
| `features.snippets` | boolean | `true` | Kill switch: the snippet library (M127) — save code blocks and prompt fragments from the code toolbar or the panel, search and insert them via the palette's /snippet rows with {{variable}} expansion; every write is an explicit save, sealed at rest. | 0.4.0 | experimental |
| `features.knowledge` | boolean | `true` | Kill switch: the knowledge sources (M128) — attach local documents (PDF, Markdown, HTML, DOCX, EPUB) into the conversation with section/page provenance via the palette rows; extraction, chunking and embeddings run in the companion/bridge locally, nothing leaves the device. | 0.4.0 | experimental |
| `features.clipper` | boolean | `true` | Kill switch: the web clipper (M129) — the browser "Clip page" command harvests the page or selection as clean Markdown and the AI-Mode preview card edits it before attach; the sensitive-site warning and the outbound secret scan gate every attach. | 0.4.0 | experimental |
| `features.readAloud` | boolean | `true` | Kill switch: the read aloud card (M132) — text-to-speech for answers with code-aware reading and block-wise keyboard controls. | 0.4.0 | experimental |
| `features.diagrams` | boolean | `true` | Kill switch: the diagram viewer (M135) — Mermaid flowcharts and Graphviz digraphs render locally into sanitized, theme-aware SVG with pan/zoom, SVG/PNG export and edit-and-rerender; unsupported kinds degrade honestly (PlantUML rides the companion/WASM tier). | 0.4.0 | experimental |
| `features.structured` | boolean | `true` | Kill switch: the structured content viewer (M136) — math blocks render to safe MathML, Markdown tables gain sticky headers with sort/filter and CSV/Markdown copy, and JSON code blocks gain a bounded searchable tree with copy-path. | 0.4.0 | experimental |
| `features.reading` | boolean | `true` | Kill switch: the reading card (M137) — one-click TL;DR, outline and extraction of TODOs/commands/links from long answers; the summary rides the on-device AI tier with a bundled heuristic fallback and is always labeled generated, outline rows jump over the block anchors, and extracted commands are display only. | 0.4.0 | experimental |
| `features.devtools` | boolean | `true` | Kill switch: the DevTools capture panel (M170) — collect console errors, failed requests with sensitive headers always redacted, long tasks and an opt-in bounded DOM snapshot into a provenance-stamped report, then attach it to the composer; attach sizes are bounded and the outbound secret scan gates the report. | 0.4.0 | experimental |
| `features.errorLog` | boolean | `true` | Kill switch: the local error capture (M171) — window errors and unhandled rejections are sanitized (paths scrubbed, content-shaped fields dropped) and grouped by signature into the sealed error-log store; the viewer shows the sanitized groups and the share action builds a bundle YOU review and submit manually — nothing is ever transmitted automatically. | 0.4.0 | experimental |
| `features.tutorials` | boolean | `true` | Kill switch: the interactive tutorials (M194) — step-by-step walkthroughs verified through the sandbox composer, with progress stored locally (step states only, never prompt or answer content). The panel is user-invoked from the popup. | 0.4.0 | stable |
| `features.tutorials` | boolean | `true` | Kill switch: the interactive tutorials (M194) — step-by-step walkthroughs verified through the sandbox composer, with progress stored locally (step states only, never prompt or answer content). The panel is user-invoked from the popup. | 0.4.0 | stable |
| `features.memoryNotes` | boolean | `true` | M111 kill switch: the memory notes store, editor panel, suggestion approval and the budgeted preamble attach. Default on — the store holds only what the user typed or approved, and nothing attaches that the panel does not render. | 0.4.0 | stable |
| `features.personalization` | boolean | `true` | M138 kill switch: the personalization engine — the preference rule store with evidence counts, the extraction over text you explicitly paste into the panel (never a background scan), the threshold-gated suggestions with the preview-equals-payload adopt, and the application through the M111 memory store (every applied preference is a visible, removable memory note; local-only, one sealed envelope at rest). | 0.4.0 | stable |
| `features.promptTemplates` | boolean | `true` | Kill switch: the prompt template insertion (M87) — templates with variables, conditionals, includes and workspace values resolve through the pure M87 engine (no code execution, hard expansion limits) and insert with the preview-equals-payload guarantee; the workspace values ride the snapshot the surface already holds. | 0.4.0 | experimental |
| `features.githubContext` | boolean | `true` | Kill switch: the GitHub context menu (M166) — Ask AI about PR diffs, issue threads, commits, files and failing Actions logs, attached to your assistant composer (never sent). | 0.4.0 | stable |
| `features.forgeContext` | boolean | `true` | Kill switch: the forge context menu (M167) — the M166 Ask-AI actions generalized to GitLab, Bitbucket and Gitea (diffs, threads, commits, files, failing CI logs), attached to your assistant composer (never sent), tokens riding the keychain by reference. | 0.4.0 | stable |
| `features.skillEditor` | boolean | `true` | Kill switch: the skill authoring surface (M89) — an editor dialog with a schema-aware frontmatter form, Markdown body, variables palette, live preview with sample inputs and the token meter, inline lint through the Skills v2 validator, a test-run that inserts without sending, and a save that refuses invalid drafts unless explicitly overridden. | 0.4.0 | experimental |
| `features.skillSuggest` | boolean | `true` | Kill switch: the context-aware skill suggestion chip (M91) — the installed catalog and your .vexel/rules/*.md auto-rules are scored against the composer draft; the chip explains why a skill surfaced, Insert lands the body through the template-insert seam (never sends), Mute persists locally as ids only, and an auto-attach happens only through a rule explicitly marked auto. | 0.4.0 | experimental |
| `features.projectInstructions` | boolean | `false` | Project instructions ingestion (M92) — discovers AGENTS.md, CLAUDE.md, GEMINI.md and .cursorrules in the workspace (root and nested scopes), applies the documented precedence and dedupe with the conflict display, and warns about imperative exfil patterns before anything attaches. Off by default: untrusted instructions require explicit enable, and the per-thread toggle lives in the panel. | 0.4.0 | experimental |
| `features.sessionModes` | boolean | `true` | Kill switch: the session modes bar (M93) — switchable thread modes defined as skills with mode: true (the built-in Architect/Reviewer/Debugger plus any installed mode skill); the bar composes the scoped instructions with the composer draft under the chosen placement (first message vs each), remembers the mode per thread (ids and counters only), and the export dialog strips the mode text unless you opt in. Nothing is ever auto-sent. | 0.4.0 | experimental |
| `features.workflows` | boolean | `true` | Kill switch: the workflow runner (M95) — multi-step prompt sequences defined as versioned workflow documents with branch-on-user-choice decision points; the runner inserts the next step prompt into the composer for YOU to send (never auto-sends), captures step answers into template variables, persists the run per thread so a reload resumes exactly where you were, and ships a small built-in library. Nothing runs without a human click. | 0.4.0 | experimental |
| `features.contextOptimizer` | boolean | `true` | Kill switch: the context optimizer (M112) — when a planned context bundle lands over the token budget it is repacked by relevance (query, symbols, recency, semantic similarity) through the compression ladder (full → comments stripped → signatures → summary) instead of blind truncation; your explicit selections are pinned and never dropped, the optimized attachment names every change and every excluded path, and the preview shows before/after token counts. | 0.4.0 | experimental |
| `features.answerGrounding` | boolean | `true` | Kill switch: answer grounding checks (M117) — code answers are checked against the workspace index and the declared dependencies; references to files, symbols and imports that definitively do not exist get inline annotations with explanations, confidence labels and nearest-symbol suggestions. Annotations are non-blocking (the answer is never altered or held), unknown answers from a partial index stay silent, and the check runs under 200 ms per block. | 0.4.0 | experimental |
| `features.verifyBlock` | boolean | `true` | Kill switch: the Verify action (M118) — a Verify trigger on supported code blocks typechecks/compiles/lints the snippet in an isolated temp workspace through the companion (real toolchains, workspace-local first then PATH) and answers a badge with expandable diagnostics and a link to apply. The spawn is user-initiated (a click), the real workspace is never touched or written (the snippet lands only in the temp copy, removed after every run), timeouts are enforced, and repeats ride the content-hash cache. | 0.4.0 | experimental |
| `features.packageSanity` | boolean | `true` | Kill switch: package sanity checks (M119) — dependencies suggested in answers are checked against local lockfiles and the built-in heuristics; nonexistent, very-new, typosquat, deprecated and license-blocked packages get inline warnings with the evidence and safer alternatives. Offline by construction: no registry is contacted while this surface runs (the network lookups ride the separate opt-in below). | 0.4.0 | experimental |
| `features.packageSanityNetwork` | boolean | `false` | Optin (default OFF): network registry lookups for package sanity (M119). While off, the checks answer in offline mode — lockfiles and heuristics only, zero registry calls. Turning it on lets the companion contact the package registries for age, downloads, maintainers, deprecation and license data, cached per package with a TTL; the wire response names the mode it answered in. | 0.4.0 | experimental |
| `features.securityLint` | boolean | `true` | Kill switch: the security lint of AI code (M120) — code answers are scanned locally (pure pattern rules for common CWE classes: injection, weak crypto, unsafe deserialization, hardcoded secrets, disabled TLS) and flagged findings carry a severity, an explanation and a fix hint. The scan runs in the page with no cloud and no spawn, well under 300 ms per block; suppressions are per block (keyed by the block content hash) and persisted; the save/apply drawer warns on unsuppressed findings and never blocks. | 0.4.0 | experimental |
| `features.threadCarryover` | boolean | `true` | Kill switch: the thread carry-over (M125) — the budget panel's carry-over action opens a panel that derives a compact, editable state summary (goals, decisions, open questions, key code) from the current thread on device, costs it against your assumed context window, and hands it to a fresh thread: the summary lands in the composer once the new page is ready, the manual copy stays as the fallback, and the fresh thread links back to the old one in the thread library. | 0.4.0 | experimental |
| `features.usageInsights` | boolean | `false` | Optin (default OFF): the local usage insights dashboard (M126). While off, nothing about your actions is recorded. Turning it on keeps counters of which Vexel actions you repeat (apply, export, dashboard opens) on this device only — vocabulary-only feature.action counts in chrome.storage.local, never prompts, answers, paths or file contents. The rail Insights button then opens a dashboard that derives three kinds of cards (repeated manual steps worth recording as skills, skills gone unused for 30+ days, large pending attachments), routes every card to the surface that fixes it, and offers a one-click counter wipe and a JSON self-export. | 0.4.0 | experimental |
| `features.notebook` | boolean | `false` | Optin (default OFF): notebook mode (M133) — run answer code blocks as sandboxed cells. While off, nothing executes and no cell UI appears. Turning it on offers Run/Reset on JS (dedicated Worker, no page DOM handles), Python (Pyodide seam) and shell cells (the companion sandboxed runner under the M77 no-network profile, only with the exec capability grant); every run passes the plan gate first — dependency allowlists (preapproved packages only), timeout and output byte caps, shell chaining refused — and every output lands sanitized (allowlist-cleaned SVG displays, line/byte-capped streams). | 0.4.0 | experimental |

## automation

| `automation.enabled` | boolean | `true` | Kill switch: every automated action Vexel takes on the host site (M96) — the attachment-chip remove today, any composer send path that ever lands. Automation additionally requires a recent trusted user gesture and rides the per-minute send cap (10/min); flipping this off turns ALL of it off immediately. The policy lives in docs/security/automation-policy.md. | 0.4.0 | experimental |

## bridge

| `bridge.pairingStatus` | enum: unpaired \| paired | `"unpaired"` | Mirror of the local bridge pairing state; the token itself never lives here. | 0.4.0 | stable |
| `bridge.workspaceId` | text | `""` | The workspace the palette and popup operate on (M16 picker). Empty follows the daemon default (the first registered workspace); the value is a workspace id from the workspace.list answer, never a path. | 0.4.0 | stable |

## advanced

| `advanced.debugLogging` | boolean | `false` | Verbose developer logging (English only, in-memory, never networked). | 0.4.0 | stable |
| `advanced.powerMode` | boolean | `false` | Power user mode: every options group stays available, the page switches to its dense layout, and the keyboard layer activates (slash focuses search, brackets move between groups, Alt+P toggles it). | 0.4.0 | stable |
