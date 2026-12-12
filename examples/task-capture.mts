/**
 * M85 example — the conversation→tasks seam end to end, without the
 * extension: a real answer markdown, checklist detection with provenance,
 * the TODO.md plan (backlinks + the two-way status sync), the clipboard
 * text, and the issue dispatch that (a) stays hidden without the M86
 * keychain reference, (b) queues offline, (c) rate-limits online — plus
 * the real file write the fs.write pipeline would carry.
 *
 * Run: node examples/task-capture.mts
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  detectChecklistItems,
  parseTaskFile,
  planClipboardText,
  planIssueDispatch,
  planTaskFileWrite,
} from '../packages/core/src/task-capture.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. Detection ("Checklist detection from lists/headings").
section('1. detect the answer’s checkboxes')
const ANSWER = [
  '# Refactor plan',
  '',
  '## Composer',
  '',
  '- [ ] split the palette monolith into a state machine',
  '- [x] move the trigger matcher behind a predicate',
  '* [ ] wire the dirty roots invariant',
  '',
  '## Notes',
  '',
  '- this bullet is not a task (no checkbox)',
].join('\n')
const items = detectChecklistItems(ANSWER)
for (const item of items) {
  console.log(
    '  ' +
      item.id +
      (item.done ? ' (done)' : '') +
      ' @line ' +
      String(item.line) +
      ' under "' +
      item.heading +
      '"'
  )
}

const TURN = { threadId: 'th-abc', turnId: 'turn-7' }
const SELECTED = ['split-the-palette-monolith-into-a-state', 'wire-the-dirty-roots-invariant']

// ---------------------------------------------------------------------------
// 2. The TODO.md plan ("Selected tasks land in the chosen target with
//    backlinks.").
section('2. plan the TODO.md write (the fs.write pipeline carries it)')
const plan = planTaskFileWrite({ items, selected: SELECTED, turn: TURN })
if (!plan.ok || plan.content === undefined) throw new Error('plan failed')
console.log('target :', plan.path, '| rows:', String(plan.written))
console.log('--- TODO.md ---')
console.log(plan.content)
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-example-tasks-'))
const todoPath = path.join(ws, plan.path)
fs.writeFileSync(todoPath, plan.content)
console.log('wrote  :', todoPath)

// ---------------------------------------------------------------------------
// 3. Status sync ("Status sync (checked in file ↔ UI).") — the user checks
//    a row in the file; the next capture syncs the UI and adds nothing.
section('3. status sync — the file wins on done')
fs.writeFileSync(
  todoPath,
  (plan.content ?? '').replace('- [ ] wire the dirty roots', '- [x] wire the dirty roots')
)
const merged = planTaskFileWrite({
  items,
  selected: SELECTED,
  turn: TURN,
  existing: fs.readFileSync(todoPath, 'utf8'),
})
console.log(
  'synced :',
  String(merged.synced),
  'row(s) flipped; body untouched:',
  merged.content === fs.readFileSync(todoPath, 'utf8')
)
const reparsed = parseTaskFile(fs.readFileSync(todoPath, 'utf8'))
console.log('parsed :', reparsed.items.map((r) => (r.done ? '[x] ' : '[ ] ') + r.text).join(' | '))

// ---------------------------------------------------------------------------
// 4. The clipboard target.
section('4. plan the clipboard text')
const clip = planClipboardText({ items, selected: SELECTED, turn: TURN })
console.log(clip.text)

// ---------------------------------------------------------------------------
// 5. The issue target — hidden until M86, queued offline, rate-limited.
section('5. the issue dispatch (token-safe by construction)')
const withoutRef = planIssueDispatch({
  items,
  selected: SELECTED,
  turn: TURN,
  online: true,
  repo: 'elcoosp/vexel',
  now: '2028-07-01T10:00:00.000Z',
})
console.log('no ref  :', withoutRef.reason)
const offline = planIssueDispatch({
  items,
  selected: SELECTED,
  turn: TURN,
  online: false,
  repo: 'elcoosp/vexel',
  keychainRef: 'secret://github/default',
  now: '2028-07-01T10:00:00.000Z',
})
console.log('offline : queued =', String(offline.queued))
const online = planIssueDispatch({
  items,
  selected: SELECTED,
  turn: TURN,
  online: true,
  repo: 'elcoosp/vexel',
  keychainRef: 'secret://github/default',
  queuedBefore: 2,
  now: '2028-07-01T10:00:00.000Z',
})
console.log('online  : dispatched =', String(online.dispatched))
console.log('payload :', JSON.stringify(online.payload, null, 2))
console.log(
  'canary  : the plan carries no token/ref:',
  !JSON.stringify(online).includes('secret://')
)
