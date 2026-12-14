# ADR 0095 — Package sanity: the engine never fetches, offline is the default posture, the opt-in buys registry facts (M119)

- Status: accepted (M119, milestones/M119.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M119 window); recorded in the repo at the M119 milestone PR

## Context

M119 (milestones/M119.md) asks for the package sanity checks: "Check dependencies suggested in answers against registries and local lockfiles, flagging nonexistent, very new, typosquatted, deprecated or incompatible-license packages." The acceptance criteria pull privacy and efficacy in opposite directions:

- "No registry calls without opt-in."
- "Seeded fake and typosquat packages flagged ≥ 95%."
- "Warnings explain evidence."

Every registry lookup reveals what the user is working on (the suggested names ride the query), and Vexel's first principle is "Local-first, zero telemetry by default." At the same time a hallucinated package name is only provably fake with registry data — the shape heuristic alone can suspect, not prove.

## Decisions

1. **The engine never fetches.** `core/package-sanity.ts` is pure (no `node:`, no DOM): every registry fact rides the `PackageRegistryPort`, and the offline port answers `null` (unknown) with ZERO I/O. The opt-in lives at the callers — the companion route builds the network port ONLY when the request carries the explicit `allowNetwork`, and the extension adds that key ONLY when the user turned `features.packageSanityNetwork` on (default OFF). The egress proof is a mock fetch that must never fire: pinned at the port level, the route level and the DOM level. The response names the mode it answered in so the footer can show the provenance.
2. **Offline is a real posture, not a stub.** The offline mode answers three things without a byte of network: the local-lockfile shortcut (a name already declared in the workspace manifests/requirements.txt answers ok WITHOUT a registry call — the four root manifests ride the same `parseManifestDependencies` the M117 grounding reads, from the trusted registered root only), the shape typosquat (a suggested name within edit distance 2 of a popular package is a SUSPECT on its own, with the evidence saying exactly what is missing), and `unknown` for everything else (nothing is asserted without data — the M117 "definitive miss" discipline inverted: here silence is the honest default).
3. **The seed vocabulary is bounded and documented.** The typosquat heuristic compares against a curated popular-name seed list (~40 npm, ~32 PyPI, ~24 crates, ~12 go modules — a seed, not a census) with the bounded edit distance (≤ 2, names under 4 characters excluded — the M36/M117 vocabulary discipline). Candidates are the safer alternatives on every typosquat finding. Network mode carries the real facts (age, downloads, maintainers, deprecation, license) that CONFIRM or clear the suspicion; a 404 is the one fact a miss proves and becomes the definitive nonexistent.
4. **Verdicts are severity-first and evidence-complete.** typosquat > nonexistent > license-blocked > deprecated > very-new > low-usage > ok/unknown; every finding accumulates ALL observed facts (existence, age, downloads, maintainers, edit distance, license) — a bare verdict is a bug the tests pin. The license check rides the workspace policy (allowlist or denylist, default denylist-empty — no invented legal stance); a null license blocks only under an allowlist.
5. **The network port is TTL-cached and timeout-bounded.** 10-minute TTL per (ecosystem, name), 4-second fetch timeout, tolerant parsing (a failed or malformed registry answer is `null` — unknown — never a guess), and the four registries are the plan's ecosystems: the npm registry, the PyPI JSON API, the crates.io API and the Go module proxy.
6. **The surface is non-blocking and readable.** The extension checks each completed turn's answer text over `packages.check` (one wire call per turn) and renders the inline warnings footer ONLY when something flagged (no chrome without findings — the M117 precedent); a failed call degrades to silence; the kill switch is `features.packageSanity` (default on — offline is the default posture), and the check never alters, holds or cancels the answer.

## Measured evidence (Linux, Node 24, packages/core/bench/package-sanity.bench.ts)

| Measurement | Result | Shape bound |
|---|---|---|
| Parser p95 (998-line answer, 4 ecosystems, 57 suggestions) | ~2.7 ms | < 20 ms (every turn runs it) |
| Typosquat candidates p95 (8 suspects × 2 ecosystems) | ~1.5 ms | < 5 ms |
| Full registry-backed check p95 (57 suggestions, in-memory port) | ~3.4 ms | < 50 ms |
| Seeded corpus (20 fakes/typosquats vs 20 legit popular names) | ≥ 95% flagged / 0 false positives | the plan criterion |
| Egress (offline port + default route + default DOM surface) | 0 fetch calls, provable by mock | "No registry calls without opt-in." |

## Consequences

- The `packages.check` wire method joins the catalog (read-shaped, `idempotent: true`, 20 s timeout, `index` capability — the workspace reads it performs are the lockfile backbone).
- The seed list is a checked-in constant: refreshing it is a data change with tests, not a schema change; a future companion-side refresh (the network cache warming the seed list) stays a local optimization, not an egress change.
- Registry API drift (field renames, rate limits) degrades to `unknown` findings by construction — never to wrong verdicts; a parser per registry keeps the blast radius per ecosystem.
