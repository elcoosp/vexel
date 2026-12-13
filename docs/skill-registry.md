# Skills registry client v2 (M90)

The multi-registry search behind the palette's remote rows: several
configured registries per workspace (skills.sh, GitHub topics, private git,
local folders), deterministic ranking, verified-publisher badges from signed
manifests, an offline cache with ETag revalidation, and error surfaces that
always name their cause.

Milestone: `milestones/M90.md` (track SKILL, v1.5.0; addresses BUG-35). The
pure engine lives in `packages/core/src/skill-registry.ts`; the transport half
(skills.sh HTTP with the M0 semantics, the local directory scan, the persisted
ETag cache) is `packages/bridge/src/skills-registry.ts`, consumed by the
`GET /v1/skills/search` route.

## Config

Registries come from `VEXEL_SKILL_REGISTRIES` (JSON `{ sources: [...] }`);
absent, the default single skills.sh source applies (backward compatible).
Trusted publisher keys come from `VEXEL_SKILL_PUBLISHER_KEYS` (JSON
`[{ keyId, material }]`, standard-base64). Every source carries a kebab `id`,
a `kind`, an `url` and an integer `priority`; the parse is fail-closed and a
malformed config is a named config error, never an empty registry.

## Verified publishers

A registry may ship a publisher manifest (the `x-vexel-publisher-manifest`
response header on skills.sh): an HMAC-SHA256 signature over the canonical
manifest string (version, publisher, key id, algorithm), keyed by a trusted
publisher key — the same crypto and key-id rotation model as the M15 pairing
wire (ADR 0082 records the tradeoff against the plan's sigstore/minisign
mention: zero new dependencies, same trust shape). Items whose publisher
matches a valid manifest answer `verification: 'verified'`; everything else is
`unsigned`; a manifest that fails verification labels its items `invalid` AND
degrades the search with the reason — never silently trusted, never silently
dropped. The palette renders the "Verified publisher" badge from this field.

## Offline cache and errors

Each source's last answer is cached with its ETag (persisted in the bridge
cache dir, atomic tmp+rename). Within the 5-minute TTL the cache serves
without the network; stale entries revalidate with `If-None-Match` (304 →
cache). A failing fetch serves the cache WITH a named degradation —
"Offline search returns cached results with a badge." — and a search that
returns zero items always explains itself:
"Errors are specific, never an empty list."
The response carries `fromCache` (the badge) and `degraded`
(`{ sourceId, code, message }` per failing source) alongside the ranked
`skills`.

`git` and `github-topics` sources are configured kinds the engine accepts;
this bridge build does not transport them yet — they degrade with a specific
`INVALID_CONFIG` naming the source (documented gap, tracked for the M148
team-repository work).

## Benchmarks

`node packages/core/bench/skill-registry.bench.ts` (in the `pnpm bench`
chain): rank 200 merged candidates ≤ 1 ms p95, 2-source config parse
≤ 0.2 ms, cache decision ≤ 0.05 ms, one manifest sign+verify round trip
≤ 2 ms (measured 0.037 / 0.002 / 0.0003 / 0.083).

Run `node examples/skill-registry.mts` for the end-to-end walkthrough without
a browser.
