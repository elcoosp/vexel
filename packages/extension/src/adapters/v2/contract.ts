/**
 * Adapter SDK v2 — the M155 contract layer.
 *
 *   M155 (milestones/M155.md): "Formalize site adapters as a documented
 *   SDK with a conformance suite and fixtures so new sites can be added
 *   safely."
 *
 * Scope pinned here (quoted verbatim):
 *   - "Interface v2 with capability flags (composer, attachments,
 *     streaming, code model, history)." → AdapterCapabilities is the
 *     five-flag vocabulary. toV2 wraps a v1 SiteAdapter and infers the
 *     flags STRUCTURALLY from the contract (an attachments()/
 *     responseModel() presence check — a shim can never claim more than
 *     its object implements); defineAdapter freezes an explicit set for
 *     v2-native adapters. The flags are the lowest-common-denominator
 *     escape hatch the milestone's risk note asks for: features consult
 *     the flags instead of feature-detecting on every call.
 *   - "Adapter health reporting standardized." → standardHealth projects
 *     every adapter's raw M7 ledger onto one AdapterHealthReport with the
 *     score bands the M7 acceptance criterion pinned (≥ 0.9 healthy on
 *     the real-DOM fixtures).
 *   - "Docs, templates and a fixture capture workflow." → the bootstrap
 *     path is defineAdapter + runConformance over the M8 fixture corpus
 *     (packages/testkit/fixtures, captured by the existing M8 workflow);
 *     docs/adapters.md carries the generated matrix section.
 *
 * The conformance runner itself lives in conformance.ts (pure
 * observational rules over the adapter's own API — the runner never
 * touches the site DOM directly); the generated matrix lives in
 * matrix.ts. This module is pure typing + the two factories: no DOM
 * access, no runtime imports beyond the v1 types.
 */
import type { AdapterHealth, SiteAdapter } from '../types.ts'

// ---------------------------------------------------------------------------
// Vocabulary — the five capability flags (M155 scope, quoted above)
// ---------------------------------------------------------------------------

export type AdapterCapabilityId =
  | 'composer'
  | 'attachments'
  | 'streaming'
  | 'code-model'
  | 'history'

export type AdapterCapabilities = Readonly<Record<AdapterCapabilityId, boolean>>

export const ADAPTER_CAPABILITY_IDS: readonly AdapterCapabilityId[] = [
  'composer',
  'attachments',
  'streaming',
  'code-model',
  'history',
]

/** Human-readable flag names for the matrix and the diagnostics. */
export const ADAPTER_CAPABILITY_LABELS: Readonly<Record<AdapterCapabilityId, string>> = {
  composer: 'composer',
  attachments: 'attachments',
  streaming: 'streaming',
  'code-model': 'code model',
  history: 'history',
}

export interface AdapterMeta {
  /** Stable adapter id (the health ledger's key; 'google-ai-mode' today). */
  id: string
  /** Display label (the matrix row). */
  label: string
  /** The frozen capability flags. */
  capabilities: AdapterCapabilities
}

export interface AdapterV2 {
  readonly meta: AdapterMeta
  /** The v1 contract — the ONLY site-DOM-aware object behind the meta. */
  readonly impl: SiteAdapter
}

function freezeCapabilities(capabilities: AdapterCapabilities): AdapterCapabilities {
  return Object.freeze({ ...capabilities })
}

/**
 * Wrap a v1 SiteAdapter into the v2 shape with the flags INFERRED from
 * the contract: composer and streaming are mandatory in v1 (true),
 * attachments and the code model ride the optional M41/M49 seams (true
 * only when the method exists), history has no v1 seam (honest false).
 */
export function toV2(impl: SiteAdapter): AdapterV2 {
  const capabilities: AdapterCapabilities = freezeCapabilities({
    composer: typeof impl.composer === 'function',
    attachments: typeof impl.attachments === 'function',
    streaming: typeof impl.isStreaming === 'function',
    'code-model': typeof impl.responseModel === 'function',
    history: false,
  })
  return { meta: { id: impl.id, label: impl.id, capabilities }, impl }
}

/**
 * The v2-native bootstrap factory (the "new adapter in a day" path):
 * declare the capabilities EXPLICITLY — the conformance suite holds the
 * declaration against the implementation ("Failures produce actionable
 * diagnostics."). The capabilities object is frozen; the returned meta is
 * frozen; lies fail the suite, never the wrapper.
 */
export function defineAdapter(
  meta: Omit<AdapterMeta, 'capabilities'> & { capabilities: AdapterCapabilities },
  impl: SiteAdapter
): AdapterV2 {
  const frozen: AdapterCapabilities = freezeCapabilities(meta.capabilities)
  return { meta: Object.freeze({ ...meta, capabilities: frozen }), impl }
}

// ---------------------------------------------------------------------------
// Standardized health (scope: "Adapter health reporting standardized.")
// ---------------------------------------------------------------------------

export type AdapterHealthBand = 'healthy' | 'degraded' | 'broken'

export interface AdapterHealthReport {
  adapter: string
  capabilities: AdapterCapabilities
  /** Whether the page was detected at the last detect() call. */
  detected: boolean
  /** resolved / attempted anchor ratio (0..1), clamped. */
  score: number
  /** The M7 band: ≥ 0.9 healthy, ≥ 0.5 degraded, else broken. */
  band: AdapterHealthBand
  /** The raw per-anchor ledger (unchanged, diagnostics-facing). */
  anchors: AdapterHealth['anchors']
}

/** The M7 acceptance threshold: "≥ 90% anchor resolution on the fixtures". */
export const ADAPTER_HEALTHY_SCORE = 0.9

/**
 * Project the raw M7 ledger onto the standard report. A malformed score
 * clamps into range (standardization never throws on a hostile shape).
 */
export function standardHealth(adapter: AdapterV2, raw: AdapterHealth): AdapterHealthReport {
  const rawScore = typeof raw?.score === 'number' && Number.isFinite(raw.score) ? raw.score : 0
  const score = Math.min(1, Math.max(0, rawScore))
  const band: AdapterHealthBand =
    score >= ADAPTER_HEALTHY_SCORE ? 'healthy' : score >= 0.5 ? 'degraded' : 'broken'
  return {
    adapter: adapter.meta.id,
    capabilities: adapter.meta.capabilities,
    detected: raw?.detected === true,
    score,
    band,
    anchors: Array.isArray(raw?.anchors) ? raw.anchors : [],
  }
}
