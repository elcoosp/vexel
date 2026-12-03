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
