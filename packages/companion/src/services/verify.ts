/**
 * services/verify — the M118 sandboxed code verification executor.
 *
 *   M118 (milestones/M118.md): "Offer a Verify action that
 *   typechecks/compiles/lints a snippet in an isolated temp workspace
 *   and reports results next to the block."
 *
 * The ONE core planner per run (the same discipline as the M117
 * grounding port): `planVerifyRun` decides, this service materializes
 * and the M76/M77 engine spawns. The materialization is the security
 * story of "Verification never modifies the real workspace":
 *
 *   - the snippet and the recipe scaffolding land ONLY inside a fresh
 *     `mkdtemp` root (never the workspace, never a caller-supplied
 *     path);
 *   - the temp root IS the engine's workspaceRoot, so a toolchain
 *     cannot see files the snippet did not bring (the inverse of
 *     commands.run, where the workspace is the spawn root);
 *   - resource and time limits ride the plan (rlimits profile, output
 *     caps, the env allowlist, the wall-clock tree kill);
 *   - the temp root is removed on every exit path.
 *
 * Toolchain resolution implements the plan's "using workspace tooling
 * versions where possible": workspace-local node_modules/.bin first
 * (tsc), then PATH — with the plan's "clear unavailable messaging"
 * answered as the honest `unavailable` badge when neither resolves.
 *
 * "Caching by content hash": a bounded TTL cache keyed by the core
 * cache key + the resolved toolchain identity (a result cached for one
 * tsc must not answer for another).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, delimiter, sep } from 'node:path'
import {
  describeToolchainUnavailable,
  planVerifyRun,
  summarizeVerifyRun,
  VERIFY_LANGUAGES,
  type SandboxProbe,
  type VerifyCachePort,
  type VerifyDenialCode,
  type VerifyEngineRun,
  type VerifyLanguage,
  type VerifyReport,
  type VerifyStatus,
  type VerifyToolchain,
} from '@vexel/core'
import { runCommandEngine } from '@vexel/bridge/src/command-engine.ts'

/** The cached-run TTL and capacity (the plan's stale-cache mitigation). */
const CACHE_TTL_MS = 10 * 60_000
const CACHE_CAPACITY = 64

/** One cached report with its insertion clock (the TTL read). */
interface CacheEntry {
  report: VerifyReport
  at: number
}

/**
 * Bounded FIFO cache with a TTL (Map insertion order = LRU-by-write).
 * Small, self-contained, injectable clock for the tests.
 */
class VerifyResultCache implements VerifyCachePort {
  private readonly entries = new Map<string, CacheEntry>()
  // Explicit fields (no parameter properties): the bench chain runs the
  // sources through node's strip-only TypeScript mode, which rejects the
  // constructor-property shorthand.
  private readonly ttlMs: number
  private readonly capacity: number
  private readonly now: () => number
  constructor(
    ttlMs: number = CACHE_TTL_MS,
    capacity: number = CACHE_CAPACITY,
    now: () => number = () => Date.now()
  ) {
    this.ttlMs = ttlMs
    this.capacity = capacity
    this.now = now
  }

  get(key: string): VerifyReport | null {
    const entry = this.entries.get(key)
    if (entry === undefined) return null
    if (this.now() - entry.at > this.ttlMs) {
      this.entries.delete(key)
      return null
    }
    return entry.report
  }

  set(key: string, report: VerifyReport): void {
    this.entries.set(key, { report, at: this.now() })
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next()
      if (oldest.done === true) break
      this.entries.delete(oldest.value)
    }
  }

  clear(): void {
    this.entries.clear()
  }
}

/** The process-wide verify cache (per companion; bounded, expiring). */
const VERIFY_RESULT_CACHE = new VerifyResultCache()

/** Test hook: drop every cached report (the cache must not leak runs). */
export function clearVerifyCache(): void {
  VERIFY_RESULT_CACHE.clear()
}

/**
 * Resolve one toolchain binary: workspace-local first (the plan's
 * "using workspace tooling versions where possible" — tsc rides the
 * workspace's own node_modules), then PATH. `pathEnv` overrides the
 * PATH scan (tests inject one); answers null when nothing resolves.
 */
export function resolveToolchainFile(
  toolchain: VerifyToolchain,
  wsRoot: string,
  pathEnv?: string
): string | null {
  const candidates: string[] = []
  if (toolchain === 'tsc') {
    const bin = process.platform === 'win32' ? 'tsc.cmd' : 'tsc'
    candidates.push(join(wsRoot, 'node_modules', '.bin', bin))
  }
  const pathValue = pathEnv ?? process.env['PATH'] ?? ''
  for (const dir of pathValue.split(delimiter)) {
    if (dir.trim() === '') continue
    const bin = process.platform === 'win32' ? toolchain + '.exe' : toolchain
    candidates.push(join(dir, bin))
  }
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    } catch {
      // Unreadable PATH entry — the next candidate decides.
    }
  }
  return null
}

/** A refused verify (the planner denial surfaced to the route). */
export interface VerifyDenied {
  ok: false
  code: VerifyDenialCode
  reason: string
}

/** A materialized (or cached/unavailable) verify run. */
export interface VerifyRan {
  ok: true
  result: VerifyReport
  /** The temp root that held the run ('' when nothing was materialized). */
  tempRoot: string
  /** The resolved toolchain file (null = the honest unavailable case). */
  toolchainFile: string | null
  cached: boolean
}

export type VerifyOutcome = VerifyDenied | VerifyRan

export interface VerifyBlockInput {
  wsRoot: string
  code: string
  /** Raw caller language (validated by the planner — E_LANGUAGE gate). */
  language?: string | null
  path?: string | null
  timeoutMs?: number
  /** PATH override for the toolchain scan (tests inject one). */
  pathEnv?: string
  /** Explicit toolchain file override (tests pin the real binary). */
  toolchainOverride?: string
  /** The M77 probe (rlimits/sandbox selection rides the engine). */
  probe?: SandboxProbe
  /** The explicit unsandboxed-run consent (the M77 ceremony). */
  consent?: boolean
  /** Engine env basis (tests inject a closed one). */
  processEnv?: Record<string, string | undefined>
  signal?: AbortSignal
}

/**
 * Verify one snippet in an isolated temp workspace. Never throws for
 * run outcomes — planner denials answer `ok: false` with the stable
 * code, spawn failures answer the `unavailable` badge (the engine's
 * Result contract), and the temp root is removed on every path.
 */
export async function runVerifyBlock(input: VerifyBlockInput): Promise<VerifyOutcome> {
  const languageRaw =
    typeof input.language === 'string' && input.language.trim() !== ''
      ? input.language.trim()
      : null
  const pathRaw =
    typeof input.path === 'string' && input.path.trim() !== '' ? input.path.trim() : null
  const planned = planVerifyRun({
    language: languageRaw,
    path: pathRaw,
    code: input.code,
    timeoutMs: input.timeoutMs,
  })
  if (!planned.ok) return { ok: false, code: planned.code, reason: planned.reason }
  const plan = planned

  const toolchainFile =
    input.toolchainOverride ??
    resolveToolchainFile(plan.recipe.toolchain, input.wsRoot, input.pathEnv)
  if (toolchainFile === null) {
    return {
      ok: true,
      tempRoot: '',
      toolchainFile: null,
      cached: false,
      result: {
        status: 'unavailable',
        language: plan.language,
        exitCode: null,
        findings: [describeToolchainUnavailable(plan.recipe.toolchain, plan.language)],
        truncated: false,
        durationMs: 0,
      },
    }
  }

  // The cache key names the toolchain identity too — a result cached
  // for one tsc must never answer for another.
  const cacheKey = plan.cacheKey + '@' + toolchainFile
  const cached = VERIFY_RESULT_CACHE.get(cacheKey)
  if (cached !== null) {
    return { ok: true, result: cached, tempRoot: '', toolchainFile, cached: true }
  }

  // Materialize the temp root: scaffold first, then the overlay — both
  // paths were validated by the planner; the resolve-prefix check is
  // the belt-and-braces before any byte lands.
  const tempRoot = mkdtempSync(join(tmpdir(), 'vexel-verify-'))
  try {
    const writes: Array<{ path: string; content: string }> = [
      ...plan.recipe.scaffoldFiles,
      { path: plan.recipe.overlayPath, content: input.code },
    ]
    for (const file of writes) {
      const abs = join(tempRoot, file.path)
      if (!abs.startsWith(tempRoot + sep)) {
        return {
          ok: false,
          code: 'E_PATH_ESCAPE',
          reason: 'Overlay path escapes the verify workspace',
        }
      }
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, file.content, 'utf8')
    }
    const enginePlan = {
      name: 'vexel-verify',
      argv: [toolchainFile, ...plan.recipe.argv.slice(1)],
      cwd: '',
      envKeys: plan.recipe.envKeys,
      timeoutMs: plan.timeoutMs,
      maxOutputBytes: plan.maxOutputBytes,
      target: 'command:verify',
      sandboxProfile: 'off' as const,
    }
    const baseEnv = input.processEnv ?? process.env
    const processEnv = input.pathEnv === undefined ? baseEnv : { ...baseEnv, PATH: input.pathEnv }
    const run: VerifyEngineRun = await runCommandEngine(enginePlan, {
      workspaceRoot: tempRoot,
      processEnv,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
      ...(input.probe !== undefined ? { sandboxProbe: input.probe } : {}),
      ...(input.consent !== undefined ? { consent: input.consent } : {}),
    })
    const result = summarizeVerifyRun(run, { language: plan.language })
    VERIFY_RESULT_CACHE.set(cacheKey, result)
    return { ok: true, result, tempRoot, toolchainFile, cached: false }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

/** The wire vocabulary of verify.block (mirrors core's VerifyReport). */
export interface VerifyWireResult {
  ok: boolean
  language: VerifyLanguage
  status: VerifyStatus
  exitCode: number | null
  findings: string[]
  truncated: boolean
  cached: boolean
  durationMs: number
  elapsedMs: number
  toolchain: VerifyToolchain | null
}

/** Shape a VerifyOutcome into the verify.block response body. */
export function toVerifyWireResult(outcome: VerifyRan, startedAt: number): VerifyWireResult {
  return {
    ok: true,
    language: outcome.result.language,
    status: outcome.result.status,
    exitCode: outcome.result.exitCode,
    findings: outcome.result.findings,
    truncated: outcome.result.truncated,
    cached: outcome.cached,
    durationMs: Math.round(outcome.result.durationMs),
    elapsedMs: Math.max(0, Date.now() - startedAt),
    toolchain: outcome.toolchainFile === null ? null : planToolchainOf(outcome.result.language),
  }
}

/** The toolchain a language's recipe runs (the response's honest echo). */
function planToolchainOf(language: VerifyLanguage): VerifyToolchain {
  if (language === 'python') return 'python3'
  if (language === 'rust') return 'cargo'
  if (language === 'go') return 'go'
  return 'tsc'
}

// Re-exported so the route module can narrow without a core import.
export { VERIFY_LANGUAGES }
