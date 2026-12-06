/**
 * M24 (milestones/M24.md) — Skill index and cache: mtime-keyed, lazy
 * references.
 *
 * "Make skill listing fast and small: persistent mtime-keyed index, lazy
 *  reference loading, bounded concurrency, and one payload shape."
 *
 * PERF-06: the old `listLocalSkills()` re-read every skill file, re-parsed
 * frontmatter, re-scanned warnings and rebuilt the smart/full split on
 * every request — the payload tripled and large skill libraries made the
 * palette slow to open. The index below persists per-skill metadata plus a
 * stat signature (mtime/size/sha256 per file); a warm list revalidates by
 * stat ONLY (no content reads for unchanged skills), rebuilding just the
 * entries that moved. Content rides the wire only when one skill
 * (`getSkillContent`, `/v1/skills/:id`) or one reference
 * (`getSkillRef`, `/v1/skills/:id/refs/:path`) is fetched on demand.
 *
 * Budgets (milestones/M24.md): warm list of 200 skills < 50 ms and
 * < 200 kB; cold start < 500 ms for 500 skills. Rebuilds run through a
 * bounded concurrency pool (8) with abort support; `watchSkillIndex`
 * exposes file-watcher invalidation where the platform provides fs.watch.
 */
import crypto from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  DEFAULT_IGNORED_DIRS,
  SKILL_RECEIPT_FILE,
  checkRelativePath,
  isInside,
  isQuarantined,
  normalizeRelPath,
  parseFrontmatter,
  scanSkillWarnings,
  type SkillReceipt,
  type SkillWarning,
} from '@vexel/core'
import {
  ALLOWED_SKILL_EXT,
  collectReferenceFiles,
  getErrnoCode,
  IGNORED_SKILL_FILES,
  type SkillReferenceFile,
} from './engine.ts'
import { readReceipt } from './skill-installer.ts'
import { enrichLocalSkill } from './skills-registry.ts'

const INDEX_VERSION = 1

/** One stat signature: mtime + size decide validity, hash is provenance. */
export interface SkillIndexFileStat {
  relPath: string
  mtimeMs: number
  size: number
  hash: string
}

/** Reference metadata without content (the lazy part of the payload). */
export interface SkillRefMeta {
  relPath: string
  length: number
}

/** Per-skill cached entry: wire metadata + the stat signature that guards it. */
export interface SkillIndexEntry {
  id: string
  name: string
  description: string
  smartLength: number
  fullLength: number
  refCount: number
  refs: SkillRefMeta[]
  quarantined: boolean
  warnings: SkillWarning[]
  receipt: Pick<SkillReceipt, 'repo' | 'commit' | 'reviewedAt' | 'treeHash'> | null
  sourceRepo?: string
  installs?: string
  files: SkillIndexFileStat[]
  indexedAt: number
}

export interface SkillIndexFile {
  version: number
  skills: Record<string, SkillIndexEntry>
}

/** The list wire shape: metadata + lengths only — never content. */
export interface SkillSummary {
  id: string
  name: string
  description: string
  smartLength: number
  fullLength: number
  refCount: number
  /** Length-only reference list (contents ride skills.get / skills.ref). */
  refMeta: SkillRefMeta[]
  quarantined: boolean
  warnings: SkillWarning[]
  receipt: Pick<SkillReceipt, 'repo' | 'commit' | 'reviewedAt' | 'treeHash'> | null
  sourceRepo?: string
  installs?: string
}

export type SkillContentResult =
  | { ok: true; skill: FullSkillRecord }
  | { ok: false; code: 'E_NOT_FOUND' | 'E_PATH' }

export type SkillRefResult =
  | { ok: true; ref: SkillReferenceFile }
  | { ok: false; code: 'E_NOT_FOUND' | 'E_PATH' }

/** The on-demand record: M23 quarantine semantics preserved verbatim. */
export interface FullSkillRecord {
  id: string
  name: string
  description: string
  smartContent: string
  smartLength: number
  fullContent: string
  fullLength: number
  refCount: number
  refs: SkillReferenceFile[]
  sourceRepo?: string
  installs?: string
  quarantined: boolean
  warnings: SkillWarning[]
  receipt: Pick<SkillReceipt, 'repo' | 'commit' | 'reviewedAt' | 'treeHash'> | null
  reviewMainContent: string
}

/**
 * The persistent index lives NEXT TO the skills as a hidden file: the
 * skills scan filters dot-entries, so the index itself is never mistaken
 * for a skill, and it rides the same directory lifecycle as the library.
 */
export function skillIndexPath(skillsDir: string): string {
  return path.join(skillsDir, '.vexel-skill-index.json')
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

export function readIndexFile(skillsDir: string): SkillIndexFile | null {
  try {
    const raw = fsSync.readFileSync(skillIndexPath(skillsDir), 'utf8')
    const parsed = JSON.parse(raw) as SkillIndexFile
    if (parsed.version !== INDEX_VERSION || typeof parsed.skills !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

/**
 * Atomic index persistence (tmp + rename, BUG-35 convention) so a crash
 * mid-write never leaves a truncated index behind.
 */
export function writeIndexFile(skillsDir: string, index: SkillIndexFile): void {
  const target = skillIndexPath(skillsDir)
  const tmp = target + '.tmp-' + process.pid
  fsSync.writeFileSync(tmp, JSON.stringify(index))
  fsSync.renameSync(tmp, target)
}

/**
 * The stat-walk runs on the warm path (one list call stats every file of
 * every skill), so it uses the SYNC fs APIs: small metadata ops pay real
 * thread-pool overhead through fs/promises, and the bench pins the warm
 * budget (AGENTS.md §C.5: keep a micro-optimization only with a measured
 * win — warm 200 skills went from ~45 ms to ~7 ms p95).
 */
function walkSkillFilesSync(skillDir: string, relDir: string): string[] {
  let entries: fsSync.Dirent[]
  try {
    entries = fsSync.readdirSync(relDir ? path.join(skillDir, relDir) : skillDir, {
      withFileTypes: true,
    })
  } catch {
    return []
  }
  const out: string[] = []
  for (const entry of entries) {
    if (DEFAULT_IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
    const rel = relDir ? relDir + '/' + entry.name : entry.name
    if (entry.isDirectory()) {
      out.push(...walkSkillFilesSync(skillDir, rel))
    } else if (entry.isFile()) {
      // The same filter the reference collector applies, plus the M23
      // receipt (stat-covered for invalidation, never served as a ref).
      if (entry.name === 'SKILL.md') continue
      if (entry.name === SKILL_RECEIPT_FILE) {
        out.push(rel)
        continue
      }
      if (IGNORED_SKILL_FILES.has(entry.name)) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (!ALLOWED_SKILL_EXT.has(ext)) continue
      out.push(rel)
    }
  }
  return out
}

/** Stat one skill's files: the signature the warm path compares against. */
async function statSkillFiles(
  skillDir: string,
  mainContent: Buffer,
  refs: SkillReferenceFile[]
): Promise<SkillIndexFileStat[]> {
  const stats: SkillIndexFileStat[] = []
  const mainStat = await fs.stat(path.join(skillDir, 'SKILL.md'))
  stats.push({
    relPath: 'SKILL.md',
    mtimeMs: mainStat.mtimeMs,
    size: mainStat.size,
    hash: sha256Hex(mainContent),
  })
  const extraRelPaths = walkSkillFilesSync(skillDir, '')
  for (const relPath of extraRelPaths) {
    const abs = path.join(skillDir, relPath)
    const st = await fs.stat(abs)
    const isReceipt = relPath === SKILL_RECEIPT_FILE
    const ref = refs.find((r) => r.relPath === relPath)
    // The hash covers readable content for refs and the receipt; refs whose
    // content is already in memory skip a second read.
    const content = ref ? ref.content : isReceipt ? await fs.readFile(abs, 'utf8') : ''
    stats.push({ relPath, mtimeMs: st.mtimeMs, size: st.size, hash: sha256Hex(content) })
  }
  return stats
}

/**
 * The stat-only validator: re-list + stat the skill dir and compare
 * against the entry's stored signature. No content is read on this path —
 * that is what makes a warm list of 500 skills cheap.
 */
function entryMatchesDiskSync(skillDir: string, entry: SkillIndexEntry): boolean {
  const storedMain = entry.files.find((f) => f.relPath === 'SKILL.md')
  if (!storedMain) return false
  const listed = walkSkillFilesSync(skillDir, '')
  const storedExtras = entry.files.filter((f) => f.relPath !== 'SKILL.md')
  if (listed.length !== storedExtras.length) return false
  for (const stored of storedExtras) {
    if (!listed.includes(stored.relPath)) return false
    let st: fsSync.Stats
    try {
      st = fsSync.statSync(path.join(skillDir, stored.relPath))
    } catch {
      return false
    }
    // Stat-only: mtime and size decide validity; the stored hash is never
    // recomputed here (it would require a content read).
    if (st.mtimeMs !== stored.mtimeMs || st.size !== stored.size) return false
  }
  // The main file's stat guards the frontmatter (name/description) and the
  // smart/full lengths cached in the entry.
  try {
    const mainStat = fsSync.statSync(path.join(skillDir, 'SKILL.md'))
    if (mainStat.mtimeMs !== storedMain.mtimeMs || mainStat.size !== storedMain.size) {
      return false
    }
  } catch {
    return false
  }
  return true
}

/**
 * Build one skill's index entry by reading its files once. This is the
 * cold/warm-rebuild path — the only path that touches file contents.
 */
async function buildSkillEntry(skillsDir: string, id: string): Promise<SkillIndexEntry | null> {
  const skillDir = path.join(skillsDir, id)
  let rawMain = ''
  try {
    rawMain = await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf8')
  } catch {
    return null
  }
  const parsed = parseFrontmatter(rawMain, id)
  const refs: SkillReferenceFile[] = await collectReferenceFiles(skillDir, skillDir)
  refs.sort((a, b) => a.relPath.localeCompare(b.relPath))
  // M23: the receipt decides injectability — missing/legacy/unreviewed
  // receipts are all quarantined (fail closed, core's verdict).
  const receipt = readReceipt(skillDir)
  const quarantined = isQuarantined(receipt)
  const warnings = scanSkillWarnings([
    { path: 'SKILL.md', content: rawMain },
    ...refs.map((r) => ({ path: r.relPath, content: r.content })),
  ])
  const smartContentLength =
    parsed.body.length + buildSmartFooter(parsed.body, parsed.name, refs).length
  const fullContentLength =
    parsed.body.length +
    refs.reduce((acc, r) => acc + r.content.length + refBlockOverhead(r.relPath), 0)
  const files = await statSkillFiles(
    skillDir,
    Buffer.from(rawMain, 'utf8'),
    quarantined ? [] : refs
  )
  const enriched = await enrichLocalSkill(
    {
      id,
      name: parsed.name,
      sourceRepo: receipt?.repo,
      installs: undefined,
    },
    receipt?.repo
  )
  return {
    id,
    name: parsed.name,
    description: parsed.description,
    smartLength: quarantined ? 0 : smartContentLength,
    fullLength: quarantined ? 0 : fullContentLength,
    refCount: quarantined ? 0 : refs.length,
    refs: quarantined ? [] : refs.map((r) => ({ relPath: r.relPath, length: r.content.length })),
    quarantined,
    warnings,
    receipt: receipt
      ? {
          repo: receipt.repo,
          commit: receipt.commit,
          reviewedAt: receipt.reviewedAt,
          treeHash: receipt.treeHash,
        }
      : null,
    sourceRepo: enriched.sourceRepo,
    installs: enriched.installs,
    files,
    indexedAt: Date.now(),
  }
}

function refBlockOverhead(relPath: string): number {
  return ('\n\n---\n## Reference: ' + relPath + '\n\n').length
}

/**
 * "Concurrency pool (8), abort support" (milestones/M24.md): bounded
 * parallel map used for index rebuilds. Workers stop pulling new tasks
 * once the signal aborts and the returned promise rejects with the abort
 * reason.
 */
export async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  opts: { signal?: AbortSignal } = {}
): Promise<R[]> {
  const results: R[] = []
  results.length = items.length
  let next = 0
  const workerCount = Math.max(1, Math.min(limit, items.length))
  const workers = Array.from({ length: workerCount }, async () => {
    for (;;) {
      if (opts.signal?.aborted) throw opts.signal.reason
      const index = next++
      if (index >= items.length) return
      results[index] = await fn(items[index] as T, index)
    }
  })
  await Promise.all(workers)
  return results
}

/** Watcher handle; `close()` releases the underlying fs.watch. */
export interface SkillIndexWatcher {
  close(): void
}

/**
 * "File watcher invalidation where available" (milestones/M24.md): watch
 * the skills root recursively and notify the caller (debounced) on any
 * mutation. Returns null when the platform has no fs.watch — callers must
 * treat watching as an optimization, never a correctness gate (the warm
 * list revalidates by stat regardless).
 */
export function watchSkillIndex(
  skillsDir: string,
  onChange: () => void,
  opts: { debounceMs?: number } = {}
): SkillIndexWatcher | null {
  let timer: ReturnType<typeof setTimeout> | null = null
  let watcher: fsSync.FSWatcher
  try {
    watcher = fsSync.watch(skillsDir, { recursive: true }, () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        onChange()
      }, opts.debounceMs ?? 120)
    })
  } catch {
    return null
  }
  return {
    close: () => {
      if (timer) clearTimeout(timer)
      watcher.close()
    },
  }
}

export interface RefreshResult {
  index: SkillIndexFile
  /** Ids whose entry was (re)built from disk content on this refresh. */
  rebuilt: string[]
  /** Ids whose directory disappeared since the last refresh. */
  removed: string[]
  /** True when the persisted index file was rewritten. */
  persisted: boolean
}

/**
 * Reconcile the persistent index against the skills root: stat-only for
 * unchanged skills, full rebuild (bounded pool of 8) for new/changed ones,
 * drop for removed ones, atomic persist when anything moved.
 */
export async function refreshSkillIndex(
  skillsDir: string,
  opts: { signal?: AbortSignal } = {}
): Promise<RefreshResult> {
  let topEntries: fsSync.Dirent[] = []
  let dirExists = true
  try {
    topEntries = await fs.readdir(skillsDir, { withFileTypes: true })
  } catch (err: unknown) {
    // ENOENT (and the index file alongside) is not an error: an absent
    // skills root answers an empty list, exactly like the pre-M24 engine.
    if (getErrnoCode(err) !== 'ENOENT') throw err
    dirExists = false
  }
  if (!dirExists) {
    return {
      index: { version: INDEX_VERSION, skills: {} },
      rebuilt: [],
      removed: [],
      persisted: false,
    }
  }
  const dirs = topEntries.filter((e) => e.isDirectory() && !e.name.startsWith('.'))
  const existing = readIndexFile(skillsDir)
  const index: SkillIndexFile = existing
    ? { version: INDEX_VERSION, skills: { ...existing.skills } }
    : { version: INDEX_VERSION, skills: {} }

  const removed = Object.keys(index.skills).filter((id) => !dirs.some((d) => d.name === id))
  for (const id of removed) delete index.skills[id]

  const rebuild: string[] = []
  for (const dir of dirs) {
    const id = dir.name
    const entry = index.skills[id]
    if (!entry) {
      rebuild.push(id)
      continue
    }
    const skillDir = path.join(skillsDir, id)
    if (!entryMatchesDiskSync(skillDir, entry)) rebuild.push(id)
  }

  if (rebuild.length > 0) {
    await mapPool(
      rebuild,
      8,
      async (id) => {
        const entry = await buildSkillEntry(skillsDir, id)
        if (entry) index.skills[id] = entry
        else delete index.skills[id]
      },
      { signal: opts.signal }
    )
  }

  let persisted = false
  if (!existing || rebuild.length > 0 || removed.length > 0) {
    writeIndexFile(skillsDir, index)
    persisted = true
  }
  return { index, rebuilt: rebuild, removed, persisted }
}

/** The warm list: stat-only revalidation, then metadata + lengths sorted by name. */
export async function listSkillSummaries(
  skillsDir: string,
  opts: { signal?: AbortSignal } = {}
): Promise<SkillSummary[]> {
  const { index } = await refreshSkillIndex(skillsDir, opts)
  return Object.values(index.skills)
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      description: entry.description,
      smartLength: entry.smartLength,
      fullLength: entry.fullLength,
      refCount: entry.refCount,
      refMeta: entry.refs,
      quarantined: entry.quarantined,
      warnings: entry.warnings,
      receipt: entry.receipt,
      ...(entry.sourceRepo !== undefined ? { sourceRepo: entry.sourceRepo } : {}),
      ...(entry.installs !== undefined ? { installs: entry.installs } : {}),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * On-demand content for one skill (`/v1/skills/:id`). Reads just that
 * skill's files; M23 quarantine semantics are preserved exactly: a
 * quarantined skill carries metadata + warnings + receipt + the verbatim
 * review main content, but NO injectable content.
 */
export async function getSkillContent(skillsDir: string, id: string): Promise<SkillContentResult> {
  const cleanedId = normalizeRelPath(String(id || ''))
  const check = checkRelativePath(cleanedId)
  if (!check.ok) return { ok: false, code: 'E_PATH' }
  const entry = readIndexFile(skillsDir)?.skills[cleanedId]
  if (!entry) {
    // Unknown id (or no index yet): fail closed without a content read.
    return { ok: false, code: 'E_NOT_FOUND' }
  }
  const record = await buildFullRecord(skillsDir, cleanedId, entry)
  if (!record) return { ok: false, code: 'E_NOT_FOUND' }
  return { ok: true, skill: record }
}

async function buildFullRecord(
  skillsDir: string,
  id: string,
  entry: SkillIndexEntry
): Promise<FullSkillRecord | null> {
  const skillDir = path.join(skillsDir, id)
  let rawMain = ''
  try {
    rawMain = await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf8')
  } catch {
    return null
  }
  const parsed = parseFrontmatter(rawMain, id)
  const refs: SkillReferenceFile[] = entry.quarantined
    ? []
    : await collectReferenceFiles(skillDir, skillDir).then((list) => {
        list.sort((a, b) => a.relPath.localeCompare(b.relPath))
        return list
      })
  const footer = buildSmartFooter(parsed.body, parsed.name, refs)
  const smartContent = entry.quarantined ? '' : parsed.body + footer
  const fullContent = entry.quarantined
    ? ''
    : parsed.body +
      refs.map((r) => '\n\n---\n## Reference: ' + r.relPath + '\n\n' + r.content).join('')
  return {
    id,
    name: parsed.name,
    description: parsed.description,
    smartContent,
    smartLength: smartContent.length,
    fullContent,
    fullLength: fullContent.length,
    refCount: entry.quarantined ? 0 : refs.length,
    refs: entry.quarantined ? [] : refs,
    quarantined: entry.quarantined,
    warnings: entry.warnings,
    receipt: entry.receipt,
    ...(entry.sourceRepo !== undefined ? { sourceRepo: entry.sourceRepo } : {}),
    ...(entry.installs !== undefined ? { installs: entry.installs } : {}),
    reviewMainContent: rawMain,
  }
}

function buildSmartFooter(_body: string, name: string, refs: SkillReferenceFile[]): string {
  if (refs.length === 0) return ''
  const indexLines = refs.map(
    (r) => '- ' + r.relPath + ' (' + Math.ceil(r.length / 1000) + 'k chars)'
  )
  return (
    '\n\n---\n## References available for this skill (' +
    name +
    ')\nThe following reference files exist locally but are not loaded yet, to save context:\n' +
    indexLines.join('\n') +
    '\n\nInstruction: If you need the detailed content of one or more of these files to answer accurately, explicitly ask me for the exact file before continuing.'
  )
}

/**
 * On-demand single reference (`/v1/skills/:id/refs/:path`). The ref path is
 * confined to the skill's realpath (lexical policy + realpath containment,
 * the SEC-05 convention) and must be a file the reference collector would
 * have listed — SKILL.md, dotfiles and disallowed extensions never answer.
 */
export async function getSkillRef(
  skillsDir: string,
  id: string,
  refPath: string
): Promise<SkillRefResult> {
  const cleanedId = normalizeRelPath(String(id || ''))
  const idCheck = checkRelativePath(cleanedId)
  if (!idCheck.ok) return { ok: false, code: 'E_PATH' }
  const entry = readIndexFile(skillsDir)?.skills[cleanedId]
  if (!entry) return { ok: false, code: 'E_NOT_FOUND' }
  if (entry.quarantined) {
    // A quarantined skill has no injectable references (M23).
    return { ok: false, code: 'E_NOT_FOUND' }
  }
  const cleaned = normalizeRelPath(String(refPath || ''))
  const pathCheck = checkRelativePath(cleaned)
  if (!pathCheck.ok) return { ok: false, code: 'E_PATH' }
  let skillDirReal: string
  try {
    skillDirReal = await fs.realpath(path.join(skillsDir, cleanedId))
  } catch {
    return { ok: false, code: 'E_NOT_FOUND' }
  }
  const joined = path.resolve(skillDirReal, cleaned)
  if (!isInside(skillDirReal, joined)) return { ok: false, code: 'E_PATH' }
  // Membership: only files the reference collector lists may answer.
  const refs = await collectReferenceFiles(skillDirReal, skillDirReal)
  const hit = refs.find((r) => r.relPath === cleaned)
  if (!hit) return { ok: false, code: 'E_NOT_FOUND' }
  return { ok: true, ref: hit }
}
