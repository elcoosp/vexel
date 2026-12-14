/**
 * services/package-sanity — the M119 package sanity service.
 *
 *   M119 (milestones/M119.md): "Check dependencies suggested in answers
 *   against registries and local lockfiles, flagging nonexistent, very
 *   new, typosquatted, deprecated or incompatible-license packages."
 *
 * The ONE core engine per check (the same discipline as the M117
 * grounding and M118 verify ports): `checkPackageSanity` decides, this
 * service wires the two data sources the plan names —
 *
 *   - the LOCAL LOCKFILES (the offline-mode backbone): the four root
 *     manifests parsed through core `parseManifestDependencies` (plus
 *     requirements.txt), read ONLY from the trusted, registered
 *     workspace root — a name already declared answers ok WITHOUT a
 *     registry call;
 *   - the REGISTRY PORT with caching and offline mode: the offline port
 *     (the default) performs ZERO network I/O — "No registry calls
 *     without opt-in." The network port is built ONLY when the request
 *     carries the explicit allowNetwork opt-in, and every fetch is
 *     TTL-cached, timeout-bounded and tolerant (a failed registry call
 *     answers `null` — unknown — never a guess).
 *
 * The registries contacted in network mode (npm registry, PyPI JSON
 * API, crates.io API, the Go module proxy) answer existence, age,
 * downloads, maintainers, deprecation and license facts; the verdicts,
 * the evidence strings and the safer alternatives come from the core
 * engine alone.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  checkPackageSanity,
  parseManifestDependencies,
  parseSuggestedPackages,
  type PackageEcosystem,
  type PackageRegistryInfo,
  type PackageRegistryPort,
  type PackageSanityFinding,
} from '@vexel/core'

/** The root manifests the lockfile backbone reads (bounded, deterministic). */
const MANIFEST_FILES = ['package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml'] as const

/**
 * Read the local package names from the workspace lockfiles/manifests
 * (the plan's "local lockfiles"). Names are read from the trusted,
 * registered workspace root ONLY; unreadable files contribute nothing.
 */
export function readLocalPackageNames(wsRoot: string): Set<string> {
  const names = new Set<string>()
  for (const manifest of MANIFEST_FILES) {
    const abs = join(wsRoot, manifest)
    if (!existsSync(abs)) continue
    let content: string
    try {
      content = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    const parsed = parseManifestDependencies(manifest, content)
    if (parsed === null) continue
    for (const dep of parsed) names.add(dep)
  }
  const req = join(wsRoot, 'requirements.txt')
  if (existsSync(req)) {
    try {
      for (const line of readFileSync(req, 'utf8').split('\n')) {
        const name =
          line
            .trim()
            .split(/[<>=~![\s;]/)[0]
            ?.toLowerCase() ?? ''
        if (name !== '' && !name.startsWith('-') && !name.startsWith('#')) names.add(name)
      }
    } catch {
      // An unreadable lockfile contributes nothing (the port decides).
    }
  }
  return names
}

/** The registry fetch shape (injectable — the tests pass a mock). */
export type RegistryFetch = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> }
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

/** The registry cache entry (TTL-bounded). */
interface RegistryCacheEntry {
  info: PackageRegistryInfo | null
  at: number
}

const REGISTRY_TTL_MS = 10 * 60_000
const REGISTRY_TIMEOUT_MS = 4_000

/**
 * The registry port factory. `mode: 'offline'` answers null with ZERO
 * I/O (the acceptance criterion's structural half); `mode: 'network'`
 * fetches the four registries with a bounded timeout, a TTL cache and
 * tolerant parsing — a 404 is a DEFINITIVE nonexistent (the one fact a
 * miss proves), any other failure answers null.
 */
export function createRegistryPort(opts: {
  mode: 'offline' | 'network'
  fetchImpl?: RegistryFetch
  now?: () => number
  ttlMs?: number
}): PackageRegistryPort & { fetchCalls: () => number } {
  const cache = new Map<string, RegistryCacheEntry>()
  const ttlMs = opts.ttlMs ?? REGISTRY_TTL_MS
  const now = opts.now ?? (() => Date.now())
  let fetchCalls = 0

  const doFetch: RegistryFetch =
    opts.fetchImpl ??
    ((url, init) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), REGISTRY_TIMEOUT_MS)
      return fetch(url, { ...init, signal: controller.signal }).finally(() =>
        clearTimeout(timer)
      )
    })

  async function fetchJson(url: string): Promise<{ status: number; body: unknown } | null> {
    fetchCalls += 1
    try {
      const res = await doFetch(url, { headers: { accept: 'application/json' } })
      if (res.status === 404) return { status: 404, body: null }
      if (!res.ok) return null
      const body: unknown = await res.json()
      return { status: res.status, body }
    } catch {
      return null
    }
  }

  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

  function ageDaysFrom(iso: unknown): number | null {
    const raw = str(iso)
    if (raw === null) return null
    const ms = Date.parse(raw)
    if (Number.isNaN(ms)) return null
    return Math.max(0, Math.round((now() - ms) / 86_400_000))
  }

  async function lookupNetwork(
    name: string,
    ecosystem: PackageEcosystem
  ): Promise<PackageRegistryInfo | null> {
    const key = ecosystem + ':' + name
    const hit = cache.get(key)
    if (hit !== undefined && now() - hit.at <= ttlMs) return hit.info
    let info: PackageRegistryInfo | null = null
    try {
      if (ecosystem === 'npm') {
        const res = await fetchJson('https://registry.npmjs.org/' + encodeURIComponent(name))
        if (res === null) info = null
        else if (res.status === 404) info = { exists: false }
        else {
          const body = res.body as Record<string, unknown> | null
          const time = (body?.['time'] ?? {}) as Record<string, unknown>
          const maintainers = body?.['maintainers']
          info = {
            exists: true,
            deprecated: body?.['deprecated'] === undefined ? null : true,
            ageDays: ageDaysFrom(time['created']),
            downloadsMonth: null,
            maintainers: Array.isArray(maintainers) ? maintainers.length : null,
            license: str(body?.['license']),
          }
        }
      } else if (ecosystem === 'pypi') {
        const res = await fetchJson('https://pypi.org/pypi/' + encodeURIComponent(name) + '/json')
        if (res === null) info = null
        else if (res.status === 404) info = { exists: false }
        else {
          const body = res.body as Record<string, unknown> | null
          const infoObj = (body?.['info'] ?? {}) as Record<string, unknown>
          const releases = (body?.['releases'] ?? {}) as Record<
            string,
            Array<Record<string, unknown>>
          >
          let firstUpload: number | null = null
          for (const files of Object.values(releases)) {
            for (const file of files ?? []) {
              const t = str(file['upload_time'])
              if (t !== null) {
                const ms = Date.parse(t)
                if (!Number.isNaN(ms) && (firstUpload === null || ms < firstUpload))
                  firstUpload = ms
              }
            }
          }
          info = {
            exists: true,
            deprecated: null,
            ageDays:
              firstUpload !== null
                ? Math.max(0, Math.round((now() - firstUpload) / 86_400_000))
                : null,
            downloadsMonth: null,
            maintainers: null,
            license: str(infoObj['license']),
          }
        }
      } else if (ecosystem === 'crates') {
        const res = await fetchJson('https://crates.io/api/v1/crates/' + encodeURIComponent(name))
        if (res === null) info = null
        else if (res.status === 404) info = { exists: false }
        else {
          const body = res.body as Record<string, unknown> | null
          const crate = (body?.['crate'] ?? {}) as Record<string, unknown>
          const versions = (body?.['versions'] ?? []) as Array<Record<string, unknown>>
          info = {
            exists: true,
            deprecated: null,
            ageDays: ageDaysFrom(crate['created_at']),
            downloadsMonth: null,
            maintainers: null,
            license: str(versions[0]?.['license']),
          }
        }
      } else {
        const path = encodeURIComponent(name)
        const res = await fetchJson('https://proxy.golang.org/' + path + '/@latest')
        if (res === null) info = null
        else if (res.status === 404) info = { exists: false }
        else {
          const body = res.body as Record<string, unknown> | null
          info = {
            exists: true,
            deprecated: null,
            ageDays: ageDaysFrom(body?.['Time']),
            downloadsMonth: null,
            maintainers: null,
            license: null,
          }
        }
      }
    } catch {
      info = null
    }
    cache.set(key, { info, at: now() })
    return info
  }

  return {
    fetchCalls: () => fetchCalls,
    async lookup(name: string, ecosystem: PackageEcosystem): Promise<PackageRegistryInfo | null> {
      if (opts.mode === 'offline') return null
      return lookupNetwork(name, ecosystem)
    },
  }
}

export interface PackageCheckInput {
  wsRoot: string
  text: string
  /** The explicit opt-in — absent/false keeps the offline port (ZERO
   * registry calls, the acceptance criterion). */
  allowNetwork?: boolean
  fetchImpl?: RegistryFetch
  licensePolicy?: Parameters<typeof checkPackageSanity>[2]['licensePolicy']
}

export interface PackageCheckResult {
  mode: 'offline' | 'network'
  checked: number
  flagged: number
  findings: PackageSanityFinding[]
}

/** The route handler body: parse → lockfile names → port → engine. */
export async function runPackageCheck(input: PackageCheckInput): Promise<PackageCheckResult> {
  const suggestions = parseSuggestedPackages(input.text)
  const localNames = readLocalPackageNames(input.wsRoot)
  const port = createRegistryPort({
    mode: input.allowNetwork === true ? 'network' : 'offline',
    ...(input.fetchImpl !== undefined ? { fetchImpl: input.fetchImpl } : {}),
  })
  const report = await checkPackageSanity(suggestions, port, {
    localNames,
    ...(input.licensePolicy !== undefined ? { licensePolicy: input.licensePolicy } : {}),
  })
  return {
    mode: input.allowNetwork === true ? 'network' : 'offline',
    checked: report.checked,
    flagged: report.flagged,
    findings: report.findings,
  }
}
