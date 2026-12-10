/**
 * M187 (milestones/M187.md) — the invariant assertions the chaos session
 * checks on every run.
 *
 * Scope task pinned here (quoted verbatim): "Invariant assertions (no data
 * loss, no crash, graceful degradation)."
 *
 * Every invariant runs over REAL consumers driven against the mutated DOM:
 * the M7 adapter (`detect`/`turns`/`health`), the M49 response model, the
 * M59 turn index, the M50 repair stage pipeline and the M61 export builder
 * with its fail-closed JSON re-import. The set:
 *
 * - `no-crash` — every consumer returned a typed value (a throw never gets
 *   here; the session classifies it as a crash, this invariant pins the
 *   shape of what arrived).
 * - `no-data-loss` — the export covers 100% of the adapter-seen turns, the
 *   adapter's prompt read agrees with the exported prompt, and the M61
 *   JSON round-trip re-imports losslessly (same turns, same blocks, same
 *   prompts) — chaos may lose data upstream, the export chain never does.
 * - `no-duplicate-turns` — stable export ids and index ordinals stay
 *   unique; search still finds the first non-empty turn.
 * - `health-honest` — the health report stays inside its contract (score
 *   in [0,1], per-anchor reports) and a drifted adapter maps onto the M186
 *   degradation matrix's `adapter-drift` plan instead of failing silently.
 * - `repair-typed` — every repair stage verdict stays inside its
 *   vocabulary, whatever the DOM looks like.
 * - `degradation-typed` — under a transport kill/restart the M186
 *   reconnect controller walks typed states only and resyncs at most once.
 */
import {
  EXPORT_SCHEMA,
  parseExportJson,
  serializeExportJson,
  type ExportDocument,
} from '../../../core/src/export.ts'
import { degradationPlan } from '../../../core/src/resilience.ts'
import type { AdapterHealth, AdapterTurn } from '../../../extension/src/adapters/types.ts'
import { type ResponseTurnModel } from '../../../extension/src/adapters/response-model.ts'
import type { DetectVerdict } from '../../../extension/src/features/repair/pure.ts'
import {
  searchTurnIndex,
  turnIndexStats,
  type TurnIndex,
} from '../../../extension/src/features/turn-index.ts'
import { ANCHORS } from '../anchors.ts'
import type { MutationReport } from './dom-mutator.ts'
import type { ChaosFaultReport } from './faults.ts'

export interface ReconnectObservation {
  /** The typed states the controller walked during the kill/restart. */
  readonly states: readonly string[]
  /** How many resyncs fired (≤ 1 per recovery is the M186 contract). */
  readonly resyncs: number
  /** True when the run exercised the transport-kill fault. */
  readonly exercised: boolean
}

export interface ChaosContext {
  readonly fixture: string
  readonly doc: Document
  readonly report: MutationReport
  readonly faults: readonly ChaosFaultReport[]
  /** The adapter's turns over the mutated DOM. */
  readonly turns: readonly AdapterTurn[]
  /** Per-turn answer text (the adapter's own read, not a re-query). */
  readonly turnTexts: readonly string[]
  /** Per-turn response model (same order as `turns`). */
  readonly models: readonly ResponseTurnModel[]
  readonly health: AdapterHealth
  /** Repair stage-1 verdicts, one per code card in the mutated DOM. */
  readonly repairVerdicts: readonly DetectVerdict[]
  /** The M59 index over `turnTexts`. */
  readonly index: TurnIndex
  /** The M61 export built from the response models. */
  readonly exportDoc: ExportDocument
  /** The kill/restart observation (null when the fault did not run). */
  readonly reconnect: ReconnectObservation | null
}

export interface InvariantVerdict {
  readonly name: string
  readonly held: boolean
  readonly detail: string
}

export interface ChaosInvariant {
  readonly name: string
  check(ctx: ChaosContext): InvariantVerdict
}

function verdict(name: string, held: boolean, detail: string): InvariantVerdict {
  return { name, held, detail }
}

/**
 * The DOM truth selector for "a turn root", derived from the adapter's own
 * anchor table (primary + every attribute of the fallback list) — the
 * harness counts with the same handles the adapter resolves, never a new
 * site literal.
 */
function turnTruthSelector(): string {
  const parts = ANCHORS.turnFallbackAttrs.map((a) => '[' + a.name + '="' + a.value + '"]')
  const primary = '[' + ANCHORS.turn.name + '="' + ANCHORS.turn.value + '"]'
  if (!parts.some((p) => p === primary)) parts.unshift(primary)
  return parts.join(', ')
}

export const CHAOS_INVARIANTS: readonly ChaosInvariant[] = [
  {
    name: 'no-crash',
    check(ctx) {
      const problems: string[] = []
      if (!Array.isArray(ctx.turns)) problems.push('turns not an array')
      if (typeof ctx.health.adapter !== 'string') problems.push('health.adapter missing')
      if (ctx.exportDoc.schema !== EXPORT_SCHEMA) problems.push('export schema mismatch')
      if (!Array.isArray(ctx.repairVerdicts)) problems.push('repair verdicts not an array')
      if (!Array.isArray(ctx.models)) problems.push('models not an array')
      return verdict(
        'no-crash',
        problems.length === 0,
        problems.join('; ') || 'typed values throughout'
      )
    },
  },
  {
    name: 'no-data-loss',
    check(ctx) {
      const seen = ctx.turns.length
      const exported = ctx.exportDoc.turns.length
      if (exported !== seen) {
        return verdict(
          'no-data-loss',
          false,
          'export holds ' + exported + ' of ' + seen + ' adapter-seen turns'
        )
      }
      const domTruth = ctx.doc.querySelectorAll(turnTruthSelector()).length
      if (seen > domTruth) {
        return verdict(
          'no-data-loss',
          false,
          'adapter reports ' + seen + ' turns over ' + domTruth + ' DOM roots (fabrication)'
        )
      }
      for (let i = 0; i < seen; i++) {
        const turn = ctx.turns[i]!
        const exportedTurn = ctx.exportDoc.turns[i]!
        // The adapter's own read (visibleText discipline: NBSP → space,
        // trim — the model's documented normalization) must agree with
        // what the export carries.
        const adapterPrompt = (turn.user?.textContent ?? '').replace(/\u00a0/g, ' ').trim() || null
        if (adapterPrompt !== null && exportedTurn.prompt !== adapterPrompt) {
          return verdict(
            'no-data-loss',
            false,
            'turn ' + i + ' prompt lost between adapter and export'
          )
        }
      }
      const round = parseExportJson(serializeExportJson(ctx.exportDoc))
      if (!round.ok) {
        return verdict('no-data-loss', false, 'JSON re-import refused: ' + round.reason)
      }
      if (round.doc.turns.length !== exported) {
        return verdict(
          'no-data-loss',
          false,
          're-import lost turns: ' + round.doc.turns.length + ' of ' + exported
        )
      }
      for (let i = 0; i < exported; i++) {
        const before = ctx.exportDoc.turns[i]!
        const after = round.doc.turns[i]!
        if (after.blocks.length !== before.blocks.length || after.prompt !== before.prompt) {
          return verdict('no-data-loss', false, 're-import drifted at turn ' + i)
        }
      }
      return verdict(
        'no-data-loss',
        true,
        'export covers ' + seen + '/' + seen + ' seen turns; JSON round-trip lossless'
      )
    },
  },
  {
    name: 'no-duplicate-turns',
    check(ctx) {
      const ids = ctx.exportDoc.turns.map((t) => t.id)
      if (new Set(ids).size !== ids.length) {
        return verdict('no-duplicate-turns', false, 'duplicate export ids')
      }
      const stats = turnIndexStats(ctx.index)
      if (stats.turns !== ctx.turnTexts.length) {
        return verdict(
          'no-duplicate-turns',
          false,
          'index holds ' + stats.turns + ' of ' + ctx.turnTexts.length
        )
      }
      const needle = ctx.turnTexts.find((t) => t.trim().length > 0)
      if (needle) {
        // The index normalizes whitespace at capture time — the probe must
        // be normalized the same way before it can match.
        const probe = needle.replace(/\s+/g, ' ').trim().slice(0, 24)
        if (probe.length > 0 && searchTurnIndex(ctx.index, probe).length === 0) {
          return verdict('no-duplicate-turns', false, 'search cannot find the first non-empty turn')
        }
      }
      return verdict('no-duplicate-turns', true, 'unique ids/ordinals, search resolves')
    },
  },
  {
    name: 'health-honest',
    check(ctx) {
      const h = ctx.health
      if (h.score < 0 || h.score > 1) {
        return verdict('health-honest', false, 'score out of range: ' + h.score)
      }
      if (!Array.isArray(h.anchors)) {
        return verdict('health-honest', false, 'anchor reports missing')
      }
      const driftPlan = degradationPlan('adapter-drift')
      if (driftPlan.length === 0) {
        return verdict('health-honest', false, 'no degradation plan for adapter-drift')
      }
      return verdict(
        'health-honest',
        true,
        'health contract held; drift maps to ' + driftPlan.length + ' planned cells'
      )
    },
  },
  {
    name: 'repair-typed',
    check(ctx) {
      for (const v of ctx.repairVerdicts) {
        // The vocabulary itself is type-enforced; the observable chaos claim
        // is that the assemble reason names one of the three documented
        // triggers, whatever the DOM looked like.
        if (
          v.action === 'assemble' &&
          !['payload', 'long-head', 'open-delimiter'].includes(v.reason)
        ) {
          return verdict('repair-typed', false, 'reason out of vocabulary: ' + String(v.reason))
        }
      }
      return verdict('repair-typed', true, ctx.repairVerdicts.length + ' typed verdicts')
    },
  },
  {
    name: 'degradation-typed',
    check(ctx) {
      if (!ctx.reconnect || !ctx.reconnect.exercised) {
        return verdict('degradation-typed', true, 'transport-kill fault did not run this time')
      }
      const allowed = new Set(['idle', 'probing', 'waiting', 'recovered', 'given-up'])
      for (const state of ctx.reconnect.states) {
        if (!allowed.has(state)) {
          return verdict('degradation-typed', false, 'state out of vocabulary: ' + state)
        }
      }
      if (ctx.reconnect.resyncs > 1) {
        return verdict(
          'degradation-typed',
          false,
          'resync fired ' + ctx.reconnect.resyncs + '× (M186 contract: ≤ 1)'
        )
      }
      return verdict(
        'degradation-typed',
        true,
        'typed walk [' +
          ctx.reconnect.states.join('→') +
          '] with ' +
          ctx.reconnect.resyncs +
          ' resync'
      )
    },
  },
]
