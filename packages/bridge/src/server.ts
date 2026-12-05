/**
 * @vexel/bridge local HTTP server (127.0.0.1).
 *
 * M0.1 (milestones/M0.md, section "M0.1 — Bridge lockdown") rewires every
 * request through a security gate before any route handler runs:
 *
 *   OPTIONS -> 204 (CORS headers only for allowed origins)
 *   1. Host allowlist            -> 421 E_HOST   (SEC-02, DNS rebinding)
 *   2. Origin pinning            -> 403 E_ORIGIN (SEC-03 / BUG-26)
 *   3. Bearer credential         -> 401 E_AUTH   (SEC-01 / SEC-04)
 *
 * GET /health stays unauthenticated and returns only `{ok, version}`
 * (M0.1 design step 4, fixes BUG-01: the popup status probe).
 *
 * Path handling upgrades (SEC-05 / SEC-06 / SEC-08): every workspace path is
 * checked against the shared core policy, then confined with `fs.realpath`
 * (deepest existing ancestor), with symlink leaves rejected on write. The
 * workspace root must be explicitly registered — `$HOME` is no longer the
 * default (SEC-06) — and all git invocations go through the hardened runner
 * (SEC-07). Error bodies carry stable codes and no absolute paths (SEC-17).
 */
import { formatCodeWithNativeTool } from './formatter.ts'
import type { Dirent } from 'node:fs'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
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
import {
  bearerTokenFromHeader,
  checkOriginAllowed,
  isAllowedHost,
  loadOrCreateCredential,
  parsePinnedOrigins,
  sanitizeErrorText,
  verifyBearerSecret,
  type BridgeErrorCode,
} from './security.ts'
import { runGit } from './git-runner.ts'
import {
  RECEIPT_FILE,
  enrichLocalSkill,
  installRemoteSkill,
  removeLocalSkill,
  searchRemoteSkills,
} from './skills-registry.ts'

interface SkillReferenceFile {
  relPath: string
  content: string
  length: number
}
interface LocalSkillRecord {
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
interface BrowseEntry {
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
const HOME_DIR = os.homedir()

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}
function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code
  }
  return undefined
}

/** Bridge package version, surfaced by the unauthenticated /health route. */
function bridgeVersion(): string {
  try {
    const require = createRequire(import.meta.url)
    const pkg = require('../package.json') as { version?: string }
    return pkg.version || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export interface BridgeServerOptions {
  /** Registered workspace root (SEC-06: required, `$HOME` is never assumed). */
  rootDir?: string
  /** Explicit credential (tests). Falls back to env/state-file resolution. */
  token?: string
  /** Override the credential state directory (tests). */
  stateDir?: string
  /** Pinned extension origins (SEC-03). Defaults to the env var, else null. */
  pinnedOrigins?: readonly string[]
}

type ResolveMode = 'read' | 'write' | 'dir'

type ResolveResult = { ok: true; abs: string } | { ok: false; code: BridgeErrorCode }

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
async function resolveWorkspacePath(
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

interface BrowsePage {
  entries: BrowseEntry[]
  truncated: boolean
}

/** BUG-14 (M0): `git status -z` records are NUL-terminated, never C-quoted. */
function parseStatusZ(out: string): number {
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

async function listDirectoryEntries(absDir: string, rootReal: string): Promise<BrowsePage> {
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

async function searchEntries(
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

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = 600 * 1024
): Promise<Record<string, unknown>> {
  let total = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      const err = new Error('Payload too large') as NodeJS.ErrnoException
      err.code = 'E_PAYLOAD_TOO_LARGE'
      throw err
    }
    chunks.push(buf)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    const err = new Error('Invalid JSON body') as NodeJS.ErrnoException
    err.code = 'E_INVALID_JSON'
    throw err
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>
  }
  return {}
}

/**
 * Build the hardened bridge server without binding a port (PAT-09 interim
 * seam: routes become unit-testable; M14 introduces the full versioned
 * router). Throws when no workspace root is registered (SEC-06).
 */
export function createBridgeServer(opts: BridgeServerOptions = {}): http.Server {
  const rootDirRaw = opts.rootDir ?? ''
  if (!rootDirRaw || rootDirRaw.trim() === '') {
    throw new Error(
      'No workspace root registered (M0.1 SEC-06): start the bridge with --root <dir> or VEXEL_ROOT_DIR=<dir>. $HOME is no longer the default root.'
    )
  }
  const rootReal = fsSync.realpathSync(path.resolve(rootDirRaw.trim()))
  const credential = loadOrCreateCredential({ token: opts.token, stateDir: opts.stateDir })
  const pinnedOrigins = parsePinnedOrigins(
    opts.pinnedOrigins !== undefined ? opts.pinnedOrigins : process.env.VEXEL_EXT_ORIGIN
  )
  const sanitizeRoots: string[] = [rootReal, HOME_DIR, os.tmpdir()]

  function sendError(
    res: http.ServerResponse,
    status: number,
    code: BridgeErrorCode,
    detail?: string
  ): void {
    const body: Record<string, unknown> = { error: code }
    if (detail) body.message = sanitizeErrorText(detail, sanitizeRoots)
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Vary', 'Origin')
    const reqOrigin = req.headers.origin || ''
    const localPort = req.socket.localPort ?? 49152

    // 1. Host allowlist (SEC-02): DNS rebinding answers 421.
    if (!isAllowedHost(req.headers.host, localPort)) {
      sendError(res, 421, 'E_HOST')
      return
    }
    // 2. Origin pinning (SEC-03/BUG-26): only pinned extension origins get
    //    CORS headers; a foreign origin never receives any (design step 3).
    let originAllowed = false
    if (reqOrigin) {
      originAllowed = checkOriginAllowed(reqOrigin, pinnedOrigins)
      if (originAllowed) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin)
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      }
    }
    // 3. Preflight answers 204 for every origin — foreign origins simply get
    //    no CORS headers above, so the browser blocks the real request.
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1')
    // M0.1 design step 4 (BUG-01): unauthenticated health probe with no
    // workspace data — the popup calls it BEFORE pairing, so it must be
    // reachable without a credential. The Host gate still applies.
    if (parsedUrl.pathname === '/health') {
      res.writeHead(200)
      res.end(JSON.stringify({ ok: true, version: bridgeVersion() }))
      return
    }
    // 4. Origin pinning (SEC-03/BUG-26): only pinned extension origins may
    //    proceed to the credential gate; web/blank origins with an Origin
    //    header never pass.
    if (reqOrigin && !originAllowed) {
      sendError(res, 403, 'E_ORIGIN')
      return
    }
    // 5. Credential on every non-OPTIONS request (SEC-01/SEC-04).
    const presented = bearerTokenFromHeader(req.headers.authorization)
    if (!verifyBearerSecret(presented ?? undefined, credential.secret)) {
      res.setHeader('WWW-Authenticate', 'Bearer')
      sendError(res, 401, 'E_AUTH')
      return
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    if (parsedUrl.pathname === '/skills') {
      try {
        const skillsDir = path.join(HOME_DIR, '.agents', 'skills')
        let topEntries: Dirent[] = []
        try {
          topEntries = await fs.readdir(skillsDir, { withFileTypes: true })
        } catch (err: unknown) {
          if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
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
            const refBlocks = refs.map(
              (r) => '\n\n---\n## Reference: ' + r.relPath + '\n\n' + r.content
            )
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
        skills.splice(0, skills.length, ...enriched)
        res.writeHead(200)
        res.end(JSON.stringify({ count: skills.length, skills }))
      } catch (err: unknown) {
        sendError(res, 500, 'E_INTERNAL', getErrorMessage(err))
      }
      return
    }
    if (parsedUrl.pathname === '/skills/search') {
      const q = parsedUrl.searchParams.get('q') || ''
      const remote = await searchRemoteSkills(q).catch(() => [])
      res.writeHead(200)
      res.end(JSON.stringify({ skills: remote }))
      return
    }
    if (parsedUrl.pathname === '/skills/install' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req, 64 * 1024)
        const repo = typeof body.repo === 'string' ? body.repo : ''
        const name = typeof body.name === 'string' ? body.name : undefined
        const result = await installRemoteSkill(repo, name)
        res.writeHead(200)
        res.end(JSON.stringify(result))
      } catch (err: unknown) {
        // BUG-24 (M0): failures are errors — 500 with the stable code, never
        // a 200 carrying ok:false.
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(
          JSON.stringify({
            ok: false,
            error: 'E_INTERNAL',
            message: sanitizeErrorText(getErrorMessage(err), sanitizeRoots),
          })
        )
      }
      return
    }
    if (parsedUrl.pathname === '/skills/remove' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req, 64 * 1024)
        const id = typeof body.id === 'string' ? body.id : ''
        const dir = typeof body.dir === 'string' ? body.dir : undefined
        const result = await removeLocalSkill(id, dir)
        // BUG-24 (M0) status taxonomy: a removal that matched nothing (no
        // receipt, not a direct child of a managed root) is a real 404, not
        // a 200 the UI has to guess at.
        if (result.removed.length === 0) {
          sendError(res, 404, 'E_NOT_FOUND', 'No managed skill directory matched the request')
          return
        }
        res.writeHead(200)
        res.end(JSON.stringify(result))
      } catch (err: unknown) {
        // BUG-24 (M0): same taxonomy as /skills/install.
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(
          JSON.stringify({
            ok: false,
            error: 'E_INTERNAL',
            message: sanitizeErrorText(getErrorMessage(err), sanitizeRoots),
          })
        )
      }
      return
    }
    if (parsedUrl.pathname === '/browse') {
      // BUG-25 (M0): stop the search walk as soon as the client disconnects.
      let clientGone = false
      res.on('close', () => {
        if (!res.writableEnded) clientGone = true
      })
      try {
        const dirParam = parsedUrl.searchParams.get('dir') || ''
        const q = (parsedUrl.searchParams.get('q') || '').toLowerCase().trim()
        const resolved = await resolveWorkspacePath(rootReal, dirParam, 'dir')
        if (!resolved.ok) {
          sendError(res, 403, resolved.code)
          return
        }
        const relDir = path.relative(rootReal, resolved.abs)
        const page = q
          ? await searchEntries(resolved.abs, rootReal, q, { isAborted: () => clientGone })
          : await listDirectoryEntries(resolved.abs, rootReal)
        if (clientGone) return
        res.writeHead(200)
        res.end(
          JSON.stringify({
            rootLabel: path.basename(rootReal),
            dir: relDir,
            entries: page.entries,
            truncated: page.truncated,
          })
        )
      } catch (err: unknown) {
        const code = getErrnoCode(err)
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          res.writeHead(200)
          res.end(
            JSON.stringify({
              rootLabel: path.basename(rootReal),
              dir: '',
              entries: [],
              truncated: false,
              missingDir: true,
            })
          )
          return
        }
        sendError(res, 500, 'E_INTERNAL', getErrorMessage(err))
      }
      return
    }
    if (parsedUrl.pathname === '/git-diff') {
      try {
        const relDir = parsedUrl.searchParams.get('dir') || ''
        // SEC-08: a rejected directory is a 403, never a silent fallback to
        // the workspace root.
        const resolved = await resolveWorkspacePath(rootReal, relDir, 'dir')
        if (!resolved.ok) {
          sendError(res, 403, resolved.code)
          return
        }
        // Dotfiles (tracked .env, etc.) are excluded from status and diff
        // pathspecs so AI context never carries secret files (SEC-08).
        const excludeDotfiles = ['--', '.', ':(exclude).*', ':(exclude)*/.*']
        // BUG-14 (M0): `-z` keeps non-ASCII paths unquoted (no C-escapes).
        const { stdout: statusOut } = await runGit(
          ['status', '-z', ...excludeDotfiles],
          resolved.abs,
          5000
        )
        let diffOut = ''
        try {
          const resHead = await runGit(['diff', 'HEAD', ...excludeDotfiles], resolved.abs, 8000)
          diffOut = resHead.stdout
        } catch {
          // `git diff HEAD` also fails on repos without any commit; the plain
          // worktree diff is the documented fallback.
          const resPlain = await runGit(['diff', ...excludeDotfiles], resolved.abs, 8000)
          diffOut = resPlain.stdout
        }
        const trimmedDiff = diffOut.slice(0, 120000)
        const changedFiles = parseStatusZ(statusOut)
        // BUG-13 (M0): the diff is fenced with core's collision-safe helper —
        // the literal word `diff` was emitted where a fence opener belongs,
        // and a fixed 4-backtick fence collided with diffs containing runs.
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
        res.writeHead(200)
        res.end(
          JSON.stringify({
            ok: true,
            changedFiles,
            tokensEst: Math.max(1, Math.round(content.length / 4)),
            content,
          })
        )
      } catch (err: unknown) {
        // SEC-17: the wire carries only the stable code; the detail stays in
        // the operator's console.
        console.error('[Vexel Bridge] /git-diff failed:', getErrorMessage(err))
        res.writeHead(200)
        res.end(JSON.stringify({ ok: false, error: 'E_GIT' }))
      }
      return
    }
    if (parsedUrl.pathname === '/pack-folder') {
      try {
        const relDir = parsedUrl.searchParams.get('path') || ''
        const resolved = await resolveWorkspacePath(rootReal, relDir, 'dir')
        if (!resolved.ok) {
          sendError(res, 403, resolved.code)
          return
        }
        if (resolved.abs === rootReal) {
          sendError(res, 403, 'E_PATH', 'Cannot pack the workspace root directly')
          return
        }
        const candidateRelPaths: string[] = []
        let usedGit = false
        try {
          // SEC-07: ls-files runs through the hardened runner.
          // BUG-14 (M0): `-z` output — without it, non-ASCII paths arrive
          // C-quoted ("caf\303\251.ts") and are silently skipped.
          const { stdout } = await runGit(
            ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
            resolved.abs,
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
              (a, b) =>
                Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name)
            )
            for (const ent of entries) {
              if (ent.name.startsWith('.') && ent.name !== '.env.example') continue
              if (DEFAULT_IGNORED_DIRS.has(ent.name)) continue
              const full = path.join(dir, ent.name)
              if (ent.isDirectory()) await walkFallback(full, depth + 1)
              else if (ent.isFile()) candidateRelPaths.push(path.relative(resolved.abs, full))
            }
          }
          await walkFallback(resolved.abs, 0)
        }
        // BUG-34 (M0): refuse symlinks — git tracks symlinks as entries, and
        // stat/read would follow them straight out of the workspace.
        const refusable = [...candidateRelPaths]
        candidateRelPaths.length = 0
        for (const rel of refusable) {
          try {
            const lst = await fs.lstat(path.join(resolved.abs, rel))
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
            folderName: path.basename(resolved.abs),
            rootLabel: relDir || path.basename(resolved.abs),
            note: usedGit ? ', .gitignore respected' : '',
          },
          {
            stat: async (rel) => {
              try {
                const st = await fs.stat(path.join(resolved.abs, rel))
                return { size: st.size, isFile: st.isFile() }
              } catch {
                return null
              }
            },
            read: async (rel) => {
              try {
                return await fs.readFile(path.join(resolved.abs, rel), 'utf8')
              } catch {
                return null
              }
            },
          }
        )
        res.writeHead(200)
        res.end(
          JSON.stringify({
            ok: true,
            folderName: packedResult.folderName,
            fileCount: packedResult.fileCount,
            tokensEst: packedResult.tokensEst,
            content: packedResult.content,
          })
        )
      } catch (err: unknown) {
        sendError(res, 500, 'E_INTERNAL', getErrorMessage(err))
      }
      return
    }
    if (parsedUrl.pathname === '/format' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req, 512 * 1024)
        const code = typeof body.code === 'string' ? body.code : ''
        const lang = typeof body.lang === 'string' ? body.lang.trim() : 'txt'
        const filename = typeof body.filename === 'string' ? body.filename.trim() : undefined
        if (!code.trim()) {
          res.writeHead(200)
          res.end(JSON.stringify({ ok: true, status: 'empty', formatted: code, engine: 'empty' }))
          return
        }
        const result = await formatCodeWithNativeTool(code, lang, filename)
        res.writeHead(200)
        res.end(JSON.stringify(result))
      } catch (err: unknown) {
        const code = getErrnoCode(err)
        if (code === 'E_PAYLOAD_TOO_LARGE') {
          sendError(res, 413, 'E_TOO_LARGE')
          return
        }
        if (code === 'E_INVALID_JSON') {
          sendError(res, 400, 'E_BAD_REQUEST')
          return
        }
        // BUG-24 (M0): unexpected formatter errors carry a real error status.
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(
          JSON.stringify({
            ok: false,
            error: 'E_INTERNAL',
            message: sanitizeErrorText(getErrorMessage(err), sanitizeRoots),
          })
        )
      }
      return
    }
    if (parsedUrl.pathname === '/write-file' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req, 600 * 1024)
        const relPath = typeof body.relPath === 'string' ? body.relPath.trim() : ''
        const content = typeof body.content === 'string' ? body.content : ''
        if (Buffer.byteLength(content, 'utf8') > 512 * 1024) {
          sendError(res, 413, 'E_TOO_LARGE', 'Content exceeds 512 KB limit')
          return
        }
        // SEC-06/SEC-11: the shared write-deny policy from @vexel/core runs
        // BEFORE the shape checks so denied locations answer E_POLICY even
        // when their name lacks an extension (e.g. .git/hooks/pre-commit).
        const resolved = await resolveWorkspacePath(rootReal, relPath, 'write')
        if (!resolved.ok) {
          sendError(res, 403, resolved.code)
          return
        }
        if (resolved.abs === rootReal) {
          sendError(res, 403, 'E_PATH', 'Forbidden or hidden path')
          return
        }
        if (!relPath || relPath.endsWith('/') || !path.extname(path.basename(relPath))) {
          sendError(
            res,
            400,
            'E_BAD_REQUEST',
            'File path must include a file extension (e.g. .ts, .py)'
          )
          return
        }
        await fs.mkdir(path.dirname(resolved.abs), { recursive: true })
        await fs.writeFile(resolved.abs, content, 'utf8')
        res.writeHead(200)
        res.end(JSON.stringify({ ok: true, relPath, bytes: Buffer.byteLength(content, 'utf8') }))
      } catch (err: unknown) {
        const code = getErrnoCode(err)
        if (code === 'E_PAYLOAD_TOO_LARGE') {
          sendError(res, 413, 'E_TOO_LARGE')
          return
        }
        if (code === 'E_INVALID_JSON') {
          sendError(res, 400, 'E_BAD_REQUEST')
          return
        }
        sendError(res, 500, 'E_INTERNAL', getErrorMessage(err))
      }
      return
    }
    if (parsedUrl.pathname === '/file') {
      try {
        const relPath = parsedUrl.searchParams.get('path') || ''
        const resolved = await resolveWorkspacePath(rootReal, relPath, 'read')
        if (!resolved.ok) {
          sendError(res, 403, resolved.code)
          return
        }
        if (resolved.abs === rootReal) {
          sendError(res, 403, 'E_PATH', 'Path traversal forbidden')
          return
        }
        // SEC-06: read allowlist by extension (shared with browse).
        const ext = path.extname(resolved.abs).toLowerCase()
        if (!ALLOWED_CODE_EXT.has(ext)) {
          sendError(res, 403, 'E_PATH', 'File extension is not readable by the bridge')
          return
        }
        const stat = await fs.stat(resolved.abs)
        if (stat.size > 512 * 1024) {
          sendError(res, 413, 'E_TOO_LARGE', 'File too large (> 512 KB)')
          return
        }
        const content = await fs.readFile(resolved.abs, 'utf8')
        res.writeHead(200)
        res.end(
          JSON.stringify({
            relPath,
            name: path.basename(resolved.abs),
            content,
            length: content.length,
          })
        )
      } catch (err: unknown) {
        const code = getErrnoCode(err)
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          sendError(res, 404, 'E_NOT_FOUND')
          return
        }
        if (code === 'E_PAYLOAD_TOO_LARGE') {
          sendError(res, 413, 'E_TOO_LARGE')
          return
        }
        sendError(res, 404, 'E_NOT_FOUND')
      }
      return
    }
    sendError(res, 404, 'E_NOT_FOUND')
  })
  return server
}

/**
 * BUG-24 (M0): graceful shutdown — SIGINT/SIGTERM stop accepting new
 * connections, close the server, and exit 0 (the historical bridge crashed
 * with a raw stack on EADDRINUSE and left the terminal to deliver signals).
 * Injectable so tests can drive it with a custom signal and exit hook.
 */
export function installSignalHandlers(
  server: http.Server,
  opts: {
    signals?: readonly string[]
    onExit?: () => void
    log?: (message: string) => void
  } = {}
): void {
  const signals = opts.signals ?? ['SIGINT', 'SIGTERM']
  const onExit = opts.onExit ?? (() => process.exit(0))
  const log = opts.log ?? ((message: string) => console.log(message))
  let done = false
  const finish = (): void => {
    if (done) return
    done = true
    onExit()
  }
  const handler = (): void => {
    log('[Vexel Bridge] Shutdown signal received, closing server…')
    server.close(() => finish())
    // Keep-alive sockets could hold the handle open; force the exit shortly.
    setTimeout(finish, 3000).unref()
  }
  for (const sig of signals) process.on(sig, handler)
}

/** Detect `node src/server.ts` execution so importing the module never binds a port. */
function isMainModule(): boolean {
  const argv1 = process.argv[1]
  if (!argv1) return false
  try {
    return import.meta.url === pathToFileURL(path.resolve(argv1)).href
  } catch {
    return false
  }
}

export interface StartBridgeResult {
  server: http.Server
  port: number
  root: string
}

export interface BridgeCliArgs {
  root?: string
  legacyRoot?: string
  port?: number
}

export function parseBridgeArgs(argv: readonly string[]): BridgeCliArgs {
  const args: BridgeCliArgs = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--root' || arg.startsWith('--root=')) {
      args.root = arg.includes('=') ? arg.slice('--root='.length) : next
      if (!arg.includes('=')) i++
    } else if (arg === '--legacy-root' || arg.startsWith('--legacy-root=')) {
      args.legacyRoot = arg.includes('=') ? arg.slice('--legacy-root='.length) : next
      if (!arg.includes('=')) i++
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const raw = arg.includes('=') ? arg.slice('--port='.length) : next
      if (!arg.includes('=')) i++
      const port = Number(raw)
      if (Number.isFinite(port) && port > 0) args.port = port
    }
  }
  return args
}

/**
 * Production entry (SEC-06): the workspace root must be explicitly
 * registered with `--root <dir>` / `VEXEL_ROOT_DIR`; `--legacy-root <dir>`
 * is the scary one-release escape hatch. Prints the pairing token on first
 * start (M0.1 design steps 1-2).
 */
export async function startBridge(
  argv: readonly string[] = process.argv.slice(2)
): Promise<StartBridgeResult> {
  const cli = parseBridgeArgs(argv)
  let rootDir = cli.root ?? process.env.VEXEL_ROOT_DIR ?? ''
  if (cli.legacyRoot) {
    console.error(
      '[Vexel Bridge] WARNING: --legacy-root disables workspace registration (M0.1 SEC-06). This flag exists for one release and will be removed; pass --root instead.'
    )
    rootDir = cli.legacyRoot
  }
  if (!rootDir) {
    console.error(
      '[Vexel Bridge] Refusing to start: no workspace root registered (M0.1 SEC-06). Run with --root <dir> (or VEXEL_ROOT_DIR=<dir>). The old $HOME default allowed writing ~/Library/LaunchAgents/*.plist and is gone; --legacy-root <dir> restores it for one release.'
    )
    throw new Error('bridge start refused: no registered workspace root')
  }
  const credential = loadOrCreateCredential()
  const pinned = parsePinnedOrigins(process.env.VEXEL_EXT_ORIGIN)
  const server = createBridgeServer({
    rootDir,
    token: credential.secret,
    pinnedOrigins: pinned ?? undefined,
  })
  const port = cli.port ?? (Number(process.env.VEXEL_PORT) || 49152)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
  })
  // BUG-24 (M0): central error handler + graceful shutdown.
  server.on('error', (err: Error) => {
    console.error('[Vexel Bridge] Server error:', err.message)
  })
  installSignalHandlers(server)
  const rootReal = fsSync.realpathSync(path.resolve(rootDir.trim()))
  // BUG-31 (M0.3): English default instead of the old unaccented French log.
  console.log('[Vexel Bridge] Ready on http://127.0.0.1:' + port + ' (Root: ' + rootReal + ')')
  if (credential.source === 'state') {
    console.log(
      '[Vexel Bridge] Pairing: paste this token into the Vexel popup ("Pair bridge") once, it is stored in chrome.storage.local: ' +
        credential.secret
    )
  }
  return { server, port, root: rootReal }
}

if (isMainModule()) {
  startBridge().catch((err: unknown) => {
    console.error('[Vexel Bridge] Startup failed:', err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
