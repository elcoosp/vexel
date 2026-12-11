/**
 * M67 (milestones/M67.md) — "Manifest writer with per-browser paths and
 * `allowed_origins`/`allowed_extensions` for official IDs plus dev IDs
 * via opt-in", "Windows registry writer (HKCU) and Linux/macOS file
 * placement (user-level, no sudo)", "Handle Flatpak/Snap browsers via
 * documented paths", "`vexel-companion install|uninstall|repair|status`"
 * and "Uninstall removes everything and verifies".
 *
 * The per-browser/per-OS tables are pure derivations (unit-tested here on
 * any OS); the writer executes user-level file placement through ports —
 * real fs on the host platform, `skipped-platform` rows for the other
 * platforms' targets (the M151 documented-gap discipline), and the HKCU
 * writer derives the exact reg commands for the Windows executor.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  HOST_NAME,
  buildNativeHostManifest,
  deriveRegistrationTargets,
  OFFICIAL_GECKO_IDS,
  parseNativeHostManifest,
} from '../src/install/targets.ts'
import {
  installAll,
  registrationStatus,
  repairAll,
  uninstallAll,
  type InstallPorts,
} from '../src/install/installer.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m67-home-'))
  cleanups.push(() => fs.rmSync(home, { recursive: true, force: true }))
  return home
}

function portsFor(home: string, platform: 'linux' | 'darwin' | 'win32' = 'linux'): InstallPorts {
  return {
    platform,
    home,
    env: {},
    binaryPath: '/opt/vexel/bin/vexel-companion',
    devExtensionIds: ['abcdefghijklmnopabcdefghijklmnop'],
    fs: {
      exists: async (p) => fs.existsSync(p),
      read: async (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null),
      write: async (p, data) => {
        fs.mkdirSync(path.dirname(p), { recursive: true })
        fs.writeFileSync(p, data, { mode: 0o644 })
      },
      rm: async (p) => {
        fs.rmSync(p, { force: true })
      },
      mkdir: async (p) => {
        fs.mkdirSync(p, { recursive: true })
      },
    },
  }
}

describe('M67 per-browser target derivation (pure tables)', () => {
  it('derives the Linux native rows for all seven browsers', () => {
    const home = tempHome()
    const targets = deriveRegistrationTargets({ platform: 'linux', home, env: {} }).filter(
      (t) => t.flavor === 'native'
    )
    expect(targets).toHaveLength(7)
    const byId = new Map(targets.map((t) => [t.browserId, t]))
    expect(byId.get('chrome')?.manifestDir).toBe(
      path.join(home, '.config', 'google-chrome', 'NativeMessagingHosts')
    )
    expect(byId.get('firefox')?.manifestDir).toBe(
      path.join(home, '.mozilla', 'native-messaging-hosts')
    )
    expect(byId.get('firefox')?.kind).toBe('gecko')
    expect(byId.get('edge')?.manifestDir).toBe(
      path.join(home, '.config', 'microsoft-edge', 'NativeMessagingHosts')
    )
    expect(byId.get('brave')?.manifestDir).toBe(
      path.join(home, '.config', 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts')
    )
    for (const t of targets) {
      expect(t.manifestDir ?? t.registryKey).toBeDefined()
    }
  })

  it('derives the documented Flatpak and Snap paths (M67 scope)', () => {
    const home = tempHome()
    const targets = deriveRegistrationTargets({ platform: 'linux', home, env: {} })
    const flatpak = new Map(
      targets.filter((t) => t.flavor === 'flatpak').map((t) => [t.browserId, t])
    )
    const snap = new Map(targets.filter((t) => t.flavor === 'snap').map((t) => [t.browserId, t]))
    expect(flatpak.get('chrome')?.manifestDir).toBe(
      path.join(
        home,
        '.var',
        'app',
        'com.google.Chrome',
        'config',
        'google-chrome',
        'NativeMessagingHosts'
      )
    )
    expect(flatpak.get('firefox')?.manifestDir).toBe(
      path.join(home, '.var', 'app', 'org.mozilla.Firefox', '.mozilla', 'native-messaging-hosts')
    )
    expect(flatpak.get('brave')?.manifestDir).toBe(
      path.join(
        home,
        '.var',
        'app',
        'com.brave.Browser',
        'config',
        'BraveSoftware',
        'Brave-Browser',
        'NativeMessagingHosts'
      )
    )
    expect(snap.get('chromium')?.manifestDir).toBe(
      path.join(home, 'snap', 'chromium', 'common', 'chromium', 'NativeMessagingHosts')
    )
    expect(snap.get('firefox')?.manifestDir).toBe(
      path.join(home, 'snap', 'firefox', 'common', '.mozilla', 'native-messaging-hosts')
    )
    expect(snap.get('brave')?.manifestDir).toBe(
      path.join(
        home,
        'snap',
        'brave',
        'current',
        '.config',
        'BraveSoftware',
        'Brave-Browser',
        'NativeMessagingHosts'
      )
    )
  })

  it('derives the macOS rows with no Flatpak/Snap flavors', () => {
    const home = tempHome()
    const targets = deriveRegistrationTargets({ platform: 'darwin', home, env: {} })
    expect(targets).toHaveLength(7)
    expect(targets.every((t) => t.flavor === 'native')).toBe(true)
    const byId = new Map(targets.map((t) => [t.browserId, t]))
    expect(byId.get('chrome')?.manifestDir).toBe(
      path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts')
    )
    expect(byId.get('opera')?.manifestDir).toBe(
      path.join(
        home,
        'Library',
        'Application Support',
        'com.operasoftware.Opera',
        'NativeMessagingHosts'
      )
    )
    expect(byId.get('firefox')?.manifestDir).toBe(
      path.join(home, 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts')
    )
  })

  it('derives the Windows HKCU registry keys with no filesystem rows', () => {
    const home = tempHome()
    const targets = deriveRegistrationTargets({ platform: 'win32', home, env: {} })
    expect(targets).toHaveLength(7)
    for (const t of targets) {
      expect(t.flavor).toBe('registry')
      expect(t.manifestDir).toBeUndefined()
      expect(t.registryKey).toMatch(/^HKCU\\/)
      expect(t.registryKey?.endsWith('\\' + HOST_NAME)).toBe(true)
    }
    const byId = new Map(targets.map((t) => [t.browserId, t]))
    expect(byId.get('chrome')?.registryKey).toBe(
      'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\' + HOST_NAME
    )
    expect(byId.get('edge')?.registryKey).toBe(
      'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\' + HOST_NAME
    )
    expect(byId.get('firefox')?.registryKey).toBe(
      'HKCU\\Software\\Mozilla\\NativeMessagingHosts\\' + HOST_NAME
    )
  })
})

describe('M67 manifest writer', () => {
  it('writes the chromium-family manifest with opt-in dev origins (trailing slash)', () => {
    const target = deriveRegistrationTargets({ platform: 'linux', home: tempHome(), env: {} }).find(
      (t) => t.browserId === 'chrome'
    )!
    const json = buildNativeHostManifest(
      {
        binaryPath: '/opt/vexel/bin/vexel-companion',
        devExtensionIds: ['abcdefghijklmnopabcdefghijklmnop'],
      },
      target
    )
    const manifest = parseNativeHostManifest(json)
    expect(manifest.name).toBe(HOST_NAME)
    expect(manifest.type).toBe('stdio')
    expect(manifest.path).toBe('/opt/vexel/bin/vexel-companion')
    expect(manifest.allowed_origins).toEqual([
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/',
    ])
    expect(manifest.allowed_extensions).toBeUndefined()
  })

  it('pins the official gecko id and never leaks origins into the firefox manifest', () => {
    expect(OFFICIAL_GECKO_IDS).toEqual(['vexel@elcoosp.dev'])
    const target = deriveRegistrationTargets({ platform: 'linux', home: tempHome(), env: {} }).find(
      (t) => t.browserId === 'firefox'
    )!
    const manifest = parseNativeHostManifest(
      buildNativeHostManifest({ binaryPath: '/usr/local/bin/vexel-companion' }, target)
    )
    expect(manifest.allowed_extensions).toEqual(['vexel@elcoosp.dev'])
    expect(manifest.allowed_origins).toBeUndefined()
  })

  it('fails closed on a manifest with a hostile path or no extension ids', () => {
    const target = deriveRegistrationTargets({ platform: 'linux', home: tempHome(), env: {} }).find(
      (t) => t.browserId === 'chrome'
    )!
    expect(() =>
      parseNativeHostManifest(buildNativeHostManifest({ binaryPath: '' }, target))
    ).toThrow()
    expect(() => parseNativeHostManifest('{"name":"other","type":"stdio","path":"/x"}')).toThrow()
    expect(() => parseNativeHostManifest('not json')).toThrow()
  })
})

describe('M67 install → status → repair → uninstall round trip (real fs, user level)', () => {
  it('installs host-platform rows, reports skipped-platform for the rest, verifies uninstall', async () => {
    const home = tempHome()
    const ports = portsFor(home)
    const result = await installAll(ports)
    // Linux: 7 native + 7 flatpak + 3 snap = 17 rows written; darwin 7 +
    // win 7 = 14 skipped on a linux host.
    expect(result.written).toBe(17)
    expect(result.skipped).toBe(14)

    const status = await registrationStatus(ports)
    const okRows = status.filter((r) => r.state === 'ok')
    const skipped = status.filter((r) => r.state === 'skipped-platform')
    expect(okRows).toHaveLength(17)
    expect(skipped).toHaveLength(14)
    const chromeManifest = path.join(
      home,
      '.config',
      'google-chrome',
      'NativeMessagingHosts',
      HOST_NAME + '.json'
    )
    expect(fs.existsSync(chromeManifest)).toBe(true)
    const written = JSON.parse(fs.readFileSync(chromeManifest, 'utf8')) as { path: string }
    expect(written.path).toBe('/opt/vexel/bin/vexel-companion')

    const removed = await uninstallAll(ports)
    expect(removed.removed).toBe(17)
    expect(removed.verified).toBe(true)
    expect(fs.existsSync(chromeManifest)).toBe(false)
  })

  it('marks a drifted manifest broken and repair rewrites it (M67 acceptance)', async () => {
    const home = tempHome()
    const ports = portsFor(home)
    await installAll(ports)
    const chromeManifest = path.join(
      home,
      '.config',
      'google-chrome',
      'NativeMessagingHosts',
      HOST_NAME + '.json'
    )
    // Deliberately break the registration: wrong binary path.
    const manifest = JSON.parse(fs.readFileSync(chromeManifest, 'utf8')) as { path: string }
    manifest.path = '/gone/vexel-companion'
    fs.writeFileSync(chromeManifest, JSON.stringify(manifest))

    const before = await registrationStatus(ports)
    expect(before.find((r) => r.browserId === 'chrome')?.state).toBe('broken')

    const repaired = await repairAll(ports)
    expect(repaired.written).toBe(1)
    // 16 ok linux rows + 14 other-platform rows are skipped (each with a
    // reason row in skipReasons).
    expect(repaired.skipped).toBe(30)
    expect(repaired.skipReasons.length).toBe(30)
    const after = await registrationStatus(ports)
    expect(after.find((r) => r.browserId === 'chrome')?.state).toBe('ok')
  })

  it('skips chromium-family rows fail-closed when no extension ids are available', async () => {
    const home = tempHome()
    const noIds: InstallPorts = { ...portsFor(home), devExtensionIds: [] }
    const result = await installAll(noIds)
    // Only the firefox rows carry the pinned official gecko id — the six
    // chromium-family rows per flavor (native/flatpak/snap) cannot be
    // registered honestly and stay skipped with their reason.
    expect(result.written).toBe(3)
    expect(result.skipped).toBe(28)
    expect(result.skipReasons.some((r) => r.startsWith('chrome/native:'))).toBe(true)
    const status = await registrationStatus(noIds)
    expect(status.filter((r) => r.state === 'ok')).toHaveLength(3)
    expect(status.filter((r) => r.state === 'missing')).toHaveLength(14)
  })

  it('derives the Windows HKCU reg.exe commands for the executor port', async () => {
    const home = tempHome()
    const ports = portsFor(home, 'win32')
    // The Windows executor runs only on Windows; the DERIVED commands are
    // pinned here (documented-gap discipline: derivation total, execution
    // platform-scoped).
    void ports
    const targets = deriveRegistrationTargets({ platform: 'win32', home, env: {} })
    const chrome = targets.find((t) => t.browserId === 'chrome')!
    const manifestPath = path.join(ports.home, 'vexel', 'companion.json')
    expect(chrome.registryCommand?.(manifestPath)).toEqual([
      'reg',
      'add',
      'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\' + HOST_NAME,
      '/ve',
      '/t',
      'REG_SZ',
      '/d',
      manifestPath,
      '/f',
    ])
    expect(chrome.registryDeleteCommand?.()).toEqual([
      'reg',
      'delete',
      'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\' + HOST_NAME,
      '/f',
    ])
  })
})
