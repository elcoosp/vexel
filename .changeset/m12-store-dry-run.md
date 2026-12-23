---
'@vexel/core': patch
'@vexel/protocol': patch
'@vexel/bridge': patch
'@vexel/extension': patch
'@vexel/testkit': patch
---

M12 — the store submission dry-run runs for real: `extship` 0.1.2 and `addons-linter` 10.18.0 are pinned exactly in the root devDependencies (dependency-policy §7 notes), the `store:*` scripts speak the real extship 0.1.2 subcommand interface (the pre-release `--target`/`--validate-only` shapes are removed and regression-guarded by the argv-contract test), `@vexel/testkit` gains the store dry-run harness (`runStoreDryRun`: artifact legs over the store archives, the real addons-linter Firefox leg, the fail-closed `E_STORE_CREDENTIALS` Chrome leg with blocked-credential CI semantics), `scripts/store-dry-run.ts` and `scripts/store-sync.ts` expose it as `pnpm store:dry-run` / `store:validate` / `store:sync:*`, and the release.yml store-dry-run job runs the pinned tooling with no ad-hoc `npm i -g`.
