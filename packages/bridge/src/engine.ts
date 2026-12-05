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
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import {
  ALLOWED_CODE_EXT,
  DEFAULT_IGNORED_DIRS,
  checkRelativePath,
  checkWritePath,
  fence,
  isInside,
  normalizeRelPath,
  orderPackCandidates,
  parseFrontmatter,
  planFolderPack,
} from '@vexel/core'
import { runGit } from './git-runner.ts'
import { RECEIPT_FILE, enrichLocalSkill } from './skills-registry.ts'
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
}
export interface BrowseEntry {
  name: string
  relPath: string
  isDir: boolean
}

const IGNORED_SKILL_FILES = new Set([
  '.DS_Store',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'README.md',
  'CLAUDE.md',
])
const ALLOWED_SKILL_EXT = new Set(['.md', '.txt', '.yaml', '.yml', '.toml', '.json'])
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

async function collectReferenceFiles(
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
  const joined = path.resolve(rootReal, cleaned)
  if (!isInside(rootReal, joined)) return { ok: false, code: 'E_PATH' }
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
  if (!isInside(rootReal, probe)) return { ok: false, code: 'E_PATH' }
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

/** M0.1: skills live under `$HOME/.agents/skills` (no workspace coupling). */
export function defaultSkillsDir(): string {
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
    const refs = await collectReferenceFiles(skillDir, skillDir)
    refs.sort((a, b) => a.relPath.localeCompare(b.relPath))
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
    })
  }
  const enriched = await Promise.all(
    skills.map((skill) => {
      // BUG-35 (M0): the install receipt names the owning repo, so
      // provenance resolves through the repo/skill composite key first
      // (two repos shipping the same skill name no longer overwrite
      // each other's provenance).
      let repoHint: string | undefined
      try {
        const receipt = JSON.parse(
          fsSync.readFileSync(path.join(skillsDir, skill.id, RECEIPT_FILE), 'utf8')
        ) as { repo?: unknown }
        if (typeof receipt.repo === 'string' && receipt.repo) repoHint = receipt.repo
      } catch {
        repoHint = undefined
      }
      return enrichLocalSkill(skill, repoHint)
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
 * Build the fenced git working-tree diff document (SEC-07 hardened runner,
 * BUG-14 `-z` records, SEC-08 dotfile pathspecs, BUG-13 collision-safe
 * fence). Throws when git fails; callers map the failure to their own
 * taxonomy (legacy 200 `ok:false E_GIT`, v2 500 E_INTERNAL).
 */
export async function buildGitDiffDoc(absDir: string, relDir: string): Promise<GitDiffDoc> {
  // Dotfiles (tracked .env, etc.) are excluded from status and diff
  // pathspecs so AI context never carries secret files (SEC-08).
  const excludeDotfiles = ['--', '.', ':(exclude).*', ':(exclude)*/.*']
  const { stdout: statusOut } = await runGit(['status', '-z', ...excludeDotfiles], absDir, 5000)
  let diffOut = ''
  try {
    const resHead = await runGit(['diff', 'HEAD', ...excludeDotfiles], absDir, 8000)
    diffOut = resHead.stdout
  } catch {
    // `git diff HEAD` also fails on repos without any commit; the plain
    // worktree diff is the documented fallback.
    const resPlain = await runGit(['diff', ...excludeDotfiles], absDir, 8000)
    diffOut = resPlain.stdout
  }
  const trimmedDiff = diffOut.slice(0, 120000)
  const changedFiles = parseStatusZ(statusOut)
  const content = [
    '### Git Working Tree Diff' + (relDir ? ' (' + relDir + ')' : ''),
    '',
    '#### Status (' + changedFiles + ' changed file(s))',
    '',
    statusOut.split('\0').filter(Boolean).join('\n').trim() || '(clean)',
    '',
    '',
    '#### Diff',
    fence(trimmedDiff.trim() || '(no unstaged/staged diff)', 'diff'),
    '',
  ].join('\n')
  return { changedFiles, tokensEst: Math.max(1, Math.round(content.length / 4)), content }
}

export interface FolderPack {
  folderName: string
  fileCount: number
  tokensEst: number
  content: string
}

/**
 * Pack a workspace folder into a context document: git ls-files candidates
 * (SEC-07 hardened runner, BUG-14 `-z`), directory-walk fallback (PAT-04),
 * symlink refusal (BUG-34) and the shared core planner with relevance
 * ordering (M1 parity requirement).
 */
export async function packFolderContents(absDir: string, relDir: string): Promise<FolderPack> {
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
  candidateRelPaths.length = 0
  for (const rel of refusable) {
    try {
      const lst = await fs.lstat(path.join(absDir, rel))
      if (lst.isSymbolicLink()) continue
    } catch {
      continue
    }
    candidateRelPaths.push(rel)
  }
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
