---
'@vexel/extension': minor
---

M160 — Adapters for Copilot, Mistral, DeepSeek and Grok, plus a generic
heuristic fallback and the origin permission flow. Four long-tail site
adapters (copilot.microsoft.com, chat.mistral.ai, chat.deepseek.com,
grok.com) with minimal feature sets — composer, turns and code cards only,
so the v2 capability inference reads honestly (attachments no, code model
no, history no) — and a generic fallback adapter that detects a
textarea/contenteditable composer and enables paste and palette only,
dispatching exclusively for origins granted through the new site-access
flow: `chrome.permissions.request` carries the per-origin prompt
(`optional_host_permissions`), a grant persists the fail-closed ledger
(`vexel:site-access/v1` + the flat hosts index) and dynamically registers
the M11 content loader for exactly that origin, a denial writes nothing,
and revoke unwinds all three steps. Generated fixture corpora (basic +
code-answer per site) with canary sidecars; the loader gate, the registry
host table and the ten-site breakage sweep are pinned by tests; the
adapter-sites bench gains the four adapters + the generic fallback within
the M156 budgets.
