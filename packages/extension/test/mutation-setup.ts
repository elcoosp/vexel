/**
 * M26 (milestones/M26.md) — the fast-check budget for the Stryker run.
 *
 * The repair-primitives mutation run re-executes the M50 property suites
 * for every mutant; under the instrumenter a 100-iteration property costs
 * ~10x its native wall clock, which priced the run out of every budget
 * (the same shape as the static-mutant lever ADR 0017 records for core).
 * This setup pins the global property budget to 15 runs while the mutator
 * is active: the shrinking and generators are unchanged, the uninstrumented
 * suites keep their full 100-run budget, and a mutant that survives the
 * reduced property runs is triaged in docs/audits/m26-mutation-triage.md
 * like any other survivor.
 */
import fc from 'fast-check'

fc.configureGlobal({ numRuns: 15 })
