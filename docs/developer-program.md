# The Vexel developer program (M162)

> [M162](../milestones/M162.md) scope line, quoted: **"Docs and developer
> program launch."** This page is the program's front door: what the SDK
> is, how a plugin gets built, reviewed and shipped, and the rules every
> published plugin agrees to. The engineering guarantees behind it are
> pinned by the platform gate (`pnpm platform:gate`), which fails while
> any linked surface below drifts.

## What you can build

A Vexel plugin is a reviewed bundle: a `vexel-plugin.json` manifest, one
JavaScript entry and assets, distributed through the signed store
registry. Plugins contribute commands, context providers, code actions
and panels (the M142 API v1), run inside a sandboxed module Worker with
no DOM, storage or network primitive of their own, and reach the host
ONLY through capability calls the user grants. The security model is the
M141 runtime, reviewed and closed in
`docs/security/plugin-runtime-review.md`; the short version:
isolation is structural, the broker is fail-closed, every bundle is
hash-verified and nothing auto-approves.

## The surfaces

| Surface | Where | What it gives you |
|---|---|---|
| Plugin API v1 | `packages/plugin-api/src/api.ts` | the typed `vexel` object: commands, context providers, code actions, panels (M142) |
| `define()` helper | `packages/plugin-api/src/define.ts` | declare the manifest-typed plugin with frozen capabilities |
| Test harness | `packages/plugin-api/src/harness.ts` | run a plugin headless against the real broker table |
| Dev kit | `packages/core/src/plugin-kit.ts` | the scaffolder, the linter, hot-reload session records (M143) |
| Runtime tables | `packages/core/src/plugin-runtime.ts` | the manifest grammar, lifecycle, broker and budgets your bundle runs under |
| Store pipeline | `packages/core/src/plugin-store.ts` | the automated review your submission passes, the signed registry, revocation |
| Stability policy | `docs/api-stability.md` | what may change in a minor and what waits for a major |
| Migration guarantees | `docs/compatibility-v3.md` | what the host reads, upgrades and refuses on first run |

The two first-party reference plugins —
`packages/plugin-trackers/src/index.ts` (issue trackers as provider
plugins) and `packages/plugin-docs/src/index.ts` (docs providers via the
same API) — are the executable templates: copy one, rename the manifest,
and you have a working submission skeleton.

## Build and test a plugin

1. Scaffold: the M143 kit's `PLUGIN_KIT_TEMPLATE_VERSION` template emits
   a manifest-typed skeleton with the entry stub and the contribution
   declarations (see the walkthrough in `examples/plugin-kit.mts`).
2. Lint: the kit's permission linter is the same least-privilege analysis
   the store review runs — fix its findings before submitting.
3. Test: drive the plugin through the harness against the real broker
   (`packages/plugin-api/src/harness.ts`); the contract suite pins host
   versions N and N-1 (see `packages/plugin-api/test/contract.test.ts`).
4. Submit: bundle → `reviewPluginSubmission` runs the automated checks →
   a human review decision → the signed index publish.

## Publishing rules (the program contract)

- **Reviewed bundles only.** MV3 forbids remote code; a bundle that
  imports from the network is blocked by the review's remote-code check,
  and the exfiltration-class sample (declared but unjustified
  `network.fetch`) is blocked by the justification check.
- **Least privilege.** Declare only the capabilities the entry uses; the
  reviewed manifest is the ceiling — a user grant can never exceed it.
- **Secrets never.** The M18 scanner runs over every bundle byte; a
  submission carrying a live secret is blocked at review, not at runtime.
- **Signed distribution.** The registry index is HMAC-signed with key-id
  rotation; a client refuses byte drift before it checks the signature.
- **Revocation is fast.** The revocation list polls daily and never
  lapses silently; a revoked plugin disables through the runtime's
  transition table within the plan's 24 h bar.
- **Semver honesty.** Declare the minimum host API you need; the host
  runs you while the MAJOR matches (the policy:
  `docs/api-stability.md`).

## Where the guarantees are enforced

The program's promises are not prose — the M162 platform gate re-runs
them on every push: the conformance sweep over the five site adapters,
the plugin lifecycle/broker/store-review drill legs, the compatibility
and stability docs byte-compared against the live constants
(`docs/compatibility-v3.md`, `docs/api-stability.md`), and this page's
own links resolved against the tree. A surface that drifts fails CI
before a developer ever hits it.
