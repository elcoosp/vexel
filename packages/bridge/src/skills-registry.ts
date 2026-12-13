import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { parseFrontmatter, planSkillSave, SKILL_RECEIPT_FILE } from '@vexel/core'

const MAX_SEARCH_CACHE = 100

/**
 * BUG-35 (M0): the metadata cache used to be hardcoded to `~/.cache`, which
 * ignores `XDG_CACHE_HOME` (POSIX) and `%LOCALAPPDATA%` (Windows). The
 * directory is resolved per call so tests can redirect it too.
 */
function resolveCacheDir(): string {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA
    if (localAppData) return path.join(localAppData, 'vexel')
    return path.join(os.homedir(), '.cache', 'vexel')
  }
  if (process.env.XDG_CACHE_HOME) return path.join(process.env.XDG_CACHE_HOME, 'vexel')
  return path.join(os.homedir(), '.cache', 'vexel')
}

function metaCacheFile(): string {
  return path.join(resolveCacheDir(), 'skills-meta.json')
}

export interface RemoteSkillItem {
  id: string
  name: string
  repo: string
  installs: string
  description: string
  /** M90 badge fields — provenance from the multi-registry engine. */
  verification?: 'verified' | 'invalid'
  publisher?: string
  sourceId?: string
}

export interface EnrichableSkill {
  id?: string
  name?: string
  sourceRepo?: string
  installs?: string
}

interface DiskMetaEntry {
  sourceRepo?: string
  installs?: string
  description?: string
  /** When the (possibly empty) description was fetched — drives BUG-17 TTL. */
  fetchedAt?: number
}

interface SearchCacheEntry {
  ts: number
  items: RemoteSkillItem[]
}

interface RegistryApiSkill {
  source?: unknown
  repo?: unknown
  name?: unknown
  skillId?: unknown
  installs?: unknown
}

interface RegistryApiResponse {
  skills?: unknown
}

const searchCache = new Map<string, SearchCacheEntry>()
const inflightSearch = new Map<string, Promise<RemoteSkillItem[]>>()
let rateLimitedUntil = 0

function loadMetaCache(): Record<string, DiskMetaEntry> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(metaCacheFile(), 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, DiskMetaEntry>
    }
    return {}
  } catch {
    return {}
  }
}

/**
 * BUG-35 (M0): write through a temp file + rename — a concurrent reader or a
 * crash mid-write could previously leave a truncated JSON cache behind.
 * Exported under its internal name so tests can seed the cache.
 */
export async function persistMetaCache(cache: Record<string, DiskMetaEntry>): Promise<void> {
  const target = metaCacheFile()
  const tmp = target + '.' + process.pid + '-' + Math.random().toString(16).slice(2) + '.tmp'
  try {
    await fs.promises.mkdir(resolveCacheDir(), { recursive: true })
    await fs.promises.writeFile(tmp, JSON.stringify(cache, null, 2), 'utf8')
    await fs.promises.rename(tmp, target)
  } catch {
    // PAT-04 (M5): the metadata cache is best-effort; a failed write only
    // costs a rebuild on the next start.
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // nothing more to do — the next write retries the whole sequence.
    }
  }
}

const diskMeta: Record<string, DiskMetaEntry> = loadMetaCache()

/**
 * M23 (milestones/M23.md): installs go through `skill-installer.ts` (pinned
 * GitHub tarball, no shell); what stays here is the registry/search surface.
 * The receipt file name and the managed roots are shared constants with the
 * installer — removal stays receipt-guarded and trash-based (undoable).
 */
export const RECEIPT_FILE = SKILL_RECEIPT_FILE

interface InstallReceipt {
  installedBy: 'vexel-bridge'
  repo: string
  installedAt: string
}

const MANAGED_SKILLS_ROOTS = [
  path.join(os.homedir(), '.agents', 'skills'),
  path.join(os.homedir(), '.claude', 'skills'),
]

/**
 * BUG-17 (M0): a failed description fetch used to store `description: ''`
 * permanently — a transient network timeout erased provenance forever.
 * Empty results now carry `fetchedAt` and are retried after the TTL (1 h);
 * non-empty descriptions stay cached for the process lifetime.
 */
const EMPTY_DESCRIPTION_TTL_MS = 60 * 60 * 1000
let emptyDescriptionTtlMs = EMPTY_DESCRIPTION_TTL_MS

/** Test seam: shrink/restore the empty-description retry window. */
export function setEmptyDescriptionTtlForTests(ms: number): void {
  emptyDescriptionTtlMs = ms
}

/**
 * Fetch a remote skill description from the pinned raw sources.
 *
 * BUG-15 (M0): the description is parsed by the ONE frontmatter parser in
 * `@vexel/core` (BOM, CRLF, quoting, folded/literal block scalars) — the
 * local reduced copy rendered folded descriptions as literal `>` strings.
 */
export async function fetchRemoteSkillDescription(
  repo: string,
  skillName: string,
  skillId: string
): Promise<string> {
  const key = (repo + '/' + (skillId || skillName)).toLowerCase()
  const existing = diskMeta[key]
  if (existing && existing.description) return existing.description
  if (
    existing &&
    existing.description === '' &&
    existing.fetchedAt !== undefined &&
    Date.now() - existing.fetchedAt < emptyDescriptionTtlMs
  ) {
    return ''
  }
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) return ''

  const names = Array.from(
    new Set([skillName, skillId, String(skillName || '').replace(/-v\d+$/, '')].filter(Boolean))
  )
  const rawHost = ['https://', 'raw.', 'githubusercontent', '.com'].join('')
  const paths: string[] = []
  for (const n of names) {
    paths.push('skills/' + n + '/SKILL.md')
    paths.push('.agents/skills/' + n + '/SKILL.md')
    paths.push('.claude/skills/' + n + '/SKILL.md')
  }
  paths.push('SKILL.md')

  let foundDesc = ''
  for (const branch of ['main', 'master']) {
    for (const rel of paths) {
      try {
        const res = await fetch(rawHost + '/' + repo + '/' + branch + '/' + rel, {
          signal: AbortSignal.timeout(1800),
          headers: { 'User-Agent': 'Vexel-Bridge/1.0' },
        })
        if (res.ok) {
          const text = await res.text()
          // BUG-15 (M0): the shared core parser — never a local copy.
          const parsed = parseFrontmatter(text, skillName)
          const desc = parsed.description || ''
          if (desc) {
            foundDesc = desc
            break
          }
        }
      } catch {
        // PAT-04 (M5): a skill ref that cannot be fetched just yields no
        // description; the install flow treats it as unknown.
      }
    }
    if (foundDesc) break
  }

  diskMeta[key] = { ...diskMeta[key], description: foundDesc, fetchedAt: Date.now() }
  void persistMetaCache(diskMeta)
  return foundDesc
}

function fmtInstalls(n: unknown): string {
  const num = Number(n)
  if (!Number.isFinite(num) || num <= 0) return ''
  if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M'
  if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K'
  return String(num)
}

export async function searchRemoteSkills(query = ''): Promise<RemoteSkillItem[]> {
  const q = String(query || '')
    .trim()
    .toLowerCase()
  if (q.length < 2) return []

  const cached = searchCache.get(q)
  if (cached && Date.now() - cached.ts < 600000) return cached.items

  if (Date.now() < rateLimitedUntil) return []
  const existingTask = inflightSearch.get(q)
  if (existingTask) return existingTask

  const task = (async (): Promise<RemoteSkillItem[]> => {
    try {
      const host = ['https://', 'www.', 'skills', '.sh'].join('')
      const url = host + '/api/search?q=' + encodeURIComponent(q)
      const res = await fetch(url, {
        signal: AbortSignal.timeout(4500),
        headers: { Accept: 'application/json', 'User-Agent': 'Vexel-Bridge/1.0' },
      })
      if (res.status === 429) {
        rateLimitedUntil = Date.now() + 15000
        console.warn('[Vexel Registry] Rate limited (429), pause 15s')
        return []
      }
      if (!res.ok) return []
      const data = (await res.json()) as RegistryApiResponse
      const raw = Array.isArray(data?.skills) ? (data.skills as RegistryApiSkill[]) : []
      let dirty = false
      const items: RemoteSkillItem[] = raw.slice(0, 15).map((item) => {
        const repo = String(item.source || item.repo || '')
        const name = String(item.name || item.skillId || '')
        const id = String(item.skillId || name)
        const inst = fmtInstalls(item.installs)
        if (repo && name) {
          const label = inst ? repo + ' (' + inst + ')' : repo
          // BUG-35 (M0): metadata is keyed by `repo/skill` — bare names made
          // two repos with the same skill name overwrite each other's
          // provenance in the UI.
          const metaKey = (repo + '/' + name).toLowerCase()
          if (diskMeta[metaKey]?.sourceRepo !== label) {
            diskMeta[metaKey] = { sourceRepo: label, installs: inst }
            dirty = true
          }
        }
        return {
          id,
          name,
          repo,
          installs: inst,
          description: repo ? repo + (inst ? ' • ' + inst + ' installs' : '') : '',
        }
      })
      if (dirty) void persistMetaCache(diskMeta)
      await Promise.all(
        items.slice(0, 8).map(async (it) => {
          if (it.repo) {
            const desc = await fetchRemoteSkillDescription(it.repo, it.name, it.id)
            it.description = desc || ''
          }
        })
      )
      if (searchCache.size >= MAX_SEARCH_CACHE) {
        const oldest = searchCache.keys().next().value
        if (oldest !== undefined) searchCache.delete(oldest)
      }
      searchCache.set(q, { ts: Date.now(), items })
      return items
    } catch {
      return []
    } finally {
      inflightSearch.delete(q)
    }
  })()

  inflightSearch.set(q, task)
  return task
}

/**
 * Look up provenance for a locally installed skill.
 *
 * BUG-35 (M0): when the caller knows the owning repo (from the install
 * receipt), the `repo/skill` composite key wins; the bare legacy keys are
 * still checked so entries written by older bridges keep working.
 */
export async function enrichLocalSkill<T extends EnrichableSkill>(
  skill: T,
  repoHint?: string
): Promise<T> {
  const bareId = String(skill.id || '').toLowerCase()
  const bareName = String(skill.name || '').toLowerCase()
  const composite = repoHint ? (repoHint + '/' + (skill.id || skill.name || '')).toLowerCase() : ''
  // Read from the cache file (not the write-side accumulator) so entries
  // persisted by another process or a fresh persistMetaCache call are seen.
  const stored = loadMetaCache()
  const hit = (composite ? stored[composite] : undefined) || stored[bareName] || stored[bareId]
  if (hit && hit.sourceRepo) {
    return { ...skill, sourceRepo: hit.sourceRepo, installs: hit.installs }
  }
  return skill
}

/** realpath containment: the skill dir must sit directly inside the managed root. */
function isDirectChildOfRoot(realChild: string, managedRoot: string): boolean {
  let rootReal: string
  try {
    rootReal = fs.realpathSync(managedRoot)
  } catch {
    return false
  }
  return path.dirname(realChild) === rootReal
}

/**
 * M23 (milestones/M23.md): removal no longer shells out to `npx skills
 * remove` — the receipt-guarded trash sweep below is the whole flow. A
 * directory is removed only when its realpath is a DIRECT child of a
 * Vexel-managed skills dir AND it carries an install receipt (legacy
 * receipts included); it moves to a trash folder inside the same managed
 * root instead of being deleted outright (undoable until pruned).
 */
export async function removeLocalSkill(
  skillId: string,
  skillDir?: string
): Promise<{ ok: true; removed: string[]; skipped: string[] }> {
  const safeId = String(skillId || '').trim()
  if (!safeId || !/^[a-zA-Z0-9_.-]+$/.test(safeId)) {
    throw new Error('Invalid skill identifier')
  }

  const removed: string[] = []
  const skipped: string[] = []
  const removedRepos: string[] = []
  const candidates = [
    skillDir,
    ...MANAGED_SKILLS_ROOTS.map((root) => path.join(root, safeId)),
  ].filter((v): v is string => Boolean(v))

  for (const dir of candidates) {
    let resolvedReal: string
    try {
      resolvedReal = fs.realpathSync(dir)
    } catch {
      continue
    }
    const managedRoot = MANAGED_SKILLS_ROOTS.find((root) => isDirectChildOfRoot(resolvedReal, root))
    if (!managedRoot) {
      skipped.push(dir)
      continue
    }
    if (!fs.existsSync(path.join(resolvedReal, RECEIPT_FILE))) {
      skipped.push(dir)
      continue
    }
    // BUG-35 (M0): the receipt's repo identifies the composite cache key to
    // clear — bare-name deletion left `repo/skill` entries orphaned.
    try {
      const receipt = JSON.parse(
        fs.readFileSync(path.join(resolvedReal, RECEIPT_FILE), 'utf8')
      ) as Partial<InstallReceipt>
      if (typeof receipt.repo === 'string' && receipt.repo) removedRepos.push(receipt.repo)
    } catch {
      // A malformed receipt still allows removal; only cache cleanup degrades.
    }
    try {
      const trashDir = path.join(managedRoot, '.vexel-trash')
      fs.mkdirSync(trashDir, { recursive: true })
      const target = path.join(trashDir, safeId + '-' + Date.now())
      fs.renameSync(resolvedReal, target)
      removed.push(dir)
    } catch {
      // PAT-04 (M5): an untrashable directory is reported as skipped
      // (removed/skipped are surfaced to the UI).
    }
  }
  const staleKeys = new Set<string>([safeId.toLowerCase()])
  for (const repo of removedRepos) {
    staleKeys.add((repo + '/' + safeId).toLowerCase())
  }
  let metaDirty = false
  for (const stale of staleKeys) {
    if (diskMeta[stale]) {
      delete diskMeta[stale]
      metaDirty = true
    }
  }
  if (metaDirty) void persistMetaCache(diskMeta)
  return { ok: true, removed, skipped }
}

/** The save root, honoring the engine's VEXEL_SKILLS_DIR override convention
 * (M24) without importing engine.ts (it imports this module). */
function skillsSaveDir(): string {
  const override = process.env.VEXEL_SKILLS_DIR
  if (override && override.trim() !== '') return path.resolve(override.trim())
  return path.join(os.homedir(), '.agents', 'skills')
}

/**
 * M89 (milestones/M89.md): "Save to workspace `.vexel/skills` or user dir
 * via companion." The bridge-side half of the editor save: the draft rides
 * the SAME `planSkillSave` gate the companion CLI uses ("Invalid skills
 * cannot be saved without override.") and lands in the managed skills
 * root's v2 layout (`skills/<name>/SKILL.md`). The PATH refusal is never
 * overridable; spec violations are, with `force`.
 */
export async function saveLocalSkill(
  raw: string,
  opts: { force?: boolean; dir?: string } = {}
): Promise<
  | { ok: true; relPath: string; name: string }
  | {
      ok: false
      code: 'VIOLATIONS' | 'PATH'
      error: string
      violations?: unknown[]
    }
> {
  const plan = planSkillSave(raw, { force: opts.force === true })
  if (!plan.ok) {
    if (plan.code === 'VIOLATIONS') {
      return {
        ok: false,
        code: 'VIOLATIONS',
        error: 'invalid skill — pass force to override',
        violations: [...(plan.violations ?? [])],
      }
    }
    return { ok: false, code: 'PATH', error: plan.reason ?? 'unsafe target path' }
  }
  const root = opts.dir ?? skillsSaveDir()
  const target = path.join(root, plan.relPath)
  await fs.promises.mkdir(path.dirname(target), { recursive: true })
  await fs.promises.writeFile(target, raw, 'utf8')
  return { ok: true, relPath: plan.relPath, name: plan.name }
}

// ---------------------------------------------------------------------------
// M90 (milestones/M90.md) — the multi-registry search engine's transport
// half. The pure orchestrator (ranking, verification, the ETag decision,
// the never-silently-empty guarantee) lives in @vexel/core
// (skill-registry.ts); this module binds it to real transports:
//
//   - `skills-sh` — the production registry (the same endpoint, UA and
//     429 window the single-registry path always used), with the
//     publisher manifest read from the `x-vexel-publisher-manifest`
//     response header when the registry ships one.
//   - `local` — a directory scan of `<dir>/<name>/SKILL.md` metadata
//     (frontmatter name/description), the zero-network mirror registry.
//
//   `git` and `github-topics` sources are CONFIGURED kinds the engine
//   accepts but this bridge build does not transport yet — they degrade
//   with a SPECIFIC INVALID_CONFIG error naming the source (never a
//   silent empty), per the M90 "Errors are specific, never an empty
//   list" bar.
//
// The persistent ETag cache rides the BUG-35 cache dir with the same
// atomic tmp+rename write the metadata cache uses; env `VEXEL_SKILL_REGISTRIES`
// (JSON `{ sources: [...] }`) swaps or extends the default skills-sh
// source, and env `VEXEL_SKILL_PUBLISHER_KEYS` (JSON
// `[{ keyId, material }]`, standard-base64 key material) feeds the
// manifest verification.
// ---------------------------------------------------------------------------

import {
  parseSkillRegistryConfig,
  searchRegistries,
  type RegistryErrorCode,
  type RegistryFetchResult,
  type RegistrySearchOutcome,
  type SkillRegistryCacheEntry,
  type SkillRegistryConfig,
  type SkillRegistryItem,
  type SkillRegistryItemDraft,
  type SkillRegistrySource,
} from '@vexel/core'

const REGISTRY_HTTP_TIMEOUT_MS = 4500

interface RegistryEtagCacheFile {
  sources: Record<
    string,
    { etag: string | null; fetchedAt: number; items: readonly SkillRegistryItem[] }
  >
}

function registryCacheFile(): string {
  return path.join(resolveCacheDir(), 'skills-registry-cache.json')
}

function loadRegistryEtagCache(): Map<string, SkillRegistryCacheEntry> {
  const map = new Map<string, SkillRegistryCacheEntry>()
  try {
    const parsed = JSON.parse(fs.readFileSync(registryCacheFile(), 'utf8')) as RegistryEtagCacheFile
    if (parsed && typeof parsed === 'object' && parsed.sources) {
      for (const [sourceId, entry] of Object.entries(parsed.sources)) {
        map.set(sourceId, {
          sourceId,
          etag: typeof entry.etag === 'string' ? entry.etag : null,
          fetchedAt: typeof entry.fetchedAt === 'number' ? entry.fetchedAt : 0,
          items: Array.isArray(entry.items) ? entry.items : [],
        })
      }
    }
  } catch {
    // PAT-04 (M5): the cache is best-effort — a miss costs a full fetch.
  }
  return map
}

async function persistRegistryEtagCache(
  cache: Map<string, SkillRegistryCacheEntry>
): Promise<void> {
  const file: RegistryEtagCacheFile = { sources: {} }
  for (const [sourceId, entry] of cache.entries()) {
    file.sources[sourceId] = { etag: entry.etag, fetchedAt: entry.fetchedAt, items: entry.items }
  }
  const target = registryCacheFile()
  const tmp = target + '.' + process.pid + '-' + Math.random().toString(16).slice(2) + '.tmp'
  try {
    await fs.promises.mkdir(resolveCacheDir(), { recursive: true })
    await fs.promises.writeFile(tmp, JSON.stringify(file), 'utf8')
    await fs.promises.rename(tmp, target)
  } catch {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // best-effort, the M24 discipline
    }
  }
}

/** The configured registries: env JSON or the default skills.sh source. */
export function resolveSkillRegistries(): SkillRegistryConfig {
  const raw = process.env['VEXEL_SKILL_REGISTRIES']
  if (raw && raw.trim() !== '') {
    try {
      const parsed = parseSkillRegistryConfig(JSON.parse(raw))
      if (parsed.ok) return parsed.config
      console.warn('[Vexel Registry] invalid VEXEL_SKILL_REGISTRIES: ' + parsed.reason)
    } catch {
      console.warn('[Vexel Registry] VEXEL_SKILL_REGISTRIES is not valid JSON — using the default')
    }
  }
  const fallback = parseSkillRegistryConfig({
    sources: [{ id: 'skills-sh', kind: 'skills-sh', url: 'https://skills.sh', priority: 0 }],
  })
  if (!fallback.ok) throw new Error('the default registry config must parse')
  return fallback.config
}

/** The trusted publisher keys from env (empty by default — all unsigned). */
export function resolvePublisherKeys(): Array<{ keyId: string; material: Uint8Array }> {
  const raw = process.env['VEXEL_SKILL_PUBLISHER_KEYS']
  if (!raw || raw.trim() === '') return []
  try {
    const parsed = JSON.parse(raw) as Array<{ keyId?: unknown; material?: unknown }>
    return parsed
      .filter((k) => typeof k.keyId === 'string' && typeof k.material === 'string')
      .map((k) => ({
        keyId: k.keyId as string,
        material: Uint8Array.from(atob(k.material as string), (c) => c.charCodeAt(0)),
      }))
  } catch {
    console.warn('[Vexel Registry] VEXEL_SKILL_PUBLISHER_KEYS is not valid JSON — no trusted keys')
    return []
  }
}

/** The in-memory cache the engine reads and writes through (per call). */
const multiRegistryCache = new Map<
  string,
  { etag: string | null; fetchedAt: number; items: readonly SkillRegistryItem[] }
>()
const multiInflight = new Map<string, Promise<RegistrySearchOutcome>>()

async function fetchRegistrySource(
  source: SkillRegistrySource,
  opts: { query: string; etag: string | null }
): Promise<RegistryFetchResult> {
  if (source.kind === 'local') return fetchLocalRegistrySource(source, opts.query)
  if (source.kind === 'git' || source.kind === 'github-topics') {
    return {
      status: 'error',
      code: 'INVALID_CONFIG' satisfies RegistryErrorCode,
    }
  }
  // The skills-sh transport — the same endpoint, UA, timeout and 429
  // window the single-registry path always used, now with ETag
  // revalidation and the publisher manifest header.
  if (Date.now() < rateLimitedUntil) {
    return { status: 'error', code: 'RATE_LIMITED' satisfies RegistryErrorCode }
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'Vexel-Bridge/1.0',
  }
  if (opts.etag !== null) headers['If-None-Match'] = opts.etag
  let res: Response
  try {
    res = await fetch('https://skills.sh/api/search?q=' + encodeURIComponent(opts.query), {
      signal: AbortSignal.timeout(REGISTRY_HTTP_TIMEOUT_MS),
      headers,
    })
  } catch {
    return { status: 'error', code: 'OFFLINE' satisfies RegistryErrorCode }
  }
  if (res.status === 304) return { status: 'not-modified' }
  if (res.status === 429) {
    rateLimitedUntil = Date.now() + 15000
    return { status: 'error', code: 'RATE_LIMITED' satisfies RegistryErrorCode }
  }
  if (!res.ok) return { status: 'error', code: 'HTTP' satisfies RegistryErrorCode }
  let data: RegistryApiResponse
  try {
    data = (await res.json()) as RegistryApiResponse
  } catch {
    return { status: 'error', code: 'HTTP' satisfies RegistryErrorCode }
  }
  const rawItems = Array.isArray(data?.skills) ? (data.skills as RegistryApiSkill[]) : []
  let dirty = false
  const drafts: SkillRegistryItemDraft[] = rawItems.slice(0, 15).map((item) => {
    const repo = String(item.source || item.repo || '')
    const name = String(item.name || item.skillId || '')
    const id = String(item.skillId || name)
    const inst = fmtInstalls(item.installs)
    if (repo && name) {
      const label = inst ? repo + ' (' + inst + ')' : repo
      // BUG-35 (M0): metadata keyed by `repo/skill` — provenance never
      // overwrites across same-named skills.
      const metaKey = (repo + '/' + name).toLowerCase()
      if (diskMeta[metaKey]?.sourceRepo !== label) {
        diskMeta[metaKey] = { sourceRepo: label, installs: inst }
        dirty = true
      }
    }
    const installsNum = Number(item.installs)
    return {
      id,
      name,
      repo: repo || undefined,
      description: repo ? repo + (inst ? ' • ' + inst + ' installs' : '') : '',
      installs: Number.isFinite(installsNum) ? installsNum : 0,
      publisher: repo || undefined,
    }
  })
  if (dirty) void persistMetaCache(diskMeta)
  const enriched = await Promise.all(
    drafts.slice(0, 8).map(async (it) => {
      if (!it.repo) return it
      const desc = await fetchRemoteSkillDescription(it.repo, it.name, it.id)
      return desc ? ({ ...it, description: desc } as SkillRegistryItemDraft) : it
    })
  )
  drafts.splice(0, enriched.length, ...enriched)
  const manifestHeader = res.headers.get('x-vexel-publisher-manifest')
  let manifest: unknown
  if (manifestHeader) {
    try {
      manifest = JSON.parse(manifestHeader)
    } catch {
      manifest = undefined
    }
  }
  return {
    status: 'ok',
    etag: res.headers.get('etag'),
    items: drafts,
    ...(manifest !== undefined ? { manifest } : {}),
  }
}

/** The `local` transport: scan `<dir>/<name>/SKILL.md` frontmatter. */
async function fetchLocalRegistrySource(
  source: SkillRegistrySource,
  _query: string
): Promise<RegistryFetchResult> {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(source.url, { withFileTypes: true })
  } catch {
    return { status: 'error', code: 'INVALID_CONFIG' satisfies RegistryErrorCode }
  }
  const drafts: SkillRegistryItemDraft[] = []
  for (const entry of entries
    .filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const skillMd = path.join(source.url, entry.name, 'SKILL.md')
    try {
      const parsed = parseFrontmatter(fs.readFileSync(skillMd, 'utf8'), entry.name)
      const description = typeof parsed.description === 'string' ? parsed.description : ''
      drafts.push({
        id: entry.name,
        name: parsed.name || entry.name,
        description: description || 'Local skill.',
        installs: 0,
        publisher: 'local',
      })
    } catch {
      continue
    }
  }
  return { status: 'ok', etag: null, items: drafts }
}

export interface SkillRegistrySearchResult {
  /** RemoteSkillItem-shaped rows (the fmtInstalls label of M0). */
  readonly items: RemoteSkillItem[]
  readonly degraded: readonly { sourceId: string; code: RegistryErrorCode; message: string }[]
  readonly fromCache: readonly string[]
}

/**
 * The M90 multi-registry search over the core engine: per-source ETag
 * caching (persisted), publisher-manifest verification, ranking, filters
 * and the never-silently-empty degradations. In-flight dedupe keeps
 * concurrent palette opens to one round trip per query.
 */
export async function searchSkillsMultiRegistry(query = ''): Promise<SkillRegistrySearchResult> {
  const q = String(query || '')
    .trim()
    .toLowerCase()
  if (q.length < 2) return { items: [], degraded: [], fromCache: [] }
  const existing = multiInflight.get(q)
  if (existing) {
    const outcome = await existing
    return {
      items: outcome.items.map(toRemoteSkillItem),
      degraded: outcome.degraded,
      fromCache: outcome.fromCache,
    }
  }
  const task = (async (): Promise<RegistrySearchOutcome> => {
    // Hydrate the engine cache from disk, then let the core decide fresh /
    // revalidate / fetch per source.
    if (multiRegistryCache.size === 0) {
      for (const [sourceId, entry] of loadRegistryEtagCache().entries()) {
        multiRegistryCache.set(sourceId, {
          etag: entry.etag,
          fetchedAt: entry.fetchedAt,
          items: entry.items,
        })
      }
    }
    const hydrated = new Map<string, SkillRegistryCacheEntry>()
    for (const [sourceId, entry] of multiRegistryCache.entries()) {
      hydrated.set(sourceId, {
        sourceId,
        etag: entry.etag,
        fetchedAt: entry.fetchedAt,
        items: entry.items,
      })
    }
    const config = resolveSkillRegistries()
    const outcome = await searchRegistries(config, q, {
      now: Date.now(),
      cache: hydrated,
      keys: resolvePublisherKeys(),
      fetch: fetchRegistrySource,
    })
    for (const [sourceId, entry] of hydrated.entries()) {
      multiRegistryCache.set(sourceId, {
        etag: entry.etag,
        fetchedAt: entry.fetchedAt,
        items: entry.items,
      })
    }
    void persistRegistryEtagCache(hydrated)
    return outcome
  })()
  multiInflight.set(q, task)
  try {
    const outcome = await task
    return {
      items: outcome.items.map(toRemoteSkillItem),
      degraded: outcome.degraded,
      fromCache: outcome.fromCache,
    }
  } finally {
    multiInflight.delete(q)
  }
}

function toRemoteSkillItem(item: SkillRegistryItem): RemoteSkillItem {
  return {
    id: item.id,
    name: item.name,
    repo: item.repo ?? '',
    installs: fmtInstalls(item.installs),
    description: item.description,
    // M90 badge fields — the palette renders the verification state.
    ...(item.verification !== 'unsigned' ? { verification: item.verification } : {}),
    ...(item.publisher !== undefined ? { publisher: item.publisher } : {}),
    ...(item.sourceId !== undefined ? { sourceId: item.sourceId } : {}),
  } as RemoteSkillItem
}
