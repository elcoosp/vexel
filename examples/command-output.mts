/**
 * M78 example — command output to composer: failure-aware attach.
 *
 * Walks the surface M78 introduces (milestones/M78.md) over a synthetic
 * failed `pnpm test` run and a virtual workspace:
 *
 *   planCommandOutputAttach  -> the Fix-this payload: the 400-line run
 *                               trimmed to the error regions with honest
 *                               `[… N lines omitted …]` markers
 *   file:line references     -> workspace-checked snippets (src/divide.ts
 *                               resolves; a missing file is listed under
 *                               "Unresolved references", never fabricated;
 *                               /etc/passwd never reaches the reader)
 *   secret scan (M18)        -> the planted AWS key leaves the payload
 *                               redacted; block mode refuses outright
 *   budget meter             -> 900-token budget: the raw run is 5.4k
 *                               tokens, the attach lands within budget
 *                               with every error location verbatim
 *   "Template editable"      -> a user instruction re-composes the
 *                               payload through the same planner
 *   the extension preview    -> planCommandAttachPreview renders the
 *                               meter/summary the drawer shows BEFORE
 *                               anything is attached
 *
 * Run: node examples/command-output.mts
 */
import {
  planCommandOutputAttach,
  COMMAND_OUTPUT_DEFAULT_INSTRUCTION,
} from '../packages/core/src/command-output.ts'
import { estimateTokens } from '../packages/core/src/tokens.ts'

// A virtual workspace — in the extension this seam is the M16/M21
// policy-checked transport; core never touches the filesystem itself.
const FILES: Record<string, string> = {
  'src/divide.ts': [
    ...Array.from({ length: 26 }, (_, i) => '// module preamble ' + String(i + 1)),
    'export function divide(a: number, b: number): number {',
    '  if (b === 0) throw new Error("divide by zero")',
    '  return a / b',
    '}',
  ].join('\n'),
  'src/app.ts': Array.from(
    { length: 40 },
    (_, i) => 'export const app' + String(i) + ' = ' + String(i)
  ).join('\n'),
}

const readFile = (relPath: string): string | null => FILES[relPath] ?? null

const lines: string[] = []
for (let i = 1; i <= 400; i++) {
  if (i === 30) lines.push('ERROR src/divide.ts:30: cannot divide by zero')
  else if (i === 110) lines.push('AssertionError: expected 2, got Infinity at src/app.ts:110')
  else if (i === 180) lines.push('FAIL tests/divide.test.ts > zero case')
  else if (i === 240)
    lines.push('ERROR env AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE leaked into the log')
  else if (i === 260) lines.push('see also missing/ghost-file.ts:5')
  else lines.push('ok ' + String(i) + ' - diagnostic output line for the demo run')
}
const stdout = lines.join('\n') + '\n'

const show = (label: string, value: unknown): void => {
  console.log(label, JSON.stringify(value))
}

// 1 — the compose: trimmed output, snippets, redaction, budget meter.
const decision = planCommandOutputAttach({
  name: 'test',
  status: 'ok',
  exitCode: 1,
  stdout,
  budgetTokens: 900,
  readFile,
  diffText: [
    '--- a/src/divide.ts',
    '+++ b/src/divide.ts',
    '@@ -27,3 +27,4 @@',
    ' export function divide(a: number, b: number): number {',
    '+  if (!Number.isFinite(b)) throw new Error("bad input")',
    '   if (b === 0) throw new Error("divide by zero")',
  ].join('\n'),
})

if (!decision.ok) throw new Error('demo compose refused: ' + decision.reason)
const plan = decision.plan

show('[meter]', {
  raw: estimateTokens(stdout),
  attached: plan.attachTokens,
  budget: plan.budgetTokens,
  withinBudget: plan.withinBudget,
})
show(
  '[error locations kept]',
  plan.errorLocations.map((e) => e.line + ': ' + e.text)
)
show(
  '[snippets]',
  plan.snippets.map((s) => s.relPath + ' lines ' + s.startLine + '–' + s.endLine)
)
show('[unresolved refs]', plan.unresolvedReferences)
show('[secrets]', { redactions: plan.redactions, action: plan.secretAction })
show('[trimmed away]', plan.omitted)

const sections = plan.attached
  .split('\n')
  .filter((l) => l.startsWith('#') || l.startsWith('Fix this'))
console.log('[template sections] ' + sections.join(' | '))

// 2 — block mode refuses the same payload outright (the M18 guarantee).
const blocked = planCommandOutputAttach({
  name: 'test',
  status: 'ok',
  exitCode: 1,
  stdout,
  budgetTokens: 900,
  readFile,
  secretMode: 'block',
})
show('[block mode]', blocked.ok ? 'attached (no findings)' : blocked)

// 3 — "Template editable": the user edits the Instruction section and the
// payload re-composes through the same planner.
const edited = planCommandOutputAttach({
  name: 'test',
  status: 'ok',
  exitCode: 1,
  stdout,
  budgetTokens: 900,
  readFile,
  instruction: 'Patch divide() to guard non-finite input; keep the rest of the module untouched.',
})
if (!edited.ok) throw new Error('demo edit compose refused')
console.log('[default instruction]', COMMAND_OUTPUT_DEFAULT_INSTRUCTION)
console.log(
  '[edited instruction applied]',
  edited.plan.attached.includes('Patch divide() to guard non-finite input')
)

// 4 — the extension preview model: what the drawer renders before the
// attach button is even clickable (meter + honest summary + payload).
console.log('[preview] the drawer mounts this panel after a failed run:')
console.log('  meter      ~' + plan.attachTokens + ' / ' + plan.budgetTokens + ' tokens')
console.log(
  '  summary    ' +
    plan.errorLocations.length +
    ' error locations · ' +
    plan.snippets.length +
    ' snippets · ' +
    plan.redactions +
    ' secrets redacted'
)
console.log('  attach     the exact payload above, one click, no shell')
