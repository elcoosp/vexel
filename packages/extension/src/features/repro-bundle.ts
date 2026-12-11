/**
 * repro-bundle — the M193 repro bundle v3 (the reviewed bug-report envelope).
 *
 *   M193 (milestones/M193.md), scope task 1: "Repro bundle v3 (sanitized
 *   DOM, logs, settings) with preview and corpus integration."
 *
 * M171 built the error report (the grouped Markdown over the sanitized
 * store); M5 built the diagnostics bundle (settings + logs). This module
 * is the third artifact: the ONE envelope a bug report needs — the
 * environment, the sanitized DOM outline of the page state, the grouped
 * errors, the settings digest and the bridge reachability — versioned as
 * `vexel-repro@1`, fingerprinted for the triage corpus (the "corpus
 * integration": the fingerprint is the dedup key
 * `packages/testkit/src/support/triage.ts` clusters on) and gated by the
 * same explicit, previewed share discipline.
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Bundles are reviewed by the user before sharing and contain no
 *     content." → `planReproShare` refuses every export without the
 *     explicit confirm and refuses an over-cap bundle; the outline
 *     sanitizer strips text/comments/script/style bodies and every
 *     non-allowlisted attribute, the settings digest keeps scalars only
 *     (the bridge pairing section is dropped, nested objects never
 *     enter), and the serialized envelope gets one final path scrub —
 *     the canary discipline (the unit suite plants prompt/file/path/
 *     pairing canaries and pins their absence).
 *   - "…with preview and corpus integration." → `reproFingerprint` is
 *     stable across rebuilds that differ only in `generatedAt` and
 *     diverges when the repro-defining fields diverge.
 *   - "≥ 60% of reports include a bundle after rollout." → a
 *     post-rollout product metric; the enabling capability this module
 *     ships is the one-click reviewed bundle itself.
 *
 * PURE module (no DOM, no chrome.*, no network — the PRIV-04 source
 * guard scans every `src/features/` module): the viewer panel, the
 * capture hooks and the triage tooling share this one seam.
 */
import { fnv1a64Hex } from '@vexel/core'
import type { ErrorGroup } from './error-capture.ts'
import { redactValue } from '../logging/logger.ts'

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** The envelope format tag (the M197 data-portability naming discipline). */
export const REPRO_FORMAT = 'vexel-repro@1' as const

/** Error groups carried at most (the loudest first — the M171 order). */
export const MAX_REPRO_ERRORS = 10
/** Outline nodes kept at most. */
export const MAX_REPRO_OUTLINE_NODES = 400
/** Outline bytes kept at most. */
export const MAX_REPRO_OUTLINE_BYTES = 8_000
/** Serialized envelope bytes allowed through the share gate. */
export const MAX_REPRO_BUNDLE_BYTES = 64_000

export interface ReproEnvironment {
  extensionVersion: string
  userAgent: string
  platform: string
  locale: string
}

export interface ReproDomSection {
  /** The sanitized structural outline; null when no outline was captured. */
  outline: string | null
  /** Where the outline came from — honestly 'unavailable' when none did. */
  note: 'content-outline' | 'unavailable'
}

export interface ReproBundle {
  format: typeof REPRO_FORMAT
  environment: ReproEnvironment & { generatedAt: number }
  dom: ReproDomSection
  /** The M171 grouped view (already sanitized at capture), capped. */
  errors: ErrorGroup[]
  /** Scalar settings only (the digest — no objects, no bridge section). */
  settings: Record<string, unknown>
  bridge: { reachable: boolean | null }
  /** The corpus dedup key (stable across rebuilds, see reproFingerprint). */
  fingerprint: string
  /** Serialized JSON size in bytes (the share gate's input). */
  byteSize: number
}

export interface ReproBundleInputs {
  environment: ReproEnvironment
  /** The RAW outline html (content-side capture); sanitized here. */
  domOutline: string | null
  errors: readonly ErrorGroup[]
  /** The RAW settings object; digested (scalars only) here. */
  settings: Record<string, unknown>
  /** null = unknown (the health wire did not answer). */
  bridgeReachable: boolean | null
}

// ---------------------------------------------------------------------------
// The DOM outline sanitizer (the "sanitized DOM" half)
// ---------------------------------------------------------------------------

/** Attributes allowed through: structural state only, never content. */
const OUTLINE_ATTRS = ['role', 'aria-hidden', 'aria-expanded', 'data-vexel-ui', 'data-act'] as const

function stripAttrBlob(blob: string): string {
  const kept: string[] = []
  for (const attr of OUTLINE_ATTRS) {
    const match = blob.match(new RegExp('\\s' + attr + '="[^"]*"', 'i'))
    if (match !== null) kept.push(match[0].trim())
  }
  return kept.length === 0 ? '' : ' ' + kept.join(' ')
}

/**
 * The sanitized structural outline: element tags with allowlisted
 * attributes, one per line, flat (no indentation — depth is structure
 * noise at this scale). Text nodes, comments, `<script>`/`<style>`/
 * `<textarea>` bodies and every non-allowlisted attribute are stripped,
 * so page content structurally cannot survive; the node and byte caps
 * keep the section bounded. Unknown or malformed input degrades to what
 * the tags alone can say — the sanitizer never throws.
 */
export function sanitizeDomOutline(
  html: string,
  opts: { maxNodes?: number; maxBytes?: number } = {}
): string {
  const maxNodes = opts.maxNodes ?? MAX_REPRO_OUTLINE_NODES
  const maxBytes = opts.maxBytes ?? MAX_REPRO_OUTLINE_BYTES
  if (typeof html !== 'string') return ''
  const withoutBodies = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
  const outline: string[] = []
  const tagPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g
  let match: RegExpExecArray | null
  let bytes = 0
  while ((match = tagPattern.exec(withoutBodies)) !== null) {
    if (outline.length >= maxNodes) break
    if (match[1] === '/') continue // flat outline: openings only
    const attrs = stripAttrBlob(match[3] ?? '')
    const line = '<' + match[2].toLowerCase() + attrs + '>'
    const lineBytes = line.length + 1
    if (bytes + lineBytes > maxBytes) break
    bytes += lineBytes
    outline.push(line)
  }
  return outline.join('\n')
}

// ---------------------------------------------------------------------------
// The settings digest (scalars only — objects never enter the bundle)
// ---------------------------------------------------------------------------

function scalarOnly(value: unknown): boolean {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
  )
}

/** The bridge section never leaves the device (the M5 discipline). */
function digestSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(settings ?? {})) as Record<string, unknown>
  delete clone['bridge']
  const digest: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(redactValue(clone) as Record<string, unknown>)) {
    if (scalarOnly(value)) digest[key] = value
  }
  return digest
}

// ---------------------------------------------------------------------------
// The final path scrub (defense in depth — the M5 serialize discipline)
// ---------------------------------------------------------------------------

const PATH_PATTERN =
  /(?:[A-Za-z]:\\(?:[^\\/\s"':]+\\)*[^\\/\s"':]+|\/(?:home|Users|root|tmp|var|usr|etc|opt|private|Library)\/[^\s"',;)\]\\]+)/g

function scrubPaths(text: string): string {
  return text.replace(PATH_PATTERN, '[path]')
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

// ---------------------------------------------------------------------------
// The envelope builder (scope: "sanitized DOM, logs, settings")
// ---------------------------------------------------------------------------

/**
 * Build the `vexel-repro@1` envelope. Every section is sanitized HERE
 * (the caller passes raw material — the bundle is the trust boundary);
 * the error groups arrive already-sanitized from the M171 store and are
 * capped to the loudest 10. The byte size the gate checks is the size of
 * the SERIALIZED envelope (the exact string an export would carry).
 */
export function buildReproBundle(
  inputs: ReproBundleInputs,
  opts: { now?: number } = {}
): ReproBundle {
  const generatedAt = typeof opts.now === 'number' ? opts.now : Date.now()
  const env = inputs.environment ?? {
    extensionVersion: 'unknown',
    userAgent: 'unknown',
    platform: 'unknown',
    locale: 'unknown',
  }
  const outline =
    typeof inputs.domOutline === 'string' && inputs.domOutline.length > 0
      ? sanitizeDomOutline(inputs.domOutline)
      : null
  const bundle: ReproBundle = {
    format: REPRO_FORMAT,
    environment: {
      extensionVersion: scrubPaths(String(env.extensionVersion ?? 'unknown')).slice(0, 100),
      userAgent: scrubPaths(String(env.userAgent ?? 'unknown')).slice(0, 300),
      platform: scrubPaths(String(env.platform ?? 'unknown')).slice(0, 100),
      locale: String(env.locale ?? 'unknown').slice(0, 20),
      generatedAt,
    },
    dom: { outline, note: outline === null ? 'unavailable' : 'content-outline' },
    errors: (inputs.errors ?? []).slice(0, MAX_REPRO_ERRORS),
    settings: digestSettings(inputs.settings ?? {}),
    bridge: {
      reachable:
        inputs.bridgeReachable === true || inputs.bridgeReachable === false
          ? inputs.bridgeReachable
          : null,
    },
    fingerprint: '',
    byteSize: 0,
  }
  bundle.fingerprint = reproFingerprint(bundle)
  bundle.byteSize = byteLength(scrubPaths(JSON.stringify(bundle)))
  return bundle
}

// ---------------------------------------------------------------------------
// The fingerprint (scope: "corpus integration" — the triage dedup key)
// ---------------------------------------------------------------------------

/**
 * The repro identity: FNV-1a over the canonical JSON of the
 * repro-defining fields — version, platform, the top error signature,
 * the top error name, the outline's tag shape and the settings digest
 * keys + values. `generatedAt` and `byteSize` are deliberately excluded,
 * so a rebuild minutes later keeps the same corpus identity, while a
 * different platform / top failure / setting diverges it.
 */
export function reproFingerprint(bundle: ReproBundle): string {
  const top = bundle.errors[0]
  const stable = {
    version: bundle.environment.extensionVersion,
    platform: bundle.environment.platform,
    topSignature: top?.signature ?? '',
    topName: top?.sample.name ?? '',
    outlineShape:
      bundle.dom.outline === null ? '' : bundle.dom.outline.split('\n').slice(0, 64).join('\n'),
    settings: bundle.settings,
    bridgeReachable: bundle.bridge.reachable,
  }
  return fnv1a64Hex(JSON.stringify(stable))
}

// ---------------------------------------------------------------------------
// The share gate (acceptance: "reviewed by the user before sharing")
// ---------------------------------------------------------------------------

export type ReproSharePlan =
  | { ok: true; reason: 'confirmed' }
  | { ok: false; reason: 'confirm-required' | 'too-large' }

/**
 * The explicit share gate: the export action IS the confirm, and the
 * preview is shown BEFORE the export (the user reviews, then submits to
 * GitHub themselves — nothing leaves the device by itself). An over-cap
 * bundle is refused even confirmed: the cap is a budget, not a suggestion.
 */
export function planReproShare(inputs: {
  confirmed: boolean
  byteSize: number
  maxBytes?: number
}): ReproSharePlan {
  if (inputs.confirmed !== true) return { ok: false, reason: 'confirm-required' }
  if (inputs.byteSize > (inputs.maxBytes ?? MAX_REPRO_BUNDLE_BYTES)) {
    return { ok: false, reason: 'too-large' }
  }
  return { ok: true, reason: 'confirmed' }
}

/**
 * The exact string the viewer previews, copies and downloads: the pretty
 * envelope JSON with one final path scrub over the serialization (the
 * M5 `serializeDiagnostics` discipline — a canary can survive only if it
 * defeats the builder AND this last pass).
 */
export function serializeReproBundle(bundle: ReproBundle): string {
  return scrubPaths(JSON.stringify(bundle, null, 2))
}

// ---------------------------------------------------------------------------
// The reviewed Markdown render (the human-readable artifact)
// ---------------------------------------------------------------------------

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

/**
 * The reviewed Markdown report over the envelope: the environment block,
 * the DOM section (honestly 'unavailable' when no outline was captured),
 * one section per error group, the settings digest and the corpus
 * fingerprint. Every line came through the sanitizers above, so the
 * canaries structurally cannot appear (the unit suite pins it).
 */
export function renderReproBundleMarkdown(bundle: ReproBundle): string {
  const lines: string[] = [
    '# Vexel repro bundle',
    '',
    'Generated by the Vexel crash viewer — reviewed and submitted manually.',
    '',
    '## Envelope',
    '',
    '- format: ' + bundle.format,
    '- fingerprint: `' + bundle.fingerprint + '`',
    '- generatedAt: ' + iso(bundle.environment.generatedAt),
    '- vexel-extension: ' + bundle.environment.extensionVersion,
    '- userAgent: ' + bundle.environment.userAgent,
    '- platform: ' + bundle.environment.platform,
    '- locale: ' + bundle.environment.locale,
    '- bridge reachable: ' +
      (bundle.bridge.reachable === null ? 'unknown' : String(bundle.bridge.reachable)),
    '',
    '## Page state (sanitized DOM outline)',
    '',
    bundle.dom.outline === null ? 'No page outline was captured.' : '```',
  ]
  if (bundle.dom.outline !== null) {
    lines.push(bundle.dom.outline, '```')
  }
  lines.push('', '## Captured errors (' + String(bundle.errors.length) + ' groups)', '')
  for (const group of bundle.errors) {
    lines.push(
      '### ' + group.sample.name + ' — × ' + String(group.count),
      '',
      '- first: ' + iso(group.firstAt),
      '- last: ' + iso(group.lastAt),
      '- scope: ' + group.sample.scope,
      '- signature: `' + group.signature.slice(0, 300) + '`',
      '',
      'Sample message:',
      '',
      group.sample.message,
      ''
    )
    if (group.sample.stack !== '')
      lines.push('Sample stack:', '', '```', group.sample.stack, '```', '')
  }
  lines.push('', '## Settings digest', '')
  const keys = Object.keys(bundle.settings).sort()
  if (keys.length === 0) lines.push('No scalar settings to report.', '')
  for (const key of keys) {
    lines.push('- ' + key + ': ' + String(bundle.settings[key]))
  }
  return scrubPaths(lines.join('\n').replace(/\n{3,}/g, '\n\n'))
}
