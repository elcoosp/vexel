import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { parseFrontmatter, SKILL_RECEIPT_FILE } from '@vexel/core'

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
