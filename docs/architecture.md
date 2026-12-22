# Vexel architecture overview (generated)

The first public architecture overview (M12): the layered system around an AI chat page, with diagrams of core/protocol/adapter/hub and the measured seams. Every number below is parsed from the live modules and manifests by `scripts/generate-architecture-doc.ts`; the docs-match test (packages/testkit/test/release-cut.test.ts) re-renders this file byte-for-byte. Regenerate after any structural change. The durable design rules live in ROADMAP.md §3; the package-level map for agents lives in AGENTS.md.

Measured state of the tree: 229,566 lines of TypeScript across 10 workspace packages.

## The system in one diagram

```
                    ┌────────────────────────── Browser ──────────────────────────┐
  AI chat page      │  content loader (AI-Mode/adapter gate, tiny chunk)           │
  (Google AI Mode,  │   └─ boot.ts ─ FeatureHost ─ VEXEL_FEATURES (registry)       │
  gemini, chatgpt,  │        ▲ ObserverHub (one MutationObserver, dirty roots)     │
  claude, …)        │        ▲ SiteAdapter ─ the ONLY code that knows the DOM      │
        ▲           │  background worker ── typed RPC (@vexel/protocol catalog)    │
        │ DOM       │  extension pages: options · side panel · fs-host · vault     │
        │           │  plugin sandboxes (workers, capability-gated, M141+)         │
        │           └───────────────┬──────────────────────────────────────────────┘
        │              Native Messaging (stdio)  /  loopback+HMAC fallback      
        │           ┌───────────────▼──────────────────────────────────────────────┐
        │           │  vexel-companion (single signed binary, daemon)              │
        │           │  FsGuard (realpath+policy) · git runner · formatter svc      │
        │           │  index (SQLite) · checkpoints (shadow git) · sandboxed exec  │
        │           │  keychain · audit log (hash chain) · MCP client + server     │
        │           └──────────────────────────────────────────────────────────────┘
        └─ CLI `vexel` · VS Code / JetBrains / Neovim clients · DevTools panel
```

## Packages

| Package | Purpose | src files | src LOC |
|---|---|---:|---:|
| `@vexel/bridge` | (no ROADMAP §3 row — see the plan) | 29 | 12,581 |
| `@vexel/companion` | Native daemon (replaces `packages/bridge`) | 48 | 16,203 |
| `@vexel/core` | Pure TS: ignore, fence, frontmatter, path policy, pack, tokens, secrets, diff/patch, templates | 96 | 52,743 |
| `@vexel/extension` | MV3 shell | 323 | 106,174 |
| `@vexel/plugin-api` | Tooling, SDK, fixtures/canary/perf lab, docs site | 7 | 1,062 |
| `@vexel/plugin-docs` | (no ROADMAP §3 row — see the plan) | 1 | 311 |
| `@vexel/plugin-trackers` | (no ROADMAP §3 row — see the plan) | 1 | 329 |
| `@vexel/protocol` | Typed RPC schemas + versioning | 6 | 4,668 |
| `@vexel/testkit` | M8 (@vexel/testkit): DOM fixture corpus tooling — sanitizer, privacy filter, sidecar contracts, drift canary and the capture CLI. | 109 | 29,271 |
| `@vexel/ui` | Tokens, theme engine, Shadow-DOM components | 29 | 6,224 |

## The four seams the plan names

- **core** — the pure TypeScript library (zero runtime dependencies, no `node:` or DOM imports): ignore, fence, frontmatter, path policy, pack, tokens, secrets, diff/patch, templates, and every later pure engine (repair, context, knowledge, plugins). Thin shells consume it.
- **protocol** — the typed RPC seam: 121 catalog methods with schema-validated payloads, per-method size caps and timeouts, sender verification (`sender.id === chrome.runtime.id`, origin allowlist) and the CONTEXT_INVALIDATED contract.
- **adapter** — the only code that knows a site's DOM: 10 adapters (google-ai-mode, gemini, chatgpt, claude, perplexity, copilot, mistral, deepseek, grok, generic) behind one registry, with the conformance suite and the drift canary.
- **hub** — the FeatureHost: 53 registered features (27 with explicit kill switches), one MutationObserver with dirty roots, no polling; every feature disposes on CONTEXT_INVALIDATED.

## Storage (the M3 versioned facade)

29 documented keys across five namespaces, each behind `defineStore({key, version, schema, migrations})` with per-namespace byte budgets and the M20 sealed-envelope discipline for user content. The v0.3.x → v0.4.0 upgrade path is pinned by the M12 upgrade matrix (`packages/testkit/src/extension-upgrade/`).

| Namespace budget | Bytes |
|---|---:|
| `settings` | 65,536 |
| `profiles` | 32,768 |
| `recents` | 65,536 |
| `cache` | 2,097,152 |
| `skillSuggest` | 16,384 |
| `secretsRef` | 16,384 |
| `history` | 8,388,608 |
| `aiModels` | 16,384 |
| `library` | 16,777,216 |
| `snippets` | 16,777,216 |
| `memoryNotes` | 262,144 |
| `personalization` | 65,536 |
| `embeddings` | 4,194,304 |
| `rewriteFeedback` | 16,384 |
| `tutorials` | 16,384 |
| `sessionModes` | 16,384 |
| `workflowRuns` | 524,288 |
| `securityLint` | 16,384 |
| `carryover` | 65,536 |
| `usageInsights` | 65,536 |
| `contextPacks` | 524,288 |
| `importedWorkflows` | 262,144 |
| `session` | 131,072 |

## Trust boundaries

- Workspace registration + realpath confinement (M16) and the shared deny policy on every write path (SEC-11); the fs-host document owns handles in the extension origin (M21).
- Capabilities are named, granted per workspace and enforced before use (M74); every sensitive step lands in the hash-chained audit log (M75); command execution is allowlisted (M76) and OS-confined (M77).
- Nothing leaves the device except what the user sends to their chosen assistant; the privacy inventory is enforced by tests (PRIV-01).

## Delivery pipeline

The validation pyramid before every push (ROADMAP §4.1 rule 4), each step a root script: `pnpm fmt:check` → `pnpm typecheck` → `pnpm lint` → `pnpm test:unit` → `pnpm test:dom` → `pnpm test:ui-dom` → `pnpm test:contracts` → `pnpm test:e2e` → `pnpm i18n:check` → `pnpm bench` → `pnpm release:verify`. Budgets live in `docs/bundle-budgets.md` and fail CI on regression (M27); releases gate on every check and attach SBOM + provenance (M22/M28).
