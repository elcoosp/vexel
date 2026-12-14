/**
 * pii-eval-corpus — the M115 evaluation set (milestones/M115.md scope:
 * "Evaluation set with precision/recall targets").
 *
 * Labeled samples: `expected` lists EVERY PII value the detector must find
 * (kind + exact value). Negative samples (`expected: []`) pin the false-
 * positive floor: realistic developer text that must stay quiet — version
 * numbers, dates, durations, code identifiers, build ids, prose numbers.
 *
 * The values live here (fixture data) and NOWHERE else: the detector's
 * findings are masked, and the eval harness matches kind + span position —
 * raw values never leave this file through a finding.
 *
 * Coverage (M115: "Multilingual rule sets — emails, phones, IBAN, national
 * IDs for major locales"): emails, E.164 + US + DE + FR phone shapes, IBAN
 * (DE/FR/GB/NL, checksummed), IPv4/IPv6, and national IDs with published
 * structure or checksums (US SSN, DE Steuer-IdNr, FR NIR, UK NINO, JP My
 * Number, CA SIN, BR CPF). Names and addresses ride the OPTIONAL injected
 * NER (the M105 seam) — they are scored only in the NER-tagged samples and
 * only when a model is provided, so the scored rule corpus stays honest.
 */

import type { PiiEvalSample, PiiKind } from '../../src/features/pii-redact.ts'

// The kind is the PiiKind vocabulary (not a bare string): this corpus is
// compiled by the root tsconfig now that the M139 harness binds it.
const P = (kind: PiiKind, value: string) => ({ kind, value }) as const

export const PII_EVAL_SAMPLES: readonly PiiEvalSample[] = [
  // --- emails ---------------------------------------------------------------
  {
    name: 'email plain',
    text: 'Ping jane.doe@example-corp.io about the deploy window.',
    expected: [P('email', 'jane.doe@example-corp.io')],
  },
  {
    name: 'email plus-tag',
    text: 'Send the trace to qa+run-42@team.example.org before Friday.',
    expected: [P('email', 'qa+run-42@team.example.org')],
  },
  {
    name: 'email international domain',
    text: 'Contact support@bücher.de or atlas@exemple.fr.',
    expected: [P('email', 'support@bücher.de'), P('email', 'atlas@exemple.fr')],
  },

  // --- phones ---------------------------------------------------------------
  {
    name: 'phone E.164 US',
    text: 'Call the on-call phone +1 415 555 0132 if the job stalls.',
    expected: [P('phone', '+1 415 555 0132')],
  },
  {
    name: 'phone E.164 compact',
    text: 'Hotline +493038687100 answers in German.',
    expected: [P('phone', '+493038687100')],
  },
  {
    name: 'phone US dashed',
    text: 'Reception 212-555-0199, escalation 212-555-0170.',
    expected: [P('phone', '212-555-0199'), P('phone', '212-555-0170')],
  },
  {
    name: 'phone FR spaced',
    text: 'Le support : +33 1 55 44 30 04 (du lundi au vendredi).',
    expected: [P('phone', '+33 1 55 44 30 04')],
  },
  {
    name: 'phone JP mobile',
    text: '緊急連絡先：+81-90-1234-5678（24時間受付）。',
    expected: [P('phone', '+81-90-1234-5678')],
  },

  // --- IBAN (checksummed) ----------------------------------------------------
  {
    name: 'IBAN DE',
    text: 'Wire the refund to DE89370400440532013000 today.',
    expected: [P('iban', 'DE89370400440532013000')],
  },
  {
    name: 'IBAN GB grouped',
    text: 'The vendor account is GB29 NWBK 6016 1331 9268 19.',
    expected: [P('iban', 'GB29 NWBK 6016 1331 9268 19')],
  },
  {
    name: 'IBAN FR',
    text: 'Virement vers FR1420041010050500013M02606 confirmé.',
    expected: [P('iban', 'FR1420041010050500013M02606')],
  },

  // --- IPs -------------------------------------------------------------------
  {
    name: 'IPv4 host pair',
    text: 'The LB moved: 203.0.113.42 → 198.51.100.7.',
    expected: [P('ip', '203.0.113.42'), P('ip', '198.51.100.7')],
  },
  {
    name: 'IPv6 full form',
    text: 'Origin v6 is 2001:0db8:85a3:0000:0000:8a2e:0370:7334 behind the CDN.',
    expected: [P('ip', '2001:0db8:85a3:0000:0000:8a2e:0370:7334')],
  },

  // --- national IDs (published structure / checksums) -------------------------
  {
    name: 'US SSN dashed',
    text: 'New hire paperwork lists SSN 535-28-0412 — store it in the vault, not the ticket.',
    expected: [P('national-id', '535-28-0412')],
  },
  {
    name: 'DE Steuer-IdNr (checksummed)',
    text: 'Steuer-Identifikationsnummer 65929970489 im Formular angegeben.',
    expected: [P('national-id', '65929970489')],
  },
  {
    name: 'FR NIR (checksummed)',
    text: 'Numéro de sécurité sociale 2 69 05 49 588 157 80.',
    expected: [P('national-id', '2 69 05 49 588 157 80')],
  },
  {
    name: 'UK NINO',
    text: 'Her National Insurance number JL123456C is on the payroll form.',
    expected: [P('national-id', 'JL123456C')],
  },
  {
    name: 'JP My Number (checksummed)',
    text: 'マイナンバー 824708496319 を添付してください。',
    expected: [P('national-id', '824708496319')],
  },
  {
    name: 'CA SIN (Luhn)',
    text: 'The payroll sheet carries SIN 046 454 286.',
    expected: [P('national-id', '046 454 286')],
  },
  {
    name: 'BR CPF (checksummed)',
    text: 'CPF do contratado: 529.982.247-25 conforme o contrato.',
    expected: [P('national-id', '529.982.247-25')],
  },

  // --- mixed real-world paste --------------------------------------------------
  {
    name: 'log paste with several kinds',
    text:
      'user jane@corp.example logged in from 10.0.0.0 is invalid; real source 198.51.100.23.\n' +
      'callback phone +1 415 555 0132. IBAN DE89370400440532013000 on file.',
    expected: [
      P('email', 'jane@corp.example'),
      P('ip', '10.0.0.0'),
      P('ip', '198.51.100.23'),
      P('phone', '+1 415 555 0132'),
      P('iban', 'DE89370400440532013000'),
    ],
  },

  // --- negatives (the precision floor) -----------------------------------------
  {
    name: 'negative: version numbers and dates',
    text: 'Upgrade to v1.2.3 (build 2024.05.01, released 2024-05-01 10:30) and pin semver 2.3.4.',
    expected: [],
  },
  {
    name: 'negative: durations and counts',
    text: 'The run took 180 ms across 82470849631 iterations? No — 1,234 ticks.',
    expected: [],
  },
  {
    name: 'negative: code identifiers',
    text: 'const retry = { host: "lb.internal", attempts: 3, backoffMs: 200 }; import { foo } from "mod";',
    expected: [],
  },
  {
    name: 'negative: prose numbers',
    text: 'Chapter 12 covers pages 130-145; room 4B; flight AB2937; order 529982247-24 (checksum bad).',
    expected: [],
  },
  {
    name: 'negative: hex and hashes',
    text: 'sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08; commit 0db8ead.',
    expected: [],
  },
  {
    name: 'negative: already-redacted placeholders',
    text: 'The vault holds <EMAIL_1> and <PHONE_1> from the earlier pass; nothing new here.',
    expected: [],
  },
  {
    name: 'negative: invalid IBAN shape',
    text: 'The reference DE0037040044053201300 is NOT an IBAN (checksum fails, wrong length).',
    expected: [],
  },
  {
    name: 'negative: ports and octets over 255',
    text: 'Serving 999.888.777.666 is impossible; port 8080 on the test host is local only.',
    expected: [],
  },
]

/** The samples whose `expected` includes NER-only kinds (name / address). */
export const PII_NER_EVAL_SAMPLES: readonly PiiEvalSample[] = [
  {
    name: 'NER: person name',
    text: 'Ask Maria-Chiara Rossi to review the patch.',
    expected: [P('name', 'Maria-Chiara Rossi')],
  },
]
