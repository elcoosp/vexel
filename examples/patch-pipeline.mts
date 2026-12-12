/**
 * M82 example — patch pipeline v2: apply, format, verify, auto-revert.
 *
 * Walks the pure M82 surface (milestones/M82.md, ADR 0073) over a temp
 * workspace WITHOUT spawning formatters or commands — the pipeline
 * planner, the M55 apply plan over an in-memory disk and the LIFO revert
 * plan that makes "Failed verification reverts when configured,
 * restoring bytes exactly" byte-exact:
 *
 *   plan        -> the preset shape (apply → format → verify) bound to a
 *                  workspace config, unknown commands reported
 *   apply       -> the per-file write plan (M55 parse + M17 route)
 *   revert      -> the LIFO undo plan; applied twice, identical (the
 *                  property the suite pins)
 *   failure ctx -> the one-click attach text a failed verify renders
 *   ledger      -> the idempotency key answering a replayed run
 *
 * The companion service (packages/companion/src/services/index.ts)
 * executes exactly this plan against the real M17 write pipeline, the
 * M57 formatter service and the M76 command runner; see
 * packages/companion/test/patch-pipeline.unit.test.ts for the live
 * behavior.
 *
 * Run: node examples/patch-pipeline.mts
 */
import {
  PATCH_PIPELINE_PRESETS,
  PipelineRunLedger,
  parsePatch,
  pipelineFailureContext,
  planPatchPipeline,
  planPatchWrites,
  planPipelineRevert,
} from '../packages/core/src/index.ts'
import { parseConfigToml } from '../packages/core/src/workspace-config.ts'

const config = parseConfigToml(
  [
    'commands_allow = ["node"]',
    'command_test = ["node", "-e", "process.exit(0)"]',
    'command_lint = ["node", "-e", "process.exit(0)"]',
  ].join('\n')
)

// -- plan: the preset bound to the workspace's command registry -------------

console.log('— pipeline presets —')
console.log('  known presets: ' + Object.keys(PATCH_PIPELINE_PRESETS).join(', '))
const decision = planPatchPipeline({ verify: ['test', 'lint'] }, config)
if (!decision.ok) throw new Error('planner denied the example pipeline: ' + decision.reason)
console.log(
  '  steps: ' +
    decision.plan.steps.map((s) => (s.command ? s.kind + ':' + s.command : s.kind)).join(' → ')
)
console.log('  failure gate: ' + decision.plan.onFailure)

const ghost = planPatchPipeline({ verify: ['test', 'ghost'] }, config)
if (ghost.ok) console.log('  unknown command reported: ' + ghost.plan.unknownCommands.join(', '))

// -- apply: the M55 parser + the M17 write plan over an in-memory disk ------

const disk: Record<string, string> = {
  'src/app.ts': ['export const version = 1\n', 'export const help = () => 41\n'].join(''),
}
const patchText = [
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,2 +1,3 @@',
  ' export const version = 1',
  '+export const tag = "pipeline"',
  ' export const help = () => 41',
].join('\n')
const parsed = parsePatch(patchText)
const applyPlan = planPatchWrites(parsed, (p) => disk[p] ?? null)
console.log('\n— apply plan —')
for (const planned of applyPlan.plans) {
  console.log(
    '  ' +
      planned.path +
      ' verdict ' +
      planned.verdict.verdict +
      ' mode ' +
      planned.plan.mode +
      ' bytes ' +
      String(planned.plan.after.length)
  )
}

// -- revert: the LIFO undo plan (idempotent by construction) ----------------

const applied = applyPlan.plans.map((planned, i) => ({
  relPath: planned.path,
  journalId: 'j-' + String(i),
  bytes: planned.plan.after.length,
  created: planned.plan.mode === 'create',
}))
const revertOnce = planPipelineRevert(applied)
const revertTwice = planPipelineRevert(applied)
console.log('\n— revert plan (LIFO) —')
for (const op of revertOnce) {
  console.log(
    '  ' +
      op.relPath +
      ' → ' +
      op.op +
      (op.op === 'restore' ? ' (' + String(op.bytes) + ' B journaled)' : '')
  )
}
console.log('  idempotent: ' + String(JSON.stringify(revertOnce) === JSON.stringify(revertTwice)))

// -- failure context: the one-click composer attach --------------------------

const ctx = pipelineFailureContext({
  pipeline: decision.plan.name,
  stepName: "verify 'test'",
  kind: 'verify',
  reason: 'command exited 1',
  command: 'test',
  exitCode: 1,
  stderr: ['FAIL src/app.test.ts', '  expected 2 got 1', 'Tests  1 failed'].join('\n'),
})
console.log('\n— failure context —')
console.log(ctx.attachText)

// -- ledger: the idempotency key answers a replayed run ----------------------

const ledger = new PipelineRunLedger()
const key = 'run-example-1'
if (ledger.begin(key)) {
  ledger.record(key, {
    id: key,
    ws: 'example-ws',
    pipeline: decision.plan.name,
    status: 'reverted',
    ok: false,
    steps: [{ kind: 'verify', name: "verify 'test'", status: 'failed', durationMs: 12 }],
    applied,
    reverted: revertOnce,
    failure: ctx,
    unknownCommands: [],
  })
}
const replayed = ledger.lookup(key)
console.log('\n— run ledger —')
console.log('  replay answers id ' + (replayed?.id ?? '') + ' status ' + (replayed?.status ?? ''))
