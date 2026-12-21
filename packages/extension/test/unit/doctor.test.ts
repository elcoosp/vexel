/**
 * M38 (milestones/M38.md) — the Doctor page check engine.
 *
 * M38.md scope line pinned here (quoted verbatim):
 *   "Doctor page (options): checks for adapter health, bridge reachability
 *    and version, pairing, folder permission, storage quota, browser
 *    version; each failure has a fix action."
 *
 * M38.md acceptance criterion pinned here (quoted verbatim):
 *   - "Doctor detects and explains the 10 common failure modes in tests."
 *
 * The engine is PURE over injected ports (no chrome.*, no fetch): the
 * options page binds the real ports (popup-grade /v1/health probe, M15
 * pairing record, fs.status, storage.estimate, the M5 health mirror) and
 * localizes the findings. Every failure mode below is one test, each
 * finding carries a stable `reason` so the report explains itself.
 */
import { describe, expect, it } from 'vitest'
import {
  runDoctorChecks,
  doctorSummary,
  type DoctorPorts,
  type DoctorFinding,
  type DoctorResilienceStatus,
} from '../../src/doctor/doctor'

/** All-green ports: every test below mutates one knob. */
function okPorts(): DoctorPorts {
  return {
    probeBridge: async () => ({ reachable: true, endpoint: 'v1' }),
    loadPairing: async () => ({ paired: true, expired: false }),
    folderStatus: async () => ({ connected: true, permission: 'ok' }),
    storageUsage: async () => ({ ok: true, ratio: 0.2 }),
    browserSupport: () => ({ supported: true }),
    degradedFeatures: () => [],
  }
}

async function run(mutate: (ports: DoctorPorts) => void): Promise<DoctorFinding[]> {
  const ports = okPorts()
  mutate(ports)
  return runDoctorChecks(ports)
}

function finding(findings: DoctorFinding[], id: string): DoctorFinding {
  const hit = findings.find((f) => f.id === id)
  if (!hit) throw new Error('missing finding: ' + id)
  return hit
}

describe('M38 — doctor: the 10 common failure modes', () => {
  it('1. bridge unreachable → fail with a start-bridge fix', async () => {
    const findings = await run((p) => {
      p.probeBridge = async () => ({ reachable: false, endpoint: null })
    })
    const f = finding(findings, 'bridge.reachable')
    expect(f.status).toBe('fail')
    expect(f.fix).toBe('start-bridge')
    expect(f.reason.length).toBeGreaterThan(0)
  })

  it('2. bridge answers only on the legacy endpoint → warn with an update-bridge fix', async () => {
    const findings = await run((p) => {
      p.probeBridge = async () => ({ reachable: true, endpoint: 'legacy' })
    })
    const f = finding(findings, 'bridge.current')
    expect(f.status).toBe('warn')
    expect(f.fix).toBe('update-bridge')
  })

  it('3. bridge reachable but unpaired → warn with a pair fix', async () => {
    const findings = await run((p) => {
      p.loadPairing = async () => ({ paired: false, expired: false })
    })
    const f = finding(findings, 'bridge.paired')
    expect(f.status).toBe('warn')
    expect(f.fix).toBe('pair')
  })

  it('4. pairing key past the 30-day window → warn with a re-pair fix', async () => {
    const findings = await run((p) => {
      p.loadPairing = async () => ({ paired: true, expired: true })
    })
    const f = finding(findings, 'bridge.pairingFresh')
    expect(f.status).toBe('warn')
    expect(f.fix).toBe('re-pair')
  })

  it('5. no folder connected → warn with a connect-folder fix', async () => {
    const findings = await run((p) => {
      p.folderStatus = async () => ({ connected: false, permission: 'ok' })
    })
    const f = finding(findings, 'folder.connected')
    expect(f.status).toBe('warn')
    expect(f.fix).toBe('connect-folder')
  })

  it('6. folder connected but its permission was lost → fail with a reconnect fix', async () => {
    const findings = await run((p) => {
      p.folderStatus = async () => ({ connected: true, permission: 'lost' })
    })
    const f = finding(findings, 'folder.permission')
    expect(f.status).toBe('fail')
    expect(f.fix).toBe('reconnect-folder')
  })

  it('7. storage usage above 90% → warn with a forget-data fix', async () => {
    const findings = await run((p) => {
      p.storageUsage = async () => ({ ok: true, ratio: 0.95 })
    })
    const f = finding(findings, 'storage.quota')
    expect(f.status).toBe('warn')
    expect(f.fix).toBe('forget-data')
  })

  it('8. storage estimate unavailable → warn and explain (no silent pass)', async () => {
    const findings = await run((p) => {
      p.storageUsage = async () => ({ ok: false, ratio: 0 })
    })
    const f = finding(findings, 'storage.quota')
    expect(f.status).toBe('warn')
    expect(f.reason).toContain('estimate')
  })

  it('9. browser without MV3 support → fail with an update-browser fix', async () => {
    const findings = await run((p) => {
      p.browserSupport = () => ({ supported: false })
    })
    const f = finding(findings, 'browser.support')
    expect(f.status).toBe('fail')
    expect(f.fix).toBe('update-browser')
  })

  it('10. degraded features (M5 mirror) → warn with a reload fix', async () => {
    const findings = await run((p) => {
      p.degradedFeatures = () => ['palette', 'paste']
    })
    const f = finding(findings, 'features.healthy')
    expect(f.status).toBe('warn')
    expect(f.fix).toBe('reload')
    expect(f.reason).toContain('palette')
  })
})

describe('M151 — doctor: the platform.compat check', () => {
  it('all probes native → ok with no fix action', async () => {
    const findings = await run((p) => {
      p.platformSupport = () => ({ degraded: [], missing: [] })
    })
    const f = finding(findings, 'platform.compat')
    expect(f.status).toBe('ok')
    expect(f.fix).toBe('none')
  })

  it('degraded/missing features → warn naming them and the parity doc', async () => {
    const findings = await run((p) => {
      p.platformSupport = () => ({
        degraded: ['optional-host-permissions'],
        missing: ['file-system-access', 'offscreen-documents'],
      })
    })
    const f = finding(findings, 'platform.compat')
    expect(f.status).toBe('warn')
    // Documented gaps carry no fix affordance — the canonical answer is the
    // parity doc, which the reason points at (log/report copy, not UI text).
    expect(f.fix).toBe('none')
    expect(f.reason).toContain('file-system-access')
    expect(f.reason).toContain('offscreen-documents')
    expect(f.reason).toContain('optional-host-permissions')
    expect(f.reason).toContain('docs/parity.md')
  })

  it('the port is optional — absent probes add no finding (older hosts)', async () => {
    const findings = await run(() => {})
    expect(findings.find((f) => f.id === 'platform.compat')).toBeUndefined()
  })
})

describe('M38 — doctor: the healthy profile is all ok with no fixes', () => {
  it('every check reports ok and no fix action', async () => {
    const findings = await runDoctorChecks(okPorts())
    expect(findings.length).toBeGreaterThan(0)
    for (const f of findings) {
      expect(f.status).toBe('ok')
      expect(f.fix).toBe('none')
    }
    expect(doctorSummary(findings)).toEqual({ ok: findings.length, warn: 0, fail: 0 })
  })

  it('the summary counts the mixed severities', async () => {
    const findings = await run((p) => {
      p.probeBridge = async () => ({ reachable: false, endpoint: null })
      p.folderStatus = async () => ({ connected: false, permission: 'ok' })
    })
    const s = doctorSummary(findings)
    expect(s.fail).toBe(1)
    expect(s.warn).toBe(1)
    expect(s.ok).toBe(findings.length - 2)
  })

  it('every finding carries a stable id, a reason and a known fix kind', async () => {
    const findings = await run((p) => {
      p.storageUsage = async () => ({ ok: false, ratio: 0 })
    })
    for (const f of findings) {
      expect(f.id.length).toBeGreaterThan(0)
      expect(f.reason.length).toBeGreaterThan(0)
      expect([
        'none',
        'start-bridge',
        'pair',
        're-pair',
        'update-bridge',
        'connect-folder',
        'reconnect-folder',
        'forget-data',
        'update-browser',
        'reload',
      ]).toContain(f.fix)
    }
  })
})

describe('M67 companion registration check', () => {
  it('maps the probe onto the finding vocabulary', async () => {
    const findings = await runDoctorChecks({
      ...okPorts(),
      companionRegistration: async () => ({ probed: true, registered: true, healthy: true }),
    })
    const f = findings.find((x) => x.id === 'companion.registration')
    expect(f).toBeDefined()
    expect(f?.status).toBe('ok')
  })
  it('warns with the install fix when nothing is registered', async () => {
    const findings = await runDoctorChecks({
      ...okPorts(),
      companionRegistration: async () => ({ probed: true, registered: false, healthy: false }),
    })
    const f = findings.find((x) => x.id === 'companion.registration')
    expect(f).toBeDefined()
    expect(f?.status).toBe('warn')
  })
  it('warns with the repair reason when the host cannot start', async () => {
    const findings = await runDoctorChecks({
      ...okPorts(),
      companionRegistration: async () => ({ probed: true, registered: true, healthy: false }),
    })
    const f = findings.find((x) => x.id === 'companion.registration')
    expect(f).toBeDefined()
    expect(f?.status).toBe('warn')
    expect(f?.reason).toContain('repair')
  })
  it('emits nothing when the host cannot probe', async () => {
    const findings = await runDoctorChecks({
      ...okPorts(),
      companionRegistration: async () => ({ probed: false, registered: false, healthy: false }),
    })
    expect(findings.find((x) => x.id === 'companion.registration')).toBeUndefined()
  })
})

describe('M69 companion protocol version check', () => {
  it('reports a specific fix when the daemon is the older side', async () => {
    const findings = await runDoctorChecks({
      ...okPorts(),
      companionVersion: async () => ({
        probed: true,
        local: { major: 1, minor: 1 },
        peer: { major: 1, minor: 0 },
      }),
    })
    const f = findings.find((x) => x.id === 'companion.version')
    expect(f).toBeDefined()
    expect(f?.status).toBe('warn')
    expect(f?.reason).toContain('v1.0')
    expect(f?.fix).toBe('update-companion')
  })

  it('reports the store update when the extension is below the advertised floor', async () => {
    const findings = await runDoctorChecks({
      ...okPorts(),
      companionVersion: async () => ({
        probed: true,
        local: { major: 1, minor: 0 },
        peer: { major: 1, minor: 1 },
        minExtension: 1,
      }),
    })
    const f = findings.find((x) => x.id === 'companion.version')
    expect(f).toBeDefined()
    expect(f?.fix).toBe('update-extension')
    expect(f?.reason).toContain('v1.1')
  })

  it('names the missing capability in the reason', async () => {
    const findings = await runDoctorChecks({
      ...okPorts(),
      companionVersion: async () => ({
        probed: true,
        local: { major: 1, minor: 1 },
        peer: { major: 1, minor: 1 },
        missingCapability: 'search',
      }),
    })
    const f = findings.find((x) => x.id === 'companion.version')
    expect(f).toBeDefined()
    expect(f?.reason).toContain('search')
    expect(f?.fix).toBe('update-companion')
  })

  it('reports ok when the versions agree', async () => {
    const findings = await runDoctorChecks({
      ...okPorts(),
      companionVersion: async () => ({
        probed: true,
        local: { major: 1, minor: 1 },
        peer: { major: 1, minor: 1 },
      }),
    })
    const f = findings.find((x) => x.id === 'companion.version')
    expect(f).toBeDefined()
    expect(f?.status).toBe('ok')
  })

  it('emits nothing when the host cannot probe or the peer never answered', async () => {
    const none = await runDoctorChecks({
      ...okPorts(),
      companionVersion: async () => null,
    })
    expect(none.find((x) => x.id === 'companion.version')).toBeUndefined()
    const unanswered = await runDoctorChecks({
      ...okPorts(),
      companionVersion: async () => ({
        probed: true,
        local: { major: 1, minor: 1 },
        peer: null,
      }),
    })
    expect(unanswered.find((x) => x.id === 'companion.version')).toBeUndefined()
  })
})

describe('M186 doctor: the bridge.reconnect check', () => {
  /** The structural status view the surface binds from the snapshot key. */
  function status(overrides?: Partial<DoctorResilienceStatus>): DoctorResilienceStatus {
    return { state: 'waiting', attempts: 3, recoveredAt: null, resyncOk: null, ...overrides }
  }

  it('M186.md scope (quoted verbatim): "Status UX consistent across surfaces." — an in-flight reconnect is a warn that explains itself', async () => {
    const findings = await runDoctorChecks({ ...okPorts(), resilienceStatus: async () => status() })
    const f = finding(findings, 'bridge.reconnect')
    expect(f.status).toBe('warn')
    expect(f.fix).toBe('none') // self-healing: the backoff loop owns the fix
    expect(f.reason).toContain('3')
    expect(f.reason).toContain('reconnect')
  })

  it('a given-up reconnect escalates to the start-bridge fix', async () => {
    const findings = await runDoctorChecks({
      ...okPorts(),
      resilienceStatus: async () => status({ state: 'given-up', attempts: 8 }),
    })
    const f = finding(findings, 'bridge.reconnect')
    expect(f.status).toBe('warn')
    expect(f.fix).toBe('start-bridge')
    expect(f.reason).toContain('8')
  })

  it('a recovery after failures reports ok and the resync outcome', async () => {
    const ok = await runDoctorChecks({
      ...okPorts(),
      resilienceStatus: async () =>
        status({ state: 'recovered', attempts: 2, resyncOk: true, recoveredAt: 5_000 }),
    })
    const f = finding(ok, 'bridge.reconnect')
    expect(f.status).toBe('ok')
    expect(f.reason).toContain('resync')
    const failedResync = await runDoctorChecks({
      ...okPorts(),
      resilienceStatus: async () => status({ state: 'recovered', attempts: 2, resyncOk: false }),
    })
    expect(finding(failedResync, 'bridge.reconnect').status).toBe('warn')
    expect(finding(failedResync, 'bridge.reconnect').reason).toContain('resync')
  })

  it('idle state and absent snapshot emit nothing (the 10 M38 checks stay exact)', async () => {
    const idle = await runDoctorChecks({
      ...okPorts(),
      resilienceStatus: async () => status({ state: 'idle' }),
    })
    expect(idle.find((x) => x.id === 'bridge.reconnect')).toBeUndefined()
    const absent = await runDoctorChecks({ ...okPorts(), resilienceStatus: async () => null })
    expect(absent.find((x) => x.id === 'bridge.reconnect')).toBeUndefined()
    expect(absent.length).toBe(await runDoctorChecks(okPorts()).then((f) => f.length))
  })

  it('failure injection: a hostile port never breaks the check run', async () => {
    const findings = await runDoctorChecks({
      ...okPorts(),
      resilienceStatus: async () => {
        throw new Error('storage host gone')
      },
    })
    expect(findings.find((x) => x.id === 'bridge.reconnect')).toBeUndefined()
    // The ten M38 findings are all still there.
    expect(findings.map((f) => f.id)).toContain('bridge.reachable')
  })
})
