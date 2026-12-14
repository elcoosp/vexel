---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/extension': minor
---

M119 — package sanity: nonexistent, typosquat and deprecated dependencies.
core/package-sanity.ts adds the sanity engine: the four-ecosystem
suggestion parsers (npm/pnpm/yarn/bun install, pip install, cargo add,
go get AND the import forms — js/ts from/require, python imports with
the stdlib filter, rust use with the std filter, go imports — relative,
aliased and URL-shaped names never count), the typosquat heuristics
(bounded edit distance ≤ 2 over the curated popular-name seed
vocabulary, short names excluded, candidates = the safer alternatives),
the registry port (the engine NEVER fetches — null is unknown, never a
guess), the license check against the workspace policy (allowlist or
denylist, default denylist-empty), and the verdicts
(typosquat > nonexistent > license-blocked > deprecated > very-new >
low-usage > ok/unknown) with evidence lines that name every observed
fact — a bare verdict is a bug the tests pin. The companion reads the
local lockfiles (the four root manifests through the same parser the
M117 grounding uses, plus requirements.txt — trusted registered root
only) and owns the registry port: offline mode (the default) performs
ZERO network I/O and still answers the shape typosquats + the lockfile
facts; the network port fires ONLY on the request's explicit
allowNetwork opt-in (TTL-cached 10 min, timeout-bounded 4 s, a 404 =
the definitive nonexistent — npm registry, PyPI JSON API, crates.io
API, the Go module proxy). The `packages.check` wire method rides the
`index` capability and names the mode it answered in. The extension
checks each completed turn's answer text (offline by construction —
the network opt-in `features.packageSanityNetwork` defaults OFF) and
renders the inline warnings footer only when something flagged, with
the evidence and the "did you mean …?" alternatives; a failed call
degrades to silence. The kill switch is `features.packageSanity`
(default on — offline is the default posture). The seeded corpus flags
100% of the fakes/typosquats with 0 false positives; the egress proof
(a mock fetch that never fires without the opt-in) is pinned at the
port, route and DOM levels. ADR 0095 records the decisions. Bench: a
998-line answer parses in ~2.7 ms p95 — every turn runs it before any
wire call.
