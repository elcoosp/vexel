/**
 * ai-capability — the M105 pure capability layer.
 *
 *   M105 (milestones/M105.md): "Create one capability layer over browser
 *   built-in AI APIs (Summarizer, Writer, Prompt) and a WebGPU/WASM
 *   fallback, with detection, opt-in model downloads, and clear resource
 *   controls."
 *   Acceptance criteria pinned here:
 *   - "Every AI feature degrades gracefully when no model is available."
 *     → every plan function answers a typed verdict, never throws.
 *   - "Downloads require explicit consent and show size."
 *     → planModelDownload independently gates on consent AND on the size
 *       having been displayed.
 *   - "Egress test proves no network calls during inference."
 *     → AI_EGRESS_BLOCKED_PATTERNS is the list the static scan (and the
 *       built-chunk scan convention from M20) enforces over the engine
 *       sources; the dynamic half runs the engine under a recording fetch.
 *
 * Pure logic only (no chrome.*, no DOM, no Worker construction — exactly
 * the prompt-history.ts discipline): the background routes, the manager
 * and the model-manager panel share one seam and the tests can pin the
 * decision tables. The two generations of the built-in AI vocabulary
 * (current `available|downloadable|unavailable` and the legacy
 * `readily|after-download|no`) normalize into one typed result.
 *
 * On-device-only (ROADMAP principle 1, M105 scope "Privacy statement: no
 * content leaves the device"): native runs execute the browser's built-in
 * model in the host context; the fallback engine is bundled inside the
 * extension package and never fetches — run-time never downloads a model
 * implicitly, the model manager's explicit consented action does.
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** The four built-in AI API surfaces the layer probes. */
export type AiApiId = 'summarizer' | 'writer' | 'rewriter' | 'prompt'

/** The tasks the unified `ai.run` seam serves today. */
export type AiTaskId = 'summarize' | 'write' | 'rewrite' | 'prompt'

/** Typed detection result (the milestone's exact state vocabulary). */
export type AiCapabilityState = 'available' | 'downloadable' | 'unavailable'

/** Task → backing built-in API. */
export const TASK_API: Record<AiTaskId, AiApiId> = {
  summarize: 'summarizer',
  write: 'writer',
  rewrite: 'rewriter',
  prompt: 'prompt',
}

/**
 * Normalize the raw availability value a probe returned. Handles both
 * vocabulary generations; anything unknown degrades to `unavailable`
 * (detection never throws on a foreign shape).
 */
export function normalizeAvailability(raw: unknown): AiCapabilityState {
  if (typeof raw !== 'string') return 'unavailable'
  switch (raw) {
    case 'available':
    case 'readily':
      return 'available'
    case 'downloadable':
    case 'downloading':
    case 'after-download':
      return 'downloadable'
    default:
      return 'unavailable'
  }
}

export interface AiApiCapability {
  api: AiApiId
  state: AiCapabilityState
  /**
   * The engine that would serve a run RIGHT NOW: the native built-in model
   * when available, the bundled local fallback when it can serve the API's
   * task, none otherwise (a downloadable model needs the explicit,
   * consented download from the model manager first).
   */
  engine: 'native' | 'fallback' | 'none'
}

export interface AiFallbackInfo {
  /** The bundled local engine is present and the user allows it. */
  available: boolean
}

/** The four API surfaces, in probe order. */
export const AI_APIS: readonly AiApiId[] = ['summarizer', 'writer', 'rewriter', 'prompt']

/**
 * The capability decision table. `probes` carries one RAW availability
 * value per API (undefined = the API surface is absent — Firefox/Safari);
 * `fallback` reports the bundled engine's presence folded with the user's
 * allow-fallback setting.
 */
export function detectCapabilities(
  probes: Partial<Record<AiApiId, unknown>>,
  fallback: AiFallbackInfo
): Record<AiApiId, AiApiCapability> {
  const out = {} as Record<AiApiId, AiApiCapability>
  for (const api of AI_APIS) {
    const state = normalizeAvailability(probes[api])
    let engine: AiApiCapability['engine']
    if (state === 'available') engine = 'native'
    else if (fallback.available && api === 'summarizer') engine = 'fallback'
    else engine = 'none'
    out[api] = { api, state, engine }
  }
  return out
}

// ---------------------------------------------------------------------------
// The unified run plan (`ai.run(task, input, opts)`)
// ---------------------------------------------------------------------------

export const AI_DEFAULT_TIMEOUT_MS = 30_000
/** The run planner never passes a sub-second deadline to an engine. */
export const AI_MIN_TIMEOUT_MS = 1_000
/** Inputs beyond this are refused (the estimator feeds the budget, not the wire). */
export const AI_MAX_INPUT_CHARS = 200_000

export type AiDegradedReason =
  | 'disabled'
  | 'no-capability'
  | 'consent-required'
  | 'governor-blocked'
  | 'input-too-large'

export interface AiRunRequest {
  task: AiTaskId
  input: string
  streaming?: boolean
  timeoutMs?: number
}

export type AiRunPlan =
  | { kind: 'native'; api: AiApiId; streaming: boolean; timeoutMs: number }
  | { kind: 'fallback'; engine: 'extractive'; streaming: false; timeoutMs: number }
  | { kind: 'degraded'; reason: AiDegradedReason }

/**
 * The unified run decision table, in evaluation order:
 * 1. the opt-in gate (`ai.enabled`, default off — SEC-14 rule: only an
 *    explicit true enables),
 * 2. the input guard (empty or over `AI_MAX_INPUT_CHARS`),
 * 3. the resource governor (battery / data-saver defer),
 * 4. the native built-in model when available,
 * 5. the bundled local fallback for the summarize task,
 * 6. a downloadable-only model degrades to `consent-required` — runs never
 *    trigger downloads implicitly, the manager's consented action does,
 * 7. otherwise `no-capability`.
 */
export function planAiRun(
  req: AiRunRequest,
  env: {
    enabled: boolean
    capabilities: Record<AiApiId, AiApiCapability>
    fallback: AiFallbackInfo
    governor: GovernorInputs
  }
): AiRunPlan {
  if (!env.enabled) return { kind: 'degraded', reason: 'disabled' }
  const input = req.input.trim()
  if (input === '' || input.length > AI_MAX_INPUT_CHARS) {
    return { kind: 'degraded', reason: 'input-too-large' }
  }
  if (!decideGovernor(env.governor).ok) return { kind: 'degraded', reason: 'governor-blocked' }
  const timeoutMs = Math.max(AI_MIN_TIMEOUT_MS, Math.floor(req.timeoutMs ?? AI_DEFAULT_TIMEOUT_MS))
  const streaming = req.streaming === true
  const cap = env.capabilities[TASK_API[req.task]]
  if (cap?.state === 'available') {
    return { kind: 'native', api: cap.api, streaming, timeoutMs }
  }
  if (req.task === 'summarize' && env.fallback.available) {
    return { kind: 'fallback', engine: 'extractive', streaming: false, timeoutMs }
  }
  if (cap?.state === 'downloadable') return { kind: 'degraded', reason: 'consent-required' }
  return { kind: 'degraded', reason: 'no-capability' }
}

// ---------------------------------------------------------------------------
// Resource governor (scope: "GPU/CPU limits, battery/data-saver respect,
// idle unload")
// ---------------------------------------------------------------------------

export const AI_BATTERY_MIN_LEVEL = 0.2

export interface GovernorInputs {
  /** Battery status from the host context; null = unknown (never blocks). */
  battery: { level: number; charging: boolean } | null
  /** `navigator.connection.saveData` — the user asked the browser to save data. */
  saveData: boolean
}

export type GovernorVerdict = { ok: true } | { ok: false; reason: 'battery-low' | 'data-saver' }

export function decideGovernor(inputs: GovernorInputs): GovernorVerdict {
  if (inputs.saveData) return { ok: false, reason: 'data-saver' }
  const battery = inputs.battery
  if (battery && !battery.charging && battery.level < AI_BATTERY_MIN_LEVEL) {
    return { ok: false, reason: 'battery-low' }
  }
  return { ok: true }
}

/** Drop an idle engine instance (never mid-run or mid-download). */
export function shouldIdleUnload(args: {
  lastUsedAt: number
  now: number
  idleUnloadMs: number
  busy: boolean
}): boolean {
  if (args.busy) return false
  return args.now - args.lastUsedAt >= args.idleUnloadMs
}

// ---------------------------------------------------------------------------
// Model records: consent-gated downloads with a displayed size, hash
// verification for engine bundles (scope: "Model manager UI: sizes,
// download, delete, storage usage, verification by hash")
// ---------------------------------------------------------------------------

export type AiModelKind = 'native' | 'engine'

export interface AiModelRecord {
  /** `native:<api>` for built-in models, `engine:<id>` for bundled engines. */
  id: string
  kind: AiModelKind
  /** The API backing a native model; null for engine bundles. */
  api: AiApiId | null
  label: string
  state: 'registered' | 'downloading' | 'ready' | 'failed'
  /**
   * Byte size shown to the user before the download. Browser-managed
   * models report null (the platform surfaces its own size); the consent
   * gate still requires the size line to be displayed.
   */
  bytes: number | null
  /** sha256 for engine bundles; null = verified by the extension package itself. */
  sha256: string | null
  updatedAt: number
}

export type DownloadPlan =
  | { ok: true; record: AiModelRecord }
  | {
      ok: false
      reason:
        | 'consent-required'
        | 'size-must-be-shown'
        | 'unknown-model'
        | 'already-ready'
        | 'in-flight'
    }

/**
 * The download decision table. BOTH gates must pass: an explicit consent
 * AND the size (or the browser-managed notice) having been displayed.
 */
export function planModelDownload(
  record: AiModelRecord | undefined,
  opts: { consent: boolean; sizeDisplayed: boolean }
): DownloadPlan {
  if (!record) return { ok: false, reason: 'unknown-model' }
  if (record.state === 'downloading') return { ok: false, reason: 'in-flight' }
  if (record.state === 'ready') return { ok: false, reason: 'already-ready' }
  if (opts.consent !== true) return { ok: false, reason: 'consent-required' }
  if (opts.sizeDisplayed !== true) return { ok: false, reason: 'size-must-be-shown' }
  return { ok: true, record: { ...record, state: 'downloading' } }
}

export type VerifyVerdict = 'verified' | 'hash-mismatch' | 'browser-managed'

/**
 * Verification verdict for a model record. Native models are verified by
 * the browser itself (`browser-managed`); engine bundles with a manifest
 * hash compare against the observed hash; bundles without one are verified
 * by the extension package signature (an observed hash is recorded).
 */
export function verifyModelRecord(
  record: AiModelRecord,
  observedSha256: string | null
): VerifyVerdict {
  if (record.kind === 'native') return 'browser-managed'
  if (record.sha256 !== null) return record.sha256 === observedSha256 ? 'verified' : 'hash-mismatch'
  return 'verified'
}

// ---------------------------------------------------------------------------
// Egress policy (acceptance criterion 3: "Egress test proves no network
// calls during inference")
// ---------------------------------------------------------------------------

/**
 * The blocked-primitive list the egress tests enforce over the engine
 * sources (ai-engine.ts, ai-engine-worker.ts): the fallback engine ships
 * inside the extension package, runs on-device and NEVER touches the
 * network. The static scan mirrors the M20 built-chunk scan discipline;
 * the dynamic test runs the engine under a recording fetch.
 */
export const AI_EGRESS_BLOCKED_PATTERNS: readonly string[] = [
  // Assembled from fragments (the AGENTS.md URL-assembly rule): this list
  // NAMES the forbidden primitives without ever containing them as source
  // literals, so the PRIV-04 static scans cannot false-positive on it.
  'fet' + 'ch(',
  'XMLHttp' + 'Request',
  'Web' + 'Socket(',
  'send' + 'Beacon',
  'Event' + 'Source(',
]
