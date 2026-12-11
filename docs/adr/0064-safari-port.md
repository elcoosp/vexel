# ADR 0064 — Safari port: one derived store target, MDN-pinned facts, maintainer-gated App Store surface (M152)

- Status: accepted (M152, milestones/M152.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: M152 window; recorded in the repo at the M152 milestone PR

## Context

M152 asks for a Safari (macOS/iOS) port with an Xcode wrapper, app
extension messaging instead of Native Messaging, App Store listing with
privacy nutrition labels, and documented unsupported features. The repo
just landed M151 (ADR 0063): the committed Chromium manifest is the one
source, `deriveBrowserManifest` derives per-browser packages in memory,
and "documented gaps only" is enforced in code. ADR 0063's consequences
section anticipated this milestone: "adding a browser (M152 Safari) means
adding a target to the derivation and rows to the vocabulary, not
re-patching a zip." The platform facts are constraints, not choices, and
every one of them is pinned to the `mdn/browser-compat-data` Safari rows:
`background.service_worker` since 15.4 (so the base's service worker
passes through verbatim — no Firefox-style swap), MV3 since 15.4,
`background.type` (`module`) since 16.4 — the strictest manifest key the
base uses, `browser_specific_settings.safari` supporting only
`strict_min_version`/`strict_max_version`, no File System Access pickers,
no `chrome.offscreen`, webkit-prefixed SpeechRecognition since 14.1,
host permissions prompting via the toolbar access popover, and
`connectNative`/`sendNativeMessage` routing to the containing app's
`SafariWebExtensionHandler` (Apple's documented app-extension messaging)
instead of a registered native-host binary.

## Decision

1. **Safari is the fourth store target of the one derivation.**
   `deriveBrowserManifest(base, 'safari')` makes exactly ONE change: it
   adds `browser_specific_settings.safari` with
   `strict_min_version` `16.4` (`SAFARI_STRICT_MIN_VERSION`). The
   background key passes through verbatim; the base is never mutated;
   unknown targets are still refused fail-closed. The Xcode wrapper is
   NOT a repo artifact: `xcrun safari-web-extension-converter` over the
   built dist is Apple's documented flow, and it is a maintainer action
   on macOS, exactly like the AMO submission M151 kept maintainer-facing.
   Expensive to reverse? The manifest shape is a shipped format (it
   reaches App Store review), so the one-transform derivation and the
   16.4 floor are recorded here rather than left in a docstring.
2. **The Safari limitations ride the gap discipline, not a new doc.**
   `PARITY_FEATURES` gains the safari column with the compat-data
   verdicts; the degraded rows keep the buildParityMatrix contract
   (gap + owning seam), so "documented unsupported features" is the same
   code-enforced table that already generates docs/parity.md and feeds
   the Doctor `platform.compat` check. No separate Safari README can
   drift.
3. **The runtime probes answer the Safari shape.**
   `features/browser-compat.ts` gains `isSafari` (the "Safari/" UA token
   is present in every Chromium UA, so Chrome/Chromium/Edg tokens must be
   excluded) and the two verdicts capability detection cannot see:
   `native-messaging` stays `partial` on Safari (the transport is the
   containing app handler until the M66/M67 companion runtime registers a
   real host) and `optional-host-permissions` stays `partial` (grants
   land via the toolbar access popover / App settings, so the onboarding
   must verify). The loopback+HMAC bridge (ADR 0033) remains the active
   transport on every browser.
4. **No Safari CI leg is faked.** The extension-loading surface only runs
   on macOS (Xcode wrapper, Safari itself), so the App Store checklist in
   docs/parity.md keeps "core features work on Safari macOS" and the
   TestFlight beta as maintainer-executed matrix rows. A green Linux run
   must not pretend it tested WebKit — the same discipline as the M151
   documented e2e gap.

## Consequences

- `BROWSER_TARGETS` is four store packages; the M151 tests' unknown-
  target demo moved from `'safari'` to a family name (`'opera'`), which
  M153 deliberately keeps OUTSIDE the derivation vocabulary (ADR 0065).
- The vault degrades to its no-op seal on Safari exactly as on Firefox
  (no `chrome.offscreen`) — no plaintext fallback is added (ADR 0013).
- App Store Connect submission, privacy nutrition labels and the
  TestFlight beta stay maintainer actions recorded in the
  docs/parity.md checklist once granted (ROADMAP §4.1.7).
