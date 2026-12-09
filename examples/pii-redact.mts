/**
 * M115 example — on-device PII detection and redaction without a browser.
 *
 * Drives the pure tables the prompt-lint card and the M114 `pii` rule
 * share: the multilingual rule sets (emails, phones, checksummed IBANs,
 * IPs, national IDs with published structure or checksums), the optional
 * NER seam (names/addresses come ONLY from the injected model — absent
 * model ⇒ no fabricated findings), the thread-stable placeholder scheme
 * ("Placeholders stable across turns." — the same value maps to the same
 * <KIND_N> across turns), the per-item override, the reversible restore
 * (the Goal: "with reversible placeholders"), idempotent re-redaction,
 * and the eval harness over the labeled corpus ("Recall ≥ 90% /
 * precision ≥ 85% on the eval set.").
 *
 * "No raw PII in logs.": the module never logs and the findings are
 * masked — this example prints only masked previews, never raw values.
 *
 * Run: node examples/pii-redact.mts
 */
import {
  detectPii,
  emptyPiiMap,
  redactPii,
  redactPiiSelected,
  restorePii,
  runPiiEval,
  type PiiNerModel,
  type PiiEvalSample,
} from '../packages/extension/src/features/pii-redact.ts'
import { PII_EVAL_SAMPLES } from '../packages/extension/test/unit/pii-eval-corpus.ts'

// A tiny demo corpus slice (labeled, text-form values — the same shape the
// real corpus uses).
const DEMO_SAMPLES: readonly PiiEvalSample[] = [
  {
    name: 'mixed paste',
    text: 'Email jane.doe@example-corp.io; IBAN DE89370400440532013000; from 203.0.113.42.',
    expected: [
      { kind: 'email', value: 'jane.doe@example-corp.io' },
      { kind: 'iban', value: 'DE89370400440532013000' },
      { kind: 'ip', value: '203.0.113.42' },
    ],
  },
  {
    name: 'negatives stay quiet',
    text: 'Upgrade to v1.2.3 (build 2024.05.01); the sha256 is 9f86d0818. Nothing personal here.',
    expected: [],
  },
]

// 1. Detection: masked findings, never raw values.
const TURN1 = 'Email jane.doe@example-corp.io about the audit; IBAN DE89370400440532013000.'
const detection = detectPii(TURN1)
console.log('findings (masked):')
for (const f of detection.findings) {
  console.log(' ', f.id.padEnd(28), f.kind.padEnd(12), f.where, f.masked)
}

// 2. Thread-stable placeholders across turns.
let map = emptyPiiMap()
const turn1 = redactPii(TURN1, map)
map = turn1.map
console.log('\nturn 1 redacted:', turn1.content)
const TURN2 = 'jane.doe@example-corp.io replied — the IBAN DE89370400440532013000 bounced.'
const turn2 = redactPii(TURN2, map)
map = turn2.map
console.log('turn 2 redacted:', turn2.content)
console.log(
  'placeholders stable across turns:',
  turn2.content.includes('<EMAIL_1>') && turn2.content.includes('<IBAN_1>')
)

// 3. Idempotence + reversible restore.
const again = redactPii(turn1.content, map)
console.log('\nre-redaction count (idempotent):', again.count)
console.log('restore round-trip:', restorePii(turn1.content, map) === TURN1)

// 4. The per-item override: apply only the chosen finding ids.
const selective = redactPiiSelected(TURN1, emptyPiiMap(), [detection.findings[0]!.id])
console.log('\nper-item override (email only):', selective.content)
console.log('applied ids:', selective.applied)

// 5. The optional NER seam: names/addresses only from the injected model.
const ner: PiiNerModel = {
  classify: (text: string) => {
    const at = text.indexOf('Maria-Chiara Rossi')
    return at < 0 ? [] : [{ kind: 'name' as const, start: at, end: at + 18 }]
  },
}
console.log(
  '\nwithout NER:',
  detectPii('Ask Maria-Chiara Rossi to review the patch.').findings.length,
  'findings'
)
console.log(
  'with NER   :',
  detectPii('Ask Maria-Chiara Rossi to review the patch.', { ner }).findings.map((f) => f.kind)
)

// 6. The eval harness over the labeled corpus.
const eval_ = runPiiEval(PII_EVAL_SAMPLES)
console.log(
  '\nfull corpus eval: recall',
  eval_.recall.toFixed(4),
  '/ precision',
  eval_.precision.toFixed(4),
  '(TP ' +
    eval_.truePositives +
    ', FP ' +
    eval_.falsePositives +
    ', FN ' +
    eval_.falseNegatives +
    ')'
)
console.log('demo slice eval:', JSON.stringify(runPiiEval(DEMO_SAMPLES)))
