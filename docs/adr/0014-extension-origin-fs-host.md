# ADR 0012 — Extension-origin filesystem host (fs-host) over typed RPC

| Field | Value |
|---|---|
| Status | Accepted |
| Milestone | [M21](../../milestones/M21.md) (Extension-origin filesystem host) |
| Date | 2026-12-06 |
| Deciders | Agent (per AGENTS.md §4.1 rule 6: handle storage location + wire surface are expensive to reverse) |

## Context

SEC-10 (M0 audit): the zero-server mode kept the picked `FileSystemDirectoryHandle` in the PAGE origin's IndexedDB (`vexel-fs-db` on google.com) — page scripts could enumerate the handle — and the pre-0.3.1 250-file snapshot lived in the same origin until the M0.2 stop-gap made it session-memory-only. BUG-20 mapped FS errors after async roundtrips. M21 moves the handle and ALL folder operations into an extension-origin document and exposes them over the typed RPC wire.

## Decision

1. **One owner: the fs-host document.** `fs-host.html` (`src/fs-host/main.ts`) runs in the EXTENSION origin and owns `showDirectoryPicker`, the permission prompts and the handle store (extension-origin IndexedDB `vexel-fs-host-db`). Content scripts and the popup hold NO handles and NO storage access — `local-fs.ts` is a pure RPC client; `popup.ts` queries `fs.status`. The M0.2 stop-gap store (`vexel-fs-db`) and the pre-0.3.1 `vexel-local-fs` database are deleted from the page origin by a one-time boot migration (`fs-host/page-purge.ts`, deleteDatabase-only, flag `vexel:page-fs-purge-done`).
2. **Two document modes.** `?offscreen=1` (chrome.offscreen, reasons `BLOBS`/`DOM_PARSER`) answers the data ops (`status/list/read/write/pack/forget`); `?mode=pick` opens a SMALL VISIBLE window because `showDirectoryPicker` requires real user activation — an offscreen document can never have it (the milestone's own risk note). The pick request is parked in the visible window and completed by the "Pick folder" button click; the background's 120 s timeout closes the channel if the user walks away.
3. **Wire: seven catalogue methods.** `fs.pick`, `fs.status`, `fs.list`, `fs.readLocal`, `fs.writeLocal`, `fs.packLocal`, `fs.forget` — the M21 scope's "fs.pick/list/read/write/pack" with distinct names where the bridge wire already owns `fs.read/write/pack` (the palette addresses bridge mode and zero-server mode deliberately; background-first routing must never silently swap a destination). Responses carry the BUG-20 `code` vocabulary ('no-folder' | 'permission' | 'gone' | 'too-large').
4. **Shared policy from core, enforced twice.** The content-side client keeps the fast `makeWritePlan`/`validateWritePlan` fail (no rpc roundtrip on a denial) and the fs-host core re-validates with the SAME engine before any byte is written — the shared FsGuard policy from `@vexel/core` (SEC-06 deny list), so a compromised content script cannot bypass it either. Folder I/O and planning use the core's `planFolderPack` (the M1 "one home for the tables" invariant moves its browser consumer from `local-fs.ts` to `fs-host/core.ts`).
5. **Transport stays single-seam.** background ⇄ fs-host rides `sendInternal` (protocol/client.ts — the M2 single-`sendMessage` discipline); the fs-host document only ANSWERS via `sendResponse`. The background router skips internal-marker messages so it cannot race the host with a catalogue INVALID.
6. **webkitdirectory + the session snapshot are DELETED.** Firefox (no File System Access API, no chrome.offscreen) is the documented limited platform: `fs.status` answers `supported:false`, the popup/palette degrade to the bridge mode or plain downloads, and no page-origin fallback is resurrected.

## Alternatives considered

- **Keep the handle in the content script, chrome.storage instead of IDB.** Handles are not serializable through `chrome.storage`'s JSON path; and any page-adjacent storage re-opens SEC-10.
- **Side panel / options page as the host.** Requires the panel to stay open to answer ops; the offscreen document persists headlessly. The options page remains a valid picker surface via the same window flow.
- **Route zero-server ops through the existing `fs.browse/fs.read/fs.pack` methods with bridge-first fallback.** Rejected: silently switching destinations between bridge workspace files and local folders by auth state is exactly the class of invisible fallback SEC-11 bans; explicit methods keep the palette's mode choice visible.
- **Sync handle across contexts via `navigator.locks` + shared IDB only.** Still needs one owner for picker activation; the host document already is it.

## Consequences

- The page origin holds NO Vexel data after the first boot post-update (the purge migration runs from `boot.ts`); PRIVACY.md's inventory documents the purge.
- New catalogue surface: `CAPABILITIES` grows the fs.* family; `pnpm bench` gains the fs-host op gate (status/list/read p95 ≤ 0.5 ms on fake handles).
- Firefox limitation is explicit and documented (PRIVACY.md, catalogue comments, fs.status.supported).
- Rollback: revert `local-fs.ts` to the pre-M21 module from git history (signatures unchanged — call sites never moved); the purge flag is inert and the extension-origin store simply goes unused.
