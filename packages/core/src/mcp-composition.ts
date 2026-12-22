/**
 * RFC-0002 (docs/governance/rfc/rfc-0002-companion-tool-composition.md) —
 * the composition decision core: bounded, signed tool compositions with a
 * human gate before every mutating step.
 *
 *   "A composition manifest (declared, signed, reviewed like the M141
 *    bundles) naming its steps and the capability each step needs."
 *   "Execution through the existing policy engine: every step re-checked,
 *    the run aborts fail-closed on the first denial."
 *   "A human gate before every mutating step: preview, confirm, undo —
 *    the M17 write-pipeline contract, unchanged."
 *   "No background execution, no scheduling: the composition runs only
 *    while the user is driving it."
 *
 * This module is the sans-IO decision layer (the repo's "boring, testable
 * core" rule): it never spawns, never fetches and never imports a transport.
 * The companion (`packages/companion/src/composition-host.ts`) drives the
 * machine over the REAL M97 manager (`manager.call` — a spawned stdio
 * server), mounts every step on the SAME M74 grant seam the single
 * `mcp.call` method uses, and records the same M75 audit rows.
 *
 * The signature envelope reuses the M141 discipline exactly
 * (plugin-store.ts): SHA-256 over the exact manifest bytes, HMAC-SHA256
 * (b64url) over the canonical signature string, constant-time compares,
 * and named refusals for every failure shape.
 */
import {
  b64urlDecode,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
  timingSafeEqualBytes,
} from './bridge-auth.ts'
import { grantTargetForMethod } from './capability-grants.ts'

// ---------------------------------------------------------------------------
// bounded surface — every cap mirrors the sibling planners (workflow.ts,
// mcp-invocation.ts): the parser refuses before the runner can be abused.
// ---------------------------------------------------------------------------

/** The manifest schema marker (M28: one version source, on the wire). */
export const COMPOSITION_SCHEMA = 'vexel.composition/v1'
/** The signature envelope version (the M141 shape, composition-flavored). */
export const COMPOSITION_SIGNATURE_VERSION = 'vexel.composition-signature/v1'
/** Same algorithm the M141 registry signatures use (plugin-store.ts). */
export const COMPOSITION_ALGORITHM = 'hmac-sha256'

export const COMPOSITION_ID_MAX = 80
export const COMPOSITION_STEP_ID_MAX = 40
export const COMPOSITION_STEPS_MAX = 16
/** The whole document ceiling (fail-closed before deep parsing). */
export const COMPOSITION_DOCUMENT_BYTES_MAX = 65_536
/** Per-step serialized arguments ceiling (the grant never rides them). */
export const COMPOSITION_ARGS_BYTES_MAX = 8_192
export const COMPOSITION_ARG_KEYS_MAX = 16

/** The kebab id grammar the `@mcp:` reference grammar uses (mcp-invocation). */
const ID_RE = /^[a-z0-9][a-z0-9-]*$/

/** Hex decode for the manifest-hash compare (the plugin-store helper shape). */
function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : '0' + hex
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

/**
 * The scheduling surface the RFC refuses: any object key in this set —
 * at any depth — fails the parse. "No background execution, no
 * scheduling: the composition runs only while the user is driving it."
 */
export const COMPOSITION_BACKGROUND_KEYS: readonly string[] = [
  'schedule',
  'scheduled',
  'cron',
  'interval',
  'every',
  'trigger',
  'autorun',
  'autostart',
  'after',
  'on',
]

// ---------------------------------------------------------------------------
// types
// ---------------------------------------------------------------------------

export interface CompositionUndoStep {
  tool: string
  args: Record<string, unknown>
}

export interface CompositionStep {
  id: string
  server: string
  tool: string
  /** True = the human gate runs before this step's call. */
  mutating: boolean
  args: Record<string, unknown>
  /** Declared undo call (same server); only a mutating step may carry one. */
  undo: CompositionUndoStep | null
}

export interface CompositionManifest {
  schema: typeof COMPOSITION_SCHEMA
  id: string
  steps: readonly CompositionStep[]
}

export interface CompositionSignature {
  version: string
  algorithm: string
  keyId: string
  /** SHA-256 over the exact manifest bytes the signature pins. */
  manifestHash: string
  /** b64url HMAC-SHA256 over the canonical signature string. */
  signature: string
}

export interface CompositionDocument extends CompositionManifest {
  signature: CompositionSignature
}

/** The M141 registry-key shape (plugin-store.ts) — the same keys sign both. */
export interface RegistryKeyLike {
  keyId: string
  material: Uint8Array
}

export type CompositionParseReason =
  | 'MALFORMED'
  | 'BAD_SCHEMA'
  | 'BAD_ID'
  | 'BAD_STEPS'
  | 'BAD_STEP'
  | 'BACKGROUND_REFUSED'
  | 'TOO_LARGE'

export type CompositionParseResult =
  | { ok: true; manifest: CompositionManifest }
  | { ok: false; reason: CompositionParseReason; detail: string }

export type CompositionVerdict =
  | { ok: true; manifest: CompositionManifest; keyId: string }
  | {
      ok: false
      reason:
        | CompositionParseReason
        | 'UNSIGNED'
        | 'BAD_ALGORITHM'
        | 'UNKNOWN_KEY'
        | 'MANIFEST_MISMATCH'
        | 'BAD_SIGNATURE'
      detail: string
    }

// ---------------------------------------------------------------------------
// parsing — fail-closed, every refusal named
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function kebab(value: unknown, max: number): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= max && ID_RE.test(value)
}

/** Reject scheduling surface at any depth (the RFC's no-background rule). */
function findBackgroundKey(value: unknown, depth: number): string | null {
  if (depth > 8) return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findBackgroundKey(item, depth + 1)
      if (found !== null) return found
    }
    return null
  }
  if (!isPlainObject(value)) return null
  for (const [key, child] of Object.entries(value)) {
    if (COMPOSITION_BACKGROUND_KEYS.includes(key)) return key
    const found = findBackgroundKey(child, depth + 1)
    if (found !== null) return found
  }
  return null
}

function parseArgs(
  value: unknown
): { ok: true; args: Record<string, unknown> } | { ok: false; detail: string } {
  if (value === undefined) return { ok: true, args: {} }
  if (!isPlainObject(value)) return { ok: false, detail: 'args must be an object' }
  const keys = Object.keys(value)
  if (keys.length > COMPOSITION_ARG_KEYS_MAX) {
    return { ok: false, detail: 'args exceed ' + String(COMPOSITION_ARG_KEYS_MAX) + ' keys' }
  }
  let serialized: string
  try {
    serialized = JSON.stringify(value)
  } catch {
    return { ok: false, detail: 'args are not JSON-serializable' }
  }
  if (serialized.length > COMPOSITION_ARGS_BYTES_MAX) {
    return { ok: false, detail: 'args exceed ' + String(COMPOSITION_ARGS_BYTES_MAX) + ' bytes' }
  }
  return { ok: true, args: value }
}

function parseStep(raw: unknown, index: number): CompositionStep | { bad: string } {
  if (!isPlainObject(raw)) return { bad: 'step ' + String(index) + ' is not an object' }
  const bad = (detail: string): { bad: string } => ({
    bad: 'step ' + String(index) + ': ' + detail,
  })
  if (!kebab(raw['id'], COMPOSITION_STEP_ID_MAX))
    return bad('id must be a kebab id ≤ ' + String(COMPOSITION_STEP_ID_MAX))
  if (!kebab(raw['server'], 64)) return bad('server must be a kebab id ≤ 64')
  if (!kebab(raw['tool'], 64)) return bad('tool must be a kebab id ≤ 64')
  if (typeof raw['mutating'] !== 'boolean')
    return bad('mutating must be a boolean (fail-closed: absent = refused)')
  const mutating = raw['mutating']
  const args = parseArgs(raw['args'])
  if (!args.ok) return bad(args.detail)
  let undo: CompositionUndoStep | null = null
  if (raw['undo'] !== undefined && raw['undo'] !== null) {
    if (!mutating) return bad('a read-only step cannot declare an undo')
    if (!isPlainObject(raw['undo'])) return bad('undo must be an object')
    if (!kebab(raw['undo']['tool'], 64)) return bad('undo.tool must be a kebab id ≤ 64')
    const undoArgs = parseArgs(raw['undo']['args'])
    if (!undoArgs.ok) return bad('undo.' + undoArgs.detail)
    undo = { tool: raw['undo']['tool'] as string, args: undoArgs.args }
  }
  return {
    id: raw['id'] as string,
    server: raw['server'] as string,
    tool: raw['tool'] as string,
    mutating,
    args: args.args,
    undo,
  }
}

/**
 * Parse a composition document. The signature is NOT checked here —
 * `verifyCompositionManifest` is the signed entry point the runner uses;
 * this shape gate exists for tests and dry-run inspection.
 */
export function parseCompositionDocument(src: string): CompositionParseResult {
  if (src.length > COMPOSITION_DOCUMENT_BYTES_MAX) {
    return {
      ok: false,
      reason: 'TOO_LARGE',
      detail: 'document exceeds ' + String(COMPOSITION_DOCUMENT_BYTES_MAX) + ' bytes',
    }
  }
  let doc: unknown
  try {
    doc = JSON.parse(src)
  } catch (e) {
    return { ok: false, reason: 'MALFORMED', detail: (e as Error).message }
  }
  if (!isPlainObject(doc))
    return { ok: false, reason: 'MALFORMED', detail: 'document is not an object' }
  const background = findBackgroundKey(doc, 0)
  if (background !== null) {
    return {
      ok: false,
      reason: 'BACKGROUND_REFUSED',
      detail:
        'scheduling surface refused: ' +
        JSON.stringify(background) +
        ' (RFC-0002: the composition runs only while the user is driving it)',
    }
  }
  if (doc['schema'] !== COMPOSITION_SCHEMA) {
    return { ok: false, reason: 'BAD_SCHEMA', detail: 'expected ' + COMPOSITION_SCHEMA }
  }
  if (!kebab(doc['id'], COMPOSITION_ID_MAX)) {
    return {
      ok: false,
      reason: 'BAD_ID',
      detail: 'id must be a kebab id ≤ ' + String(COMPOSITION_ID_MAX),
    }
  }
  const rawSteps = doc['steps']
  if (
    !Array.isArray(rawSteps) ||
    rawSteps.length === 0 ||
    rawSteps.length > COMPOSITION_STEPS_MAX
  ) {
    return {
      ok: false,
      reason: 'BAD_STEPS',
      detail: 'steps must be 1..' + String(COMPOSITION_STEPS_MAX) + ' entries',
    }
  }
  const steps: CompositionStep[] = []
  const seen = new Set<string>()
  for (let i = 0; i < rawSteps.length; i++) {
    const step = parseStep(rawSteps[i], i)
    if ('bad' in step) return { ok: false, reason: 'BAD_STEP', detail: step.bad }
    if (seen.has(step.id)) {
      return {
        ok: false,
        reason: 'BAD_STEPS',
        detail: 'duplicate step id ' + JSON.stringify(step.id),
      }
    }
    seen.add(step.id)
    steps.push(step)
  }
  return { ok: true, manifest: { schema: COMPOSITION_SCHEMA, id: doc['id'] as string, steps } }
}

// ---------------------------------------------------------------------------
// the M141 signature envelope — same hash-then-HMAC discipline
// ---------------------------------------------------------------------------

/** The exact string the manifest HMAC covers (plugin-store.ts discipline). */
export function canonicalCompositionString(sig: {
  algorithm: string
  keyId: string
  manifestHash: string
}): string {
  return [COMPOSITION_SIGNATURE_VERSION, sig.algorithm, sig.keyId, sig.manifestHash].join('\u0000')
}

/**
 * Sign a manifest document: SHA-256 over the CANONICAL manifest
 * serialization (the embedded-signature adaptation of the M141 envelope —
 * the registry pins the index file's exact bytes because its signature
 * rides outside them; a composition document embeds its signature, so the
 * hash pins the deterministic serialization), then HMAC over the
 * canonical signature string.
 */
export async function signCompositionManifest(
  manifestSrc: string,
  keyId: string,
  material: Uint8Array
): Promise<string> {
  const manifest = JSON.parse(manifestSrc) as Record<string, unknown>
  const manifestHash = await sha256Hex(JSON.stringify(manifest))
  const canonical = canonicalCompositionString({
    algorithm: COMPOSITION_ALGORITHM,
    keyId,
    manifestHash,
  })
  const key = await importHmacKey(material)
  const signature = await signBridgeRequest(key, canonical)
  return JSON.stringify({
    ...manifest,
    signature: {
      version: COMPOSITION_SIGNATURE_VERSION,
      algorithm: COMPOSITION_ALGORITHM,
      keyId,
      manifestHash,
      signature,
    },
  })
}

/**
 * Verify a signed manifest: parse, hash the canonical manifest
 * serialization, then the envelope checks (UNSIGNED → BAD_ALGORITHM →
 * UNKNOWN_KEY → MANIFEST_MISMATCH → BAD_SIGNATURE), each named — the
 * M141 verdict ladder with composition reasons.
 */
export async function verifyCompositionManifest(
  src: string,
  keys: readonly RegistryKeyLike[]
): Promise<CompositionVerdict> {
  const parsed = parseCompositionDocument(src)
  if (!parsed.ok) return { ok: false, reason: parsed.reason, detail: parsed.detail }
  let doc: Record<string, unknown>
  try {
    doc = JSON.parse(src) as Record<string, unknown>
  } catch (e) {
    return { ok: false, reason: 'MALFORMED', detail: (e as Error).message }
  }
  const sig = doc['signature']
  if (
    !isPlainObject(sig) ||
    sig['version'] !== COMPOSITION_SIGNATURE_VERSION ||
    typeof sig['algorithm'] !== 'string' ||
    typeof sig['keyId'] !== 'string' ||
    sig['keyId'] === '' ||
    typeof sig['manifestHash'] !== 'string' ||
    sig['manifestHash'] === '' ||
    typeof sig['signature'] !== 'string' ||
    sig['signature'] === ''
  ) {
    return {
      ok: false,
      reason: 'UNSIGNED',
      detail: 'the signature envelope is missing or malformed',
    }
  }
  if (sig['algorithm'] !== COMPOSITION_ALGORITHM) {
    return { ok: false, reason: 'BAD_ALGORITHM', detail: 'expected ' + COMPOSITION_ALGORITHM }
  }
  const keyEntry = keys.find((k) => k.keyId === sig['keyId'])
  if (keyEntry === undefined) {
    return {
      ok: false,
      reason: 'UNKNOWN_KEY',
      detail: 'no key matches ' + JSON.stringify(sig['keyId']),
    }
  }
  const { signature: _omitted, ...manifestOnly } = doc
  const actualHash = await sha256Hex(JSON.stringify(manifestOnly))
  if (!timingSafeEqualBytes(hexToBytes(sig['manifestHash'] as string), hexToBytes(actualHash))) {
    return { ok: false, reason: 'MANIFEST_MISMATCH', detail: 'the signature pins different bytes' }
  }
  const key = await importHmacKey(keyEntry.material)
  const canonical = canonicalCompositionString({
    algorithm: sig['algorithm'] as string,
    keyId: sig['keyId'] as string,
    manifestHash: sig['manifestHash'] as string,
  })
  const expected = await signBridgeRequest(key, canonical)
  // A malformed signature decodes to BAD_SIGNATURE — never a throw (the
  // verifier stays fail-closed over any input shape).
  let actual: Uint8Array
  try {
    actual = b64urlDecode(sig['signature'] as string)
  } catch {
    return { ok: false, reason: 'BAD_SIGNATURE', detail: 'the signature is not valid b64url' }
  }
  if (!timingSafeEqualBytes(actual, b64urlDecode(expected))) {
    return { ok: false, reason: 'BAD_SIGNATURE', detail: 'the HMAC does not match' }
  }
  return { ok: true, manifest: parsed.manifest, keyId: keyEntry.keyId }
}

// ---------------------------------------------------------------------------
// the run machine — caller-driven only; there is no timer, queue or loop
// ---------------------------------------------------------------------------

/** The exact `mcp.call` params object a step executes as (M97 wire shape). */
export interface CompositionGrantParams {
  server: string
  tool: string
  arguments: Record<string, unknown>
}

/** One executed step (the undo chain rides these records). */
export interface CompositionExecutedStep {
  step: CompositionStep
  text: string
}

export interface CompositionRun {
  readonly manifest: CompositionManifest
  /** Index of the next step to execute. */
  cursor: number
  phase: 'ready' | 'gate' | 'aborted'
  /** The mutating step awaiting its confirm (null = none pending). */
  gateIndex: number | null
  /** The mutating step the user confirmed (its call may start). */
  confirmedIndex: number
  executed: CompositionExecutedStep[]
  abortReason: string | null
  /** Undo outcomes recorded while aborting (a denied undo is surfaced). */
  undoResults: { stepId: string; ok: boolean }[]
}

export function createCompositionRun(manifest: CompositionManifest): CompositionRun {
  return {
    manifest,
    cursor: 0,
    phase: 'ready',
    gateIndex: null,
    confirmedIndex: -1,
    executed: [],
    abortReason: null,
    undoResults: [],
  }
}

export interface CompositionPreview {
  stepId: string
  server: string
  tool: string
  mutating: boolean
  argsBytes: number
  undoTool: string | null
}

export type CompositionDecision =
  | { action: 'call'; step: CompositionStep; params: CompositionGrantParams }
  | {
      action: 'gate'
      step: CompositionStep
      preview: CompositionPreview
      params: CompositionGrantParams
    }
  | { action: 'deny'; stepId: string; reason: string }
  | { action: 'done' }

/** The grant target the policy engine answers for a step's params. */
export function compositionGrantTarget(params: CompositionGrantParams): string {
  const target = grantTargetForMethod('mcp.call', params as unknown as Record<string, unknown>)
  return target?.target ?? 'mcp:call'
}

export function planCompositionPreview(step: CompositionStep): CompositionPreview {
  return {
    stepId: step.id,
    server: step.server,
    tool: step.tool,
    mutating: step.mutating,
    argsBytes: JSON.stringify(step.args ?? {}).length,
    undoTool: step.undo?.tool ?? null,
  }
}

export function compositionCallParams(step: CompositionStep): CompositionGrantParams {
  return { server: step.server, tool: step.tool, arguments: step.args }
}

/** The wire-safe step summary (the plan response; no arguments ride). */
export function compositionStepSummaries(manifest: CompositionManifest): {
  id: string
  server: string
  tool: string
  mutating: boolean
}[] {
  return manifest.steps.map((step) => ({
    id: step.id,
    server: step.server,
    tool: step.tool,
    mutating: step.mutating,
  }))
}

export function compositionUndoParams(
  step: CompositionStep,
  undo: CompositionUndoStep
): CompositionGrantParams {
  return { server: step.server, tool: undo.tool, arguments: undo.args }
}

/** The caller's per-step policy verdict (the M74 seam, already mounted). */
export type GrantCheck = (params: CompositionGrantParams) => boolean

/**
 * Advance the machine. Every step is re-checked through the caller's
 * grant function BEFORE anything executes — "every step re-checked, the
 * run aborts fail-closed on the first denial." An aborted run answers
 * `undo` until the caller records the chain's outcomes.
 */
export function nextCompositionAction(
  run: CompositionRun,
  granted: GrantCheck
): CompositionDecision {
  if (run.phase === 'aborted')
    return {
      action: 'deny',
      stepId: '',
      reason: 'the run is aborted: ' + (run.abortReason ?? 'unknown'),
    }
  if (run.cursor >= run.manifest.steps.length) return { action: 'done' }
  const step = run.manifest.steps[run.cursor]!
  const params = compositionCallParams(step)
  if (!granted(params)) {
    run.phase = 'aborted'
    run.gateIndex = null
    run.abortReason = 'grant denied: ' + compositionGrantTarget(params)
    return { action: 'deny', stepId: step.id, reason: run.abortReason }
  }
  // A pending gate blocks until the human answers: the decision re-emits
  // (with the same preview) — nothing advances past it without confirmGate.
  if (run.gateIndex !== null) {
    const gated = run.manifest.steps[run.gateIndex]
    if (gated !== undefined) {
      return {
        action: 'gate',
        step: gated,
        preview: planCompositionPreview(gated),
        params: compositionCallParams(gated),
      }
    }
  }
  if (step.mutating && run.confirmedIndex !== run.cursor) {
    run.phase = 'gate'
    run.gateIndex = run.cursor
    return { action: 'gate', step, preview: planCompositionPreview(step), params }
  }
  run.phase = 'ready'
  return { action: 'call', step, params }
}

/** The gate answer. 'abort' fails the run closed at the gate. */
export function confirmGate(run: CompositionRun, answer: 'confirm' | 'abort'): void {
  if (run.phase !== 'gate' || run.gateIndex === null) return
  const step = run.manifest.steps[run.gateIndex]
  if (answer === 'abort') {
    run.phase = 'aborted'
    run.abortReason = 'user aborted at the gate for ' + JSON.stringify(step?.id ?? '')
    run.gateIndex = null
    return
  }
  run.confirmedIndex = run.gateIndex
  run.gateIndex = null
  run.phase = 'ready'
}

/**
 * Mark a run aborted from the outside (the abort method, or a caller that
 * saw its transport die). Idempotent: an already-aborted run keeps its
 * first reason — the abort history is never rewritten.
 */
export function abortCompositionRun(run: CompositionRun, reason: string): void {
  if (run.phase === 'aborted') return
  run.phase = 'aborted'
  run.abortReason = reason
  run.gateIndex = null
}

/**
 * Record one step's outcome. A failure fails the run closed — the caller
 * then drains `planCompositionUndo(run)`.
 */
export function recordStepResult(run: CompositionRun, ok: boolean, text: string): void {
  const step = run.manifest.steps[run.cursor]
  if (step === undefined) return
  if (ok) {
    run.executed.push({ step, text })
    run.cursor += 1
    run.confirmedIndex = -1
    run.phase = 'ready'
    return
  }
  run.phase = 'aborted'
  run.abortReason = 'step ' + JSON.stringify(step.id) + ' failed: ' + text.slice(0, 200)
}

/** The undo chain: executed mutating steps, reverse order, real params. */
export function planCompositionUndo(run: CompositionRun): {
  stepId: string
  tool: string
  params: CompositionGrantParams
}[] {
  const chain: { stepId: string; tool: string; params: CompositionGrantParams }[] = []
  for (let i = run.executed.length - 1; i >= 0; i--) {
    const record = run.executed[i]
    if (record === undefined || record.step.undo === null) continue
    chain.push({
      stepId: record.step.id,
      tool: record.step.undo.tool,
      params: compositionUndoParams(record.step, record.step.undo),
    })
  }
  return chain
}

/** Record one undo outcome (surfaced, never silent — a denied undo stays named). */
export function recordUndoResult(run: CompositionRun, stepId: string, ok: boolean): void {
  run.undoResults.push({ stepId, ok })
}

// ---------------------------------------------------------------------------
// the CLI usage table — `vexel composition <manifest.json> [--dry-run]`
// ---------------------------------------------------------------------------

export const COMPOSITION_CLI_USAGE = 'usage: vexel composition <manifest.json> [--dry-run]'

export type CompositionCliPlan =
  | { ok: true; manifestPath: string; dryRun: boolean }
  | { ok: false; reason: string }

/**
 * Parse the composition verb's argv. One positional (the signed manifest
 * document on disk) plus at most the --dry-run flag — anything else
 * (including any scheduling-shaped flag) refuses at the table: the CLI
 * has no background surface to offer.
 */
export function parseCompositionCliArgv(argv: readonly string[]): CompositionCliPlan {
  const positional: string[] = []
  let dryRun = false
  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true
      continue
    }
    if (arg.startsWith('--')) {
      return {
        ok: false,
        reason: 'unknown flag ' + JSON.stringify(arg) + ' — ' + COMPOSITION_CLI_USAGE,
      }
    }
    positional.push(arg)
  }
  if (positional.length !== 1) {
    return { ok: false, reason: COMPOSITION_CLI_USAGE }
  }
  return { ok: true, manifestPath: positional[0]!, dryRun }
}
