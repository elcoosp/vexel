---
'@vexel/core': minor
---

M164 — JetBrains plugin. Core gains the parity layer (`jetbrains.ts`)
over the M163 editor bridge: the session-target vocabulary
(`resolveIdeSessionTarget` unions the VS Code family and the seven
JetBrains targets over ONE wire surface — the companion `ide.attach`
method accepts the validated `target` field, an unknown editor refuses
fail-closed), the build-number grammar (`parseJetBrainsBuild`
`<branch>.<build>[.<fix>]`, e.g. 241.18034.55) and the per-target
compatibility decision (`resolveJetBrainsCompat` — unknown-target /
invalid-build / build-below-minimum, the row the plugin verifier
renders), the plugin-verifier model over the fixed five-check
vocabulary (any error severity fails the verdict, warnings carried
named, a declared since-build below the target minimum synthesizes the
since-build-coverage error, unknown check ids refuse), the IDE diff-UI
rows over the SHARED M163 apply request (modified/added/deleted with
base→head line counts and the Apply/Reject labels — the accept path is
the SAME confirmIdeApply gate) and the structural flow-parity gate
(`planJetBrainsFlows` requires exactly the six M163 core flow ids;
missing ids are named, invented ids refuse). Docs:
docs/editor-integrations.md (the JetBrains flavor section),
docs/adr/0115-editor-integrations.md. Bench: build parse 0.0007 ms p95,
compat decision 0.0008 ms p95, verifier report 0.0016 ms p95, 32-file
diff rows 0.0121 ms p95.
