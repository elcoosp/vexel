---
'@vexel/bridge': minor
---

M57 — formatter service v2: the format routes run through a shared service
with a concurrency-2 queue (parallel requests never exceed 2 formatter
processes, measured by fake-tool start/end logs), a content-hash LRU keyed
`sha256(lang|code|tool-version|config-hash)` with hit-rate metrics (a
streaming replay is answered from the cache), per-request deadlines shared
across the fallback chain, and the per-tool exit taxonomy: usage errors
count regardless of exit code (rustfmt missing-edition is unavailable, no
longer a syntax error in user code) and signal exits are crashes that move
the chain on. Spawn policy is explicit (isolated temp cwd default,
workspace-root opt-in with absolute-root validation), unsafe filename
hints collapse to `snippet.<ext>`, Windows timeouts kill the child tree
via `taskkill /T /F`, `.cmd` shims resolve and spawn under a shell, and
`format`/`fix` modes are separated — autofix only on explicit request.
