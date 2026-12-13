/**
 * M93 example — session modes end to end, without the extension: the
 * built-in and custom mode skills parse through the M88 schema (`mode:
 * true`), the placement decision table composes across turns, the
 * per-thread memory survives thread switches, and the export guard strips
 * the preface while the opted-in export keeps it.
 *
 * Run: node examples/session-modes.mts
 */

import { parseSkillV2 } from '../packages/core/src/skills-v2.ts'
import {
  collectSessionModes,
  composeModePrompt,
  DEFAULT_MODE_PLACEMENT,
  forgetThreadMode,
  MODE_PREFACE_CLOSE,
  modePrefaceOpen,
  nextPrefaceOrdinal,
  rememberThreadMode,
  resolveThreadMode,
  stripModePreface,
  threadKeyFromUrl,
  type ModeSkillDoc,
} from '../packages/extension/src/features/session-modes.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. Mode definitions are skills with `mode: true` (M93 scope task 1).
section('1. mode definitions are skills with mode: true')
const ARCHITECT: ModeSkillDoc = {
  raw: [
    '---',
    'name: architect-mode',
    'description: Systems and trade-offs before code.',
    'x-label: Architect',
    'mode: true',
    '---',
    '',
    'You are acting as a software architect for this thread.',
    'Offer 2-3 candidate approaches with trade-offs before any code.',
  ].join('\n'),
}
const REVIEWER: ModeSkillDoc = {
  raw: [
    '---',
    'name: reviewer-mode',
    'description: Rigorous, structured code review.',
    'x-label: Reviewer',
    'mode: true',
    '---',
    '',
    'You are acting as a senior code reviewer for this thread.',
    'Judge correctness and edge cases first, style last.',
  ].join('\n'),
}
const NOT_A_MODE: ModeSkillDoc = {
  raw: '---\nname: plain-skill\ndescription: An ordinary skill.\n---\n\nBody.',
}
const BROKEN: ModeSkillDoc = {
  raw: '---\nname: broken-mode\ndescription: A non-boolean mode.\nmode: yes\n---\n\nBody.',
}

const modes = collectSessionModes([ARCHITECT, REVIEWER, NOT_A_MODE, BROKEN])
console.log('modes:', modes.map((m) => m.id + ' (' + m.label + ')').join(', '))
if (modes.length !== 2) throw new Error('expected the two mode skills only')

const parsed = parseSkillV2(BROKEN.raw)
if (parsed.ok) throw new Error('expected the broken doc to fail closed')
console.log('broken doc violation:', parsed.violations.find((v) => v.field === 'mode')?.code)

// ---------------------------------------------------------------------------
// 2. The placement strategy — "Mode applied consistently across turns".
section('2. the placement decision table')
const mode = modes[0]!
const draft = 'Ship the login page.'
for (const placement of ['first-message', 'every-message'] as const) {
  for (const ordinal of [0, 1]) {
    const composed = composeModePrompt(mode, placement, ordinal, draft)
    console.log(
      placement.padEnd(14),
      'turn ' + ordinal,
      composed.prefixed ? 'PREFACED' : 'as-written'
    )
  }
}
const first = composeModePrompt(mode, 'first-message', 0, draft)
if (!first.text.startsWith(modePrefaceOpen(mode.id)) || !first.text.includes(MODE_PREFACE_CLOSE)) {
  throw new Error('preface markers missing')
}
console.log('\ncomposed first message:\n' + first.text)

// ---------------------------------------------------------------------------
// 3. Mode memory per thread (M93 scope task 4).
section('3. per-thread memory')
let memory: ReturnType<typeof rememberThreadMode> = {}
const threadA = threadKeyFromUrl('https://example.com/chat/abc?hl=en#top')
const threadB = threadKeyFromUrl('https://example.com/chat/def')
if (threadA === null || threadB === null) throw new Error('thread keys failed to parse')
console.log('thread keys:', threadA, '|', threadB)
memory = rememberThreadMode(memory, threadA, mode.id, 'every-message', 1)
memory = rememberThreadMode(memory, threadB, 'reviewer-mode', DEFAULT_MODE_PLACEMENT)
console.log('A:', resolveThreadMode(memory, threadA))
console.log('B:', resolveThreadMode(memory, threadB))
const nextOrdinal = nextPrefaceOrdinal(resolveThreadMode(memory, threadA))
console.log('A next preface ordinal:', nextOrdinal)
memory = forgetThreadMode(memory, threadA)
console.log('A after exit:', resolveThreadMode(memory, threadA))

// ---------------------------------------------------------------------------
// 4. The export guard — "Export option excludes mode text".
section('4. the export guard')
const composed = composeModePrompt(mode, 'every-message', 0, 'Ship the login page.')
console.log('stripped  :', JSON.stringify(stripModePreface(composed.text)))
console.log(
  'untouched :',
  JSON.stringify(stripModePreface('An ordinary prompt [[with brackets]].'))
)
const prefaceOnly = composeModePrompt(mode, 'every-message', 3, '')
console.log(
  'preface-only exports as:',
  JSON.stringify(stripModePreface(prefaceOnly.text)) || '(null)'
)

console.log('\nM93 example done.')
