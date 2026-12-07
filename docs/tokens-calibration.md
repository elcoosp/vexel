# Token estimation — calibration report (M42)

> Source of truth: `milestones/M42.md` — "BPE-lite tables calibrated against
> public tokenizers' behavior" and the acceptance bar "Median error ≤ 8%,
> p95 ≤ 20% on the corpus."

## What this page is

The M42 estimator (`packages/core/src/tokens.ts`) replaces the M1 `len/4`
stub with a calibrated per-family model. Text is scanned as maximal runs
(letters split at camelCase boundaries, digits, punctuation, spaces,
newlines); each closed run costs a family-specific amount:

| Run | Cost |
|---|---|
| letter run `w` | `1 + ceil(max(0, w − W0) / W1)` |
| digit run `d` | `max(1, ceil(d / D0))` |
| punct run `p` | `max(1, ceil(p / P0))` |
| space run `s` | `0` when `s ≤ Sfree`, else `ceil((s − Sfree) / S1)` |
| newline run | `Ncost` (blank lines merge) |
| total | `max(1, round(sum × languageMultiplier))` |

## Fitted constants (per family)

| family | W0 | W1 | D0 | P0 | Sfree | S1 | Ncost |
|---|---|---|---|---|---|---|---|
| prose | 9 | 4 | 1 | 1 | 1 | 2 | 0.75 |
| code | 7 | 5 | 3 | 1 | 1 | 2 | 0.75 |
| json | 5 | 4 | 3 | 1.5 | 1 | 6 | 0.5 |
| yaml | 4 | 4 | 1 | 1 | 1 | 4 | 0.75 |
| minified | 9 | 4 | 3 | 2 | 1 | 4 | 0.75 |

Language multipliers (code family, by extension hint):
`.ts`/`.tsx`/`.js`/`.jsx`/`.mjs`/`.cjs` 0.973 · `.css`/`.scss` 0.999 ·
`.py` 1.106 · `.rs` 0.99 · `.go` 1.086 · `.java` 1.131 · `.sh` 0.98 ·
`.sql` 1.253 · `.html`/`.vue`/`.svelte` 0.939.

## Reference corpus and measured error

The corpus (`packages/core/test/tokens-corpus.ts`, 45 deterministic samples)
carries reference counts produced with the **public OpenAI `gpt2` BPE**
(tiktoken) over real repository text plus authored fixtures for languages the
repo does not carry. Prose/json/yaml samples are fixed slices of real files.

Measured on the committed corpus by the CI test (`tokens.test.ts`):

| scope | median error | p95 error |
|---|---|---|
| overall corpus (the acceptance bar) | **2.4 %** | **12.4 %** |
| prose | 2.6 % | 12.4 % |
| code | 0.6 % | 7.3 % |
| json | 2.9 % | 6.1 % |
| yaml | 7.6 % | 25.0 % |
| minified | 1.8 % | 1.8 % |

Bar: median ≤ 8 %, p95 ≤ 20 % — met overall with headroom; the weakest
family (yaml, prose-heavy values) stays under its 30 % per-family tripwire.

## Regenerating

```bash
pip install tiktoken
python3 scripts/calibrate-tokens.py
```

The script re-collects the samples, re-computes the gpt2 reference counts,
re-fits the per-family constants (coordinate descent on median + p95/4) and
rewrites `packages/core/test/tokens-corpus.ts`. Port the printed constants to
`FAMILY_CONSTANTS`/`CODE_LANG_MULT` in `packages/core/src/tokens.ts` when they
change. Network is needed only for the first vocab download.

## Budgets

- "Count 100 kB < 5 ms in Worker": measured 1.33 ms p95 in
  `packages/core/bench/tokens.bench.ts`.
- "Meter updates < 50 ms after change": the meter rebuild (50 attachments)
  measures 1.7 ms p95.
- Incremental counting (`createIncrementalEstimator`) is exact by
  construction — the streaming total equals the batch count for any split
  (pinned by test), and a 400-char suffix push measures ~4 µs.
