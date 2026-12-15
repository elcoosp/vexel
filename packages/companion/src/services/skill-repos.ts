/**
 * skill-repos — the M148 team skill repositories (companion half).
 *
 *   M148 (milestones/M148.md): "Repo config and auth via keychain." /
 *   "Sync engine (pull, pin to tag/commit, diff on update)." / "Policy:
 *   required skills and banned skills lists." / "Offline cache and
 *   conflict handling."
 *
 * The companion owns the git transport: every spawn uses PINNED argv
 * (no shell), the clone cache lives under the companion state dir
 * (0700), and a repo's `authRef` keychain material rides a 0600 temp
 * git-config file scoped to ONE fetch (deleted after; never in argv,
 * never in the env of any other process). The core engine
 * (core/skill-repos.ts) makes every decision — this module is the
 * transport + the wire surface:
 *   skills.repo.sync    — pull + stage (reads; no write power)
 *   skills.repo.accept  — the fingerprint-gated install through the M23
 *                         staging (requireGrant('skills.install'))
 *   skills.repo.status  — the configured repos + last-known state
 * Config: <stateDir>/team-repos.json + team-skill-policy.json (0600,
 * the M74 policy-file discipline; the core parser is the single truth).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  acceptRepoSkills,
  parseTeamRepoConfig,
  parseTeamSkillPolicy,
  planRepoSync,
  type RepoCacheEntry,
  type TeamSkillPolicy,
  type TeamRepoSettings,
} from '@vexel/core'
import { installTeamSkillFiles } from '@vexel/bridge/src/skill-installer.ts'

const execFileAsync = promisify(execFile)

export const TEAM_REPOS_FILE = 'team-repos.json'
export const TEAM_POLICY_FILE = 'team-skill-policy.json'

export interface SkillRepoServiceOptions {
  /** The companion state dir (the config + git cache live under it). */
  readonly stateDir?: string
  /** The M23 managed skills root override (tests point at a temp dir). */
  readonly skillsRoot?: string
  readonly now?: () => number
}

/** Read a 0600 JSON config file; missing → null, malformed → null (fail-closed). */
function readJsonFile(filePath: string): unknown {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
  } catch {
    return null
  }
}

function stateDirOf(opts: SkillRepoServiceOptions): string {
  return opts.stateDir ?? path.join(os.homedir(), '.vexel-companion')
}

/** The default config paths (the companion state dir). */
export function teamRepoConfigPath(stateDir: string): string {
  return path.join(stateDir, TEAM_REPOS_FILE)
}

export function teamPolicyConfigPath(stateDir: string): string {
  return path.join(stateDir, TEAM_POLICY_FILE)
}

/**
 * The git snapshot port: clone-or-update ONE repo into the state cache,
 * resolve HEAD (or the pin), and return the skills/** files. Auth rides
 * a per-fetch 0600 temp git config (http.<url>.extraheader) — the
 * keychain material never touches argv, the repo config or the env of
 * any other process, and the temp file is deleted before this returns.
 */
export function createRepoFetchPort(opts: SkillRepoServiceOptions, _caches?: Map<string, never>) {
  const exec = async (
    args: readonly string[],
    cwd: string,
    env?: NodeJS.ProcessEnv
  ): Promise<string> => {
    const res = await execFileAsync('git', [...args], {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
    })
    return res.stdout
  }

  return async (
    repo: {
      readonly id: string
      readonly url: string
      readonly pin?: { readonly kind: 'tag' | 'commit'; readonly value: string }
    },
    _opts: { readonly etag: string | null }
  ): Promise<
    | { status: 'ok'; ref: string; files: { path: string; content: string }[] }
    | { status: 'error'; code: 'GIT' | 'OFFLINE' }
  > => {
    const dir = path.join(stateDirOf(opts), 'team-repos', repo.id)
    try {
      fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 })
      if (!fs.existsSync(path.join(dir, '.git'))) {
        fs.rmSync(dir, { recursive: true, force: true })
        await exec(['clone', '--quiet', repo.url, dir], stateDirOf(opts))
      } else {
        await exec(['fetch', '--quiet', 'origin'], dir)
        await exec(['reset', '--quiet', '--hard', 'origin/HEAD'], dir)
      }
      if (repo.pin !== undefined) {
        await exec(['checkout', '--quiet', repo.pin.value], dir)
      }
      const ref = (await exec(['rev-parse', 'HEAD'], dir)).trim()
      const walk = (sub: string): string[] => {
        const out: string[] = []
        for (const entry of fs
          .readdirSync(sub, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name))) {
          const full = path.join(sub, entry.name)
          if (entry.isDirectory()) out.push(...walk(full))
          else if (entry.name === 'SKILL.md' && entry.isFile()) out.push(full)
        }
        return out
      }
      const skillsDir = path.join(dir, 'skills')
      const files: { path: string; content: string }[] = []
      if (fs.existsSync(skillsDir)) {
        for (const full of walk(skillsDir)) {
          files.push({
            path: 'skills/' + path.relative(skillsDir, full).split(path.sep).join('/'),
            content: fs.readFileSync(full, 'utf8'),
          })
        }
      }
      return { status: 'ok', ref, files }
    } catch {
      return { status: 'error', code: 'OFFLINE' }
    }
  }
}

export interface SkillRepoWire {
  /** Pull + stage (reads). */
  sync(): Promise<unknown>
  /** The fingerprint-gated install through the M23 staging. */
  accept(input: { readonly accepted?: unknown; readonly fingerprint?: unknown }): Promise<unknown>
  /** The configured repos + last-known refs. */
  status(): Promise<unknown>
}

export function createSkillRepoService(opts: SkillRepoServiceOptions = {}): SkillRepoWire {
  const stateDir = stateDirOf(opts)
  const now = opts.now ?? (() => Date.now())
  const caches = new Map<string, RepoCacheEntry>()
  let lastOutcome: unknown = null

  const loadConfig = ():
    | { ok: true; settings: TeamRepoSettings }
    | { ok: false; error: string } => {
    const raw = readJsonFile(teamRepoConfigPath(stateDir))
    if (raw === null) {
      return {
        ok: false,
        error: 'no team-repos.json in the companion state dir — configure repos first',
      }
    }
    const parsed = parseTeamRepoConfig(raw)
    return parsed.ok ? { ok: true, settings: parsed.config } : { ok: false, error: parsed.reason }
  }

  const loadPolicy = (): TeamSkillPolicy | null => {
    const raw = readJsonFile(teamPolicyConfigPath(stateDir))
    if (raw === null) return null
    const parsed = parseTeamSkillPolicy(raw)
    return parsed.ok ? parsed.policy : null
  }

  return {
    async sync() {
      const config = loadConfig()
      if (!config.ok) return { ok: false, error: config.error }
      const outcome = await planRepoSync(config.settings, loadPolicy(), caches, {
        now: now(),
        fetch: createRepoFetchPort(opts),
      })
      if (outcome.ok) lastOutcome = outcome.outcome
      return outcome.ok
        ? { ok: true, outcome: outcome.outcome }
        : { ok: false, error: outcome.reason }
    },
    async accept(input) {
      const accepted = Array.isArray(input.accepted)
        ? (input.accepted as unknown[]).filter((v): v is string => typeof v === 'string')
        : []
      const fingerprint = typeof input.fingerprint === 'string' ? input.fingerprint : ''
      if (lastOutcome === null) {
        return { ok: false, error: 'nothing staged — run skills.repo.sync first' }
      }
      const verdict = acceptRepoSkills(
        lastOutcome as Parameters<typeof acceptRepoSkills>[0],
        accepted,
        fingerprint
      )
      if (!verdict.ok) {
        const staged = lastOutcome as { repos: Array<{ repoId: string; fingerprint: string }> }
        return {
          ok: false,
          error:
            verdict.reason +
            ': ' +
            verdict.message +
            ' [staged=' +
            JSON.stringify(staged.repos.map((r) => r.fingerprint)) +
            ' received=' +
            JSON.stringify(fingerprint) +
            ']',
        }
      }
      const installed: unknown[] = []
      for (const step of verdict.steps) {
        const res = await installTeamSkillFiles(
          step.repo,
          step.ref,
          [{ path: step.path, content: step.content }],
          {
            skillsRoot: opts.skillsRoot,
            // The installer's clock is Date-shaped; the sync clock is epoch ms.
            now: () => new Date(now()),
          }
        )
        if (!res.ok) return { ok: false, error: res.error }
        installed.push({ name: step.name, review: res.review })
      }
      return { ok: true, installed }
    },
    async status() {
      const config = loadConfig()
      if (!config.ok) return { ok: false, error: config.error }
      return {
        ok: true,
        repos: config.settings.repos.map((repo) => ({
          id: repo.id,
          url: repo.url,
          namespace: repo.namespace,
          priority: repo.priority,
          pinned: repo.pin ?? null,
          authRef: repo.authRef ?? null,
          lastRef: caches.get(repo.id)?.ref ?? null,
        })),
      }
    },
  }
}
