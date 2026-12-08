# ADR 0036 — Local embeddings: bundled hashing engine, one sealed vector envelope, store-derived re-embed progress (M106)

- Status: accepted (M106, milestones/M106.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q1 (M106 window); recorded in the repo at the M106 milestone PR

## Context

M106 asks the repository to "Run a small quantized embedding model locally with batching, caching and versioned embeddings for text and code." Two decisions are expensive to reverse: what engine computes the vectors (a neural tier drags a multi-megabyte dependency into a store-distributed extension — a ROADMAP §11.7 human decision), and where the vectors live (they are derived user content, so the at-rest shape becomes the privacy surface M109 semantic search, M112 context optimization and M107 semantic code search all stand on).

## Decisions

1. **The bundled engine is a deterministic feature-hashing embedder; the neural tier stays maintainer-gated.** `bundled-hashed-v1` embeds word tokens + boundary trigrams (morphology-lite) + CJK bigrams through the signed hashing trick into 512 dims, L2-normalized — pure arithmetic, no weights, no network primitives, no dependency (the M105/ADR 0034 precedent: the neural engine class behind the same seam stays a maintainer-gated decision). The engine is measured at ~16,700 chunks/s against the ≥ 200 chunks/s acceptance bar, and a model upgrade later lands as a new model version string, not a schema change.

2. **One sealed envelope at rest (the M20/M94/M108 discipline).** `vexel:embeddings:v1` holds ONE AES-GCM ciphertext envelope of the whole vector map — embeddings are derived user content, so plaintext vectors exist only in memory and on the extension-internal rpc wire. 512 int8-quantized bytes per thread keep the realistic store ≈ 256 KB against a 4 MB budget; the budget refuses pathological stores instead of silently evicting derived data.

3. **Re-embed progress is DERIVED from the store, never tracked separately.** `planReEmbedBatch` counts a source as done when its record exists AND already carries the target model version — so progress survives manager calls and extension restarts without a side channel, and the "model upgrade triggers background re-embed with progress" acceptance runs batch-by-batch (upsert + save per batch) with the store's model tag flipped only at completion.

4. **Quantization is symmetric per-vector int8, stored base64 as (q+128).** The cosine over two such vectors cancels the scales exactly (dotQ / (‖q_a‖·‖q_b‖)), so the search inner loop M109 drives is one int8 dot product with two cached norms — no dequantization, and zero-norm vectors answer 0, never NaN.

5. **Thermal/idle safeguards reuse the M105 tables.** `planEmbedRun` folds the opt-in (`embeddings.enabled`, default OFF — the M94/M105/M108 posture) with the M105 resource governor (battery < 20 % not charging, data-saver); the engine Worker lazy-starts and unloads after 60 s idle (the M106 budget "idle memory released within 60 s"), riding `shouldIdleUnload`.

## Measured evidence (Linux, Node 24, `pnpm bench`)

| Measurement | Result | Budget |
|---|---|---|
| Bundled engine throughput | 16,701 chunks/s (0.060 ms median chunk) | ≥ 200 chunks/s (acceptance 1) |
| quantizeEmbedding, 512-dim | 0.111 ms p95 | ≤ 1 ms p95 |
| cosineQuantized, 512-dim int8 | 0.008 ms p95 | ≤ 0.2 ms p95 |
| planReEmbedBatch, 500 sources | 0.084 ms p95 | ≤ 1 ms p95 |
| planEmbedRun gate | 0.0002 ms p95 | ≤ 0.01 ms p95 |

Retrieval recall@10 = 1.0 over the topical eval set in the unit suite (target ≥ 0.8).

## Consequences

- M109 (library search) consumes `vexel.embeddings/v1` records and `cosineQuantized` for the semantic half of its hybrid ranker; the full-text half needs no embeddings, so search degrades honestly when the opt-in is off.
- M107 (semantic code search) and M112 (context optimizer) reuse the same engine seam and store discipline; a neural tier registers as a new model version and the re-embed migration moves the store — no other seam changes.
- The vectors rebuild deterministically from the library, but they are never silently evicted: the byte budget refuses pathological stores with the typed `quota-exceeded` error (the M108 user-content rule, applied to derived content).
