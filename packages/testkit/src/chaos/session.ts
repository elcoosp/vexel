/**
 * M187 (milestones/M187.md) — the seeded chaos session runner.
 *
 * Acceptance criteria pinned here (quoted verbatim): "Invariants hold
 * across 1,000 chaos runs." and "Nightly job stable."
 *
 * One run: pick a fixture from the committed corpus (sidecar-filtered to
 * the AI-Mode adapter), parse it with linkedom, apply 1–6 seeded DOM
 * mutations and 0–2 fault injections (event delay/duplication, companion
 * kill/restart), then drive the REAL consumers — adapter, response model,
 * turn index, repair stages, export builder with its JSON re-import — and
 * check every invariant. Outcomes: `held` / `violated` (an invariant said
 * no) / `crash` (a consumer threw). Violations and crashes write a
 * self-contained artifact (seed + mutations + faults + verdicts + stack);
 * the same seed replays the exact same ledger, which is the plan's flake
 * mitigation ("Risk: flaky chaos. Mitigation: seeded runs and
 * reproducibility.").
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'

import { buildExportDocument, type ExportDocument } from '../../../core/src/export.ts'
import { createReconnectController } from '../../../core/src/resilience.ts'
import { createGoogleAiModeAdapter } from '../../../extension/src/adapters/google-ai-mode/index.ts'
import {
  buildResponseModel,
  readPayloadCarrier,
} from '../../../extension/src/adapters/response-model.ts'
import type { AdapterTurn } from '../../../extension/src/adapters/types.ts'
import { detectTruncation } from '../../../extension/src/features/repair/pure.ts'
import { buildTurnIndex } from '../../../extension/src/features/turn-index.ts'
import { ANCHORS } from '../anchors.ts'
import { createRng, type FuzzRng } from '../fuzz/prng.ts'
import { readSidecar, sidecarPathFor } from '../sidecar.ts'
import { mutateChaosDom, type ChaosMutation, type MutationReport } from './dom-mutator.ts'
import { createChaoticDeliveries, createFlakyTransport, type ChaosFaultReport } from './faults.ts'
import {
  CHAOS_INVARIANTS,
  type ChaosContext,
  type ChaosInvariant,
  type InvariantVerdict,
} from './invariants.ts'

/** Fixtures whose sidecar names no other adapter (the AI-Mode corpus). */
export function listAiModeFixtures(fixturesDir: string): string[] {
  const out: string[] = []
  for (const name of fs.readdirSync(fixturesDir).sort()) {
    if (!name.endsWith('.html')) continue
    const sidecarPath = sidecarPathFor(path.join(fixturesDir, name))
    if (!fs.existsSync(sidecarPath)) continue
    const sidecar = readSidecar(sidecarPath)
    if (sidecar.adapter === undefined || sidecar.adapter === 'google-ai-mode') out.push(name)
  }
  return out
}

export interface ChaosRunRecord {
  readonly run: number
  readonly seed: number
  readonly fixture: string
  readonly mutations: readonly ChaosMutation[]
  readonly faults: readonly ChaosFaultReport[]
  /** Invariants that held (names). */
  readonly held: readonly string[]
  /** Invariants that said no. */
  readonly violations: readonly InvariantVerdict[]
  /** The consumer stack when a throw escaped (null otherwise). */
  readonly crash: string | null
}

export interface ChaosSessionSummary {
  readonly seed: number
  readonly runs: number
  readonly held: number
  readonly violations: readonly (InvariantVerdict & { run: number })[]
  readonly crashes: readonly { run: number; crash: string }[]
  /** Artifact files written for violations/crashes (replayable recipes). */
  readonly artifacts: readonly string[]
  /** Occurrences per chaos mutation kind (harness coverage). */
  readonly byMutation: Readonly<Record<string, number>>
  /** Holds per invariant name (the invariant coverage). */
  readonly invariantHolds: Readonly<Record<string, number>>
  /** The full deterministic per-run ledger (same seed ⇒ same ledger). */
  readonly ledger: readonly ChaosRunRecord[]
}

export interface ChaosSessionOptions {
  seed: number
  /** Default 1000 — the plan's acceptance budget. */
  runs?: number
  fixturesDir: string
  /** Default: the sidecar-filtered AI-Mode corpus of `fixturesDir`. */
  fixtures?: readonly string[]
  /** Extra/replacement invariant set (harness self-tests sabotage here). */
  invariants?: readonly ChaosInvariant[]
  /** Where violation/crash artifacts are written (default: nowhere). */
  artifactsDir?: string
  /** Probability the run exercises the companion kill/restart fault. */
  transportKillProbability?: number
}

const DEFAULT_RUNS = 1000

/** One chaotic run against one fixture; throws propagate to the caller. */
function buildContext(
  fixture: string,
  html: string,
  rng: FuzzRng,
  faults: ChaosFaultReport[]
): ChaosContext {
  const { document } = parseHTML(html)
  const report: MutationReport = mutateChaosDom(rng, document.body)
  const adapter = createGoogleAiModeAdapter({ doc: document as unknown as Document })
  adapter.detect()
  const turns: AdapterTurn[] = adapter.turns()
  const turnTexts = turns.map((t) => t.answer?.textContent ?? '')
  const models = turns.map((t) => buildResponseModel(t))
  const health = adapter.health()
  adapter.dispose()

  // Repair stage 1 over every structural code card in the mutated DOM.
  const cardSelector = 'pre code'
  const cards = [...document.querySelectorAll(cardSelector)]
  const repairVerdicts = cards.map((code) => {
    const container = code.closest('[' + ANCHORS.codeCardContainerAttr + ']')
    const payload = container ? readPayloadCarrier(container) : null
    return detectTruncation({
      headCode: code.textContent ?? '',
      payloadFullCode: payload?.code ?? '',
      turnFinished: true,
    })
  })

  // Deliver every consumer step through the chaotic injector: duplicated
  // or delayed deliveries must not change what the chain produces.
  const deliveries = createChaoticDeliveries(rng)
  const index =
    deliveries.deliver('index', () => buildTurnIndex(turnTexts)) ?? buildTurnIndex(turnTexts)
  deliveries.flush()
  faults.push(deliveries.report())

  const exportDoc: ExportDocument = buildExportDocument({
    meta: { exportedAt: '1970-01-01T00:00:00.000Z' },
    turns: models.map((model) => ({
      prompt: model.userText,
      blocks: model.blocks.map((block) => ({
        kind: block.kind,
        text: block.text,
        level: block.level,
        language: block.language,
        href: block.href,
      })),
      attachments: [],
    })),
  })

  return {
    fixture,
    doc: document,
    report,
    faults,
    turns,
    turnTexts,
    models,
    health,
    repairVerdicts,
    index,
    exportDoc,
    reconnect: null,
  }
}

/** Drive the M186 controller through a kill/restart (typed, bounded). */
async function runTransportKill(
  rng: FuzzRng
): Promise<{ observation: ChaosContext['reconnect']; report: ChaosFaultReport }> {
  const transport = createFlakyTransport({ failTimes: rng.int(1, 3) })
  const states: string[] = []
  let resyncs = 0
  const pending: Array<() => void> = []
  const controller = createReconnectController({
    probe: () => transport.probe(),
    onStateChange: (state) => void states.push(state),
    onResync: () => void resyncs++,
    timer: (_ms, cb) => {
      pending.push(cb)
      return () => {
        pending.length = 0
      }
    },
    baseMs: 10,
    factor: 1,
    maxMs: 20,
    jitterRatio: 0,
    maxAttempts: 8,
  })
  controller.start()
  for (let i = 0; i < 64; i++) {
    for (let k = 0; k < 8; k++) await Promise.resolve()
    if (controller.state() === 'recovered' || controller.state() === 'given-up') break
    while (pending.length > 0) pending.shift()!()
  }
  // Capture the end state BEFORE stop() (stop parks the machine at idle).
  const endState = controller.state()
  controller.stop()
  return {
    observation: { states, resyncs, exercised: true },
    report: {
      kind: 'transport-kill',
      detail: 'failTimes=' + transport.attempts + ' endState=' + endState,
    },
  }
}

/**
 * Run the seeded chaos session. Deterministic: same seed, fixtures and
 * invariant set ⇒ the same ledger, whatever the wall clock does.
 */
export async function runChaosSession(options: ChaosSessionOptions): Promise<ChaosSessionSummary> {
  const runs = options.runs ?? DEFAULT_RUNS
  const invariants = options.invariants ?? CHAOS_INVARIANTS
  const fixtures = options.fixtures ?? listAiModeFixtures(options.fixturesDir)
  if (fixtures.length === 0) throw new Error('chaos/session: no fixtures to run against')
  const killProbability = options.transportKillProbability ?? 0.35
  const byMutation: Record<string, number> = {}
  const invariantHolds: Record<string, number> = {}
  const ledger: ChaosRunRecord[] = []
  const violations: (InvariantVerdict & { run: number })[] = []
  const crashes: { run: number; crash: string }[] = []
  const artifacts: string[] = []
  let cleanRuns = 0

  for (let run = 0; run < runs; run++) {
    // One child rng per run: a run's recipe replays from (seed, run).
    const rng = createRng((options.seed ^ (run * 0x9e3779b9)) >>> 0)
    const fixture = rng.pick(fixtures)
    const html = fs.readFileSync(path.join(options.fixturesDir, fixture), 'utf8')
    const faults: ChaosFaultReport[] = []
    const runInvariants: ChaosInvariant[] = [...invariants]
    let reconnect: ChaosContext['reconnect'] = null
    if (rng.chance(killProbability)) {
      const kill = await runTransportKill(rng)
      reconnect = kill.observation
      faults.push(kill.report)
    }

    let crash: string | null = null
    let ctx: ChaosContext | null = null
    try {
      ctx = buildContext(fixture, html, rng, faults)
      ctx = { ...ctx, reconnect }
      for (const mutation of ctx.report.applied)
        byMutation[mutation.kind] = (byMutation[mutation.kind] ?? 0) + 1
    } catch (error) {
      // The ledger keeps a caller-independent crash line (name + message +
      // the first session-internal frame) so the same seed always yields
      // the same ledger; the full stack rides the artifact only.
      const stack = error instanceof Error ? (error.stack ?? '') : ''
      const internal = stack.split('\n').find((line) => line.includes('/chaos/')) ?? ''
      crash =
        (error instanceof Error ? error.name + ': ' + error.message : String(error)) +
        (internal ? ' @ ' + internal.trim() : '')
    }

    let held: string[] = []
    let runViolations: InvariantVerdict[] = []
    if (crash === null && ctx) {
      for (const invariant of runInvariants) {
        let result: InvariantVerdict
        try {
          result = invariant.check(ctx)
        } catch (error) {
          result = {
            name: invariant.name,
            held: false,
            detail: 'invariant threw: ' + (error instanceof Error ? error.message : String(error)),
          }
        }
        if (result.held) {
          held.push(result.name)
          invariantHolds[result.name] = (invariantHolds[result.name] ?? 0) + 1
        } else {
          runViolations.push(result)
        }
      }
    }

    const record: ChaosRunRecord = {
      run,
      seed: options.seed,
      fixture,
      mutations: ctx?.report.applied ?? [],
      faults,
      held,
      violations: runViolations,
      crash,
    }
    ledger.push(record)
    for (const violation of runViolations) violations.push({ ...violation, run })
    if (crash !== null) crashes.push({ run, crash })
    if (crash === null && runViolations.length === 0) cleanRuns++

    if ((runViolations.length > 0 || crash !== null) && options.artifactsDir) {
      fs.mkdirSync(options.artifactsDir, { recursive: true })
      const artifactPath = path.join(
        options.artifactsDir,
        'seed-' + options.seed + '-run-' + run + (crash !== null ? '-crash' : '') + '.json'
      )
      fs.writeFileSync(artifactPath, JSON.stringify(record, null, 2) + '\n')
      artifacts.push(artifactPath)
    }
  }

  return {
    seed: options.seed,
    runs,
    held: cleanRuns,
    violations,
    crashes,
    artifacts,
    byMutation,
    invariantHolds,
    ledger,
  }
}
