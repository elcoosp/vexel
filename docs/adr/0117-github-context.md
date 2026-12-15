# ADR 0117 — GitHub context: the page is the API, privacy fails closed

- **Status:** Accepted (M166)
- **Date:** 2026-12-15
- **Milestones:** [M166](../../milestones/M166.md) — GitHub integration: context buttons, review mode, Actions logs
- **Deciders:** agent execution per ROADMAP §4.1

## Context

M166 puts Ask-AI actions on github.com (PR diff, issue thread, commit,
file, failing Actions log) that attach clean context to the composer of
the user's chosen assistant. Two architecture constraints bind it: the
M86 keychain NEVER hands secret values to the browser (`secret.*`
answers references only — `KeychainBackend.get` is companion-internal),
and the M96/M146 send guardrail has no exceptions on any new wire.

## Decision

1. **The logged-in page is the API.** The harvest walks the fixture-shaped
   DOM of the page the user already authenticated (diff tables, comment
   timeline, commit title, blob lines, Actions log lines) — public and
   private repos both work through the user's own session, no token ever
   crosses a boundary. The pure `planGithubApiRequest` pins the
   api.github.com endpoint map and the authorization-by-reference
   contract; the token-gated content fetch rides the companion's seam
   (the keychain holder), not the extension — a documented future verb,
   not a client-side secret copy.
2. **Visibility fails closed.** The page's own Private badge decides;
   an unread badge defers to an UNAUTHENTICATED api.github.com probe;
   anything unknown is treated as private, so the composed payload
   carries the warning and the compose refuses until the user confirms
   (`private-confirm-required` → the menu's "Attach anyway" second
   gesture).
3. **No permission at rest (M121) + the canary rule.** github.com is an
   `optional_host_permissions` origin checked with
   chrome.permissions.contains before any scripting; the menu anchors to
   canary shapes and stays INACTIVE when they are missing — GitHub DOM
   changes land as an inactive feature, never as a wrong attach. The
   fixture corpus (the dom suite) is the canary.
4. **Insert, never send.** The composed payload rides the
   extension-internal wire to the focused (or opened) assistant tab and
   inserts through the SAME insertIntoComposer path the clipper card
   uses, at append. The outbound M18 secret scan rides inside the compose
   (redact mode); an over-budget compose refuses honestly.

## Consequences

- Public and private repos both work with the user's own auth, zero
  secrets in extension memory; a new companion verb can upgrade the API
  half later without touching the privacy model.
- The trimmers cut at line boundaries and name what they dropped (the
  M47 marker discipline); Actions logs keep ONLY failing steps ("Logs
  trimmed to failures.").
- The kill switch `features.githubContext` (default on) removes the
  menu; a disabled feature never answers the wire.

## Alternatives considered

- **A GitHub OAuth app / PAT in extension storage** — rejected: the M86
  boundary exists precisely so secrets never enter extension storage.
- **A companion-side authenticated proxy verb now** — deferred: it needs
  its own capability, grant gate and audit rows; the page-DOM path
  satisfies the milestone acceptance without it.
- **Injecting a full content script at document_start** — rejected: the
  dormant content.js loader + the registry's when-predicate keep github
  pages untouched until the user acts.
