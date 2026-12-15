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
 *   (Chrome, Edge, Firefox, Safari, reduced API sets) without any global
 *   reads.
 * - `createParityProbeEnv()` is the only DOM-touching piece (feature
 *   detection, never construction) and feeds the doctor's optional
 *   platformSupport port — the `platform.compat` check surfaces the
 *   documented limits on the Doctor page instead of letting them fail
 *   silently at pick/vault/dictation time.
 *
 * M152 adds the Safari profile: the UA detector (Chromium UAs carry a
 * "Safari/" token, so they must be excluded) and the two Safari verdicts
 * the capability probes cannot see — native messaging routes to the
 * containing app (partial, not a registered host) and host permissions
 * prompt via the toolbar access popover (partial).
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
 * Safari identifies itself with the "Safari/" UA token — which every
 * Chromium UA also carries for compatibility. A real Safari UA has none
 * of the Chromium/Chrome/Edge tokens (mobile Safari keeps the Mobile/
 * Safari tokens instead).
 */
export function isSafari(userAgent: string): boolean {
  return (
    userAgent.includes('Safari/') &&
    !userAgent.includes('Chrome/') &&
    !userAgent.includes('Chromium/') &&
    !userAgent.includes('Edg/')
  )
}

/**
 * Map the environment onto the parity vocabulary. The Firefox and Safari
 * verdicts mirror PARITY_FEATURES' documented facts: Firefox has no
 * service worker, no File System Access pickers, no SpeechRecognition, no
 * chrome.offscreen, and runtime host-permission grants (partial); Safari
 * runs the service worker and the webkit-prefixed SpeechRecognition, has
 * no pickers and no chrome.offscreen, prompts host permissions via the
 * toolbar access popover (partial) and routes connectNative to the
 * containing app's SafariWebExtensionHandler (partial).
 */
export function probeParityFeatures(env: ParityProbeEnv): Record<ParityFeatureId, ParityStatus> {
  const firefox = isFirefox(env.userAgent)
  const safari = isSafari(env.userAgent)
  const results = {
    'background.service-worker': firefox ? ('unavailable' as const) : ('native' as const),
    'file-system-access': env.hasShowDirectoryPicker
      ? ('native' as const)
      : ('unavailable' as const),
    'speech-recognition': env.hasSpeechRecognition ? ('native' as const) : ('unavailable' as const),
    'offscreen-documents': env.hasOffscreen ? ('native' as const) : ('unavailable' as const),
    'optional-host-permissions': env.hasPermissionsRequest
      ? firefox || safari
        ? ('partial' as const)
        : ('native' as const)
      : ('unavailable' as const),
    'native-messaging':
      env.hasConnectNative && safari
        ? ('partial' as const)
        : env.hasConnectNative
          ? ('native' as const)
          : ('unavailable' as const),
    'scripting.register-content-scripts': env.hasRegisterContentScripts
      ? ('native' as const)
      : ('unavailable' as const),
    'web-accessible-resources': env.hasGetURL ? ('native' as const) : ('unavailable' as const),
    'visual-viewport': env.hasVisualViewport ? ('native' as const) : ('unavailable' as const),
    // M147: the manifest-level protocol_handlers key is Firefox-only (the
    // derivation adds it; Chromium extensions cannot register handlers) —
    // the UA probe mirrors the documented matrix row.
    'protocol-handlers': firefox ? ('native' as const) : ('unavailable' as const),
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
