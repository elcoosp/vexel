---
'@vexel/core': minor
'@vexel/bridge': minor
'@vexel/protocol': minor
'@vexel/extension': minor
---

M90 — Skills registry client v2: multi-registry, verified publishers.
`@vexel/core` grows `skill-registry.ts`: the fail-closed registry config
(skills-sh / github-topics / git / local sources with kebab ids and
priorities), the deterministic ranking (verification, installs, recency,
name; source priority as the stable pre-sort), the signed publisher
manifests over the M15 bridge-auth HMAC primitives (sign/verify with key
ids; ADR 0082 records the sigstore/minisign tradeoff), the offline cache
with the pure fresh/revalidate/fetch ETag decision, the never-silently-
empty guarantee (every zero-item answer names source and code), and the
searchRegistries orchestrator over an injected fetch port (offline →
cached results with the fromCache badge). `@vexel/bridge` binds the
transport half: skills.sh with the M0 semantics (same endpoint/UA/429
window) plus ETag revalidation and the publisher-manifest header, the
`local` directory scan, the persisted atomic ETag cache, env
VEXEL_SKILL_REGISTRIES / VEXEL_SKILL_PUBLISHER_KEYS; GET /v1/skills/search
now answers { skills, fromCache, degraded } (catalog schema extended
additively). `@vexel/extension` renders the Verified publisher badge from
the provenance fields. Bench: rank 200 ≤ 1 ms p95, config parse ≤ 0.2 ms,
cache decision ≤ 0.05 ms, sign+verify ≤ 2 ms (measured 0.037 / 0.002 /
0.0003 / 0.083).
