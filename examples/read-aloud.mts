/**
 * M132 example — the read-aloud decision layer without a browser.
 *
 * Drives the pure tables the read-aloud card and the synthesis seam share:
 * the code-aware verbalizer over the three modes ("Code blocks can be
 * skipped or summarized." — M132 acceptance criterion 1), the script
 * builder over the M49 block shapes (headings, tables, citations, detached
 * M59 turns — "Works with virtualization." — acceptance criterion 3), the
 * local-first voice pick with the cloud-voice disclosure, the keyboard
 * decision table ("Controls fully keyboard accessible." — acceptance
 * criterion 2) and the speed/pause clamps.
 *
 * A real deployment runs speechSynthesis through the injected
 * ReadAloudEnginePort seam in the content world; this example runs the
 * identical pure path with no engine at all.
 *
 * Run: node examples/read-aloud.mts
 */
import {
  buildSpeechScript,
  pickReadAloudVoice,
  planPauseMs,
  planReadAloudAction,
  planVoiceRate,
  verbalizeCode,
  type ReadAloudVoiceInfo,
  type SpeechSourceTurn,
} from '../packages/extension/src/features/read-aloud.ts'

const CODE = [
  'function planRetry(attempts) {',
  '  if (attempts <= 0) {',
  '    return null',
  '  }',
  '  return attempts * 2',
  '}',
].join('\n')

// 1. The three code-aware modes (AC 1).
console.log('skip    →', verbalizeCode(CODE, 'javascript', 'skip'))
console.log('summary →', verbalizeCode(CODE, 'javascript', 'summary'))
console.log('full    →', verbalizeCode(CODE, 'javascript', 'full').slice(0, 120) + '…')

// 2. The script over the M49 shapes, with a detached turn (AC 3).
const turns: SpeechSourceTurn[] = [
  {
    ordinal: 0,
    detached: false,
    prompt: 'How do I write a retry loop?',
    blocks: [
      { kind: 'text', text: 'Cap the attempts and double the delay.' },
      { kind: 'code', text: CODE, language: 'javascript' },
      { kind: 'heading', text: 'Next steps', level: 2 },
      { kind: 'table', text: 'Mode | Cost\nfast | 2\ncareful | 5' },
      { kind: 'citation', text: 'MDN retry guide', href: 'https://developer.example/guide' },
    ],
  },
  {
    ordinal: 1,
    detached: true,
    prompt: null,
    blocks: [
      { kind: 'text', text: 'Restored from the turn index — speakable, never highlightable.' },
    ],
  },
]
const script = buildSpeechScript(turns, { codeMode: 'summary' })
for (const segment of script) {
  console.log(
    `[${segment.kind}] turn ${segment.turnOrdinal}${segment.detached ? ' (detached)' : ''}:`,
    segment.text.slice(0, 72)
  )
}

// 3. The voice pick (local-first, cloud disclosed).
const voices: readonly ReadAloudVoiceInfo[] = [
  { name: 'Cloud Sarah', lang: 'en-US', localService: false },
  { name: 'Local Daniel', lang: 'en-GB', localService: true },
  { name: 'Local Amelia', lang: 'en-US', localService: true },
]
console.log(
  'pick en-US      →',
  pickReadAloudVoice(voices, { lang: 'en-US', localVoicesOnly: false })?.name
)
console.log(
  'pick local-only →',
  pickReadAloudVoice(voices, { lang: 'en-US', localVoicesOnly: true })?.name
)

// 4. The keyboard table (AC 2).
const at = 2
for (const key of [' ', 'ArrowRight', 'Escape', 'x']) {
  console.log(
    `key ${JSON.stringify(key).padEnd(14)} →`,
    JSON.stringify(planReadAloudAction({ script, at, playing: true }, key))
  )
}

// 5. The clamps ("Speed and pause persistence.").
console.log('rate clamp      →', planVoiceRate(3), planVoiceRate(0.1), planVoiceRate(1.35))
console.log('pause clamp     →', planPauseMs(5000), planPauseMs(400))
