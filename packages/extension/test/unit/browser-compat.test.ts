/**
 * browser-compat — the M151 runtime parity probes.
 *
 * M151.md scope line pinned here (quoted verbatim):
 *   - "Parity matrix doc with automated feature probes."
 * M151.md acceptance criterion pinned here (quoted verbatim):
 *   - "Parity matrix shows documented gaps only."
 *
 * The probe mapping is table-driven over an injected environment: every
 * browser shape below is one test, and the Firefox answers mirror the
 * documented facts in @vexel/core's PARITY_FEATURES (the same table that
 * generates docs/parity.md — the shipped probes and the docs cannot
 * drift). Detection only: no API is constructed or invoked.
 */
import { describe, expect, it } from 'vitest'

import { PARITY_FEATURES } from '@vexel/core'

import {
  isFirefox,
  probeParityFeatures,
  summarizeParity,
  type ParityProbeEnv,
} from '../../src/features/browser-compat'

const CHROME: ParityProbeEnv = {
  userAgent:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  hasShowDirectoryPicker: true,
  hasSpeechRecognition: true,
  hasOffscreen: true,
  hasPermissionsRequest: true,
  hasConnectNative: true,
  hasRegisterContentScripts: true,
  hasGetURL: true,
  hasVisualViewport: true,
}

/** Firefox: no FS Access, no SpeechRecognition, no chrome.offscreen. */
const FIREFOX: ParityProbeEnv = {
  ...CHROME,
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  hasShowDirectoryPicker: false,
  hasSpeechRecognition: false,
  hasOffscreen: false,
}

describe('M151 — isFirefox', () => {
  it('detects Firefox from the UA and does not misdetect Chromium', () => {
    expect(isFirefox(FIREFOX.userAgent)).toBe(true)
    expect(isFirefox(CHROME.userAgent)).toBe(false)
    // The Firefox UA embeds "Firefox/"; Edge's UA contains "Edg/" only.
    expect(
      isFirefox(
        'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
      )
    ).toBe(false)
  })
})

describe('M151 — probeParityFeatures (the automated feature probes)', () => {
  it('Chrome answers native across the whole table', () => {
    const probes = probeParityFeatures(CHROME)
    for (const feature of PARITY_FEATURES) {
      expect(probes[feature.id], feature.id).toBe('native')
    }
  })

  it('Firefox answers the documented degradations, nothing else', () => {
    const probes = probeParityFeatures(FIREFOX)
    expect(probes['background.service-worker']).toBe('unavailable')
    expect(probes['file-system-access']).toBe('unavailable')
    expect(probes['speech-recognition']).toBe('unavailable')
    expect(probes['offscreen-documents']).toBe('unavailable')
    // Firefox grants MV3 host permissions at runtime — present, restricted.
    expect(probes['optional-host-permissions']).toBe('partial')
    // Native Messaging, registerContentScripts (102+), MV3 WAR and
    // visualViewport all work on Firefox.
    expect(probes['native-messaging']).toBe('native')
    expect(probes['scripting.register-content-scripts']).toBe('native')
    expect(probes['web-accessible-resources']).toBe('native')
    expect(probes['visual-viewport']).toBe('native')
  })

  it('a reduced API set degrades exactly the features it removes', () => {
    const probes = probeParityFeatures({ ...CHROME, hasRegisterContentScripts: false })
    expect(probes['scripting.register-content-scripts']).toBe('unavailable')
    expect(probes['native-messaging']).toBe('native')
  })

  it('summarizeParity splits degraded from missing and matches the table ids', () => {
    const summary = summarizeParity(FIREFOX)
    expect(summary.degraded).toEqual(['optional-host-permissions'])
    expect(summary.missing).toEqual([
      'background.service-worker',
      'file-system-access',
      'speech-recognition',
      'offscreen-documents',
    ])
  })
})
