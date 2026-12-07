/**
 * M34 example — the headless palette state machine.
 *
 * The palette's 1.5k-line closure is now a pure reducer + data effects +
 * a DOM view. This example drives the machine with NO DOM at all: injectable
 * timers, plain dispatches, and the effect log a runner would execute. It is
 * the same loop the golden characterization tests use
 * (packages/extension/test/unit/palette-machine.test.ts).
 *
 * Run: node examples/palette-machine.mts
 */
import {
  createPaletteMachine,
  type PaletteEffect,
} from '../packages/extension/src/features/palette/machine.ts'
import type {
  PaletteEvent,
  PaletteState,
} from '../packages/extension/src/features/palette/state.ts'

/** Manual clock so the replay is deterministic (the debounce seams). */
let nowMs = 0
const pending = new Map<number, { fn: () => void; at: number }>()
const timers = {
  set(fn: () => void, ms: number): number {
    const id = pending.size + 1
    pending.set(id, { fn, at: nowMs + ms })
    return id
  },
  clear(id: number): void {
    pending.delete(id)
  },
}

const effects: PaletteEffect[] = []
const machine = createPaletteMachine({
  timers,
  initialRecents: [{ name: 'config.ts', relPath: 'config.ts', isDir: false }],
  onEffects: (e) => effects.push(...e),
})

const print = (label: string, state: PaletteState, out: PaletteEffect[]): void => {
  console.log('»', label)
  console.log(
    '   state:',
    JSON.stringify({
      open: state.open,
      mode: state.mode,
      query: state.query,
      status: state.status,
      selectedIndex: state.selectedIndex,
      recents: state.recents.map((r) => r.relPath),
    })
  )
  if (out.length > 0) console.log('   effects:', out.map((e) => e.kind).join(', '))
}

const skills = [
  {
    id: 'review-pr',
    name: 'review-pr',
    description: 'Review a diff',
    smartContent: 'Review the PR carefully.',
    smartLength: 24,
    fullLength: 40,
    refCount: 0,
    isBuiltin: true,
  },
  {
    id: 'pack',
    name: 'pack-context',
    description: 'Pack repo context',
    smartContent: 'Pack the context now.',
    smartLength: 20,
    fullLength: 20,
    refCount: 0,
    isBuiltin: true,
  },
]

const script: Array<[string, PaletteEvent]> = [
  ['dock: open skills', { type: 'open', mode: 'skills', query: '', tokenLen: 0 }],
  ['wire: index answers', { type: 'skillsLoaded', skills }],
  ['type a filter', { type: 'queryChanged', query: 'rev' }],
]
for (const [label, ev] of script) {
  const out = machine.dispatch(ev)
  print(label, machine.getState(), out)
}
nowMs += 380
for (const [, item] of Array.from(pending)) item.fn()
pending.clear()
print('380 ms debounce fires', machine.getState(), [effects.at(-1)!])

const activateOut = machine.dispatch({ type: 'activate', index: 0, meta: false })
print('Enter on row 0 → inject + close', machine.getState(), activateOut)

console.log('\n— files mode, inline trigger —')
const filesOut = machine.dispatch({ type: 'open', mode: 'files', query: 'conf', tokenLen: 5 })
print('open files via @conf', machine.getState(), filesOut)
const browseOut = machine.dispatch({
  type: 'browseLoaded',
  dir: '',
  rootLabel: '~',
  zeroServer: false,
  entries: [{ name: 'config.ts', relPath: 'config.ts', isDir: false }],
})
print('browse answers', machine.getState(), browseOut)
const fileOut = machine.dispatch({ type: 'activate', index: 0, meta: false })
print('Enter → record recent, close, read', machine.getState(), fileOut)

console.log('\nThe effect log is the contract a runner executes (effects.ts):')
for (const e of effects) console.log('  •', e.kind)
