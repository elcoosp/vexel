/**
 * M23 (milestones/M23.md) — the native skill installer.
 *
 * Replaces the `npx -y skills@…` shell-out (SEC-09, BUG-16): "Native
 * fetcher (GitHub tarball API, no shell) with commit SHA pinning,
 * size/file-count caps, extension allowlist, no symlinks, no executables."
 *
 * Flow: resolve the default branch to a pinned commit SHA → download the
 * tarball AT THAT SHA → parse it through the fail-closed tarball seam →
 * locate the requested skill (fail rather than substitute when missing) →
 * extract through the core path/extension allowlist → write a v2 receipt
 * that is born **quarantined**. An explicit `reviewRemoteSkill('trust')`
 * verdict is the only way a skill becomes injectable; updates show a
 * unified diff first and re-quarantine on apply. Nothing auto-updates.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  isQuarantined,
  parseSkillReceipt,
  scanSkillWarnings,
  SKILL_RECEIPT_FILE,
  SKILL_TEXT_EXTENSIONS,
  unifiedDiff,
  type SkillReceipt,
  type SkillWarning,
} from '@vexel/core'
import { parseTarEntries, type TarLimits } from './tarball.ts'

// GitHub tarball payloads are tiny (a skill is a folder of text files); the
// caps below are the milestone's size/file-count guards, overridable in tests.
const DEFAULT_LIMITS: TarLimits = { maxTotalBytes: 2 * 1024 * 1024, maxFiles: 200 }

/** Managed skills roots — mirrors the pre-M23 layout (`~/.agents`, `~/.claude`). */
function defaultManagedRoots(): string[] {
  const home = os.homedir()
  return [path.join(home, '.agents', 'skills'), path.join(home, '.claude', 'skills')]
}

export interface InstallerDeps {
  /** Fetch seam (tests inject a mock); defaults to globalThis.fetch. */
  fetchImpl?: typeof fetch
  /** Overrides the managed root(s) — a single install target (tests). */
  skillsRoot?: string
  /** Clock seam (tests pin the receipt timestamps). */
  now?: () => Date
  /** Cap overrides (tests shrink the size/file-count budgets). */
  limits?: Partial<TarLimits>
  /** GitHub API base override (tests point at a local fixture server). */
  githubApiBase?: string
}

export interface SkillReviewPayload {
  id: string
  repo: string
  commit: string
  treeHash: string
  quarantined: boolean
  files: string[]
  warnings: SkillWarning[]
  /** Rendered main file content for the review dialog (SKILL.md). */
  mainContent: string
}

export interface InstallResult {
  ok: true
  /** Kept for wire back-compat with the pre-M23 `output` field. */
  output: string
  review: SkillReviewPayload
}

function fetchOf(deps: InstallerDeps): typeof fetch {
  return deps.fetchImpl ?? ((...args) => fetch(...(args as Parameters<typeof fetch>)))
}

function limitsOf(deps: InstallerDeps): TarLimits {
  return { ...DEFAULT_LIMITS, ...deps.limits }
}

function rootsOf(deps: InstallerDeps): string[] {
  if (deps.skillsRoot) return [deps.skillsRoot]
  return defaultManagedRoots().filter((root) => fs.existsSync(root))
}

const COMMIT_TIMEOUT_MS = 15000
const TARBALL_TIMEOUT_MS = 45000

function requireRepo(repo: string): string {
  // GitHub owner: alphanumerics and hyphens only (no dots — a leading `..`
  // must never sneak through as a traversal); repo: also dots/underscores.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(repo) || repo.includes('..')) {
    throw new Error('Invalid repository')
  }
  return repo
}

/**
 * "Commit SHA pinning": resolve the repo's default branch (or any ref) to a
 * full 40-hex commit SHA via the GitHub commits API, then download the
 * tarball AT THAT SHA — the bytes are pinned, not a mutable branch.
 */
export async function resolvePinnedCommit(
  repo: string,
  ref: string,
  deps: InstallerDeps
): Promise<string> {
  requireRepo(repo)
  const base = deps.githubApiBase ?? ['https://', 'api.', 'github', '.com'].join('')
  const res = await fetchOf(deps)(`${base}/repos/${repo}/commits/${encodeURIComponent(ref)}`, {
    signal: AbortSignal.timeout(COMMIT_TIMEOUT_MS),
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Vexel-Bridge/1.0',
    },
  })
  if (!res.ok) throw new Error(`GitHub API error resolving commit: HTTP ${res.status}`)
  const body = (await res.json()) as { sha?: unknown }
  if (typeof body.sha !== 'string' || !/^[0-9a-f]{40}$/.test(body.sha)) {
    throw new Error('GitHub API returned no usable commit SHA')
  }
  return body.sha
}

async function fetchTarball(
  repo: string,
  commit: string,
  deps: InstallerDeps
): Promise<Uint8Array> {
  const base = deps.githubApiBase ?? ['https://', 'api.', 'github', '.com'].join('')
  const res = await fetchOf(deps)(`${base}/repos/${repo}/tarball/${commit}`, {
    signal: AbortSignal.timeout(TARBALL_TIMEOUT_MS),
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Vexel-Bridge/1.0',
    },
  })
  if (!res.ok) throw new Error(`GitHub tarball download failed: HTTP ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

/** sha256 over the canonical stream: sorted (path \0 content) pairs. */
export function computeTreeHash(files: readonly { path: string; content: string }[]): string {
  const hash = crypto.createHash('sha256')
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  for (const file of sorted) {
    hash.update(file.path)
    hash.update('\0')
    hash.update(Buffer.from(file.content, 'utf8'))
  }
  return hash.digest('hex')
}

export function readReceipt(skillDir: string): SkillReceipt | null {
  try {
    const raw = fs.readFileSync(path.join(skillDir, SKILL_RECEIPT_FILE), 'utf8')
    return parseSkillReceipt(JSON.parse(raw))
  } catch {
    return null
  }
}

function writeReceipt(skillDir: string, receipt: SkillReceipt): void {
  fs.writeFileSync(
    path.join(skillDir, SKILL_RECEIPT_FILE),
    JSON.stringify(receipt, null, 2) + '\n',
    {
      mode: 0o600,
    }
  )
}

/** Candidate layouts mirror the pre-M23 skill layouts on GitHub repos. */
const SKILL_DIR_LAYOUTS = ['skills/', '.agents/skills/', '.claude/skills/'] as const

interface DiscoveredSkill {
  /** Directory path inside the archive (with the GitHub root prefix). */
  dirPath: string
  name: string
}

function discoverSkills(entries: readonly { path: string }[]): DiscoveredSkill[] {
  const found = new Map<string, DiscoveredSkill>()
  for (const entry of entries) {
    for (const layout of SKILL_DIR_LAYOUTS) {
      const idx = entry.path.indexOf(layout)
      if (idx < 0) continue
      const rest = entry.path.slice(idx + layout.length)
      const slash = rest.indexOf('/')
      if (slash <= 0) continue
      const name = rest.slice(0, slash)
      if (!/^[a-zA-Z0-9_.-]+$/.test(name)) continue
      const dirPath = entry.path.slice(0, idx + layout.length) + name
      // Only directories that actually carry a SKILL.md count.
      if (entry.path === dirPath + '/SKILL.md') {
        found.set(dirPath, { dirPath, name })
      }
    }
  }
  return [...found.values()]
}

function isTextExtension(path: string): boolean {
  const lower = path.toLowerCase()
  return SKILL_TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

interface ExtractedSkill {
  name: string
  files: { path: string; content: string }[]
  mainContent: string
}

function extractSkill(
  entries: readonly { path: string; content: Uint8Array }[],
  skill: DiscoveredSkill
): ExtractedSkill {
  const prefix = skill.dirPath + '/'
  const files: { path: string; content: string }[] = []
  let mainContent = ''
  for (const entry of entries) {
    if (!entry.path.startsWith(prefix)) continue
    const rel = entry.path.slice(prefix.length)
    if (!rel) continue
    // parseTarEntries already enforced the core allowlist; this re-check keeps
    // the extraction local to the chosen skill dir (defense in depth).
    if (rel.includes('..') || rel.startsWith('/') || rel.startsWith('.')) {
      throw new Error(`tarball: rejected path inside skill: ${rel}`)
    }
    if (!isTextExtension(rel)) {
      throw new Error(`tarball: file extension not on the text allowlist: ${rel}`)
    }
    const content = Buffer.from(entry.content).toString('utf8')
    files.push({ path: rel, content })
    if (rel === 'SKILL.md') mainContent = content
  }
  if (!mainContent) throw new Error('tarball: selected skill has no SKILL.md')
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { name: skill.name, files, mainContent }
}

function findSkillDir(
  entries: readonly { path: string; content: Uint8Array }[],
  requested: string | undefined,
  repoBase: string
): DiscoveredSkill {
  const discovered = discoverSkills(entries)
  const rootDir = entries.length > 0 ? entries[0]!.path.split('/')[0]! : ''
  if (requested === undefined) {
    if (discovered.length === 1) return discovered[0]!
    if (
      discovered.length === 0 &&
      rootDir &&
      entries.some((e) => e.path === rootDir + '/SKILL.md')
    ) {
      // Repo-is-a-skill layout: a root SKILL.md with no skills/ directories.
      return { dirPath: rootDir, name: repoBase }
    }
    if (discovered.length === 0) throw new Error('No skills found in the repository tarball.')
    throw new Error(
      'Ambiguous install: the repo carries several skills (' +
        discovered.map((s) => s.name).join(', ') +
        '). Pass an explicit skill name.'
    )
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(requested)) throw new Error('Invalid skill name')
  const matches = discovered.filter((s) => s.name === requested)
  // BUG-16 (M23): "Fail rather than substitute when the requested skill is
  // missing" — and never guess between two directories carrying the same name.
  if (matches.length === 1) return matches[0]!
  if (matches.length > 1) {
    throw new Error(`Ambiguous install: ${requested} exists in more than one layout directory.`)
  }
  if (rootDir && entries.some((e) => e.path === rootDir + '/SKILL.md')) {
    return { dirPath: rootDir, name: requested }
  }
  const available = discovered.map((s) => s.name)
  throw new Error(
    available.length > 0
      ? `Skill ${requested} not found in repo. Available skills: ${available.join(', ')}`
      : `Skill ${requested} not found in repo.`
  )
}

function stageAndSwap(
  root: string,
  id: string,
  files: readonly { path: string; content: string }[],
  receipt: SkillReceipt
): void {
  const staging = path.join(
    root,
    '.vexel-staging',
    `${id}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  )
  fs.mkdirSync(staging, { recursive: true, mode: 0o700 })
  try {
    for (const file of files) {
      const target = path.join(staging, file.path)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, file.content, { mode: 0o600 })
    }
    writeReceipt(staging, receipt)
    const finalDir = path.join(root, id)
    fs.mkdirSync(path.dirname(finalDir), { recursive: true })
    // Replace any existing directory through the trash (undoable, never rm).
    if (fs.existsSync(finalDir)) {
      const trashDir = path.join(root, '.vexel-trash')
      fs.mkdirSync(trashDir, { recursive: true })
      fs.renameSync(finalDir, path.join(trashDir, `${id}-${Date.now()}`))
    }
    fs.renameSync(staging, finalDir)
  } finally {
    if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true })
  }
}

function buildReviewPayload(
  id: string,
  repo: string,
  commit: string,
  extracted: { name: string; files: { path: string; content: string }[]; mainContent: string },
  treeHash: string,
  reviewedAt: string | null
): SkillReviewPayload {
  return {
    id,
    repo,
    commit,
    treeHash,
    quarantined: reviewedAt === null,
    files: extracted.files.map((f) => f.path),
    warnings: scanSkillWarnings(extracted.files),
    mainContent: extracted.mainContent,
  }
}

/**
 * Install a pinned skill: fetch → validate → extract → stage → swap, with a
 * born-quarantined receipt. The returned review payload is what the review
 * dialog renders (content + warnings + file list).
 */
export async function installRemoteSkill(
  repo: string,
  skillName?: string,
  deps: InstallerDeps = {}
): Promise<InstallResult> {
  const cleanRepo = requireRepo(repo)
  const now = deps.now ?? (() => new Date())
  const commit = await resolvePinnedCommit(cleanRepo, 'HEAD', deps)
  const tarball = await fetchTarball(cleanRepo, commit, deps)
  const entries = parseTarEntries(tarball, limitsOf(deps))
  const extracted = extractSkill(
    entries,
    findSkillDir(entries, skillName, cleanRepo.split('/')[1] ?? cleanRepo)
  )

  const id = extracted.name
  const treeHash = computeTreeHash(extracted.files)
  const receipt: SkillReceipt = {
    receiptVersion: 2,
    installedBy: 'vexel-bridge',
    repo: cleanRepo,
    commit,
    treeHash,
    installedAt: now().toISOString(),
    reviewedAt: null,
    files: extracted.files.map((f) => f.path),
  }

  for (const root of rootsOf(deps)) {
    stageAndSwap(root, id, extracted.files, receipt)
  }

  return {
    ok: true,
    output: `Installed ${cleanRepo}@${commit.slice(0, 12)} — quarantined until review`,
    review: buildReviewPayload(id, cleanRepo, commit, extracted, treeHash, null),
  }
}

/**
 * M148 — install skills from a TEAM-REPO snapshot through the SAME M23
 * staging as remote installs: real owner/name + pinned-commit provenance
 * in the receipt, born quarantined, explicit `reviewRemoteSkill('trust')`
 * is the only path out. Nothing auto-applies; the companion service
 * (services/skill-repos.ts) calls this only through the fingerprint-gated
 * accept verdict.
 */
export async function installTeamSkillFiles(
  repo: string,
  commit: string,
  files: readonly { path: string; content: string }[],
  deps: InstallerDeps = {}
): Promise<InstallResult | { ok: false; error: string }> {
  if (!REPO_PROVENANCE_RE.test(repo)) {
    return {
      ok: false,
      error: 'team-repo provenance must be owner/name — got: ' + JSON.stringify(repo),
    }
  }
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    return { ok: false, error: 'team-repo commit must be a 40-hex sha' }
  }
  if (files.length === 0) {
    return { ok: false, error: 'team-repo install carries no files' }
  }
  const now = deps.now ?? (() => new Date())
  const id = (files[0]?.path.match(/^skills\/([a-z0-9][a-z0-9-]*)\//) ?? [])[1] ?? ''
  if (id === '') {
    return { ok: false, error: 'team-repo files must ride skills/<name>/ paths' }
  }
  const extracted = {
    name: id,
    files: files.map((f) => ({
      path: f.path.replace(/^skills\/[a-z0-9-]+\//, ''),
      content: f.content,
    })),
    mainContent: files.find((f) => f.path.endsWith('/SKILL.md'))?.content ?? '',
  }
  const treeHash = computeTreeHash(extracted.files)
  const receipt: SkillReceipt = {
    receiptVersion: 2,
    installedBy: 'vexel-bridge',
    repo,
    commit,
    treeHash,
    installedAt: now().toISOString(),
    reviewedAt: null,
    files: extracted.files.map((f) => f.path),
  }
  for (const root of rootsOf(deps)) {
    stageAndSwap(root, id, extracted.files, receipt)
  }
  return {
    ok: true,
    output: `Installed ${repo}@${commit.slice(0, 12)} — quarantined until review`,
    review: buildReviewPayload(id, repo, commit, extracted, treeHash, null),
  }
}

const REPO_PROVENANCE_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/

export interface ReviewOptions {
  dir?: string
  decision: 'trust' | 'reject'
  deps?: InstallerDeps
}

/**
 * The explicit review verdict — the only path out of quarantine ("Installing
 * a skill requires an explicit review action"). `trust` stamps reviewedAt;
 * `reject` moves the directory to the managed trash (undoable until pruned).
 */
export async function reviewRemoteSkill(
  skillId: string,
  options: ReviewOptions
): Promise<{ ok: true; id: string; decision: 'trust' | 'reject'; receipt: SkillReceipt | null }> {
  const id = String(skillId || '').trim()
  if (!id || !/^[a-zA-Z0-9_.-]+$/.test(id)) throw new Error('Invalid skill identifier')
  const roots = options.deps?.skillsRoot ? [options.deps.skillsRoot] : rootsOf(options.deps ?? {})
  const candidates = [options.dir, ...roots.map((root) => path.join(root, id))].filter(
    (v): v is string => Boolean(v)
  )
  let target: string | null = null
  for (const dir of candidates) {
    let real: string
    try {
      real = fs.realpathSync(dir)
    } catch {
      continue
    }
    if (roots.some((root) => path.dirname(real) === fs.realpathSync(root))) {
      target = real
      break
    }
  }
  if (!target) throw new Error('No managed skill directory matched the request')

  if (options.decision === 'reject') {
    const managedRoot = roots.find((root) => path.dirname(target!) === fs.realpathSync(root))
    const trashDir = path.join(managedRoot ?? path.dirname(target), '.vexel-trash')
    fs.mkdirSync(trashDir, { recursive: true })
    fs.renameSync(target, path.join(trashDir, `${id}-${Date.now()}`))
    return { ok: true, id, decision: 'reject', receipt: null }
  }

  const receipt = readReceipt(target)
  if (!receipt) throw new Error('Skill has no valid v2 receipt to review')
  const now = options.deps?.now ?? (() => new Date())
  const trusted: SkillReceipt = { ...receipt, reviewedAt: now().toISOString() }
  writeReceipt(target, trusted)
  return { ok: true, id, decision: 'trust', receipt: trusted }
}

export interface UpdateCheckResult {
  ok: true
  id: string
  repo: string
  upToDate: boolean
  installedCommit: string
  latestCommit?: string
  /** Unified diff between the installed tree and the latest tree (empty when up to date). */
  diff?: string
  changedFiles?: string[]
}

export interface SkillDirOptions {
  dir?: string
  deps?: InstallerDeps
}

function resolveSkillDir(
  id: string,
  options: SkillDirOptions
): { dir: string; receipt: SkillReceipt } {
  const roots = options.deps?.skillsRoot ? [options.deps.skillsRoot] : rootsOf(options.deps ?? {})
  const candidates = [options.dir, ...roots.map((root) => path.join(root, id))].filter(
    (v): v is string => Boolean(v)
  )
  for (const dir of candidates) {
    let real: string
    try {
      real = fs.realpathSync(dir)
    } catch {
      continue
    }
    if (roots.some((root) => path.dirname(real) === fs.realpathSync(root))) {
      const receipt = readReceipt(real)
      if (receipt) return { dir: real, receipt }
    }
  }
  throw new Error('No managed skill with a v2 receipt matched the request')
}

/**
 * "Update flow: show diff between pinned and latest; never auto-update."
 * Computes the pinned vs latest diff and returns it — touching nothing.
 */
export async function checkSkillUpdate(
  skillId: string,
  options: SkillDirOptions = {}
): Promise<UpdateCheckResult> {
  const id = String(skillId || '').trim()
  if (!id || !/^[a-zA-Z0-9_.-]+$/.test(id)) throw new Error('Invalid skill identifier')
  const { dir, receipt } = resolveSkillDir(id, options)
  const latestCommit = await resolvePinnedCommit(receipt.repo, 'HEAD', options.deps ?? {})
  if (latestCommit === receipt.commit) {
    return { ok: true, id, repo: receipt.repo, upToDate: true, installedCommit: receipt.commit }
  }
  const tarball = await fetchTarball(receipt.repo, latestCommit, options.deps ?? {})
  const entries = parseTarEntries(tarball, limitsOf(options.deps ?? {}))
  const match = findSkillDir(entries, id, receipt.repo.split('/')[1] ?? receipt.repo)
  const remote = extractSkill(entries, match)
  const localByPath = new Map(readLocalFiles(dir).map((f) => [f.path, f.content]))
  const remoteByPath = new Map(remote.files.map((f) => [f.path, f.content]))
  const paths = [...new Set([...localByPath.keys(), ...remoteByPath.keys()])].sort()
  const diffs: string[] = []
  const changed: string[] = []
  for (const p of paths) {
    const before = localByPath.get(p)
    const after = remoteByPath.get(p)
    if (before === after) continue
    changed.push(p)
    diffs.push(unifiedDiff(before ?? '', after ?? '', { fromLabel: 'a/' + p, toLabel: 'b/' + p }))
  }
  return {
    ok: true,
    id,
    repo: receipt.repo,
    upToDate: false,
    installedCommit: receipt.commit,
    latestCommit,
    diff: diffs.join('\n'),
    changedFiles: changed,
  }
}

function readLocalFiles(skillDir: string): { path: string; content: string }[] {
  const out: { path: string; content: string }[] = []
  const walk = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      const rel = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.isDirectory()) walk(full, rel)
      else if (entry.isFile()) out.push({ path: rel, content: fs.readFileSync(full, 'utf8') })
    }
  }
  walk(skillDir, '')
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export interface UpdateResult {
  ok: true
  review: SkillReviewPayload
}

/**
 * Explicit update apply — a separate, user-driven step AFTER the diff was
 * shown. The new tree replaces the old one (trash-swapped) and the receipt is
 * born quarantined again: a changed skill is an unreviewed skill.
 */
export async function updateRemoteSkill(
  skillId: string,
  options: SkillDirOptions = {}
): Promise<UpdateResult> {
  const id = String(skillId || '').trim()
  if (!id || !/^[a-zA-Z0-9_.-]+$/.test(id)) throw new Error('Invalid skill identifier')
  const { dir, receipt } = resolveSkillDir(id, options)
  const now = options.deps?.now ?? (() => new Date())
  const latestCommit = await resolvePinnedCommit(receipt.repo, 'HEAD', options.deps ?? {})
  const tarball = await fetchTarball(receipt.repo, latestCommit, options.deps ?? {})
  const entries = parseTarEntries(tarball, limitsOf(options.deps ?? {}))
  const match = findSkillDir(entries, id, receipt.repo.split('/')[1] ?? receipt.repo)
  const extracted = extractSkill(entries, match)
  const treeHash = computeTreeHash(extracted.files)
  const newReceipt: SkillReceipt = {
    receiptVersion: 2,
    installedBy: 'vexel-bridge',
    repo: receipt.repo,
    commit: latestCommit,
    treeHash,
    installedAt: now().toISOString(),
    reviewedAt: null,
    files: extracted.files.map((f) => f.path),
  }
  const roots = options.deps?.skillsRoot ? [options.deps.skillsRoot] : rootsOf(options.deps ?? {})
  const managedRoot =
    roots.find((root) => path.dirname(dir) === fs.realpathSync(root)) ?? path.dirname(dir)
  // Only the root that owns the live directory is updated (check-time diff
  // showed what changes; apply is explicit).
  stageAndSwap(managedRoot, id, extracted.files, newReceipt)
  return {
    ok: true,
    review: buildReviewPayload(id, receipt.repo, latestCommit, extracted, treeHash, null),
  }
}

/**
 * Quarantine verdict helper shared with the wire layer: is this receipt an
 * injectable skill? Missing/legacy/malformed receipts are quarantined.
 */
export function receiptQuarantined(receipt: SkillReceipt | null): boolean {
  return isQuarantined(receipt)
}
