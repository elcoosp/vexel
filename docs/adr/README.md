# Architecture Decision Records

| ADR                               | Title                                                            | Status   |
| --------------------------------- | ---------------------------------------------------------------- | -------- |
| [0001](0001-repair-invariants.md) | Code-Repair Invariants, Conflict Resolution & Bailout Guarantees | Accepted |
| [0002](0002-core-package.md) | `@vexel/core` — one pure-TypeScript home for shared logic | Accepted |
| [0003](0003-typed-rpc-protocol.md) | Typed RPC protocol v1 and wire compatibility | Accepted |
| [0013](0013-privacy-inventory-and-encrypted-thread-cache.md) | Privacy inventory as generated docs and the encrypted answer cache | Accepted |
| [0014](0014-extension-origin-fs-host.md) | Extension-origin filesystem host (fs-host) over typed RPC | Accepted |
| [0015](0015-supply-chain-reproducibility.md) | Supply-chain reproducibility: deterministic archives, SBOM and fail-closed gates | Accepted |
| [0016](0016-skills-trust-model.md) | Skills trust model: pinned, receipted, quarantined installs | Accepted |
| [0017](0017-property-fuzz-mutation-programme.md) | Property, fuzz and mutation testing programme (M26) | Accepted |
| [0018](0018-shadow-dom-primitives-and-position-engine.md) | Framework-free Shadow-DOM primitives and a self-owned position engine (M30) | Accepted |
| [0019](0019-palette-headless-machine.md) | Palette as a headless state machine (M34) | Accepted |
| [0020](0020-fuzzy-search-engine.md) | Fuzzy search engine with frecency (M36) | Accepted |
| [0021](0021-keymap-registry.md) | Central keymap registry (M37) | Accepted |
| [0022](0022-paste-pipeline-v2.md) | Paste pipeline v2: adapter-targeted, verified, never-lose (M39) | Accepted |
| [0023](0023-smart-paste-detection-naming.md) | Smart paste: detection-first naming with an honest .txt fallback (M40) | Accepted |
| [0024](0024-attachment-manager-ledger.md) | Attachment manager: adapter-backed ledger, one truth for the composer (M41) | Accepted |
| [0025](0025-context-engine-contract.md) | Context engine v1 contract (M42/M43) | Accepted |
| [0026](0026-repo-map-outlines.md) | Repo map: tree-sitter outlines behind a pure extraction seam (M44) | Accepted |
| [0027](0027-context-pack-schema.md) | Context pack schema v1: rules only, snapshot for freshness (M45) | Accepted |
| [0028](0028-git-context-modes.md) | Git context modes: one pure builder behind the five selectors (M46) | Accepted |
| [0029](0029-context-attachment-formats.md) | Context attachment formats: collision-safe markdown default, three formats, one marker spec (M47) | Accepted |
| [0030](0030-response-model.md) | Response model: payload-first with heuristic fallback (M49) | Accepted |
| [0031](0031-highlight-worker-grammars.md) | Highlighting v2: registry grammars in a Worker, virtualized long blocks (M52) | Accepted |
| [0032](0032-apply-plan.md) | Save and Apply v2: ranked inference, three-way merge, patch handling (M54, M55) | Accepted |
| [0033](0033-companion-native-messaging.md) | Companion transport: Native Messaging first, loopback HTTP+HMAC fallback (M65) | Accepted |
| [0036](0036-local-embeddings.md) | Local embeddings: bundled hashing engine, one sealed vector envelope, store-derived re-embed progress (M106) | Accepted |
| [0037](0037-library-search.md) | Library search: runtime inverted index, reciprocal-rank fusion, the honest semantic tier (M109) | Accepted |
| [0038](0038-thread-autolabel.md) | Thread auto-labels: heuristic-first engine, provenance in the sealed schema, idle-scheduled batches (M110) | Accepted |
| [0039](0039-prompt-rewrite-assist.md) | Prompt rewrite assist: a verbatim-guarded two-engine seam behind one explicit accept (M113) | Accepted |
| [0040](0040-prompt-lint.md) | Prompt lint: a four-rule pre-send decision table with a fail-open interception seam (M114) | Accepted |
| [0041](0041-pii-redaction.md) | PII detection: published-structure rules, an injected NER, and a thread-stable reversible placeholder map (M115) | Accepted |
| [0042](0042-pii-restore.md) | PII restore-in-answers: one shared thread map, a sealed ledger, and a host-safe overlay (M116) | Accepted |
| [0043](0043-citations-panel.md) | Citations panel: extraction stays pure, fetching rides one on-demand internal channel (M121) | Accepted |
| [0044](0044-compare-answers.md) | Compare answers: normalized-paragraph alignment over one bounded LCS, sides from the M60/M108 seams, zero new transport (M122) | Accepted |
| [0045](0045-branch-tree.md) | Branch tree: derived from library captures, metadata rides the M108 fields, one background route (M123) | Accepted |
| [0046](0046-context-budget.md) | Context budget: a labeled estimate over the M42 estimator, no storage, one assumed-window knob (M124) | Accepted |
| [0047](0047-snippet-library.md) | Snippet library: one sealed envelope, `/snippet` rides the skills rows, all-or-nothing variables (M127) | Accepted |
| [0048](0048-web-clipper.md) | Web clipper: command-only gesture, one pure seam, the M18 policy at attach (M129) | Accepted |
| [0049](0049-image-intake-ocr.md) | Image intake OCR: a bundled deterministic engine, the WASM tier stays maintainer-gated, position-aware template matching (M130) | Accepted |
| [0050](0050-voice-dictation-engine-seam.md) | Voice dictation: the engine seam with the local-first two-layer cloud gate (M131) | Accepted |
| [0051](0051-diagram-renderer-seam.md) | Diagram rendering: a sanitized SVG renderer seam, PlantUML rides the companion tier (M135) | Accepted |
| [0052](0052-structured-content-rendering.md) | Structured content rendering without bundle-busting dependencies (M136) | Accepted |
| [0053](0053-devtools-capture.md) | DevTools capture: an unconditional redaction seam over feature-detected devtools APIs (M170) | Accepted |
| [0054](0054-error-capture.md) | Local error log: sanitize at capture, seal at rest, share by hand (M171) | Accepted |
| [0055](0055-multi-adapter-registry.md) | The multi-adapter registry: one host table, id-widened contract, site-owned selectors (M156, M157) | Accepted |
| [0056](0056-lazy-adapter-dispatch.md) | Lazy-chunk dispatch for new site adapters: the M11 budget edge (M158, M159) | Accepted |
| [0057](0057-drift-patch-channel.md) | DOM drift defense: the signed declarative selector hot-patch channel (M188) | Accepted |
| [0058](0058-docs-platform-v2.md) | Docs platform v2: the site built from the live registries, docs-match-code (M175) | Accepted |
| [0059](0059-data-portability-format.md) | Data portability: the open-format archive and the migration matrix (M197) | Accepted |
| [0060](0060-support-tooling.md) | Support tooling: the repro bundle format and the triage seam (M193) | Accepted |
| [0061](0061-community-governance.md) | Community governance: the RFC lifecycle as data, the ladder as a decision table (M192) | Accepted |
| [0062](0062-maintenance-plan.md) | The maintenance plan: relative support windows, a real-only deprecation registry, and a tested rotation (M196) | Accepted |
| [0063](0063-firefox-parity.md) | Firefox parity: one-source manifest derivation and a code-enforced gap matrix (M151) | Accepted |
| [0064](0064-safari-port.md) | Safari port: one derived store target, MDN-pinned facts, maintainer-gated App Store surface (M152) | Accepted |
| [0065](0065-chromium-family-install-channels.md) | Chromium family: shipped-artifact install channels, not derivation targets (M153) | Accepted |
| [0069](0069-command-output-attach.md) | Command output attach: compose, don't forward | Accepted |
| [0070](0070-test-failure-parsers.md) | Test-runner parsers: one schema, shape-routed readers | Accepted |
| [0071](0071-log-tails.md) | Log tails: redact structurally, window honestly (M80) | Accepted |
| [0072](0072-checkpoints.md) | Checkpoints: a real shadow git, never the user's (M81) | Accepted |
| [0073](0073-patch-pipeline.md) | Patch pipeline v2: journaled exact-byte revert, not reverse-patching (M82) | Accepted |
| [0074](0074-review-changes.md) | Review changes: the companion owns the diff, only confidence-1 reverts (M83) | Accepted |
| [0075](0075-companion-update-channel.md) | Companion auto-update: signed manifests, two-stage verify, automatic rollback (M69) | Accepted |
| [0076](0076-git-workflow.md) | Git workflow: plan the argv, run the hooks, never push (M84) | Accepted |
| [0077](0077-task-capture.md) | Task capture: checkbox detection, the file is the truth, no token in the extension (M85) | Accepted |
| [0078](0078-keychain.md) | OS keychain: references only, the value crosses once, the ledger never lies (M86) | Accepted |
| [0079](0079-prompt-template-format.md) | Prompt templates: a logic-light DSL, values never re-parsed, every expansion budgeted (M87) | Accepted |
| [0080](0080-skills-v2-spec.md) | Skills v2: compatibility-first loading, namespaced extensions, a validator not a gate (M88) | Accepted |
| [0083](0083-skill-suggestions.md) | Skill suggestions: one rule grammar, conservative scoring, usage promotes but never manufactures (M91) | Accepted |
| [0084](0084-project-instructions.md) | Project instructions: read-only ingestion, scope precedence over ecosystem equality, opt-in trust (M92) | Accepted |
| [0085](0085-automation-guardrails.md) | Automation guardrails: one gesture-and-rate gate, one global kill switch, a recorded per-site ToS review (M96) | Accepted |
| [0086](0086-companion-mcp-client.md) | Companion MCP client: the wire grammar in core, one manager in the companion, the M74 grant gate on every power flow (M97) | Accepted |
| [0087](0087-mcp-user-invocation.md) M98 MCP tools as user-invoked context: pure planners, the provenance header format, and the bounded caller-driven retry (M98) | M98 MCP tools as user-invoked context: pure planners, the provenance header format, and the bounded caller-driven retry | Accepted |
| [0088](0088-vexel-mcp-server.md) | Vexel as an MCP server: stdio-first, the read-only floor, and dispatch through the real service host (M99) | Accepted |
| [0089](0089-live-context.md) | M100 live context: the daemon-scoped registry, the byte-exact delta format, and the ignore-first detection | Accepted |
| [0090](0090-semantic-workspace-search.md) | M107 semantic workspace search: one hybrid engine, chunk-level vectors in the workspace index, a bounded bridge cache | Accepted |
| [0091](0091-memory-notes.md) | M111 memory notes: one sealed curated store, store-derived preamble, approval-gated suggestions | Accepted |
| [0092](0092-context-optimizer.md) | M112 context optimizer: one deterministic rank-then-ladder pack, pinned-never-dropped reconciled honestly, a per-change explanation | Accepted |
| [0093](0093-answer-grounding.md) | M117 answer grounding: flag only on definitive misses, resolve through the M71 index and root manifests, annotate non-blocking | Accepted |
| [0094](0094-verify-block.md) | M118 verify action: plan in the core, spawn in the temp root, the workspace stays the spawn's blind spot | Accepted |
| [0095](0095-package-sanity.md) | M119 package sanity: the engine never fetches, offline is the default posture, the opt-in buys registry facts | Accepted |
| [0100](0100-notebook-mode.md) | Notebook mode: worker isolation first, honest runtime seams, in-memory sessions (M133) | Accepted |
| [0101](0101-data-intake.md) | Data intake: text readers in-repo, Parquet behind a seam, safe-by-default summaries (M134) | Accepted |
| [0110](0110-deep-links-review-gate.md) | Deep links: one scheme, existing validators, auth before schema, and a fingerprint-gated confirm (M147) | Accepted |
| [0111](0111-team-skill-repos.md) | Team skill repositories: staged sync, documented precedence, M23-shared installs | Accepted |
| [0112](0112-managed-policy-templates.md) | Managed policy: one curated vocabulary, four deterministic projections, an M74-shared lock | Accepted |
| [0113](0113-companion-distribution.md) | Companion distribution: one target table, deterministic channel projections, maintainer-gated signing CI | Accepted |
| [0114](0114-offline-licensing.md) | Offline licensing: an empty paid vocabulary, device-local seats, no phone-home (M150) | Accepted |
| [0115](0115-editor-integrations.md) | Editor integrations: one companion protocol, thin clients, an ack-gated apply round trip (M163, M164) | Accepted |
| [0116](0116-terminal-editor-clients.md) | Terminal editor clients: the CLI is the protocol, the flows are the contract (M165) | Accepted |
| [0117](0117-github-context.md) | GitHub context: the page is the API, privacy fails closed (M166) | Accepted |
| [0118](0118-forge-context-providers.md) | Forge context providers: one interface, three forges, visibility fails closed (M167) | Accepted |
| [0119](0119-issue-tracker-plugins.md) | Issue tracker providers: the plugin API is the proof, the keychain is the token holder (M168) | Accepted |
| [0120](0120-docs-providers.md) | Docs providers: the budgeted attach is the contract, revocation purges the cache (M169) | Accepted |
| [0121](0121-aggregate-metrics.md) | Aggregate metrics: thresholds over noise, the user-triggered send, the human stays the gate (M172) | Accepted |
| [0122](0122-worker-pool.md) | The shared worker pool: one warm worker per executor, the pool owns lifecycle and audit (M179) | Accepted |
| [0123](0123-stream-stability.md) | Streaming stability: measured reservations, frame-coalesced render-ahead, one compensation write (M180) | Accepted |
| [0124](0124-motion-language.md) | The motion language: the spec as data, the audit as code, one spring retune (M181) | Accepted |
| [0125](0125-design-language-v2.md) | Design language v2: one icon catalog, state figures from the same vocabulary, the copy lint as review tooling (M182) | Accepted |
| [0126](0126-ia-registry.md) | The information architecture: one registry, disclosure tiers, the redirect-aware deep link (M183) | Accepted |
| [0127](0127-bounty-program.md) | The bug-bounty program: GitHub private reporting as the intake, the threat-model severity table as the SLA source (M189) | Accepted |
| [0128](0128-privacy-review-method.md) | The privacy review method: the shipped manifest and the M20 renderer as ground truth, justification entries as data, the summary rendered deterministic (M190) | Accepted |


## How to add an ADR

1. Copy `0000-template.md` (or the latest accepted ADR) to `00NN-short-title.md`.
2. Fill in Context, Decision, Consequences.
3. Link it from this index.
4. Reference the audit table in `docs/audits/repair-audit.md` for the bug classes
   the ADR addresses.
