# ADR 0024 — Attachment manager: adapter-backed ledger, one truth for the composer (M41)

- Status: accepted (M41, milestones/M41.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027 Q4 (M41 window); recorded in the repo at the M40/M41 milestone PR

## Context

M41 (Attachment manager panel) needs to "show and manage everything
attached to the current composer — rename, remove, reorder, replace,
inspect — with token/size totals". Attachments live in two places at once:
the composer's file input (where the M39/M40 paste pipeline lands its
files) and the host's own chip tray (drag-dropped files Google renders as
`role="listitem"` chips). Before this decision no module listed both, and
the M7 `SiteAdapter` contract had no attachment surface at all — so a
panel would have to re-derive the tray with raw selectors, breaking the
M7 rule that only the adapter knows the site DOM.

Two contract questions are expensive to reverse:

1. whether `attachments()`/`removeAttachment()` are required `SiteAdapter`
   members,
2. how a chip removal can be trusted.

## Decision

1. **Optional adapter members.** `attachments?()` and
   `removeAttachment?()` are OPTIONAL on `SiteAdapter`. Every existing
   adapter consumer and test double keeps compiling (the M7 contract is
   backward compatible), features degrade when absent, and the panel
   falls back to a generic structural scan (composer-form file inputs +
   `role="listitem"` chip rows) when the adapter predates M41. The
   google-ai-mode adapter implements both.
2. **One truth, merged and de-duplicated.** The panel builds its list
   through `buildAttachmentLedger` (`features/attachment-ledger.ts`, pure):
   file-input entries first (content/rename/reorder capable), host chips
   after, same-named entries collapsed with the file-input entry winning.
   Totals use the shared len/4 token stub (content-known items call
   `estimateTokens`; byte-only items run the same ratio over bytes), so
   the ±5% acceptance bar is satisfied by construction — one formula, no
   second opinion.
3. **Removal is verified, never hopeful.** Input-backed removal goes
   through the M40 `removeAttachedFile` seam (DataTransfer rebuild).
   Chip removal clicks the host's LAST control inside the chip row (the
   corpus shape; locale-neutral — never label text) and then VERIFIES the
   chip actually left the DOM within a bounded window (500 ms), resolving
   false on failure: "simulate user click on host remove control via
   adapter, verify" is implemented literally, fail-closed.
4. **Reorder where the host allows.** Only input-backed files reorder
   (DataTransfer rebuild in the new order, a bounded swap that cannot
   drop an entry). Host chips would need re-attach on this host — the
   panel renders their arrows inert rather than pretending (M41: "rename
   and reorder where the host allows, else re-attach").
5. **Sync is push-based.** A scoped MutationObserver on the composer +
   input change events re-render the panel (rAF/macrotask-batched, never
   a poller — the M10 rule); the acceptance bar "always reflects host
   state within 300 ms" is pinned by test. The kill switch is the new
   `features.attachments` (M6 pattern).

## Consequences

- `docs/adr/README.md` grows rows 0023–0024; the adapter health ledger
  gains `composer.attachments` / `composer.attachment-remove` anchors
  (reported only when the seam is exercised).
- Future adapters (Gemini, ChatGPT, … at M155+) inherit the same optional
  seam — a site without chip removal simply leaves the panel's Remove
  disabled for chips.
- M48 (rich intake) can extend `AdapterAttachment` with media kinds
  without breaking today's consumers (the type has room: `file`,
  `removeControl`).

## References

- milestones/M41.md (scope + acceptance criteria, quoted in the modules)
- ADR 0023 (the M40 naming/undo seams the panel removes through)
- `docs/adr/0022-paste-pipeline-v2.md` (the file-input attachment source)
