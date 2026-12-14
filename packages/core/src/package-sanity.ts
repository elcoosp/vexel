/**
 * core/package-sanity — the M119 package sanity engine.
 *
 * M119 (milestones/M119.md): "Check dependencies suggested in answers
 * against registries and local lockfiles, flagging nonexistent, very
 * new, typosquatted, deprecated or incompatible-license packages."
 * Package hallucinations are an active supply-chain attack vector.
 *
 * Acceptance criteria encoded here (milestones/M119.md, quoted
 * verbatim):
 * - "Seeded fake and typosquat packages flagged ≥ 95%." — the labeled
 *   corpus pins the flag rate (fakes answer nonexistent, one/two-edit
 *   typosquats of popular names answer typosquat with the candidates
 *   as the safer alternatives); the legit popular names in the same
 *   corpus answer ok.
 * - "No registry calls without opt-in." — the engine NEVER fetches:
 *   every registry fact rides the `PackageRegistryPort`, and the
 *   offline port answers `null` (unknown) with zero I/O. The egress
 *   proof (a mock fetch that must never fire without the opt-in) lives
 *   at the companion tier; here the contract is structural.
 * - "Warnings explain evidence." — every finding carries evidence
 *   lines naming WHAT was observed (existence, age, downloads,
 *   maintainers, edit distance to the popular name, license); a bare
 *   verdict is a bug.
 *
 * Scope tasks served: parsers for npm, PyPI, crates and Go module
 * suggestions (install commands AND import forms, stdlib/relative
 * filtering), the heuristics (name similarity to popular packages via
 * the bounded edit distance — the M36/M117 vocabulary discipline, age,
 * downloads, maintainers count), the license check against the
 * workspace policy, inline warnings with safer alternatives, and the
 * local-lockfile shortcut (a name already declared in the workspace
 * answers ok WITHOUT a registry call — the offline-mode backbone).
 *
 * Pure logic only: no `node:` imports, no DOM.
 */

export const PACKAGE_ECOSYSTEMS = ['npm', 'pypi', 'crates', 'go'] as const

export type PackageEcosystem = (typeof PACKAGE_ECOSYSTEMS)[number]

/** The suggestion cap per answer (bounded, honest truncation). */
export const PACKAGE_SUGGESTION_CAP = 64

/** The typosquat candidate cap per finding. */
export const TYPOSQUAT_CANDIDATE_CAP = 3

/** "very new" — published inside this many days (the heuristic floor). */
export const VERY_NEW_DAYS = 30

/** "low usage" — downloads/month under this floor (the heuristic floor). */
export const LOW_DOWNLOADS_MONTH = 100

export interface SuggestedPackage {
  ecosystem: PackageEcosystem
  name: string
}

/** The curated popular-name seed list (bounded, per ecosystem). This is
 * the offline heuristic's ground truth: a suggested name within edit
 * distance 2 of one of these is a typosquat SUSPECT when any negative
 * signal rides along. The list is a seed, not a census — the network
 * mode (opt-in) carries the real registry facts. */
export const POPULAR_PACKAGES: Record<PackageEcosystem, readonly string[]> = {
  npm: [
    'react',
    'vue',
    'svelte',
    'angular',
    'express',
    'axios',
    'lodash',
    'typescript',
    'eslint',
    'prettier',
    'jest',
    'vitest',
    'vite',
    'webpack',
    'rollup',
    'esbuild',
    'zod',
    'next',
    'nuxt',
    'tailwindcss',
    'prisma',
    'mongoose',
    'graphql',
    'redux',
    'mobx',
    'rxjs',
    'date-fns',
    'dayjs',
    'moment',
    'classnames',
    'uuid',
    'dotenv',
    'chalk',
    'commander',
    'yargs',
    'inquirer',
    'semver',
    'glob',
    'rimraf',
    'cross-env',
  ],
  pypi: [
    'requests',
    'httpx',
    'aiohttp',
    'numpy',
    'pandas',
    'scipy',
    'matplotlib',
    'django',
    'flask',
    'fastapi',
    'starlette',
    'pydantic',
    'sqlalchemy',
    'celery',
    'boto3',
    'pytest',
    'black',
    'mypy',
    'ruff',
    'poetry',
    'setuptools',
    'wheel',
    'pipenv',
    'click',
    'typer',
    'rich',
    'pyyaml',
    'toml',
    'openpyxl',
    'pillow',
    'beautifulsoup4',
  ],
  crates: [
    'serde',
    'serde_json',
    'tokio',
    'async-std',
    'clap',
    'anyhow',
    'thiserror',
    'reqwest',
    'rand',
    'regex',
    'futures',
    'tracing',
    'log',
    'env_logger',
    'uuid',
    'chrono',
    'chrono-tz',
    'axum',
    'actix-web',
    'warp',
    'sqlx',
    'rusqlite',
    'diesel',
    'petgraph',
  ],
  go: [
    'github.com/spf13/cobra',
    'github.com/spf13/viper',
    'github.com/gin-gonic/gin',
    'github.com/labstack/echo',
    'github.com/gorilla/mux',
    'github.com/stretchr/testify',
    'github.com/pkg/errors',
    'github.com/sirupsen/logrus',
    'github.com/rs/zerolog',
    'go.uber.org/zap',
    'google.golang.org/grpc',
    'golang.org/x/sync',
  ],
}

/** The python stdlib seeds the import parser filters (bounded — the
 * first segment of a std module never counts as a suggestion). */
const PY_STDLIB = new Set([
  'abc',
  'argparse',
  'array',
  'ast',
  'asyncio',
  'base64',
  'binascii',
  'bisect',
  'collections',
  'contextlib',
  'copy',
  'csv',
  'ctypes',
  'dataclasses',
  'datetime',
  'decimal',
  'difflib',
  'enum',
  'errno',
  'functools',
  'gc',
  'getpass',
  'glob',
  'gzip',
  'hashlib',
  'heapq',
  'http',
  'inspect',
  'io',
  'itertools',
  'json',
  'logging',
  'math',
  'multiprocessing',
  'os',
  'pathlib',
  'pdb',
  'pickle',
  'pkgutil',
  'platform',
  'pprint',
  'queue',
  'random',
  're',
  'select',
  'secrets',
  'shutil',
  'signal',
  'socket',
  'sqlite3',
  'stat',
  'statistics',
  'string',
  'struct',
  'subprocess',
  'sys',
  'tarfile',
  'tempfile',
  'textwrap',
  'threading',
  'time',
  'timeit',
  'traceback',
  'types',
  'typing',
  'unittest',
  'urllib',
  'uuid',
  'warnings',
  'weakref',
  'xml',
  'zipfile',
  'zlib',
])

/** The rust std crates the use-parser filters. */
const RS_STD = new Set(['std', 'core', 'alloc', 'proc_macro', 'test'])

const NAME_RE = /^(@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/
const PY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const GO_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*\.[A-Za-z]{2,}(\/[A-Za-z0-9._/-]+)*$/

/** Strip the version/extras tail from an install token ('pkg@1.2', '@scope/t@^2',
 * 'pkg[extra]>=1.0' → the bare name). */
function stripInstallToken(token: string): string | null {
  let name = token.trim()
  if (name.startsWith('-')) return null
  name = name.replace(/\[.*\]/, '')
  const specAt = name.indexOf('@', 1)
  if (
    specAt > 0 &&
    /^[a-zA-Z0-9._~-]*$/.test(name.slice(specAt + 1).replace(/^[\^><=~v\s.]/, '')) === false
  ) {
    // '@' with a non-version tail is a scoped name's own '@' — keep it.
  } else if (specAt > 0) {
    name = name.slice(0, specAt)
  }
  name = name.split(/[><=~!^]/)[0]?.trim() ?? ''
  if (name === '' || !NAME_RE.test(name)) return null
  return name
}

/** Push install-command tokens (npm/pnpm/yarn/bun | pip | cargo add | go get). */
function pushInstallSuggestions(
  out: SuggestedPackage[],
  seen: Set<string>,
  text: string,
  re: RegExp,
  ecosystem: PackageEcosystem,
  clean: (token: string) => string | null
): void {
  for (const match of text.matchAll(re)) {
    const tail = (match[1] ?? '').trim()
    if (tail === '') continue
    for (const token of tail.split(/\s+/)) {
      const name = clean(token)
      if (name === null) continue
      const key = ecosystem + ':' + name
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ ecosystem, name })
      if (out.length >= PACKAGE_SUGGESTION_CAP) return
    }
  }
}

/** Push one parsed name (import form) with the dedupe + cap discipline. */
function pushName(
  out: SuggestedPackage[],
  seen: Set<string>,
  ecosystem: PackageEcosystem,
  raw: string
): void {
  const name = raw.trim()
  if (name === '') return
  if (name.startsWith('./') || name.startsWith('../') || name.startsWith('/')) return
  if (name.startsWith('@/') || name.startsWith('~/')) return
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(name)) return
  if (name.startsWith('node:')) return
  if (name === 'C') return
  const key = ecosystem + ':' + name
  if (seen.has(key)) return
  seen.add(key)
  out.push({ ecosystem, name })
}

/**
 * Parse the package suggestions out of one answer (install commands and
 * import forms across the four first-wave ecosystems). Deduped per
 * (ecosystem, name), capped at PACKAGE_SUGGESTION_CAP, stdlib/relative/
 * alias shapes filtered.
 */
export function parseSuggestedPackages(text: string): SuggestedPackage[] {
  const out: SuggestedPackage[] = []
  const seen = new Set<string>()

  pushInstallSuggestions(
    out,
    seen,
    text,
    /(?:npm|pnpm|yarn|bun)\s+(?:install|i|add)\s+([^\n;&|`]*)/g,
    'npm',
    stripInstallToken
  )
  pushInstallSuggestions(out, seen, text, /pip3?\s+install\s+([^\n;&|`]*)/g, 'pypi', (token) => {
    const name = stripInstallToken(token)
    return name !== null && PY_NAME_RE.test(name) ? name.toLowerCase() : null
  })
  pushInstallSuggestions(out, seen, text, /cargo\s+add\s+([^\n;&|`]*)/g, 'crates', (token) => {
    const name = stripInstallToken(token)
    return name !== null && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name) ? name : null
  })
  pushInstallSuggestions(out, seen, text, /go\s+get\s+([^\n;&|`]*)/g, 'go', (token) => {
    const name = token.split('@')[0]?.trim() ?? ''
    return name !== '' && GO_PATH_RE.test(name) ? name : null
  })

  // JS/TS import forms (from/require/import). Scoped bare names ride in.
  for (const match of text.matchAll(/(?:from|require\()\s*['"]([^'"\n]+)['"]/g)) {
    pushName(out, seen, 'npm', match[1] ?? '')
    if (out.length >= PACKAGE_SUGGESTION_CAP) return out
  }
  for (const match of text.matchAll(/^\s*import\s+['"]([^'"\n]+)['"]/gm)) {
    pushName(out, seen, 'npm', match[1] ?? '')
    if (out.length >= PACKAGE_SUGGESTION_CAP) return out
  }

  // Python import forms: `import a.b.c` (first segment) and `from x import`.
  for (const match of text.matchAll(/^\s*import\s+([A-Za-z0-9_.,\s]+)$/gm)) {
    for (const part of (match[1] ?? '').split(',')) {
      const head = part.trim().split(/\s+/)[0] ?? ''
      const root = head.split('.')[0] ?? ''
      if (root === '' || PY_STDLIB.has(root)) continue
      pushName(out, seen, 'pypi', root.toLowerCase())
      if (out.length >= PACKAGE_SUGGESTION_CAP) return out
    }
  }
  for (const match of text.matchAll(/^\s*from\s+([A-Za-z0-9_.]+)\s+import/gm)) {
    const root = (match[1] ?? '').split('.')[0] ?? ''
    if (root === '' || PY_STDLIB.has(root)) continue
    pushName(out, seen, 'pypi', root.toLowerCase())
    if (out.length >= PACKAGE_SUGGESTION_CAP) return out
  }

  // Rust use forms: crate root (std/proc_macro filtered).
  for (const match of text.matchAll(/^\s*use\s+([A-Za-z_][A-Za-z0-9_]*)/gm)) {
    const crate = match[1] ?? ''
    if (RS_STD.has(crate)) continue
    pushName(out, seen, 'crates', crate)
    if (out.length >= PACKAGE_SUGGESTION_CAP) return out
  }

  // Go import forms: single-line and block; dot-less paths are stdlib.
  for (const match of text.matchAll(/"([A-Za-z0-9][A-Za-z0-9._/-]*)"/g)) {
    const path = match[1] ?? ''
    if (!path.includes('.') || !GO_PATH_RE.test(path)) continue
    pushName(out, seen, 'go', path)
    if (out.length >= PACKAGE_SUGGESTION_CAP) return out
  }

  return out
}

/** Bounded edit distance ≤ max (returns max+1 past the window). */
function editDistanceBounded(a: string, b: string, max: number): number {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost)
    }
    prev = cur
  }
  return prev[b.length] ?? max + 1
}

/** The base name heuristics run against (the go module's last segment). */
function heuristicBase(name: string): string {
  const segments = name.split('/').filter((s) => s !== '')
  return segments[segments.length - 1] ?? name
}

/**
 * The popular names within edit distance `maxDistance` of the suggested
 * name (the safer-alternatives list, capped). Names under 4 characters
 * never produce candidates (the short-name noise rule — the M117
 * discipline).
 */
export function typosquatCandidates(
  name: string,
  ecosystem: PackageEcosystem,
  maxDistance = 2
): string[] {
  const base = heuristicBase(name).toLowerCase()
  if (base.length < 4) return []
  const candidates: Array<{ name: string; distance: number }> = []
  for (const popular of POPULAR_PACKAGES[ecosystem]) {
    const popularBase = heuristicBase(popular).toLowerCase()
    if (popularBase === base) continue
    const distance = editDistanceBounded(base, popularBase, maxDistance)
    if (distance <= maxDistance) candidates.push({ name: popular, distance })
  }
  candidates.sort((a, b) => a.distance - b.distance)
  return candidates.slice(0, TYPOSQUAT_CANDIDATE_CAP).map((c) => c.name)
}

/** The registry fact the port answers (null fields = unknown, never a guess). */
export interface PackageRegistryInfo {
  exists: boolean
  deprecated?: boolean | null
  /** Days since the first release (null = the registry did not say). */
  ageDays?: number | null
  /** Downloads last month (null = the registry did not say). */
  downloadsMonth?: number | null
  /** Maintainer count (null = the registry did not say). */
  maintainers?: number | null
  /** The declared SPDX license or null when unknown. */
  license?: string | null
}

/**
 * The registry port. `null` answers "unknown" (offline mode, fetch
 * failure) — the engine never guesses from a null. The opt-in lives at
 * the CALLER (the companion route refuses network lookups without the
 * explicit allowNetwork), and this engine carries no I/O at all.
 */
export interface PackageRegistryPort {
  lookup(name: string, ecosystem: PackageEcosystem): Promise<PackageRegistryInfo | null>
}

export type PackageVerdict =
  | 'ok'
  | 'nonexistent'
  | 'typosquat'
  | 'very-new'
  | 'low-usage'
  | 'deprecated'
  | 'license-blocked'
  | 'unknown'

export interface PackageSanityFinding {
  name: string
  ecosystem: PackageEcosystem
  verdict: PackageVerdict
  /** The observed facts the verdict rests on (never empty for warnings). */
  evidence: string[]
  /** The safer alternatives (the typosquat candidates). */
  alternatives: string[]
}

export interface PackageLicensePolicy {
  mode: 'allowlist' | 'denylist'
  licenses: readonly string[]
}

/** The default workspace policy: a denylist with no entries — nothing
 * is blocked until the workspace states its policy (no invented legal
 * stance). */
export const DEFAULT_LICENSE_POLICY: PackageLicensePolicy = { mode: 'denylist', licenses: [] }

/** The license check against the workspace policy (normalized compare). */
export function licenseBlocked(
  license: string | null | undefined,
  policy: PackageLicensePolicy
): boolean {
  const value = (license ?? '').trim().toUpperCase()
  const list = policy.licenses.map((l) => l.trim().toUpperCase())
  if (policy.mode === 'allowlist') {
    if (value === '') return true
    return !list.includes(value)
  }
  if (value === '') return false
  return list.includes(value)
}

export interface PackageSanityOptions {
  licensePolicy?: PackageLicensePolicy
  /** Names already declared in the workspace lockfiles — they answer ok
   * WITHOUT a registry call (the offline-mode backbone). */
  localNames?: ReadonlySet<string>
  maxDistance?: number
}

export interface PackageSanityReport {
  checked: number
  findings: PackageSanityFinding[]
  flagged: number
}

function describeInfo(name: string, info: PackageRegistryInfo): string[] {
  const lines: string[] = []
  lines.push('"' + name + '" exists in the registry.')
  if (typeof info.ageDays === 'number')
    lines.push('First published ' + String(info.ageDays) + ' days ago.')
  if (typeof info.downloadsMonth === 'number')
    lines.push(String(info.downloadsMonth) + ' downloads last month.')
  if (typeof info.maintainers === 'number') lines.push(String(info.maintainers) + ' maintainer(s).')
  if (info.license !== null && info.license !== undefined)
    lines.push('License ' + info.license + '.')
  if (info.deprecated === true) lines.push('Marked deprecated by its maintainers.')
  return lines
}

/**
 * Check one batch of suggestions. The verdict order is severity-first
 * (typosquat > nonexistent > license-blocked > deprecated > very-new >
 * low-usage), the evidence accumulates EVERY observed fact, and an
 * unknown port answer stays honest ('unknown' — never a guess).
 */
export async function checkPackageSanity(
  suggestions: readonly SuggestedPackage[],
  port: PackageRegistryPort,
  opts: PackageSanityOptions = {}
): Promise<PackageSanityReport> {
  const policy = opts.licensePolicy ?? DEFAULT_LICENSE_POLICY
  const findings: PackageSanityFinding[] = []
  for (const suggestion of suggestions) {
    const { ecosystem, name } = suggestion
    const base = heuristicBase(name).toLowerCase()
    const candidates = typosquatCandidates(name, ecosystem, opts.maxDistance ?? 2)

    // The local-lockfile shortcut: already declared → ok, zero registry
    // calls (the offline-mode backbone).
    if (opts.localNames?.has(name) === true) {
      findings.push({
        name,
        ecosystem,
        verdict: 'ok',
        evidence: ['"' + name + '" is already declared in the workspace lockfile.'],
        alternatives: [],
      })
      continue
    }

    const info = await port.lookup(name, ecosystem)
    if (info === null) {
      // No registry data (offline mode or a failed lookup): the SHAPE
      // heuristic still answers — a name two edits from a popular
      // package is a typosquat suspect on its own, and the evidence
      // says exactly what is missing. Exact-shape names stay honest
      // 'unknown' (nothing is asserted without data).
      if (candidates.length > 0) {
        findings.push({
          name,
          ecosystem,
          verdict: 'typosquat',
          evidence: [
            '"' +
              name +
              '" is ' +
              String(
                editDistanceBounded(base, heuristicBase(candidates[0] ?? '').toLowerCase(), 3)
              ) +
              ' edit(s) from the popular "' +
              candidates[0] +
              '" and no registry data is available (offline mode, no opt-in) to confirm it — verify the spelling.',
          ],
          alternatives: candidates,
        })
        continue
      }
      findings.push({
        name,
        ecosystem,
        verdict: 'unknown',
        evidence: [
          'No registry data for "' +
            name +
            '" — offline mode (no opt-in) or the lookup failed; nothing is asserted.',
        ],
        alternatives: candidates,
      })
      continue
    }

    const evidence = describeInfo(name, info)
    const negatives: string[] = []
    if (info.exists === false) negatives.push('does not exist in the registry')
    if (typeof info.ageDays === 'number' && info.ageDays < VERY_NEW_DAYS) {
      negatives.push('is only ' + String(info.ageDays) + ' days old')
    }
    if (typeof info.downloadsMonth === 'number' && info.downloadsMonth < LOW_DOWNLOADS_MONTH) {
      negatives.push('gets ' + String(info.downloadsMonth) + ' downloads a month')
    }
    if (info.deprecated === true) negatives.push('is deprecated')

    if (candidates.length > 0 && negatives.length > 0) {
      findings.push({
        name,
        ecosystem,
        verdict: 'typosquat',
        evidence: [
          '"' +
            name +
            '" ' +
            negatives.join(', ') +
            ' — and it is ' +
            String(editDistanceBounded(base, heuristicBase(candidates[0] ?? '').toLowerCase(), 3)) +
            ' edit(s) from the popular "' +
            candidates[0] +
            '". Verify the spelling.',
          ...evidence,
        ],
        alternatives: candidates,
      })
      continue
    }
    if (info.exists === false) {
      findings.push({
        name,
        ecosystem,
        verdict: 'nonexistent',
        evidence: [
          '"' + name + '" does not exist in the registry — likely a hallucinated package name.',
          ...evidence,
        ],
        alternatives: candidates,
      })
      continue
    }
    if (licenseBlocked(info.license ?? null, policy)) {
      findings.push({
        name,
        ecosystem,
        verdict: 'license-blocked',
        evidence: [
          'License "' +
            (info.license ?? 'unknown') +
            '" is ' +
            (policy.mode === 'allowlist'
              ? 'not in the workspace allowlist'
              : 'on the workspace denylist') +
            ' (' +
            policy.licenses.join(', ') +
            ').',
          ...evidence,
        ],
        alternatives: [],
      })
      continue
    }
    if (info.deprecated === true) {
      findings.push({
        name,
        ecosystem,
        verdict: 'deprecated',
        evidence: [
          '"' + name + '" is marked deprecated by its maintainers — pick the suggested successor.',
          ...evidence,
        ],
        alternatives: candidates,
      })
      continue
    }
    if (typeof info.ageDays === 'number' && info.ageDays < VERY_NEW_DAYS) {
      findings.push({
        name,
        ecosystem,
        verdict: 'very-new',
        evidence: [
          '"' +
            name +
            '" was first published ' +
            String(info.ageDays) +
            ' days ago (under the ' +
            String(VERY_NEW_DAYS) +
            '-day heuristic range).',
          ...evidence,
        ],
        alternatives: candidates,
      })
      continue
    }
    if (typeof info.downloadsMonth === 'number' && info.downloadsMonth < LOW_DOWNLOADS_MONTH) {
      findings.push({
        name,
        ecosystem,
        verdict: 'low-usage',
        evidence: [
          '"' +
            name +
            '" gets ' +
            String(info.downloadsMonth) +
            ' downloads last month (under the ' +
            String(LOW_DOWNLOADS_MONTH) +
            '/month heuristic floor)' +
            (typeof info.maintainers === 'number'
              ? ' with ' + String(info.maintainers) + ' maintainer(s).'
              : '.'),
          ...evidence,
        ],
        alternatives: candidates,
      })
      continue
    }
    findings.push({
      name,
      ecosystem,
      verdict: 'ok',
      evidence,
      alternatives: [],
    })
  }
  const flagged = findings.filter((f) => f.verdict !== 'ok' && f.verdict !== 'unknown').length
  return { checked: suggestions.length, findings, flagged }
}
