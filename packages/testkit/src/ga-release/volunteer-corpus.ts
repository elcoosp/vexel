/**
 * M200 — the shipped volunteer monitoring corpus.
 *
 * The staged rollout's monitoring seam needs reports to monitor: the
 * corpus below is the deterministic sample the gates run on every push
 * (one green report per stage, as committed alongside the GA record) —
 * the wall-clock volunteer cohort that feeds the seam in production is
 * the external condition the record surfaces (the M199 dogfood
 * precedent: the kit + the ingestion are shipped, the humans are the
 * external row, never simulated). The unit suite drives the planted-bug
 * controls through the same entry point with its own reports.
 *
 * Every summary classifies `normal` through the M193 triage on purpose:
 * a corpus that triaged red would roll the ladder back on every run —
 * the red direction is proven by the controls in
 * packages/testkit/test/ga-release.test.ts, not by living with a red
 * corpus.
 */
import type { VolunteerReport } from './rollout.ts'

export const GREEN_CORPUS: readonly VolunteerReport[] = [
  {
    id: 'vol-1',
    stage: 1,
    summary: 'Paste of a 40 kB file went through on the first try.',
    crashCounts: {},
  },
  {
    id: 'vol-2',
    stage: 5,
    summary: 'The repair badge appeared twice on a broken block and fixed it.',
    crashCounts: {},
  },
  {
    id: 'vol-3',
    stage: 25,
    summary: 'Palette feels snappier; fuzzy results rank my frequent repos first.',
    crashCounts: {},
  },
  {
    id: 'vol-4',
    stage: 50,
    summary: 'Checkpoint rollback restored my working tree after a bad apply.',
    crashCounts: {},
  },
  {
    id: 'vol-5',
    stage: 100,
    summary: 'Thread library search found a two-week-old answer instantly.',
    crashCounts: {},
  },
]
