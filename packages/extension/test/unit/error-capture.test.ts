/**
 * M171 (milestones/M171.md) — the local error capture pure tables (RED first).
 *
 * The roadmap index pins the milestone:
 *   "Local error capture and crash viewer with opt-in sharing"
 * and its goal: "Capture errors locally with a viewer and an explicit,
 * previewed, user-initiated share flow for bug reports."
 *
 * Acceptance criteria pinned here (quoted verbatim from the milestone):
 *   - "Nothing is transmitted automatically." → the capture layer has NO
 *     network primitives at all (the PRIV-04 source guard scans every
 *     `src/features/` module — error-capture.ts included) and the share
 *     flow is an explicit, previewed export the user submits manually.
 *   - "Bundles contain no prompt or file content (canary tests)." → the
 *     sanitizer drops content-shaped context keys, scrubs absolute paths
 *     and caps the stack; the canaries below prove a bundle built from
 *     hostile records can never carry them.
 *   - "Grouping reduces duplicates by ≥ 80%." → the fixture corpus (the
 *     shape of a real session: retry storms, repeated render crashes)
 *     groups to a signature count ≤ 20% of the records.
 */
import { describe, expect, it } from 'vitest'
import {
  buildErrorBundle,
  ERROR_LOG_MAX_RECORDS,
  ERROR_RETENTION_DAYS,
  errorSignature,
  groupErrors,
  groupingReduction,
  planErrorRetention,
  planErrorShare,
  sanitizeErrorRecord,
  type ErrorRecordInput,
  type SanitizedErrorRecord,
} from '../../src/features/error-capture.ts'

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)

// The canary strings — planted into the content-shaped fields the sanitizer
// must never let into a bundle ("Bundles contain no prompt or file content
// (canary tests).").
const PROMPT_CANARY = 'PROMPT-CANARY-never-leak-7f3a'
const FILE_CANARY = 'FILE-CANARY-never-leak-91bd'
const PATH_CANARY = '/home/user/secret-dir/PROJECT-CANARY-44ce/app.ts'

const HOSTILE_INPUTS: readonly ErrorRecordInput[] = [
  {
    name: 'TypeError',
    message: 'render failed at turn 42',
    stack: 'TypeError: render failed\n    at renderTurn (' + PATH_CANARY + ':12:5)\n    at boot',
    scope: 'repair',
    context: {
      prompt: PROMPT_CANARY,
      fileContent: FILE_CANARY,
      answerMarkdown: PROMPT_CANARY,
      turnCount: 42,
    },
  },
]

describe('M171 — sanitizeErrorRecord (the canary discipline)', () => {
  it('scrubs absolute paths out of message and stack', () => {
    const record = sanitizeErrorRecord(HOSTILE_INPUTS[0]!, NOW)
    expect(record.message).not.toContain(PATH_CANARY)
    expect(record.stack).not.toContain(PATH_CANARY)
    expect(record.stack).toContain('[path]')
    expect(record.stack).toContain('renderTurn')
  })

  it('drops content-shaped context keys entirely', () => {
    const record = sanitizeErrorRecord(HOSTILE_INPUTS[0]!, NOW)
    expect(record.context).toBeDefined()
    expect(record.context!.prompt).toBeUndefined()
    expect(record.context!.fileContent).toBeUndefined()
    expect(record.context!.answerMarkdown).toBeUndefined()
    expect(record.context!.turnCount).toBe(42) // scalar context survives
  })

  it('caps the message and the stack length', () => {
    const long: ErrorRecordInput = {
      name: 'RangeError',
      message: 'x'.repeat(5000),
      stack: Array.from({ length: 200 }, (_, i) => '    at f' + i + ' (a.ts:' + i + ':1)').join(
        '\n'
      ),
      scope: 'test',
    }
    const record = sanitizeErrorRecord(long, NOW)
    expect(record.message.length).toBeLessThanOrEqual(2000)
    expect(record.stack.split('\n').length).toBeLessThanOrEqual(10)
  })

  it('keeps the record local-shaped: name, scope, capturedAt', () => {
    const record = sanitizeErrorRecord(HOSTILE_INPUTS[0]!, NOW)
    expect(record.name).toBe('TypeError')
    expect(record.scope).toBe('repair')
    expect(record.capturedAt).toBe(NOW)
  })

  it('is total over hostile input (never throws)', () => {
    const garbage = { name: null, message: 42, stack: {}, scope: undefined } as unknown
    expect(() => sanitizeErrorRecord(garbage as ErrorRecordInput, NOW)).not.toThrow()
    const record = sanitizeErrorRecord(garbage as ErrorRecordInput, NOW)
    expect(typeof record.message).toBe('string')
  })
})

// ---------------------------------------------------------------------------
// Grouping — acceptance 3: "Grouping reduces duplicates by ≥ 80%."
// ---------------------------------------------------------------------------

/** A session-shaped corpus: 120 records over 12 distinct failure modes. */
function sessionCorpus(): SanitizedErrorRecord[] {
  const signatures: Array<[string, string, string]> = [
    ['TypeError', 'render failed at turn N', 'renderTurn'],
    ['TypeError', 'Cannot read properties of undefined (reading N)', 'readBlock'],
    ['RangeError', 'Maximum call stack size exceeded', 'walkTree'],
    ['SyntaxError', 'Unexpected token N in JSON', 'parseReply'],
    ['ReferenceError', 'bridge is not defined', 'boot'],
    ['Error', 'fs.write refused: path outside the workspace', 'writePlan'],
    ['Error', 'bridge connection lost (ECONNREFUSED)', 'rpc'],
    ['AbortError', 'The operation was aborted', 'deadline'],
    ['Error', 'settings patch rejected by the validator', 'settings'],
    ['TypeError', 'adapter.detect is not a function', 'registry'],
    ['Error', 'skill verdict: quarantined', 'skills'],
    ['Error', 'repair rescan budget exhausted (max 3)', 'repair'],
  ]
  const records: SanitizedErrorRecord[] = []
  for (let i = 0; i < 120; i++) {
    const [name, template, fn] = signatures[i % signatures.length]!
    const message = template.replace(/N/g, String(i % 7)) // dynamic details vary
    records.push(
      sanitizeErrorRecord(
        {
          name,
          message,
          stack: name + ': ' + message + '\n    at ' + fn + ' (src/feature.ts:' + (i % 9) + ':1)',
          scope: 'corpus',
        },
        NOW + i
      )
    )
  }
  return records
}

describe('M171 — grouping (acceptance: duplicates reduced ≥ 80%)', () => {
  it('groups the session corpus to ≤ 20% of the records', () => {
    const records = sessionCorpus()
    const groups = groupErrors(records)
    const reduction = groupingReduction(records.length, groups.length)
    expect(groups.length).toBeLessThanOrEqual(12)
    expect(reduction).toBeGreaterThanOrEqual(0.8)
  })

  it('counts and bounds every group; the sample is a member', () => {
    const records = sessionCorpus()
    const groups = groupErrors(records)
    const totalCounted = groups.reduce((sum, g) => sum + g.count, 0)
    expect(totalCounted).toBe(records.length)
    for (const group of groups) {
      expect(group.count).toBeGreaterThan(0)
      expect(group.firstAt).toBeLessThanOrEqual(group.lastAt)
      expect(group.sample).toBeDefined()
    }
    expect(groups[0]!.count).toBeGreaterThanOrEqual(groups[groups.length - 1]!.count) // sorted
  })

  it('the signature is stable across dynamic message details', () => {
    const a = errorSignature(
      sanitizeErrorRecord(
        {
          name: 'TypeError',
          message: 'turn 41 failed',
          stack: 'at renderTurn (a.ts:3:1)',
          scope: 's',
        },
        NOW
      )
    )
    const b = errorSignature(
      sanitizeErrorRecord(
        {
          name: 'TypeError',
          message: 'turn 9999 failed',
          stack: 'at renderTurn (a.ts:8:1)',
          scope: 's',
        },
        NOW
      )
    )
    expect(a).toBe(b)
  })
})

// ---------------------------------------------------------------------------
// Retention + the share gate
// ---------------------------------------------------------------------------

describe('M171 — retention and the explicit share gate', () => {
  it('drops records past the TTL and caps at the store limit (newest kept)', () => {
    const records: SanitizedErrorRecord[] = Array.from(
      { length: ERROR_LOG_MAX_RECORDS + 50 },
      (_, i) =>
        sanitizeErrorRecord(
          { name: 'Error', message: 'e' + i, scope: 's' },
          NOW - (ERROR_LOG_MAX_RECORDS + 50 - i) * 1000
        )
    )
    const old = sanitizeErrorRecord(
      { name: 'Error', message: 'ancient', scope: 's' },
      NOW - (ERROR_RETENTION_DAYS + 10) * 86_400_000
    )
    records.push(old)
    const kept = planErrorRetention(records, { now: NOW })
    expect(kept.length).toBe(ERROR_LOG_MAX_RECORDS)
    expect(kept.some((r) => r.message === 'ancient')).toBe(false)
    expect(kept[kept.length - 1]!.capturedAt).toBe(NOW - 1000) // newest kept
  })

  it('the share action requires the explicit confirm (nothing automatic)', () => {
    expect(planErrorShare({ confirmed: false })).toEqual({ ok: false, reason: 'confirm-required' })
    expect(planErrorShare({ confirmed: true })).toMatchObject({ ok: true })
  })
})

// ---------------------------------------------------------------------------
// The bundle (acceptance 2: canaries never survive)
// ---------------------------------------------------------------------------

describe('M171 — buildErrorBundle (the reviewed share artifact)', () => {
  it('carries the environment block and the grouped, sanitized records', () => {
    const records = sessionCorpus()
    const groups = groupErrors(records)
    const bundle = buildErrorBundle(groups, {
      extensionVersion: '0.4.0',
      userAgent: 'Mozilla/5.0 fixture',
      platform: 'Linux x86_64',
      locale: 'en',
      generatedAt: NOW,
    })
    expect(bundle).toContain('# Vexel error report')
    expect(bundle).toContain('vexel-extension: 0.4.0')
    expect(bundle).toContain('userAgent: Mozilla/5.0 fixture')
    for (const group of groups.slice(0, 3)) {
      expect(bundle).toContain(group.signature.split('|')[0]!)
      expect(bundle).toContain('× ' + String(group.count))
    }
  })

  it('the canaries never survive the bundle', () => {
    const hostile = HOSTILE_INPUTS.map((input) => sanitizeErrorRecord(input, NOW))
    const groups = groupErrors(hostile)
    const bundle = buildErrorBundle(groups, {
      extensionVersion: '0.4.0',
      userAgent: 'fixture',
      platform: 'fixture',
      locale: 'en',
      generatedAt: NOW,
    })
    expect(bundle).not.toContain(PROMPT_CANARY)
    expect(bundle).not.toContain(FILE_CANARY)
    expect(bundle).not.toContain(PATH_CANARY)
    expect(bundle).toContain('[path]')
  })

  it('an empty store builds the honest empty bundle', () => {
    const bundle = buildErrorBundle([], {
      extensionVersion: '0.4.0',
      userAgent: 'fixture',
      platform: 'fixture',
      locale: 'en',
      generatedAt: NOW,
    })
    expect(bundle).toContain('No errors captured')
  })
})
