---
'@vexel/core': minor
'@vexel/extension': minor
---

M152: Safari Web Extension port — the one-source manifest derivation grows the
fourth store target (ADR 0064). `deriveBrowserManifest(base, 'safari')` makes
exactly one MDN-pinned change: it adds `browser_specific_settings.safari` with
`strict_min_version` 16.4 (`SAFARI_STRICT_MIN_VERSION` — the `background.type`
'module' floor; MV3 and `service_worker` run from 15.4, so the background key
passes through verbatim, no Firefox-style swap), and the base manifest is never
mutated. `PARITY_FEATURES` gains the Safari column with the compat-data
verdicts — no File System Access pickers, no chrome.offscreen (the vault's
null-seal no-op degradation, ADR 0013), host permissions prompting via the
toolbar access popover (`partial`), Native Messaging routed to the containing
app's `SafariWebExtensionHandler` (`partial`; the loopback+HMAC bridge, ADR
0033, stays the active transport) — and every degraded row still documents its
gap and owning seam or `buildParityMatrix` throws. The extension's runtime
probes gain `isSafari` (Chromium UAs carry the "Safari/" token, so
Chrome/Chromium/Edg tokens are excluded) and the Safari macOS/iOS profile
shapes; the Doctor `platform.compat` check stays generic over the probe
summary. The App Store wrapper (`xcrun safari-web-extension-converter`),
TestFlight beta and privacy nutrition labels stay maintainer actions — the
docs/parity.md App Store checklist records them, and there is deliberately no
Safari CI leg for a suite that cannot run WebKit.
