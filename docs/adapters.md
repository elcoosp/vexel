# Site adapters — the M7 contract

Generated from `packages/extension/src/adapters/types.ts` and
`milestones/M7.md`. This page is the conformance checklist that M155
("Adapter SDK v2 and conformance suite") will enforce mechanically.

## The rule

An adapter is **the only code allowed to know a site's DOM**. Everything else
consumes the `SiteAdapter` interface over `FeatureContext.adapter` or the
adapter's exported selector constants — never raw site literals. The
hard-failing `no-obfuscated-selectors` guard
(`packages/extension/test/unit/no-obfuscated-selectors.test.ts`) proves the
invariant on every push: zero Google-specific selector literals outside
`src/adapters/google-ai-mode/`.

## Interface (v1)

| Method | Returns | Notes |
|---|---|---|
| `detect()` | `boolean` | URL params (`udm=50`, `atvm=1`) first, then a structural probe (turn anchor, composer plate, or `form[role=search]` + editable). Backs the M6 feature `when` predicates — non-AI-Mode Google pages stay untouched. |
| `composer()` | `AdapterResult<HTMLElement>` | Composer editable via the plate anchor; falls back to the semantic `form[role=search]` path. |
| `submitButton()` | `AdapterResult<HTMLElement>` | Found structurally (plate/form button) — **never** by localized `aria-label` text (locale-neutral rule). |
| `turns()` | `AdapterTurn[]` | `{ root, user, answer, complete }` oldest first; `complete` = `data-complete="true"` or a following `[data-zzy="1"]` marker. |
| `codeCards(root?)` | `AdapterCodeCard[]` | `pre>code` blocks with their card container and `language-*` tag. |
| `isStreaming()` | `boolean` | Shared mutation-quiescence tracker (BUG-08, locale-independent). |
| `scrollRoot()` | `AdapterResult` | The thread's scrolling container. |
| `onTurnsChanged(cb)` | `() => void` | Mutation subscription; M10's observer hub replaces this seam. |
| `health()` | `AdapterHealth` | Anchor-resolution ledger: per-anchor `primary`/`fallback`/`missing` + score. Read by the M5 diagnostics and the M8 canary. |
| `dispose()` | `void` | Disconnects the tracker + observer, resets the ledger. |

`AdapterResult.confidence` is the degradation contract: `primary` = the
documented anchor resolved, `fallback` = the generic semantic path resolved,
`missing` = nothing resolved. Features must degrade, never crash, on
`missing` — pinned by the adapter's mutation test (anchors stripped from a
fixture still produce null-valued results).

## Conformance checklist (M155 seed)

1. **Zero site-specific selector literals outside the adapter package** —
   guard test green.
2. **Locale neutrality** — no visible text, no `aria-label` text matching;
   roles, relationships and attribute presence only.
3. **Every query returns a `Result` with confidence** — and `health()`
   reports ≥ 90% anchor resolution on the fixture set
   (`test/dom/google-ai-mode-adapter.test.ts`).
4. **Mutation test** — randomly removing anchors degrades results, never
   throws.
5. **Lightweight handles** — no element caching; observation goes through
   `onTurnsChanged` (M10 will own the single observer).
6. **Fallback provenance** — every non-semantic entry in `selectors.ts`
   documents *why* it exists and a `date verified` stamp against the live
   corpus; the canary (M8) refreshes the stamps.
7. **Degrade, don't crash** — a missing anchor yields `missing`, and the
   feature either skips or falls back; the leak harness proves disposal
   stays clean.

## Files

- `packages/extension/src/adapters/types.ts` — the `SiteAdapter` contract.
- `packages/extension/src/adapters/google-ai-mode/selectors.ts` — the
  provenance-carrying selector table (`@vexel-adapter-selector` allowlist).
- `packages/extension/src/adapters/google-ai-mode/index.ts` —
  `createGoogleAiModeAdapter()`, `detectAiModeFromUrl()`, the
  `setActiveAdapter()`/`getActiveAdapter()` seam features consume.

## SDK v2 — capability flags, conformance and the feature matrix (M155)

Generated from `packages/extension/src/adapters/v2/` and `milestones/M155.md`.
The v2 SDK wraps the v1 contract with frozen **capability flags** and runs
every adapter through the **conformance suite** — the checklist above,
enforced mechanically.

### Capability flags

`composer`, `attachments`, `streaming`, `code model`, `history`. The v2 shim
`toV2(adapter)` infers the flags structurally from the v1 contract (an
optional-seam presence check — a shim can never claim more than its object
implements); `defineAdapter(meta, impl)` freezes an explicit declaration for
v2-native adapters, and the conformance suite holds the declaration against
the implementation. Features consult the flags instead of feature-detecting
on every call.

### Conformance suite

`runConformance(adapter)` executes the nine rules (detect, composer, submit,
turn shape, turn state, streaming, health ledger, capability honesty,
idempotent dispose) over the adapter's own API against whatever fixture the
adapter was constructed with — the M8 corpus (`packages/testkit/fixtures`)
for the real adapter, synthetic fixtures for the self-tests. Failures answer
the rule id, the expected/actual pair and a fix hint
(`formatConformanceDiagnostics`); the suite never throws. The suite
self-tests live in `packages/extension/test/unit/adapter-conformance.test.ts`.

### Feature matrix (generated — docs-match-code)

The rows below are pinned byte-wise against `buildAdapterFeatureMatrix` +
`renderMatrixMarkdown` by the unit suite; regenerate by re-running the
generator (the same discipline as the settings doc and the language matrix).

| Adapter | composer | attachments | streaming | code model | history |
|---|---|---|---|---|---|
| `google-ai-mode` | yes | yes | yes | yes | no |
| `gemini` | yes | yes | yes | yes | no |
| `chatgpt` | yes | yes | yes | yes | no |
| `claude` | yes | yes | yes | yes | no |
| `perplexity` | yes | yes | yes | yes | no |
| `copilot` | yes | no | yes | no | no |
| `mistral` | yes | no | yes | no | no |
| `deepseek` | yes | no | yes | no | no |
| `grok` | yes | no | yes | no | no |
| `generic` | yes | no | no | no | no |

The M160 long-tail rows are the milestone's **minimal feature sets**: the
composer, turns and code-card seams only — the M41 attachments and M49
response-model seams stay absent, so the v2 inference (and the generic
adapter's explicit declaration) reads honestly. `generic` declares
`streaming: no` even though `isStreaming()` exists: without a site's
completion vocabulary the honest answer is the abstain, not a hope.

### The adapter registry (M156/M157/M158/M159/M160)

`detectAdapterFromUrl(href)` is the ONE host→adapter dispatch rule:
`gemini.google.com` (the whole app host, `/u/<n>/` account paths included)
→ `gemini`, `chatgpt.com` (plus the legacy `chat.openai.com` redirect host)
→ `chatgpt`, `claude.ai` → `claude`, `perplexity.ai` → `perplexity`,
`copilot.microsoft.com` → `copilot`, `chat.mistral.ai` → `mistral`,
`chat.deepseek.com` → `deepseek`, `grok.com` → `grok`, and the AI Mode URL
vocabulary (`udm=50` / `atvm=1` on `/search`) → `google-ai-mode`. Unknown
hosts answer null — dormant, never a guessed adapter. `createAdapterForPage(opts)`
constructs the registered adapter for the page; `boot.ts` registers it as
the active adapter, and the M6 feature `when` predicates follow its
`detect()`, so paste / palette / repair / export enable on the new sites
without per-feature changes. The content loader keeps its own copy of the
host table (a classic script cannot import) and the loader-activation
suite pins both implementations against the same cases.

The M160 generic fallback is the ONE exception to "unknown hosts answer
null": `createAdapterForPage({ originGranted: true })` dispatches the
composer-only heuristic adapter for an explicitly granted origin — the
site-access ledger verdict ("New origins require explicit permission").
The grant is an exact-host match, so the fallback can never shadow a
known adapter host (the table is consulted first).

### Site access — the M160 permission flow

Default install stays dormant on every origin the manifest does not
already match. `optional_host_permissions` (`https://*/*`, `http://*/*`)
makes any origin REQUESTABLE; `chrome.permissions.request` carries the
per-origin prompt from the extension pages, a grant persists the ledger
(`vexel:site-access:v1` + the flat hosts index the classic-script loader
reads) and dynamically registers the content loader for exactly that
origin (`chrome.scripting.registerContentScripts`), and revoke unwinds
all three steps. A denial writes nothing (fail-closed); a lost ledger is
corroborated by the browser permission state, so the user's grant stands
until revoked. The pure decision table lives in
`adapters/origin-permissions.ts` (host normalization, grant/revoke plans,
64-grant cap, fail-closed parse); the chrome-port orchestration lives in
`adapters/site-access.ts`.

The canary (M8) dispatches on the fixture sidecars' `adapter` field — a
sidecar without the field is a google-ai-mode fixture (the whole pre-M156
corpus). The gemini, chatgpt, claude and perplexity corpora are GENERATED;
their selector tables stamp every anchor `pending live canary
(M156/M157/M158/M159)` until the first live drill refreshes the provenance
(the M8 capture workflow against the live sites). Perplexity citation
note (M159): each answer's sources tray is a semantic list with links
INSIDE the answer body, so the shared M49 walker's list-with-links rule
yields the ordered citation blocks (text + href) the M121 citations panel
renders — the adapter resolves the tray anchor per turn into the health
ledger instead of running a citation-specific walk.

Payload budget note (M158/M159, ADR 0056): boot.js sits at the plan-pinned
60 kB M11 initial-payload budget, so the NEW adapters ride the M11
lazy-chunk pattern — claude and perplexity resolve through `import()` and
load as on-demand chunks (~2.3 kB gz each) on their own hosts only, while
`createAdapterForPage` answers `SiteAdapter | Promise<SiteAdapter>` and
callers `await` it (awaiting a sync adapter is free). gemini and chatgpt
stay bundled from M156/M157; the google-ai-mode default stays static, so
the live-injected AI-Mode path pays no chunk fetch.

ChatGPT affordance note: the M9 COUNT rule (idle shape = exactly one
action button) does NOT transfer — the chatgpt composer permanently hosts
extra tools (mic, model pickers), so the affordance reads the app's own
semantic stop/send hooks (`data-testid="stop-button"` /
`data-testid="send-button"`) instead: role-and-position by app-owned
semantic attribute, still never label text.

### Standardized health

`standardHealth(adapter, health)` projects every adapter's raw M7 ledger
onto one `AdapterHealthReport` with the M7 bands: score ≥ 0.9 `healthy`,
≥ 0.5 `degraded`, else `broken`.

### Files

- `packages/extension/src/adapters/v2/contract.ts` — the capability
  vocabulary, `toV2`, `defineAdapter`, `standardHealth`.
- `packages/extension/src/adapters/v2/conformance.ts` — the rule set, the
  verdict and the diagnostics formatter.
- `packages/extension/src/adapters/v2/matrix.ts` — the generated matrix.
- `packages/extension/src/adapters/registry.ts` — the host→adapter
  dispatch (`detectAdapterFromUrl`, `createAdapterForPage`).
- `packages/extension/src/adapters/gemini/` — the M156 gemini adapter
  (`selectors.ts` carries the provenance table, `index.ts` the adapter).
- `packages/extension/src/adapters/chatgpt/` — the M157 chatgpt adapter
  (`selectors.ts` carries the provenance table, `index.ts` the adapter).
- `packages/extension/src/adapters/claude/` — the M158 claude adapter
  (`selectors.ts` carries the provenance table, `index.ts` the adapter; the
  claude.ai DOM pairs user/assistant messages as flat siblings, so the turn
  root IS the assistant message and the user handle is the preceding
  sibling — the gemini pair-walk rule).
- `packages/extension/src/adapters/perplexity/` — the M159 perplexity
  adapter (`selectors.ts` carries the provenance table, `index.ts` the
  adapter; the chatgpt container rule — one thread item per exchange —
  with the citation tray inside the answer body feeding the shared M49
  citation walk).
- `packages/extension/src/adapters/copilot/`, `mistral/`, `deepseek/`,
  `grok/` — the M160 long-tail adapters (the chatgpt container rule each,
  minimal feature sets; the corpora are GENERATED and every selector
  stamp reads `pending live canary (M160)` until the first live drill
  refreshes the provenance).
- `packages/extension/src/adapters/generic/` — the M160 generic heuristic
  fallback (composer-only capability set; never dispatches for a known
  adapter host).
- `packages/extension/src/adapters/origin-permissions.ts` — the M160
  pure permission ledger (site-access schema, grant/revoke plans).
- `packages/extension/src/adapters/site-access.ts` — the M160 permission
  flow over injected chrome ports (request/revoke/gate).

## Drift defense — signed selector hot-patches (M188)

When the canary catches a drifted anchor, the maintainer publishes a
SIGNED, data-only patch envelope (revision, provenance, expiry, selector
strings bound to the adapter's slot vocabulary) instead of waiting for a
store release (ADR 0057). The channel is strictly opt-in
(`driftPatch.enabled`, default off — the opt-in IS the kill switch); the
background is the only fetcher, Ed25519 verification runs against one
pinned public key, and every decision (signature, revision
monotonicity, expiry, slot vocabulary, declarative selector grammar)
lives in the one `planDriftPatchApply` table in `@vexel/core`. Every
rejection — and every rollback — leaves the bundled anchor table
resolving; a patch applies ON TOP of the bundled table at adapter
creation (`resolveAiModeAnchors`), never replacing it.

- `packages/core/src/drift-patch.ts` — the schema, canonical bytes, the
  fail-closed envelope parser, the decision table and the ≤ 6 h bounded
  poll plan.
- `packages/extension/src/adapters/drift-patch-config.ts` — the pinned
  key id + public key.
- `packages/extension/src/adapters/drift-updates.ts` — the channel
  manager over ports (gate, fetch, verify, the `vexel:drift-patch:v1`
  store, the adapter seam) and the WebCrypto verify port.
- `packages/extension/src/adapters/google-ai-mode/selectors.ts` —
  `resolveAiModeAnchors` / `setCurrentAiModeAnchorOverrides` (the seam;
  the bundled table stays the source of truth).
- `packages/extension/src/background/drift-net.ts` — the background
  singleton + the `driftPatch.status/sync/rollback` wire.
- `packages/extension/src/adapters/drift-surface.ts` — the options-page
  dashboard (state, Check now, Roll back).
- `scripts/sign-drift-patch.ts` — the maintainer tool: `--generate`
  (rotation), `--sign`, `--verify`.
