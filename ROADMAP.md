# Vexel — Multi-Year Roadmap (2027–2030)

> **Audience:** an autonomous AI engineering agent (and the humans supervising it).
> **How to use:** read this file once, then execute `milestones/M0.md`, `M1.md`, … in dependency order. Each milestone file is self-contained: goal, rationale, tasks, acceptance criteria, tests, budgets, risks, and the shared agent protocol.
> **Basis:** repository `elcoosp/vexel` at commit `14ceff1` (v0.3.0), 10.3k LOC TypeScript, audited statically and dynamically (see M0).

---

## 1. Vision

**Vexel makes AI chat a first-class local developer tool — private by construction, fast by budget, and polished down to the last interaction.**

Today Vexel is a Chrome extension that fixes Google AI Mode for coding (large pastes, truncated code blocks, long-thread lag, `/` skills, `@` files, save-to-file). The end state is a complete, trustworthy **local developer cockpit around any AI chat**: it prepares exactly the right context, repairs and verifies what comes back, applies it safely with undo, closes the loop with tests and review, remembers what matters, and does all of this on-device with no telemetry.

### North-star outcomes (measured, not aspirational)

| # | Outcome | Measure (target by v4.0) |
|---|---|---|
| 1 | Never lose or leak user data | 0 data-loss paths; 0 secrets sent without a visible warning; all writes undoable |
| 2 | Invisible performance | Main-thread cost at load ≤ 20 ms; INP p95 < 100 ms while streaming; CLS = 0 from Vexel; 500-turn thread < 40 MB |
| 3 | Resilient to host changes | Drift detected < 6 h, hotfix < 24 h; repair accuracy ≥ 99% on the public corpus |
| 4 | Accessible to everyone | WCAG 2.2 AA audited; 24+ locales incl. RTL; full keyboard operation |
| 5 | Trustworthy | Two external security audits closed; reproducible, signed builds; privacy claims enforced by tests |
| 6 | Extensible | Stable plugin SDK, ≥ 25 community plugins, 5 site adapters |

### Product principles (tie-breakers for every decision)

1. **Local-first, zero telemetry by default.** Nothing leaves the device except what the user sends to their chosen assistant. Any optional metrics are aggregate, consented, previewable (M172).
2. **Human in the loop.** Vexel prepares, previews and applies; it never auto-sends prompts, never executes AI-provided shell strings, never writes without policy + preview + undo.
3. **Least privilege, explicit scope.** Workspaces are registered, capabilities are granted, everything sensitive is audited (M16, M74, M75).
4. **The DOM is hostile and changes.** Only the adapter knows the site; every heuristic has provenance, a canary and a fallback (M7, M8, M188).
5. **Budgets are features.** Size, latency and memory budgets live in CI; a regression fails the build (M27).
6. **Boring, testable core.** Pure logic in `@vexel/core`, thin shells around it; every bug starts as a failing test.
7. **Accessible and international from the component up**, not bolted on.

### Explicit non-goals

- No cloud service, accounts, or hosted inference by Vexel.
- No autonomous agents that loop without a human decision, and no scraping or bulk automation of third-party sites (M96).
- No remote code execution inside the extension (MV3-compliant; plugin bundles are reviewed and signed; selector updates are data-only, M188).
- Not an IDE replacement: IDE integrations hand off, they don't compete (M163–M165).

---

## 2. Starting point: what the audit found (→ M0)

All gates were green (fmt, typecheck, lint, 52 unit + 47 DOM tests, i18n) yet the audit found **75 defects** across five classes — none caught by the suite (severity: 4 × S0 critical, 18 × S1 high, 41 × S2 medium, 12 × S3 low). Highlights verified by executing code against a live bridge:

| Class | Count | Examples (details and fixes in `milestones/M0.md`) |
|---|---|---|
| Security | 17 | Bridge accepts any request without an `Origin` header; no `Host` check (DNS rebinding); any installed extension trusted; **symlink escape for read and write**; default root `$HOME` allows writing `~/Library/LaunchAgents/*.plist`; `npx -y` of unpinned packages; page-origin storage of folder handles and file paths |
| Functional bugs | 33 | Popup never shows "connected" (`/health` does not exist); popup icons never render (wrong SVG namespace); toast severity guessed from EN/FR text; paste can be **lost** on failed attach and can target the Lens upload input; streaming detection works only in EN/FR; pruned turns vanish from export/TOC |
| Performance | 9 | `content.js` = **454 kB (166 kB gzip)** injected on *every* Google search page (README claims 18.9 kB); 900 ms forever-interval; documented `dirtyRoots` invariant not implemented; no benchmarks |
| Patterns | 12 | 1.5k-line closure palette with zero tests, obfuscated Google selectors despite the project's own rule, duplicated logic bridge↔extension, 35 empty `catch {}`, docs drifting from code, version in six places |
| Privacy contradictions | 4 | PRIVACY.md promises a per-session token that is never sent and says storage is used "solely" for prefs while prompts+answers are cached |

**Consequence for planning:** M0 gates everything. Features built on the current bridge/storage/DOM layers would inherit these defects; Phase 1 therefore rebuilds the foundations before the product surface grows.

---

## 3. Target architecture

```
                      ┌────────────────────────── Browser ───────────────────────────┐
  AI chat page        │  content shell (tiny loader)                                  │
  (Google AI Mode,    │   └─ FeatureHost ─ features (paste, palette, repair, export…) │
   later: Gemini,     │        ▲ ObserverHub (1 MutationObserver, dirty roots)        │
   ChatGPT, Claude…)  │        ▲ SiteAdapter  ← the ONLY code that knows the DOM      │
        ▲             │  background worker ── typed RPC (@vexel/protocol)             │
        │ DOM         │  extension pages: options · side panel · fs-host · doctor     │
        │             │  plugin sandboxes (iframes/Workers, capability-gated)         │
        │             └───────────────┬──────────────────────────────────────────────┘
        │                    Native Messaging (stdio)  /  loopback+HMAC fallback
        │             ┌───────────────▼──────────────────────────────────────────────┐
        │             │  vexel-companion (single signed binary, daemon)              │
        │             │  FsGuard (realpath, policy) · git runner · formatter svc     │
        │             │  index (SQLite: tree, symbols, trigram, embeddings)          │
        │             │  checkpoints (shadow git) · sandboxed runner · MCP client    │
        │             │  keychain · audit log (hash chain) · MCP server              │
        │             └──────────────────────────────────────────────────────────────┘
        └── CLI `vexel` · VS Code / JetBrains / Neovim clients · DevTools panel
```

Package layout (introduced where noted):

| Package | Purpose | Milestone |
|---|---|---|
| `packages/core` | Pure TS: ignore, fence, frontmatter, path policy, pack, tokens, secrets, diff/patch, templates | M1, M18, M42, M43, M55, M87 |
| `packages/protocol` | Typed RPC schemas + versioning | M2, M65 |
| `packages/adapters/*` | Site adapters + conformance | M7, M155–M160 |
| `packages/ui` | Tokens, theme engine, Shadow-DOM components | M29–M31 |
| `packages/extension` | MV3 shell | existing |
| `packages/companion` | Native daemon (replaces `packages/bridge`) | M66; bridge retired at M104 |
| `packages/cli`, `packages/plugin-api`, `packages/testkit`, `packages/docs` | Tooling, SDK, fixtures/canary/perf lab, docs site | M8, M27, M142, M175 |

Key architectural decisions already implied by the plan (each gets an ADR in `docs/adr/`): payload-first response model with heuristic fallback (M49), Native Messaging over open ports (M65), data-only signed selector updates (M188), reviewed-bundle plugins (M141), on-device-only AI (M105).

---

## 4. How the AI agent should execute this plan

### 4.1 Operating rules

1. **Order:** follow the *Depends on* graph. M0.1–M0.2 (security patch) is always first. Milestones in different tracks with satisfied dependencies may run in parallel lanes (see 4.3).
2. **One milestone = one epic branch** (`m<N>-<slug>`), merged via small PRs (≈ one task each). Never batch unrelated milestones in one PR.
3. **TDD always** (RED → GREEN → REFACTOR, AGENTS.md §3A). Bug fixes begin with a reproducing test at the right layer (M25 defines layers).
4. **Validation pyramid before every push**: fmt → typecheck → lint → unit → dom → (browser from M25) → e2e (free port 49152 first) → i18n extract/check → perf gate (from M27) → security harness (from M13).
5. **Update the docs in the same PR** as code: docs are checked against code by tests (docs-match-code).
6. **ADR for expensive-to-reverse decisions**; record measured numbers, not opinions.
7. **Escalate to a human** (stop and ask) for: secrets/credentials, signing certificates, store listing/legal text, breaking stored-data changes without migration, third-party audits and vendor selection, any acceptance criterion that cannot be met within budget.
8. **Do not trust the plan over the code.** If a milestone's assumption is false, fix the milestone document in the same PR and note it in the ledger.

### 4.2 Sizing

| Size | Agent-days | Typical shape |
|---|---|---|
| S | 2 | one module, few tests |
| M | 4 | one subsystem + docs |
| L | 7 | cross-cutting subsystem, ADR, migration |
| XL | 12 | new package/runtime, multi-OS |

An *agent-day* is a focused day of autonomous work including tests, docs and review iterations. Estimates assume the validation pyramid is green; they exclude calendar waits (store review, external audits, signing certificates), which the schedule buffers separately.

### 4.3 Parallel lanes (after Phase 1 foundations)

| Lane | Tracks | Notes |
|---|---|---|
| A — Platform/Infra | ARCH, SEC, COMP, OPS, QA, PERF | owns protocol, companion, CI, perf lab |
| B — Page features | DOM, INPUT, CTX, CODE, THREAD | owns adapter consumers, repair, apply, export |
| C — Experience | UI, A11Y, I18N, SKILL | owns design system, settings, palette UX, skills |
| D — Intelligence/Ecosystem | AI, PLAT, SITE, INTEG, WORK | starts at P3/P4 |

Rule: lanes may only touch shared packages through their owners' APIs; cross-lane changes need an ADR or RFC.

### 4.4 Git and release conventions

Conventional commits (`feat(core):`, `fix(bridge):`, `test(m0): RED SEC-05 …`), changesets for versions (M28), release tags `vX.Y.Z` trigger the release workflow, every release carries SBOM + provenance (M22). Each milestone's release target is in its header table.

---

## 5. Phases


### P0 — Stabilize  (M0, 1 milestone, ~22 agent-days, v0.3.1–v0.3.2)

**Goal.** Make the existing product safe, honest and measurable.

**Exit criteria.**

- All S0/S1 audit findings fixed with regression tests
- Docs, PRIVACY and store listing match behavior
- Security probe script fails closed

**Milestones.** [M0](milestones/M0.md) Hardening — security, correctness, performance, pattern debt (sub-milestones M0.1–M0.9).

### P1 — Foundation & Trust  (M1–M28, 28 milestones, ~165 agent-days, v0.4 – v0.6)

**Goal.** Replace hacks with architecture: shared core, typed protocol, DOM adapter with canaries, a real security/privacy model, and a test/perf/CI platform that makes later speed safe.

**Exit criteria.**

- `@vexel/core`, `@vexel/protocol`, adapter layer in place
- Bridge v2 (paired, workspace-scoped, audited) shipped
- Perf lab + budgets enforced in CI on 3 OSes
- Content script initial payload ≤ 60 kB gzip, AI-Mode only

**Milestones.** [M1](milestones/M1.md) Create @vexel/core: shared pure-TypeScript library, [M2](milestones/M2.md) Typed message protocol (@vexel/protocol) and rpc() client, [M3](milestones/M3.md) Versioned storage layer on chrome.storage with migrations, [M4](milestones/M4.md) Settings system and options page, [M5](milestones/M5.md) Structured logging, diagnostics bundle and feature error boundaries, [M6](milestones/M6.md) Feature registry, lifecycle and kill switches, [M7](milestones/M7.md) DOM Adapter layer v1: GoogleAiModeAdapter, [M8](milestones/M8.md) Real-DOM fixtures and the live canary pipeline, [M9](milestones/M9.md) Locale-independent streaming and completion detection, [M10](milestones/M10.md) Observer hub: one MutationObserver, dirty roots, no polling, [M11](milestones/M11.md) Content bundle diet: loader, lazy chunks, AI-Mode-only activation, [M12](milestones/M12.md) Release v0.4.0: foundation cut, [M13](milestones/M13.md) Threat model, SECURITY.md and security test harness, [M14](milestones/M14.md) Bridge v2 server: router, middleware, versioned API, [M15](milestones/M15.md) Pairing and request authentication (bridge v2), [M16](milestones/M16.md) Explicit workspaces and realpath confinement, [M17](milestones/M17.md) Safe write pipeline: preview, confirm, atomic, undoable, [M18](milestones/M18.md) Secret scanner and pre-send redaction engine, [M19](milestones/M19.md) Hardened git runner and context-safe diffs, [M20](milestones/M20.md) Privacy architecture and the data inventory, [M21](milestones/M21.md) Extension-origin filesystem host (no handles in the page origin), [M22](milestones/M22.md) Supply-chain hardening: pinning, SBOM, provenance, [M23](milestones/M23.md) Skills trust model: pinned installs, preview, quarantine, [M24](milestones/M24.md) Skill index and cache: mtime-keyed, lazy references, [M25](milestones/M25.md) Test architecture: real-browser DOM tests and coverage gates, [M26](milestones/M26.md) Property, fuzz and mutation testing programme, [M27](milestones/M27.md) Performance lab v1: benchmarks, traces, budgets in CI, [M28](milestones/M28.md) CI/CD v2: OS matrix, single version source, gated releases

### P2 — Core Product Excellence  (M29–M64, 36 milestones, ~217 agent-days, v0.7 – v1.0 GA)

**Goal.** Deliver the complete, polished everyday product: design system, accessible palette, bullet-proof paste/attach, context engine, repair v2, apply/diff, virtualization v2, export — and ship 1.0.

**Exit criteria.**

- WCAG 2.2 AA audit clean on all surfaces
- Repair accuracy ≥ 99% on the public corpus
- No data-loss path in paste/save flows
- v1.0 listed on Chrome, Edge, Firefox stores

**Milestones.** [M29](milestones/M29.md) Design tokens as CSS variables and theme engine (light, dark, high-contrast), [M30](milestones/M30.md) Component library: Shadow-DOM primitives (@vexel/ui), [M31](milestones/M31.md) Accessibility foundation: focus, roles, live regions, motion preferences, [M32](milestones/M32.md) Motion system on Web Animations; drop heavy animation dependency, [M33](milestones/M33.md) Notification centre: typed severity, queue, actions, history, [M34](milestones/M34.md) Palette core: headless state machine and split of the monolith, [M35](milestones/M35.md) Palette UX v2: smarter triggers, preview, multi-select, inline chips, [M36](milestones/M36.md) Fuzzy search engine with frecency ranking (worker-based), [M37](milestones/M37.md) Keyboard shortcut system: remappable, conflict-aware, cheat sheet, [M38](milestones/M38.md) Onboarding v2, tips and the Doctor page, [M39](milestones/M39.md) Paste pipeline v2: never lose a paste, [M40](milestones/M40.md) Smart paste: content-type detection, naming, preview, undo, [M41](milestones/M41.md) Attachment manager panel, [M42](milestones/M42.md) Token estimation engine and context budget meter, [M43](milestones/M43.md) Context engine v1: selection, ignore rules, budgets, ordering, [M44](milestones/M44.md) Repo map: tree-sitter outlines for token-efficient context, [M45](milestones/M45.md) Context packs: saved, named, refreshable bundles, [M46](milestones/M46.md) Git context: staged, unstaged, branch and range diffs, [M47](milestones/M47.md) Context formats and collision-safe fencing, [M48](milestones/M48.md) Rich intake: drag-drop, folders, images, screenshots, [M49](milestones/M49.md) Response model: structured turns/blocks and the stream-data spike, [M50](milestones/M50.md) Code repair v2: model-driven, transactional, idempotent, [M51](milestones/M51.md) Repair verification: parser-backed validity and public accuracy corpus, [M52](milestones/M52.md) Code highlighting v2: lazy grammars in a Worker, virtualized long blocks, [M53](milestones/M53.md) Code block toolbar v2: copy variants, wrap, collapse, line numbers, [M54](milestones/M54.md) Save and Apply v2: path inference, conflict detection, diff preview, [M55](milestones/M55.md) Unified diff and patch handling, [M56](milestones/M56.md) Multi-file answers: detect, group, apply all, download zip, [M57](milestones/M57.md) Formatter service v2: queue, cache, deadlines, taxonomy, [M58](milestones/M58.md) Language coverage expansion and generated capability matrix, [M59](milestones/M59.md) Virtualization v2: measured windowing, scroll anchoring, find-in-page safe, [M60](milestones/M60.md) Thread model and navigation rail v2, [M61](milestones/M61.md) Export v2: Markdown, HTML, JSON, PDF, gist, selective turns, [M62](milestones/M62.md) Copy v2: turn, answer, code and prompt-ready copy, [M63](milestones/M63.md) Complete settings UI, per-site toggles, profiles, [M64](milestones/M64.md) Release v1.0.0: GA gates

### P3 — Companion & Workflow Engine  (M65–M104, 40 milestones, ~233 agent-days, v1.1 – v2.0)

**Goal.** Turn Vexel from a page enhancer into a local workflow engine: native companion, safe execution, checkpoints, review/commit flows, skills v2, project rules, MCP.

**Exit criteria.**

- Native Messaging companion GA on macOS/Windows/Linux (x64+arm64)
- Every write is checkpointed and reversible
- Legacy HTTP bridge deprecated
- Skills v2 spec published and compatible with common SKILL.md ecosystems

**Milestones.** [M65](milestones/M65.md) Companion architecture ADR: Native Messaging first, loopback fallback, [M66](milestones/M66.md) Companion runtime: single static binary and daemon skeleton, [M67](milestones/M67.md) Native Messaging installer and registration (all browsers/OSes), [M68](milestones/M68.md) Distribution: Homebrew, winget, Scoop, apt/rpm, signed installers, [M69](milestones/M69.md) Auto-update and protocol compatibility negotiation, [M70](milestones/M70.md) Workspace manager: multi-root, policies, file watching, [M71](milestones/M71.md) Persistent workspace index: tree, symbols, trigram search (SQLite), [M72](milestones/M72.md) Code search from the composer (ripgrep-class), [M73](milestones/M73.md) Companion status app, CLI and `vexel doctor`, [M74](milestones/M74.md) Capability permissions UX and policy enforcement, [M75](milestones/M75.md) Audit log and activity timeline, [M76](milestones/M76.md) Opt-in command runner with allowlists, [M77](milestones/M77.md) Sandboxed execution: OS-level confinement and limits, [M78](milestones/M78.md) Command output to composer: failure-aware attach, [M79](milestones/M79.md) Test runner parsers: vitest, jest, pytest, cargo, go test, [M80](milestones/M80.md) Log and stream tails with filters and redaction, [M81](milestones/M81.md) Checkpoints: shadow-git snapshots and one-click rollback, [M82](milestones/M82.md) Patch pipeline v2: apply, format, verify, auto-revert, [M83](milestones/M83.md) Review changes panel: hunks, accept/reject, commit message, [M84](milestones/M84.md) Git workflow integration: branches, staging, commits, PR text, [M85](milestones/M85.md) Conversation to tasks: checklists, TODO.md, issues, [M86](milestones/M86.md) OS keychain integration for secrets, [M87](milestones/M87.md) Prompt template engine with workspace-aware variables, [M88](milestones/M88.md) Skills v2 specification and compatibility, [M89](milestones/M89.md) Skill authoring: editor, live preview, lint, test-run, [M90](milestones/M90.md) Skills registry client v2: multi-registry, verified publishers, [M91](milestones/M91.md) Context-aware skill suggestions and auto-rules, [M92](milestones/M92.md) Project instructions ingestion: AGENTS.md, CLAUDE.md, .cursorrules, GEMINI.md, [M93](milestones/M93.md) Session modes: Architect, Reviewer, Debugger and custom personas, [M94](milestones/M94.md) Prompt history and versioning, [M95](milestones/M95.md) Workflows: multi-step prompt sequences with human-in-the-loop, [M96](milestones/M96.md) Automation guardrails and terms-of-service compliance review, [M97](milestones/M97.md) MCP client in the companion: connect local servers, [M98](milestones/M98.md) MCP tools as user-invoked context (no autonomous agents), [M99](milestones/M99.md) Vexel as an MCP server, [M100](milestones/M100.md) Live context: watch files and re-attach diffs, [M101](milestones/M101.md) Companion security review and protocol fuzzing, [M102](milestones/M102.md) Cross-platform parity QA and ARM support, [M103](milestones/M103.md) Companion docs, troubleshooting and guided demos, [M104](milestones/M104.md) Release v2.0.0: workflow engine GA, legacy bridge deprecated

### P4 — Intelligence & Memory  (M105–M140, 36 milestones, ~170 agent-days, v2.1 – v2.5)

**Goal.** Private, on-device intelligence: semantic search, thread library, memory, context optimization, verification of AI output, redaction, rich rendering — all opt-in and local.

**Exit criteria.**

- All AI features run on-device or in the companion; zero cloud dependency
- Verification badges catch hallucinated paths/packages in the eval set ≥ 95%
- Resource budgets (CPU/GPU/RAM) documented and enforced

**Milestones.** [M105](milestones/M105.md) On-device AI capability layer, [M106](milestones/M106.md) Local embeddings engine and model manager, [M107](milestones/M107.md) Semantic code search with hybrid ranking, [M108](milestones/M108.md) Thread library: local store, import, dedupe, tags, [M109](milestones/M109.md) Library search: full-text and semantic across history, [M110](milestones/M110.md) Auto titles, summaries and tags (on-device), [M111](milestones/M111.md) Memory notes: user-curated facts with scopes, [M112](milestones/M112.md) Context optimizer: relevance ranking, compression, explanation, [M113](milestones/M113.md) Prompt rewrite assist with diff accept, [M114](milestones/M114.md) Prompt linting: ambiguity, secrets, PII, size, [M115](milestones/M115.md) PII detection and redaction (on-device), [M116](milestones/M116.md) Reversible redaction: restore values in answers locally, [M117](milestones/M117.md) Answer grounding checks: unknown paths, symbols and imports, [M118](milestones/M118.md) Code answer verification in a sandbox, [M119](milestones/M119.md) Package sanity: nonexistent, typosquat and deprecated dependencies, [M120](milestones/M120.md) Security linting of AI code (semgrep-class rules), [M121](milestones/M121.md) Citations and sources panel, [M122](milestones/M122.md) Compare answers: side-by-side and diff views, [M123](milestones/M123.md) Conversation branching view, [M124](milestones/M124.md) Context budget visualizer and long-thread decay warnings, [M125](milestones/M125.md) Thread carry-over: compact state summary for a fresh thread, [M126](milestones/M126.md) Local usage insights and recommendations, [M127](milestones/M127.md) Snippet library: extract and reuse code and prompts, [M128](milestones/M128.md) Knowledge sources: attach local documents with extraction, [M129](milestones/M129.md) Web clipper with consent, [M130](milestones/M130.md) Image intake: OCR, diagram-to-text, annotate, [M131](milestones/M131.md) Voice dictation for the composer, [M132](milestones/M132.md) Read-aloud and audio navigation, [M133](milestones/M133.md) Notebook mode: executable cells from answers, [M134](milestones/M134.md) Data intake: CSV/JSON/Parquet summaries and quick charts, [M135](milestones/M135.md) Diagram rendering: Mermaid, PlantUML, Graphviz, [M136](milestones/M136.md) Math, tables and JSON: rich rendering and tools, [M137](milestones/M137.md) Reading mode and answer actions: TL;DR, outline, extract, [M138](milestones/M138.md) Personalization engine with transparency controls, [M139](milestones/M139.md) Evaluation harness for on-device features, [M140](milestones/M140.md) Release v2.5.0: intelligence suite GA

### P5 — Platform & Ecosystem  (M141–M176, 36 milestones, ~207 agent-days, v2.6 – v3.5)

**Goal.** Open the platform: plugin SDK and store, adapters for other AI chat sites, Firefox/Safari parity, IDE and forge integrations, team/enterprise features, localization at scale.

**Exit criteria.**

- Plugin SDK v1 stable with ≥ 25 community plugins
- 5 site adapters pass the conformance suite
- Firefox and Safari at feature parity (documented gaps only)
- 24+ locales incl. RTL

**Milestones.** [M141](milestones/M141.md) Plugin SDK architecture: sandboxed runtime and capability model, [M142](milestones/M142.md) Plugin API v1: commands, context providers, code actions, panels, [M143](milestones/M143.md) Plugin dev kit: scaffolder, hot reload, test harness, [M144](milestones/M144.md) Plugin store: signing, review, ratings, revocation, [M145](milestones/M145.md) Theme SDK and community themes, [M146](milestones/M146.md) Public API and CLI automation, [M147](milestones/M147.md) Deep links and shareable skill/pack links, [M148](milestones/M148.md) Team skill repositories: git-backed sharing and sync, [M149](milestones/M149.md) Enterprise managed policy: ADMX, plist, JSON templates, [M150](milestones/M150.md) Sustainability: optional offline-verified licensing and sponsorship, [M151](milestones/M151.md) Firefox parity, [M152](milestones/M152.md) Safari Web Extension port, [M153](milestones/M153.md) Chromium family QA: Edge, Brave, Arc, Opera, Vivaldi, [M154](milestones/M154.md) Mobile: responsive UI and touch for supported browsers, [M155](milestones/M155.md) Adapter SDK v2 and conformance suite, [M156](milestones/M156.md) Adapter: Gemini web app, [M157](milestones/M157.md) Adapter: ChatGPT, [M158](milestones/M158.md) Adapter: Claude, [M159](milestones/M159.md) Adapter: Perplexity, [M160](milestones/M160.md) Adapters: Copilot, Mistral, DeepSeek, Grok and a generic heuristic fallback, [M161](milestones/M161.md) Cross-site library and per-site feature matrix, [M162](milestones/M162.md) Release v3.0.0: platform GA, [M163](milestones/M163.md) VS Code extension: send selection and diagnostics, apply from browser, [M164](milestones/M164.md) JetBrains plugin, [M165](milestones/M165.md) Neovim, Emacs and Helix integrations via CLI/LSP-style protocol, [M166](milestones/M166.md) GitHub integration: context buttons, review mode, Actions logs, [M167](milestones/M167.md) GitLab, Bitbucket and Gitea context providers, [M168](milestones/M168.md) Issue tracker providers: Linear, Jira, Notion tasks, [M169](milestones/M169.md) Docs providers: Confluence, Notion, Google Docs, [M170](milestones/M170.md) DevTools panel: console, network and DOM to composer, [M171](milestones/M171.md) Local error capture and crash viewer with opt-in sharing, [M172](milestones/M172.md) Opt-in privacy-preserving aggregate metrics and transparency page, [M173](milestones/M173.md) Localization platform: 24+ locales, RTL, pseudo-localization, [M174](milestones/M174.md) External accessibility audit, VPAT and screen-reader matrix, [M175](milestones/M175.md) Documentation platform v2: versioned docs, API reference, cookbook, [M176](milestones/M176.md) Release v3.5.0: ecosystem GA

### P6 — Maturity & Delight  (M177–M200, 24 milestones, ~119 agent-days, v3.8 – v4.0)

**Goal.** Make it feel inevitable: final performance and motion polish, unified IA, side panel workspace, resilience against DOM drift, external audits, community governance, sustainability, v4.0.

**Exit criteria.**

- p95 interaction latency < 50 ms; CLS = 0 during streaming
- Two independent security audits closed
- LTS + deprecation policy published
- v4.0 GA with staged rollout and rollback drill passed

**Milestones.** [M177](milestones/M177.md) Performance deep-dive I: startup and first interaction, [M178](milestones/M178.md) Performance II: memory, long threads and leak soak, [M179](milestones/M179.md) Performance III: worker offloading and scheduling, [M180](milestones/M180.md) Streaming UX: zero layout shift and render-ahead, [M181](milestones/M181.md) Motion and micro-interaction polish pass, [M182](milestones/M182.md) Design language v2: brand, iconography, empty states, microcopy, [M183](milestones/M183.md) Information architecture: unify surfaces, progressive disclosure, [M184](milestones/M184.md) Side panel workspace, [M185](milestones/M185.md) Omnibox command bar and global quick actions, [M186](milestones/M186.md) Offline-first resilience and self-healing, [M187](milestones/M187.md) Chaos and fuzz testing for DOM drift and failures, [M188](milestones/M188.md) DOM drift defense: signed declarative selector hot-patches, [M189](milestones/M189.md) External security audit #2 and bug bounty, [M190](milestones/M190.md) Independent privacy review and store compliance recheck, [M191](milestones/M191.md) Legal and compliance: licenses, notices, trademark, per-site ToS, [M192](milestones/M192.md) Community: governance, RFC process, contribution ladder, [M193](milestones/M193.md) Support tooling: repro bundles, triage automation, FAQ, [M194](milestones/M194.md) Education: interactive tutorials and workflow cookbook, [M195](milestones/M195.md) Public benchmarks and transparency dashboards, [M196](milestones/M196.md) Maintenance plan: LTS, deprecation policy, drift runbooks, [M197](milestones/M197.md) Data longevity: open formats, exports and migration tests, [M198](milestones/M198.md) Final quality sweep: a11y, i18n, performance, security gates, [M199](milestones/M199.md) v4.0 release candidate: soak, dogfood, staged rollout drills, [M200](milestones/M200.md) Release v4.0.0 GA and retrospective

---

## 6. Release train

| Release | Ships with | Theme |
|---|---|---|
| **v0.3.1** | M0 | Security patch (M0.1–M0.2) then v0.3.2 correctness |
| **v0.4.0** | M12 | Core + adapter foundation |
| **v0.5.0** | M20 | Bridge v2: paired, scoped, audited |
| **v0.6.0** | M28 | Quality platform: perf lab, CI v2 |
| **v0.7.0** | M40 | Design system, accessible palette, shortcuts |
| **v0.8.0** | M52 | Context engine + paste v2 + repair v2 |
| **v0.9.0-rc** | M60 | Apply/diff, virtualization v2, export v2 |
| **v1.0.0** | M64 | General availability |
| **v1.1.0** | M72 | Companion preview (Native Messaging) |
| **v1.2.0** | M80 | Companion GA + safe exec |
| **v1.5.0** | M92 | Checkpoints, review, git flows |
| **v2.0.0** | M104 | Workflow engine: skills v2, rules, MCP |
| **v2.1.0** | M120 | Local AI layer + thread library |
| **v2.5.0** | M140 | Intelligence suite GA |
| **v2.6.0** | M150 | Plugin SDK beta + team repos |
| **v3.0.0** | M162 | Platform GA: SDK, store, multi-site |
| **v3.5.0** | M176 | Ecosystem: IDE/forge integrations, 24 locales |
| **v3.8.0** | M188 | Side panel workspace, drift defense |
| **v4.0.0** | M200 | Maturity release |

Cadence: patch releases as needed (security within SLA, M13); minor releases at the milestones above; majors at v1.0 / v2.0 / v3.0 / v4.0. Beta channel from v0.7; staged rollout (5% → 25% → 100%) from v1.0.

---

## 7. Timeline (single-agent critical path with parallel lanes)

Totals: **201 milestones, ~1133 agent-days of scoped work.** Critical path (longest dependency chain): **~171 agent-days** across 22 milestones. With one agent the plan fits ≈ 4 years including buffers for external waits; with the four lanes above, Phases 1–3 can compress by ~35% and the plan completes in ≈ 3 years. The calendar below is the conservative single-agent plan; each milestone's header shows its window.

| Quarter | Milestones | Focus |
|---|---|---|
| 2027 Q1 | M0–M12 (13) | ARCH; DOM; HARDEN; OPS; PERF; QA; UI |
| 2027 Q2 | M13–M25 (13) | BRIDGE; CODE; CTX; OPS; QA; SEC; SKILL |
| 2027 Q3 | M26–M37 (12) | A11Y; ARCH; CTX; OPS; PERF; QA; UI |
| 2027 Q4 | M38–M50 (13) | CODE; CTX; DOM; INPUT; UI |
| 2028 Q1 | M51–M62 (12) | BRIDGE; CODE; PERF; QA; THREAD |
| 2028 Q2 | M63–M75 (13) | COMP; CTX; OPS; SEC; UI |
| 2028 Q3 | M76–M87 (12) | COMP; SEC; SKILL; WORK |
| 2028 Q4 | M88–M100 (13) | COMP; CTX; INPUT; SEC; SKILL; WORK |
| 2029 Q1 | M101–M112 (12) | AI; CTX; OPS; QA; SEC; THREAD |
| 2029 Q2 | M113–M125 (13) | AI; SEC; THREAD; WORK |
| 2029 Q3 | M126–M137 (12) | A11Y; AI; CTX; INPUT; THREAD; WORK |
| 2029 Q4 | M138–M150 (13) | AI; OPS; PLAT; QA; SEC; SKILL; UI |
| 2030 Q1 | M151–M162 (12) | OPS; QA; SITE; THREAD; UI |
| 2030 Q2 | M163–M175 (13) | A11Y; I18N; INTEG; OPS; QA |
| 2030 Q3 | M176–M187 (12) | OPS; PERF; QA; UI |
| 2030 Q4 | M188–M200 (13) | ARCH; DOM; OPS; QA; SEC |

Critical path: M0 → M1 → M2 → M5 → M6 → M7 → M9 → M10 → M11 → M29 → M30 → M34 → M35 → M74 → M141 → M142 → M143 → M144 → M189 → M198 → M199 → M200

---

## 8. Dependency overview

```mermaid
flowchart LR
  M0[M0 Hardening] --> P1[P1 Foundation & Trust<br/>core · protocol · adapter · bridge v2 · perf lab]
  P1 --> P2[P2 Core Excellence<br/>design system · context · repair v2 · apply · virtualization]
  P2 --> V1((v1.0 GA))
  P2 --> P3[P3 Companion & Workflow<br/>native host · sandbox · checkpoints · skills v2 · MCP]
  P3 --> V2((v2.0))
  P3 --> P4[P4 Intelligence & Memory<br/>on-device AI · library · verification]
  P4 --> P5[P5 Platform & Ecosystem<br/>plugins · adapters · IDE · enterprise]
  P5 --> P6[P6 Maturity & Delight<br/>perf · IA · audits · governance]
  P6 --> V4((v4.0))
  M7[M7 Adapter] --> M49[M49 Response model] --> M50[M50 Repair v2]
  M14[M14 Bridge v2] --> M15[M15 Pairing] & M16[M16 Workspaces] --> M17[M17 Safe write] --> M54[M54 Apply v2]
  M65[M65 Companion ADR] --> M66[M66 Runtime] --> M81[M81 Checkpoints] --> M82[M82 Patch pipeline]
  M141[M141 Plugin runtime] --> M144[M144 Store]
```

Full per-milestone dependencies are in each file's header and in the index below.

---

## 9. Cross-cutting quality bars (enforced in CI as the corresponding milestone lands)

| Area | Bar | Enforced by |
|---|---|---|
| Bundle | Content initial ≤ 60 kB gz (M11); per-feature chunk ≤ 25 kB gz; non-AI pages: 0 nodes/listeners | size-limit, Playwright (M11, M27) |
| Startup | Main-thread at load ≤ 20 ms; first palette open ≤ 50 ms | perf lab (M177) |
| Streaming | ≤ 4 ms p95 per observer delivery; 0 long tasks; CLS = 0 | perf lab (M10, M180) |
| Memory | < 40 MB at 500 turns; soak growth < 5%/h | nightly soak (M178) |
| Search | 100k paths query p95 < 16 ms | benchmark (M36) |
| Repair | Accuracy ≥ 99%, false positives 0 on public corpus | corpus gate (M51) |
| Security | Harness green; no unpinned deps/actions; signed + provenance releases | M13, M22 |
| Privacy | Inventory = runtime keys; no non-loopback egress in bundle | tests (M20) |
| Accessibility | axe 0 serious/critical; keyboard-only paths; external WCAG 2.2 AA audit | M31, M174 |
| i18n | 0 hard-coded strings; 100% catalog completeness; RTL visual tests | M173 |
| Reliability | Every dependency failure has tested degradation | M186–M187 |
| Docs | Docs generated from code and executed in CI | docs-match-code tests |

---

## 10. Top risks

| # | Risk | Likelihood / impact | Mitigation (milestone) |
|---|---|---|---|
| 1 | Google changes AI Mode DOM, breaking features | High / High | Adapter, canary, hotfix channel (M7, M8, M188) |
| 2 | Repair heuristics regress or cannot be made reliable | Med / High | Payload-first model, corpus, parser oracle (M49–M51) |
| 3 | Local attack surface (bridge/companion/plugins) causes a security incident | Med / Critical | M0.1, M13, M15–M17, M74–M77, M101, M141, M189 |
| 4 | Store policy rejection (permissions, remote code, data) | Med / High | Minimal/optional permissions, data-only updates, M190, M191 |
| 5 | Third-party ToS conflict for multi-site/automation | Med / High | Human-in-loop only, ToS reviews (M96, M191) |
| 6 | Bundle/perf bloat as features grow | High / Med | Budgets in CI, lazy chunks, workers (M11, M27, M177–M179) |
| 7 | Native companion install friction | High / Med | Native Messaging, signed installers, Doctor (M65–M68, M73) |
| 8 | On-device AI quality/resource issues | Med / Med | Opt-in, evals, resource governor (M105, M139) |
| 9 | Scope creep from integrations | Med / Med | Plugin API as the integration path; RFC gate (M142, M192) |
| 10 | AI-agent execution drift (misread plan) | Med / Med | Self-contained milestones, ADRs, acceptance tests, human escalation rules (§4.1) |
| 11 | Maintainer/funding sustainability | Med / High | Governance, optional licensing, LTS plan (M150, M192, M196) |
| 12 | Native-toolchain breakage across OS/arch | Med / Med | Parity matrix and nightly CI (M28, M102) |

---

## 11. Decisions that need a human (cannot be settled by the agent alone)

1. **Companion language** (M66): Rust vs Node/Bun single-binary. Agent prepares the benchmark ADR; maintainer chooses.
2. **Licensing/open-core boundary** (M150) and **trademark policy** (M191).
3. **Code-signing certificates** and store developer accounts (M68, M64, M151–M153).
4. **Which additional sites** to support and their ToS posture (M96, M156–M160).
5. **External vendors** for audits (M174, M189, M190) and budget.
6. **Opt-in metrics** (M172): ship at all, or never.
7. **Model choices** for embeddings/NER/OCR (M106, M115, M130): quality vs size trade-offs.

---

## 12. Capacity model

| Phase | Milestones | Agent-days |
|---|---|---|
| P0 Stabilize | 1 | 22 |
| P1 Foundation & Trust | 28 | 165 |
| P2 Core Product Excellence | 36 | 217 |
| P3 Companion & Workflow Engine | 40 | 233 |
| P4 Intelligence & Memory | 36 | 170 |
| P5 Platform & Ecosystem | 36 | 207 |
| P6 Maturity & Delight | 24 | 119 |
| **Total** | **201** | **1133** |

| Track | Agent-days |
|---|---|
| SEC — Security & privacy | 110 |
| OPS — Release, docs, community | 93 |
| UI — Design system & UX | 90 |
| QA — Quality engineering | 71 |
| CTX — Context engine | 69 |
| COMP — Native companion | 68 |
| WORK — Workflow engine | 63 |
| PERF — Performance | 58 |
| SKILL — Skills, prompts, rules | 54 |
| SITE — Multi-site & multi-browser | 53 |
| CODE — Code output: repair, highlight, apply | 52 |
| THREAD — Thread, library, export | 52 |
| AI — On-device intelligence | 50 |
| INPUT — Input, paste, attachments | 46 |
| INTEG — IDE/forge integrations | 41 |
| ARCH — Architecture & shared code | 38 |
| PLAT — Plugin platform | 36 |
| DOM — DOM adapters & drift defense | 30 |
| A11Y — Accessibility | 16 |
| BRIDGE — Bridge v2 (legacy transport) | 14 |
| I18N — Internationalization | 7 |

Buffers: +15% for review iterations, +10% for rework from audits, plus calendar waits for store review (1–3 weeks per major), signing/notarization setup (M68), and external audits (4–8 weeks each).

---

## 13. Success metrics dashboard (all local/aggregate; see M195)

- **Quality:** repair accuracy, false-positive rate, adapter health, crash counters (volunteer diagnostics).
- **Performance:** load cost, INP, CLS, memory, bundle size per release.
- **Security/privacy:** open advisories, audit findings closed, egress test status.
- **Accessibility/i18n:** axe violations, locale completeness.
- **Ecosystem:** plugins, adapters, integrations, contributors.
- **Adoption (public, non-invasive):** store install counts, GitHub stars/issues response time.

---

## 14. Milestone index

| ID | Title | Track | Size | Depends on | Release | Window |
|---|---|---|---|---|---|---|
| [M0](milestones/M0.md) | Hardening: security, correctness, performance, pattern debt | HARDEN | XL | — | v0.3.1 | 2027 Q1 |
| [M1](milestones/M1.md) | Create @vexel/core: shared pure-TypeScript library | ARCH | L | M0 | v0.4.0 | 2027 Q1 |
| [M2](milestones/M2.md) | Typed message protocol (@vexel/protocol) and rpc() client | ARCH | L | M1 | v0.4.0 | 2027 Q1 |
| [M3](milestones/M3.md) | Versioned storage layer on chrome.storage with migrations | ARCH | M | M2 | v0.4.0 | 2027 Q1 |
| [M4](milestones/M4.md) | Settings system and options page | UI | M | M3 | v0.4.0 | 2027 Q1 |
| [M5](milestones/M5.md) | Structured logging, diagnostics bundle and feature error boundaries | QA | M | M2 | v0.4.0 | 2027 Q1 |
| [M6](milestones/M6.md) | Feature registry, lifecycle and kill switches | ARCH | M | M5 | v0.4.0 | 2027 Q1 |
| [M7](milestones/M7.md) | DOM Adapter layer v1: GoogleAiModeAdapter | DOM | XL | M6 | v0.4.0 | 2027 Q1 |
| [M8](milestones/M8.md) | Real-DOM fixtures and the live canary pipeline | QA | L | M7 | v0.4.0 | 2027 Q1 |
| [M9](milestones/M9.md) | Locale-independent streaming and completion detection | DOM | M | M7 | v0.4.0 | 2027 Q1 |
| [M10](milestones/M10.md) | Observer hub: one MutationObserver, dirty roots, no polling | PERF | L | M7, M9 | v0.4.0 | 2027 Q1 |
| [M11](milestones/M11.md) | Content bundle diet: loader, lazy chunks, AI-Mode-only activation | PERF | L | M6, M10 | v0.4.0 | 2027 Q1 |
| [M12](milestones/M12.md) | Release v0.4.0: foundation cut | OPS | M | M1, M2, M3 +8 | v0.4.0 | 2027 Q1 |
| [M13](milestones/M13.md) | Threat model, SECURITY.md and security test harness | SEC | M | M0, M2 | v0.5.0 | 2027 Q2 |
| [M14](milestones/M14.md) | Bridge v2 server: router, middleware, versioned API | BRIDGE | L | M1, M2, M13 | v0.5.0 | 2027 Q2 |
| [M15](milestones/M15.md) | Pairing and request authentication (bridge v2) | SEC | L | M14 | v0.5.0 | 2027 Q2 |
| [M16](milestones/M16.md) | Explicit workspaces and realpath confinement | SEC | L | M14, M1 | v0.5.0 | 2027 Q2 |
| [M17](milestones/M17.md) | Safe write pipeline: preview, confirm, atomic, undoable | CODE | L | M16, M1 | v0.5.0 | 2027 Q2 |
| [M18](milestones/M18.md) | Secret scanner and pre-send redaction engine | SEC | L | M1, M17 | v0.5.0 | 2027 Q2 |
| [M19](milestones/M19.md) | Hardened git runner and context-safe diffs | CTX | M | M14, M16 | v0.5.0 | 2027 Q2 |
| [M20](milestones/M20.md) | Privacy architecture and the data inventory | SEC | M | M3, M13 | v0.5.0 | 2027 Q2 |
| [M21](milestones/M21.md) | Extension-origin filesystem host (no handles in the page origin) | SEC | L | M3, M2, M17 | v0.6.0 | 2027 Q2 |
| [M22](milestones/M22.md) | Supply-chain hardening: pinning, SBOM, provenance | OPS | M | M0 | v0.6.0 | 2027 Q2 |
| [M23](milestones/M23.md) | Skills trust model: pinned installs, preview, quarantine | SKILL | L | M1, M14, M22 | v0.6.0 | 2027 Q2 |
| [M24](milestones/M24.md) | Skill index and cache: mtime-keyed, lazy references | SKILL | M | M1, M14 | v0.6.0 | 2027 Q2 |
| [M25](milestones/M25.md) | Test architecture: real-browser DOM tests and coverage gates | QA | L | M8 | v0.6.0 | 2027 Q2 |
| [M26](milestones/M26.md) | Property, fuzz and mutation testing programme | QA | M | M1, M25 | v0.6.0 | 2027 Q3 |
| [M27](milestones/M27.md) | Performance lab v1: benchmarks, traces, budgets in CI | PERF | L | M10, M11, M25 | v0.6.0 | 2027 Q3 |
| [M28](milestones/M28.md) | CI/CD v2: OS matrix, single version source, gated releases | OPS | L | M22, M25, M27 | v0.6.0 | 2027 Q3 |
| [M29](milestones/M29.md) | Design tokens as CSS variables and theme engine (light, dark, high-contrast) | UI | L | M4, M11 | v0.7.0 | 2027 Q3 |
| [M30](milestones/M30.md) | Component library: Shadow-DOM primitives (@vexel/ui) | UI | XL | M29 | v0.7.0 | 2027 Q3 |
| [M31](milestones/M31.md) | Accessibility foundation: focus, roles, live regions, motion preferences | A11Y | L | M30 | v0.7.0 | 2027 Q3 |
| [M32](milestones/M32.md) | Motion system on Web Animations; drop heavy animation dependency | PERF | M | M30, M31 | v0.7.0 | 2027 Q3 |
| [M33](milestones/M33.md) | Notification centre: typed severity, queue, actions, history | UI | M | M30, M31 | v0.7.0 | 2027 Q3 |
| [M34](milestones/M34.md) | Palette core: headless state machine and split of the monolith | ARCH | XL | M6, M30, M25 | v0.7.0 | 2027 Q3 |
| [M35](milestones/M35.md) | Palette UX v2: smarter triggers, preview, multi-select, inline chips | UI | L | M34, M33 | v0.7.0 | 2027 Q3 |
| [M36](milestones/M36.md) | Fuzzy search engine with frecency ranking (worker-based) | CTX | M | M1, M34 | v0.7.0 | 2027 Q3 |
| [M37](milestones/M37.md) | Keyboard shortcut system: remappable, conflict-aware, cheat sheet | UI | M | M4, M31 | v0.7.0 | 2027 Q3 |
| [M38](milestones/M38.md) | Onboarding v2, tips and the Doctor page | UI | M | M31, M30, M21 | v0.7.0 | 2027 Q4 |
| [M39](milestones/M39.md) | Paste pipeline v2: never lose a paste | INPUT | L | M7, M33 | v0.7.0 | 2027 Q4 |
| [M40](milestones/M40.md) | Smart paste: content-type detection, naming, preview, undo | INPUT | M | M39, M18 | v0.7.0 | 2027 Q4 |
| [M41](milestones/M41.md) | Attachment manager panel | INPUT | M | M39, M30 | v0.8.0 | 2027 Q4 |
| [M42](milestones/M42.md) | Token estimation engine and context budget meter | CTX | M | M1 | v0.8.0 | 2027 Q4 |
| [M43](milestones/M43.md) | Context engine v1: selection, ignore rules, budgets, ordering | CTX | L | M1, M16, M42 | v0.8.0 | 2027 Q4 |
| [M44](milestones/M44.md) | Repo map: tree-sitter outlines for token-efficient context | CTX | L | M43 | v0.8.0 | 2027 Q4 |
| [M45](milestones/M45.md) | Context packs: saved, named, refreshable bundles | CTX | M | M43, M4 | v0.8.0 | 2027 Q4 |
| [M46](milestones/M46.md) | Git context: staged, unstaged, branch and range diffs | CTX | M | M19, M43 | v0.8.0 | 2027 Q4 |
| [M47](milestones/M47.md) | Context formats and collision-safe fencing | CTX | S | M1, M43 | v0.8.0 | 2027 Q4 |
| [M48](milestones/M48.md) | Rich intake: drag-drop, folders, images, screenshots | INPUT | L | M39, M41, M43 | v0.8.0 | 2027 Q4 |
| [M49](milestones/M49.md) | Response model: structured turns/blocks and the stream-data spike | DOM | L | M7, M9 | v0.8.0 | 2027 Q4 |
| [M50](milestones/M50.md) | Code repair v2: model-driven, transactional, idempotent | CODE | XL | M49, M10, M26 | v0.8.0 | 2027 Q4 |
| [M51](milestones/M51.md) | Repair verification: parser-backed validity and public accuracy corpus | QA | L | M50, M44 | v0.8.0 | 2028 Q1 |
| [M52](milestones/M52.md) | Code highlighting v2: lazy grammars in a Worker, virtualized long blocks | CODE | L | M30, M50 | v0.8.0 | 2028 Q1 |
| [M53](milestones/M53.md) | Code block toolbar v2: copy variants, wrap, collapse, line numbers | CODE | M | M30, M52 | v0.9.0-rc | 2028 Q1 |
| [M54](milestones/M54.md) | Save and Apply v2: path inference, conflict detection, diff preview | CODE | L | M17, M53, M43 | v0.9.0-rc | 2028 Q1 |
| [M55](milestones/M55.md) | Unified diff and patch handling | CODE | L | M54 | v0.9.0-rc | 2028 Q1 |
| [M56](milestones/M56.md) | Multi-file answers: detect, group, apply all, download zip | CODE | M | M54, M55 | v0.9.0-rc | 2028 Q1 |
| [M57](milestones/M57.md) | Formatter service v2: queue, cache, deadlines, taxonomy | BRIDGE | L | M14, M16 | v0.9.0-rc | 2028 Q1 |
| [M58](milestones/M58.md) | Language coverage expansion and generated capability matrix | CODE | M | M52, M57 | v0.9.0-rc | 2028 Q1 |
| [M59](milestones/M59.md) | Virtualization v2: measured windowing, scroll anchoring, find-in-page safe | PERF | XL | M10, M25, M27 | v0.9.0-rc | 2028 Q1 |
| [M60](milestones/M60.md) | Thread model and navigation rail v2 | THREAD | M | M7, M59, M31 | v0.9.0-rc | 2028 Q1 |
| [M61](milestones/M61.md) | Export v2: Markdown, HTML, JSON, PDF, gist, selective turns | THREAD | L | M60, M18 | v1.0.0 | 2028 Q1 |
| [M62](milestones/M62.md) | Copy v2: turn, answer, code and prompt-ready copy | THREAD | S | M60, M47 | v1.0.0 | 2028 Q1 |
| [M63](milestones/M63.md) | Complete settings UI, per-site toggles, profiles | UI | M | M4, M30, M33 | v1.0.0 | 2028 Q2 |
| [M64](milestones/M64.md) | Release v1.0.0: GA gates | OPS | L | M12, M28, M31 +8 | v1.0.0 | 2028 Q2 |
| [M65](milestones/M65.md) | Companion architecture ADR: Native Messaging first, loopback fallback | COMP | M | M15, M16, M21 | v1.1.0 | 2028 Q2 |
| [M66](milestones/M66.md) | Companion runtime: single static binary and daemon skeleton | COMP | XL | M65, M14 | v1.1.0 | 2028 Q2 |
| [M67](milestones/M67.md) | Native Messaging installer and registration (all browsers/OSes) | COMP | L | M66 | v1.1.0 | 2028 Q2 |
| [M68](milestones/M68.md) | Distribution: Homebrew, winget, Scoop, apt/rpm, signed installers | OPS | L | M66, M67, M22 | v1.1.0 | 2028 Q2 |
| [M69](milestones/M69.md) | Auto-update and protocol compatibility negotiation | COMP | M | M66, M68 | v1.1.0 | 2028 Q2 |
| [M70](milestones/M70.md) | Workspace manager: multi-root, policies, file watching | COMP | L | M66, M16 | v1.1.0 | 2028 Q2 |
| [M71](milestones/M71.md) | Persistent workspace index: tree, symbols, trigram search (SQLite) | COMP | XL | M70, M44 | v1.1.0 | 2028 Q2 |
| [M72](milestones/M72.md) | Code search from the composer (ripgrep-class) | CTX | M | M71, M36 | v1.1.0 | 2028 Q2 |
| [M73](milestones/M73.md) | Companion status app, CLI and `vexel doctor` | COMP | M | M66, M67 | v1.2.0 | 2028 Q2 |
| [M74](milestones/M74.md) | Capability permissions UX and policy enforcement | SEC | L | M66, M70, M35 | v1.2.0 | 2028 Q2 |
| [M75](milestones/M75.md) | Audit log and activity timeline | SEC | M | M74 | v1.2.0 | 2028 Q2 |
| [M76](milestones/M76.md) | Opt-in command runner with allowlists | COMP | L | M74, M70 | v1.2.0 | 2028 Q3 |
| [M77](milestones/M77.md) | Sandboxed execution: OS-level confinement and limits | SEC | XL | M76 | v1.2.0 | 2028 Q3 |
| [M78](milestones/M78.md) | Command output to composer: failure-aware attach | WORK | M | M76, M47 | v1.2.0 | 2028 Q3 |
| [M79](milestones/M79.md) | Test runner parsers: vitest, jest, pytest, cargo, go test | WORK | M | M78 | v1.2.0 | 2028 Q3 |
| [M80](milestones/M80.md) | Log and stream tails with filters and redaction | WORK | M | M76, M18 | v1.2.0 | 2028 Q3 |
| [M81](milestones/M81.md) | Checkpoints: shadow-git snapshots and one-click rollback | WORK | L | M17, M70 | v1.5.0 | 2028 Q3 |
| [M82](milestones/M82.md) | Patch pipeline v2: apply, format, verify, auto-revert | WORK | L | M81, M55, M76, M57 | v1.5.0 | 2028 Q3 |
| [M83](milestones/M83.md) | Review changes panel: hunks, accept/reject, commit message | WORK | L | M82, M17 | v1.5.0 | 2028 Q3 |
| [M84](milestones/M84.md) | Git workflow integration: branches, staging, commits, PR text | WORK | M | M83, M19 | v1.5.0 | 2028 Q3 |
| [M85](milestones/M85.md) | Conversation to tasks: checklists, TODO.md, issues | WORK | M | M60, M66 | v1.5.0 | 2028 Q3 |
| [M86](milestones/M86.md) | OS keychain integration for secrets | SEC | M | M66 | v1.5.0 | 2028 Q3 |
| [M87](milestones/M87.md) | Prompt template engine with workspace-aware variables | SKILL | L | M1, M70 | v1.5.0 | 2028 Q3 |
| [M88](milestones/M88.md) | Skills v2 specification and compatibility | SKILL | L | M87, M23, M24 | v1.5.0 | 2028 Q4 |
| [M89](milestones/M89.md) | Skill authoring: editor, live preview, lint, test-run | SKILL | L | M88, M87, M30 | v1.5.0 | 2028 Q4 |
| [M90](milestones/M90.md) | Skills registry client v2: multi-registry, verified publishers | SKILL | L | M23, M88 | v1.5.0 | 2028 Q4 |
| [M91](milestones/M91.md) | Context-aware skill suggestions and auto-rules | SKILL | M | M88, M70 | v1.5.0 | 2028 Q4 |
| [M92](milestones/M92.md) | Project instructions ingestion: AGENTS.md, CLAUDE.md, .cursorrules, GEMINI.md | CTX | M | M91, M43 | v1.5.0 | 2028 Q4 |
| [M93](milestones/M93.md) | Session modes: Architect, Reviewer, Debugger and custom personas | SKILL | M | M88, M91 | v2.0.0 | 2028 Q4 |
| [M94](milestones/M94.md) | Prompt history and versioning | INPUT | M | M3, M60 | v2.0.0 | 2028 Q4 |
| [M95](milestones/M95.md) | Workflows: multi-step prompt sequences with human-in-the-loop | WORK | L | M93, M94, M87 | v2.0.0 | 2028 Q4 |
| [M96](milestones/M96.md) | Automation guardrails and terms-of-service compliance review | SEC | S | M95 | v2.0.0 | 2028 Q4 |
| [M97](milestones/M97.md) | MCP client in the companion: connect local servers | COMP | L | M66, M74, M86 | v2.0.0 | 2028 Q4 |
| [M98](milestones/M98.md) | MCP tools as user-invoked context (no autonomous agents) | WORK | M | M97, M35 | v2.0.0 | 2028 Q4 |
| [M99](milestones/M99.md) | Vexel as an MCP server | COMP | M | M97, M71 | v2.0.0 | 2028 Q4 |
| [M100](milestones/M100.md) | Live context: watch files and re-attach diffs | CTX | M | M70, M45 | v2.0.0 | 2028 Q4 |
| [M101](milestones/M101.md) | Companion security review and protocol fuzzing | SEC | L | M66, M77, M97 | v2.0.0 | 2029 Q1 |
| [M102](milestones/M102.md) | Cross-platform parity QA and ARM support | QA | L | M68, M77 | v2.0.0 | 2029 Q1 |
| [M103](milestones/M103.md) | Companion docs, troubleshooting and guided demos | OPS | M | M73, M102 | v2.0.0 | 2029 Q1 |
| [M104](milestones/M104.md) | Release v2.0.0: workflow engine GA, legacy bridge deprecated | OPS | L | M64, M65, M66 +12 | v2.0.0 | 2029 Q1 |
| [M105](milestones/M105.md) | On-device AI capability layer | AI | L | M3, M6 | v2.1.0 | 2029 Q1 |
| [M106](milestones/M106.md) | Local embeddings engine and model manager | AI | L | M105 | v2.1.0 | 2029 Q1 |
| [M107](milestones/M107.md) | Semantic code search with hybrid ranking | CTX | L | M106, M71 | v2.1.0 | 2029 Q1 |
| [M108](milestones/M108.md) | Thread library: local store, import, dedupe, tags | THREAD | L | M3, M61, M20 | v2.1.0 | 2029 Q1 |
| [M109](milestones/M109.md) | Library search: full-text and semantic across history | THREAD | M | M108, M106 | v2.1.0 | 2029 Q1 |
| [M110](milestones/M110.md) | Auto titles, summaries and tags (on-device) | AI | M | M105, M108 | v2.1.0 | 2029 Q1 |
| [M111](milestones/M111.md) | Memory notes: user-curated facts with scopes | AI | M | M108, M92 | v2.1.0 | 2029 Q1 |
| [M112](milestones/M112.md) | Context optimizer: relevance ranking, compression, explanation | CTX | L | M43, M44, M107 | v2.1.0 | 2029 Q1 |
| [M113](milestones/M113.md) | Prompt rewrite assist with diff accept | AI | M | M105, M35 | v2.1.0 | 2029 Q2 |
| [M114](milestones/M114.md) | Prompt linting: ambiguity, secrets, PII, size | SEC | M | M113, M18 | v2.1.0 | 2029 Q2 |
| [M115](milestones/M115.md) | PII detection and redaction (on-device) | SEC | M | M18, M105 | v2.1.0 | 2029 Q2 |
| [M116](milestones/M116.md) | Reversible redaction: restore values in answers locally | SEC | M | M115, M49 | v2.1.0 | 2029 Q2 |
| [M117](milestones/M117.md) | Answer grounding checks: unknown paths, symbols and imports | AI | L | M71, M49 | v2.1.0 | 2029 Q2 |
| [M118](milestones/M118.md) | Code answer verification in a sandbox | AI | L | M77, M117 | v2.1.0 | 2029 Q2 |
| [M119](milestones/M119.md) | Package sanity: nonexistent, typosquat and deprecated dependencies | SEC | M | M117 | v2.1.0 | 2029 Q2 |
| [M120](milestones/M120.md) | Security linting of AI code (semgrep-class rules) | SEC | M | M118 | v2.1.0 | 2029 Q2 |
| [M121](milestones/M121.md) | Citations and sources panel | THREAD | M | M60, M49 | v2.5.0 | 2029 Q2 |
| [M122](milestones/M122.md) | Compare answers: side-by-side and diff views | THREAD | M | M60, M108 | v2.5.0 | 2029 Q2 |
| [M123](milestones/M123.md) | Conversation branching view | THREAD | M | M108, M60 | v2.5.0 | 2029 Q2 |
| [M124](milestones/M124.md) | Context budget visualizer and long-thread decay warnings | THREAD | M | M42, M60 | v2.5.0 | 2029 Q2 |
| [M125](milestones/M125.md) | Thread carry-over: compact state summary for a fresh thread | WORK | M | M124, M110, M111 | v2.5.0 | 2029 Q2 |
| [M126](milestones/M126.md) | Local usage insights and recommendations | AI | S | M91, M108 | v2.5.0 | 2029 Q3 |
| [M127](milestones/M127.md) | Snippet library: extract and reuse code and prompts | INPUT | M | M108, M53 | v2.5.0 | 2029 Q3 |
| [M128](milestones/M128.md) | Knowledge sources: attach local documents with extraction | CTX | L | M71, M106 | v2.5.0 | 2029 Q3 |
| [M129](milestones/M129.md) | Web clipper with consent | INPUT | M | M48, M18 | v2.5.0 | 2029 Q3 |
| [M130](milestones/M130.md) | Image intake: OCR, diagram-to-text, annotate | INPUT | M | M48, M105 | v2.5.0 | 2029 Q3 |
| [M131](milestones/M131.md) | Voice dictation for the composer | INPUT | M | M105, M31 | v2.5.0 | 2029 Q3 |
| [M132](milestones/M132.md) | Read-aloud and audio navigation | A11Y | S | M131, M60 | v2.5.0 | 2029 Q3 |
| [M133](milestones/M133.md) | Notebook mode: executable cells from answers | WORK | L | M77, M53 | v2.5.0 | 2029 Q3 |
| [M134](milestones/M134.md) | Data intake: CSV/JSON/Parquet summaries and quick charts | INPUT | M | M43, M133 | v2.5.0 | 2029 Q3 |
| [M135](milestones/M135.md) | Diagram rendering: Mermaid, PlantUML, Graphviz | THREAD | M | M52, M49 | v2.5.0 | 2029 Q3 |
| [M136](milestones/M136.md) | Math, tables and JSON: rich rendering and tools | THREAD | M | M52, M49 | v2.5.0 | 2029 Q3 |
| [M137](milestones/M137.md) | Reading mode and answer actions: TL;DR, outline, extract | AI | M | M105, M60 | v2.5.0 | 2029 Q3 |
| [M138](milestones/M138.md) | Personalization engine with transparency controls | AI | M | M111, M126 | v2.5.0 | 2029 Q4 |
| [M139](milestones/M139.md) | Evaluation harness for on-device features | QA | M | M110, M115, M117, M120 | v2.5.0 | 2029 Q4 |
| [M140](milestones/M140.md) | Release v2.5.0: intelligence suite GA | OPS | L | M104, M105, M106 +8 | v2.5.0 | 2029 Q4 |
| [M141](milestones/M141.md) | Plugin SDK architecture: sandboxed runtime and capability model | PLAT | XL | M34, M74, M30 | v2.6.0 | 2029 Q4 |
| [M142](milestones/M142.md) | Plugin API v1: commands, context providers, code actions, panels | PLAT | L | M141, M34 | v2.6.0 | 2029 Q4 |
| [M143](milestones/M143.md) | Plugin dev kit: scaffolder, hot reload, test harness | PLAT | M | M142 | v2.6.0 | 2029 Q4 |
| [M144](milestones/M144.md) | Plugin store: signing, review, ratings, revocation | PLAT | L | M143, M22 | v2.6.0 | 2029 Q4 |
| [M145](milestones/M145.md) | Theme SDK and community themes | UI | M | M29, M142 | v2.6.0 | 2029 Q4 |
| [M146](milestones/M146.md) | Public API and CLI automation | PLAT | M | M142, M66 | v2.6.0 | 2029 Q4 |
| [M147](milestones/M147.md) | Deep links and shareable skill/pack links | PLAT | S | M88, M45 | v2.6.0 | 2029 Q4 |
| [M148](milestones/M148.md) | Team skill repositories: git-backed sharing and sync | SKILL | L | M90, M88 | v2.6.0 | 2029 Q4 |
| [M149](milestones/M149.md) | Enterprise managed policy: ADMX, plist, JSON templates | SEC | L | M4, M74 | v2.6.0 | 2029 Q4 |
| [M150](milestones/M150.md) | Sustainability: optional offline-verified licensing and sponsorship | OPS | M | M149 | v2.6.0 | 2029 Q4 |
| [M151](milestones/M151.md) | Firefox parity | SITE | L | M65, M28, M11 | v3.0.0 | 2030 Q1 |
| [M152](milestones/M152.md) | Safari Web Extension port | SITE | L | M151 | v3.0.0 | 2030 Q1 |
| [M153](milestones/M153.md) | Chromium family QA: Edge, Brave, Arc, Opera, Vivaldi | QA | M | M151 | v3.0.0 | 2030 Q1 |
| [M154](milestones/M154.md) | Mobile: responsive UI and touch for supported browsers | UI | L | M30, M151 | v3.0.0 | 2030 Q1 |
| [M155](milestones/M155.md) | Adapter SDK v2 and conformance suite | SITE | L | M7, M49, M8 | v3.0.0 | 2030 Q1 |
| [M156](milestones/M156.md) | Adapter: Gemini web app | SITE | L | M155 | v3.0.0 | 2030 Q1 |
| [M157](milestones/M157.md) | Adapter: ChatGPT | SITE | L | M155 | v3.0.0 | 2030 Q1 |
| [M158](milestones/M158.md) | Adapter: Claude | SITE | L | M155 | v3.0.0 | 2030 Q1 |
| [M159](milestones/M159.md) | Adapter: Perplexity | SITE | M | M155 | v3.0.0 | 2030 Q1 |
| [M160](milestones/M160.md) | Adapters: Copilot, Mistral, DeepSeek, Grok and a generic heuristic fallback | SITE | L | M155 | v3.0.0 | 2030 Q1 |
| [M161](milestones/M161.md) | Cross-site library and per-site feature matrix | THREAD | M | M108, M156, M157, M158 | v3.0.0 | 2030 Q1 |
| [M162](milestones/M162.md) | Release v3.0.0: platform GA | OPS | L | M144, M146, M149 +5 | v3.0.0 | 2030 Q1 |
| [M163](milestones/M163.md) | VS Code extension: send selection and diagnostics, apply from browser | INTEG | L | M146, M82 | v3.5.0 | 2030 Q2 |
| [M164](milestones/M164.md) | JetBrains plugin | INTEG | L | M163 | v3.5.0 | 2030 Q2 |
| [M165](milestones/M165.md) | Neovim, Emacs and Helix integrations via CLI/LSP-style protocol | INTEG | M | M146 | v3.5.0 | 2030 Q2 |
| [M166](milestones/M166.md) | GitHub integration: context buttons, review mode, Actions logs | INTEG | L | M158, M84, M86 | v3.5.0 | 2030 Q2 |
| [M167](milestones/M167.md) | GitLab, Bitbucket and Gitea context providers | INTEG | M | M166 | v3.5.0 | 2030 Q2 |
| [M168](milestones/M168.md) | Issue tracker providers: Linear, Jira, Notion tasks | INTEG | M | M85, M142 | v3.5.0 | 2030 Q2 |
| [M169](milestones/M169.md) | Docs providers: Confluence, Notion, Google Docs | INTEG | M | M168, M128 | v3.5.0 | 2030 Q2 |
| [M170](milestones/M170.md) | DevTools panel: console, network and DOM to composer | INTEG | M | M48, M18 | v3.5.0 | 2030 Q2 |
| [M171](milestones/M171.md) | Local error capture and crash viewer with opt-in sharing | QA | M | M5, M20 | v3.5.0 | 2030 Q2 |
| [M172](milestones/M172.md) | Opt-in privacy-preserving aggregate metrics and transparency page | QA | M | M171, M20 | v3.5.0 | 2030 Q2 |
| [M173](milestones/M173.md) | Localization platform: 24+ locales, RTL, pseudo-localization | I18N | L | M28 | v3.5.0 | 2030 Q2 |
| [M174](milestones/M174.md) | External accessibility audit, VPAT and screen-reader matrix | A11Y | L | M31, M64 | v3.5.0 | 2030 Q2 |
| [M175](milestones/M175.md) | Documentation platform v2: versioned docs, API reference, cookbook | OPS | L | M64 | v3.5.0 | 2030 Q2 |
| [M176](milestones/M176.md) | Release v3.5.0: ecosystem GA | OPS | M | M162, M163, M166 +3 | v3.5.0 | 2030 Q3 |
| [M177](milestones/M177.md) | Performance deep-dive I: startup and first interaction | PERF | L | M27, M11 | v3.8.0 | 2030 Q3 |
| [M178](milestones/M178.md) | Performance II: memory, long threads and leak soak | PERF | L | M59, M27 | v3.8.0 | 2030 Q3 |
| [M179](milestones/M179.md) | Performance III: worker offloading and scheduling | PERF | L | M177, M36, M52 | v3.8.0 | 2030 Q3 |
| [M180](milestones/M180.md) | Streaming UX: zero layout shift and render-ahead | UI | M | M50, M179 | v3.8.0 | 2030 Q3 |
| [M181](milestones/M181.md) | Motion and micro-interaction polish pass | UI | M | M32, M180 | v3.8.0 | 2030 Q3 |
| [M182](milestones/M182.md) | Design language v2: brand, iconography, empty states, microcopy | UI | L | M181, M173 | v3.8.0 | 2030 Q3 |
| [M183](milestones/M183.md) | Information architecture: unify surfaces, progressive disclosure | UI | L | M63, M182 | v3.8.0 | 2030 Q3 |
| [M184](milestones/M184.md) | Side panel workspace | UI | L | M183, M108, M45 | v3.8.0 | 2030 Q3 |
| [M185](milestones/M185.md) | Omnibox command bar and global quick actions | UI | M | M184, M37 | v3.8.0 | 2030 Q3 |
| [M186](milestones/M186.md) | Offline-first resilience and self-healing | QA | M | M38, M5 | v3.8.0 | 2030 Q3 |
| [M187](milestones/M187.md) | Chaos and fuzz testing for DOM drift and failures | QA | M | M186, M26, M8 | v3.8.0 | 2030 Q3 |
| [M188](milestones/M188.md) | DOM drift defense: signed declarative selector hot-patches | DOM | L | M8, M155 | v3.8.0 | 2030 Q4 |
| [M189](milestones/M189.md) | External security audit #2 and bug bounty | SEC | L | M101, M141, M144 | v4.0.0 | 2030 Q4 |
| [M190](milestones/M190.md) | Independent privacy review and store compliance recheck | SEC | M | M20, M172 | v4.0.0 | 2030 Q4 |
| [M191](milestones/M191.md) | Legal and compliance: licenses, notices, trademark, per-site ToS | OPS | S | M96, M150 | v4.0.0 | 2030 Q4 |
| [M192](milestones/M192.md) | Community: governance, RFC process, contribution ladder | OPS | M | M175 | v4.0.0 | 2030 Q4 |
| [M193](milestones/M193.md) | Support tooling: repro bundles, triage automation, FAQ | OPS | M | M171, M175 | v4.0.0 | 2030 Q4 |
| [M194](milestones/M194.md) | Education: interactive tutorials and workflow cookbook | OPS | M | M175, M95 | v4.0.0 | 2030 Q4 |
| [M195](milestones/M195.md) | Public benchmarks and transparency dashboards | QA | M | M51, M139, M27 | v4.0.0 | 2030 Q4 |
| [M196](milestones/M196.md) | Maintenance plan: LTS, deprecation policy, drift runbooks | OPS | S | M192, M188 | v4.0.0 | 2030 Q4 |
| [M197](milestones/M197.md) | Data longevity: open formats, exports and migration tests | ARCH | M | M3, M108 | v4.0.0 | 2030 Q4 |
| [M198](milestones/M198.md) | Final quality sweep: a11y, i18n, performance, security gates | QA | L | M177, M178, M179 +3 | v4.0.0 | 2030 Q4 |
| [M199](milestones/M199.md) | v4.0 release candidate: soak, dogfood, staged rollout drills | OPS | M | M198 | v4.0.0 | 2030 Q4 |
| [M200](milestones/M200.md) | Release v4.0.0 GA and retrospective | OPS | M | M199 | v4.0.0 | 2030 Q4 |

---

## 15. Appendix

### A. Glossary

- **Adapter** — the only module that knows a site's DOM; exposes composer, turns, code blocks, streaming state.
- **ResponseModel** — structured turns/blocks derived from the page (with provenance: authoritative vs reconstructed).
- **Companion** — native daemon (Native Messaging) that owns filesystem, git, index, sandbox, MCP, keychain.
- **Workspace** — a user-registered directory with policy; the unit of trust.
- **Capability** — a named permission (`fs.read`, `fs.write`, `exec`, …) granted per workspace.
- **Checkpoint** — shadow-git snapshot taken before multi-file apply or command runs.
- **Canary** — scheduled live-site test that detects DOM drift.
- **Pack** — saved named context selection.

### B. Finding IDs

M0 uses stable IDs (`SEC-xx`, `BUG-xx`, `PERF-xx`, `PAT-xx`, `PRIV-xx`). Later milestones reference them in "Audit findings addressed" so progress is traceable from defect to fix to test.

### C. Assumptions that must be re-verified at start

- Google AI Mode DOM anchors listed in M7 still exist (run the canary first).
- Browser APIs relied on (Native Messaging, side panel, offscreen documents, built-in AI APIs, content-visibility) remain available; adjust milestones through RFC if not.
- pnpm 12.x / Node 22+ toolchain remains current; pin and update through M22/M28.
