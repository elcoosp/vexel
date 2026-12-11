/**
 * M67 (milestones/M67.md) — native-messaging registration targets.
 *
 *   "Manifest writer with per-browser paths and `allowed_origins`/
 *    `allowed_extensions` for official IDs plus dev IDs via opt-in."
 *   "Windows registry writer (HKCU) and Linux/macOS file placement
 *    (user-level, no sudo)." "Handle Flatpak/Snap browsers via
 *    documented paths."
 *
 * Every row is a PURE derivation over an injected environment (the
 * installer executes through ports), so the full browser × OS matrix is
 * unit-tested on any host. The registry rows carry the exact reg.exe
 * commands for the Windows executor; the manifest writer pins the one
 * official id the repository owns (the Firefox gecko id,
 * `vexel@elcoosp.dev`, pinned in store-listing.yml and docs/parity.md) —
 * Chromium-family store ids are not published in this repo, so dev ids
 * join `allowed_origins` strictly opt-in, fail-closed when there are none.
 */
import path from 'node:path'

export const HOST_NAME = 'vexel_companion'

/** The gecko id pinned by store-listing.yml + docs/parity.md (M151/M152). */
export const OFFICIAL_GECKO_IDS: readonly string[] = ['vexel@elcoosp.dev']

export type CompanionPlatform = 'linux' | 'darwin' | 'win32'
export type BrowserId = 'chrome' | 'chromium' | 'edge' | 'brave' | 'vivaldi' | 'opera' | 'firefox'
export type RegistrationFlavor = 'native' | 'flatpak' | 'snap' | 'registry'
export type RegistrationKind = 'chromium' | 'gecko'

export interface RegistrationTarget {
  browserId: BrowserId
  flavor: RegistrationFlavor
  platform: CompanionPlatform
  kind: RegistrationKind
  /** linux/darwin: the NativeMessagingHosts directory (manifest inside). */
  manifestDir?: string
  /** win32: the HKCU key whose DEFAULT value is the manifest path. */
  registryKey?: string
  /** win32: the exact reg.exe add command (executor runs it on Windows). */
  registryCommand?(manifestPath: string): string[]
  registryDeleteCommand?(): string[]
}

interface BrowserShape {
  id: BrowserId
  kind: RegistrationKind
  /** linux native dir under ~/.config (or ~/.mozilla for gecko). */
  linuxConfigDir: string
  /** flatpak app id; undefined = no flatpak package documented. */
  flatpakAppId?: string
  /** snap base dir under ~/snap; undefined = no snap package documented. */
  snapDir?: string
  /** darwin dir under ~/Library/Application Support. */
  darwinDir: string
  /** win32 HKCU key prefix (before \vexel_companion). */
  winKeyPrefix: string
}

/**
 * The browser table. Linux paths follow each vendor's documented
 * NativeMessagingHosts locations (chrome/chromium/edge/brave/vivaldi/
 * opera under ~/.config/<vendor>, firefox under ~/.mozilla); Flatpak rows
 * use the per-app config root ~/.var/app/<app-id>/config/<vendor>; Snap
 * rows use the snap's common data dir. Everything stays user-level —
 * the installer never writes outside $HOME.
 */
const BROWSERS: readonly BrowserShape[] = [
  {
    id: 'chrome',
    kind: 'chromium',
    linuxConfigDir: 'google-chrome',
    flatpakAppId: 'com.google.Chrome',
    darwinDir: 'Google/Chrome',
    winKeyPrefix: 'Software\\Google\\Chrome\\NativeMessagingHosts',
  },
  {
    id: 'chromium',
    kind: 'chromium',
    linuxConfigDir: 'chromium',
    flatpakAppId: 'org.chromium.Chromium',
    snapDir: 'chromium/common/chromium',
    darwinDir: 'Chromium',
    winKeyPrefix: 'Software\\Chromium\\NativeMessagingHosts',
  },
  {
    id: 'edge',
    kind: 'chromium',
    linuxConfigDir: 'microsoft-edge',
    flatpakAppId: 'com.microsoft.Edge',
    darwinDir: 'Microsoft Edge',
    winKeyPrefix: 'Software\\Microsoft\\Edge\\NativeMessagingHosts',
  },
  {
    id: 'brave',
    kind: 'chromium',
    linuxConfigDir: 'BraveSoftware/Brave-Browser',
    flatpakAppId: 'com.brave.Browser',
    snapDir: 'brave/current/.config/BraveSoftware/Brave-Browser',
    darwinDir: 'BraveSoftware/Brave-Browser',
    winKeyPrefix: 'Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts',
  },
  {
    id: 'vivaldi',
    kind: 'chromium',
    linuxConfigDir: 'vivaldi',
    flatpakAppId: 'com.vivaldi.Vivaldi',
    darwinDir: 'Vivaldi',
    winKeyPrefix: 'Software\\Vivaldi\\NativeMessagingHosts',
  },
  {
    id: 'opera',
    kind: 'chromium',
    linuxConfigDir: 'opera',
    flatpakAppId: 'com.opera.Opera',
    darwinDir: 'com.operasoftware.Opera',
    winKeyPrefix: 'Software\\Opera Software\\NativeMessagingHosts',
  },
  {
    id: 'firefox',
    kind: 'gecko',
    linuxConfigDir: path.join('.mozilla', 'native-messaging-hosts'),
    flatpakAppId: 'org.mozilla.Firefox',
    snapDir: 'firefox/common/.mozilla',
    darwinDir: 'Mozilla',
    winKeyPrefix: 'Software\\Mozilla\\NativeMessagingHosts',
  },
]

const GECKO_SUFFIX_LINUX = 'native-messaging-hosts'
const NMH = 'NativeMessagingHosts'

function linuxRows(home: string): RegistrationTarget[] {
  const rows: RegistrationTarget[] = []
  for (const b of BROWSERS) {
    const isGecko = b.kind === 'gecko'
    const underConfig = isGecko
      ? path.join(home, b.linuxConfigDir)
      : path.join(home, '.config', b.linuxConfigDir)
    rows.push({
      browserId: b.id,
      flavor: 'native',
      platform: 'linux',
      kind: b.kind,
      manifestDir: isGecko ? underConfig : path.join(underConfig, NMH),
    })
    if (b.flatpakAppId !== undefined) {
      const appRoot = path.join(home, '.var', 'app', b.flatpakAppId)
      const dir = isGecko
        ? path.join(appRoot, '.mozilla', GECKO_SUFFIX_LINUX)
        : path.join(appRoot, 'config', b.linuxConfigDir, NMH)
      rows.push({
        browserId: b.id,
        flavor: 'flatpak',
        platform: 'linux',
        kind: b.kind,
        manifestDir: dir,
      })
    }
    if (b.snapDir !== undefined) {
      const dir = isGecko
        ? path.join(home, 'snap', b.snapDir, GECKO_SUFFIX_LINUX)
        : path.join(home, 'snap', b.snapDir, NMH)
      rows.push({
        browserId: b.id,
        flavor: 'snap',
        platform: 'linux',
        kind: b.kind,
        manifestDir: dir,
      })
    }
  }
  return rows
}

function darwinRows(home: string): RegistrationTarget[] {
  return BROWSERS.map((b) => ({
    browserId: b.id,
    flavor: 'native' as const,
    platform: 'darwin' as const,
    kind: b.kind,
    manifestDir: path.join(home, 'Library', 'Application Support', b.darwinDir, NMH),
  }))
}

function winRows(): RegistrationTarget[] {
  return BROWSERS.map((b) => {
    const registryKey = 'HKCU\\' + b.winKeyPrefix + '\\' + HOST_NAME
    return {
      browserId: b.id,
      flavor: 'registry' as const,
      platform: 'win32' as const,
      kind: b.kind,
      registryKey,
      registryCommand: (manifestPath: string): string[] => [
        'reg',
        'add',
        registryKey,
        '/ve',
        '/t',
        'REG_SZ',
        '/d',
        manifestPath,
        '/f',
      ],
      registryDeleteCommand: (): string[] => ['reg', 'delete', registryKey, '/f'],
    }
  })
}

export function deriveRegistrationTargets(input: {
  platform: CompanionPlatform
  home: string
  env: Record<string, string>
}): RegistrationTarget[] {
  switch (input.platform) {
    case 'linux':
      return linuxRows(input.home)
    case 'darwin':
      return darwinRows(input.home)
    case 'win32':
      return winRows()
  }
}

// ---------------------------------------------------------------------------
// Manifest writer
// ---------------------------------------------------------------------------

export interface NativeHostManifest {
  name: string
  type: 'stdio'
  path: string
  allowed_origins?: string[]
  allowed_extensions?: string[]
}

export interface ManifestInput {
  /** Absolute path of the companion binary (the NM host executable). */
  binaryPath: string
  /** Opt-in unpacked/dev extension ids (chromium) or gecko ids. */
  devExtensionIds?: readonly string[]
}

/**
 * Build the native-host manifest JSON for one target. Chromium-family
 * targets get `allowed_origins` (chrome-extension://<id>/ with the
 * trailing slash the NM contract requires) and gecko targets get
 * `allowed_extensions` (the pinned official id + opt-in dev ids). A
 * manifest with NO ids would register a host no extension may call —
 * fail-closed instead of writing it.
 */
export function buildNativeHostManifest(input: ManifestInput, target: RegistrationTarget): string {
  const trimmedPath = input.binaryPath.trim()
  if (!trimmedPath || !trimmedPath.startsWith('/')) {
    throw new Error(
      'binaryPath must be an absolute path — refused to write ' +
        JSON.stringify(trimmedPath || '(empty)')
    )
  }
  const devIds = [...new Set(input.devExtensionIds ?? [])].filter((id) => id !== '')
  const manifest: NativeHostManifest = { name: HOST_NAME, type: 'stdio', path: trimmedPath }
  if (target.kind === 'gecko') {
    const ids = [...new Set([...OFFICIAL_GECKO_IDS, ...devIds])]
    if (ids.length === 0)
      throw new Error('no extension ids to allow — refusing to write the manifest')
    manifest.allowed_extensions = ids
  } else {
    if (devIds.length === 0) {
      throw new Error(
        'no extension ids to allow — the chromium-family store ids are not published in this repo; pass devExtensionIds (opt-in) or register after the store id exists'
      )
    }
    manifest.allowed_origins = devIds.map((id) => 'chrome-extension://' + id + '/')
  }
  return JSON.stringify(manifest, null, 2) + '\n'
}

/** Fail-closed parse: shape, host name, stdio type and non-empty path. */
export function parseNativeHostManifest(json: string): NativeHostManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch (err: unknown) {
    throw new Error('not a JSON manifest: ' + String(err))
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('manifest must be a JSON object')
  }
  const m = parsed as Record<string, unknown>
  if (m['name'] !== HOST_NAME) throw new Error('manifest name must be ' + HOST_NAME)
  if (m['type'] !== 'stdio') throw new Error('manifest type must be "stdio"')
  if (typeof m['path'] !== 'string' || m['path'] === '') {
    throw new Error('manifest path must be a non-empty string')
  }
  const out: NativeHostManifest = { name: HOST_NAME, type: 'stdio', path: m['path'] }
  if (m['allowed_origins'] !== undefined) {
    if (
      !Array.isArray(m['allowed_origins']) ||
      m['allowed_origins'].some((v) => typeof v !== 'string')
    ) {
      throw new Error('allowed_origins must be an array of strings')
    }
    out.allowed_origins = m['allowed_origins'] as string[]
  }
  if (m['allowed_extensions'] !== undefined) {
    if (
      !Array.isArray(m['allowed_extensions']) ||
      m['allowed_extensions'].some((v) => typeof v !== 'string')
    ) {
      throw new Error('allowed_extensions must be an array of strings')
    }
    out.allowed_extensions = m['allowed_extensions'] as string[]
  }
  return out
}
