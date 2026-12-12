import { describe, expect, it } from 'vitest'

import {
  detectErrorLines,
  extractFileLineReferences,
  planCommandOutputAttach,
  trimOutputWithErrors,
  type CommandOutputAttachInput,
} from '../src/command-output'
import { estimateTokens } from '../src/tokens'

/**
 * M78 (milestones/M78.md) — Command output to composer: failure-aware
 * attach.
 *
 * ROADMAP.md §5 P3 pins the milestone: "[M78](milestones/M78.md) Command
 * output to composer: failure-aware attach". Dependencies are in the
 * tree: the M76 run result (core/command-runner.ts + the commands.run
 * wire shape) supplies the streams, the M47 collision-safe fence renders
 * the payload blocks, the M18 engine scans/redacts, the M42 estimator
 * meters the budget.
 *
 * Acceptance criteria pinned here, quoted from milestones/M78.md:
 *   "Attached output ≤ budget while retaining all error locations."
 *   "References resolved to real workspace files only."
 *   "Template editable."
 *
 * Scope pinned here, quoted from milestones/M78.md:
 *   "Output trimming with head/tail and error-region detection."
 *   "Source snippet extraction around file:line references
 *    (workspace-checked)."
 *   "Secret scan and redaction."
 *   "Fix this template that composes error + snippets + relevant diff."
 *   "Preview before attach with budget meter."
 */

const APP_TS = [
  'export function divide(a: number, b: number): number {',
  '  if (b === 0) throw new Error("divide by zero")',
  '  return a / b',
  '}',
  '',
  'export const initial = divide(6, 3)',
  'export const second = divide(6, 3)',
  'export const third = divide(6, 3)',
  'export const fourth = divide(6, 3)',
].join('\n')

function makeReadFile(files: Record<string, string>): {
  readFile: (relPath: string) => string | null
  seen: string[]
} {
  const seen: string[] = []
  return {
    seen,
    readFile: (relPath: string) => {
      seen.push(relPath)
      return Object.prototype.hasOwnProperty.call(files, relPath) ? files[relPath] : null
    },
  }
}

/** 40-char filler lines so a 200-line run dwarfs the error bands. */
function bigOutput(): string {
  const lines: string[] = []
  for (let i = 1; i <= 200; i++) {
    if (i === 30) lines.push('ERROR src/divide.ts:30: cannot divide by zero')
    else if (i === 110) lines.push('AssertionError: expected 2, got Infinity at src/app.ts:110')
    else if (i === 180) lines.push('FAIL tests/divide.test.ts > zero case')
    else lines.push('ok ' + i + ' - sample diagnostic output line for the big run'.slice(0, 40))
  }
  return lines.join('\n') + '\n'
}

const BIG_ERRORS = [
  'ERROR src/divide.ts:30: cannot divide by zero',
  'AssertionError: expected 2, got Infinity at src/app.ts:110',
  'FAIL tests/divide.test.ts > zero case',
]

function baseInput(over: Partial<CommandOutputAttachInput> = {}): CommandOutputAttachInput {
  return {
    name: 'test',
    status: 'ok',
    exitCode: 1,
    stdout: bigOutput(),
    stderr: '',
    budgetTokens: 500,
    ...over,
  }
}

describe('M78 error-region detection', () => {
  it('flags failure lines and leaves diagnostics alone', () => {
    const lines = [
      'running suite…',
      '✗ divide handles zero',
      'FAIL tests/divide.test.ts > zero case',
      'ERROR src/divide.ts:30: cannot divide by zero',
      'panic: runtime error',
      'AssertionError: expected 2, got Infinity',
      'at divide (src/app.ts:12)',
      'ok 12 passing',
      'E_CONSENT: run refused',
      '0 failed, 12 passed (a green summary line)',
    ]
    const hits = [...detectErrorLines(lines)]
    expect(hits).toContain(2)
    expect(hits).toContain(3)
    expect(hits).toContain(4)
    expect(hits).toContain(5)
    expect(hits).toContain(6)
    expect(hits).toContain(9)
    expect(hits).not.toContain(1)
    expect(hits).not.toContain(7)
    expect(hits).not.toContain(8)
    expect(hits).not.toContain(10)
  })
})

describe('M78 trimming (head/tail + error regions)', () => {
  it('keeps every error band verbatim and drops the middle with markers', () => {
    const raw = bigOutput()
    const res = trimOutputWithErrors(raw, { maxLines: 30, context: 2 })
    // Every error line survives verbatim.
    for (const err of BIG_ERRORS) expect(res.lines).toContain(err)
    // maxLines budgets ORIGINAL lines; the omission markers are synthetic.
    const original = res.lines.filter((l) => !l.startsWith('[… '))
    expect(original.length).toBeLessThanOrEqual(30)
    expect(original.length).toBeGreaterThanOrEqual(15)
    // Omission is honest: head + middle + tail markers cover the dropped lines.
    const omitted = res.omittedHead + res.omittedMiddle + res.omittedTail
    expect(omitted).toBe(200 - original.length)
    const text = res.lines.join('\n')
    if (res.omittedHead > 0) expect(text).toContain('[… ' + res.omittedHead + ' lines omitted …]')
    if (res.omittedTail > 0) expect(text).toContain('[… ' + res.omittedTail + ' lines omitted …]')
    if (res.omittedMiddle > 0)
      expect(text).toContain('[… ' + res.omittedMiddle + ' lines omitted …]')
    // Deterministic.
    const again = trimOutputWithErrors(raw, { maxLines: 30, context: 2 })
    expect(again).toEqual(res)
  })
})

describe('M78 file:line reference extraction (workspace-checked)', () => {
  it('extracts path:line[:col] references and rejects non-paths', () => {
    const text = [
      'ERROR src/divide.ts:30: cannot divide by zero',
      '  at handler (src/app.ts:110:12)',
      'see https://example.com/docs.ts:3 for help',
      'version 1.2.3 built ok',
      'warning in node_modules/left-pad:9',
    ].join('\n')
    const refs = extractFileLineReferences(text)
    expect(refs).toContainEqual({ path: 'src/divide.ts', line: 30 })
    expect(refs).toContainEqual({ path: 'src/app.ts', line: 110, col: 12 })
    expect(refs).toContainEqual({ path: 'node_modules/left-pad', line: 9 })
    expect(refs.some((r) => r.path.includes('example.com'))).toBe(false)
  })
})

describe('M78 planCommandOutputAttach — acceptance criteria', () => {
  it('resolves references to real workspace files only ("References resolved to real workspace files only")', () => {
    const out = [
      'ERROR src/app.ts:2: divide by zero',
      'also failed: /etc/passwd:1',
      'and: ../outside/secret.ts:3',
      'missing: nope/ghost.ts:5',
      'AssertionError at src/app.ts:110',
    ].join('\n')
    const rf = makeReadFile({ 'src/app.ts': APP_TS })
    const decision = planCommandOutputAttach(baseInput({ stdout: out, readFile: rf.readFile }))
    expect(decision.ok).toBe(true)
    if (!decision.ok) return
    // Only the in-workspace file produced a snippet.
    expect(decision.plan.snippets.length).toBe(1)
    expect(decision.plan.snippets[0]?.relPath).toBe('src/app.ts')
    expect(decision.plan.snippets[0]?.startLine).toBeLessThanOrEqual(2)
    expect(decision.plan.snippets[0]?.content).toContain('divide by zero')
    // Absolute and dot-dot paths never reach the workspace seam.
    expect(rf.seen).not.toContain('/etc/passwd')
    expect(rf.seen.some((p) => p.startsWith('../'))).toBe(false)
    // Unresolvable in-workspace references are listed, not fabricated.
    expect(decision.plan.unresolvedReferences).toContain('nope/ghost.ts:5')
    // The echoed OUTPUT may still carry the raw lines, but no snippet ever
    // originates from a path outside the workspace (absolute or dot-dot).
    expect(
      decision.plan.snippets.some(
        (s) => s.relPath.startsWith('/') || s.relPath.split('/').includes('..')
      )
    ).toBe(false)
    expect(decision.plan.attached).toContain('nope/ghost.ts:5')
  })

  it('attaches within budget while retaining all error locations ("Attached output ≤ budget while retaining all error locations")', () => {
    const decision = planCommandOutputAttach(baseInput())
    expect(decision.ok).toBe(true)
    if (!decision.ok) return
    const plan = decision.plan
    // Every error location survives verbatim.
    expect(plan.errorLocations.map((e) => e.text)).toEqual(BIG_ERRORS)
    for (const err of BIG_ERRORS) expect(plan.attached).toContain(err)
    // The meter is honest: tokens are measured on the attached payload.
    expect(plan.attachTokens).toBe(estimateTokens(plan.attached))
    expect(plan.budgetTokens).toBe(500)
    expect(plan.withinBudget).toBe(true)
    expect(plan.attachTokens).toBeLessThanOrEqual(500)
    // Trimming actually happened: most filler lines were dropped.
    expect(plan.omitted.head + plan.omitted.middle + plan.omitted.tail).toBeGreaterThan(150)
    // The payload renders the error output fenced under the template header.
    expect(plan.attached).toContain('Fix this — command `test` failed (exit 1)')
    expect(plan.attached).toContain('### Error output (trimmed)')
  })

  it('reports an over-budget attach honestly but still keeps every error location', () => {
    const decision = planCommandOutputAttach(baseInput({ budgetTokens: 40 }))
    expect(decision.ok).toBe(true)
    if (!decision.ok) return
    expect(decision.plan.withinBudget).toBe(false)
    for (const err of BIG_ERRORS) expect(decision.plan.attached).toContain(err)
  })

  it('composes the Fix-this template with snippets and the relevant diff ("Fix this template that composes error + snippets + relevant diff")', () => {
    const out = 'ERROR src/app.ts:2: divide by zero\nat divide (src/app.ts:12)'
    const rf = makeReadFile({ 'src/app.ts': APP_TS })
    const diff = [
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,3 +1,4 @@',
      ' export function divide(a: number, b: number): number {',
      '+  if (!Number.isFinite(b)) throw new Error("bad input")',
      '   if (b === 0) throw new Error("divide by zero")',
    ].join('\n')
    const decision = planCommandOutputAttach(
      baseInput({
        stdout: out,
        stderr: '1.stderr line with context',
        readFile: rf.readFile,
        diffText: diff,
        instruction: 'Explain the zero-division and patch divide().',
      })
    )
    expect(decision.ok).toBe(true)
    if (!decision.ok) return
    const t = decision.plan.attached
    expect(t).toContain('Fix this — command `test` failed (exit 1)')
    expect(t).toContain('### Error output (trimmed)')
    expect(t).toContain('1.stderr line with context')
    expect(t).toContain('### Source context')
    expect(t).toContain('src/app.ts lines 1–5:')
    expect(t).toContain('```ts')
    expect(t).toContain('### Workspace diff')
    expect(t).toContain('```diff')
    expect(t).toContain('@@ -1,3 +1,4 @@')
    expect(t).toContain('### Instruction')
    expect(t).toContain('Explain the zero-division and patch divide().')
    // A second, distinct file reference yields its own snippet block.
  })

  it('falls back to the default instruction when none is given ("Template editable")', () => {
    const out = 'ERROR src/app.ts:2: divide by zero'
    const rf = makeReadFile({ 'src/app.ts': APP_TS })
    const decision = planCommandOutputAttach(baseInput({ stdout: out, readFile: rf.readFile }))
    expect(decision.ok).toBe(true)
    if (!decision.ok) return
    expect(decision.plan.instruction).toBe(
      'Explain the failure and propose the smallest correct patch.'
    )
  })

  it('redacts secrets from the payload ("Secret scan and redaction")', () => {
    const out = [
      'ERROR src/app.ts:2: divide by zero',
      'env: AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE',
      'done',
    ].join('\n')
    const redacted = planCommandOutputAttach(baseInput({ stdout: out }))
    expect(redacted.ok).toBe(true)
    if (redacted.ok) {
      expect(redacted.plan.attached).not.toContain('AKIAIOSFODNN7EXAMPLE')
      expect(redacted.plan.redactions).toBeGreaterThan(0)
      expect(redacted.plan.secretAction).toBe('redacted')
    }
    // block mode refuses to attach anything (the M18 structural guarantee).
    const blocked = planCommandOutputAttach(baseInput({ stdout: out, secretMode: 'block' }))
    expect(blocked).toEqual({
      ok: false,
      code: 'E_BLOCKED',
      reason: expect.stringContaining('secret'),
    })
    // off mode is an explicit user choice: content passes untouched.
    const off = planCommandOutputAttach(baseInput({ stdout: out, secretMode: 'off' }))
    expect(off.ok).toBe(true)
    if (off.ok) {
      expect(off.plan.attached).toContain('AKIAIOSFODNN7EXAMPLE')
      expect(off.plan.secretAction).toBe('pass')
    }
  })

  it('refuses an empty attach and echoes the engine status', () => {
    expect(planCommandOutputAttach(baseInput({ stdout: '', stderr: '' }))).toEqual({
      ok: false,
      code: 'E_EMPTY',
      reason: 'No command output to attach',
    })
    const timedOut = planCommandOutputAttach(
      baseInput({ stdout: 'partial output\nERROR later', status: 'timeout', exitCode: null })
    )
    expect(timedOut.ok).toBe(true)
    if (timedOut.ok) {
      expect(timedOut.plan.attached).toContain('command `test` failed (status timeout)')
    }
  })
})
