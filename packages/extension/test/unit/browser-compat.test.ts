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
  isSafari,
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

/**
 * Safari 17.4 (macOS): the extension shape the M152 derivation targets.
 * webkitSpeechRecognition exists (14.1); no File System Access pickers;
 * no chrome.offscreen; connectNative exists but routes to the containing
 * app (app-extension messaging); permissions.request prompts via the
 * toolbar access popover.
 */
const SAFARI: ParityProbeEnv = {
  ...CHROME,
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15',
  hasShowDirectoryPicker: false,
  hasSpeechRecognition: true,
  hasOffscreen: false,
}

/** iOS Safari 17.4 — same WebKit engine shape, iPhone UA. */
const IOS_SAFARI: ParityProbeEnv = {
  ...SAFARI,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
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
  it('Chrome answers native across the whole table (M149: handlers stay Firefox-only)', () => {
    const probes = probeParityFeatures(CHROME)
    for (const feature of PARITY_FEATURES) {
      if (feature.id === 'protocol-handlers') {
        // M147/ADR 0110: Chromium extensions cannot register protocol
        // handlers — the derived Firefox manifest carries the key and the
        // parity row documents the gap.
        expect(probes[feature.id], feature.id).toBe('unavailable')
        continue
      }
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

describe('M152 — the Safari probe profile (the app-extension shape)', () => {
  // milestones/M152.md scope pinned here (quoted verbatim): "Convert and
  // adapt manifest/APIs" + "Document unsupported features". The Safari
  // verdicts mirror @vexel/core's PARITY_FEATURES safari column — the
  // shipped probes and the docs cannot drift.
  it('isSafari detects the WebKit UA and never misdetects Chrome/Edge/Firefox', () => {
    expect(isSafari(SAFARI.userAgent)).toBe(true)
    expect(isSafari(IOS_SAFARI.userAgent)).toBe(true)
    // Chromium UAs carry a "Safari/" token — the detector must exclude them.
    expect(isSafari(CHROME.userAgent)).toBe(false)
    expect(
      isSafari(
        'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
      )
    ).toBe(false)
    expect(isSafari(FIREFOX.userAgent)).toBe(false)
  })

  it('Safari answers the documented degradations, nothing else', () => {
    const probes = probeParityFeatures(SAFARI)
    // No File System Access pickers, no chrome.offscreen (Chromium-only).
    expect(probes['file-system-access']).toBe('unavailable')
    expect(probes['offscreen-documents']).toBe('unavailable')
    // connectNative exists (14+) but routes to the containing app's
    // SafariWebExtensionHandler — present, restricted.
    expect(probes['native-messaging']).toBe('partial')
    // Host permissions prompt via the toolbar access popover — present,
    // restricted (the onboarding must verify the grant).
    expect(probes['optional-host-permissions']).toBe('partial')
    // The service worker runs (15.4+), webkitSpeechRecognition (14.1),
    // registerContentScripts (16.4), MV3 WAR (14), visualViewport (13).
    expect(probes['background.service-worker']).toBe('native')
    expect(probes['speech-recognition']).toBe('native')
    expect(probes['scripting.register-content-scripts']).toBe('native')
    expect(probes['web-accessible-resources']).toBe('native')
    expect(probes['visual-viewport']).toBe('native')
  })

  it('iOS Safari answers the same verdicts as desktop Safari', () => {
    expect(probeParityFeatures(IOS_SAFARI)).toEqual(probeParityFeatures(SAFARI))
  })

  it('summarizeParity over the Safari shape feeds the doctor platform.compat input', () => {
    const summary = summarizeParity(SAFARI)
    expect(summary.degraded).toEqual(['optional-host-permissions', 'native-messaging'])
    expect(summary.missing).toEqual([
      'file-system-access',
      'offscreen-documents',
      'protocol-handlers',
    ])
  })

  it('the probe verdicts match the core table for every feature id', () => {
    // The runtime mapping and the shipped PARITY_FEATURES safari column
    // must agree feature-by-feature (the docs-match discipline, applied
    // to the probes).
    const probes = probeParityFeatures(SAFARI)
    const expected = new Map(
      PARITY_FEATURES.map((f) => [f.id, (f.status as Record<string, string>).safari])
    )
    for (const feature of PARITY_FEATURES) {
      expect(probes[feature.id], feature.id).toBe(expected.get(feature.id))
    }
  })
})
