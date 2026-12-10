/**
 * M187 (milestones/M187.md) — the chaos harness public surface.
 *
 * Everything the nightly job, the unit gate and the example need: the
 * seeded DOM mutator, the fault injectors, the invariant set, the session
 * runner and the fixture loader.
 */
export type { ChaosMutation, ChaosMutationKind, MutationReport } from './dom-mutator.ts'
export { mutateChaosDom } from './dom-mutator.ts'
export type {
  ChaoticDeliveries,
  ChaoticDeliveriesOptions,
  ChaosFaultKind,
  ChaosFaultReport,
  FlakyTransport,
  FlakyTransportOptions,
} from './faults.ts'
export { createChaoticDeliveries, createFlakyTransport } from './faults.ts'
export type {
  ChaosContext,
  ChaosInvariant,
  InvariantVerdict,
  ReconnectObservation,
} from './invariants.ts'
export { CHAOS_INVARIANTS } from './invariants.ts'
export type { ChaosRunRecord, ChaosSessionOptions, ChaosSessionSummary } from './session.ts'
export { listAiModeFixtures, runChaosSession } from './session.ts'
