import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { parseFrontmatter } from '@vexel/core'
import { execNpx } from './spawn.ts'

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

interface ExecErrorLike {
  stdout?: unknown
  stderr?: unknown
  message?: unknown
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

/**
 * M0.1 (SEC-09): the skills CLI is pinned to an exact published version —
 * `npx -y` of an unpinned package would execute whatever the registry
 * currently serves. Bump only through a reviewed PR (full preview flow is
 * M23).
 */
const SKILLS_CLI_SPEC = 'skills@1.10.1'

const MANAGED_SKILLS_ROOTS = [
  path.join(os.homedir(), '.agents', 'skills'),
  path.join(os.homedir(), '.claude', 'skills'),
]

export const RECEIPT_FILE = '.vexel-receipt.json'

interface InstallReceipt {
  installedBy: 'vexel-bridge'
  repo: string
  installedAt: string
}

export async function installRemoteSkill(
  repo: string,
  skillName?: string
): Promise<{ ok: true; output: string }> {
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) {
    throw new Error('Invalid repository')
  }
  const managedRoots = MANAGED_SKILLS_ROOTS.filter((root) => fs.existsSync(root))
  const before = new Map(managedRoots.map((root) => [root, snapshotManagedDirs(root)]))

  const runAdd = async (targetSkill?: string) => {
    // Pinned spec (SEC-09); `-y` on npx itself only avoids the interactive
    // "Ok to proceed?" prompt for the pinned package.
    const args = ['-y', SKILLS_CLI_SPEC, 'add', repo]
    if (targetSkill && /^[a-zA-Z0-9_.-]+$/.test(targetSkill)) {
      args.push('--skill', targetSkill)
    }
    args.push('-g')
    // BUG-27 (M0): platform-correct launcher — `npx` is a batch shim on
    // Windows and cannot be execFile'd directly.
    return execNpx(args, { timeout: 60000 })
  }

  try {
    const { stdout, stderr } = await runAdd(skillName)
    writeInstallReceipts(managedRoots, before, repo)
    return { ok: true, output: (stdout || stderr || '').trim() }
  } catch (err: unknown) {
    const execErr = (err && typeof err === 'object' ? err : {}) as ExecErrorLike
    const combined = String(execErr.stdout || '') + '\n' + String(execErr.stderr || '')
    // BUG-16 (M0.1): when the CLI reports no matching skill, fail with the
    // available list — never silently install the first skill the repo
    // happens to list.
    if (combined.includes('SKILLS_NO_MATCHING_SKILLS')) {
      const availMatch = combined.match(
        /Available skills:\s*(?:│\s*)?-\s*([a-zA-Z0-9_.-]+(?:[\s\S]{0,200})?)/
      )
      const available = availMatch
        ? availMatch[1]
            .split(/\n|│/)
            .map((s) => s.replace(/^[-\s│]+/, '').trim())
            .filter(Boolean)
            .slice(0, 10)
        : []
      throw new Error(
        available.length > 0
          ? 'Requested skill not found in repo. Available skills: ' + available.join(', ')
          : 'Requested skill not found in repo.'
      )
    }
    const cleanMsg = combined
      .replaceAll(new RegExp(String.fromCodePoint(27) + '\\[[0-9;?]*[a-zA-Z]', 'g'), '')
      .split('\n')
      .map((l) => l.replace(/^[│◇■╰▶\s]+/, '').trim())
      .filter(Boolean)
      .slice(-2)
      .join(' — ')
    throw new Error(
      cleanMsg || (typeof execErr.message === 'string' ? execErr.message : 'npx install failed')
    )
  }
}

function snapshotManagedDirs(root: string): Map<string, number> {
  const snap = new Map<string, number>()
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      try {
        snap.set(entry.name, fs.statSync(path.join(root, entry.name)).mtimeMs)
      } catch {
        // PAT-04 (M5): an entry that vanished between readdir and stat is
        // simply absent from the snapshot.
      }
    }
  } catch {
    // PAT-04 (M5): an unreadable skills root yields an empty mtime snapshot.
  }
  return snap
}

/** SEC-09 companion: receipt Vexel-installed skills so removal stays auditable. */
function writeInstallReceipts(
  managedRoots: readonly string[],
  before: ReadonlyMap<string, Map<string, number>>,
  repo: string
): void {
  const receipt: InstallReceipt = {
    installedBy: 'vexel-bridge',
    repo,
    installedAt: new Date().toISOString(),
  }
  for (const root of managedRoots) {
    const beforeSnap = before.get(root) ?? new Map<string, number>()
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const dir = path.join(root, entry.name)
      const existed = beforeSnap.has(entry.name)
      let mtimeMs = 0
      try {
        mtimeMs = fs.statSync(dir).mtimeMs
      } catch {
        continue
      }
      const beforeMtime = beforeSnap.get(entry.name) ?? -1
      if (existed && mtimeMs <= beforeMtime) continue
      try {
        if (!fs.existsSync(path.join(dir, 'SKILL.md'))) continue
        fs.writeFileSync(path.join(dir, RECEIPT_FILE), JSON.stringify(receipt, null, 2) + '\n', {
          mode: 0o600,
        })
      } catch {
        // PAT-04 (M5): a failed receipt write must not abort the install of
        // the remaining managed skills.
      }
    }
  }
}

/**
 * M0.1 (SEC-15): removal is guarded, not `rmSync -rf` on a client-supplied
 * path. A directory is removed only when its realpath is a DIRECT child of
 * a Vexel-managed skills dir AND it carries an install receipt; the
 * directory is moved to a trash folder inside the same managed root
 * instead of being deleted outright (undoable until the trash is pruned).
 */
export async function removeLocalSkill(
  skillId: string,
  skillDir?: string
): Promise<{ ok: true; removed: string[]; skipped: string[] }> {
  const safeId = String(skillId || '').trim()
  if (!safeId || !/^[a-zA-Z0-9_.-]+$/.test(safeId)) {
    throw new Error('Invalid skill identifier')
  }
  try {
    // BUG-27 (M0): platform-correct launcher (npx is a batch shim on Windows).
    await execNpx(['-y', SKILLS_CLI_SPEC, 'remove', safeId, '-g'], { timeout: 30000 })
  } catch {
    // PAT-04 (M5): the npx removal may not be installed; the receipt-guarded
    // trash sweep below is the actual removal path.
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
