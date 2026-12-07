/**
 * M51 (milestones/M51.md) — the accuracy report metric.
 *
 *   Scope task 3: "CI report: accuracy, false-positive rate, per-language
 *   breakdown."
 *   Acceptance criterion: "Repair accuracy >= 99% and false positives 0 on
 *   the corpus."
 *
 * The runner replays the corpus through the pure repair pipeline (the same
 * `planRepair` the DOM walker calls, minus the detect gate — corpus entries
 * model cards the detector has already flagged as truncated, a gate the
 * M50 unit suite exercises separately) and the heuristic validity oracle.
 *
 * Metric definitions (documented, deterministic):
 * - HIT — the reconstructed output equals the expected code under
 *   whitespace-normalized comparison (the plan's formatter round-trip owns
 *   final formatting; content recovery is what the assembler is measured
 *   on).
 * - FALSE POSITIVE — the repair mutated the card (absorbed content) but the
 *   added content is not a normalized prefix of the expected code, i.e. the
 *   recovery introduced text the original never had. A conservative
 *   under-recovery (the verbatim decision table stops at a boundary it
 *   refuses) is a MISS, never a false positive — the non-destructive
 *   bailout invariant.
 * - DIVERGENCE — entries marked `reconstructable: false` by an INPUT-side
 *   rule (a spill chunk that fails the verbatim fragment gate — closer-only
 *   or config-key spills). They are named in the report; the authoritative
 *   payload path is the plan's answer to them.
 */
import { planRepair } from '../../extension/src/features/repair/pure.ts'
import type { RepairCorpusEntry } from './repair-corpus.ts'

export interface AccuracyRow {
  lang: string
  total: number
  hits: number
  falsePositives: number
  divergences: number
  accuracy: number
}

export interface AccuracyReport {
  /** Entries replayed (every corpus entry). */
  total: number
  /** Comparable entries (non-divergent) the accuracy metric runs over. */
  comparable: number
  hits: number
  /** Mutated repairs whose added content is not a prefix of the expected. */
  falsePositives: number
  /** Documented input-side divergences (named in `divergent`). */
  divergences: number
  /** hits / comparable. */
  accuracy: number
  perLanguage: AccuracyRow[]
  /** The divergent entry ids + reasons (the reconstruction-coverage gap). */
  divergent: Array<{ id: string; lang: string; reason: string }>
  /** Miss ids (under-recoveries) for debugging. */
  misses: string[]
}

/**
 * Whitespace-normalized comparison: the corpus stores real formatting; the
 * assembler's contract is content recovery (the formatter round-trip and
 * the M50 reindentation invariants own indentation).
 */
function normalize(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/**
 * True when `assembled` is a normalized string prefix of `expected` — the
 * shape every contiguous absorption produces (the verifier for the
 * false-positive definition above).
 */
function isNormalizedPrefix(assembled: string, expected: string): boolean {
  const a = normalize(assembled)
  const e = normalize(expected)
  return e.startsWith(a)
}

/**
 * Run the corpus through the repair pipeline and produce the report.
 * Pure, deterministic, no I/O — the CI step and the unit tests call this.
 */
export function runAccuracyCorpus(entries: readonly RepairCorpusEntry[]): AccuracyReport {
  const perLang = new Map<string, AccuracyRow>()
  const divergent: AccuracyReport['divergent'] = []
  const misses: string[] = []
  let hits = 0
  let falsePositives = 0
  let comparable = 0

  for (const entry of entries) {
    const row = perLang.get(entry.lang) ?? {
      lang: entry.lang,
      total: 0,
      hits: 0,
      falsePositives: 0,
      divergences: 0,
      accuracy: 0,
    }
    row.total += 1

    if (entry.reconstructable === false) {
      row.divergences += 1
      divergent.push({
        id: entry.id,
        lang: entry.lang,
        reason: entry.divergence ?? 'unspecified input-side divergence',
      })
      perLang.set(entry.lang, row)
      continue
    }

    comparable += 1
    const plan = planRepair({
      headCode: entry.head,
      previousTail: '',
      candidates: entry.candidates,
      payload: entry.payload ? { lang: entry.lang, code: entry.payload } : null,
      lang: entry.lang,
    })
    const hit = normalize(plan.assembled) === normalize(entry.expected)
    const repaired = plan.outcome.chunks.length > 0
    if (hit) {
      hits += 1
      row.hits += 1
    } else {
      misses.push(entry.id)
      if (repaired && !isNormalizedPrefix(plan.assembled, entry.expected)) {
        falsePositives += 1
        row.falsePositives += 1
      }
    }
    perLang.set(entry.lang, row)
  }

  const perLanguage = [...perLang.values()]
    .map((row) => ({
      ...row,
      accuracy: row.total - row.divergences > 0 ? row.hits / (row.total - row.divergences) : 1,
    }))
    .sort((a, b) => a.lang.localeCompare(b.lang))

  return {
    total: entries.length,
    comparable,
    hits,
    falsePositives,
    divergences: divergent.length,
    accuracy: comparable > 0 ? hits / comparable : 1,
    perLanguage,
    divergent,
    misses,
  }
}
