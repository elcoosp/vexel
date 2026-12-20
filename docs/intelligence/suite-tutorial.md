# The intelligence suite — tutorial (M140)

> M140 (milestones/M140.md) scope: "Docs and tutorials; privacy statement
> updated." This tutorial is the committed docs half of that row; the
> privacy half is the machine-readable inventory
> ([docs/privacy/inventory.yml](../privacy/inventory.yml)) that PRIVACY.md
> is generated from, which carries every suite key listed in
> [Storage and privacy](#storage-and-privacy) below.

Vexel's intelligence suite is the P4 feature set (M105–M139): on-device AI,
local embeddings, the thread library, memory notes, redaction, verification
badges, notebook mode, rich rendering. Everything computes on your device
or in the local companion — nothing is sent to a cloud. Every surface that
starts compute defaults OFF; you opt in, and you can turn each one off
again from the options page at any time.

## The first-run choice

Nothing in the suite runs before you opt in. Open the options page and
review the compute switches — each is a labeled settings field, and each
starts OFF:

| Surface | Setting (path in [settings-fields.md](../references/settings-fields.md)) | Default | What computes |
|---|---|---|---|
| On-device AI | `ai.enabled` | off | Chrome's built-in APIs or the bundled fallback engine (M105) |
| Prompt rewrite assist | `ai.rewriteAssist` | off | on-device rewrite suggestions (M113) |
| Local embeddings | `embeddings.enabled` | off | vector computation for semantic search (M106) |
| Reversible redaction | `piiRestore.enabled` | off | the local restore map (M116) |
| OCR intake | `imageIntake.ocr` | off | text recognition on images you attach (M130) |
| Voice dictation | `voice.enabled` + `voice.cloudAllowed` | off / cloud refused | local speech engine (M131) |
| Thread library | `library.enabled` (+ `library.autoCapture`) | off | local thread store (M108) |
| Prompt history | `history.enabled` | off | sealed history envelope (M94) |
| Usage insights | `features.usageInsights` | off | aggregate metrics, k-anonymized (M126) |
| Notebook mode | `features.notebook` | off | executing answer cells in the sandbox (M133) |
| Project instructions | `features.projectInstructions` | off | reading AGENTS.md/CLAUDE.md (M92) |
| Registry lookups | `features.packageSanityNetwork` | off | package sanity checks (M119) |

The interactive panels (citations, compare, branches, budget, snippets,
diagrams, reading mode, …) do not compute in the background — they render
when you open them, which is why they ship ON. The full switch list with
kill switches is [docs/settings.md](../settings.md).

## A ten-minute walkthrough

1. **Opt in to the suite.** Options → "On-device AI": enable `ai.enabled`
   and `embeddings.enabled`. The engine unloads after 120 s idle
   (`ai.idleUnloadSeconds`) — it never sits resident.
2. **See the governor.** The M105 resource governor refuses to start
   compute under data-saver or below 20% battery (not charging). This is
   not a setting — it is the `decideGovernor` gate every feature starts
   through, so a constrained device is never drafted into compute.
3. **Verify an answer.** Open any code answer: the verification badges
   (M117 grounding, M119 package sanity, M118 verify block) annotate
   unknown paths, typosquatted packages and unverified claims. The eval
   harness holds the grounding badge at ≥ 95% detection on the public
   corpus — see the committed report ([docs/eval-report.md](../eval-report.md)).
4. **Send a prompt safely.** The prompt-lint card (M114) and the PII
   redaction (M115) scan before send; redacted values can be restored
   locally after the answer arrives when `piiRestore.enabled` (M116).
5. **Save a thread.** Enable `library.enabled`, then capture a thread
   (M108): deduped by content hash, capped at 200 threads, sealed at rest
   under `vexel:thread-library:v1`.
6. **Curate memory.** Memory notes (M111) and personalization (M138)
   suggest preferences from evidence you approve; nothing is adopted
   automatically.
7. **Run a notebook cell** (opt-in via `features.notebook`, M133): cells
   are capped at 30 s wall clock, 1 MiB output and the preapproved package
   list — the M76 command-runner risk class, bounded.
8. **Turn it all off.** Every switch above flips back OFF; "Clear all
   Vexel data" removes the storage the suite wrote. The rollback path for
   each is the export → import restore the rollout drill exercises.

## Resource budgets (what the suite may use)

The committed audit ([resource-budgets.md](resource-budgets.md))
is generated from the real enforcement constants — per-call timeout and
input caps (M105), the idle unload, notebook wall-clock and output caps
(M133), the per-namespace byte budgets (M3), the knowledge document cap
(M128), consent-gated model downloads — and each budget names the settings
path that controls it. `pnpm intel:gate` re-derives every number at run
time and fails closed when a budget loses its enforcement or its user
control.

## Storage and privacy

The suite's storage keys, purposes, retention and user controls live in
the machine-readable inventory ([docs/privacy/inventory.yml](../privacy/inventory.yml));
PRIVACY.md is generated from it and
`packages/extension/test/unit/privacy-inventory.test.ts` fails CI when a
key exists in code without an entry. The suite's core keys:
`vexel:thread-library:v1`, `vexel:embeddings:v1`, `vexel:ai-models:v1`,
`vexel:pii-restore:v1`, `vexel:memory-notes:v1`. Network egress is
exhaustively listed in PRIVACY.md — the AI engine sources are scanned
against the blocked-primitives list (`AI_EGRESS_BLOCKED_PATTERNS`) by the
static privacy scans, and the v2.5.0 gate re-runs that scan live.

## The release gate

`pnpm intel:gate` is the v2.5.0 GA gate (M140): P4 exit criteria, eval
gates, defaults, the library upgrade matrix, the staged-rollout drill and
the docs/privacy artifacts, all fail-closed. Run it before any release;
[docs/releases/intelligence-rollout.md](../releases/intelligence-rollout.md)
is the committed drill report it re-renders.
