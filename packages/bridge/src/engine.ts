/**
 * @vexel/bridge route engine — the pure logic behind every route, shared by
 * the v1 legacy adapters and the M14 v2 router (PAT-09: one implementation,
 * two facades; the HTTP layer only parses params and shapes JSON).
 *
 * M14 (milestones/M14.md) extracts this module from the historical
 * 1000-line `server.ts` closure so the /v1 route table and the legacy
 * paths stay behaviourally identical by construction. Handlers translate
 * `BridgeError` into their own status taxonomy (v2 codes vs the legacy
 * E_PATH / E_POLICY / E_BAD_REQUEST compat codes).
 */
import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import {
  ALLOWED_CODE_EXT,
  buildGitContextDocument,
  buildGitDiffDocument,
  DEFAULT_IGNORED_DIRS,
  checkRelativePath,
  checkWritePath,
  isInside,
  isQuarantined,
  normalizeRelPath,
  orderPackCandidates,
  parseCommitLogZ,
  parseFrontmatter,
  parseGitStatusZ,
  parseNameStatusZ,
  planFolderPack,
  scanSkillWarnings,
  validateGitContextRequest,
  type GitContextRequest,
  type GitContextResult,
  type GitStatusEntry,
  type SkillReceipt,
  type SkillWarning,
} from '@vexel/core'
import { runGit } from './git-runner.ts'
import { readReceipt } from './skill-installer.ts'
import { enrichLocalSkill } from './skills-registry.ts'
import { BridgeError } from './v2/errors.ts'

export interface SkillReferenceFile {
  relPath: string
  content: string
  length: number
}
export interface LocalSkillRecord {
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
  /**
   * M23 (milestones/M23.md): "Quarantine state: installed-but-unreviewed
   * skills are searchable but cannot be injected." A quarantined record is
   * searchable (id/name/description/warnings) but carries NO content —
   * the smart/full bodies and reference files are withheld until an
   * explicit review verdict stamps the receipt's reviewedAt.
   */
  quarantined: boolean
  warnings: SkillWarning[]
  receipt: Pick<SkillReceipt, 'repo' | 'commit' | 'reviewedAt' | 'treeHash'> | null
  /**
   * Verbatim SKILL.md for the extension's review dialog. The injectable
   * payloads (smart/fullContent + refs) stay withheld while quarantined;
   * the main file rides along so the reviewer can actually read what they
   * are trusting — the page never sees it.
   */
  reviewMainContent?: string
}
export interface BrowseEntry {
  name: string
  relPath: string
  isDir: boolean
}

export const IGNORED_SKILL_FILES = new Set([
  '.DS_Store',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'README.md',
  'CLAUDE.md',
])
export const ALLOWED_SKILL_EXT = new Set(['.md', '.txt', '.yaml', '.yml', '.toml', '.json'])
export const HOME_DIR = os.homedir()

export function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

export function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code
  }
  return undefined
}

/** Bridge package version, surfaced by the unauthenticated health route. */
export function bridgeVersion(): string {
  try {
    const require = createRequire(import.meta.url)
    const pkg = require('../package.json') as { version?: string }
    return pkg.version || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export type ResolveMode = 'read' | 'write' | 'dir'

export type ResolveResult = { ok: true; abs: string } | { ok: false; code: 'E_PATH' | 'E_POLICY' }

export async function collectReferenceFiles(
  dirPath: string,
  baseSkillDir: string
): Promise<SkillReferenceFile[]> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true })
  const results: SkillReferenceFile[] = []
  for (const entry of entries) {
    if (DEFAULT_IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      const nested = await collectReferenceFiles(fullPath, baseSkillDir)
      results.push(...nested)
    } else if (entry.isFile()) {
      if (entry.name === 'SKILL.md' || IGNORED_SKILL_FILES.has(entry.name)) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (!ALLOWED_SKILL_EXT.has(ext)) continue
      const relPath = path.relative(baseSkillDir, fullPath)
      const content = (await fs.readFile(fullPath, 'utf8')).trim()
      results.push({ relPath, content, length: content.length })
    }
  }
  return results
}

/**
 * Resolve a workspace-relative path to an absolute path that is guaranteed
 * to stay inside the (already realpath'd) workspace root:
 *
 * 1. lexical policy (segments, traversal, deny globs) via core;
 * 2. lexical containment via `isInside` (path.relative semantics, BUG-28);
 * 3. `fs.realpath` of the deepest existing ancestor — a symlink that jumps
 *    outside the root is rejected (SEC-05);
 * 4. on write, a symlink leaf is rejected outright (SEC-05).
 */
export async function resolveWorkspacePath(
  rootReal: string,
  rel: string,
  mode: ResolveMode
): Promise<ResolveResult> {
  // Normalize the root to its real path first: callers can hand over a raw
  // path (macOS /var → /private/var), and the probe below realpaths the
  // target, so a raw root would fail every containment check on such hosts.
  let root = rootReal
  try {
    root = await fs.realpath(rootReal)
  } catch {
    // Missing root: keep the declared path; the probe answers honestly.
  }
  const cleaned = normalizeRelPath(String(rel || ''))
  if (mode === 'write') {
    const check = checkWritePath(cleaned)
    if (!check.ok) {
      return {
        ok: false,
        code: (check.reason ?? '').startsWith('write-deny') ? 'E_POLICY' : 'E_PATH',
      }
    }
  } else {
    const check = checkRelativePath(cleaned)
    if (!check.ok) return { ok: false, code: 'E_PATH' }
  }
  const joined = path.resolve(root, cleaned)
  if (!isInside(root, joined)) return { ok: false, code: 'E_PATH' }
  const tail: string[] = []
  let probe = joined
  for (;;) {
    try {
      probe = await fs.realpath(probe)
      break
    } catch (err: unknown) {
      const code = getErrnoCode(err)
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return { ok: false, code: 'E_PATH' }
      const last = path.basename(probe)
      const parent = path.dirname(probe)
      if (parent === probe) return { ok: false, code: 'E_PATH' }
      tail.unshift(last)
      probe = parent
    }
  }
  if (!isInside(root, probe)) return { ok: false, code: 'E_PATH' }
  const abs = tail.length > 0 ? path.join(probe, ...tail) : probe
  if (mode === 'write') {
    try {
      const st = await fs.lstat(abs)
      if (st.isSymbolicLink()) return { ok: false, code: 'E_PATH' }
    } catch {
      // Leaf does not exist yet: mkdir/writable will create it.
    }
  }
  return { ok: true, abs }
}

export interface BrowsePage {
  entries: BrowseEntry[]
  truncated: boolean
}

/** BUG-14 (M0): `git status -z` records are NUL-terminated, never C-quoted. */
export function parseStatusZ(out: string): number {
  const fields = out.split('\0')
  let count = 0
  let i = 0
  while (i < fields.length) {
    const entry = fields[i]
    if (entry === undefined || entry === '') {
      i += 1
      continue
    }
    count += 1
    // Rename/copy records carry the original path as the next NUL field.
    const xy = entry.slice(0, 2)
    if (xy.includes('R') || xy.includes('C')) i += 1
    i += 1
  }
  return count
}

export async function listDirectoryEntries(absDir: string, rootReal: string): Promise<BrowsePage> {
  const entries = await fs.readdir(absDir, { withFileTypes: true })
  const folders: BrowseEntry[] = []
  const files: BrowseEntry[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || DEFAULT_IGNORED_DIRS.has(entry.name)) continue
    const fullPath = path.join(absDir, entry.name)
    const relPath = path.relative(rootReal, fullPath)
    if (entry.isDirectory()) {
      folders.push({ name: entry.name, relPath, isDir: true })
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase()
      if (!ALLOWED_CODE_EXT.has(ext)) continue
      files.push({ name: entry.name, relPath, isDir: false })
    }
  }
  folders.sort((a, b) => a.name.localeCompare(b.name))
  files.sort((a, b) => a.name.localeCompare(b.name))
  // BUG-25 (M0): silent truncation at 1000 entries — the response now says so.
  const all = [...folders, ...files]
  const truncated = all.length > 1000
  return { entries: all.slice(0, 1000), truncated }
}

export async function searchEntries(
  absDir: string,
  rootReal: string,
  query: string,
  opts: { depth?: number; out?: BrowseEntry[]; isAborted?: () => boolean } = {}
): Promise<BrowsePage> {
  const depth = opts.depth ?? 0
  const out = opts.out ?? []
  const isAborted = opts.isAborted ?? (() => false)
  // BUG-25 (M0): a client disconnect stops the walk instead of burning the
  // event loop for a response nobody reads.
  if (depth > 5 || out.length >= 40 || isAborted()) return { entries: out, truncated: false }
  let entries: Dirent[]
  try {
    entries = await fs.readdir(absDir, { withFileTypes: true })
  } catch {
    return { entries: out, truncated: false }
  }
  let truncated = false
  for (const entry of entries) {
    if (out.length >= 40) {
      truncated = true
      break
    }
    if (isAborted()) break
    if (entry.name.startsWith('.') || DEFAULT_IGNORED_DIRS.has(entry.name)) continue
    const fullPath = path.join(absDir, entry.name)
    const relPath = path.relative(rootReal, fullPath)
    if (entry.isDirectory()) {
      if (entry.name.toLowerCase().includes(query)) {
        out.push({ name: entry.name, relPath, isDir: true })
      }
      const sub = await searchEntries(fullPath, rootReal, query, {
        depth: depth + 1,
        out,
        isAborted,
      })
      truncated = truncated || sub.truncated
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase()
      if (!ALLOWED_CODE_EXT.has(ext)) continue
      if (relPath.toLowerCase().includes(query)) {
        out.push({ name: entry.name, relPath, isDir: false })
      }
    }
  }
  return { entries: out, truncated }
}

/**
 * M0.1: skills live under `$HOME/.agents/skills` (no workspace coupling).
 * M24: `VEXEL_SKILLS_DIR` overrides the root for tests and sandboxed
 * installs (the same convention as the bridge's `VEXEL_ROOT_DIR`).
 */
export function defaultSkillsDir(): string {
  const override = process.env.VEXEL_SKILLS_DIR
  if (override && override.trim() !== '') return path.resolve(override.trim())
  return path.join(HOME_DIR, '.agents', 'skills')
}

/**
 * The full local skill inventory: frontmatter parse, reference files, the
 * smart/full content split (BUG-31 footer), install-receipt provenance
 * (BUG-35) and the enriched, name-sorted final list.
 */
export async function listLocalSkills(skillsDir = defaultSkillsDir()): Promise<LocalSkillRecord[]> {
  let topEntries: Dirent[] = []
  try {
    topEntries = await fs.readdir(skillsDir, { withFileTypes: true })
  } catch (err: unknown) {
    if (getErrnoCode(err) !== 'ENOENT') throw err
  }
  const skillFolders = topEntries.filter((e) => e.isDirectory() && !e.name.startsWith('.'))
  const skills: LocalSkillRecord[] = []
  for (const folder of skillFolders) {
    const skillDir = path.join(skillsDir, folder.name)
    const mainFile = path.join(skillDir, 'SKILL.md')
    let rawMain = ''
    try {
      rawMain = await fs.readFile(mainFile, 'utf8')
    } catch {
      continue
    }
    const parsed = parseFrontmatter(rawMain, folder.name)
    let refs: SkillReferenceFile[] = await collectReferenceFiles(skillDir, skillDir)
    refs.sort((a, b) => a.relPath.localeCompare(b.relPath))
    // M23: the receipt decides injectability — missing/legacy/unreviewed
    // receipts are all quarantined (fail closed, core's verdict).
    const receipt = readReceipt(skillDir)
    const quarantined = isQuarantined(receipt)
    // The warning scan runs on the full file list regardless of the verdict:
    // warnings are the reviewer's evidence for the trust decision, and they
    // stay visible afterwards as provenance.
    const warnings = scanSkillWarnings([
      { path: 'SKILL.md', content: rawMain },
      ...refs.map((r) => ({ path: r.relPath, content: r.content })),
    ])
    let smartContent = parsed.body
    let fullContent = parsed.body
    if (refs.length > 0) {
      const indexLines = refs.map(
        (r) => '- ' + r.relPath + ' (' + Math.ceil(r.length / 1000) + 'k chars)'
      )
      // BUG-31 (M0.3): this footer is injected into user prompts, so it
      // must be a locale-free English default (the old copy was
      // unaccented French that bypassed every catalog).
      smartContent =
        parsed.body +
        '\n\n---\n## References available for this skill (' +
        parsed.name +
        ')\nThe following reference files exist locally but are not loaded yet, to save context:\n' +
        indexLines.join('\n') +
        '\n\nInstruction: If you need the detailed content of one or more of these files to answer accurately, explicitly ask me for the exact file before continuing.'
      const refBlocks = refs.map((r) => '\n\n---\n## Reference: ' + r.relPath + '\n\n' + r.content)
      fullContent = parsed.body + refBlocks.join('')
    }
    if (quarantined) {
      // "Installed-but-unreviewed skills are searchable but cannot be
      // injected": no body, no references, no lengths — only the metadata,
      // the warnings and the receipt summary ride the wire.
      smartContent = ''
      fullContent = ''
      refs = []
    }
    skills.push({
      id: folder.name,
      name: parsed.name,
      description: parsed.description,
      smartContent,
      smartLength: smartContent.length,
      fullContent,
      fullLength: fullContent.length,
      refCount: refs.length,
      refs,
      quarantined,
      reviewMainContent: rawMain,
      warnings,
      receipt: receipt
        ? {
            repo: receipt.repo,
            commit: receipt.commit,
            reviewedAt: receipt.reviewedAt,
            treeHash: receipt.treeHash,
          }
        : null,
    })
  }
  const enriched = await Promise.all(
    skills.map((skill) => {
      // BUG-35 (M0): the install receipt names the owning repo, so
      // provenance resolves through the repo/skill composite key first
      // (two repos shipping the same skill name no longer overwrite
      // each other's provenance).
      return enrichLocalSkill(skill, skill.receipt?.repo)
    })
  )
  enriched.sort((a, b) => a.name.localeCompare(b.name))
  return enriched
}

export interface GitDiffDoc {
  changedFiles: number
  tokensEst: number
  content: string
}

/**
 * M19 (milestones/M19.md): the rejection with clear codes for directories
 * that are not usable git worktrees ("Reject non-repos and bare repos with
 * clear codes"). The v2 wire maps these to 404 E_NOT_FOUND; the legacy
 * shim keeps its `ok:false E_GIT` envelope.
 */
export class GitRepoError extends Error {
  readonly reason: 'not-a-repo' | 'bare-repo'
  constructor(reason: 'not-a-repo' | 'bare-repo') {
    super(reason === 'bare-repo' ? 'bare repository has no working tree' : 'not a git repository')
    this.name = 'GitRepoError'
    this.reason = reason
  }
}

/**
 * `--numstat -z` records: `added\tdeleted\tpath\0` — the columns are
 * tab-separated INSIDE each NUL-terminated record (M46 fix: the old
 * triple-step over NUL fields never matched a binary `-` column, so the
 * binary summary silently never populated from real git output). The
 * path is everything after the second tab, verbatim (tabs inside a path
 * survive).
 */
function parseBinaryPaths(out: string): string[] {
  const binary: string[] = []
  for (const record of out.split('\0')) {
    if (record === '') continue
    const first = record.indexOf('\t')
    const second = first === -1 ? -1 : record.indexOf('\t', first + 1)
    if (first === -1 || second === -1) continue
    if (record.slice(0, first) === '-' || record.slice(first + 1, second) === '-') {
      binary.push(record.slice(second + 1))
    }
  }
  return binary.filter((p) => p !== '')
}

/**
 * Dotfiles (tracked .env, etc.) are excluded from status and diff
 * pathspecs so AI context never carries secret files (SEC-08). Shared by
 * the M19 diff builder and the M46 mode-aware context builder.
 */
const EXCLUDE_DOTFILES_PATHSPECS = ['--', '.', ':(exclude).*', ':(exclude)*/.*'] as const

/**
 * Branch + HEAD identity probes shared by the git document builders
 * (M19/M46). A probe failure leaves the field null — the summary below
 * still renders.
 */
async function repoIdentity(
  absDir: string
): Promise<{ branch: string | null; head: string | null }> {
  let branch: string | null = null
  let head: string | null = null
  try {
    branch =
      (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], absDir, 3000)).stdout.trim() || null
  } catch {
    branch = null
  }
  try {
    head = (await runGit(['rev-parse', '--short', 'HEAD'], absDir, 3000)).stdout.trim() || null
  } catch {
    head = null
  }
  return { branch, head }
}

/**
 * Build the fenced git working-tree diff document (M19 rebuild on the pure
 * core builder): the SEC-07 hardened runner executes every probe, `-z`
 * parsing keeps CJK/accented names verbatim (M19 acceptance), rename
 * detection and the binary summary ride `--find-renames`/`--numstat`, and
 * the deny filter (dotfile pathspecs) keeps denied files out of status,
 * changed-list and body alike. Branch, HEAD and the dirty summary come
 * from `rev-parse` + `status -z` (M19: "includes branch, HEAD, dirty
 * summary").
 */
export async function buildGitDiffDoc(absDir: string, relDir: string): Promise<GitDiffDoc> {
  // M19 acceptance: "Reject non-repos and bare repos with clear codes."
  let probe: string
  try {
    probe = (
      await runGit(['rev-parse', '--is-inside-work-tree', '--is-bare-repository'], absDir, 5000)
    ).stdout
  } catch {
    throw new GitRepoError('not-a-repo')
  }
  const verdicts = probe.trim().split(/\r?\n/)
  if (verdicts.length > 1 && verdicts[1] === 'true') throw new GitRepoError('bare-repo')
  if (verdicts[0] !== 'true') throw new GitRepoError('not-a-repo')

  // Dotfiles (tracked .env, etc.) are excluded from status and diff
  // pathspecs so AI context never carries secret files (SEC-08).
  let statusEntries: GitStatusEntry[] = []
  try {
    statusEntries = parseGitStatusZ(
      (await runGit(['status', '-z', ...EXCLUDE_DOTFILES_PATHSPECS], absDir, 5000)).stdout
    )
  } catch {
    // A status failure leaves the summary empty; the diff below still runs.
    statusEntries = []
  }
  const { branch, head } = await repoIdentity(absDir)

  // `-z` for `diff --name-status`/`--numstat` (M19) plus the diff body.
  // `git diff HEAD` fails on repos without any commit; the plain worktree
  // diff is the documented fallback.
  let changed: GitStatusEntry[] = []
  let binaryPaths: string[] = []
  let diffOut = ''
  for (const base of [['diff', 'HEAD'], ['diff']] as const) {
    try {
      changed = parseNameStatusZ(
        (
          await runGit(
            [...base, '--name-status', '-z', '--find-renames', ...EXCLUDE_DOTFILES_PATHSPECS],
            absDir,
            8000
          )
        ).stdout
      )
      binaryPaths = parseBinaryPaths(
        (
          await runGit(
            [...base, '--numstat', '-z', '--find-renames', ...EXCLUDE_DOTFILES_PATHSPECS],
            absDir,
            8000
          )
        ).stdout
      )
      diffOut = (
        await runGit([...base, '--find-renames', ...EXCLUDE_DOTFILES_PATHSPECS], absDir, 8000)
      ).stdout
      break
    } catch {
      // Retry without HEAD; a double failure leaves an empty body below.
    }
  }
  const doc = buildGitDiffDocument({
    relDir,
    branch,
    head,
    status: statusEntries,
    changed,
    binaryPaths,
    diffText: diffOut,
  })
  return {
    changedFiles: doc.changedFiles,
    tokensEst: Math.max(1, Math.round(doc.content.length / 4)),
    content: doc.content,
  }
}

/**
 * M46 (milestones/M46.md): the mode-aware git context builder — the
 * rejection with clear codes for directories that are not usable git
 * worktrees carries over from M19. The request itself is validated by
 * core first (mode/ref/pathspec contract → GitContextRequestError, the
 * route answers 400 E_INVALID).
 */
export async function buildGitContextDoc(
  absDir: string,
  relDir: string,
  request: GitContextRequest
): Promise<GitContextResult> {
  // M46 contract: the mode/ref/pathspec validation is total and runs
  // BEFORE any git invocation (fail closed, the M19 GitRepoError pattern).
  validateGitContextRequest(request)

  // M19 acceptance carried over: "Reject non-repos and bare repos with
  // clear codes."
  let probe: string
  try {
    probe = (
      await runGit(['rev-parse', '--is-inside-work-tree', '--is-bare-repository'], absDir, 5000)
    ).stdout
  } catch {
    throw new GitRepoError('not-a-repo')
  }
  const verdicts = probe.trim().split(/\r?\n/)
  if (verdicts.length > 1 && verdicts[1] === 'true') throw new GitRepoError('bare-repo')
  if (verdicts[0] !== 'true') throw new GitRepoError('not-a-repo')

  // Positive pathspecs: the caller's file filter when given, otherwise the
  // whole tree; the SEC-08 dotfile excludes always ride along so a filter
  // can never re-admit a denied dotfile.
  const positive =
    request.paths !== undefined && request.paths.length > 0 ? [...request.paths] : ['.']
  const pathspecs = ['--', ...positive, ...EXCLUDE_DOTFILES_PATHSPECS.slice(2)]

  let statusEntries: GitStatusEntry[] = []
  try {
    statusEntries = parseGitStatusZ(
      (await runGit(['status', '-z', ...pathspecs], absDir, 5000)).stdout
    )
  } catch {
    // A status failure leaves the untracked/conflict notes empty; the
    // diff below still runs.
    statusEntries = []
  }
  const { branch, head } = await repoIdentity(absDir)

  // Mode → the diff-family argv (the runner adds the global + diff-level
  // hardening flags for `diff`; `show` carries its own explicit ones).
  const diffBase: string[][] =
    request.mode === 'staged'
      ? [['diff', '--cached']]
      : request.mode === 'branch'
        ? [['diff', (request.base ?? '') + '...HEAD']]
        : request.mode === 'range'
          ? [['diff', (request.from ?? '') + '..' + (request.to ?? '')]]
          : request.mode === 'commit'
            ? [['show', '--no-ext-diff', '--no-textconv']]
            : [['diff', 'HEAD'], ['diff']]

  let changed: GitStatusEntry[] = []
  let binaryPaths: string[] = []
  let diffOut = ''
  for (const base of diffBase) {
    try {
      const target = request.mode === 'commit' ? [request.sha ?? ''] : []
      // `show` prefixes name-status/numstat with the commit message
      // unless the pretty format is suppressed; plain `diff` has no
      // pretty prefix and does not take `--format=`.
      const suppressFormat = request.mode === 'commit' ? ['--format='] : []
      changed = parseNameStatusZ(
        (
          await runGit(
            [
              ...base,
              ...target,
              ...suppressFormat,
              '--name-status',
              '-z',
              '--find-renames',
              ...pathspecs,
            ],
            absDir,
            8000
          )
        ).stdout
      )
      binaryPaths = parseBinaryPaths(
        (
          await runGit(
            [
              ...base,
              ...target,
              ...suppressFormat,
              '--numstat',
              '-z',
              '--find-renames',
              ...pathspecs,
            ],
            absDir,
            8000
          )
        ).stdout
      )
      // The body's `show` preamble (the commit message) is dropped by the
      // section splitter; the commit list rides the opt-in log parse.
      diffOut = (await runGit([...base, ...target, '--find-renames', ...pathspecs], absDir, 8000))
        .stdout
      break
    } catch {
      // Retry the next base (worktree: diff HEAD → diff); a final failure
      // leaves an empty body below.
    }
  }

  // Commit messages are opt-in (M46 scope: "Include commit messages ...
  // optionally"): one log invocation per mode shape.
  let commits: ReturnType<typeof parseCommitLogZ> = []
  if (request.includeCommitMessages === true) {
    try {
      const logArgs =
        request.mode === 'commit'
          ? ['log', '-1', '-z', '--format=%H%x1f%s', request.sha ?? '']
          : request.mode === 'branch'
            ? ['log', '-z', '--format=%H%x1f%s', (request.base ?? '') + '..HEAD']
            : request.mode === 'range'
              ? ['log', '-z', '--format=%H%x1f%s', (request.from ?? '') + '..' + (request.to ?? '')]
              : null
      if (logArgs) commits = parseCommitLogZ((await runGit(logArgs, absDir, 5000)).stdout)
    } catch {
      // A log failure leaves the Commits section out; the diff stands.
      commits = []
    }
  }

  return buildGitContextDocument(request, {
    relDir,
    branch,
    head,
    status: statusEntries,
    changed,
    binaryPaths,
    ...(commits.length > 0 ? { commits } : {}),
    diffText: diffOut,
  })
}

export interface FolderPack {
  folderName: string
  fileCount: number
  tokensEst: number
  content: string
}

/**
 * List the text-file candidates of a workspace folder for the context
 * surfaces (M43 shares it with the M43 context engine): git ls-files
 * candidates (SEC-07 hardened runner, BUG-14 `-z`, ignore-clean by
 * construction) with the directory-walk fallback (PAT-04) and the BUG-34
 * symlink refusal. Extracted from packFolderContents so /v1/context/plan
 * walks the exact same candidate set as /pack-folder.
 */
export async function listWorkspaceFiles(absDir: string): Promise<{
  files: string[]
  usedGit: boolean
}> {
  const candidateRelPaths: string[] = []
  let usedGit = false
  try {
    const { stdout } = await runGit(
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      absDir,
      6000
    )
    const gitFiles = stdout
      .split('\0')
      .map((l) => l.trim())
      .filter(Boolean)
    if (gitFiles.length > 0) {
      usedGit = true
      gitFiles.sort((a, b) => a.localeCompare(b))
      for (const rel of gitFiles) candidateRelPaths.push(rel)
    }
  } catch {
    // PAT-04 (M5): git ls-files is an optimization — its failure falls
    // through to the directory walk below.
  }
  if (!usedGit) {
    const walkFallback = async (dir: string, depth: number): Promise<void> => {
      if (depth > 10 || candidateRelPaths.length >= 400) return
      const entries = await fs.readdir(dir, { withFileTypes: true })
      entries.sort(
        (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name)
      )
      for (const ent of entries) {
        if (ent.name.startsWith('.') && ent.name !== '.env.example') continue
        if (DEFAULT_IGNORED_DIRS.has(ent.name)) continue
        const full = path.join(dir, ent.name)
        if (ent.isDirectory()) await walkFallback(full, depth + 1)
        else if (ent.isFile()) candidateRelPaths.push(path.relative(absDir, full))
      }
    }
    await walkFallback(absDir, 0)
  }
  // BUG-34 (M0): refuse symlinks — git tracks symlinks as entries, and
  // stat/read would follow them straight out of the workspace.
  const refusable = [...candidateRelPaths]
  const safe: string[] = []
  for (const rel of refusable) {
    try {
      const lst = await fs.lstat(path.join(absDir, rel))
      if (lst.isSymbolicLink()) continue
    } catch {
      continue
    }
    safe.push(rel)
  }
  return { files: safe, usedGit }
}

/**
 * Pack a workspace folder into a context document: git ls-files candidates
 * (SEC-07 hardened runner, BUG-14 `-z`), directory-walk fallback (PAT-04),
 * symlink refusal (BUG-34) and the shared core planner with relevance
 * ordering (M1 parity requirement).
 */
export async function packFolderContents(absDir: string, relDir: string): Promise<FolderPack> {
  const { files: candidateRelPaths, usedGit } = await listWorkspaceFiles(absDir)
  // The pack document itself comes from the shared planner (core/pack),
  // so the bridge and the extension produce identical output for the
  // same fixture tree (M1 parity requirement). BUG-34 (M0): relevance
  // ordering keeps source code inside the 60-file cap instead of the
  // alphabetically-first docs.
  const packedResult = await planFolderPack(
    orderPackCandidates(candidateRelPaths),
    {
      folderName: path.basename(absDir),
      rootLabel: relDir || path.basename(absDir),
      note: usedGit ? ', .gitignore respected' : '',
    },
    {
      stat: async (rel) => {
        try {
          const st = await fs.stat(path.join(absDir, rel))
          return { size: st.size, isFile: st.isFile() }
        } catch {
          return null
        }
      },
      read: async (rel) => {
        try {
          return await fs.readFile(path.join(absDir, rel), 'utf8')
        } catch {
          return null
        }
      },
    }
  )
  return {
    folderName: packedResult.folderName,
    fileCount: packedResult.fileCount,
    tokensEst: packedResult.tokensEst,
    content: packedResult.content,
  }
}

/**
 * Denied path (lexical policy, containment or symlink escape) as a
 * BridgeError. `legacyCode` carries the v1 wire code so the legacy
 * adapters answer byte-identically to the pre-M14 server.
 */
export function deniedPath(code: 'E_PATH' | 'E_POLICY', detail?: string): BridgeError {
  return new BridgeError('E_DENIED', 403, detail, code)
}
