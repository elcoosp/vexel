# ADR 0116 — Terminal editor clients: the CLI is the protocol, the flows are the contract

- **Status:** Accepted (M165)
- **Date:** 2026-12-15
- **Milestones:** [M165](../../milestones/M165.md) — Neovim, Emacs and Helix integrations via CLI/LSP-style protocol
- **Deciders:** agent execution per ROADMAP §4.1

## Context

M163/M164 established the editor integration pattern: pure core engines,
thin editor clients, one wire surface, an ack-gated apply round trip. The
M165 terminal editors (Neovim, Emacs, Helix) face a sharper version of
the same constraint plus two new ones. First, Helix has **no plugin
runtime** at all — any design that assumes an extension host excludes it.
Second, the plan's own risk section names the maintenance burden: a
terminal-editor surface that re-speaks the protocol would fork the M163
grammar into a fourth copy that drifts from the VS Code and JetBrains
engines.

## Decision

1. **The M146 `vexel` CLI is the protocol ("CLI/LSP-style").** The
   terminal clients shell out to `vexel editor …` over the one companion
   socket — no second daemon, no second wire vocabulary, no per-editor
   page code. Positions are the 0-based `{line, character}` pairs the
   M163 grammar already carries (LSP-style); payloads ride the SAME
   `automation.attach` / `automation.insert` methods through the SAME
   queue. Helix's integration is therefore recipes — documented shell
   invocations — not a second implementation.
2. **One command vocabulary, five flows, byte-identical wire plans.**
   The M165 commands are `attach-selection`, `attach-buffer`,
   `attach-diagnostics`, `attach-diff` and `apply-patch`;
   `planTerminalEditorCommand` delegates the attach commands to the M163
   `planIdeAttach` (the wire calls are byte-identical — the terminal
   flavors share the one executor, rate limit and audit trail), and
   `attach-buffer` composes the M163 selection payload over the
   full-buffer range instead of inventing a buffer verb on the wire.
3. **The apply round trip reuses the ledger, not a new path.** The
   editor-side verbs decompose "apply patches" into pending → claim →
   patch → confirm → resolve over the EXISTING `ide.apply.*` methods.
   The rendered patch (the M17 `unifiedDiff`) echoes the id and
   fingerprint in its header, and `apply-resolve` confirms through the
   SAME `confirmIdeApply` gate — the fingerprint IS the editor ack, so
   all three integration generations share one ack discipline. The `ide`
   capability is granted only for the editor verbs (least privilege).
4. **The flows are the contract, checked structurally.** Each committed
   client (`editors/nvim/vexel.lua`, `editors/emacs/vexel.el`,
   `editors/helix/recipes.md`) must declare all five flows
   (`planTerminalEditorClients` refuses drift), and the scripted docs
   run parses every `vexel editor …` line in the docs and recipes
   through the fail-closed grammar — a documented command the engine
   would refuse fails the gate.

## Consequences

- A terminal editor needs nothing but the CLI binary and a running
  daemon; new editors join by declaring the five flows, never by
  extending the wire. The clients stay thin (~150 lines each), which is
  the plan's own mitigation for the maintenance risk.
- The daemon must OFFER the `ide` capability in its handshake (the M163
  surface was mounted but never negotiable over the live socket); the
  CLI grants it only for editor verbs.
- The M164 session-target vocabulary now unions three families; targets
  from no family still refuse fail-closed.

## Alternatives considered

- **Per-editor plugins speaking the companion socket directly** — rejected:
  three protocol implementations to keep in lockstep, exactly the dual
  maintenance the M163 ADR ruled out.
- **An LSP server in the companion** — rejected for this milestone: a
  second long-lived transport for five verbs; the CLI already frames
  every call, and an LSP surface would still need the same ack gate.
- **Helix via an external daemon-free script** — rejected: it would
  bypass the rate limiter, the audit trail and the ack gate; the recipes
  drive the same CLI instead.
