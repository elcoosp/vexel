/**
 * pii-redact — the M115 on-device PII detection and redaction engine
 * (pure layer).
 *
 *   M115 (milestones/M115.md): "Detect names, emails, phone numbers,
 *   addresses, IPs, IDs and customer-like data with rules and a small
 *   local model, with reversible placeholders."
 *   Acceptance criteria pinned here:
 *   - "Recall ≥ 90% / precision ≥ 85% on the eval set." → runPiiEval over
 *     test/unit/pii-eval-corpus.ts; the unit suite pins the targets.
 *   - "Placeholders stable across turns." → the thread-scoped
 *     PiiPlaceholderMap keys placeholders by the VALUE: the same email in
 *     turn 2 gets turn 1's <EMAIL_1>, a new value takes the next number.
 *   - "No raw PII in logs." → this module has NO logging and its findings
 *     are masked (first 2 + bullets + last 2, the M18 shape) — a raw value
 *     never leaves this module through a finding or a report. Only the
 *     eval corpus fixture holds raw values.
 *
 * Design (ADR 0041):
 * - Rules carry published structure or published checksums — an ID rule
 *   without a checksum gate stays out (a bare 9-digit run is not a SIN).
 *   IBAN validates mod-97, DE Steuer-IdNr ISO 7064 MOD 11,10, FR NIR the
 *   INSEE mod-97 key, JP My Number the weighted mod-11, CA SIN Luhn, BR
 *   CPF the mod-11 check digits; UK NINO fires on the published letter/
 *   digit structure (no public checksum — documented).
 * - The NER (names, addresses) is an INJECTED model (the M105 seam): the
 *   engine never fabricates a name finding without one, and a model that
 *   throws fails open (the rules keep running — the M114 fail-open bar).
 * - Redaction is reversible (the Goal): the map remembers value ↔
 *   placeholder and restorePii inverts it. Placeholders are idempotent —
 *   the rules never match `<KIND_N>` tokens, so rescans stay quiet.
 * - The per-item override rides finding ids: redactPiiSelected applies
 *   ONLY the chosen findings.
 *
 * Pure logic only (no chrome.*, no DOM, no logging) — the wiring
 * (prompt-lint-card), the bench and the tests share one seam.
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export type PiiKind = 'email' | 'phone' | 'iban' | 'ip' | 'national-id' | 'name' | 'address'

export const PII_KINDS: readonly PiiKind[] = [
  'email',
  'phone',
  'iban',
  'ip',
  'national-id',
  'name',
  'address',
]

export interface PiiFinding {
  /** Stable within a detection pass: `kind:start:end` (the override key). */
  readonly id: string
  readonly kind: PiiKind
  /** Masked preview — never the raw value (the M18 discipline). */
  readonly masked: string
  /** Locale-neutral locator (`line 3`). */
  readonly where: string
}

export interface PiiDetection {
  readonly findings: readonly PiiFinding[]
}

/** The optional on-device model (the M105 seam) for names and addresses. */
export interface PiiNerModel {
  /** Return named spans (character offsets into `text`). */
  readonly classify: (
    text: string
  ) => readonly { kind: 'name' | 'address'; start: number; end: number }[]
}

export interface PiiRedactOptions {
  readonly ner?: PiiNerModel
}

// ---------------------------------------------------------------------------
// The rules (published structure or published checksums only)
// ---------------------------------------------------------------------------

interface PiiSpan {
  readonly kind: PiiKind
  readonly start: number
  readonly end: number
  readonly value: string
  /** Rule id for the docs / FP notes (the finding id carries offsets). */
  readonly ruleId: string
}

interface PiiRule {
  readonly id: string
  readonly kind: PiiKind
  readonly pattern: RegExp
  /** Structural / checksum gate — false ⇒ the candidate is skipped. */
  readonly validate?: (value: string) => boolean
  /** A string this rule must catch — pinned by the corpus + unit tests. */
  readonly example: string
  /** False-positive notes for reviewers. */
  readonly note: string
}

/** ISO 7064 MOD 11,10 — the DE Steuer-IdNr checksum (de.wikipedia.org). */
function steuerIdChecksumValid(digits: string): boolean {
  if (digits.length !== 11 || !/^\d{11}$/.test(digits)) return false
  let product = 10
  for (const ch of digits.slice(0, 10)) {
    let sum = (Number(ch) + product) % 10
    if (sum === 0) sum = 10
    product = (2 * sum) % 11
  }
  const check = 11 - product
  return (check === 10 ? 0 : check) === Number(digits[10])
}

/** The JP My Number weighted mod-11 check digit (the published algorithm). */
function myNumberChecksumValid(digits: string): boolean {
  if (digits.length !== 12 || !/^\d{12}$/.test(digits)) return false
  const weights = [6, 5, 4, 3, 2, 7, 6, 5, 4, 3, 2]
  const total = digits
    .slice(0, 11)
    .split('')
    .reduce((sum, ch, i) => sum + Number(ch) * weights[i]!, 0)
  const remainder = total % 11
  const check = remainder <= 1 ? 0 : 11 - remainder
  return check === Number(digits[11])
}

/** IBAN mod-97 (ISO 13616): rearranged + base-36 decoded ≡ 1 (mod 97). */
function ibanChecksumValid(iban: string): boolean {
  const compact = iban.replace(/ /g, '').toUpperCase()
  if (compact.length < 15 || compact.length > 34) return false
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(compact)) return false
  const rearranged = compact.slice(4) + compact.slice(0, 4)
  let digits = ''
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0)
    digits += code >= 65 ? String(code - 55) : ch
  }
  // Big-number mod 97 without BigInt (the prompt-scale lengths are small,
  // but the blockwise form keeps the loop constant-memory).
  let remainder = 0
  for (const ch of digits) remainder = (remainder * 10 + Number(ch)) % 97
  return remainder === 1
}

/** Luhn (the CA SIN check digit). */
function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false
  let total = 0
  let position = 0
  for (const ch of [...digits].reverse()) {
    let d = Number(ch)
    if (position % 2 === 1) {
      d *= 2
      if (d > 9) d -= 9
    }
    total += d
    position += 1
  }
  return total % 10 === 0
}

/** BR CPF: the two mod-11 check digits. */
function cpfChecksumValid(digits: string): boolean {
  if (digits.length !== 11 || !/^\d{11}$/.test(digits)) return false
  if (/^(\d)\1{10}$/.test(digits)) return false
  let sum = 0
  for (let i = 0; i < 9; i++) sum += Number(digits[i]) * (10 - i)
  const rest1 = sum % 11
  const d1 = rest1 < 2 ? 0 : 11 - rest1
  sum = 0
  for (let i = 0; i < 10; i++) sum += Number(digits[i]) * (11 - i)
  const rest2 = sum % 11
  const d2 = rest2 < 2 ? 0 : 11 - rest2
  return Number(digits[9]) === d1 && Number(digits[10]) === d2
}

/** FR NIR: the INSEE mod-97 key over the first 13 digits (no Corsica 2A/2B). */
function nirKeyValid(digits: string): boolean {
  if (!/^\d{15}$/.test(digits)) return false
  if (!/^[12]/.test(digits)) return false
  const body = digits.slice(0, 13)
  const key = 97 - (Number(body) % 97)
  return key === Number(digits.slice(13))
}

/** US SSN area/group/serial exclusions (the published SSA rules). */
function ssnShapeValid(ssn: string): boolean {
  const m = ssn.match(/^(\d{3})-(\d{2})-(\d{4})$/)
  if (!m) return false
  const area = Number(m[1])
  if (area === 0 || area === 666 || area >= 900) return false
  if (m[2] === '00' || m[3] === '0000') return false
  return true
}

/**
 * The rule table, in finding order: the most structured rules first so a
 * dedicated rule owns its span (the M18 table discipline). ID rules that
 * are bare digit runs carry lookarounds so they never fire INSIDE a longer
 * digit run (phone, IBAN digits, timestamps).
 */
// Stryker disable all
// M26 mutation-scope note: PII_RULES is the DATA table (regex + prose
// literals + published constants); mutating it yields equivalent/invalid
// mutants without touching detector mechanics, exactly like the M18 table.
const PII_RULES: readonly PiiRule[] = [
  {
    id: 'email',
    kind: 'email',
    pattern: /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu,
    example: 'jane.doe@example-corp.io',
    note: 'Unicode-aware (IDN locals/domains). Already-redacted <EMAIL_N> tokens carry no @ and never match.',
  },
  {
    id: 'iban',
    kind: 'iban',
    pattern: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}[ ]?[A-Z0-9]{1,3}\b/g,
    validate: ibanChecksumValid,
    example: 'DE89370400440532013000',
    note: 'mod-97 checksum gate — a wrong digit, a wrong length or prose like "DE00…" never fires. Grouped spacing is normalized before the check.',
  },
  {
    id: 'ipv6-full',
    kind: 'ip',
    pattern: /\b(?:[A-Fa-f0-9]{1,4}:){7}[A-Fa-f0-9]{1,4}\b/g,
    example: '2001:0db8:85a3:0000:0000:8a2e:0370:7334',
    note: 'Full 8-group form only — the compressed :: forms are prose-ambiguous and stay out (documented scope).',
  },
  {
    id: 'ipv4',
    kind: 'ip',
    pattern: /\b\d{1,3}(?:\.\d{1,3}){3}\b/g,
    validate: (v) => v.split('.').every((octet) => Number(octet) <= 255),
    example: '203.0.113.42',
    note: 'The max-255 octet gate rejects dates (2024.05.01) and long counters; 3-part versions never match the 4-octet shape.',
  },
  {
    id: 'phone-e164',
    kind: 'phone',
    pattern: /(?<![\dA-Za-z])\+\d{1,3}[\s-]?\d[\d\s-]{6,14}\d(?![\d])/g,
    validate: (v) => {
      const digits = v.replace(/[\s-]/g, '')
      return digits.length >= 8 && digits.length <= 15
    },
    example: '+1 415 555 0132',
    note: 'E.164 with any grouping; the digit-count gate (8..15) plus the no-trailing-digit lookbehind/ahead keeps build ids quiet.',
  },
  {
    id: 'phone-us',
    kind: 'phone',
    pattern: /(?<![\dA-Za-z])\d{3}[\s-]\d{3}[\s-]\d{4}(?![\d])/g,
    example: '212-555-0199',
    note: 'The US national shape (with separators). Bare 10-digit runs stay out — too FP-prone without structure.',
  },
  {
    id: 'us-ssn',
    kind: 'national-id',
    pattern: /(?<![\dA-Za-z])\d{3}-\d{2}-\d{4}(?![\d])/g,
    validate: ssnShapeValid,
    example: '535-28-0412',
    note: 'SSA exclusions: area not 000/666/900+, group not 00, serial not 0000. The dashes are structural — bare 9-digit runs never fire.',
  },
  {
    id: 'fr-nir',
    kind: 'national-id',
    pattern: /(?<![\dA-Za-z])[12] ?\d{2} ?\d{2} ?\d{2} ?\d{3} ?\d{3} ?\d{2}(?![\d])/g,
    validate: (v) => nirKeyValid(v.replace(/ /g, '')),
    example: '2 69 05 49 588 157 80',
    note: 'The INSEE mod-97 key gates the 15-digit shape; Corsica 2A/2B numbers (non-numeric) stay out (documented scope).',
  },
  {
    id: 'br-cpf',
    kind: 'national-id',
    pattern: /(?<![\dA-Za-z])\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?![\d])/g,
    validate: (v) => cpfChecksumValid(v.replace(/[.-]/g, '')),
    example: '529.982.247-25',
    note: 'The two mod-11 check digits gate the 11-digit shape (formatted or bare).',
  },
  {
    id: 'uk-nino',
    kind: 'national-id',
    pattern: /\b[A-CE-HJ-NP-RT-W]{2}\d{6}[A-D]\b/g,
    example: 'JL123456C',
    note: 'Published letter structure (D, F, I, O, Q, U, V never used; suffix A–D). No public checksum exists — the structure is the gate.',
  },
  {
    id: 'de-steuer-id',
    kind: 'national-id',
    pattern: /(?<![\dA-Za-z])\d{11}(?![\d])/g,
    validate: steuerIdChecksumValid,
    example: '65929970489',
    note: 'ISO 7064 MOD 11,10 — a bare 11-digit run only fires when the published checksum holds (timestamps, build ids stay quiet).',
  },
  {
    id: 'jp-my-number',
    kind: 'national-id',
    pattern: /(?<![\dA-Za-z])\d{12}(?![\d])/g,
    validate: myNumberChecksumValid,
    example: '824708496319',
    note: 'The weighted mod-11 check digit gates the 12-digit shape.',
  },
  {
    id: 'ca-sin',
    kind: 'national-id',
    pattern: /(?<![\dA-Za-z])\d{3}[ ]?\d{3}[ ]?\d{3}(?![\d])/g,
    validate: (v) => luhnValid(v.replace(/ /g, '')),
    example: '046 454 286',
    note: 'Luhn gates the 9-digit shape (formatted or bare) — ~90% of accidental 9-digit runs stay quiet by design.',
  },
]
// Stryker restore all

/** Mask a sensitive value: head 2 + bullets + tail 2 (never the middle). */
function maskValue(value: string): string {
  if (value.length <= 6) return '•'.repeat(value.length)
  const masked = Math.min(value.length - 4, 10)
  return value.slice(0, 2) + '•'.repeat(masked) + value.slice(-2)
}

function lineAt(text: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') line += 1
  }
  return line
}

/** Collect every raw span (module-internal; findings mask the value). */
function collectSpans(text: string, opts?: PiiRedactOptions): PiiSpan[] {
  const spans: PiiSpan[] = []
  for (const rule of PII_RULES) {
    const re = new RegExp(rule.pattern.source, rule.pattern.flags)
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      if (m.index === re.lastIndex) re.lastIndex += 1
      const value = m[0]
      if (rule.validate && !rule.validate(value)) continue
      spans.push({
        kind: rule.kind,
        start: m.index,
        end: m.index + value.length,
        value,
        ruleId: rule.id,
      })
    }
  }
  // The optional NER (names, addresses) — fail-open, never fabricated.
  if (opts?.ner) {
    try {
      for (const span of opts.ner.classify(text)) {
        if (span.end <= span.start) continue
        const value = text.slice(span.start, span.end)
        if (value.trim() === '') continue
        spans.push({ kind: span.kind, start: span.start, end: span.end, value, ruleId: 'ner' })
      }
    } catch {
      // Fail-open: a broken model must not take the rules down (M114 bar).
    }
  }
  // Span dedupe: the FIRST reporter (rule order) owns an overlapping span.
  const kept: PiiSpan[] = []
  for (const span of spans) {
    if (kept.some((other) => span.start < other.end && other.start < span.end)) continue
    kept.push(span)
  }
  return kept
}

/** One detection pass: findings only — masked, identified, located. */
export function detectPii(text: string, opts?: PiiRedactOptions): PiiDetection {
  const findings = collectSpans(text, opts).map((span): PiiFinding => ({
    id: span.kind + ':' + span.start + ':' + span.end,
    kind: span.kind,
    masked: maskValue(span.value),
    where: 'line ' + lineAt(text, span.start),
  }))
  return { findings }
}

// ---------------------------------------------------------------------------
// The thread-stable placeholder map (acceptance: "Placeholders stable
// across turns.")
// ---------------------------------------------------------------------------

export interface PiiMapEntry {
  readonly kind: PiiKind
  /** The raw value — the map is the ONE place a raw value lives (memory). */
  readonly value: string
  readonly placeholder: string
}

export interface PiiPlaceholderMap {
  readonly counters: Readonly<Record<string, number>>
  readonly entries: readonly PiiMapEntry[]
}

export function emptyPiiMap(): PiiPlaceholderMap {
  return { counters: {}, entries: [] }
}

function placeholderFor(kind: PiiKind, n: number): string {
  return '<' + kind.toUpperCase() + '_' + n + '>'
}

function mapEntryFor(map: PiiPlaceholderMap, kind: PiiKind, value: string): PiiMapEntry | null {
  for (const entry of map.entries) {
    if (entry.kind === kind && entry.value === value) return entry
  }
  return null
}

function withEntry(
  map: PiiPlaceholderMap,
  kind: PiiKind,
  value: string
): { map: PiiPlaceholderMap; entry: PiiMapEntry } {
  const existing = mapEntryFor(map, kind, value)
  if (existing) return { map, entry: existing }
  const n = (map.counters[kind] ?? 0) + 1
  const entry: PiiMapEntry = { kind, value, placeholder: placeholderFor(kind, n) }
  return {
    map: {
      counters: { ...map.counters, [kind]: n },
      entries: [...map.entries, entry],
    },
    entry,
  }
}

export interface PiiRedaction {
  readonly content: string
  readonly map: PiiPlaceholderMap
  /** How many spans were replaced in THIS pass. */
  readonly count: number
  /** The finding ids applied (the per-item override report). */
  readonly applied: readonly string[]
}

interface AppliedSpan extends PiiSpan {
  readonly id: string
}

/**
 * Redact EVERY detected span into thread-stable placeholders. Spans apply
 * right-to-left so offsets stay valid (the M18 splice discipline); the
 * returned map carries the new entries so the NEXT turn reuses the same
 * placeholder for the same value.
 */
export function redactPii(
  text: string,
  map: PiiPlaceholderMap,
  opts?: PiiRedactOptions
): PiiRedaction {
  const spans = collectSpans(text, opts)
  const appliedSpans: AppliedSpan[] = spans.map((span) => ({
    ...span,
    id: span.kind + ':' + span.start + ':' + span.end,
  }))
  return applySpans(text, map, appliedSpans)
}

/**
 * The per-item override: apply ONLY the chosen finding ids. An unknown id
 * applies nothing (no silent partial state — the map is returned
 * unchanged).
 */
export function redactPiiSelected(
  text: string,
  map: PiiPlaceholderMap,
  selectedIds: readonly string[],
  opts?: PiiRedactOptions
): PiiRedaction {
  const spans = collectSpans(text, opts)
  const chosen: AppliedSpan[] = []
  for (const span of spans) {
    const id = span.kind + ':' + span.start + ':' + span.end
    if (selectedIds.includes(id)) chosen.push({ ...span, id })
  }
  return applySpans(text, map, chosen)
}

function applySpans(
  text: string,
  map: PiiPlaceholderMap,
  spans: readonly AppliedSpan[]
): PiiRedaction {
  if (spans.length === 0) return { content: text, map, count: 0, applied: [] }
  let out = text
  let nextMap = map
  const applied: string[] = []
  const placeholders = new Map<string, string>()
  for (const span of spans) {
    const assigned = withEntry(nextMap, span.kind, span.value)
    nextMap = assigned.map
    placeholders.set(span.start + ':' + span.end, assigned.entry.placeholder)
    applied.push(span.id)
  }
  // One right-to-left splice pass (atomic single string result).
  for (let i = spans.length - 1; i >= 0; i--) {
    const span = spans[i]!
    out =
      out.slice(0, span.start) + placeholders.get(span.start + ':' + span.end) + out.slice(span.end)
  }
  return { content: out, map: nextMap, count: spans.length, applied }
}

/**
 * The Goal's reversibility: replace every known placeholder back with its
 * value. Unknown or already-restored text round-trips unchanged.
 */
export function restorePii(text: string, map: PiiPlaceholderMap): string {
  if (map.entries.length === 0) return text
  const byPlaceholder = new Map(map.entries.map((entry) => [entry.placeholder, entry.value]))
  const finder = new RegExp(
    '<(?:' + PII_KINDS.map((k) => k.toUpperCase()).join('|') + ')_\\d+>',
    'g'
  )
  return text.replace(finder, (token) => byPlaceholder.get(token) ?? token)
}

// ---------------------------------------------------------------------------
// The eval harness (acceptance: recall ≥ 90% / precision ≥ 85%)
// ---------------------------------------------------------------------------

/** One labeled corpus sample: the text + every value that must be found. */
export interface PiiEvalSample {
  readonly name: string
  readonly text: string
  /** kind + the EXACT text span (including any grouping separators). */
  readonly expected: readonly { readonly kind: PiiKind; readonly value: string }[]
}

export interface PiiEvalResult {
  readonly recall: number
  readonly precision: number
  readonly truePositives: number
  readonly falseNegatives: number
  readonly falsePositives: number
}

/**
 * Score the detector over the labeled corpus. Matching is kind + span
 * overlap — the raw values stay inside the sample text (never copied into
 * findings). Negatives (empty `expected`) count any detection as a false
 * positive.
 */
export function runPiiEval(samples: readonly PiiEvalSample[]): PiiEvalResult {
  let truePositives = 0
  let falseNegatives = 0
  let falsePositives = 0
  for (const sample of samples) {
    const spans = collectSpans(sample.text)
    const matched = new Set<number>()
    for (const expected of sample.expected) {
      const at = sample.text.indexOf(expected.value)
      if (at < 0) {
        // A mislabeled corpus row — count it honestly as a miss.
        falseNegatives += 1
        continue
      }
      const end = at + expected.value.length
      const hit = spans.some(
        (span, i) =>
          span.kind === expected.kind && span.start < end && at < span.end && !matched.has(i)
      )
      if (hit) {
        truePositives += 1
        const idx = spans.findIndex(
          (span, i) =>
            span.kind === expected.kind && span.start < end && at < span.end && !matched.has(i)
        )
        if (idx >= 0) matched.add(idx)
      } else {
        falseNegatives += 1
      }
    }
    falsePositives += spans.length - matched.size
  }
  const recall =
    truePositives + falseNegatives > 0 ? truePositives / (truePositives + falseNegatives) : 1
  const precision =
    truePositives + falsePositives > 0 ? truePositives / (truePositives + falsePositives) : 1
  return { recall, precision, truePositives, falseNegatives, falsePositives }
}

// ---------------------------------------------------------------------------
// The thread detector (the M114 seam) — one map per thread/session
// ---------------------------------------------------------------------------

/**
 * Build the LintPiiDetector-shaped adapter over one thread-scoped map:
 * detect answers the masked findings; redact applies the thread-stable
 * placeholders (all of them, or the per-item override when `selected` is
 * given) and folds the map state so the next turn stays stable. `null`
 * from redact means "nothing applied" — the M114 fail-open contract.
 *
 * The optional `watch` hook (M116) fires after every fold with the new
 * map — the reversible-redaction layer publishes through it so the answer
 * overlay, the copy and the export paths see the same placeholders the
 * composer sent. The hook observes; it never mutates.
 */
export function makeThreadPiiDetector(watch?: (map: PiiPlaceholderMap) => void): {
  detect: (text: string) => readonly { id: string; kind: string; masked: string; where: string }[]
  redact: (text: string, selected?: readonly string[]) => string | null
} {
  let threadMap = emptyPiiMap()
  return {
    detect: (text: string) => detectPii(text).findings,
    redact: (text: string, selected?: readonly string[]) => {
      const res = selected
        ? redactPiiSelected(text, threadMap, selected)
        : redactPii(text, threadMap)
      threadMap = res.map
      watch?.(threadMap)
      return res.count > 0 ? res.content : null
    },
  }
}
