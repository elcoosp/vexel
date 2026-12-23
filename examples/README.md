# Vexel examples

Runnable, dependency-free examples for the shared packages introduced by
ROADMAP M1 (`@vexel/core`) and M2 (`@vexel/protocol`). They run on Node 22.6+
(type stripping is enabled by default on Node 24) with no build step:

```bash
node examples/core-pack.mts
node examples/protocol-rpc.mts
```

- `apply-plan.mts` — the M54 Apply decision table: ranked path inference
  over a code block, disk comparison, the patch-in-place symbol splice, the
  three-way merge against the last Vexel-written version, and the M17
  verdict each plan rides.
- `patch-apply.mts` — the M55 patch engine: parse the three styles, fuzzy
  hunk apply with confidence, per-hunk review, the `.rej` report,
  reverse-apply, and the M17 policy routing.
- `multi-file.mts` — the M56 multi-file seam: detection and grouping of one
  answer's files (inferred paths + headers), the duplicate-target warning,
  the tree skeleton, the atomic batch gate with a crash-injected rollback
  over an in-memory executor, and the zip export matching the inferred tree.
- `mutation-gate.mts` — the M26 mutation-score gate without a CI room: the
  committed score artifacts loaded through the same gate the unit suite
  runs (scores at or above the 75 bar, fresh fingerprints, triaged
  survivors), the doctored-counters drill rejected before the score is
  read, and the stale-artifact drill surfaced — `node examples/mutation-gate.mts`.
- `core-pack.mts` — pack a fixture folder with the same planner the bridge
  `/pack-folder` endpoint and the zero-server FS-Access path use, plus
  collision-safe `fence` and SKILL.md `parseFrontmatter`.
- `protocol-rpc.mts` — define a message with the schema DSL, validate a
  payload, and dispatch it through the typed background router with sender
  verification, exactly as `background.ts` does in the extension.
- `notebook-mode.mts` — the M133 notebook cell engine: the runtime table (js/pyodide/shell), the run-plan gate (exec grants, the M77 no-network profile, the dependency allowlists, timeout caps), the micropip refusal, the capped+sanitized output contract, and the vexel.notebook/v1 session record/reset.
- `data-intake.mts` — the M134 data-intake engine: the ingest gate, the bounded-state streaming summary with schema/stats inference, the PII flags over the M18 scanner (the safe-by-default render that never prints flagged values), the accessible histogram/time-series charts (svg + table fallback), and the redacted composer attach payload.
- `personalization.mts` — the M138 personalization engine without a browser: the (kind, value) rule store with its bounded evidence tally, the deterministic extraction over text the user explicitly offers (the M111 consent model), the noise threshold that never suggests off one stray edit ("Evidence thresholds avoid noise."), the explicit adopt/dismiss lifecycle ("No hidden behavior."), the application THROUGH the M111 memory store (one memory note per applied rule, near-duplicates linking instead of duplicating, a removed note detaching its rule — never a silent resurrection), the preview that equals the payload, and the versioned export + full reset ("Reset and export.").
- `workspace-picker.mts` — the M16 workspace picker without a browser: a real two-workspace bridge server, the `workspace.list` discovery the picker rides, an fs.browse THROUGH the `ws` selector (workspace-relative paths only), the pure decision table the popup and palette render from, and the legacy-`$HOME`-root migration prompt verdict.
- `eval-harness.mts` — the M139 evaluation harness without a browser: the catalog answering "Every AI feature has an eval and a gate." (M110/M115/M117/M120 with their plan-pinned thresholds), the fail-closed golden dataset licensing review, the seeded runner whose repetition check refuses a seed-sensitive eval loudly, the gate failure drill (a failing suite refuses the model upgrade), the human-rating queue for the subjective evals, the release trend ledger with the honest regression list, and the byte-deterministic report `pnpm eval:report` publishes.
- `plugin-runtime.mts` — the M141 sandboxed plugin runtime without a browser: the fail-closed `vexel.plugin-manifest/v1` parser, canonical reviewed-bundle hashing with timing-safe verification, the install prompt, the ONE capability decision table ("A plugin cannot access page DOM, storage or network without grant."), host invocations of declared contributions, the message-budget flood termination, the M75 audit trail per broker verdict, session-grant expiry, and the disable → uninstall walk.
- `plugin-api.mts` — the M142 plugin API v1 without a browser: definePlugin + activate over the contract-test host, the six contribution points, capability-gated calls refused before the grant and audited after it, provider iteration with cancellation, the N / N-1 versioning policy, and the telemetry-free usage counters.
- `plugin-kit.mts` — the M143 plugin dev kit without a browser: the scaffold → install → enable → invoke flow through the REAL runtime (TypeScript template, CI config, least-privilege-by-default manifest), the dev session (per-session flag, banner, zero auto-grants) with live reload that keeps the previous session on a failed re-parse, the least-privilege lint rules, packaging that verifies through the M141 verifier, release signing with key rotation, and the test harness simulating composer, threads and workspace.
- `plugin-store.mts` — the M144 plugin store without a browser: the git-committed signed index (fail-closed parse, INDEX_MISMATCH on drifted bytes), the automated review's ten checks blocking the hostile corpus (exfiltration, secret-laden bundle, remote-code import) with named checks, the human gate that automation alone can never pass, the update review with changelog + permission diff + the re-prompt rule, the daily revocation poll with the local fail-safe and the M141 disable, and the fail-closed abuse report.
- `pii-redact.mts` — the M115 on-device PII detector: the multilingual rule sets (checksummed IBANs and national IDs — DE Steuer-IdNr ISO 7064, FR NIR mod-97, JP My Number, CA SIN Luhn, BR CPF), the optional NER seam (names/addresses only from the injected model, fail-open), the thread-stable `<KIND_N>` placeholder scheme across turns, the per-item override, the reversible restore, idempotent re-redaction, and the eval harness over the labeled corpus (recall ≥ 90% / precision ≥ 85% targets).
- `prompt-lint.mts` — the M114 pre-send linter: the four-rule engine (missing context via the M113 clarity checks, oversized via the size cap, secrets via the M18 scanner, personal data via the injected detector seam), the send decision table with the non-blocking default ("Blocking rules prevent send only when configured."), per-rule off/warn/block modes, the fail-open behavior a broken detector must show, and the one-click fixes as atomic before/after whole-text pairs (apply `after`, undo with `before`).
- `pii-restore.mts` — the M116 reversible-redaction restore layer: the full round trip from the M115 redaction (findings masked, placeholders sent) to the answer-side overlay plan (plain/restored segments — unknown placeholders never fabricated), the two copy/export modes ("Copy/export honor the chosen mode."), and the sealed per-thread ledger (TTL, the 50-thread newest-first cap, the wipe-on-deletion hook, the leak-free ciphertext, the fail-closed unseal).
- `citations.mts` — the M121 citations and sources panel (pure layer): the M49 citation blocks through the M60 turn source, the dedupe by normalized URL (fragments stripped, fragment-only anchors skipped), the domain groups with the honest quality hints ("domain age not fetched"), the action decision table (ONLY reader/dead-link are network ops) and both export formats with the balanced-brace BibTeX gate.
32a. `compare-answers.mts` — the M122 compare-answers panel (pure layer): the semantic paragraph alignment (normalized LCS anchors + token-similarity pairing for reworded paragraphs), the golden line diffs (prefix/suffix trim + bounded LCS with the 4M-cell degrade guard), the unique points per side, the language-keyed code-block pairing with per-pair diffs, the Markdown export and the planCompareNavigation keyboard table.
32b. `branch-tree.mts` — the M123 conversation branch tree (pure layer): normalizeBranchUrl (the URL-state seam), the prompt-trie over library captures (families by URL, compressed chains, fork/leaf nodes), planBranchNavigation (next/prev/into/out/leaf commands) and planBranchAction (favorite/prune/annotate routing onto the M108 library seams).
- `context-budget.mts` — M124: the context-budget model without a browser — the per-turn accumulation through the M42 calibrated estimator, the ±20% p95 uncertainty band, the assumed-window fractions and bands, the dismissible 50/70/90% warning table with its action lists, the rail's relative cost bars, the memoized warm refresh and the carry-over prompt the panel copies.
- `usage-insights.mts` — M126: the local usage insights engine without a browser — the day-bucketed counters over the strict `feature.action` vocabulary (the caps refusing with RangeError instead of silently truncating), the 90-day retention sweep with the 400-bucket hard cap, the full and prefix-scoped wipes ("Counters can be wiped."), the three plan card kinds derived deterministically — repeated manual steps past the 5-use window threshold (record it as a skill), unused skills from the M91-shaped usage rows (freshness never fabricated), large attachments at the byte threshold — every card carrying a routed action ("Insights actionable."), and the versioned JSON self-export ("Export own stats.").
- `snippet-library.mts` — M127: the snippet library without a browser — the save decision table with the content-hash dedupe (the duplicate verdict answers the EXISTING id), the language/content auto-tagging, the all-or-nothing {{variable}} expansion over the stored bytes, the scored search over the 200-entry cap and the fail-closed vexel.snippets/v1 bundle round-trip.
- `prompt-history.mts` — the M94 prompt-history semantics: the capture
  decision table (created / bumped / versioned via re-run marking), the
  favorites-pinned retention sweep, a between-versions diff, a fork, the
  10k-prompt search against its 50 ms budget, and the convert-to-skill
  output validated by the M38 verifier seam.
- `companion-protocol.mts` — the M65 companion prototype: the hello/ready
  handshake (version + capability negotiation), an echo request, a 2 MB
  read through the chunking protocol, and cancellation, over in-memory
  transports wired to a demo companion (`docs/companion-protocol.md` is the
  spec; the conformance suite drives the same grammar over a real stdio
  process).

- `formatter-service.mts` — the M57 formatter service over a fake formatter
  binary: the exit taxonomy (usage-error vs syntax-error vs crash), 12
  concurrent requests through the concurrency-2 queue with real
  process-concurrency log evidence, and the streaming replay answered from
  the content-hash LRU.
- `language-coverage.mts` — the M58 capability matrix: fence-tag resolution
  with the documented fallback tiers over the 42-grammar registry, one
  scanner over an elixir and a clojure block, the generated matrix bytes
  (what docs/languages.md pins), and a dead formatter chain ending in the
  ormolu install hint instead of an error.
- `virtualization-v2.mts` — the M59 windowing seams: the aggressiveness
  thresholds, one policy pass over a 310-turn thread (detach vs contain vs
  popover opt-out), a 100%-coverage turn index whose search reaches the
  detached head, and the scroll compensation a restore applies.
- `thread-rail-v2.mts` — the M60 thread model: the stable-id outline over a
  310-turn thread whose head is virtualized (100% of turns navigable), the
  collapse decision table, bounded rail search over labels and inferred
  filenames, and the next/prev prompt/code keyboard walk.
- `export-v2.mts` — the M61 export pipeline: the three formats over a
  fixture thread (Markdown front matter + stable headings, self-contained
  offline HTML with the print stylesheet, versioned JSON), per-turn
  selection with include/exclude options, the streamed chunk shape, and
  the M18 redaction pass over the rendered document.
- `bridge-security.mts` — boot the M0.1-hardened bridge on a random port and
  walk its security gate: unauthenticated `/health`, credential-enforced
  routes (401), Host allowlist (421), origin pinning (403), symlink
  confinement and the shared write-deny matrix from `@vexel/core`.
- `storage-facade.mts` — the M3 versioned storage facade on an in-memory
  port: legacy v0.3.x migration, atomic read-modify-write under the per-key
  lock, the byte budget refusing an oversized write with the typed
  `quota-exceeded` error, and the export/import bundle.
- `settings.mts` — the M4 typed settings system: defaults derived from the
  replaced constants, precise validation errors on an invalid import, the
  managed-policy overlay (`chrome.storage.managed`), the import diff
  preview, and live propagation to subscribers.
- `diagnostics.mts` — the M5 developer-telemetry stack: a leveled logger
  with an in-memory ring buffer that redacts paths/prompts at capture, the
  feature guard that auto-disables a crashing feature after 3 faults in
  60 s, and the sanitized diagnostics bundle the popup reviews before
  copying (canaries prove nothing survives).
- `feature-host.mts` — the M6 feature host on synthetic capabilities:
  topological boot order with declared deps, cycle detection at
  construction, the per-feature kill switch flipping live (dispose +
  re-init), the `?vexel=off` page-level master switch, and reverse-order
  disposal.
- `adapter-google-ai-mode.mts` — the M7 adapter's pure half under plain
  node: AI-Mode URL detection (`udm=50` / `atvm`), the provenance-carrying
  selector table (primary vs fallback anchors), and the
  primary/fallback/missing confidence contract features consume.
  The DOM-querying half runs in the extension; see `docs/adapters.md`.
- `turn-state.mts` — the M9 turn-state machine under plain node: a recorded
  chunk timeline replayed through `adapter.turnState()` (adaptive
  quiescence window), the authoritative completion stamp, the network-idle
  fourth signal (the same stall held streaming while the hub accessor
  reports the page network in flight), the debug-level decision log, and
  the `turn:complete` event.
- `observer-hub.mts` — the M10 observer hub under plain node: one
  MutationObserver, per-frame dirty-root coalescing, the hint accelerator
  (a no-op with nothing pending), and the perf counters the lab reads.
- `bridge-v2-api.mts` — the M14 versioned bridge API under plain node: the
  `/v1` route table (also the docs source), the public health probe with
  API negotiation, the 401/403/404/400/413/500 status taxonomy (no
  200-with-error), request-id + Server-Timing middleware, the structured
  request log, and the deprecated legacy aliases still served behind the
  `Deprecation` header.
- `bridge-pairing.mts` — the M15 pairing and HMAC auth lifecycle: the
  single-use 8-char pairing code (120 s), clear wrong/expired-code errors,
  the one-time key delivery, a signed request (HMAC over
  method|path|sha256(body)|ts|nonce), nonce replay rejection (401),
  on-demand key rotation (old key dies, new key works) and revoke-all
  ("unpaired bridge serves only /v1/health").
- `workspace-guard.mts` — the M16 workspace model: register a directory as
  a named workspace (0600 registry), set a `.vexel/policy.toml` policy
  (deny globs, max file size), plant the harness symlink escape, and walk
  the FsGuard decisions — legit reads resolve, escapes answer E_SYMLINK,
  policy violations E_POLICY, unknown workspaces E_UNKNOWN_WORKSPACE.
- `safe-write.mts` — the M17 safe write pipeline: the pure WritePlan verdict
  the bridge and FS-Access share, the unified diff the save drawer previews,
  the atomic temp+fsync+rename write, and one-step journal undo that
  restores the previous bytes exactly.
- `secret-scan.mts` — the M18 secret scanner: scan a realistic `.env`, the
  four modes (`off/warn/redact/block` — block returns EMPTY content) and the
  justified, expiring per-workspace allowlist.
- `git-diff-doc.mts` — the M19 context-safe diff builder: `-z` parsing with
  CJK renames verbatim, deny-path filtering, per-file caps and the total
  cap with its truncation marker.
- `privacy-vault.mts` — the M20 privacy stack: the non-extractable AES-GCM
  vault key (exportKey throws), a seal → store → unseal round-trip on
  in-memory ports, metadata-only TTL pruning and Forget-everything leaving
  zero keys.
- `fs-host.mts` — the M21 extension-origin filesystem host: pick → status →
  list → read → the M17 pipeline write (create journaled; overwrite answers
  needs-confirm with the diff, confirm applies, undo restores bytes exactly)
  → pack → forget on fake handles, with the handle never leaving the host
  context.
- `supply-chain.mts` — the M22 reproducible supply-chain surface: two builds
  of the same dist tree zip to byte-identical archives (shuffled input
  order included — sorted entries, fixed epoch), the workflow pin gate
  flagging an intentionally unpinned action, and a CycloneDX 1.5 SBOM with
  a stable uuidv5 serialNumber rendered from a synthetic pnpm-lock v9 graph.
- `skill-index.mts` — the M24 skill index and cache: a synthetic library
  indexed into a persistent mtime/size/hash file, warm list revalidation by
  stat only with metadata + lengths (never content), edit-aware re-reads and
  on-demand content/reference fetches.
- `fuzzy-search.mts` — the M36 fuzzy search engine: fzf-style scoring with
  boundary/camelCase/basename weighting, highlight ranges, the typed-array
  index with incremental updates, and the exponential-decay frecency ledger
  that promotes the paths you actually use.
- `keymap.mts` — the M37 keyboard shortcut registry: canonical combo
  parsing with platform-correct Mod, the text-editing reservation matrix,
  conflict-aware remaps and the cheat-sheet listing the overlay renders.
- `skill-trust.mts` — the M23 skills trust model: the born-quarantined v2
  receipt (legacy receipts fail closed), the path/extension allowlist
  rejecting tarball nasties, the warning rule list flagging exfiltration,
  pipe-to-shell and URLs, and the explicit trust verdict as the only path
  out of quarantine.
- `fuzz-harness.mts` — the M26 fuzz programme: the target registry with its
  typed fail-closed contracts, a deterministic seeded fuzz session against
  an in-memory target, the delta-debugging crash minimizer and the corpus
  artifacts the harness writes.
- `perf-lab.mts` — the M27 performance lab: the tinybench micro-lab over a
  hot seam, the absolute budget check against `perf-budgets.json`, and the
  noise-aware baseline verdict that fails the gate on a simulated 60%
  regression.
- `theme-tokens.mts` — the M29 token seam: palette resolution for the three
  themes, WCAG contrast math over a sampled page luminance, and the
  settings/theme-policy resolution order (explicit override wins).
- `ui-components.mts` — the M30 primitive library on linkedom globals:
  reactive `vxProps` attribute⇄property coercion, roving-tabindex keyboard
  patterns driven headlessly, and the position engine's flip/shift math.
- `motion-presets.mts` — the M32 motion token layer: the six inventoried
  presets with durations/easings, the closed-form spring solver behind the
  spring presets, the `--vx-motion-*` block emitted into `tokens.css`, the
  compositor-only guard (layout properties need the raw form), and the
  reduced-motion end-state contract.
- `onboarding-doctor.mts` — the M38 onboarding v2 seams: the sandbox-composer
  skill verifier bound the way the tour binds it (BUG-30 honesty rule), the
  contextual-tips controller (max 1 per session, dismissible, never in
  streaming), and the doctor check engine over fake ports with each failure
  mode's fix action.
- `paste-pipeline.mts` — the M39 paste plan: `paste-<sha256 short id><ext>`
  naming with the M40 extension-inference hook, the canonical fallback chain
  (file input → drop → insert → clipboard) pruned by target capability, and
  the lossless chunked-insert plan.
- `paste-detect.mts` — the M40 smart paste: the detector pipeline over every
  signal (fence tags, JSON validity, stack traces for JS/Python/Java/Rust/Go,
  unified diffs, logs, url lists, tables, bare-code tokens), the
  `paste-<kind>[-<language>]-<shortid>.<ext>` naming strategy, the
  `input.smartPasteConfidence` threshold decision (0 = honest `.txt`
  fallback), and the preview payload the chip renders.
- `attachment-panel.mts` — the M41 attachment manager ledger: file-input and
  host-chip sources merged with de-dup, per-item size/tokens/secret status
  (the M18 engine), the budget meter (warn >80%, over >100%), and the
  bounded reorder algebra that can never drop a file.
- `token-estimate.mts` — M42: the calibrated token estimator (families, hints, incremental streaming).
- `context-engine.mts` — M43: the shared context planner (ignores, ordering, budgets, reasons).
- `repo-map.mts` — M44: the repo map engine (outline seam, regex fallback, reference-graph ranking, budget elision) plus the content-hash cache making the incremental rebuild free for unchanged files.
- `context-pack.mts` — M45: create → share-format round-trip → attach → freshness (changed/missing classification and the >20% confirm flag) with an in-memory hash io.
- `git-context.mts` — M46: the five git context modes (staged, worktree, branch, range, commit) over a throwaway fixture repo — opt-in commit messages/branch name, the untracked note and the stat-only degradation for a huge file.
- `context-formats.mts` — M47: the three attachment formats over one fence-heavy file — collision-safe markdown (BUG-13), CDATA-safe xml, the plain banner, line numbers and the `[… N lines omitted …]` marker.
- `intake.mts` — M48: the rich intake pure plan — drop type routing (text/code attach, archive/executable reject with explanation slugs), the 100-file budget plan that never exceeds the token budget, bounded folder planning for the M43 planner, EXIF stripping over hand-built JPEG containers, the clipboard PNG/WebP policy and the screenshot crop math.
- `repair-verify.mts` — M51: the validity oracle (verdicts per language, the flag-disagreement `reasons` seam), the accuracy corpus (provenance + the head/spill/payload → expected input contract) and the accuracy metric replay (per-language breakdown, FP = 0, documented input-side divergences).
- `repair-v2.mts` — M50: the pure repair stage pipeline over a synthetic truncated card — the detect early-bail rule, the reconstructed vs authoritative `Assembler` seam (sibling absorption vs payload full code), the differential agreement check, the validate verdict, and the content-hash signature + max-3 re-scan loop guard. The DOM walker and the transactional renderer stay in the extension.
- `response-model.mts` — M49: the ResponseModel over the real fixture corpus — the documented `TgQPHd|||` data carrier read from `code-payload.html`, the ordered block builder (heading/text/list/table/citation/code with provenance), the payload-removed mutation fallback and the corpus-wide coverage numbers ADR 0030 records.
- `thread-rail.mts` — the M60 thread model: the outline (prompts, H2/H3,
  code blocks with filenames) built from the response-model turn shape and
  the M59 index shape for detached turns, the stable IDs, the 100%-of-turns
  contract, the search-within-rail filter and the keyboard navigation
  decision table — the pure seams the shadow-DOM rail renders.
- `export-v2.mts` — the M61 export builders: turn selection (100% of the
  selected turns), Markdown front matter with stable heading levels, the
  offline HTML contract (embedded CSS + print stylesheet + highlight seam),
  the versioned-JSON round-trip through the fail-closed re-import parser,
  and the streamed 1000-turn chunking.
- `embeddings.mts` — M106: the local embedding layer without a browser — the
  tokenizer (words + boundary trigrams + CJK bigrams), the 512-dim hashing
  embedder, symmetric int8 quantization with the scale-cancelling cosine,
  the `vexel.embeddings/v1` store round-trip, the re-embed migration
  marching done/total/percent across a model upgrade, the retrieval
  recall@10 harness over a topical corpus, and the thread → text seam.
- `library-search.mts` — M109: the library search engine without a browser —
  the stemming tokenizer, the BM25 inverted index with the content-hash
  incremental update, the filter set, the hybrid fusion with the M106
  embeddings surfacing the paraphrase BM25 cannot see, and the bounded
  snippet with highlight ranges.
- `thread-autolabel.mts` — M110: the thread auto-label engine without a
  browser — the per-task prompt templates with length limits and language
  awareness, the reply sanitizers, the heuristic engine (the offline
  fallback: title/summary/tags), the queue planner with the idle-start
  decision (the M105 governor), the provenance apply table (user edits are
  sacred, machine tags stay separate), and the rated-sample quality eval.
- `prompt-rewrite.mts` — M113: the prompt rewrite assist without a browser
  — the clarity checks (missing goal/constraints/expected output), the
  deterministic scaffold engine (prose + verbatim segments preserved byte-
  identical), the verbatim guard over an AI-shaped reply, the M94 LCS diff
  the card renders, the explicit accept/reject decision table, and the
  capped accept/reject learning ledger.
- `web-clipper.mts` — M129: the web clipper without a browser — the
  readability block filter over a hostile page's raw blocks (cookie
  banners, nav, share rails dropped), the `> Source:` + ISO `> Clipped:`
  header lines, the collision-safe fences, the sensitive-site heuristic
  (banking/webmail/health), the present/run gate tables (gesture rule,
  sensitive confirmation) and the M18 outbound secret policy over the
  EDITED text (warn / redact / block).
- `image-intake.mts` — M130: the image intake OCR without a browser — the
  engine registry (bundled deterministic tier available, WASM tier
  maintainer-gated per ROADMAP §11.7), the header sniffing + large-image
  downscale plan, the run gate (opt-in × gesture × the M105 governor), the
  rendered code-screenshot recognition with per-line confidence, the ≥ 95%
  eval gate over the corpus, the annotation integration (blurred regions
  excluded from recognition AND destroyed in the pixels — the irreversible
  blur kernel), the honest diagram description and the attach decision.
- `devtools-capture.mts` — M170: the DevTools capture without a browser —
  the unconditional header redaction (the deny list plus the token-shaped
  name classes, no mode argument), the per-section trimming caps, the
  selection table (errors-only console, failed network, long tasks by
  default), the provenance-stamped structured report and the attach gate
  (gesture → selection → cap → the M18 outbound secret policy over the
  EDITED text).
- `error-capture.mts` — M171: the local error capture without a browser —
  the capture-time sanitizer (paths scrubbed to `[path]`, content-shaped
  context keys dropped — the canary discipline), the signature grouping
  with the ≥ 80 % duplicate-reduction acceptance, the retention plan (TTL
  + the store cap), the explicit share gate and the reviewed Markdown
  bundle the user submits manually.
- `chaos-harness.mts` — M187: the chaos harness without the nightly job — one seeded mutation pass over a fixture (every handle derived from the adapter's anchor table), the hostile-host delivery discipline (event duplication/delay), the companion kill/restart through the M186 reconnect controller, a 60-run invariant session (no data loss, no crash, graceful degradation) and the same-seed ledger replay.
- `drift-patch.mts` — M188: the signed selector hot-patch channel without the extension — key generation, the declarative patch envelope, canonical bytes, the Ed25519 verify port, the decision table (accept / tamper / replay / kill-switch), the ≤ 6 h bounded drill schedule and the rollback.
- `docs-platform.mts` — M175: the documentation platform without a site framework — the versioned site built in memory from the live registries (68 protocol methods, 90 settings fields, 17 storage namespaces → 13 files), the idf-weighted search index answering "fs.read", the v0.3.0 archive tree with its banner, and the 50-recipe cookbook executed end-to-end by the never-throw runner.
- `data-longevity.mts` — M197: the data-portability seam without the extension — the migration matrix over the REAL store defs and their historical fixtures (the M3 legacy raws, the thread-cache v1→v2 discard, the settings v4→v5 backfill, and the M197 completion stores' v0 absorb steps: memory-notes, personalization, skill-suggest, tutorials, context-packs, imported-workflows), the `vexel.data-export/v1` archive built → serialized → verified over canonical bytes (the completion sections memory-notes and context-packs riding beside settings/recents/snippets), the one-byte corruption flip tripping the checksum, the salvage quarantine, and the conflict-policy import plan.
- `support-tooling.mts` — M193: the support seam without the extension — the DOM outline sanitizer with canaries planted in every content channel (comments, style bodies, text nodes, attributes — all stripped, structure kept), the `vexel-repro@1` envelope built over the M171 grouped view (the confirm-required gate, the rebuild-stable corpus fingerprint, the Markdown twin), the local FAQ search with its Doctor-link routing and the honest empty answer, and the triage engine end-to-end (labels, the dedupe clusters with the OLDEST canonical row, the ≥ 50% reduction, the SLA-stamped digest).
- `governance.mts` — M192: the governance engine without a community — the five-rung ladder with its cumulative grants and the `canPerform` decision table (merge/accept/governance gates, the nextRole walk), the good-first-issue curation checklist naming exactly what a curator must add, the contributor trial's eight doc-pinned steps, and the RFC lifecycle end-to-end: the committed RFC-0001 dry-run parsed from its frontmatter, validated against the published ≥ 7-day review and ≥ 5-day last-call floors, the illegal-shortcut check, and the deterministic status board.
- `maintenance-plan.mts` — M196: the maintenance plan without an incident — the relative support-tier verdicts (supported / eol-soon / eol with the LTS security-only rule), the 90-day deprecation floor over the real registry (the scheduled bridge retirement citing M104, the deprecated ui-tokens constants), the runbook registry with its recorded drills fresh at the published dates (and one deliberately aged clock so the stale-drill violation names itself), the drift-patch signing-key rotation simulated over injected ports to a retired old key with the dual-verify window held, and the full deterministic maintenance digest.
- `legal-compliance.mts` — M191: the legal & compliance gate without a lawyer in the room — the committed `THIRD-PARTY-NOTICES.md` stamp (76 packages across 6 license expressions) with the notices freshness and artifact-seam legs (the vite public/ copy the store zips assemble from + the AMO source-archive manifest + the companion dist plan), the three-way ToS review check (docs/security/tos-reviews.yml ↔ the per-site M96-template docs ↔ the REAL ADAPTER_IDS runtime vocabulary, both drift directions failing), the trademark policy leg (sections, brand assets, manifest↔listing name consistency), the DCO leg (Signed-off-by convention, governance-linked), the export leg with the crypto inventory MEASURED from the sources and byte-compared against the review doc's generated region, and the deterministic checklist with every human-gated sign-off reported external-pending.
- `firefox-parity.mts` — M151: the Firefox parity seam without a browser — the one-source manifest derivation over the committed Chromium manifest (chrome/edge verbatim, firefox with the gecko block + the MDN-pinned background.scripts swap, unknown targets refused fail-closed), the parity matrix built over the shipped feature vocabulary (every degraded row documents its gap and its owning seam or the builder throws) with every generated line pinned against docs/parity.md, the runtime probe shapes for a Chrome and a Firefox profile summarized into the Doctor platform.compat input, and the AMO facts the checklist verifies.
- `mobile-responsive.mts` — M154: the responsive + touch engine without a device — the viewport tiers (the 360 px floor lands compact, a wide touch device keeps the 44 px density), the touch audit over the designed desktop sizes (passing at the 24 px pointer floor, flagged under the 44 px touch floor the `max(<design>, var(--vx-touch-min))` CSS form lifts), the rail edge-swipe and palette long-press decision tables (vertical drags stay scrolls, desktop pointers stay inert), and the keyboard inset with its clamp, jitter hysteresis and the visualViewport gate.
- `safari-port.mts` — M152: the Safari port without a Mac — the one-source derivation for the fourth store target (the `browser_specific_settings.safari` block with the MDN-pinned 16.4 floor, the service worker passing through verbatim), the documented limitations the Safari column carries (no File System Access pickers, no chrome.offscreen, host permissions via the toolbar access popover, native messaging routed to the containing app's SafariWebExtensionHandler) with every gap line pinned against docs/parity.md, the macOS/iOS probe profile shapes into the Doctor platform.compat input, and the App Store facts the checklist verifies.
- `chromium-family.mts` — M153: the chromium-family install channels without a store account — the five-browser vocabulary (Edge, Brave, Arc, Opera, Vivaldi) over the two shipped artifacts, the fail-closed channel build (unknown artifact, dropped browser and unknown browser all refused), the install table docs/chromium-family.md pins line-wise, and the QA posture that keeps the manual matrix and the store submissions maintainer-executed.

- `companion-daemon.mts` — M66: the companion runtime end to end without a
  browser — the daemon booted over a real per-OS socket with the
  single-instance lock, the M65 handshake with capability negotiation, the
  M17 write pipeline (allow → needs-confirm → confirm → undo), the M18
  outbound secret-scan warn attach, stable error codes over the wire, and
  the clean stop that releases the lock.

- `workspace-watch.mts` — M70: the workspace manager without a browser —
  the registry with trust states (default untrusted), the `E_TRUST` write
  gate that lifts on an explicit `workspace.trust`, the merged
  `.vexel/config.toml` policy surface (deny globs, size caps, command
  allowlist, formatter) over the M16 policy file, and the cross-platform
  watcher delivering a `workspace.changed` batch through the event broker
  inside the 300 ms acceptance window.

- `workspace-index.mts` — M71: the persistent workspace index without a
  browser — the WAL SQLite schema with interned path keys, the content-hash
  deduped incremental updates, the three query surfaces (path fuzzy,
  symbols over the M44 outline seam, trigram text scored by containment —
  paths and scores only, never content), the health/status surface, and
  the corruption recovery that quarantines a hostile database file and
  rebuilds fresh.

- `capability-policy.mts` — M74: the capability policy surface without a
  browser — the `E_GRANT` write gate ("No capability executes without a
  matching grant"), the `capability.check` prompt payload with the exact
  target and risk label, the once grant consumed by its attempt, the
  session grant that never persists, the persisted always grant unwound by
  an immediate revoke, and the managed-policy lock refusing new decisions.

- `audit-log.mts` — M75: the audit log without a browser — the audited
  actions (reads, writes, grant decisions) landing as hash-chained entries
  with outcomes and durations, the newest-first tail filters, verify-chain
  over the intact log, the tamper demo (an edited line breaks the chain at
  that position), the JSONL export, and the retention trim that re-anchors
  the chain at the oldest kept entry.
- `command-runner.mts` — the M76 opt-in command runner: the `.vexel/config.toml` command definitions, the exact-name planner (trust → grant → `commands_allow`), the env allowlist contract, the AI-text injection corpus and the run plan the two transports share.
- `sandbox-policy.mts` — the M77 sandbox decision table: the profile vocabulary, per-platform backend selection (bwrap / seatbelt / prlimit), the honest unsandboxed degradation with the consent gate and the default resource limits.
- `command-output.mts` — the M78 failure-aware attach: a 400-line failed run composed into the Fix-this payload (error regions kept verbatim, honest `[… N lines omitted …]` markers), workspace-checked `file:line` snippets (missing files listed, never fabricated; absolute/`..` paths never reach the reader seam), the M18 redaction/block gate over the composed payload, the 900-token budget meter, and the editable Instruction section re-composing through the same planner.
- `test-parsers.mts` — the M79 test-runner parsers: the normalized `TestFailure` schema over jest/vitest JSON, pytest JSON/JUnit, cargo libtest JSON and `go test -json` (plus the fallback regex readers over human output), version-variance tolerance (sparse fields, BOM/CRLF, truncated streams), `planReporterArgv` (reporter flags via command templates, pm prefixes and cargo passthrough handled), and select-to-attach composing ONLY the selected failures through the M78 payload path with workspace-checked snippets.
- `log-tails.mts` — the M80 log and stream tails: level/timestamp parsing over the leading-stamp anchors, the filter set (level + user regex + time window) with consecutive dedupe as counted runs, the invalid-regex verdict (never a throw), the structural redaction pass (M18 engine + basic PII placeholders) that runs before anything leaves, the bounded render window with honest eviction counters, the rotation cursor decision (a shrunken file re-reads from zero), and the budget-metered snapshot attach whose summary header carries the time range, per-level counts and the redaction/drop counters with the newest-wins shrink.
- `checkpoints.mts` — the M81 shadow-git checkpoints: a REAL shadow repo in the companion state dir (`git init --bare` + `core.worktree`, the user's `.git` never grows), the include plan (size caps dropping a 4 MiB binary, built-in `.git`/`.vexel` exclusions), the automatic pre-run checkpoint flag, the timeline (newest first), the full restore returning the exact prior bytes with newer files honestly left in place, the per-file restore, and the retention prune with the pinned entry surviving.
- `patch-pipeline.mts` — the M82 patch pipeline v2: the presets bound to the workspace config (unknown verify commands reported before anything spawns), the per-file apply plan over the M55 parser and the M17 verdicts, the idempotent LIFO revert plan (planning twice is identical), the one-click failure context with the fenced attach text, and the run ledger replaying an idempotency key.
- `review-changes.mts` — the M83 review changes: the change-set rows from a checkpoint diff, the exact hunk revert (a drifted workspace refuses instead of fuzzy-corrupting), the hunk-limited partial-stage patch for `git apply --cached`, and the conventional commit suggestion (type from paths, summary wins, ≤ 72 chars).
- `skill-editor.mts` — the M89 skill authoring chain without a browser: the schema-aware frontmatter form fields with their schema rules, the deterministic assembly into SKILL.md (spec field order, inputs round-trip), the inline lint through the SAME Skills v2 validator the fixtures pin, the live preview with sample inputs and the M42 token meter (the preview IS the test-run payload), the save gate ("Invalid skills cannot be saved without override." — the PATH refusal never overridable), and the three surfaces that share it (editor feature, bridge `/v1/skills/save`, companion `skills save`).
- `skill-registry.mts` — the M90 skills registry client v2 without a browser: the fail-closed multi-registry config (four kinds), the signed publisher manifest (sign → verify → the verified/unsigned/invalid labels the palette badges), the deterministic ranking (verification, installs, recency), the offline-cache decision (fresh / revalidate with ETag / fetch) with the cached-results badge, and the never-silently-empty guarantee (every zero-item answer names its source and code).
- `skill-suggest.mts` — the M91 context-aware suggestion chain without a browser: the trigger/classifier scoring over an installed catalog (typed triggers decisive, the classifier conservative), the `.vexel/rules/*.md` fail-closed grammar with the exactly-when-conditions-match conjunction, the explain reasons the chip renders, the one-click mute persisting across a serialize/parse round-trip, and the usage stats that re-rank real signal while a zero-signal text stays empty.
- `project-instructions.mts` — the M92 project-instructions ingestion without a browser: discovery by name and location over a synthetic listing (root + nested scopes, the exported precedence order the docs pin), the trust gate that includes nothing until explicitly enabled, the same-scope precedence and cross-scope dedupe with the conflict display naming every winner, the imperative exfil warnings over a hostile instruction file (curl-wget, secret-transfer), and the token budget with the one proportional head-trim fallback.
- `semantic-search.mts` — the M107 hybrid semantic search without a browser: `chunkByOutline` syntax chunks over the symbol outline, the companion index deriving chunk + doc vectors (schema v2, same `updateFile` path as the M71 rows), and the fused query — trigram lexical leg + persisted cosine leg through reciprocal rank fusion with the per-hit explanation.
- `memory-notes.mts` — the M111 memory model without a browser: the note schema (source, scope, expiry, token cost), the on-device suggestion engine with its approval gate, the budgeted preamble derived from the same store the editor renders, and the complete wipe.
- `context-optimizer.mts` — the M112 context optimizer without a browser: the compression ladder (full → comments → signatures → summary) rung by rung, the relevance-ranked pack at 50% budget with the pinned candidate that never drops, the excluded list, the per-change explanation and the deterministic cache key.
- `answer-grounding.mts` — the M117 answer grounding engine without a browser: language detection for the four first-wave packs, reference extraction, resolution against a workspace port (definitive misses flag, unknowns stay silent), the non-blocking annotations with confidence labels and the nearest-symbol suggestion, and the four root-manifest dependency parsers.
- `verify-block.mts` — the M118 Verify action without a browser: the per-language recipe table (tsconfig/Cargo.toml/go.mod scaffolds with the exact toolchain argv, workspace-local-first resolution), the overlay path grammar refusing escapes before any byte exists ("Verification never modifies the real workspace."), the clamped time budget, the stable content-hash cache key, and the honest badge vocabulary (pass / fail with diagnostics / timeout / toolchain unavailable) mapped from engine-shaped runs.
- `package-sanity.mts` — the M119 package sanity engine without a browser: the four-ecosystem suggestion parsers (install commands + import forms with stdlib/relative filtering), the typosquat heuristics over the popular-name seed vocabulary, the offline port (zero I/O — shape typosquats and lockfile facts only) vs the mock network port (404 = the definitive nonexistent), the license policy check, and the evidence-bearing warnings with the safer alternatives.
- `security-lint.mts` — the M120 security lint engine without a browser: the bundled rule set for common CWE classes (the simple pattern DSL — one line matcher + a structural exemption per rule, no flow analysis), the language scoping (fence tokens and paths resolve; unknown languages keep the universal rules — secrets, weak hash, PRNG tokens), the honest findings (severity, CWE id, line, why, fix hint), the per-block suppressions keyed by the stable content hash (the store key on every turn), and the quality eval over the seeded vulnerable/safe corpus (detection ≥ 85%, false positives ≤ 15% — the plan gate, answered with the numbers).
- `thread-carryover.mts` — the M125 thread carry-over model without a browser: the heuristic draft over the M61 export turns (goals from the first prompt, decision-verb sentences from the answers, question-shaped and TODO/TBD lines as open questions, the freshest code blocks as key code), the deterministic template with the provenance line (compose → EDIT → parse back — "Summary editable before use."), the budget gate with the M42 estimator and the explicit over-budget refusal plus the deterministic trim that names what it dropped ("Carry-over fits budget."), the TTL-bounded pending hand-off envelope the fresh page consumes ("Open new thread via URL and insert after adapter ready."), and the additive carriedFrom stamp on the fresh library capture ("Link preserved." — first link wins).
- `knowledge-sources.mts` — the M128 knowledge sources without a browser: format detection (extension + container magic), the markdown extraction with heading-path provenance, the section-preserving chunk plan, the ingest into a workspace store (int8 vectors, content-hash dedupe), the fused semantic⊕lexical search, and the citation blocks the composer attach inserts verbatim.
- `editor-bridge.mts` — the M163 editor bridge without an IDE: the four fail-closed attach commands (selection/file/diagnostics/diff) and their composed payloads, the thin-client wire plan onto the M146 automation queue, the fingerprinted apply round trip with the editor ack gate ("No apply without editor-side acknowledgment" — the autoApply setting is the honest bypass), the M16 workspace-sync plan with trust states, the telemetry-free diagnostics refusal, and the VS Code + forks target vocabulary.
- `jetbrains-plugin.mts` — the M164 JetBrains parity layer without an IDE: the one session-target vocabulary over both flavors (VS Code family + the seven JetBrains IDEs), the build-number grammar and per-target compatibility decision, the plugin-verifier model (errors fail, warnings named, unknown checks refuse), the IDE diff-UI rows over the SHARED M163 apply request bound to the SAME confirm gate, and the structural flow-parity gate over the six required core flow ids.
- `terminal-editors.mts` — the M165 terminal-editor integrations without an editor: the three targets with their client technologies (Neovim Lua plugin, Emacs package, Helix recipes) over the one `cli/v1` contract, the unioned session-target resolution across the VS Code, JetBrains and terminal families, the fail-closed `vexel editor` argv grammar with the byte-identical thin-client wire plans (attach-buffer composes the M163 selection payload over the full-buffer range), the unified-patch apply round trip whose header echoes the SAME `confirmIdeApply` gate inputs, and the per-editor flow-parity + client-drift structural gates.
- `github-context.mts` — the M166 GitHub context without a browser: the fail-closed URL router for the five context kinds, the trimming extractors (the Actions log keeps ONLY failing steps — "Logs trimmed to failures."), the review-mode checklist template, the keychain-reference API planner, and the compose gate (private-confirm-required, the M18 redact, the payload cap, the no-send insert plan).
- `forge-context.mts` — the M167 forge context providers without a browser: the provider table (host, API base, auth scheme, CI-log grammar per forge), the fail-closed URL router over the five kinds on GitLab, Bitbucket and Gitea, the per-forge keychain-reference API planner (`PRIVATE-TOKEN`/`basic`/`bearer` by reference — never token bytes), the per-forge CI-log trims ("Logs trimmed to failures." parity: GitLab sections, Bitbucket single stream, Gitea GitHub-compatible groups), and the compose gate (the fail-closed private confirm, the M18 redact, the payload cap, the no-send insert plan).
- `issue-trackers.mts` — the M168 issue-tracker provider plugins without a host: the pure request planners over the three trackers' real API shapes (Linear GraphQL, Jira JQL + the REST v3 ADF document, Notion search/pages) with the M86 keychain REFERENCE as the only authorization shape, the response parsers turning results into attach items, the honest failure taxonomy (429 Retry-After, auth-invalid, transient, permanent), the bounded deduped offline queue ("Works offline gracefully."), and the manifest facts the three SDK-shell plugins declare over the public API.
- `docs-providers.mts` — the M169 docs providers without a browser: the provider table (real API bases, the documented read-only scopes, Notion's honest capability note), the per-provider search + page-body planners with the M86 keychain REFERENCE as the only authorization shape, the search parsers turning responses into page items, the bounded extractions to Markdown (Confluence storage XHTML, Notion blocks, the Google Docs document JSON), the provenance attach block with the trailing `Source:` citation, and the TTL cache + revoke-purge decisions ("Revoking access removes cached content.").
- `aggregate-metrics.mts` — the M172 opt-in aggregate metrics channel without a browser: the fail-closed consent parse (absent/malformed records answer OFF), the structural egress refusal, the closed six-event vocabulary over the two consent families, the k-anonymity suppression and family gates, THE canonical payload build (the preview IS the transmitted bytes — `vexel.aggregate-metrics/v1`, fixed key set, day precision, no identifiers), and the retention sweep + wipe.
- `worker-pool.mts` — the M179 shared worker pool without a browser: the typed RPC round trip (the M42 protocol flows through unreshaped), the M10 lane order proven live (user-visible > idle > lazy), the named cancellation codes, the keep-warm amortization (N tasks answer spawned === 1), and the long-task ledger evaluated into the AC-named verdict.
- `scroll-main-thread.mts` — the M179 scroll main-thread budget without a browser: the scroll-path seams bracket their sync work as `vexel-scroll:*` measures through `withScrollSpan` (the highlight window paint, the palette's open re-render, the save drawer's reposition), a healthy 40-frame scroll window passes the 16 ms budget, and a janky window with one 21 ms paint fails with the AC-named verdict — the same math the M27 runner's scroll-60s gate reads.
- `stream-stability.mts` — the M180 streaming-stability core without a browser: the session-window CLS evaluator scoring only the Vexel-attributable, non-input shifts (the AC-named breach line), the measurement-driven surface reservations (the first mount honestly reserves nothing), and the render-ahead buffer swapping a refined window in ONE replaceChildren with superseded builds dropped.
- `motion-spec.mts` — the M181 motion language without a browser: the spec constants (the 120–320 ms interactive band, the compositor-safe channels, the six reviewed states), every preset's duration checked against the band (the release retune 433 → 313 ms in numbers), the checklist audit over the shipped 14-interaction registry (clean), a synthetic breach audited into four named violations, and the reduced-motion fallback table.
- `design-language.mts` — the M182 design language without a browser: the 17-glyph icon catalog as the single source, the ONE sprite (17 symbols, idempotent mount) with the `<use>` render path, the consistency audit (clean), the empty/error/success illustrations from the same vocabulary (currentColor strokes, caller-localized labels), and the microcopy lint over a multilingual sweep (brand-voice + period rules firing, CJK/RTL copy skipping the latin-only rules).
- `information-architecture.mts` — the M183 IA registry without a browser: the 8 disclosure groups over all 23 schema sections and 10 tool surfaces (0 orphaned, 0 double-mapped — "No orphaned settings."), the power-mode visibility table (the power-only maintenance group), the ONE redirect-aware anchor resolver (the M10-removed scan interval lands on its group; unknown anchors are honest no-ops), the guarded power-user keyboard table (editable/IME targets never fire), and the popup "Open settings" entry composed through the same resolver.
- `a11y-conformance.mts` — the M174 accessibility conformance chain without a browser: the surface registry (the audit scope — every MV3 page, the M30 gallery, the stamped AI-Mode overlay; vault excluded as the headless M20 document), the SR matrix over 4 screen readers × 11 core flows with concrete run sheets from the pinned keyboard model, the fail-closed results validator (honest pending vs the strict gate that refuses incomplete runs), the remediation tracker's open → fixed → verified transitions with evidence required at every hop, the axe ingestion that turns a dirty sweep into open findings and fails the M174 gate, and the VPAT/ACR build whose overall claim stays Partially Supports while the external audit sign-off is pending.
- `extension-upgrade.mts` — the M12 extension-storage upgrade matrix without a browser: the released v0.3.x era fixtures (v0.3.0 with recents in page-origin localStorage, v0.3.2 after the M0.2 hardening, plus the corrupt-profile contract) run through the real `createVexelStores` wiring, the typed verdict per (profile, domain), and the two documented losses quoted in full — the M20 plaintext-cache discard and the SEC-10 page-origin recents.
- `ga-gate.mts` — the M64 GA gate and rollback drill without a release: the criteria table (every row quoting its plan line), the drill over the real M4 settings controller / M3 store aggregate / M186 backup mirror (kill switches flip and read back, the state survives export → import, a corrupt bundle is rejected with nothing partially applied, a future-version envelope heals `recovered-from-backup`), the plan ladder 5% → 25% → 100% entered only while every leg is green, and the gate over the committed tree — every in-repo GA criterion verified fail-closed, the store listing surfaced `external-pending`, never silently passed.
- `intel-gate.mts` — the M140 intelligence-suite gate and rollout drill without a release: the criteria table (every v2.5.0 row quoting its plan line), the resource audit re-deriving every CPU/GPU/RAM/disk budget from the shipped enforcement constants with the settings path that controls it, the library upgrade matrix over the real `createVexelStores` wiring (pre-M108 absent key upgrades to the empty sealed envelope, plaintext dropped, corrupt and future-version envelopes refused `schema-mismatch`, over-budget refused `quota-exceeded`), the drill over the real M4 controller / M105 governor / egress guard (opt-ins flip and read back, the state survives export → import, a corrupt bundle is rejected), the M139 eval harness run live, and the gate over the committed tree — every in-repo v2.5.0 criterion verified fail-closed.
- `platform-gate.mts` — the M162 platform-GA gate, drill and channel resolver without a release: the criteria table (every row quoting its plan line), the release-channel resolver over the pinned train (v2.6.0-beta.1 → beta, v3.0.0-rc.1 → rc, v3.0.0 → stable; the workflow's `prerelease` flag is the resolver's verdict), the M155 conformance sweep over the five v3.0.0 site adapters and their pinned fixtures (rules green, verdict green, health ≥ 0.9), the six-leg staged-rollout drill over the real wiring (the M141 lifecycle with integrity and downgrade refusal, the broker's fail-closed refusals and the 240-per-minute budget, the M144 review blocking the exfiltration and secret-laden samples beside the M142 compat table, the M149 managed-policy lock and unknown-path refusal, the M4 export → import restore), the compatibility and stability docs re-rendered from the live constants, and the gate over the committed tree — every in-repo v3.0.0 row verified fail-closed, the ≥ 25 community-plugins catalog surfaced `external-pending`, never silently passed.
- `ecosystem-gate.mts` — the M176 ecosystem-GA gate, drill, health report and release notes without a release: the criteria table (every v3.5.0 row quoting its plan line — the P5 exit criteria, the health report, the partner program, the notes, the upgrade tests, the staged rollout, the ≥ 25 catalog bar and the S0/S1 ledger), the seven-leg staged-rollout drill over the real wiring (all four M163 IDE attach commands planned onto the M146 wire with send/unknown refusals, the VS Code/JetBrains/terminal target families, the M166/M167 GitHub + forge routers with hostile hosts refused and the GitLab log trimmed to failures, the M168/M169 provider plugins planning real Linear/Jira/Confluence/Notion requests by M86 keychain reference, the M170 unconditional header redaction, the M144 registry sign → verify chain over the first-party reference plugins with the tampered-rating INDEX_MISMATCH refusal, the M173/M151/M152 locale + parity lock), the ecosystem health report re-rendered from the live catalogs with the adapters table measured by the sweep, the v3.5.0 notes rendered from the changeset tree, and the gate over the committed tree — every in-repo v3.5.0 row verified fail-closed, the ≥ 25 community-plugins catalog surfaced `external-pending` on both plan rows that name it, never silently passed.
- `quality-sweep.mts` — the M198 final quality sweep without a release manager: the declared gate inventory verified against the real package.json scripts and the real workflow wiring (a gate that lost its CI step fails, never passes by absence), the ci-matrix cells + portable suite legs + the 24-locale RTL floor parsed from the real ci.yml, the M0 ledger residuals through the fail-closed waiver registry, the frozen budgets (median + origin per scenario, the generated bundle doc), the evidence freshness with the store screenshot refresh surfaced external-pending, and the sign-off checklist the CLI commits byte-pinned — the pure legs headless; the measured subprocess pass is `pnpm quality:sweep`.
- `release-candidate.mts` — the M199 v4.0 release-candidate go/no-go without a release manager: the 72 h accelerated soak over the real extension wiring (288 session ticks, a corruption → heal round every tick, an M5 diagnostics review at hours 0–72 with the bridge section dropped and the path canary purged every epoch) with the crash-loop and data-loss detectors armed, the six timed drill legs against the plan's 30-minute budget, the 1% → 100% rollout ladder gated on the measured verdicts (an unarmed kill switch aborts), the dogfood kit over the real kill-switch registry with the M193 triage ingestion, the M12 upgrade matrix and the recorded go decision with its external conditions surfaced — headless; the measured subprocess pass is `pnpm rc:review`.
- `ga-release.mts` — the M200 GA release gate without a release manager: the plan's final row executed headless — the 1% → 100% staged rollout over the committed M199 go record with the shipped volunteer corpus monitored through the M5 crash counters and the M193 triage (a missing record holds the ladder, a red report rolls it back; the controls live in the unit suite), the v4.0.0 release notes rendered from the real changeset tree with the perf-lab evidence, the retrospective computed from the milestone files + the M0 ledger + the M198 sweep (the sizing claim ~1133 vs the summed ~1133), the three next-horizon RFC drafts validated through the M192 engine with their priority lines, the roadmap archive snapshot and the recorded `released` decision with the external conditions — headless; the subprocess pass is `pnpm ga:release`.
- `library-sync.mts` — the RFC-0003 slice-1 sync walk over a REAL sync
  folder: init with the pairing code, join the second device, the
  unpaired-run refusal, push/pull/merge across the three stores, the
  concurrent-edit conflict row with BOTH values surfaced, the
  delete-vs-edit race the observed-remove set settles, and the
  convergence check — `node examples/library-sync.mts`.
- `benchmarks-dashboard.mts` — the M195 transparency dashboard without a CI
  room: the committed artifacts loaded from the real tree, the reproduction
  runs (the M51 corpus replay + the M139 harness, seed 1) re-computed in
  process, the fail-closed cross-checks (the stale-report drill plants 91%
  and watches the refusal), the six headline claims with their artifact +
  reproduce + methodology rows, the per-release trend series with the
  annotated over rows, the versioned+licensed corpora manifest and the
  deterministic markdown + twin renders — `node examples/benchmarks-dashboard.mts`.
- `tutorials.mts` — the M194 tutorial framework without a browser: the two
  built-in walkthroughs with their real-seam probes (@ attach chip, composer
  draft, M95 workflow run), the step-by-step machine (verified only through
  a passing probe, the skip needs the explicit panel action, the cursor
  never rewinds), the completion stamp, the fail-closed drills (unknown
  step, off-cursor record, alien tutorial) and the states-only envelope
  round-tripping through the M3 structural validator inside the 16 KiB
  namespace budget — `node examples/tutorials.mts`.
