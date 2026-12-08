---
'@vexel/extension': minor
---

M105 — On-device AI capability layer. One typed seam over the browser's
built-in AI APIs (Summarizer, Writer, Rewriter, LanguageModel/Prompt) and a
bundled local fallback, so every later intelligence feature degrades
gracefully instead of reinventing detection and fallback. Detection
normalizes both vocabulary generations (`available|downloadable|unavailable`
and legacy `readily|after-download|no`) into a per-API typed matrix with the
engine that would serve right now; the unified `ai.run(task, input, opts)`
plans through a pure decision table — opt-in gate (`ai.enabled`, default
off, re-checked by the background on the wire), input guard, resource
governor (battery < 20% not charging, data-saver), native → bundled
extractive fallback → typed degradation — and executes with an
AbortSignal deadline (cancellation + timeout on one signal). Downloads
require explicit consent AND a displayed size (both gates enforced by the
pure table and driven end-to-end in the DOM test); engine bundles carry a
sha256 verification seam, native models are honestly `browser-managed`. The
fallback engine runs in a dedicated Worker bundled from the extension
package (lazy start, idle unload after `ai.idleUnloadSeconds`), never
remote code: the egress acceptance criterion is pinned twice — a static
scan of the engine sources against `AI_EGRESS_BLOCKED_PATTERNS` and a
zero-fetch inference run. Model manager UI on the options page ("Manage AI
models"): capability matrix, model rows with the always-rendered size line,
consent checkbox, download/remove/verify, `navigator.storage.estimate()`
usage. Model records (`vexel:ai-models:v1`) are metadata only — no weights,
no user content — and the privacy inventory entry is added. Bench: plan ≤
0.05 ms p95, governor ≤ 0.01 ms p95, engine 10 kB ≤ 5 ms p95 (measured
0.0003 / 0.0001 / 0.24 ms).
