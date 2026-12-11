---
'@vexel/extension': minor
'@vexel/core': minor
'@vexel/testkit': minor
---

M151: Firefox parity — the one-source manifest derivation and the code-enforced parity matrix (ADR 0063). The committed Chromium manifest stays the single source: `deriveBrowserManifest` in `@vexel/core` derives the Firefox AMO manifest in memory (the gecko block — `vexel@elcoosp.dev`, `strict_min_version` 121.0, `data_collection_permissions: ["none"]` — plus the MDN-pinned `background.scripts` event-page swap), and `buildFirefoxZipFromDist` consumes it instead of the hand-written M22 patch. `PARITY_FEATURES` is the automated probe vocabulary; every degraded row must document its gap and its owning seam or the matrix builder throws, and `docs/parity.md` is pinned line-wise against the engine (docs-match-code). The extension binds real runtime probes (`features/browser-compat.ts`) into a new Doctor `platform.compat` check that names the documented limits instead of failing silently; `docs/parity.md` also carries the AMO review checklist and the CI Firefox legs now run the full portable suite set (unit, dom, ui-dom, contracts, budgets).
