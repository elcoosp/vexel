# Privacy Policy — Vexel

Last updated: December 5, 2026

## Overview

Vexel ("the Extension") turns Google AI Mode (`https://google.com*`) into a local coding workspace. Vexel is designed with strict local-first privacy: **we do not collect, transmit, sell, or store any user data on external servers.** Vexel contains **zero** third-party analytics SDKs, **zero** tracking pixels, **zero** advertisements, and sends **no** data to any Vexel-operated server. Prompts and attached context are transmitted exclusively to Google AI Mode (`https://google.com`) under Google's Privacy Policy. This policy is generated from the actual data inventory below and is enforced by tests (`packages/extension/test/unit/storage-inventory.test.ts`, `no-network-egress.test.ts`): a new storage key without an inventory entry fails CI.

## Storage inventory (what Vexel stores on your device)

Every key the code can write, where it lives, how long it survives, and how to erase it:

| Key | Where | What it holds | Retention | How to erase |
|---|---|---|---|---|
| `vexel:locale` | `chrome.storage.local` (extension origin) | Language override you pick in the popup | Until changed or removed | Popup language selector → "Auto" |
| `vexel:runtime-health` | `chrome.storage.local` (extension origin) | Feature health for the popup indicator (M5): which features degraded, crash counters, and the last ~200 developer log entries — already redacted at capture (no prompts, answers, file contents or absolute paths) | Overwritten continuously; ~2 min of history | Removing the extension clears it |
| `vexel:settings` | `chrome.storage.local` (extension origin) | Your Vexel settings (M4): thresholds, triggers, repair, virtualization, privacy toggles — no prompts, answers, tokens or file contents | Until changed or reset | Options page "Reset all", or remove the extension |
| `vexel:recent-files` | `chrome.storage.local` (extension origin) | Names + relative paths of the last 5 files/folders you attached | Until cleared or overwritten | Palette "Clear" button on the recents section |
| `vexel_onboarded_v1` | `chrome.storage.local` (extension origin) | Boolean: the first-run tour was shown | Until removed | Removing the extension clears all extension storage |
| `bridgeAuth` | `chrome.storage.local` (extension origin) | The paired bridge signing key (M15): `{keyId, secret, createdAt}` — the secret is the per-install credential received once during pairing; requests sign with an HKDF-derived HMAC key. No prompts, answers or file contents | 30 days (rotation window), until re-paired, or until "Forget bridge" | Popup "Forget bridge", `vexel-bridge revoke`, or removing the extension |
| `bridgeToken` | `chrome.storage.local` (extension origin) | Legacy M0.1 bearer shim, kept only for the one-minor deprecation window of the v1 bridge paths | Until re-paired or removed | Popup "Forget bridge", or removing the extension |
| `connectedFolderName` | `chrome.storage.local` (extension origin) | Display name of the folder you connected (no paths, no contents) | Until a new folder is connected | Re-pick a folder or remove the extension |
| `vexel:thread-cache-enabled` | `chrome.storage.local` (extension origin) | Boolean: opt-in answer cache flag (default **off**) | Until changed | Popup checkbox |
| `vexel:thread-cache:v7` | `chrome.storage.local` (extension origin) | **Only if you opted in:** the last prompt + answer of up to 25 threads, for the "instant preview" card | 7 days (TTL), capped at 25 threads, byte-budgeted with LRU eviction (M3) | Popup "Clear cached threads" button |
| `vexel:session` | `chrome.storage.session` (extension origin, memory-only, never synced) | Generic session-scoped scratch state (M3 namespace; empty unless a feature writes it) | Cleared when the browser session ends | Closing the browser clears it automatically |
| `project-root` | IndexedDB of the content script's origin | The `FileSystemDirectoryHandle` you explicitly picked with `showDirectoryPicker` (no file contents) | Until you pick a new folder or remove the extension | Removing the extension clears it. Moving the handle to an extension-origin document is tracked as milestone M21 |

Session-only memory (never persisted): while a zero-server folder session is active, a small in-memory cache of files you attached is held in RAM so `@`-attaching stays fast; it disappears when the tab closes and is never written to any storage API. The pre-0.3.1 behavior of persisting that snapshot in page-origin storage was removed (SEC-10).

Nothing from the list above is ever transmitted anywhere except the content of the files **you** explicitly attach to a prompt (delivered to Google AI Mode as part of your prompt).

## Data handling & permissions

1. **Local File System Access (`showDirectoryPicker`) & optional Local Bridge (`127.0.0.1:49152` / `localhost:49152`)**
   - File reads (`@` file context injection) and file writes (`Save to file`) happen exclusively when explicitly triggered by the user.
   - Writes are gated by a shared deny policy (`@vexel/core`): Vexel never writes into `.git/`, CI workflow directories, login-persistence locations (LaunchAgents/LaunchDaemons/StartupItems), executables, or shell scripts, and never falls back to a less-privileged path after a policy denial (SEC-06/SEC-11).
   - The optional local companion bridge (`pnpm dev:bridge`) listens only on the loopback interface, requires an explicit workspace root (`--root <dir>` — your home directory is never the default), checks the `Host` header (DNS rebinding), pins the extension origin, and authenticates every call with a per-request HMAC signature the extension computes over `method | path | sha256(body) | timestamp | nonce` with an HKDF-derived key (M15). Pairing is a one-time 8-char code the bridge prints (valid 120 s, single use); the signing key never leaves `chrome.storage.local` and the machine-readable log carries no secrets. The M0.1 `Authorization: Bearer …` shim survives only on the deprecated v1 paths for one minor release. Errors never disclose filesystem paths.

2. **`storage` permission**
   - Used exclusively for the keys in the inventory above, all inside the extension's own `chrome.storage.local` — never in page-origin `localStorage` (SEC-10/PRIV-02).

3. **`clipboardWrite` permission**
   - Used exclusively when the user clicks **Copy** or **Copy Thread** to copy code blocks or clean Markdown conversations to the system clipboard.

4. **Host Access (`https://google.com*`)**
   - Used solely to render Vexel's Shadow DOM UI (inline `/` skills and `@` file palette, code block save buttons, floating thread table of contents, and auto-file attachment for long pastes) on Google Search / AI Mode pages. Vexel performs no network requests of its own from content scripts; the extension bundle only ever talks to the loopback bridge (PRIV-04, enforced by tests).

## Analytics & third parties

Vexel contains **zero** third-party analytics SDKs, **zero** tracking pixels, **zero** advertisements, and sends **no** data to any Vexel-operated server. A CI test (`no-network-egress.test.ts`) fails the build if a network call that is not the loopback bridge ever appears in the extension source.

## Contact

For privacy questions or security reports, open an issue on the official GitHub repository: https://github.com/elcoosp/vexel/issues
