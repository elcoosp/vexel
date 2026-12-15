/**
 * core/deep-links — the M147 `web+vexel://` deep links (pure half).
 *
 * M147 (milestones/M147.md) scope, quoted verbatim:
 *   - "Protocol handler registration and parsing with strict schema."
 *   - "Review dialog showing exactly what will be installed."
 *   - "Signed link option for verified publishers."
 *   - "Link generator in UI."
 *   - "Abuse protections (no auto-install)."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Links never install without review." — structural: parse NEVER
 *     returns an install command. The only install path is
 *     planDeepLinkReview → confirmDeepLinkInstall with the exact payload
 *     fingerprint, and a stale or swapped link refuses
 *     (FINGERPRINT_MISMATCH). Nothing here "runs" a link; the handlers
 *     route the typed action into the existing trust paths (M23 skill
 *     review, the pack storage, the workflow import).
 *   - "Malformed links rejected." — every malformed shape has a named
 *     refusal reason; unknown query params (an `auto=1` knob cannot
 *     exist) are refused, not ignored.
 *   - "Generated links round-trip." — buildDeepLink validates the payload
 *     BEFORE encoding, so a generator never emits a link the parser
 *     refuses, and build → parse restores the exact payload text.
 *
 * Design decisions (ADR 0110): one scheme (`web+vexel`), one action
 * (`import`), three payload kinds (skill / pack / workflow), each
 * validated through the EXISTING spec parsers (M88 parseSkillV2, M45
 * validateContextPack, M95 parseWorkflow) — the link is a transport, not
 * a second schema. The signed-link option reuses the M15 bridge-auth
 * HMAC (the M90 publisher-manifest trust shape: canonical string, key
 * ids, rotation) — zero new crypto, zero new dependencies. The payload
 * rides as base64url (URL-safe, unpadded); size caps keep links inside
 * practical URL limits per kind. The fingerprint is a deterministic
 * FNV-1a 32-bit over the transported payload — a review-dialog token,
 * not a security boundary (the signature is).
 *
 * Pure orchestration only: no `node:` imports, no DOM — the keys are
 * injected, the crypto is the Web Crypto seam bridge-auth already uses.
 */

import {
  b64urlDecode,
  b64urlEncode,
  importHmacKey,
  signBridgeRequest,
  verifyBridgeSignature,
} from './bridge-auth.ts'
import { validateContextPack, type ContextPackV1 } from './context-pack.ts'
import { parseSkillV2, type SkillV2Meta } from './skills-v2.ts'
import { parseWorkflow, type WorkflowV1 } from './workflow.ts'
import type { RegistryPublisherKey } from './skill-registry.ts'

// ---------------------------------------------------------------------------
// The scheme — "Protocol handler registration and parsing with strict schema."
// ---------------------------------------------------------------------------

export const DEEP_LINK_SCHEME = 'web+vexel'
export const DEEP_LINK_IMPORT_ACTION = 'import'
export const DEEP_LINK_KINDS = ['skill', 'pack', 'workflow'] as const

export type DeepLinkKind = (typeof DEEP_LINK_KINDS)[number]

/** Decoded-payload caps per kind — links stay inside practical URL limits. */
export const DEEP_LINK_PAYLOAD_LIMIT_BYTES: Record<DeepLinkKind, number> = {
  skill: 32 * 1024,
  pack: 64 * 1024,
  workflow: 32 * 1024,
}

export const DEEP_LINK_SIG_VERSION = 1

/** The link's import URL for one kind (the registration surface). */
export function deepLinkImportUrl(kind: DeepLinkKind): string {
  return DEEP_LINK_SCHEME + '://' + DEEP_LINK_IMPORT_ACTION + '/' + kind
}

// ---------------------------------------------------------------------------
// The parser — strict, fail-closed, named refusals
// ---------------------------------------------------------------------------

export type DeepLinkParseReason =
  | 'MALFORMED_URL'
  | 'BAD_SCHEME'
  | 'BAD_KIND'
  | 'MISSING_PAYLOAD'
  | 'DUPLICATE_PARAM'
  | 'UNKNOWN_PARAM'
  | 'PAYLOAD_TOO_LARGE'
  | 'BAD_ENCODING'
  | 'SCHEMA_INVALID'
  | 'SIGNATURE_INCOMPLETE'
  | 'BAD_ALGORITHM'
  | 'UNKNOWN_KEY'
  | 'BAD_SIGNATURE'

export type DeepLinkParseVerdict =
  | { readonly ok: true; readonly link: ParsedDeepLink }
  | { readonly ok: false; readonly reason: DeepLinkParseReason; readonly message: string }

/** One parsed, schema-valid deep link (the review input). */
export interface ParsedDeepLink {
  readonly kind: DeepLinkKind
  /** The decoded payload bytes (size-capped). */
  readonly payloadBytes: Uint8Array
  /** The exact transported base64url (the fingerprint source). */
  readonly payloadB64: string
  /** The strict-decoded UTF-8 payload text. */
  readonly payloadText: string
  /** 'signed' only after a verified HMAC against the trusted keys. */
  readonly verification: 'signed' | 'unsigned'
  readonly keyId?: string
  /** Present for kind 'skill' (the M88 meta). */
  readonly skill?: SkillV2Meta
  /** Present for kind 'pack' (the M45 pack). */
  readonly pack?: ContextPackV1
  /** Present for kind 'workflow' (the M95 workflow). */
  readonly workflow?: WorkflowV1
}

const utf8 = new TextEncoder()
const strictUtf8 = new TextDecoder('utf-8', { fatal: true })
const PAYLOAD_B64_RE = /^[A-Za-z0-9_-]+$/
const KIND_PATH_RE = /^\/(skill|pack|workflow)$/
const ALLOWED_PARAMS: ReadonlySet<string> = new Set(['p', 's', 'k'])

/** The exact string a deep-link HMAC covers (the M15/M90 canonical shape). */
export function canonicalDeepLinkString(kind: DeepLinkKind, payloadB64: string): string {
  return [String(DEEP_LINK_SIG_VERSION), kind, payloadB64].join('\n')
}

/**
 * Wire-safe signature transport: bridge-auth's HMAC is standard base64 —
 * its `+`, `/` and `=` padding corrupt inside a URL query (a `+` decodes
 * to a space). The link carries the base64url form; verify decodes back.
 * The canonical string is untouched — only the transport encoding.
 */
function signatureToUrlSafe(signature: string): string {
  return signature.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function signatureFromUrlSafe(signature: string): string {
  const std = signature.replace(/-/g, '+').replace(/_/g, '/')
  return std + '='.repeat((4 - (std.length % 4)) % 4)
}

/** Sign one link payload (the generator's signed option and the vectors). */
export async function signDeepLinkPayload(
  kind: DeepLinkKind,
  payloadB64: string,
  keyId: string,
  material: Uint8Array
): Promise<{ readonly signature: string; readonly keyId: string }> {
  const key = await importHmacKey(material)
  const signature = await signBridgeRequest(key, canonicalDeepLinkString(kind, payloadB64))
  return { signature: signatureToUrlSafe(signature), keyId }
}

/** The shared refusal shape (structurally a member of both verdicts). */
type DeepLinkRefusal = {
  readonly ok: false
  readonly reason: DeepLinkParseReason
  readonly message: string
}

function refuse(reason: DeepLinkParseReason, message: string): DeepLinkRefusal {
  return { ok: false, reason, message }
}

/** The kind-specific parsed artifact (tagged — the meta/pack/workflow value). */
type PayloadArtifact =
  | { readonly kind: 'skill'; readonly skill: SkillV2Meta }
  | { readonly kind: 'pack'; readonly pack: ContextPackV1 }
  | { readonly kind: 'workflow'; readonly workflow: WorkflowV1 }

/** Validate one payload text against its kind's EXISTING spec parser. */
function validatePayload(
  kind: DeepLinkKind,
  text: string
):
  | { readonly ok: true; readonly artifact: PayloadArtifact }
  | { readonly ok: false; readonly message: string } {
  if (kind === 'skill') {
    const parsed = parseSkillV2(text, 'deep-link')
    if (!parsed.ok) {
      const first = parsed.violations[0]
      const at = first === undefined ? '' : first.field === '' ? '' : first.field + ': '
      return {
        ok: false,
        message: 'skill payload rejected: ' + at + (first?.reason ?? 'invalid skill'),
      }
    }
    return { ok: true, artifact: { kind: 'skill', skill: parsed.meta } }
  }
  if (kind === 'pack') {
    let doc: unknown
    try {
      doc = JSON.parse(text)
    } catch {
      return { ok: false, message: 'pack payload is not valid JSON' }
    }
    try {
      return { ok: true, artifact: { kind: 'pack', pack: validateContextPack(doc) } }
    } catch (error) {
      return {
        ok: false,
        message:
          'pack payload rejected: ' + (error instanceof Error ? error.message : String(error)),
      }
    }
  }
  const parsed = parseWorkflow(text)
  if (!parsed.ok) {
    const first = parsed.violations[0]
    const at = first === undefined ? '' : first.field === '' ? '' : first.field + ': '
    return {
      ok: false,
      message: 'workflow payload rejected: ' + at + (first?.reason ?? 'invalid workflow'),
    }
  }
  return { ok: true, artifact: { kind: 'workflow', workflow: parsed.workflow } }
}

/**
 * Parse one `web+vexel://` link. Fail-closed at every layer: URL →
 * scheme → action/kind → params → encoding → size → schema → signature.
 * A parsed link is REVIEW MATERIAL — never an install command.
 */
export async function parseDeepLink(
  raw: string,
  keys?: readonly RegistryPublisherKey[]
): Promise<DeepLinkParseVerdict> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return refuse('MALFORMED_URL', 'link is not a parseable URL')
  }
  if (url.protocol !== DEEP_LINK_SCHEME + ':') {
    return refuse(
      'BAD_SCHEME',
      'expected the ' + DEEP_LINK_SCHEME + ':// scheme — got ' + url.protocol
    )
  }
  if (url.hostname !== DEEP_LINK_IMPORT_ACTION) {
    return refuse('BAD_KIND', 'unknown deep-link action ' + JSON.stringify(url.hostname))
  }
  const kindMatch = KIND_PATH_RE.exec(url.pathname)
  if (kindMatch === null) {
    return refuse(
      'BAD_KIND',
      'unknown deep-link kind ' +
        JSON.stringify(url.pathname) +
        ' — expected /skill, /pack or /workflow'
    )
  }
  const kind = kindMatch[1] as DeepLinkKind

  // Params: p exactly once, s/k both-or-neither exactly once each,
  // ANYTHING ELSE is refused (no auto-install knobs exist).
  const counts = new Map<string, number>()
  for (const [name] of url.searchParams) counts.set(name, (counts.get(name) ?? 0) + 1)
  for (const name of counts.keys()) {
    if (!ALLOWED_PARAMS.has(name)) {
      return refuse(
        'UNKNOWN_PARAM',
        'unknown link parameter ' +
          JSON.stringify(name) +
          ' — links carry payload and signature only'
      )
    }
  }
  const pCount = counts.get('p') ?? 0
  if (pCount === 0) return refuse('MISSING_PAYLOAD', 'link carries no payload parameter')
  if (pCount > 1) return refuse('DUPLICATE_PARAM', 'link carries more than one payload parameter')
  const sCount = counts.get('s') ?? 0
  const kCount = counts.get('k') ?? 0
  if (sCount > 0 !== kCount > 0 || sCount > 1 || kCount > 1) {
    return refuse(
      'SIGNATURE_INCOMPLETE',
      'signature needs exactly one s= and one k= parameter together'
    )
  }

  const payloadB64 = url.searchParams.get('p') ?? ''
  if (payloadB64 === '') {
    return refuse('MISSING_PAYLOAD', 'link carries an empty payload parameter')
  }
  if (!PAYLOAD_B64_RE.test(payloadB64)) {
    return refuse('BAD_ENCODING', 'payload is not unpadded base64url')
  }
  let payloadBytes: Uint8Array
  try {
    payloadBytes = b64urlDecode(payloadB64)
  } catch {
    return refuse('BAD_ENCODING', 'payload is not valid base64')
  }
  if (payloadBytes.byteLength > DEEP_LINK_PAYLOAD_LIMIT_BYTES[kind]) {
    return refuse(
      'PAYLOAD_TOO_LARGE',
      'payload of ' +
        String(payloadBytes.byteLength) +
        ' bytes exceeds the ' +
        String(DEEP_LINK_PAYLOAD_LIMIT_BYTES[kind]) +
        ' byte cap for ' +
        kind +
        ' links'
    )
  }
  let payloadText: string
  try {
    payloadText = strictUtf8.decode(payloadBytes)
  } catch {
    return refuse('BAD_ENCODING', 'payload is not valid UTF-8')
  }

  // Auth BEFORE schema: a signed link's signature is verified over the
  // canonical (kind, payload) binding before its content is parsed —
  // hostile payloads answer the auth failure, not a schema detail.
  let verification: 'signed' | 'unsigned' = 'unsigned'
  let keyId: string | undefined
  if (sCount === 1) {
    const sigParam = url.searchParams.get('s') ?? ''
    keyId = url.searchParams.get('k') ?? ''
    const key = (keys ?? []).find((k) => k.keyId === keyId)
    if (key === undefined) {
      return refuse('UNKNOWN_KEY', 'signature key id ' + JSON.stringify(keyId) + ' is not trusted')
    }
    const hmacKey = await importHmacKey(key.material)
    const ok = await verifyBridgeSignature(
      hmacKey,
      canonicalDeepLinkString(kind, payloadB64),
      signatureFromUrlSafe(sigParam)
    )
    if (!ok) return refuse('BAD_SIGNATURE', 'link signature does not cover this payload and kind')
    verification = 'signed'
  }

  const validated = validatePayload(kind, payloadText)
  if (!validated.ok) return refuse('SCHEMA_INVALID', validated.message)

  const artifact = validated.artifact
  const link: ParsedDeepLink = {
    kind,
    payloadBytes,
    payloadB64,
    payloadText,
    verification,
    keyId: verification === 'signed' ? keyId : undefined,
    skill: artifact.kind === 'skill' ? artifact.skill : undefined,
    pack: artifact.kind === 'pack' ? artifact.pack : undefined,
    workflow: artifact.kind === 'workflow' ? artifact.workflow : undefined,
  }
  return { ok: true, link }
}

// ---------------------------------------------------------------------------
// The review plan — "Review dialog showing exactly what will be installed."
// ---------------------------------------------------------------------------

/** Deterministic FNV-1a 32-bit over the transported payload (review token). */
export function deepLinkFingerprint(payloadB64: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < payloadB64.length; i++) {
    hash ^= payloadB64.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** One row of the review dialog (what will be installed, exactly). */
export interface DeepLinkReviewRow {
  readonly label: string
  readonly value: string
}

export interface DeepLinkReviewPlan {
  readonly kind: DeepLinkKind
  /** The installed identity: skill name / pack id / workflow id. */
  readonly name: string
  /** The human line the dialog renders under the name. */
  readonly label: string
  readonly version?: string
  /** Capability tokens the payload asks for (skills only). */
  readonly requires: readonly string[]
  readonly sizeBytes: number
  readonly verification: 'signed' | 'unsigned'
  readonly keyId?: string
  /** The review fingerprint the confirm must echo (deepLinkFingerprint). */
  readonly fingerprint: string
  /** Unsigned provenance, capability requests, and future abuse notes. */
  readonly warnings: readonly string[]
}

/** The review-model row builder per kind (the dialog's data source). */
export function planDeepLinkReview(link: ParsedDeepLink): DeepLinkReviewPlan {
  const warnings: string[] = []
  let name = ''
  let label = ''
  let version: string | undefined
  let requires: readonly string[] = []
  if (link.kind === 'skill' && link.skill !== undefined) {
    name = link.skill.name
    label = link.skill.description
    version = link.skill.version
    requires = link.skill.requires ?? []
  } else if (link.kind === 'pack' && link.pack !== undefined) {
    name = link.pack.id
    label = link.pack.name
  } else if (link.kind === 'workflow' && link.workflow !== undefined) {
    name = link.workflow.id
    label = link.workflow.name
  }
  if (link.verification === 'unsigned') {
    warnings.push('unsigned link — provenance is unverified; review the payload before installing')
  }
  if (requires.length > 0) {
    warnings.push('requests capabilities: ' + requires.join(', '))
  }
  return {
    kind: link.kind,
    name,
    label,
    version,
    requires,
    sizeBytes: link.payloadBytes.byteLength,
    verification: link.verification,
    keyId: link.keyId,
    fingerprint: deepLinkFingerprint(link.payloadB64),
    warnings,
  }
}

/** The dialog's exact rows (label/value pairs, no implicit content). */
export function deepLinkReviewRows(plan: DeepLinkReviewPlan): readonly DeepLinkReviewRow[] {
  const rows: DeepLinkReviewRow[] = [
    { label: 'Type', value: plan.kind },
    { label: 'Name', value: plan.name },
    { label: 'Description', value: plan.label },
    { label: 'Size', value: String(plan.sizeBytes) + ' bytes' },
    {
      label: 'Signature',
      value:
        plan.verification === 'signed'
          ? 'verified (key ' + (plan.keyId ?? '') + ')'
          : 'unsigned — unverified provenance',
    },
  ]
  if (plan.version !== undefined) rows.splice(2, 0, { label: 'Version', value: plan.version })
  if (plan.requires.length > 0) {
    rows.push({ label: 'Capabilities', value: plan.requires.join(', ') })
  }
  return rows
}

// ---------------------------------------------------------------------------
// The confirm gate — "Links never install without review."
// ---------------------------------------------------------------------------

/** The typed install action the handlers route after an explicit confirm. */
export type DeepLinkAction =
  | { readonly route: 'skill-install'; readonly name: string; readonly payloadB64: string }
  | { readonly route: 'pack-import'; readonly pack: ContextPackV1; readonly payloadB64: string }
  | {
      readonly route: 'workflow-import'
      readonly workflow: WorkflowV1
      readonly payloadB64: string
    }

export type DeepLinkConfirmVerdict =
  | { readonly ok: true; readonly action: DeepLinkAction }
  | {
      readonly ok: false
      readonly reason: 'FINGERPRINT_MISMATCH' | 'UNKNOWN_KIND'
      readonly message: string
    }

/**
 * The ONLY bridge from a reviewed link to an install action. The confirm
 * must echo the reviewed fingerprint AND the link must be the exact
 * reviewed payload and kind — a stale plan, a swapped link or a guessed
 * fingerprint refuses (FINGERPRINT_MISMATCH). Never called by parse.
 */
export function confirmDeepLinkInstall(
  plan: DeepLinkReviewPlan,
  link: ParsedDeepLink,
  confirm: { readonly fingerprint: string }
): DeepLinkConfirmVerdict {
  const reviewed = deepLinkFingerprint(link.payloadB64)
  if (
    confirm.fingerprint !== plan.fingerprint ||
    plan.fingerprint !== reviewed ||
    plan.kind !== link.kind
  ) {
    return {
      ok: false,
      reason: 'FINGERPRINT_MISMATCH',
      message: 'the confirm does not match the reviewed payload — review the link again',
    }
  }
  if (link.kind === 'skill' && link.skill !== undefined) {
    return {
      ok: true,
      action: { route: 'skill-install', name: link.skill.name, payloadB64: link.payloadB64 },
    }
  }
  if (link.kind === 'pack' && link.pack !== undefined) {
    return {
      ok: true,
      action: { route: 'pack-import', pack: link.pack, payloadB64: link.payloadB64 },
    }
  }
  if (link.kind === 'workflow' && link.workflow !== undefined) {
    return {
      ok: true,
      action: { route: 'workflow-import', workflow: link.workflow, payloadB64: link.payloadB64 },
    }
  }
  return { ok: false, reason: 'UNKNOWN_KIND', message: 'link kind has no install route' }
}

// ---------------------------------------------------------------------------
// The generator — "Link generator in UI." + round-trip guarantee
// ---------------------------------------------------------------------------

export interface DeepLinkBuildInput {
  readonly kind: DeepLinkKind
  /** UTF-8 payload text (a SKILL.md, a pack JSON, a workflow JSON). */
  readonly payloadText: string
  /** The signed-link option: sign with a trusted publisher key. */
  readonly sign?: { readonly keyId: string; readonly material: Uint8Array }
}

export type DeepLinkBuildVerdict =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: DeepLinkParseReason; readonly message: string }

/**
 * Build one deep link. The payload is validated BEFORE encoding — a
 * generator never emits a link the parser refuses. Output is
 * deterministic for the same input (stable share links).
 */
export async function buildDeepLink(input: DeepLinkBuildInput): Promise<DeepLinkBuildVerdict> {
  const validated = validatePayload(input.kind, input.payloadText)
  if (!validated.ok) return refuse('SCHEMA_INVALID', validated.message)
  const payloadBytes = utf8.encode(input.payloadText)
  if (payloadBytes.byteLength > DEEP_LINK_PAYLOAD_LIMIT_BYTES[input.kind]) {
    return refuse('PAYLOAD_TOO_LARGE', 'payload exceeds the ' + input.kind + ' link cap')
  }
  const payloadB64 = b64urlEncode(payloadBytes)
  let url = deepLinkImportUrl(input.kind) + '?p=' + payloadB64
  if (input.sign !== undefined) {
    const sig = await signDeepLinkPayload(
      input.kind,
      payloadB64,
      input.sign.keyId,
      input.sign.material
    )
    url += '&s=' + sig.signature + '&k=' + sig.keyId
  }
  return { ok: true, url }
}
