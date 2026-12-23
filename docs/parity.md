# Browser parity (M151, M152)

> [M151](../milestones/M151.md) — "Manifest generation per browser from one
> source with tests" and "Parity matrix doc with automated feature probes";
> acceptance criterion, quoted verbatim: **"Parity matrix shows documented
> gaps only."** [M152](../milestones/M152.md) adds the Safari store target —
> scope lines, quoted verbatim: **"Convert and adapt manifest/APIs"** and
> **"Document unsupported features"**; acceptance criterion pinned by the
> parity tests: **"Documented limitations."**

Vexel ships four store packages from ONE committed Chromium manifest
(`packages/extension/public/manifest.json`):

- Chrome Web Store & Microsoft Edge Add-ons: the dist manifest verbatim.
- Firefox AMO: derived in memory by `deriveBrowserManifest`
  (`@vexel/core`, `packages/core/src/browser-parity.ts`) inside
  `buildFirefoxZipFromDist` (`@vexel/testkit`). The derivation makes
  exactly three changes, all MDN-pinned
  ([manifest.json/background](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background)):
  1. `browser_specific_settings.gecko` is added — id `vexel@elcoosp.dev`,
     `strict_min_version` `121.0` (Firefox 121 starts the background page
     reliably), `data_collection_permissions.required: ["none"]`.
  2. `background.service_worker` becomes `background.scripts` — Firefox MV3
     runs non-persistent event pages and does not support service workers
     (bug 1573659); `background.type: 'module'` is kept (supported from
     Firefox 112, above the 121 floor).
  3. `protocol_handlers` is added (M147, ADR 0110) — the
     [WebExtensions key](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/protocol_handlers)
     registers the `web+vexel` scheme against `/deep-link.html?link=%s`,
     landing share links on the review page. Chromium extensions cannot
     register protocol handlers, so this is a documented Firefox-only
     capability (the matrix row below).
- Safari (macOS/iOS, M152 — ADR 0064): derived in memory by
  `deriveBrowserManifest` with exactly ONE change:
  `browser_specific_settings.safari` is added with
  `strict_min_version` `16.4` — MDN puts support for `background.type`
  (`module`) at Safari 16.4, above MV3 and `service_worker` (15.4) and
  `optional_host_permissions` (15.5). The service worker passes through
  verbatim (Safari has supported `background.service_worker` since 15.4),
  and the safari sub-key carries only the version bounds (no id, no
  data-collection vocabulary). The App Store wrapper itself is Apple's
  documented `xcrun safari-web-extension-converter` flow around the built
  dist — a maintainer action on macOS (ADR 0064), like the AMO submission.
- The AMO source archive (M22) stays byte-reproducible:
  `pnpm release:verify` builds every archive twice and fails on any byte
  difference.

The matrix below is generated from `PARITY_FEATURES` — the same table the
runtime probes (`packages/extension/src/features/browser-compat.ts`) and
the Doctor `platform.compat` check answer. A degraded row without a
documented gap and an owning seam fails `buildParityMatrix`, so
"documented gaps only" is enforced in code.

## Feature matrix

| Feature | Chrome | Edge | Firefox | Safari | Documented gap |
|---|---|---|---|---|---|
| Background service worker | native | native | unavailable | native | Firefox MV3 runs non-persistent background scripts; the Firefox manifest swaps the service worker for background.scripts (event page). |
| File System Access pickers | native | native | unavailable | unavailable | showDirectoryPicker/showSaveFilePicker do not exist on Firefox or Safari; folder connect answers supported=false and the bridge write pipeline (preview, confirm, undo) stays available. |
| Page-world SpeechRecognition | native | native | unavailable | native | the Firefox dictation relay has no SpeechRecognition engine (Safari ships the webkit-prefixed one since 14.1); dictation refuses with its typed verdicts instead of a dead session. |
| Offscreen documents (privacy vault) | native | native | unavailable | unavailable | chrome.offscreen is Chromium-only — absent on Firefox and Safari; vault ops answer null and the opt-in answer cache degrades to no-op — there is deliberately no plaintext fallback (ADR 0013). |
| Optional host permissions | native | native | partial | partial | Firefox grants MV3 host permissions at runtime from the extensions panel; Safari prompts per-site via the toolbar access popover and the App settings (permissions.request since 14, optional_host_permissions since 15.5) — the onboarding/doctor flow must verify the grant before site access is offered on either. |
| Native Messaging | native | native | native | partial | on Safari, runtime.connectNative/sendNativeMessage (14+) route to the containing app's SafariWebExtensionHandler (app-extension messaging) instead of a registered native-host binary; the loopback+HMAC bridge (ADR 0033) is the active transport on every browser and the registering companion stays the M66/M67 runtime. |
| scripting.registerContentScripts | native | native | native | native | — |
| web_accessible_resources (MV3 object form) | native | native | native | native | — |
| visualViewport (keyboard tracking) | native | native | native | native | — |
| Protocol handler registration (web+vexel://) | unavailable | unavailable | native | unavailable | Chromium and Safari extensions cannot register protocol handlers (the Chrome Apps key never ported to MV3) — the derived Firefox manifest carries `protocol_handlers` (ADR 0110); on other browsers a `web+vexel://` link is pasted into the extension and the same review page consumes the ?link= param. |

Sources opened for this table: the MDN
[manifest.json/background](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background),
[optional_permissions](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/optional_permissions)
and
[scripting.registerContentScripts](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/scripting/registerContentScripts)
pages (Firefox 102+ full support; the 121 floor covers it), plus the
runtime seams named in each gap row (`fs-host/core.ts`, `vault-client.ts`,
`voice-dictation.ts`, `site-access.ts`). The Safari column is pinned to
the `mdn/browser-compat-data` Safari rows (Safari 15.4 service worker and
MV3, 14 `web_accessible_resources`, 14.1 webkit SpeechRecognition, 16.4
`scripting`/`background.type`, 13 `VisualViewport`, no File System Access
pickers); the Native Messaging partial verdict follows Apple's
[app↔extension messaging](https://developer.apple.com/documentation/safariservices/messaging-between-the-app-and-javascript-in-a-safari-web-extension)
model — `connectNative`/`sendNativeMessage` deliver to the containing
app's `SafariWebExtensionHandler` instead of a registered host binary,
which is exactly the "alternative to Native Messaging via app extension
messaging" M152 pins.

## Automated probes

- `pnpm test:unit` pins the probe table itself
  (`packages/core/test/browser-parity.test.ts` +
  `packages/extension/test/unit/browser-compat.test.ts`): Chrome/Edge
  derive verbatim, Firefox gets exactly the two documented transforms,
  Safari gets exactly the one documented transform, and the probe mapping
  answers the table's verdicts per browser shape (a Safari macOS shape
  and an iOS Safari shape included).
- The Doctor page (M38 surface) renders the `platform.compat` finding from
  the live probes — degraded features are named with the parity doc as the
  canonical answer instead of a dead fix button.
- The CI matrix (`.github/workflows/ci.yml`) runs the
  platform-portable suites (fmt, typecheck, lint, unit, dom, ui-dom,
  contracts, budgets) on Firefox legs for all three OSes. The
  extension-loading E2E stays Chromium-based: Playwright cannot load MV3
  extensions into Firefox, so that harness is a documented gap until a
  web-ext/GeckoDriver runner replaces it (tracked in the parity matrix
  above as the event-page/e2e follow-up, not hidden behind a green dot).
  There is deliberately NO Safari CI leg: the Xcode wrapper and Safari
  itself only run on macOS, so "core features work on Safari macOS" is a
  maintainer-executed matrix row below — a green Linux run must not
  pretend it tested WebKit.

## AMO review checklist

Maintainer-facing; every item is checked before the AMO submission:

1. **Source archive reproducibility** — `pnpm release:verify` passes (the
   AMO source zip is byte-stable; `firefoxBuildInstructions` documents the
   exact rebuild steps inside the archive).
2. **Manifest facts** — the derived manifest carries
   `browser_specific_settings.gecko` (id `vexel@elcoosp.dev`,
   `strict_min_version` `121.0`),
   `data_collection_permissions.required: ["none"]` (no data collection —
   matches PRIVACY.md), and a `background.scripts` event page, never a
   service worker.
3. **No network egress beyond the loopback bridge** — the M20 no-egress
   guard stays green (`pnpm security`).
4. **Host permission UX** — `optional_host_permissions` is requested
   per-origin from the M161 site-access flow; on Firefox the grant lands
   at runtime from the extensions panel, so the onboarding copy and the
   Doctor `platform.compat` check must be shown to the reviewer flow.
5. **Store listing** — `store-listing.yml` and the localized catalog
   claims must name the same feature set as `docs/adapters.md` (the
   docs-match-code tests pin both).
6. **Submission** — no official Firefox submission CLI is pinned: lint
   `release/vexel-extension-firefox.zip` +
   `release/vexel-source-firefox.zip` with the pinned `addons-linter`
   (`pnpm store:validate`), then upload at addons.mozilla.org; approval
   is an external Mozilla action and is recorded here once granted.

## App Store checklist (M152)

Maintainer-facing; every item is checked before the App Store submission
(ADR 0064 records why these stay human actions):

1. **Wrapper** — `xcrun safari-web-extension-converter` around
   `packages/extension/dist/` produces the containing app + extension
   bundle; the conversion is verified to carry the DERIVED manifest
   (`browser_specific_settings.safari.strict_min_version` = `16.4`, the
   service worker untouched) before the Xcode build.
2. **Containing-app UX** — the converter's app skeleton gets the Vexel
   name/icon and an "open settings" action; the privacy vault degrades to
   its no-op seal (no `chrome.offscreen`) exactly as on Firefox — no
   plaintext fallback is added.
3. **Native messaging replacement** — on macOS the containing app can
   receive extension messages through its `SafariWebExtensionHandler`
   (app-extension messaging); until the M66/M67 companion runtime exists,
   the loopback+HMAC bridge (ADR 0033) stays the active transport, and the
   `native-messaging` parity row keeps its `partial` verdict honestly.
4. **Privacy nutrition labels** — the App Store labels must match
   PRIVACY.md and the M20 inventory (zero data collection; no egress
   beyond the loopback bridge); the no-egress guard (`pnpm security`)
   stays green on the Safari manifest.
5. **iOS** — the same wrapper targets iOS Safari (extensions since iOS
   17); the touch/keyboard surfaces already ship the M154 layout and
   touch tokens, and the dictation/picker gaps in the matrix above are the
   documented limitations.
6. **TestFlight beta** — distributed by the maintainer; the beta feedback
   records the "core features work on Safari macOS" matrix row (paste,
   palette, export, repair) before the App Store review.
7. **Submission** — App Store Connect upload; approval is an external
   Apple action and is recorded here once granted.
