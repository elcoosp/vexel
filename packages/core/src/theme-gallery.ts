/**
 * core/theme-gallery — the M145 theme gallery (the store half).
 *
 *   M145 (milestones/M145.md): "Theme gallery within the store."
 *
 * The gallery distributes community themes with the store's trust
 * disciplines (the M144 plugin-store template), riding the same M15
 * signing primitives and the same fail-closed parse rules:
 *
 * - "Static registry (git-based, signed index)" — the
 *   `vexel.theme-gallery/v1` index is a fail-closed document whose
 *   entries pin the theme hash (the caller hashes the canonical
 *   `exportThemeDocument` bytes — packages/core imports no @vexel/ui),
 *   the license, the summary and the M144-shaped rating/review state.
 *   The signature is HMAC-SHA256 with key rotation over the exact index
 *   bytes; byte drift answers INDEX_MISMATCH before the HMAC is checked.
 * - "Automated checks" — {@link reviewThemePublication} runs the named
 *   checks in a fixed order and blocks on the first failure: parse,
 *   contrast, css, license, author. The contrast and css evidence are
 *   the @vexel/ui validator's reports passed in by the caller (the UI
 *   half owns the WCAG math and the sandbox — "Invalid-contrast themes
 *   cannot be published."). A `personal` theme is refused outright: the
 *   gallery distributes shared themes, personal ones stay local.
 * - "Human review workflow" — {@link planGalleryDecision} requires BOTH
 *   the automated pass AND an explicit human approve; a failed report
 *   rejects whatever the human says.
 * - Install — {@link planGalleryInstall} refuses pending/rejected
 *   entries and hash mismatches (the locally re-computed hash must pin
 *   the reviewed bytes).
 *
 * Pure logic only: no node imports, no DOM, no network — the index
 * fetch, the key store and the publish transport are caller seams.
 */

import { importHmacKey, sha256Hex, signBridgeRequest, timingSafeEqualBytes } from './bridge-auth.ts'

export const THEME_GALLERY_INDEX_SCHEMA = 'vexel.theme-gallery/v1'
export const THEME_GALLERY_SIGNATURE_VERSION = 'vexel.theme-gallery-signature/v1'
export const THEME_GALLERY_ALGORITHM = 'hmac-sha256'
export const THEME_GALLERY_MAX_ENTRIES = 300

/** One gallery entry — the theme distribution unit (M144 entry shape). */
export interface ThemeGalleryEntry {
  id: string
  version: string
  /** SHA-256 over the canonical theme-document bytes the entry pins. */
  themeHash: string
  author: string
  license: string
  summary: string
  rating: { average: number; count: number }
  review: 'approved' | 'pending' | 'rejected'
}

/** The gallery index document (the static, git-committed artifact). */
export interface ThemeGalleryIndexV1 {
  schema: typeof THEME_GALLERY_INDEX_SCHEMA
  revision: number
  generatedAt: number
  entries: ThemeGalleryEntry[]
}

export type ThemeGalleryViolationCode =
  | 'json-shape'
  | 'schema'
  | 'revision'
  | 'generated-at'
  | 'entries'
  | 'entry-id'
  | 'entry-version'
  | 'entry-hash'
  | 'entry-author'
  | 'entry-license'
  | 'entry-summary'
  | 'entry-rating'
  | 'entry-review'

export interface ThemeGalleryViolation {
  code: ThemeGalleryViolationCode
  field: string
  message: string
}

export type ThemeGalleryParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; violation: ThemeGalleryViolation }

const THEME_ID_RE = /^[a-z][a-z0-9-]{0,63}$/
const SEMVER_RE = /^\d+\.\d+\.\d+$/
const HEX64_RE = /^[0-9a-f]{64}$/
const LICENSE_RE = /^[A-Za-z0-9+.-]{1,64}$/
const AUTHOR_MAX = 80
const SUMMARY_MAX = 280

function galleryViolation(
  code: ThemeGalleryViolationCode,
  field: string,
  message: string
): { ok: false; violation: ThemeGalleryViolation } {
  return { ok: false, violation: { code, field, message } }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function parseGalleryEntry(
  value: unknown,
  index: number
): ThemeGalleryParseResult<ThemeGalleryEntry> {
  const at = 'entries[' + String(index) + ']'
  if (!isPlainObject(value)) {
    return galleryViolation('entries', at, 'entry must be an object')
  }
  const id = value['id']
  if (typeof id !== 'string' || !THEME_ID_RE.test(id)) {
    return galleryViolation('entry-id', at + '.id', 'kebab id required')
  }
  const version = value['version']
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    return galleryViolation('entry-version', at + '.version', 'x.y.z required')
  }
  const themeHash = value['themeHash']
  if (typeof themeHash !== 'string' || !HEX64_RE.test(themeHash)) {
    return galleryViolation('entry-hash', at + '.themeHash', 'sha256 hex64 required')
  }
  const author = value['author']
  if (typeof author !== 'string' || author.length === 0 || author.length > AUTHOR_MAX) {
    return galleryViolation('entry-author', at + '.author', 'author required')
  }
  const license = value['license']
  if (typeof license !== 'string' || !LICENSE_RE.test(license)) {
    return galleryViolation('entry-license', at + '.license', 'license identifier required')
  }
  const summary = value['summary']
  if (typeof summary !== 'string' || summary.length === 0 || summary.length > SUMMARY_MAX) {
    return galleryViolation('entry-summary', at + '.summary', 'summary required')
  }
  const rating = value['rating']
  if (
    !isPlainObject(rating) ||
    typeof rating['average'] !== 'number' ||
    !Number.isFinite(rating['average']) ||
    rating['average'] < 0 ||
    rating['average'] > 5 ||
    typeof rating['count'] !== 'number' ||
    !Number.isInteger(rating['count']) ||
    rating['count'] < 0
  ) {
    return galleryViolation('entry-rating', at + '.rating', 'average 0..5 and count ≥ 0 required')
  }
  const review = value['review']
  if (review !== 'approved' && review !== 'pending' && review !== 'rejected') {
    return galleryViolation(
      'entry-review',
      at + '.review',
      'review must be approved|pending|rejected'
    )
  }
  return {
    ok: true,
    value: {
      id,
      version,
      themeHash,
      author,
      license,
      summary,
      rating: { average: rating['average'], count: rating['count'] },
      review,
    },
  }
}

/** Parse the gallery index fail-closed — one named violation per rule. */
export function parseThemeGalleryIndex(
  value: unknown
): ThemeGalleryParseResult<ThemeGalleryIndexV1> {
  if (!isPlainObject(value)) return galleryViolation('json-shape', 'index', 'expected an object')
  if (value['schema'] !== THEME_GALLERY_INDEX_SCHEMA) {
    return galleryViolation('schema', 'schema', 'expected ' + THEME_GALLERY_INDEX_SCHEMA)
  }
  const revision = value['revision']
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision <= 0) {
    return galleryViolation('revision', 'revision', 'positive integer required')
  }
  const generatedAt = value['generatedAt']
  if (typeof generatedAt !== 'number' || !Number.isFinite(generatedAt) || generatedAt < 0) {
    return galleryViolation('generated-at', 'generatedAt', 'non-negative ms epoch required')
  }
  const entriesRaw = value['entries']
  if (!Array.isArray(entriesRaw) || entriesRaw.length > THEME_GALLERY_MAX_ENTRIES) {
    return galleryViolation(
      'entries',
      'entries',
      'array of ≤ ' + String(THEME_GALLERY_MAX_ENTRIES) + ' entries required'
    )
  }
  const entries: ThemeGalleryEntry[] = []
  for (let i = 0; i < entriesRaw.length; i++) {
    const parsed = parseGalleryEntry(entriesRaw[i], i)
    if (!parsed.ok) return parsed
    entries.push(parsed.value)
  }
  return { ok: true, value: { schema: THEME_GALLERY_INDEX_SCHEMA, revision, generatedAt, entries } }
}

/** Parse one gallery entry (the per-theme shape, standalone). */
export function parseThemeGalleryEntry(value: unknown): ThemeGalleryParseResult<ThemeGalleryEntry> {
  return parseGalleryEntry(value, 0)
}

// ---------------------------------------------------------------------------
// The index signature (the M144/M15 discipline)
// ---------------------------------------------------------------------------

export interface ThemeGallerySignature {
  version: string
  algorithm: string
  keyId: string
  /** SHA-256 over the exact index bytes the signature pins. */
  indexHash: string
  /** b64url HMAC-SHA256 over the canonical signature string. */
  signature: string
}

export interface GalleryKey {
  keyId: string
  material: Uint8Array
}

function canonicalGalleryString(sig: {
  algorithm: string
  keyId: string
  indexHash: string
}): string {
  return [THEME_GALLERY_SIGNATURE_VERSION, sig.algorithm, sig.keyId, sig.indexHash].join('\u0000')
}

/** Sign the exact index bytes with one key (rotation lives in verify's list). */
export async function signThemeGalleryIndex(
  indexSrc: string,
  key: GalleryKey
): Promise<ThemeGallerySignature> {
  const indexHash = await sha256Hex(indexSrc)
  const canonical = canonicalGalleryString({
    algorithm: THEME_GALLERY_ALGORITHM,
    keyId: key.keyId,
    indexHash,
  })
  const imported = await importHmacKey(key.material)
  const signature = await signBridgeRequest(imported, canonical)
  return {
    version: THEME_GALLERY_SIGNATURE_VERSION,
    algorithm: THEME_GALLERY_ALGORITHM,
    keyId: key.keyId,
    indexHash,
    signature,
  }
}

export type ThemeGalleryVerdict =
  | { ok: true; keyId: string }
  | {
      ok: false
      reason: 'MALFORMED' | 'BAD_ALGORITHM' | 'UNKNOWN_KEY' | 'INDEX_MISMATCH' | 'BAD_SIGNATURE'
    }

/** Verify the signature over the exact index bytes (drift → INDEX_MISMATCH first). */
export async function verifyThemeGalleryIndex(
  indexSrc: string,
  signature: unknown,
  keys: readonly GalleryKey[]
): Promise<ThemeGalleryVerdict> {
  if (
    !isPlainObject(signature) ||
    signature['version'] !== THEME_GALLERY_SIGNATURE_VERSION ||
    typeof signature['algorithm'] !== 'string' ||
    typeof signature['keyId'] !== 'string' ||
    signature['keyId'] === '' ||
    typeof signature['indexHash'] !== 'string' ||
    signature['indexHash'] === '' ||
    typeof signature['signature'] !== 'string' ||
    signature['signature'] === ''
  ) {
    return { ok: false, reason: 'MALFORMED' }
  }
  if (signature['algorithm'] !== THEME_GALLERY_ALGORITHM) {
    return { ok: false, reason: 'BAD_ALGORITHM' }
  }
  const keyEntry = keys.find((k) => k.keyId === signature['keyId'])
  if (keyEntry === undefined) return { ok: false, reason: 'UNKNOWN_KEY' }
  const actualHash = await sha256Hex(indexSrc)
  if (!timingSafeEqualBytes(hexToBytes(signature['indexHash']), hexToBytes(actualHash))) {
    return { ok: false, reason: 'INDEX_MISMATCH' }
  }
  const key = await importHmacKey(keyEntry.material)
  const canonical = canonicalGalleryString({
    algorithm: signature['algorithm'],
    keyId: signature['keyId'],
    indexHash: signature['indexHash'],
  })
  const expected = await signBridgeRequest(key, canonical)
  if (!timingSafeEqualBytes(b64urlToBytes(expected), b64urlToBytes(signature['signature']))) {
    return { ok: false, reason: 'BAD_SIGNATURE' }
  }
  return { ok: true, keyId: signature['keyId'] }
}

// ---------------------------------------------------------------------------
// The publish review (fixed order, first failure blocks)
// ---------------------------------------------------------------------------

export type ThemeReviewCheckId = 'parse' | 'personal' | 'contrast' | 'css' | 'license' | 'author'

export interface ThemeReviewCheck {
  id: ThemeReviewCheckId
  ok: boolean
  detail: string
}

export interface ThemePublishEvidence {
  /** The parsed theme identity (the @vexel/ui parse result's value). */
  theme: { id: string; version: string; personal: boolean }
  /** The @vexel/ui parseThemeDocument result. */
  parse: { ok: boolean }
  /** The @vexel/ui validateThemeContrast result (publishable ⇒ ok && !personal). */
  contrast: { ok: boolean; publishable: boolean }
  /** The @vexel/ui sanitizeThemeCss result. */
  css: { ok: boolean }
  license: string
  author: string
}

export interface ThemeReviewReport {
  checks: ThemeReviewCheck[]
  ok: boolean
  /** The first failing check when the report is not ok. */
  blocked?: ThemeReviewCheckId
}

const LICENSE_REQUIRED_RE = /^[A-Za-z0-9+.-]{1,64}$/

/**
 * The automated publish checks in fixed order, blocked on the first
 * failure — the store's review shape applied to themes. The contrast
 * check pins the milestone's first acceptance criterion: the evidence
 * comes from the @vexel/ui validator, so a low-contrast theme can never
 * pass this gate whatever the caller claims elsewhere.
 */
export function reviewThemePublication(evidence: ThemePublishEvidence): ThemeReviewReport {
  const checks: ThemeReviewCheck[] = []
  const push = (id: ThemeReviewCheckId, ok: boolean, detail: string): void => {
    checks.push({ id, ok, detail })
  }
  push(
    'parse',
    evidence.parse.ok,
    evidence.parse.ok ? 'theme parses' : 'theme refused by the parser'
  )
  push(
    'personal',
    !evidence.theme.personal,
    evidence.theme.personal
      ? 'personal themes stay local — the gallery distributes shared themes'
      : 'shared theme'
  )
  push(
    'contrast',
    evidence.contrast.publishable,
    evidence.contrast.publishable
      ? 'every CONTRAST_PAIRS obligation passes'
      : 'contrast below the M29 bar — invalid-contrast themes cannot be published'
  )
  push(
    'css',
    evidence.css.ok,
    evidence.css.ok ? 'custom CSS inside the sandbox' : 'custom CSS refused by the sandbox'
  )
  push(
    'license',
    typeof evidence.license === 'string' && LICENSE_REQUIRED_RE.test(evidence.license),
    'license identifier required'
  )
  push(
    'author',
    typeof evidence.author === 'string' && evidence.author.length > 0,
    'author required'
  )
  const firstFail = checks.find((c) => !c.ok)
  return firstFail === undefined
    ? { checks, ok: true }
    : { checks, ok: false, blocked: firstFail.id }
}

export type ThemeGalleryDecision =
  | { decision: 'approved' }
  | { decision: 'rejected'; blockedBy: 'automated'; blockedCheck: ThemeReviewCheckId }
  | { decision: 'rejected'; blockedBy: 'human' }
  | { decision: 'pending' }

/** The publish decision: the automated pass AND the explicit human approve. */
export function planGalleryDecision(input: {
  report: ThemeReviewReport
  humanReview: 'approve' | 'reject' | null
}): ThemeGalleryDecision {
  if (!input.report.ok) {
    return {
      decision: 'rejected',
      blockedBy: 'automated',
      blockedCheck: input.report.blocked as ThemeReviewCheckId,
    }
  }
  if (input.humanReview === 'reject') return { decision: 'rejected', blockedBy: 'human' }
  if (input.humanReview === null) return { decision: 'pending' }
  return { decision: 'approved' }
}

export type GalleryInstallPlan = { ok: true } | { ok: false; reason: 'review' | 'hash-mismatch' }

/**
 * The install decision: an approved entry whose pinned hash matches the
 * locally re-computed canonical theme hash. A mismatch means the served
 * bytes are not the reviewed ones.
 */
export function planGalleryInstall(input: {
  entry: ThemeGalleryEntry
  themeHash: string
}): GalleryInstallPlan {
  if (input.entry.review !== 'approved') return { ok: false, reason: 'review' }
  if (!timingSafeEqualBytes(hexToBytes(input.entry.themeHash), hexToBytes(input.themeHash))) {
    return { ok: false, reason: 'hash-mismatch' }
  }
  return { ok: true }
}

const B64URL_RE = /^[A-Za-z0-9_-]+$/

function hexToBytes(hex: string): Uint8Array {
  if (!HEX64_RE.test(hex) || hex.length % 2 !== 0) return new Uint8Array(0)
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function b64urlToBytes(text: string): Uint8Array {
  if (!B64URL_RE.test(text)) return new Uint8Array(0)
  const normalized = text.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}
