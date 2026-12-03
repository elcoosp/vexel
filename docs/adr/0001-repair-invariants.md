# ADR 0001 — Code-Repair Invariants, Conflict Resolution & Bailout Guarantees

**Status:** Accepted · **Date:** 2026-12-03 · **Supersedes:** ad-hoc rules in `AGENTS.md` §3C/3D

## Context

The code-repair engine (`packages/extension/src/features/code-repair.ts`,
`code-highlight.ts`, `packages/bridge/src/formatter.ts`) reassembles code blocks
that Google AI Mode truncates mid-stream across sibling DOM nodes. Pre-handoff it
was tuned against a fixed corpus of DOM fixtures and carried four verified bug
classes (audit: `docs/audits/repair-audit.md`):

1. **C-2′** — `hasUnclosedCodeDelimiter` flagged every backtick pair as open.
2. **H-3** — `looksLikeCodeFragment` rejected real `else:`/`except:` continuations.
3. **Invariant 2 (idempotency)** — `reconstructStructuralIndentation` appended a
   trailing newline on every pass.
4. **C-1 / C-3** — `repairBrokenSequenceFromCodeCard` committed sibling removal
   before rendering the tail (non-transactional) and sliced the visible tail at the
   original head's line count (broken when the formatter changed line count).

The fixes are principled (no string/regex band-aids, no input-specific special
cases). This ADR records the **invariants** the engine now upholds, the
**conflict-resolution** rules for overlapping edits, and the **bailout** guarantees
so future changes cannot silently regress them.

## Decision

### The four structural invariants (enforced by the M1 test suite)

Every repair primitive and the orchestrator MUST uphold these invariants, asserted
in `packages/extension/test/unit/code-repair-invariants.test.ts` (property-based,
fast-check) and `packages/extension/test/dom/code-repair-adversarial.test.ts`
(adversarial DOM fixtures):

1. **Validity** — `repair(x)` never produces syntactically broken output on valid
   input. For pure primitives (`hasUnclosedCodeDelimiter`,
   `hasUnclosedBlockComment`), this means a closed/balanced input is never flagged
   open. For `reconstructStructuralIndentation`, the head is always a verbatim
   prefix of the output.

2. **Idempotency** — `repair(repair(x)) === repair(x)`. `reconstructStructuralIndentation`
   with an empty tail returns the head unchanged (early return), so re-running on
   already-reconstructed output is a fixed point. The property test
   `re-running on the already-reconstructed output is a fixed point` (100 runs)
   pins this.

3. **Zero false positives** — clean, valid inputs pass through untouched. A closed
   TS block with template literals, a closed Rust block with lifetimes/char
   literals/raw strings, a closed Python block with triple-quoted strings, and a
   closed bash heredoc are all `hasUnclosedCodeDelimiter === false`. A card with no
   truncation signal is never marked `data-vexel-repaired`.

4. **Non-destructive bailout** — if a case cannot be safely repaired, the engine
   skips/aborts cleanly rather than emit partial or corrupt code. A repair that
   throws in its render path restores the spilled siblings it would have removed
   (transactional guard) and logs to `console.error` (non-silent catch); the card
   is not marked repaired, so a later streaming wave can retry.

### Conflict-resolution rules (transactional span/edit model)

The orchestrator (`repairBrokenSequenceFromCodeCard`) treats DOM mutation as a
transaction with a single commit point:

- **Capture-before-mutate.** Before removing any spilled sibling, record its
  `parentNode` and `nextSibling` anchor (`removalAnchors`). Removal is deferred
  until the tail has actually been rendered into the `<pre>`.
- **Single commit point.** `for (const sib of spilledSiblings) sib.remove()`
  runs only after `renderHighlightedTail` succeeds. There is no partial state
  where siblings are gone but no tail is rendered.
- **Rollback on failure.** A throw in the render path triggers
  `restoreSpilledSiblings()` (re-insert each node at its original anchor) before
  re-throwing into the outer catch. The outer catch logs and does not mark the
  card repaired.
- **Line-count-safe tail.** The visible tail is sliced at the original head's line
  count ONLY when the formatter kept the head's line count intact
  (`formattedLines.length === assembledLineCount`). When the formatter
  restructured (collapsed a multi-line construct or re-wrapped), the engine
  renders the **entire** formatted code into `<code>` (via
  `renderHighlightedTail(..., isFullBlock=true)`) so the visible `<pre>` always
  matches `RepairedCodeRecord.code`. This eliminates the head/tail split's
  fragility without abandoning the "preserve head spans" contract for the common
  identity-formatter case.

### Bailout guarantees

- **`formatWithBridge`** catches synchronous throws from
  `chrome.runtime.sendMessage` (invalidated extension context, serialization
  error) and returns a `{ engine: 'fallback', status: 'unavailable' }` result so
  the repair completes coherently with fallback formatting rather than half-
  rendering.
- **`repairBrokenSequenceFromCodeCard`** outer catch is non-silent
  (`console.error('[vexel] code-repair failed, bailing out cleanly:', err)`). It
  does not mark the card `data-vexel-repaired`, so the signature-reach re-scan in
  `finally` can retry once new siblings arrive — but it does not loop forever on
  a persistent error because the transactional restore leaves the DOM in a state
  whose signature matches the pre-scan signature (no spurious delta).
- **`reconstructStructuralIndentation`** with an empty tail is a no-op (returns
  the head unchanged), so a repair that finds no spilled code cannot corrupt the
  head.

### Forbidden patterns (enforced by review + the M1 property suite)

- String-replace patches over AST/CST structure.
- Regex band-aids that special-case specific inputs.
- `unwrap()`/`expect()` on untrusted spans.
- Suppressing lints/errors to make tests pass.
- Empty `catch {}` that swallows repair failures silently.
- Counters that track only one side of a pair (the C-2′ root cause).

## Consequences

- The repair engine is now safe to run on any language that contains backticks
  (JS/TS template literals, Rust doc comments, Markdown) without false-positive
  truncation flags.
- Python `else:`/`except:`/`finally:`/`elif x:`/`case x:` continuations spilled
  across siblings are absorbed as code, not rejected as prose.
- The visible `<pre>` always matches the stored `RepairedCodeRecord.code`,
  regardless of whether the formatter collapses, expands, or preserves line
  count.
- A repair failure is observable (console) and non-destructive (siblings
  restored, card not marked repaired), rather than a silent infinite re-scan
  loop with a half-rendered card.
- The M1 property suite (fast-check, 200-run properties + adversarial fixtures)
  guards all four invariants against future regressions.

## Amendment 0001a — Absorption-while-unclosed invariant (M2b) + debug feature

**Date:** 2026-12-03 · **Status:** Accepted · **Supersedes:** the prose-break /
finalize behavior described above where a prose sibling could terminate
absorption or finalize a card regardless of whether the assembled code was
closed.

### Context (user-reported regression)

A Google AI Mode conversation produced a ~380-line TypeScript file using
backticks heavily. The repair detected the truncation, absorbed a 58-line
prefix, then **broke** on the next sibling — a French email-greeting line
(`Bonjour ${order.customer.firstName} …`) that `isNaturalLanguageProseBlock`
classified as prose. But that prose was the **content of the open `return
html\`` template literal**, not a sibling boundary. The break left 35 of 36
spilled code segments in the DOM, the file brace-unbalanced (+2), entire
classes missing — yet the card was stamped `data-vexel-repaired-final="1"`.

Root cause: three intertwined paths all broke or finalized without checking
whether the assembled code was closed:

1. TEXT_NODE prose break (`code-repair.ts`): `break` unconditionally on
   `isNaturalLanguageProseBlock`, ignoring `stillOpen`.
2. Element prose break (`code-repair.ts`): set `reachedTerminalBoundary = true`
   and broke on prose regardless of `stillOpen`.
3. Early-return finalize (`code-repair.ts`): marked the card final on re-scan
   whenever `isTurnFinished`, even when `headCode` was still open.

### Decision — the closed-code invariant

**A prose break / finalization is only a terminal boundary when the assembled
code is CLOSED.** While a delimiter or block comment is open, the prose is the
content of the open span and must be absorbed; the loop continues so a later
sibling can close it.

- Both prose breaks (text + element branches) are now gated on `!stillOpen`.
- Finalize: `isFinalized = reachedTerminalBoundary ? !stillUnclosed :
  isTurnFinished && !stillUnclosed`. A terminal boundary (FollowUp, legal
  footer) reached while the code is open keeps the card unfinalized so a
  later streaming wave can extend it.
- The early-return finalize is gated on `!hasUnclosedCodeDelimiter(headCode)`.

This eliminates the entire class of "open template literal whose content is
natural-language prose" truncations, not just the reported French-email case.

### Decision — 1-click debug download

To make future unhandled cases reproducible without re-running the
conversation, the format-status pill now carries a second button (a download
icon). One click downloads a self-contained HTML report (`vexel-repair-debug-
<lang>-<timestamp>.html`) bundling:

- repair metadata (engine, status, durationMs, lang, finalized, repaired-code
  line count + brace balance, diagnostics)
- the repaired code, the extracted head code, the assembled tail
- the pre-repair card outerHTML (captured before any mutation) and the
  post-repair card outerHTML

`RepairedCodeRecord` gains an optional `debug` field. Capturing one card's
outerHTML is O(card size), once per repair — no global toggle, no permissions
(client-side Blob download). `downloadRepairDebugBundle()` builds the report;
`mountFormatStatusPill` renders the button.

### Consequences

- Open template literals / heredocs whose content is natural-language prose
  (email greetings, markdown, multi-line strings) are now absorbed correctly
  rather than truncating the repair at the first prose line.
- A card whose assembled code is still open is never stamped final, so a
  later streaming wave can extend it instead of freezing a structurally-
  broken card.
- Any unhandled repair case can be captured with one click and shared for
  debugging, eliminating the need to re-run the conversation that produced it.
