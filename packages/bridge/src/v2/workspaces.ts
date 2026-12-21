/**
 * M16 (milestones/M16.md) — explicit workspaces and realpath confinement
 * (the bridge half).
 *
 * "CLI: `vexel-bridge add <dir>`, `list`, `remove`; config in
 * `~/.config/vexel/workspaces.json` (0600)" → `WorkspaceRegistry`.
 * "`FsGuard.resolve(workspace, rel)`: realpath deepest existing ancestor,
 * verify containment via `path.relative`, reject symlink leaves for writes,
 * reject Windows reserved names and alternate data streams" → `FsGuard`,
 * layered over the pure rules in `@vexel/core` (workspace module +
 * path-policy) and the M0.1 engine resolve (SEC-05/BUG-28 lineage).
 *
 * The guard NEVER trusts the lexical path alone: every resolution walks to
 * the deepest existing ancestor, realpaths it and re-verifies containment
 * (symlink escapes answer E_SYMLINK → 403), and per-workspace
 * `.vexel/policy.toml` policies (readonly, max_file_size, deny_globs) merge
 * over the shared core default deny list with deny-wins precedence.
 */
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  DEFAULT_WORKSPACE_DENY_GLOBS,
  checkPlatformSegments,
  checkRelativePath,
  checkWritePath,
  isInside,
  mergeWorkspacePolicy,
  normalizeRelPath,
  parsePolicyToml,
  parseWorkspaceConfig,
  selectWorkspace,
  serializeWorkspaceConfig,
  splitSegments,
  workspaceIdFromName,
  type WorkspacePolicy,
  type WorkspaceRecord,
} from '@vexel/core'
import { getErrnoCode } from '../engine.ts'

// ---------------------------------------------------------------------------
// WorkspaceRegistry — workspaces.json (0600), the `vexel-bridge` CLI store.
// ---------------------------------------------------------------------------

export interface WorkspaceRegistryOptions {
  /** Explicit config path (tests). Defaults to ~/.config/vexel/workspaces.json. */
  configPath?: string
  /** In-memory records (tests) — never persisted. */
  entries?: readonly WorkspaceRecord[]
}

/** Where the M16 registry lives (XDG config home, 0600 file). */
export function defaultWorkspaceRegistryPath(): string {
  const configHome = process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || '', '.config')
  return path.join(configHome, 'vexel', 'workspaces.json')
}

export class WorkspaceRegistry {
  private readonly records: WorkspaceRecord[]
  private readonly configPath: string | null

  constructor(opts: WorkspaceRegistryOptions = {}) {
    // Explicit entries are an in-memory fixture: writes never hit the disk.
    this.configPath = opts.entries ? null : (opts.configPath ?? defaultWorkspaceRegistryPath())
    this.records = opts.entries ? [...opts.entries] : this.loadFromDisk()
  }

  private loadFromDisk(): WorkspaceRecord[] {
    if (!this.configPath) return []
    try {
      return parseWorkspaceConfig(fsSync.readFileSync(this.configPath, 'utf8'))
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') return []
      throw err
    }
  }

  private persist(): void {
    if (!this.configPath) return
    fsSync.mkdirSync(path.dirname(this.configPath), { recursive: true, mode: 0o700 })
    fsSync.writeFileSync(this.configPath, serializeWorkspaceConfig(this.records), { mode: 0o600 })
  }

  list(): readonly WorkspaceRecord[] {
    return [...this.records]
  }

  /**
   * Register a directory: realpath first (the registry stores the boundary
   * the guard will enforce, never a symlink alias). Duplicate names and
   * duplicate directories are rejected.
   */
  addSync(dir: string, name?: string): WorkspaceRecord {
    let real: string
    try {
      real = fsSync.realpathSync(path.resolve(dir.trim()))
    } catch (err: unknown) {
      throw new Error(
        'workspace directory cannot be resolved (realpath failed): ' + getErrnoCode(err)
      )
    }
    const label = (name ?? path.basename(real)).trim()
    if (label === '') throw new Error('workspace name must be a non-empty string')
    if (this.records.some((r) => r.name === label)) {
      throw new Error('duplicate workspace name "' + label + '" — remove it first or pick another')
    }
    if (this.records.some((r) => r.path === real)) {
      throw new Error('directory is already registered as a workspace: ' + label)
    }
    let id = workspaceIdFromName(label)
    const taken = new Set(this.records.map((r) => r.id))
    let suffix = 2
    while (taken.has(id)) {
      id = workspaceIdFromName(label) + '-' + String(suffix)
      suffix += 1
    }
    const record: WorkspaceRecord = { id, name: label, path: real }
    this.records.push(record)
    this.persist()
    return record
  }

  /** Remove by id, name or unique prefix; false when nothing matched. */
  removeSync(selector: string): boolean {
    const target = selectWorkspace(this.records, selector)
    if (!target) return false
    const index = this.records.findIndex((r) => r.id === target.id)
    this.records.splice(index, 1)
    this.persist()
    return true
  }

  /** Load-only view for call sites that never mutate (router wiring). */
  static loadSync(configPath?: string): WorkspaceRegistry {
    return new WorkspaceRegistry(configPath ? { configPath } : {})
  }

  /**
   * One-shot registration against a config path
   * (`vexel-bridge add <dir> [name]`): load → add → persist.
   */
  static addSync(opts: { configPath?: string }, dir: string, name?: string): WorkspaceRecord {
    return new WorkspaceRegistry(opts).addSync(dir, name)
  }
}

/** Load a registry from its file body (exposed for the server wiring). */
export function loadWorkspaceRegistryFile(configPath: string): WorkspaceRecord[] {
  return parseWorkspaceConfig(fsSync.readFileSync(configPath, 'utf8'))
}

// ---------------------------------------------------------------------------
// FsGuard — resolve(workspace, rel, mode) with realpath confinement.
// ---------------------------------------------------------------------------

export type GuardMode = 'read' | 'write' | 'dir'

export type GuardResult =
  | {
      ok: true
      abs: string
      workspace: WorkspaceRecord
      /** Effective policy: defaults ← `.vexel/policy.toml` ← registry readonly. */
      policy: WorkspacePolicy
    }
  | {
      ok: false
      /** E_UNKNOWN_WORKSPACE | E_SYMLINK | E_POLICY | E_PLATFORM | E_PATH */
      code: string
      detail: string
    }

export interface GuardResolveExtra {
  /** Byte length of the intended write content (policy max_file_size check). */
  contentBytes?: number
}

export interface FsGuardOptions {
  workspaces: readonly WorkspaceRecord[]
  /** Runtime platform override (tests exercise the Windows/macOS rules). */
  platform?: NodeJS.Platform
  /** Policy file reader override (tests). */
  policyReader?: (workspacePath: string) => Promise<string | null>
  /** Containment is case-insensitive on these platforms (default darwin/win32). */
  caseFoldPlatforms?: readonly string[]
}

interface PolicyCacheEntry {
  policy: WorkspacePolicy
  mtimeMs: number
}

export class FsGuard {
  private readonly workspaces: readonly WorkspaceRecord[]
  private readonly platform: NodeJS.Platform
  private readonly corePlatform: 'windows' | 'macos' | 'linux'
  private readonly caseFold: boolean
  private readonly policyReader: (workspacePath: string) => Promise<string | null>
  private readonly policyCache = new Map<string, PolicyCacheEntry>()
  // Realpath of each registered root, resolved once: macOS temp dirs live
  // under /var (a symlink to /private/var), so a caller that hands the guard
  // a raw mkdtemp path would otherwise fail every containment check against
  // the realpathed target. The registry already stores real paths; this
  // makes the guard correct for direct FsGuard users too (and is a no-op
  // when the path is already real).
  private readonly realRoots = new Map<string, string>()

  private async realRoot(workspacePath: string): Promise<string> {
    const cached = this.realRoots.get(workspacePath)
    if (cached !== undefined) return cached
    let real = workspacePath
    try {
      real = await fs.realpath(workspacePath)
    } catch {
      // Missing root: keep the declared path so the caller gets the honest
      // not-found answer from the probe below, never a widened boundary.
    }
    this.realRoots.set(workspacePath, real)
    return real
  }

  constructor(opts: FsGuardOptions) {
    this.workspaces = [...opts.workspaces]
    this.platform = opts.platform ?? process.platform
    // M28 (milestones/M28.md): @vexel/core keys its platform rules on the
    // spelled-out names ('windows'/'macos'/'linux') while Node reports
    // 'win32'/'darwin'. Pass the value through the mapping — before this
    // the Windows reserved-name / ADS rules never fired (cross-OS path
    // tests pin the seam).
    this.corePlatform =
      this.platform === 'win32' ? 'windows' : this.platform === 'darwin' ? 'macos' : 'linux'
    this.caseFold = (opts.caseFoldPlatforms ?? ['darwin', 'win32']).includes(this.platform)
    this.policyReader = opts.policyReader ?? defaultPolicyReader
  }

  /** Effective policy for a workspace (defaults ← policy.toml ← readonly). */
  async policyFor(workspace: WorkspaceRecord): Promise<WorkspacePolicy> {
    // Tests can inject a reader; those bypass the mtime cache entirely.
    if (this.policyReader !== defaultPolicyReader) {
      return this.mergePolicy(workspace, await this.policyReader(workspace.path))
    }
    const policyPath = path.join(workspace.path, '.vexel', 'policy.toml')
    let mtimeMs = -1
    try {
      mtimeMs = (await fs.stat(policyPath)).mtimeMs
    } catch {
      mtimeMs = -1
    }
    const cached = this.policyCache.get(workspace.path)
    if (cached && cached.mtimeMs === mtimeMs) return cached.policy
    const policy = this.mergePolicy(workspace, await defaultPolicyReader(workspace.path))
    this.policyCache.set(workspace.path, { policy, mtimeMs })
    return policy
  }

  /** defaults ← `.vexel/policy.toml` ← registry readonly, deny-wins merge. */
  private mergePolicy(workspace: WorkspaceRecord, source: string | null): WorkspacePolicy {
    let filePolicy: WorkspacePolicy = {}
    if (source !== null) {
      try {
        filePolicy = parsePolicyToml(source)
      } catch {
        // A malformed policy must not widen anything: fail closed to the
        // safe defaults and let the deny lists still apply.
        filePolicy = {}
      }
    }
    return mergeWorkspacePolicy(
      { denyGlobs: [...DEFAULT_WORKSPACE_DENY_GLOBS] },
      filePolicy,
      workspace.readonly ? { readonly: true } : undefined
    )
  }

  list(): readonly WorkspaceRecord[] {
    return [...this.workspaces]
  }

  async resolve(
    workspaceSelector: string,
    rel: string,
    mode: GuardMode,
    extra: GuardResolveExtra = {}
  ): Promise<GuardResult> {
    const workspace = selectWorkspace(this.workspaces, workspaceSelector)
    if (!workspace) {
      return {
        ok: false,
        code: 'E_UNKNOWN_WORKSPACE',
        detail: 'No registered workspace matches "' + workspaceSelector + '"',
      }
    }
    const policy = await this.policyFor(workspace)
    const workspaceRoot = await this.realRoot(workspace.path)
    const cleaned = normalizeRelPath(String(rel || ''))
    const segments = splitSegments(cleaned)
    // M16: Windows reserved names / alternate data streams fail closed.
    const platformRule = checkPlatformSegments(segments, this.corePlatform)
    if (!platformRule.ok) {
      return { ok: false, code: 'E_PLATFORM', detail: platformRule.reason ?? 'platform rule' }
    }
    if (mode === 'write') {
      const check = checkWritePath(cleaned, {
        denyGlobs: [...DEFAULT_WORKSPACE_DENY_GLOBS, ...(policy.denyGlobs ?? [])],
      })
      if (!check.ok) {
        return {
          ok: false,
          code: 'E_POLICY',
          detail: check.reason ?? 'denied by workspace policy',
        }
      }
      if (policy.readonly) {
        return {
          ok: false,
          code: 'E_POLICY',
          detail: 'workspace "' + workspace.name + '" is readonly',
        }
      }
      if (
        typeof policy.maxFileBytes === 'number' &&
        (extra.contentBytes ?? 0) > policy.maxFileBytes
      ) {
        return {
          ok: false,
          code: 'E_POLICY',
          detail:
            'write of ' +
            String(extra.contentBytes ?? 0) +
            ' bytes exceeds the workspace max_file_size (' +
            String(policy.maxFileBytes) +
            ')',
        }
      }
    } else {
      const check = checkRelativePath(cleaned)
      if (!check.ok) {
        return { ok: false, code: 'E_PATH', detail: check.reason ?? 'denied by policy' }
      }
    }
    const joined = path.resolve(workspaceRoot, cleaned)
    if (!isInside(workspaceRoot, joined, { caseFold: this.caseFold })) {
      return { ok: false, code: 'E_PATH', detail: 'path leaves the workspace boundary' }
    }
    // M16: realpath the deepest existing ancestor — a symlink that jumps
    // outside the workspace is rejected (SEC-05); on writes a symlink leaf
    // is rejected outright.
    const tail: string[] = []
    let probe = joined
    for (;;) {
      try {
        probe = await fs.realpath(probe)
        break
      } catch (err: unknown) {
        const code = getErrnoCode(err)
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
          return { ok: false, code: 'E_PATH', detail: 'workspace path cannot be resolved' }
        }
        const last = path.basename(probe)
        const parent = path.dirname(probe)
        if (parent === probe) {
          return { ok: false, code: 'E_PATH', detail: 'workspace path cannot be resolved' }
        }
        tail.unshift(last)
        probe = parent
      }
    }
    if (!isInside(workspaceRoot, probe, { caseFold: this.caseFold })) {
      return { ok: false, code: 'E_SYMLINK', detail: 'symlink escape outside the workspace' }
    }
    const abs = tail.length > 0 ? path.join(probe, ...tail) : probe
    if (mode === 'write') {
      // SEC: the checks above only saw the REQUESTED path. A symlinked
      // ancestor aliases it somewhere else entirely (g -> .git makes
      // `g/config` look harmless while the write lands on `.git/config`),
      // so the RESOLVED location is re-checked against the same policy
      // before the write is accepted.
      const resolvedRel = normalizeRelPath(path.relative(workspaceRoot, abs))
      if (resolvedRel !== cleaned) {
        const resolvedPlatform = checkPlatformSegments(
          splitSegments(resolvedRel),
          this.corePlatform
        )
        if (!resolvedPlatform.ok) {
          return {
            ok: false,
            code: 'E_PLATFORM',
            detail: resolvedPlatform.reason ?? 'platform rule',
          }
        }
        const resolvedCheck = checkWritePath(resolvedRel, {
          denyGlobs: [...DEFAULT_WORKSPACE_DENY_GLOBS, ...(policy.denyGlobs ?? [])],
        })
        if (!resolvedCheck.ok) {
          return {
            ok: false,
            code: 'E_POLICY',
            detail: resolvedCheck.reason ?? 'denied by workspace policy',
          }
        }
      }
      // Defense in depth: a write through a symlinked ancestor is refused
      // outright (the confirmation must describe the real target).
      const aliased = await this.firstSymlinkAncestor(workspaceRoot, cleaned)
      if (aliased !== null) {
        return {
          ok: false,
          code: 'E_SYMLINK',
          detail: 'symlinked ancestor write is refused: ' + aliased,
        }
      }
      try {
        const st = await fs.lstat(abs)
        if (st.isSymbolicLink()) {
          return { ok: false, code: 'E_SYMLINK', detail: 'symlink leaf write is refused' }
        }
      } catch {
        // Leaf does not exist yet: the writer will create it.
      }
    }
    return { ok: true, abs, workspace, policy }
  }

  /**
   * The first ancestor segment of `rel` (below the workspace root) that is a
   * symlink, or null when none exists. Stops at the first missing segment:
   * deeper paths do not exist yet.
   */
  private async firstSymlinkAncestor(root: string, rel: string): Promise<string | null> {
    const segments = splitSegments(rel)
    let current = root
    for (let i = 0; i < segments.length - 1; i++) {
      current = path.join(current, segments[i] as string)
      try {
        if ((await fs.lstat(current)).isSymbolicLink()) {
          return segments.slice(0, i + 1).join('/')
        }
      } catch {
        return null
      }
    }
    return null
  }
}

/**
 * Read the workspace policy file (`.vexel/policy.toml`). Missing file →
 * null (safe defaults). Unreadable/unexpected shapes also answer null so
 * a broken policy file can never widen access.
 */
async function defaultPolicyReader(workspacePath: string): Promise<string | null> {
  try {
    return await fs.readFile(path.join(workspacePath, '.vexel', 'policy.toml'), 'utf8')
  } catch {
    return null
  }
}
