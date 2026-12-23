---
'@vexel/core': minor
'@vexel/extension': minor
'@vexel/testkit': minor
---

M26 — the mutation-score gate lands: Stryker measures the M26 goal-named core
surfaces (`pnpm mutation`: the ignore matcher, fence, frontmatter parser,
path policy, the diff/patch engine and the secret-scanner mechanics, with
`break: 75`) and the repair primitives (`pnpm mutation:repair`: the
`src/features/repair/` pure stage pipeline, same bar), the reducer
(`pnpm mutation:summary`) writes the committed, fingerprinted score
artifacts (`docs/mutation/core.json`, `docs/mutation/repair.json`), every
survivor carries a verdict in `docs/audits/m26-mutation-triage.md`, and the
`packages/testkit` gate module rides `pnpm test:unit` — an artifact that is
missing, doctored, stale against the tree or carries an untriaged survivor
fails the standard suite (the ADR 0017 rule: a score that only exists on a
scheduled run cannot fail a PR).
