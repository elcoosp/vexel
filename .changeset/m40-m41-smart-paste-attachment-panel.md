---
'@vexel/extension': minor
---

M40 — smart paste (content-type detection, naming, preview, undo): every
intercepted large paste now runs a pure detector pipeline before the attach —
fence-tag and bare-token language detection (Python, JS, TS, Rust, Go, Java,
shell, SQL, HTML, CSS), JSON validity, stack-trace shapes for JS/Python/
Java/Rust/Go, unified-diff headers (git + plain), timestamped/leveled logs,
bare-URL lists and delimited/pipe tables — each with a confidence that gates
the new `paste-<kind>[-<language>]-<shortid>.<ext>` filename strategy against
the `input.smartPasteConfidence` setting (percent, default 65; 0 keeps the
M39 honest `paste-<id>.txt` fallback, and below-threshold detections never
carry a lying extension). The attach verdict mounts a Shadow-DOM preview
chip with the kind badge, first lines, size, token estimate and secret-scan
findings, plus the undo window: Undo restores the exact original text and
removes the attachment, "Paste inline" is the same removal offered as a
choice, and Rename/Remove act on the attached file directly. Clipboard
events carrying files/images are never intercepted (routed to M48). The
detector is corpus-gated at ≥ 95% accuracy (45 labeled samples, property
test over determinism/content-preservation) and bench-gated (corpus shapes
≤ 0.5 ms p95, 200 kB worst case ≤ 10 ms).

M41 — attachment manager panel: the M7 adapter contract grows an optional
attachment seam (`attachments()` listing the composer's chip tray plus the
composer file input's files, and `removeAttachment()` that clicks the
host's own remove control and VERIFIES the chip left the DOM — fail-closed
on refusal), so pre-M41 adapters and test doubles keep compiling and
features degrade. A pure ledger (`attachment-ledger.ts`) merges both
sources with de-dup and computes per-item size/tokens/secret status with
the M18 engine and the shared token stub (totals ±5% by construction), the
budget meter warns at >80% and flags >100% of `context.tokenBudget`, and
reorder is a bounded swap over the input-backed files only (host chips
would need re-attach). The panel is a Shadow-DOM dialog anchored to the
composer with a toolbar dock trigger, syncs within 300 ms through a scoped
MutationObserver plus input change events (never a poller), and ships the
M31 a11y bar: labelled dialog, focus save/restore, Escape to close, polite
announcements, keyboard-operable rows. Registered as the `attachments`
feature with the `features.attachments` kill switch; full i18n across the
9 locales.
