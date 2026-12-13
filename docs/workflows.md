# Workflows

M95 (milestones/M95.md) — multi-step prompt sequences with human-in-the-loop
decision points.

A workflow is a versioned JSON document (`vexel.workflow/v1`): an ordered
list of steps, each carrying an M87 template prompt, and optional decision
points whose choices route to other steps (cycles are legal — retry loops —
and bounded by the run's advance ceiling, not the parser).

```json
{
  "schema": "vexel.workflow/v1",
  "id": "plan-implement-review",
  "name": "Plan → implement → review",
  "description": "The repeatable three-step loop.",
  "steps": [
    { "id": "plan", "prompt": "Plan the change I just described: …" },
    { "id": "implement", "prompt": "Implement step 1 of the plan below.\n\nThe plan:\n{{answers.plan}}" },
    { "id": "review", "prompt": "Review the implementation above …\n\nThe plan:\n{{answers.plan}}" }
  ]
}
```

## The runner never sends

The runner's ONLY outbound action is insertion: the next step's rendered
prompt lands in the composer draft — the user sends. Structurally there is
no send seam: the state machine advances out of `awaiting-send` only when
the human clicks **Capture & continue** (storing the answer as
`{{answer}}` and `{{answers.<stepId>}}` for later steps), and out of
`awaiting-decision` only with the exact choice label the human picked.

## Decision points

A step with a `decision` parks the run in `awaiting-decision`; the panel
renders the question and the choice buttons. Choices route to any step —
including backwards, which is how retry loops are written.

## Variables

Captured answers resolve through the M87 template engine: `{{answer}}` is
the latest capture, `{{answers.<stepId>}}` a specific step's. A prompt
that references an unresolved variable fails the render (UNRESOLVED) — a
prompt with a hole in it is never inserted.

## Per-thread state and resume

The active run persists per thread (keyed on the conversation URL's
origin + path) through the `workflow.run.*` rpc routes; the background
seals the map (runs carry captured answers — user content) into ONE
envelope (`vexel:workflow-runs:v1`, AES-GCM through the offscreen vault).
Plaintext exists only in memory and on the rpc wire; a vault failure
degrades to memory-only resume — no plaintext fallback, ever.

After a reload the run resumes WITHOUT auto-inserting: whether the user
already sent the step is unknowable, so the panel shows the state and
offers **Re-insert prompt** and **Continue** explicitly. **End workflow**
clears the run and the stored state.

## The built-in library

The runner panel lists the built-ins: **Plan → implement → review**,
**Debug → fix → verify** and **Research → options → recommendation**
(with a branch). Custom workflows start from a pasted v1 document; the
parser is fail-closed (unknown fields, dangling branch targets, duplicate
step ids, over-ceiling step counts are all violations).

## Kill switch

`features.workflows` (Settings → Features) removes the runner and stops
run persistence.
