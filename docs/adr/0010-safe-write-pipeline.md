# ADR 0010: The safe write pipeline — WritePlan, atomic writes and the journal

| Field          | Value                                        |
| -------------- | -------------------------------------------- |
| Status         | Accepted                                     |
| Date           | 2026-12-05                                   |
| Milestone      | [M17](../../milestones/M17.md)               |
| Audit findings | SEC-11                                       |

## Context

M0.1 unified the write deny matrix in `@vexel/core` (`checkWritePath`), but
the write itself stayed a plain `fs.writeFile`: non-atomic (a crash mid-write
leaves a partial file — the audit's data-loss class), silent on overwrite
(no diff, no confirmation), and the extension's save flow still fell back to
the browser writer whenever the bridge answered anything but `ok:true` —
including policy denials (SEC-11: "the fallback bypasses the bridge's
denials"). M18 (secret redaction), M21 (extension-origin fs host), M54
(apply v2) and M81 (checkpoints) all sit on top of "one write pipeline", so
the plan shape, the wire contract and the journal location are the
expensive-to-reverse decisions.

## Decision

1. **One verdict, every transport.** `@vexel/core/write-plan` produces
   `WritePlan {relPath, before, after, mode}` and `validateWritePlan(plan,
   policy)` answers `allow / deny / needs-confirm` with reasons (readonly
   workspaces, the shared SEC-06 matrix plus workspace deny globs, the
   `max_file_size` cap). The bridge pipeline and the FS-Access writer call
   the same function; a denial is FINAL on both — the extension's save
   drawer surfaces the reason and never falls back to the browser writer
   behind the policy's back (the SEC-11 fix). Transport-level failures
   (bridge unreachable) keep the documented zero-server fallback.
2. **Overwrite = needs-confirm, enforced at the pipeline.** The `/v1/fs/write`
   v2 route answers a pending overwrite with
   `{status: 'needs-confirm', planId, diff, bytes}` and touches nothing; the
   drawer renders the unified diff (`unifiedDiff`, a minimal LCS preview
   that M55 will extend for full patch handling) and the user applies the
   write through `POST /v1/fs/write/confirm {planId}`. Plans live in memory
   (50 max, 10-minute TTL), so a stale drawer answers 404 instead of
   re-applying. Creates pass through as `allow` and are journaled for undo.
3. **Atomicity: temp + fsync + rename in the same directory.**
   `atomicWriteFile` creates an exclusive temp file (`.<name>.vexel-tmp-<rand>`,
   `wx`), writes, fsyncs, and renames over the target, preserving the
   previous file's mode and the exact bytes (EOL style included). A rename
   failure removes the temp and leaves the old content; a `kill -9` between
   the temp write and the rename leaves either old or new bytes — never a
   partial file (crash-tested with a real SIGKILLed child process).
4. **Journal under `.vexel/journal/` with a 50 MB ring.** Each applied
   write records `{relPath, before, after, createdAt, bytes}` (0600, atomic
   write, fsync) BEFORE the target write; if the target write fails, the
   entry is rolled back. `before` is stored base64-encoded so
   `undo(journalId)` restores the previous bytes EXACTLY (property-tested),
   and a create's undo removes the file. Eviction deletes the oldest
   entries above 50 MB. Journal ids are validated as plain file names — no
   traversal through the undo path.
5. **The legacy alias keeps its wire shape.** `/write-file` (deprecated, one
   minor) still answers `{ok, relPath, bytes}` for overwrites — but now
   through the same atomic writer and journal, so the v0.3.x extension gets
   crash-safety and undoability without a contract change. The v2 write
   additionally returns `journalId`; the new `/v1/fs/write/confirm` and
   `/v1/fs/undo` routes are v2-only (no legacy alias).
6. **Extension flow.** The catalogue gains `fs.writeConfirm` and `fs.undo`
   (plus the needs-confirm fields on the `fs.write` response), the
   background worker proxies them as signed /v1-only methods, and the
   code-save drawer renders the diff preview with an explicit
   Overwrite / Keep choice. All new user-facing strings are extracted into
   the nine locale catalogs.

## Consequences

- Every write pays one verdict (measured: ≈ 0.15 ms p95 — the SEC-06
  matrix compile dominates; acceptable at once-per-user-action) and one
  journal record; the atomic write doubles the fs work per save, which is
  the price of the never-partial guarantee.
- The journal lives inside the workspace under a hidden directory the user
  facing write policy can never target (M16's hidden-segment rule), so undo
  artifacts cannot be overwritten through the API.
- The FS-Access (browser) path runs the SAME pipeline over the handles
  (M17's remaining scope, landed after the bridge half): the fs-host
  `write-pipeline` reads the real previous content through the handle, so
  overwrites answer needs-confirm with the unified diff, creates are
  journaled, and undo restores bytes exactly. The extension-side journal
  lives in the fs-host document's IndexedDB (`vexel-fs-host-db`, `journals`
  store — extension storage, the location M17 allows) with the same 50 MB
  ring; the platform's swap-file-backed `createWritable()` provides the
  never-partial guarantee (the bytes replace the target only on close),
  and the pipeline adds the journal rollback so a failed close leaves no
  orphan entry. Handle failures stay BUG-20-typed (`NotAllowedError` →
  `permission`).

## References

- `milestones/M17.md` (scope, acceptance criteria, test plan)
- `docs/adr/0008-bridge-v2-router-and-pairing.md` (route table, taxonomy)
- `docs/adr/0009-workspaces-and-fsguard.md` (workspace policy inputs)
