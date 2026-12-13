# Session modes

M93 (milestones/M93.md) — switchable thread modes that prepend scoped
instructions and show a visible indicator and exit control.

A session mode is an ordinary Skills v2 skill whose frontmatter carries
`mode: true`. Its body is the scoped instruction set; the mode bar composes
that body with the composer draft under the placement you picked. Vexel
composes and inserts — the user sends. Nothing is ever auto-sent.

```markdown
---
name: architect-mode
description: Set the thread to Architect mode.
x-label: Architect
mode: true
---

You are acting as a software architect for this thread.
...
```

## Where modes come from

- The three built-ins — **Architect**, **Reviewer**, **Debugger** — are
  skill documents parsed through the same fail-closed parser as installed
  skills (see `docs/skills-v2.md` for the `mode` field contract: only the
  boolean `true`/`false` literals are schema-owned, anything else is a
  `BAD_MODE` violation).
- Custom personas need no code: install a skill with `mode: true` and it
  joins the picker. The display label rides the spec's `x-label` vendor
  extension; without it the kebab id is shown.

## Instruction placement strategy

The placement selector on the mode bar chooses one of two documented
strategies; the choice is remembered per thread:

| Placement | Behaviour | Use when |
|---|---|---|
| **First message** (default) | The mode block composes with ordinal 0 only. Later messages send as written. | One-time framing (role, constraints) the assistant carries for the whole thread. |
| **Every message** | Every composed message carries the mode block. | Reinforcement the model otherwise drifts away from (long threads, persona shifts). |

The composed text **prepends** the instructions to the draft: the mode
block first, a blank line, then the user's text byte-identical. The mode
block is machine-matchable so the export guard can strip it:

```
[[vexel-mode:architect-mode]]
You are acting as a software architect for this thread.
[[/vexel-mode]]

<the draft, untouched>
```

Applying the preface when the placement refuses it (a second Apply under
`first-message`) is a no-op with an honest notice — the mode text is never
duplicated into the draft.

## Mode memory per thread

The active mode, its placement and the applied-message counter are
remembered per thread. The memory key is the conversation URL's origin +
path — query strings and fragments churn per navigation but the
conversation is the path. The memory holds mode ids, placements and
counters only (never prompt content) and persists through the versioned
store layer (`vexel:session-modes:v1`, local area). Reloading the page
resumes the mode; choosing **Off** exits it.

## Export guard

A thread export contains no mode text unless you ask for it: with a mode
active, the export dialog shows the **Include session-mode text** switch
(default off) and the M61 render pipeline strips every leading preface
block from the prompts before the document is written. A prompt that was
nothing but the preface exports as no prompt at all.

## Kill switch

`features.sessionModes` (Settings → Features) removes the bar and stops
the memory updates; the export guard keeps stripping any preface that
already sits in exported prompts.
