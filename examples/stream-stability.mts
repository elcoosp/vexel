/**
 * M180 example — streaming stability (milestones/M180.md).
 *
 * Zero layout shift while streaming: the session-window CLS evaluator that
 * scores ONLY the Vexel-attributable, non-input shifts, the
 * measurement-driven surface reservations, and the render-ahead buffer
 * that swaps a refined window in ONE replaceChildren (no flicker frame).
 *
 * Run: node examples/stream-stability.mts
 */
import {
  CLS_FLOAT_TOLERANCE,
  STREAM_CLS_BUDGET,
  createRenderAheadBuffer,
  evaluateStreamCls,
  recordSurfaceHeight,
  releaseSurface,
  reservedHeightFor,
  resetSurfaceReservations,
  reserveSurface,
  streamClsScore,
  type ClsEntry,
} from '../packages/extension/src/features/stream-stability.ts'

// 1. CLS attribution — host shifts and input shifts never enter the score.
const entries: ClsEntry[] = [
  { value: 0.35, startTime: 100, hadRecentInput: false, vexelAttributable: false },
  { value: 0.2, startTime: 150, hadRecentInput: true, vexelAttributable: true },
  { value: 0.004, startTime: 200, hadRecentInput: false, vexelAttributable: true },
  { value: 0.006, startTime: 260, hadRecentInput: false, vexelAttributable: true },
]
console.log('score (vexel-attributable only):', streamClsScore(entries).toFixed(4))
const verdict = evaluateStreamCls(entries)
console.log(
  'verdict:',
  verdict.ok ? 'ok' : verdict.failures.join(' | '),
  '(budget',
  STREAM_CLS_BUDGET,
  '+ float tolerance',
  CLS_FLOAT_TOLERANCE + ')'
)
if (!verdict.ok) process.exit(1)

// 2. A session-window breach names the AC — a 0.4 toolbar pop during
//    streaming fails with the plan line, not a bare number.
const breach = evaluateStreamCls([
  { value: 0.4, startTime: 0, hadRecentInput: false, vexelAttributable: true },
])
console.log('breach verdict:', breach.ok ? 'ok' : breach.failures[0])

// 3. Reservations — the first mount reserves nothing (honest no-op);
//    every later mount reserves the measured height.
resetSurfaceReservations()
console.log('unmeasured surface:', reservedHeightFor('code-toolbar'))
recordSurfaceHeight('code-toolbar', 36)
console.log('after a real mount measured 36px:', reservedHeightFor('code-toolbar'))
const fakeHost = {
  style: { minHeight: '' } as Record<string, string>,
  attributes: new Map<string, string>(),
  setAttribute(key: string, value: string) {
    this.attributes.set(key, value)
  },
  removeAttribute(key: string) {
    this.attributes.delete(key)
  },
  getAttribute(key: string) {
    return this.attributes.get(key) ?? null
  },
}
reserveSurface(fakeHost as unknown as HTMLElement, 36)
console.log(
  'reserved before insert:',
  fakeHost.style.minHeight,
  'marker:',
  fakeHost.getAttribute('data-vexel-reserved')
)
releaseSurface(fakeHost as unknown as HTMLElement)
console.log(
  'released after insert:',
  JSON.stringify(fakeHost.style.minHeight),
  'marker:',
  fakeHost.getAttribute('data-vexel-reserved')
)

// 4. Render-ahead — the refined window builds off the live tree and swaps
//    in ONE replaceChildren on the next frame; a superseded build drops.
let flush: (() => void) | null = null
const onFrame = (cb: () => void): void => {
  flush = cb
}
const live: string[] = ['streaming tail v1']
const fakeElement = {
  replaceChildren(...nodes: Array<{ label: string }>) {
    live.length = 0
    live.push(...nodes.map((n) => n.label))
  },
} as unknown as HTMLElement
const buffer = createRenderAheadBuffer({ onFrame, host: () => fakeElement })
buffer.beginNext(() => [{ label: 'refined v2' }] as unknown as Node[])
console.log('before the frame lands:', live.join(','))
buffer.beginNext(() => [{ label: 'refined v3' }] as unknown as Node[])
flush?.()
console.log('after one frame:', live.join(','), '| stats:', JSON.stringify(buffer.stats()))
buffer.dispose()

console.log('stream-stability example: done')
