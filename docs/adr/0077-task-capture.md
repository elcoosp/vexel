# ADR 0077 — Task capture: checkbox detection, the file is the truth, no token in the extension

* Status: accepted (M85)
* Date: recorded at implementation

## Context

M85 (milestones/M85.md) closes the "long answers produce implicit plans" gap: capture action items into `TODO.md`, a workspace tasks file, the clipboard — or GitHub issues through the companion. The pieces existed — the M49 ResponseModel (features consume answers without touching the DOM), the M17/M21 safe write pipeline (preview → confirm → atomic → undo) and the M16 workspace confinement. What needed deciding was what counts as a task, who owns the done-state once the file exists, and how far the issue target reaches before M86's keychain lands.

## Decision

1. **The checkbox is the opt-in; everything else is prose.** Detection (`core/task-capture.ts` `detectChecklistItems`) recognizes ONLY `- [ ]` / `- [x]` / `* [ ]` / `1. [ ]` rows; plain bullets, headings and prose never become tasks. Headings become per-item provenance (`heading` + 1-based `line`), ids are the kebab slug of the text (≤ 40 chars, deduped `-2`/`-3` suffixes) so re-detection is deterministic and manual capture (`taskItemId`) rides the same vocabulary.
2. **The file is the source of truth on done.** `planTaskFileWrite` merges by id: rows the file already has keep their file state (the UI syncs to the file — the "checked in file ↔ UI" direction users actually hit), the selection appends only ids the file does not know, grouped under the new turn's backlink section (`## [thread <id> / <turn>]`). Re-planning a captured selection returns the existing body untouched — idempotent, no duplicate rows, no duplicate backlinks. `parseTaskFile` reads the user's own checkbox files too (rows outside our sections group under `(existing rows)` and are never pruned).
3. **No new wire method — the file target rides fs.write.** The plan produces the exact bytes; the existing fs.write → fs.writeConfirm pipeline carries preview, confirm, atomic write and undo (M17's guarantees for free, least privilege — no parallel `tasks.*` surface, no new capability to grant). The M85 "targets: TODO.md, workspace tasks file" are both relative-path plans; path-unsafe targets refuse before anything is planned.
4. **The issue target is hidden, not degraded, until M86.** Without a companion-held `secret://…` keychain reference the dispatch REFUSES ("tokens never sit in the extension" — the milestone's own scope note). When the reference exists, offline parks the batch in the bounded 20-slot queue, online drains the queue first and rate-limits at 5 attempts/60 s with an ISO retry stamp, and the plan NEVER carries the reference value — the companion resolves `secret://…` inside its own process at dispatch time.
5. **The clipboard is the escape hatch with the backlink baked in.** `- [ ] task` rows plus `(from thread <id>, <turn>)` — the paste stays traceable without a GitHub round-trip.

## Consequences

- Tasks live in plain Markdown the user owns; Vexel's renderer tolerates foreign checkbox files and never rewrites rows it did not capture (append-only merge).
- The GitHub/Linear targets activate in M86 by passing the companion's keychain reference into `planIssueDispatch` — no schema change, only the refusal branch stops firing.
- Detection is checkbox-only by design; heading-only "checklists" need an explicit scope RFC before they widen the detector.
