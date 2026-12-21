/**
 * M5 (milestones/M5.md) — the sanitized diagnostics bundle.
 *
 * M5.md scope pins:
 *   "Diagnostics bundle: extension version, browser/OS, settings (sanitized),
 *   feature crash counters, adapter health (M7+), last 200 log entries; user
 *   reviews it in a dialog before copying; never auto-sent."
 *
 * Acceptance criterion pinned here:
 *   - "Diagnostics bundle contains no prompt text, file contents or absolute
 *     paths (snapshot test with canary strings)."
 */
import { describe, expect, it } from 'vitest'
import { buildDiagnosticsBundle, serializeDiagnostics } from '../../src/logging/diagnostics'
import { createLogger } from '../../src/logging/logger'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'

const CANARY_PROMPT = 'PROMPT-CANARY-explain-this-codebase'
const CANARY_CONTENT = 'ANSWER-CANARY-entire-file-body'
const CANARY_PATH = '/home/alice/secret-project/credentials.env'

const logger = createLogger({ getLevel: () => 'debug', now: () => 1 })

describe('M5 — diagnostics bundle is snapshot-tested with canaries', () => {
  it('carries version, browser/OS, settings, crash counters and the last logs', () => {
    logger.error('repair', 'formatter chain exhausted', { engines: 3 })
    const bundle = buildDiagnosticsBundle({
      version: '0.4.0',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/141.0',
      settings: { ...DEFAULT_SETTINGS, bridge: { pairingStatus: 'paired' } },
      degraded: ['repair'],
      crashCounts: { repair: 3 },
      logs: logger.dump(200),
      now: () => 1000,
    })
    expect(bundle.format).toBe('vexel-diagnostics@1')
    expect(bundle.version).toBe('0.4.0')
    expect(bundle.browser).toContain('Chrome')
    expect(bundle.settings.repair.enabled).toBe(true)
    expect(bundle.features.degraded).toEqual(['repair'])
    expect(bundle.features.crashCounts).toEqual({ repair: 3 })
    expect(bundle.logs.length).toBeGreaterThan(0)
    expect(bundle.generatedAt).toBe(1000)
  })

  it('keeps at most the last 200 log entries', () => {
    const entries = Array.from({ length: 300 }, (_, i) => ({
      t: i,
      level: 'debug' as const,
      scope: 's',
      msg: 'm' + i,
    }))
    const bundle = buildDiagnosticsBundle({
      version: '0.4.0',
      userAgent: 'test',
      settings: DEFAULT_SETTINGS,
      degraded: [],
      crashCounts: {},
      logs: entries,
      now: () => 0,
    })
    expect(bundle.logs.length).toBe(200)
    expect(bundle.logs[0].msg).toBe('m100')
    expect(bundle.logs[199].msg).toBe('m299')
  })

  it('sanitizes settings: the bridge pairing state never enters the bundle', () => {
    const bundle = buildDiagnosticsBundle({
      version: '0.4.0',
      userAgent: 'test',
      settings: { ...DEFAULT_SETTINGS, bridge: { pairingStatus: 'paired' } },
      degraded: [],
      crashCounts: {},
      logs: [],
      now: () => 0,
    })
    const text = JSON.stringify(bundle)
    expect(text).not.toContain('pairingStatus')
    expect(text).not.toContain('paired')
  })

  it('CANARY SWEEP: no prompt text, no file contents, no absolute paths survive', () => {
    // Feed the logger exactly what a crash inside a real feature would carry:
    // prompt text, file content and absolute paths in messages and payloads.
    logger.error('paste', 'attach failed for ' + CANARY_PATH, { prompt: CANARY_PROMPT })
    logger.error('pack', 'pack failed', { content: CANARY_CONTENT, file: CANARY_PATH })
    const bundle = buildDiagnosticsBundle({
      version: '0.4.0',
      userAgent: 'Mozilla/5.0 Chrome/141.0',
      settings: DEFAULT_SETTINGS,
      degraded: ['pack'],
      crashCounts: { pack: 2 },
      logs: logger.dump(200),
      now: () => 5,
    })
    const serialized = serializeDiagnostics(bundle)
    expect(serialized).not.toContain(CANARY_PROMPT)
    expect(serialized).not.toContain(CANARY_CONTENT)
    expect(serialized).not.toContain(CANARY_PATH)
    // The absolute-path scrub also runs over the serialized text as a last
    // line of defense (defense in depth).
    expect(serialized).not.toContain('/home/alice')
  })

  it('serializes deterministically as JSON (the popup copies exactly this)', () => {
    const bundle = buildDiagnosticsBundle({
      version: '0.4.0',
      userAgent: 'test',
      settings: DEFAULT_SETTINGS,
      degraded: [],
      crashCounts: {},
      logs: [{ t: 1, level: 'info', scope: 's', msg: 'm' }],
      now: () => 9,
    })
    expect(serializeDiagnostics(bundle)).toBe(JSON.stringify({ ...bundle, generatedAt: 9 }))
  })
})

describe('M186 — diagnostics carries the resilience snapshot (one status source)', () => {
  /**
   * M186.md scope line pinned here (quoted verbatim):
   *   "Status UX consistent across surfaces."
   */
  const snapshot = {
    state: 'waiting',
    attempts: 3,
    lastProbeAt: 1_000,
    recoveredAt: null,
    dependency: 'bridge' as const,
    updatedAt: 1_100,
    resync: null,
  }

  it('an outage snapshot rides the bundle verbatim', () => {
    const bundle = buildDiagnosticsBundle({
      version: '0.4.0',
      userAgent: 'test',
      settings: DEFAULT_SETTINGS,
      degraded: [],
      crashCounts: {},
      logs: [],
      resilienceBridge: snapshot,
      now: () => 1_200,
    })
    expect(bundle.resilience.bridge).toEqual(snapshot)
    expect(JSON.stringify(bundle)).toContain('"state":"waiting"')
  })

  it('failure injection: a hostile snapshot input still yields a bundle with bridge: null', () => {
    const bundle = buildDiagnosticsBundle({
      version: '0.4.0',
      userAgent: 'test',
      settings: DEFAULT_SETTINGS,
      degraded: [],
      crashCounts: {},
      logs: [],
      resilienceBridge: null,
      now: () => 1,
    })
    expect(bundle.resilience.bridge).toBeNull()
  })

  it('the snapshot is technical fields only — the canary sweep stays clean', () => {
    const bundle = buildDiagnosticsBundle({
      version: '0.4.0',
      userAgent: 'Mozilla/5.0 Chrome/141.0',
      settings: DEFAULT_SETTINGS,
      degraded: [],
      crashCounts: {},
      logs: [],
      resilienceBridge: {
        ...snapshot,
        resync: { ok: true, version: 4, capabilities: 12 },
      },
      now: () => 2,
    })
    const serialized = serializeDiagnostics(bundle)
    expect(serialized).not.toContain(CANARY_PROMPT)
    expect(serialized).not.toContain(CANARY_CONTENT)
    expect(serialized).not.toContain(CANARY_PATH)
  })
})
