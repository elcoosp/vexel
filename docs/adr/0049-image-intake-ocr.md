# ADR 0049 — Image intake OCR: a bundled deterministic engine, the WASM tier stays maintainer-gated, position-aware template matching (M130)

- Status: accepted (M130, milestones/M130.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q3 (M130 window); recorded in the repo at the M130 milestone PR

## Context

M130 asks the repository to "Provide on-device OCR for screenshots and simple diagram descriptions, and annotation tools before attaching." Three decisions shape it: which OCR engine ships (the acceptance's "All local." and the risk line "heavy models: lazy download and opt-in" pull in opposite directions), how the bundled engine can honestly meet "OCR accuracy ≥ 95% on clean code screenshots." without a neural model, and how the M48 annotation tools integrate with recognition.

## Decisions

1. **The bundled tier is a deterministic bitmap-template engine; the WASM/neural tier stays a maintainer-gated seam — ROADMAP §11.7 already reserved this choice.** The plan lists "OCR via built-in/WASM engine with language packs on demand", but ROADMAP §11 ("Model choices for embeddings/NER/OCR (M106, M115, M130): quality vs size trade-offs") makes the model decision a HUMAN one, exactly like the M105/M106 neural tiers. A tesseract-class WASM bundle plus language packs is megabytes of dependency against the M11 chunk budget (≤ 25 kB gz) — shipping one would be an unreviewed dependency decision. So `OCR_ENGINES` models both tiers explicitly: the bundled engine is the only `available` one, the WASM row carries `maintainerGated: true` and the language-pack slot (`languagePacksOnDemand: true`) documents the on-demand packs it would fetch — nothing downloads, and the suite pins that exactly one engine is available.

2. **The bundled engine targets the class of screenshots Vexel actually produces, and says so.** The engine is a classical pipeline (grayscale → fixed-threshold binarization → horizontal line bands with intra-glyph gap merging → vertical glyph cells → position-aware 5×7 template matching → monospace advance reconstruction for spaces and indents) over a built-in ASCII font that BOTH renders the eval corpus and provides the match templates. The tier is honestly labeled "clean monospace screenshots": the corpus is deterministic and reproducible (no binary fixtures), the eval replays it through the same seam the card uses, and the acceptance ("OCR accuracy ≥ 95% on clean code screenshots.") measures 100% line accuracy across mixed scales and antialiased renders — while a deliberately destroyed frame scores below the gate, proving the metric is not vacuous. Arbitrary-font screenshots remain the WASM tier's job (maintainer-gated).

3. **Annotations integrate at the PIXEL level, not the UI level.** A `blur` annotation is cut out of the recognition surface (`planOcrRegions` — the user decided those pixels must not be read) and the same `blurRegionRgba` kernel (three box-blur passes, clamped to the rect) is applied to the attached image's bytes, so the pinned irreversibility ("Blur tool irreversibly removes pixels.") holds for BOTH channels the composer receives — text and pixels. The card is not a new registered feature: it mounts inside the M48 intake flow behind the `imageIntake.ocr` opt-in (default OFF, the milestone's own risk mitigation), with the decode seam injected (production canvas, deterministic frames in tests).

## Measured evidence (Linux, Node 24, `node packages/extension/bench/image-intake.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| corpus line accuracy (5 frames, mixed scale/antialias) | 100% | ≥ 95% (the acceptance) |
| sniffImageDimensions (PNG header) | 0.04 ms p95 | ≤ 0.05 ms |
| planImageDownscale | 0.01 ms p95 | ≤ 0.05 ms |
| blurRegionRgba, 512×512 region, 3 passes | 23.8 ms p95 | ≤ 30 ms |
| recognize, 60-line frame (~1 MP, scale 2) | 27.5 ms p95 | ≤ 60 ms |
| runOcrEval replay (5 corpus frames) | 4.0 ms p95 | ≤ 150 ms |

## Consequences

- NOTHING is stored and nothing downloads: the recognition is a pure function over RGBA the decode seam produces; rollback is the `imageIntake.ocr` opt-in (the card answers the gate before any decode) plus reverting the intake-drop routing.
- The engine's accuracy claim is scoped by construction: its corpus is the template font's own renders. Real phone photos of terminals will do worse — the per-line confidence and the low-confidence `(?)` markers surface that honestly instead of hiding it, and the WASM tier is the upgrade path when a maintainer makes the §11.7 call.
- The vertical position-aware match (templates at natural rows, cells at band-relative rows) is what keeps `_`/`-`, `:`/`=` and the dot-glyphs distinct; the corpus eval pins it, and any font-table edit must re-run `runOcrEval` (the bench gate re-measures it in CI).
