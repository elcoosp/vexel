# ADR 0119 — Issue tracker providers: the plugin API is the proof, the keychain is the token holder

- **Status:** Accepted (M168)
- **Date:** 2026-12-15
- **Milestones:** [M168](../../milestones/M168.md) — Issue tracker providers: Linear, Jira, Notion tasks
- **Deciders:** agent execution per ROADMAP §4.1

## Context

M168 asks for "Provider plugins using the plugin API as proof of the
SDK" with the acceptance bar "Built entirely on the public plugin API",
"OAuth tokens never exposed to the browser" and "Works offline
gracefully". The two dependencies are in place: M85's task capture (the
selection → issue dispatch shape, `planIssueDispatch` in core) and
M142's plugin API (the typed `VexelPluginApi` surface over the M141
capability broker).

## Decision

1. **The plugins ARE the deliverable.** The three trackers ship as
   plugins (`packages/plugin-trackers`) built on the public API only —
   contextProviders for search-and-attach, commands for the task sink,
   settings for the per-user targets, `storage.own` for the offline
   queue. They are the first real consumers of the SDK beyond the five
   M142 references, which is exactly the "proof of the SDK" framing.
2. **The pure engine stays in core.** Request shaping, response
   parsing, the failure taxonomy and the queue math live in
   `@vexel/core/src/issue-providers.ts` with NO plugin-API dependency —
   the repo's "pure logic in core, thin shells around it" principle
   (principle 6). The plugin files are the SDK-shaped shell; the
   contract suite drives them through the real broker, so grants,
   budgets and audits are the exact host code.
3. **Authorization by reference, resolved host-side.** Every plan
   carries `keychain:<tracker>` as the authorization VALUE REFERENCE —
   the same contract as the M166/M167 forge seam (ADR 0117): the
   extension browser context never holds token bytes; the host-side
   broker (and later the companion keychain holder) resolves the
   reference at fetch time. An empty reference refuses
   `auth-required`; there is no token-shaped fallback anywhere.
4. **Offline is a bounded queue, not a silent retry.** Transient
   failures park the create in the plugin's `storage.own` queue with
   the M85 queue discipline (cap 20, stable dedupe keys). Permanent and
   auth refusals drop their entries — a refused create never retries.
   The next successful create drains the queue first.

## Consequences

- The tracker plugins are reviewable bundles (manifest contributions +
  permissions declared; `network.fetch` never granted by install — the
  user grants it explicitly per the M74 policy UX).
- Jira's per-user site origin and Notion's database id ride the plugin
  settings (`settings.declare`) instead of any extension-wide config —
  the plugin owns its configuration surface.
- M169 (docs providers) can reuse the same shape: a pure core planner +
  an SDK shell + a contract suite.
