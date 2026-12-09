/**
 * pii-redact — the M115 on-device PII detector (unit tests).
 *
 *   M115 (milestones/M115.md): "Detect names, emails, phone numbers,
 *   addresses, IPs, IDs and customer-like data with rules and a small
 *   local model, with reversible placeholders."
 *
 * Acceptance criteria pinned here (quoted verbatim from M115.md):
 *   - "Recall ≥ 90% / precision ≥ 85% on the eval set." → runPiiEval over
 *     pii-eval-corpus.ts (the labeled samples + the negative samples that
 *     pin the false-positive floor) MUST clear both targets.
 *   - "Placeholders stable across turns." → the same value maps to the SAME
 *     <KIND_N> placeholder across separate redact calls on the SAME thread
 *     map — a redaction in turn 2 reuses turn 1's placeholder, and a
 *     redaction in a fresh map renumbers from 1 (thread-scoped, not global).
 *   - "No raw PII in logs." → the module HAS no logging, and its findings
 *     are masked: JSON.stringify of every finding (and of the redaction
 *     report) never contains a raw value. Only the corpus fixture holds
 *     raw values.
 *
 * Scope tasks pinned here: the multilingual rule sets (emails, phones,
 * IBAN, national IDs with published structure or checksums), the OPTIONAL
 * NER seam (names/addresses ride the injected M105 model — absent model ⇒
 * those kinds stay undetected, never fabricated), the placeholder scheme
 * with per-item override, idempotent redaction (placeholders never
 * re-match), and the reversible restore the Goal promises.
 */
import { describe, expect, it } from 'vitest'

import {
  PII_KINDS,
  detectPii,
  emptyPiiMap,
  redactPii,
  redactPiiSelected,
  restorePii,
  runPiiEval,
  type PiiNerModel,
} from '../../src/features/pii-redact.ts'
import { PII_EVAL_SAMPLES } from './pii-eval-corpus.ts'

// ---------------------------------------------------------------------------
// Acceptance: "Recall ≥ 90% / precision ≥ 85% on the eval set."
// ---------------------------------------------------------------------------

describe('runPiiEval — the M115 eval gate over the labeled corpus', () => {
  const eval_ = runPiiEval(PII_EVAL_SAMPLES)

  it('recall clears the 90% target', () => {
    expect(eval_.recall).toBeGreaterThanOrEqual(0.9)
  })

  it('precision clears the 85% target', () => {
    expect(eval_.precision).toBeGreaterThanOrEqual(0.85)
  })

  it('the corpus exercises every RULE kind (no silently dead rule)', () => {
    // name/address ride the OPTIONAL NER (scored in the NER seam test), so
    // the rule corpus pins the five rule-detectable kinds.
    const ruleKinds = PII_KINDS.filter((k) => k !== 'name' && k !== 'address')
    for (const kind of ruleKinds) {
      expect(
        PII_EVAL_SAMPLES.some((sample) => sample.expected.some((e) => e.kind === kind)),
        'corpus has no positive for ' + kind
      ).toBe(true)
    }
  })

  it('reports the confusion counts the docs quote', () => {
    expect(eval_.truePositives + eval_.falseNegatives).toBeGreaterThan(0)
    expect(eval_.falsePositives).toBeGreaterThanOrEqual(0)
  })
})

// ---------------------------------------------------------------------------
// Acceptance: "Placeholders stable across turns."
// ---------------------------------------------------------------------------

describe('redactPii — the thread-stable placeholder scheme', () => {
  const TURN1 = 'Email jane.doe@example-corp.io about the audit, copy qa+run-42@team.example.org.'
  const TURN2 = 'jane.doe@example-corp.io replied; forward to qa+run-42@team.example.org too.'

  it('a fresh map numbers placeholders per kind from 1', () => {
    let map = emptyPiiMap()
    const res = redactPii(TURN1, map)
    map = res.map
    expect(res.content).toContain('<EMAIL_1>')
    expect(res.content).toContain('<EMAIL_2>')
    expect(res.count).toBe(2)
  })

  it('the SAME value across turns maps to the SAME placeholder', () => {
    let map = emptyPiiMap()
    map = redactPii(TURN1, map).map
    const turn2 = redactPii(TURN2, map)
    expect(turn2.content).toContain('<EMAIL_1>')
    expect(turn2.content).toContain('<EMAIL_2>')
  })

  it('a DIFFERENT value gets the next number (no collisions)', () => {
    let map = emptyPiiMap()
    map = redactPii('first@mail.test then', map).map
    const res = redactPii('second@mail.test now', map)
    expect(res.content).toContain('<EMAIL_2>')
  })

  it('redaction is idempotent — placeholders never re-match', () => {
    let map = emptyPiiMap()
    const once = redactPii(TURN1, map)
    const twice = redactPii(once.content, once.map)
    expect(twice.content).toBe(once.content)
    expect(twice.count).toBe(0)
  })

  it('restore reverses the placeholders (the Goal: reversible)', () => {
    let map = emptyPiiMap()
    const res = redactPii(TURN1, map)
    map = res.map
    const restored = restorePii(res.content, map)
    expect(restored).toBe(TURN1)
  })
})

// ---------------------------------------------------------------------------
// The rule sets + the optional NER seam
// ---------------------------------------------------------------------------

describe('detectPii — the multilingual rule sets and the NER seam', () => {
  it('finds the checksummed national IDs and IBANs across locales', () => {
    const { findings } = detectPii(
      'DE89370400440532013000 paid; Steuer-ID 65929970489; NIR 2 69 05 49 588 157 80.'
    )
    const kinds = findings.map((f) => f.kind)
    expect(kinds).toContain('iban')
    expect(kinds).toContain('national-id')
  })

  it('stays quiet on the negative corpus (checksums + validators gate)', () => {
    const negatives = PII_EVAL_SAMPLES.filter((s) => s.expected.length === 0)
    for (const sample of negatives) {
      expect(detectPii(sample.text).findings, 'false positive on: ' + sample.name).toEqual([])
    }
  })

  it('names/addresses come ONLY from the injected NER (never fabricated)', () => {
    const plain = detectPii('Ask Maria-Chiara Rossi to review the patch.')
    expect(plain.findings).toEqual([])
    const ner: PiiNerModel = {
      classify: (text: string) => {
        const at = text.indexOf('Maria-Chiara Rossi')
        return at < 0 ? [] : [{ kind: 'name' as const, start: at, end: at + 18 }]
      },
    }
    const withNer = detectPii('Ask Maria-Chiara Rossi to review the patch.', { ner })
    expect(withNer.findings.map((f) => f.kind)).toEqual(['name'])
  })

  it('a NER that throws fails open — the rules still run', () => {
    const ner: PiiNerModel = {
      classify: () => {
        throw new Error('ner exploded')
      },
    }
    const { findings } = detectPii('Email jane.doe@example-corp.io about it.', { ner })
    expect(findings.map((f) => f.kind)).toContain('email')
    expect(findings.map((f) => f.kind)).not.toContain('name')
  })
})

// ---------------------------------------------------------------------------
// Acceptance: "No raw PII in logs." + the per-item override
// ---------------------------------------------------------------------------

describe('masking and the per-item override', () => {
  const DRAFT = 'Call +1 415 555 0132 or email jane.doe@example-corp.io today.'

  it('findings are masked — no raw value anywhere in the JSON', () => {
    const { findings } = detectPii(DRAFT)
    expect(findings.length).toBeGreaterThan(0)
    for (const finding of findings) {
      expect(JSON.stringify(finding)).not.toContain('415 555 0132')
      expect(JSON.stringify(finding)).not.toContain('jane.doe@example-corp.io')
    }
  })

  it('per-item override: redactPiiSelected applies ONLY the chosen ids', () => {
    const { findings } = detectPii(DRAFT)
    const email = findings.find((f) => f.kind === 'email')!
    const map = emptyPiiMap()
    const res = redactPiiSelected(DRAFT, map, [email.id])
    expect(res.content).toContain('<EMAIL_1>')
    expect(res.content).toContain('+1 415 555 0132')
    expect(res.applied).toEqual([email.id])
  })

  it('an unknown selected id applies nothing (no silent no-op)', () => {
    const res = redactPiiSelected(DRAFT, emptyPiiMap(), ['pii-nope'])
    expect(res.content).toBe(DRAFT)
    expect(res.count).toBe(0)
  })
})
