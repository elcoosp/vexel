---
'@vexel/extension': minor
---

M109 — Library search: full-text and semantic across history. A pure-TS
inverted index over the library (Unicode word tokenizer with a light
multilingual suffix table + shared stopword set + CJK bigrams; postings as
flat [docIdx, tf] pairs) kept warm in the background and updated
INCREMENTALLY — content-hash keyed: unchanged docs keep their postings,
changed docs re-post surgically from stored terms, removals rebuild from
docTerms without re-tokenizing (5k-thread rebuild 73 ms against the < 30 s
acceptance; no index ever reaches chrome.storage — it is derived from the
already-sealed library). Search ranks BM25 (query p95 3.31 ms over 5k
threads against the < 50 ms acceptance) and fuses the M106 embedding cosine
through reciprocal rank fusion (0.7/0.3, k = 60) when the embeddings opt-in
is on: the semantic tier surfaces the word-family paraphrase the light
stemmer cannot fold (optimization/optimizing — invisible to BM25, pinned by
the eval) while full-text anchors exact hits. Filters ride the request
shape (view/tag/collection/code language/has-code/date range); hits carry
summaries + bounded ≤ 200-char snippets with <mark> highlight ranges and
the jump-to-source action — never turn bodies. The library panel's search
box now actually renders (created-but-never-appended in M108, surfaced by
the M109 tests), drives library.search for typed queries with a Code-only
chip, and keeps the M108 list route for the empty query. The honest reach
of the bundled semantic tier (word-family morphology, not synonyms) is
recorded in ADR 0037; synonym-grade paraphrase stays behind the
maintainer-gated neural tier. Bench: rebuild 73 ms, BM25 3.31 ms p95,
hybrid 37.7 ms p95, incremental update 5.15 ms. All strings extracted and
translated across the 9 locales.
