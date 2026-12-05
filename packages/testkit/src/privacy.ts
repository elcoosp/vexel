/**
 * M8 (milestones/M8.md) — the fixture privacy filter.
 *
 *   "Add a privacy filter ensuring no personal text or URLs from captures is
 *    committed (CI check)."
 *
 * The sanitizer already replaces text with lorem and neutralizes absolute
 * URLs; this scanner is the independent CI-side guard over every committed
 * fixture (defense in depth — a sanitizer regression cannot leak a capture).
 * Violations carry the matched pattern class and a short excerpt so triage
 * can point at the exact spot.
 */
export interface PrivacyViolation {
  kind: 'email' | 'long-digit-run' | 'absolute-url'
  excerpt: string
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
/** Ten or more consecutive digits: phones, cards, IBANs, account numbers. */
const LONG_DIGITS = /\d{10,}/
const ABSOLUTE_URL = /https?:\/\/[^\s"'<>]+/i

function excerptAround(text: string, index: number, span = 40): string {
  const start = Math.max(0, index - span / 2)
  return text
    .slice(start, start + span)
    .replace(/\s+/g, ' ')
    .trim()
}

/** Scan raw fixture text; returns every violation (empty = clean). */
export function scanFixturePrivacy(text: string): PrivacyViolation[] {
  const violations: PrivacyViolation[] = []
  for (const re of [
    { re: EMAIL, kind: 'email' as const },
    { re: LONG_DIGITS, kind: 'long-digit-run' as const },
    { re: ABSOLUTE_URL, kind: 'absolute-url' as const },
  ]) {
    const found = text.match(
      new RegExp(re.re.source, re.re.flags.includes('g') ? re.re.flags : re.re.flags + 'g')
    )
    for (const m of found ?? []) {
      const at = text.indexOf(m)
      violations.push({ kind: re.kind, excerpt: excerptAround(text, at) })
    }
  }
  return violations
}
