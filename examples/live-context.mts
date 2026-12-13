/**
 * M100 example — live context: watch files and re-attach diffs, end to
 * end without a daemon: the bounded subscription registry (thread + packs,
 * attached-version hashes, per-thread mute), the watcher-batch detection
 * with the ignore floor, the line-delta engine (compute → apply, the
 * property that pinned the M100 acceptance criterion), the composed delta
 * attachment with the M18 secret gate, and the honest budget refusal.
 *
 * Run: node examples/live-context.mts
 */

import {
  applyLineDelta,
  composeLiveDeltaAttachment,
  computeLineDelta,
  emptyLiveRegistry,
  planLiveNudges,
  recordAttachedVersion,
  serializeLiveRegistry,
  subscribeLive,
  unsubscribeLive,
  parseLiveRegistry,
  NUDGE_DEADLINE_MS,
} from '../packages/core/src/live-context.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// 1. "Subscription registry tied to thread and pack."
section('1. the subscription registry (metadata only)')
let registry = emptyLiveRegistry()
registry = subscribeLive(registry, 'thread-a', ['src/a.ts', 'src/b.ts'], ['pack-core'], 1000)
registry = recordAttachedVersion(registry, 'thread-a', 'src/a.ts', 'sha-1', 1100)
console.log('thread-a → paths [src/a.ts, src/b.ts] packs [pack-core] attached src/a.ts@sha-1')
console.log('registry envelope: ' + serializeLiveRegistry(registry).slice(0, 120) + '…')

// 2. Change detection over a watcher batch (the M70 shape).
section('2. the watcher batch → nudges (ignored files never nudge)')
const IGNORE = { matches: (relPath: string): boolean => relPath.startsWith('dist/') }
const batch = [
  { relPath: 'src/a.ts', kind: 'changed' as const, hash: 'sha-2' },
  { relPath: 'dist/gen.js', kind: 'changed' as const, hash: 'sha-9' },
  { relPath: 'src/b.ts', kind: 'changed' as const, hash: 'sha-3' },
]
const nudges = planLiveNudges(registry, 'thread-a', batch, { ignore: IGNORE, nowMs: 2000 })
console.log('nudges: ' + JSON.stringify(nudges))
if (nudges.some((n) => n.relPath.startsWith('dist/'))) throw new Error('an ignored file nudged')

// 3. "Delta attachments reproduce current file when applied to the old version."
section('3. the delta engine (compute → apply, byte-exact)')
const oldText = Array.from({ length: 12 }, (_, i) => 'line ' + String(i)).join('\n')
const newText = oldText.replace('line 5', 'line 5 (edited)').replace('line 9\n', '') + '\nappended'
const delta = computeLineDelta(oldText, newText)
if (!delta.ok) throw new Error(delta.reason)
console.log(delta.delta)
const applied = applyLineDelta(oldText, delta.delta)
if (!applied.ok || applied.text !== newText) throw new Error('the delta did not reproduce the file')
console.log('apply(old, delta) === current: true')

// 4. "Respect budgets and scans."
section('4. the composed attachment (header + fence + M18 scan)')
const composed = composeLiveDeltaAttachment({
  relPath: 'src/a.ts',
  fromVersion: 'sha-1',
  toVersion: 'sha-2',
  deltaText: delta.delta,
})
console.log(
  'label: ' +
    composed.label +
    ' action: ' +
    composed.action +
    ' ~' +
    String(composed.tokensEst) +
    ' tokens'
)
console.log(composed.body.split('\n').slice(0, 2).join('\n'))

const oversized = computeLineDelta('x\n'.repeat(3000), 'y\n'.repeat(3000))
if (oversized.ok) throw new Error('an oversized delta must refuse')
console.log('oversized input → refused (' + oversized.reason.slice(0, 60) + '…)')

// 5. The anti-noise mitigations.
section('5. mute + unsubscribe (the noisy-nudge mitigation)')
registry = subscribeLive(registry, 'thread-a', ['src/a.ts'], [], 3000)
console.log(
  'nudge deadline budget: ' +
    String(NUDGE_DEADLINE_MS) +
    ' ms (emission is synchronous with the batch tick)'
)
registry = unsubscribeLive(registry, 'thread-a')
expect0: {
  const after = planLiveNudges(
    parseLiveRegistry(serializeLiveRegistry(registry)),
    'thread-a',
    batch,
    { nowMs: 4000 }
  )
  if (after.length !== 0) throw new Error('an unsubscribed thread nudged')
  break expect0
}
console.log('unsubscribed thread → no nudges')
