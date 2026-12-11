---
'@vexel/testkit': minor
---

M175: the documentation platform v2 — a versioned, searchable, zero-dependency docs site generated from the live registries (ADR 0058). API references render from the protocol `CATALOG`, the M4 settings schema and the M3/M20 storage key registry, pinned docs-match-code in `docs/references/*.md`; the 50-recipe cookbook pairs each guide with a `run()` that executes the capability against the real modules in CI (`runCookbook()`, never-throw runner); the site builder emits `docs/site/` with archived version snapshots under `version/<v>/` (release script `--archive <version>`), an idf-weighted search index the inline client replays, a demos page over the recorded M8 fixture corpus, and a localization pipeline with extract + completeness gates over the site chrome. Byte budget and link integrity are enforced by the docs-match suite; `pnpm bench` gains the M175 build-cost gate.
