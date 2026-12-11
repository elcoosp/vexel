# Browser parity (M151)

> [M151](../milestones/M151.md) — "Manifest generation per browser from one
> source with tests" and "Parity matrix doc with automated feature probes";
> acceptance criterion, quoted verbatim: **"Parity matrix shows documented
> gaps only."**

Vexel ships three store packages from ONE committed Chromium manifest
(`packages/extension/public/manifest.json`):

- Chrome Web Store & Microsoft Edge Add-ons: the dist manifest verbatim.
- Firefox AMO: derived in memory by `deriveBrowserManifest`
  (`@vexel/core`, `packages/core/src/browser-parity.ts`) inside
  `buildFirefoxZipFromDist` (`@vexel/testkit`). The derivation makes
  exactly two changes, both MDN-pinned
  ([manifest.json/background](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background)):
  1. `browser_specific_settings.gecko` is added — id `vexel@elcoosp.dev`,
     `strict_min_version` `121.0` (Firefox 121 starts the background page
     reliably), `data_collection_permissions.required: ["none"]`.
  2. `background.service_worker` becomes `background.scripts` — Firefox MV3
     runs non-persistent event pages and does not support service workers
     (bug 1573659); `background.type: 'module'` is kept (supported from
     Firefox 112, above the 121 floor).
- The AMO source archive (M22) stays byte-reproducible:
  `pnpm release:verify` builds every archive twice and fails on any byte
  difference.

The matrix below is generated from `PARITY_FEATURES` — the same table the
runtime probes (`packages/extension/src/features/browser-compat.ts`) and
the Doctor `platform.compat` check answer. A degraded row without a
documented gap and an owning seam fails `buildParityMatrix`, so
"documented gaps only" is enforced in code.

## Feature matrix

| Feature | Chrome | Edge | Firefox | Documented gap |
|---|---|---|---|---|
| Background service worker | native | native | unavailable | Firefox MV3 runs non-persistent background scripts; the Firefox manifest swaps the service worker for background.scripts (event page). |
| File System Access pickers | native | native | unavailable | showDirectoryPicker/showSaveFilePicker do not exist on Firefox; folder connect answers supported=false and the bridge write pipeline (preview, confirm, undo) stays available. |
| Page-world SpeechRecognition | native | native | unavailable | the dictation relay has no SpeechRecognition engine; dictation refuses with its typed verdicts instead of a dead session. |
| Offscreen documents (privacy vault) | native | native | unavailable | chrome.offscreen does not exist on Firefox; vault ops answer null and the opt-in answer cache degrades to no-op — there is deliberately no plaintext fallback (ADR 0013). |
| Optional host permissions | native | native | partial | Firefox grants MV3 host permissions at runtime from the extensions panel instead of at install; the onboarding/doctor flow must verify the grant before site access is offered. |
| Native Messaging | native | native | native | — |
| scripting.registerContentScripts | native | native | native | — |
| web_accessible_resources (MV3 object form) | native | native | native | — |
| visualViewport (keyboard tracking) | native | native | native | — |

Sources opened for this table: the MDN
[manifest.json/background](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background),
[optional_permissions](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/optional_permissions)
and
[scripting.registerContentScripts](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/scripting/registerContentScripts)
pages (Firefox 102+ full support; the 121 floor covers it), plus the
runtime seams named in each gap row (`fs-host/core.ts`, `vault-client.ts`,
`voice-dictation.ts`, `site-access.ts`).

## Automated probes

- `pnpm test:unit` pins the probe table itself
  (`packages/core/test/browser-parity.test.ts` +
  `packages/extension/test/unit/browser-compat.test.ts`): Chrome/Edge
  derive verbatim, Firefox gets exactly the two documented transforms, and
  the probe mapping answers the table's verdicts per browser shape.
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
6. **Submission** — `pnpm store:sync:firefox` (extship, credentials in
   `docs/store-deploy-env.md`) uploads
   `release/vexel-extension-firefox.zip` +
   `release/vexel-source-firefox.zip`; approval is an external
   Mozilla action and is recorded here once granted.
