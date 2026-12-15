---
'@vexel/extension': minor
---

M167 — GitLab, Bitbucket and Gitea context providers. The M166 GitHub
context seam is generalized into a provider interface: the forge table
(`FORGE_PROVIDERS` — host, API base, auth scheme, CI-log grammar), the
five-kind URL router over the three forges (`parseForgeUrl`), the M166
trimmers re-exported forge-neutrally plus the per-forge CI-log trims
(GitLab `section_start`/`section_end` with the `ERROR:` convention,
Bitbucket's honest single-stream rule, Gitea's GitHub-compatible
`##[group]` grammar), the per-forge keychain-reference API planner
(`PRIVATE-TOKEN`/`basic`/`bearer` by reference — never token bytes) and
the same compose gate (private-confirm-required fail-closed, the M18
redact, the payload cap, the no-send insert). The background handler
(`background/forge-net.ts`) gates on `features.forgeContext`, checks the
per-host optional origin grant, harvests the fixture-shaped DOM through
the provider recipes (the dom suite is the canary) and focuses (or
opens) the assistant tab over the extension-internal wire. The
registered features: the canary-anchored `forgeContext` menu on the
three forge hosts and the AI-Mode `forgeReceiver`. Settings:
`features.forgeContext` (default on). Locales: the new forge strings
land complete in all 24 catalogs. Docs: docs/forge-context.md,
docs/settings.md, ADR 0118.
