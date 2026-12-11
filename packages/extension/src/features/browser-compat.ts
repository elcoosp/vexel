/**
 * browser-compat — the M151 runtime side of the parity table.
 *
 * M151.md scope line pinned here (quoted verbatim):
 *   - "Parity matrix doc with automated feature probes."
 *
 * @vexel/core's browser-parity.ts owns the FEATURE vocabulary and the
 * documented-gap facts (the docs/parity.md matrix is generated from it);
 * this module binds the real runtime detections to that vocabulary:
 * - PURE: `probeParityFeatures(env)` answers the per-feature status over an
 *   injected environment, so the unit suite drives every browser shape
 *   (Chrome, Edge, Firefox, reduced API sets) without any global reads.
 * - `createParityProbeEnv()` is the only DOM-touching piece (feature
 *   detection, never construction) and feeds the doctor's optional
 *   platformSupport port — the `platform.compat` check surfaces the
 *   documented limits on the Doctor page instead of letting them fail
 *   silently at pick/vault/dictation time.
 */
import {
  summarizeProbes,
  type ParityFeatureId,
  type ParityStatus,
  type ProbeSummary,
} from '@vexel/core'

/** Everything the probes need, injected so tests can fake any browser. */
export interface ParityProbeEnv {
  userAgent: string
  hasShowDirectoryPicker: boolean
  hasSpeechRecognition: boolean
  hasOffscreen: boolean
  hasPermissionsRequest: boolean
  hasConnectNative: boolean
  hasRegisterContentScripts: boolean
  hasGetURL: boolean
  hasVisualViewport: boolean
}

/** Firefox identifies itself in the UA string across platforms. */
export function isFirefox(userAgent: string): boolean {
  return userAgent.includes('Firefox')
}

/**
 * Map the environment onto the parity vocabulary. The Firefox verdicts
 * mirror PARITY_FEATURES' documented facts (no service worker, no File
 * System Access pickers, no SpeechRecognition, no chrome.offscreen; host
 * permissions granted at runtime from the extensions panel = partial).
 */
export function probeParityFeatures(env: ParityProbeEnv): Record<ParityFeatureId, ParityStatus> {
  const firefox = isFirefox(env.userAgent)
  const results = {
    'background.service-worker': firefox ? ('unavailable' as const) : ('native' as const),
    'file-system-access': env.hasShowDirectoryPicker
      ? ('native' as const)
      : ('unavailable' as const),
    'speech-recognition': env.hasSpeechRecognition ? ('native' as const) : ('unavailable' as const),
    'offscreen-documents': env.hasOffscreen ? ('native' as const) : ('unavailable' as const),
    'optional-host-permissions': env.hasPermissionsRequest
      ? firefox
        ? ('partial' as const)
        : ('native' as const)
      : ('unavailable' as const),
    'native-messaging': env.hasConnectNative ? ('native' as const) : ('unavailable' as const),
    'scripting.register-content-scripts': env.hasRegisterContentScripts
      ? ('native' as const)
      : ('unavailable' as const),
    'web-accessible-resources': env.hasGetURL ? ('native' as const) : ('unavailable' as const),
    'visual-viewport': env.hasVisualViewport ? ('native' as const) : ('unavailable' as const),
  } satisfies Record<ParityFeatureId, ParityStatus>
  return results
}

/**
 * Summarize against the shipped table (fail-closed on unknown ids — a
 * vocabulary drift between this module and @vexel/core must fail loudly).
 */
export function summarizeParity(env: ParityProbeEnv): ProbeSummary {
  return summarizeProbes(probeParityFeatures(env))
}

/**
 * The real environment: capability DETECTION only (no API is called, no
 * dialog is opened, no session is started). Missing globals answer false.
 */
export function createParityProbeEnv(): ParityProbeEnv {
  const g = globalThis as unknown as {
    navigator?: { userAgent?: string }
    showDirectoryPicker?: unknown
    SpeechRecognition?: unknown
    webkitSpeechRecognition?: unknown
    visualViewport?: unknown
    chrome?: {
      offscreen?: unknown
      permissions?: { request?: unknown }
      runtime?: { connectNative?: unknown; getURL?: unknown }
      scripting?: { registerContentScripts?: unknown }
    }
  }
  const chrome = g.chrome
  return {
    userAgent: g.navigator?.userAgent ?? '',
    hasShowDirectoryPicker: typeof g.showDirectoryPicker === 'function',
    hasSpeechRecognition:
      typeof g.SpeechRecognition === 'function' || typeof g.webkitSpeechRecognition === 'function',
    hasOffscreen: typeof chrome?.offscreen === 'object' && chrome?.offscreen !== null,
    hasPermissionsRequest: typeof chrome?.permissions?.request === 'function',
    hasConnectNative: typeof chrome?.runtime?.connectNative === 'function',
    hasRegisterContentScripts: typeof chrome?.scripting?.registerContentScripts === 'function',
    hasGetURL: typeof chrome?.runtime?.getURL === 'function',
    hasVisualViewport: g.visualViewport !== undefined && g.visualViewport !== null,
  }
}

/** The doctor port: probe once per call (the detections are static). */
export function platformDoctorSupport(): ProbeSummary {
  return summarizeParity(createParityProbeEnv())
}
