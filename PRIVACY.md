# Privacy Policy — Vexel

Last updated: December 6, 2026

## Overview

Vexel ("the Extension") turns Google AI Mode (`https://google.com*`) into a local coding workspace. Vexel is designed with strict local-first privacy: **we do not collect, transmit, sell, or store any user data on external servers.** Vexel contains **zero** third-party analytics SDKs, **zero** tracking pixels, **zero** advertisements, and sends **no** data to any Vexel-operated server. Prompts and attached context are transmitted exclusively to Google AI Mode (`https://google.com`) under Google's Privacy Policy.

This policy is GENERATED from the machine-readable data inventory (`docs/privacy/inventory.yml`) and enforced by tests (`packages/extension/test/unit/privacy-inventory.test.ts`, `forget.test.ts`, `no-network-egress.test.ts`, `no-egress-chunks.test.ts`): a new storage key or IndexedDB database without an inventory entry fails CI, the docs are regenerated from the inventory (hand edits to the generated region fail), and "Clear all Vexel data" is proven to leave zero keys.

<!-- BEGIN GENERATED: privacy-inventory -->
## Storage inventory (what Vexel stores on your device)

Every key the code can write, where it lives, how long it survives, and how to erase it.

### chrome.storage.local (extension origin)

| Key | What it holds | Retention | How to erase |
|---|---|---|---|
| `vexel:locale` | Language override you pick in the popup (i18n.ts) | Until changed or removed | Popup language selector → "Auto"; options page reset |
| `vexel:runtime-health` | Feature health for the popup indicator (M5): which features degraded, crash counters, and the last ~200 developer log entries — already redacted at capture (no prompts, answers, file contents or absolute paths) | Overwritten continuously; ~2 min of history | Removing the extension clears it |
| `vexel:resilience-status` | Dependency health for the status surfaces (M186): the bridge reconnect state machine snapshot (state, attempt count, timestamps) and the outcome of the last typed bridge.health resync — machine fields only, no prompts, answers or file data | Overwritten on every state change; one record | Removing the extension clears it |
| `vexel:site-access:v1` | The per-origin grant ledger for non-Google sites (M155/M156+): which host origins you explicitly granted Vexel access to, so the content loader registers on exactly those origins and nowhere else. Origin strings and grant timestamps only — no page content | Until you revoke the site or remove the extension | Revoke the site in the options page (per-site access), or remove the extension |
| `vexel:site-access-hosts:v1` | The flat granted-hosts index the classic content script reads (M160 site-access flow): the list of origins you explicitly granted, so the granted-origin gate boots Vexel only on those hosts. Origin strings only — no page content | Until you revoke a site or remove the extension | Revoke the site in the options page (per-site access), or remove the extension |
| `vexel:drift-patch:v1` | The signed selector hot-patch channel record (M188): the applied patch's revision, key id, per-slot selector overrides and the last channel-check verdict — maintainer-signed config data and machine fields only, no prompts, answers or file data. The channel is strictly opt-in (off by default) and fetches only the feed URL you configure | Overwritten on every channel check; cleared by rollback | 'Options page → Selector hot-patches → Roll back, or turn the channel off; removing the extension clears it' |
| `vexel:tutorials:v1` | Your tutorial progress (M194): per-tutorial step states (pending / verified / skipped), the resume cursor and timestamps for the interactive tutorials — education bookkeeping only, never prompts, answers, page content or file data. Local only: the record never leaves the device (the local storage area, never sync) | Until you clear it or remove the extension | 'Options page → Features → Interactive tutorials (kill switch); removing the extension clears it' |
| `vexel:settings` | Your Vexel settings (M4): thresholds, triggers, repair, virtualization, privacy toggles — no prompts, answers, tokens or file contents | Until changed or reset | Options page "Reset all", or remove the extension |
| `vexel:recent-files` | Names + relative paths of the last 5 files/folders you attached | Until cleared or overwritten | Palette "Clear" button on the recents section; "Clear all Vexel data" |
| `vexel:search-frecency:v1` | M36 fuzzy search ranking: per-path hit counters and last-used timestamps for the files you attach through the palette, so search results you actually use rank higher. No file content, prompts, answers or absolute paths | Overwritten on each use; entries decay (7-day half-life) and the ledger caps at 256 paths | "Clear all Vexel data" or removing the extension |
| `vexel:code-toolbar-prefs:v1` | M53 code block toolbar: your per-language display choices (wrap lines, collapse block, line numbers) for the code block toolbar. Three booleans per language id — no code text, no file paths | Until changed or removed; the map caps at 24 languages | "Clear all Vexel data" or removing the extension |
| `vexel:settings-profiles:v1` | M63 settings profiles: your named setting profiles (Work/Personal — schema-validated settings leaves) and the per-site override pointers (origin pattern to profile id). No prompts, answers, tokens or file contents | Until changed or removed; the list caps at 16 profiles | Options page profiles section, or "Clear all Vexel data" |
| `vexel:skill-index:v1` | M24 palette cache: the last metadata index of your locally installed skills (names, descriptions, sizes in characters, reference file names and lengths, quarantine state) so the palette opens instantly and reconciles with the bridge in the background. No skill content, prompts, answers or file contents — content is fetched on demand | Overwritten on every successful skills list sync; removed with the extension | "Clear all Vexel data" or removing the extension |
| `vexel:skill-suggest:v1` | M91 skill suggester state: the skill and rule ids you one-click muted plus the local usage ledger (skill id, use count, last-used timestamp) that ranks future suggestions. Ids, counters and timestamps only — never prompts, answers, skill content or file contents | Until you unmute or remove the extension; usage rows capped at 512 | Unmute restores a suggestion; "Clear all Vexel data" or removing the extension |
| `vexel_onboarded_v1` | Boolean: the first-run tour was shown | Until removed | "Clear all Vexel data" or removing the extension |
| `bridgeAuth` | The paired bridge signing key (M15): {keyId, secret, createdAt} — the secret is the per-install credential received once during pairing; requests sign with an HKDF-derived HMAC key. No prompts, answers or file contents | 30 days (rotation window), until re-paired, or until "Forget bridge" | Popup "Forget bridge", options "Clear all Vexel data", or removing the extension |
| `bridgeToken` | Legacy M0.1 bearer shim, kept only for the one-minor deprecation window of the v1 bridge paths | Until re-paired or removed | Popup "Forget bridge", options "Clear all Vexel data", or removing the extension |
| `vexel:thread-cache-enabled` | Boolean: opt-in answer cache flag (default OFF) | Until changed | Options page privacy toggle; popup checkbox |
| `vexel:thread-cache:v7` | Only if you opted in: the last prompt + answer of up to 25 threads, ENCRYPTED AT REST since M20 — AES-GCM ciphertext (base64 IV + ct envelope per entry); the plaintext snapshot never touches storage. The decryption key is a non-extractable CryptoKey held in extension IndexedDB (vexel-vault-db), never in exportable storage JSON | 7 days (TTL), capped at 25 threads, byte-budgeted with LRU eviction (M3) | Popup "Clear cached threads"; options "Clear all Vexel data" |
| `vexel:prompt-history:v1` | Only if you opted in (M94, default OFF): the prompts you sent, with attachment NAMES and token estimates only — never attachment file contents. ENCRYPTED AT REST: one AES-GCM ciphertext envelope (base64 IV + ct) sealing the whole entry list; plaintext exists only in memory and on the extension-internal rpc wire, never in storage. The decryption key is a non-extractable CryptoKey held in extension IndexedDB (vexel-vault-db) | 30 days for non-favorites (configurable 1-365), capped at 500 entries (configurable, favorites kept first), byte-budgeted (M3) | Options "Prompt history" section: opt-in toggle, retention days, max entries, per-prompt delete in the panel; "Clear all Vexel data" |
| `vexel:session-modes:v1` | Only if you opted in (M94, default OFF): the prompts you sent, with attachment NAMES and token estimates only — never attachment file contents. ENCRYPTED AT REST: one AES-GCM ciphertext envelope (base64 IV + ct) sealing the whole entry list; plaintext exists only in memory and on the extension-internal rpc wire, never in storage. The decryption key is a non-extractable CryptoKey held in extension IndexedDB (vexel-vault-db) | 30 days for non-favorites (configurable 1-365), capped at 500 entries (configurable, favorites kept first), byte-budgeted (M3) | Options "Prompt history" section: opt-in toggle, retention days, max entries, per-prompt delete in the panel; "Clear all Vexel data" |
| `vexel:workflow-runs:v1` | Only if you opted in (M94, default OFF): the prompts you sent, with attachment NAMES and token estimates only — never attachment file contents. ENCRYPTED AT REST: one AES-GCM ciphertext envelope (base64 IV + ct) sealing the whole entry list; plaintext exists only in memory and on the extension-internal rpc wire, never in storage. The decryption key is a non-extractable CryptoKey held in extension IndexedDB (vexel-vault-db) | 30 days for non-favorites (configurable 1-365), capped at 500 entries (configurable, favorites kept first), byte-budgeted (M3) | Options "Prompt history" section: opt-in toggle, retention days, max entries, per-prompt delete in the panel; "Clear all Vexel data" |
| `vexel:thread-library:v1` | Only if you opted in (M108, default OFF): the conversation threads YOU explicitly captured (or auto-capture, a second opt-in) — the prompts, answers and attachment NAMES of each thread, for your private local library (search, tags, collections, export). ENCRYPTED AT REST: one AES-GCM ciphertext envelope (base64 IV + ct) sealing the whole thread list; plaintext exists only in memory and on the extension-internal rpc wire, never in storage. The decryption key is a non-extractable CryptoKey held in extension IndexedDB (vexel-vault-db) | Until deleted or cleared; capped at the configured thread maximum (pinned first), byte-budgeted (M3) | Library panel (Alt+Shift+L): per-thread delete, tag, archive, "Clear all"; options "Thread library" section: opt-in toggle, auto-capture, max threads; "Clear all Vexel data" |
| `vexel:snippets:v1` | The snippet library (M127, kill switch features.snippets default ON): the code blocks and prompt fragments YOU explicitly save from the code toolbar or the snippet panel — content, language, kind, tags, auto-tags, usage counts — for your private local reuse (palette /snippet rows, panel insert/expand, JSON export/import). ENCRYPTED AT REST: one AES-GCM ciphertext envelope (base64 IV + ct) sealing the whole snippet list; plaintext exists only in memory and on the extension-internal rpc wire, never in storage. The decryption key is a non-extractable CryptoKey held in extension IndexedDB (vexel-vault-db). Nothing is captured automatically — a write happens only on an explicit save action. | Until deleted or cleared; capped at 200 snippets, byte-budgeted (M3) | Snippet panel (the rail Snippets button): per-snippet delete, tag, rename, export/import JSON, force-save past a duplicate; options "Features" section: kill switch; "Clear all Vexel data" |
| `vexel:rewrite-feedback:v1` | Only if you opted in (M113, default OFF): the rewrite assist's accept/reject verdicts per clarity check (missing-goal, missing-constraints, missing-output + accepted + a timestamp), so the on-device assist stops suggesting the checks you keep rejecting. FINDING CODES ONLY — never your prompt text, never any suggestion content. ENCRYPTED AT REST: one AES-GCM ciphertext envelope (base64 IV + ct) sealing the capped ledger; plaintext codes exist only in memory and on the extension-internal rpc wire, never in storage. The decryption key is a non-extractable CryptoKey held in extension IndexedDB (vexel-vault-db) | Rolling window capped at the newest 200 verdicts, byte-budgeted (M3) | "Clear all Vexel data"; the rewrite assist opt-out stops all writes |
| `vexel:error-log:v1` | The M171 local error log (default ON, kill switch features.errorLog): window errors and unhandled rejections, each SANITIZED AT CAPTURE — absolute paths scrubbed to [path], the stack capped at 10 frames, content-shaped context keys (prompt, answer, code, file content) dropped entirely — then grouped by signature with counters for the crash viewer. No message bodies of your conversations, no file contents, no network transmission (the share bundle is built locally and you submit it yourself). ENCRYPTED AT REST: one AES-GCM ciphertext envelope (base64 IV + ct) sealing the capped record ring; plaintext records exist only in memory and on the extension-internal rpc wire. The decryption key is a non-extractable CryptoKey held in extension IndexedDB (vexel-vault-db) | Rolling window (30 days) capped at the newest 500 records; the viewer's Clear wipes memory and the sealed key | Options "Diagnostics" section: "Open the error log" viewer (review, build report, clear); features.errorLog kill switch stops capture; "Clear all Vexel data" |
| `vexel:pii-restore:v1` | Only if you opted in (M116, default OFF): the reversible-redaction restore map for the active thread — the <KIND_N> placeholder to original-value bindings the M115 detector redacted, so answers stay readable on the device while the sent content stays redacted. RAW VALUES AT REST, ENCRYPTED: one AES-GCM ciphertext envelope (base64 IV + ct) sealing the per-thread map; plaintext values exist only in memory, never in storage and never in a log. The decryption key is a non-extractable CryptoKey held in extension IndexedDB (vexel-vault-db) | TTL (configurable 1-30 days, default 7) from the last redaction, capped at the newest 50 threads, wiped with the thread and by "Clear all Vexel data" | Options "PII restore" section: opt-in toggle, raw-placeholder view, copy/export mode, TTL days; "Clear all Vexel data" |
| `vexel:ai-models:v1` | M105 on-device AI: the model manager's metadata records — one small row per known model/engine (id, label, lifecycle state, byte size, sha256 for the bundled engine). METADATA ONLY: no model weights, no prompts, no answers, no file contents — the built-in models live in the browser's own storage, which Vexel never reads | Until changed or removed; byte-budgeted (M3) | Options "On-device AI" → "Manage AI models" (Remove record); "Clear all Vexel data" |
| `vexel:embeddings:v1` | Only if you opted in (M106, default OFF): int8-quantized embedding vectors of YOUR captured library threads, computed on-device by the bundled engine so library search can rank semantically. DERIVED user content, ENCRYPTED AT REST: one AES-GCM ciphertext envelope (base64 IV + ct) sealing the whole vector map; plaintext vectors exist only in memory and on the extension-internal rpc wire, never in storage. The decryption key is a non-extractable CryptoKey held in extension IndexedDB (vexel-vault-db) | Until the source thread is deleted/cleared or the vectors are cleared; capped at the library's thread maximum, byte-budgeted (M3) | Options "On-device AI" → "Manage embeddings" (Re-embed, "Clear vectors"); options "Local embeddings" opt-in toggle; library "Clear all"; "Clear all Vexel data" |
| `vexel:page-fs-purge-done` | M21: boolean flag recording that the one-time migration purged the legacy page-origin handle databases (vexel-fs-db, vexel-local-fs) from the content-script origin | Until the extension is removed | Removing the extension clears it; "Clear all Vexel data" |

### chrome.storage.session (extension origin, memory-only)

| Key | What it holds | Retention | How to erase |
|---|---|---|---|
| `vexel:session` | Generic session-scoped scratch state (M3 namespace; empty unless a feature writes it) | Cleared when the browser session ends | Closing the browser clears it automatically; "Clear all Vexel data" |

### IndexedDB databases

| Database | Origin | What it holds | Retention | How to erase |
|---|---|---|---|---|
| `vexel-vault-db` | extension | M20: the non-extractable AES-GCM CryptoKey for the encrypted answer cache (vexel:thread-cache:v7). Key material is structurally cloned into IndexedDB but can never be exported out of WebCrypto | Until "Clear all Vexel data" or the extension is removed | Options page "Clear all Vexel data" |
| `vexel-fs-host-db` | extension | M21: the FileSystemDirectoryHandle you explicitly picked, stored in the EXTENSION origin (moved out of the page origin by M21) so page scripts can never reach it | Until you disconnect the folder or "Clear all Vexel data" | Popup folder disconnect; options "Clear all Vexel data" |
| `vexel-fs-db` | page (content-script host origin) — LEGACY | LEGACY (pre-M21): the M0.2 stop-gap handle store in the page origin; M21's first-run migration (fs-host/page-purge.ts, deleteDatabase only) deletes it from the page origin | Purged on first run after M21 (flag: vexel:page-fs-purge-done) | Automatic purge migration |
| `vexel-local-fs` | page (content-script host origin) — LEGACY | LEGACY (pre-0.3.1): the old page-origin file store; deleted by the same M21 first-run purge migration | Purged on first run after M21 (flag: vexel:page-fs-purge-done) | Automatic purge migration |

**zero-server folder snapshot** (never persisted): While a zero-server folder session is active, a small in-RAM cache of files you attached keeps @-attaching fast; never written to any storage API, gone when the tab closes — Tab lifetime.

## Data flow

```mermaid
flowchart LR
  U[You: prompt + attached files] -->|user sends| G[Google AI Mode page]
  F[Local folders: FS-Access / bridge] -->|user attaches| P[Prompt context]
  P --> G
  C[Answer cache: opt-in, AES-GCM encrypted] --> X[chrome.storage.local — ciphertext only]
  K[Non-extractable key] --> C
  B[Optional bridge 127.0.0.1:49152] <-->|HMAC-signed /v1| E[Extension background]
```

Nothing from the inventory above is ever transmitted anywhere except the content of the

files **you** explicitly attach to a prompt (delivered to Google AI Mode as part of your prompt).

## Network egress (exhaustive)

| Target | When |
|---|---|
| 127.0.0.1:49152 | Optional local bridge, started by you (pnpm dev:bridge); every /v1 call is HMAC-signed (M15); nothing leaves the machine |
| https://www.google.com (AI Mode) | Only the content of files YOU explicitly attach, delivered as part of your prompt to the assistant you are already using — Vexel performs no network requests of its own from content scripts (PRIV-04, enforced by tests including the M20 built-chunk scan) |

## Clear all Vexel data

Options page "Clear all Vexel data" (confirmation dialog). every chrome.storage.local + session key, the extension IndexedDB databases above, CacheStorage entries, and — when a bridge is paired — the bridge journal ring + secret allowlist via POST /v1/privacy/forget, then the bridge credential itself

Forget-everything leaves zero keys (enforced by packages/extension/test/unit/forget.test.ts)

<!-- END GENERATED: privacy-inventory -->

## Data handling & permissions

1. **Local File System Access (`showDirectoryPicker`) & optional Local Bridge (`127.0.0.1:49152` / `localhost:49152`)**
   - File reads (`@` file context injection) and file writes (`Save to file`) happen exclusively when explicitly triggered by the user.
   - Since M21 the folder handle lives in the extension's own origin (fs-host document) — page scripts can never reach it; the pre-M21 page-origin handle database is purged by a first-run migration.
   - Writes are gated by a shared deny policy (`@vexel/core`): Vexel never writes into `.git/`, CI workflow directories, login-persistence locations (LaunchAgents/LaunchDaemons/StartupItems), executables, or shell scripts, and never falls back to a less-privileged path after a policy denial (SEC-06/SEC-11).
   - The optional local companion bridge (`pnpm dev:bridge`) listens only on the loopback interface, requires an explicit workspace root (`--root <dir>` — your home directory is never the default), checks the `Host` header (DNS rebinding), pins the extension origin, and authenticates every call with a per-request HMAC signature the extension computes over `method | path | sha256(body) | timestamp | nonce` with an HKDF-derived key (M15). Pairing is a one-time 8-char code the bridge prints (valid 120 s, single use); the signing key never leaves `chrome.storage.local` and the machine-readable log carries no secrets. The M0.1 `Authorization: Bearer …` shim survives only on the deprecated v1 paths for one minor release. Errors never disclose filesystem paths.

2. **`storage` permission**
   - Used exclusively for the keys in the generated inventory above, all inside the extension's own `chrome.storage` areas — never in page-origin `localStorage` (SEC-10/PRIV-02).

3. **`offscreen` permission (M20/M21)**
   - Hosts two extension-origin service documents: the privacy vault (AES-GCM encryption of the opt-in answer cache, M20) and the filesystem host (M21). Neither performs network I/O.

4. **`clipboardWrite` permission**
   - Used exclusively when the user clicks **Copy** or **Copy Thread** to copy code blocks or clean Markdown conversations to the system clipboard.

5. **Host Access (`https://google.com*`)**
   - Used solely to render Vexel's Shadow DOM UI (inline `/` skills and `@` file palette, code block save buttons, floating thread table of contents, and auto-file attachment for long pastes) on Google Search / AI Mode pages. Vexel performs no network requests of its own from content scripts; the extension bundle only ever talks to the loopback bridge (PRIV-04, enforced by tests including the M20 built-chunk scan).

## Analytics & third parties

Vexel contains **zero** third-party analytics SDKs, **zero** tracking pixels, **zero** advertisements, and sends **no** data to any Vexel-operated server. CI tests (`no-network-egress.test.ts`, `no-egress-chunks.test.ts`) fail the build if a network call that is not the loopback bridge ever appears in the extension source or in a built chunk.

## Contact

For privacy questions or security reports, open an issue on the official GitHub repository: https://github.com/elcoosp/vexel/issues
