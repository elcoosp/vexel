---
'@vexel/companion': minor
'@vexel/testkit': minor
---

M103 — companion docs, troubleshooting and guided demos: the
troubleshooting decision trees (`packages/companion/src/troubleshooting.ts`)
cover the doctor's 12-check vocabulary one node per check — ordered
symptom → command → expected steps over the real CLI verbs — and every
non-ok doctor finding now links its doc page (the ROADMAP M103 acceptance
criterion "Each Doctor failure links to a doc page"): the CLI doctor
output carries the anchor (`--json` gains a `doc` field), the generated
`docs/companion/troubleshooting.md` is pinned docs-match-code, and the
symptom titles are localized for the top doc locales (en/fr/de/es/ja) with
complete-catalog checks; the per-OS install & verification sheet
(`packages/companion/src/install/os-docs.ts` →
`docs/companion/install-os.md`) is generated from the real M67
registration derivations, so every copy-paste `install`/`cat`/`reg query`
command names the exact path the installer writes; the security-model
explainer (`docs/companion/security-model.md`) renders its enforcement
table from the core `POLICY_ENFORCED_METHODS`/`AUDITED_METHODS`/
`riskForRequest` tables; the guided-demo planner
(`packages/testkit/src/companion-demos/`) owns the
`vexel.companion-demos/v1` manifest and four core flows, the Playwright
recorder (`scripts/capture-companion-demos.ts`, `pnpm demos:capture`)
records them over the built extension and a live daemon, and release.yml
re-captures on every tag ("Demos regenerate automatically on release");
the troubleshooting bench pins the doctor→doc-link path at ≤ 0.05 ms p95.
