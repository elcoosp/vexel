---
'@vexel/extension': minor
---

M106 — Local embeddings engine and model manager. A deterministic,
dependency-free embedding engine (`bundled-hashed-v1`: word tokens + boundary
trigrams + CJK bigrams through the signed hashing trick into 512 dims, L2
normalized) runs in a dedicated extension-package Worker (lazy start, idle
unload within the 60 s budget) and quantizes vectors to symmetric int8 stored
base64 — the scale-cancelling cosine is one int8 dot product, ready for the
M109 hybrid ranker. Library threads are the first source kind: capturing or
importing threads embeds them (opt-in `embeddings.enabled`, default off) into
ONE sealed AES-GCM envelope (`vexel:embeddings:v1`, PRIV inventory entry added
— the M20/M94/M108 vault discipline; vectors are derived user content).
`planReEmbedBatch` derives progress from the store — a model-version upgrade
flips EVERY entry to todo and marches done/total/percent across calls, pinned
end-to-end over injected ports (the M106 acceptance "Model upgrade triggers
background re-embed with progress"). The model manager panel ("Manage
embeddings" in On-device AI) renders the engine row with the always-present
size line, the vector store's version badge (up to date / needs re-embed /
off), byte estimate, the Re-embed progress loop and Clear vectors. The
neural ≤ 60 MB tier stays a maintainer-gated dependency decision (ROADMAP
§11.7, ADR 0034 precedent — ADR 0036 records the seam). Bench: bundled engine
16,701 chunks/s against the ≥ 200 chunks/s acceptance bar; quantize 0.111 ms
p95, quantized cosine 0.008 ms p95, re-embed plan 0.084 ms p95 over 500
sources. All strings extracted and translated across the 9 locales.
