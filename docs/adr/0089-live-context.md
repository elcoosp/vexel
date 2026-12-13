# ADR 0089 — M100 live context: the daemon-scoped registry, the byte-exact delta format, and the ignore-first detection

* Status: accepted (M100)
* Date: recorded at implementation

## Context

M100 (milestones/M100.md) subscribes conversations to files/packs and offers "one-click update attachments or send-only-the-diff for changed files". Acceptance criteria: "Delta attachments reproduce current file when applied to the old version.", "Nudges appear within 2 s of change.", "No nudge for ignored files." The M70 watcher already produces debounced, ignore-filtered batches; M45 packs exist; the M41 attachment chips already surface attached context.

## Decision

1. **The registry is daemon-scoped metadata.** `vexel.live-subs/v1` (core, max 64 threads, fail-closed parse): per-thread relPath + pack subscriptions, the content HASH of the last attached version per path, and the per-thread mute. No file content, no prompts — the privacy inventory documents it as metadata. Subscriptions live on the daemon (a restart clears them; re-subscribing is one click — the deliberate failure mode, not a durability bug).
2. **Detection is ignore-first and per-thread.** `planLiveNudges` filters the watcher batch through the SAME `compileGitignore` machinery the M70 watcher uses BEFORE the registry is consulted, then suppresses hash-identical paths and muted threads. The nudge event publishes synchronously inside the batch-handling tick — the "within 2 s" budget (`NUDGE_DEADLINE_MS = 2000`) is measured by the companion test against the real emission gap.
3. **The delta format is explicit and byte-exact or nothing.** `### Delta: <relPath> (from → to)` over unified hunks (`@@ -a,b +c,d @@` with `-`/`+` lines; no context lines — the reconstruction verifies each removed line against the old text). `applyLineDelta` reproduces the new file byte-for-byte or refuses (never fuzzy-applies); `computeLineDelta` trims the common prefix/suffix and LCSes the bounded middle. Inputs past 2000 lines refuse honestly — the caller falls back to a FULL re-attach rather than shipping a truncated, lying delta. The composed attachment rides the M18 secret policy (default `redact`) and the token estimate.
4. **The wire surface rides the `workspace` capability.** `live.subscribe` / `live.attach` / `live.setMuted` / `live.unsubscribe` mutate METADATA-ONLY registry state (paths + hashes — no fs, no exec, no process), so they are not M74 power flows; the same shape as `workspace.watch`. Nudge payloads publish through the event broker (`live.nudge`), never through the routes.
5. **The UI nudge is a planner-rendered chip.** The extension consumes `live.nudge` events, renders "N files changed since attached" rows, and offers the one-click actions (refresh re-attach; the delta compose when the old version content is available to the caller). The chip copy rides Lingui; the surface never shapes detection decisions itself.

## Consequences

- The delta engine is reusable beyond the chip (the composer drawer and the M98 MCP results can adopt the same header conventions).
- A watcher `overflow: true` batch (M70's honest cap) may miss nudges — the subscription UI surfaces a "resync" affordance instead of pretending completeness.
- Protocol/format drift is a reviewed change to one core module; the byte-exact property test is the regression gate.
