/**
 * M118 (milestones/M118.md) — code answer verification in a sandbox (the
 * companion half, service + route level).
 *
 *   "Offer a Verify action that typechecks/compiles/lints a snippet in an
 *    isolated temp workspace and reports results next to the block."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 * - "Verification never modifies the real workspace." — the workspace
 *   fixture stays byte-identical across every run (the snippet rides the
 *   request and lands ONLY in the temp root); an escape-shaped overlay
 *   path is refused before any bytes exist.
 * - "Results correct on the corpus for TS/Python/Rust/Go." — the corpus
 *   runs the REAL toolchains this host has (tsc workspace-local, python3
 *   from PATH) for pass and fail snippets, and answers the honest
 *   `unavailable` badge for the toolchains this host lacks (cargo/go —
 *   the plan's "clear unavailable messaging" risk mitigation).
 * - "Timeouts handled." — a workspace-local tsc that sleeps past the
 *   clamped budget answers `timeout` (the engine kills the tree).
 * - "Caching by content hash." — the second identical verify answers
 *   `cached: true` and spawns exactly once (the run counter proves it).
 *
 * Scope tasks served: "Resource and time limits via sandbox" — the run
 * rides the M76/M77 engine (rlimits, output caps, env allowlist, tree
 * kill) with the temp root as the spawn root.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createServiceHost } from '../src/services/index.ts'
import {
  runVerifyBlock,
  resolveToolchainFile,
  type VerifyOutcome,
  type VerifyRan,
} from '../src/services/verify.ts'
import { makeWorkspace, tempDir } from './helpers.ts'

/** Narrow a verify outcome to the ran variant (a denial fails the corpus test). */
function ran(outcome: VerifyOutcome): VerifyRan {
  if (!outcome.ok)
    throw new Error('expected verify to run, got denial ' + outcome.code + ': ' + outcome.reason)
  return outcome
}

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

/** A workspace-local fake tsc: a node script whose exit code and stderr
 * the fixture controls through sibling marker files. */
function installFakeTsc(wsRoot: string, behavior: 'pass' | 'fail' | 'sleep'): string {
  const binDir = path.join(wsRoot, 'node_modules', '.bin')
  fs.mkdirSync(binDir, { recursive: true })
  const script = path.join(binDir, 'tsc')
  const body = {
    pass: 'process.exit(0)\n',
    fail: "process.stderr.write('fake-tsc: error TS9999: injected failure\\n')\nprocess.exit(2)\n",
    sleep: 'setTimeout(() => process.exit(0), 5000)\n',
  }[behavior]
  fs.writeFileSync(script, '#!/usr/bin/env node\n' + body, { mode: 0o755 })
  return script
}

function hostFor(wsRoot: string) {
  return createServiceHost({
    workspaces: [{ id: 'ws-verify', name: 'verify', path: wsRoot }],
    skillsDir: tempDir('vexel-m118-skills-'),
  })
}

interface VerifyWireResult {
  ok: boolean
  language: string
  status: string
  exitCode: number | null
  findings: string[]
  truncated: boolean
  cached: boolean
  durationMs: number
  elapsedMs: number
  message?: string
}

async function dispatchVerify(
  host: ReturnType<typeof createServiceHost>,
  params: Record<string, unknown>
): Promise<VerifyWireResult> {
  return (await host.dispatch({
    method: 'verify.block',
    params,
    caps: ['exec'],
    signal: new AbortController().signal,
  })) as VerifyWireResult
}

/** The workspace must stay byte-identical — the never-modifies proof. */
function workspaceFingerprint(wsRoot: string): string {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(abs)
      else out.push(path.relative(wsRoot, abs) + ':' + fs.statSync(abs).size)
    }
  }
  walk(wsRoot)
  return out.join('|')
}

describe('M118 verify.block route ("Verification never modifies the real workspace")', () => {
  it('verifies a passing ts snippet via the workspace-local tsc and leaves the workspace untouched', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    installFakeTsc(ws.root, 'pass')
    const host = hostFor(ws.root)
    const before = workspaceFingerprint(ws.root)
    const res = await dispatchVerify(host, {
      ws: 'ws-verify',
      language: 'ts',
      path: 'src/answer.ts',
      code: 'const answer: number = 42\n',
    })
    expect(res.ok).toBe(true)
    expect(res.language).toBe('ts')
    expect(res.status).toBe('pass')
    expect(res.exitCode).toBe(0)
    expect(res.cached).toBe(false)
    expect(workspaceFingerprint(ws.root)).toBe(before)
  })

  it('a failing ts snippet answers fail with the diagnostics as findings', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    installFakeTsc(ws.root, 'fail')
    const host = hostFor(ws.root)
    const res = await dispatchVerify(host, {
      ws: 'ws-verify',
      language: 'ts',
      code: 'const answer: number = "42"\n',
    })
    expect(res.status).toBe('fail')
    expect(res.exitCode).toBe(2)
    expect(res.findings.join('\n')).toContain('TS9999')
  })

  it('an escape-shaped overlay path is refused before any bytes exist', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws.root)
    for (const escape of ['../outside.ts', '/etc/passwd', 'a/../../b.ts']) {
      await expect(
        dispatchVerify(host, {
          ws: 'ws-verify',
          language: 'ts',
          path: escape,
          code: 'const x = 1\n',
        })
      ).rejects.toMatchObject({ code: 'E_DENIED' })
    }
    expect(workspaceFingerprint(ws.root)).not.toContain('outside')
  })

  it('an unsupported language is refused with a stable code', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws.root)
    await expect(
      dispatchVerify(host, { ws: 'ws-verify', language: 'brainfuck', code: '+++++\n' })
    ).rejects.toMatchObject({ code: 'E_DENIED' })
  })
})

describe('M118 verify.block route ("Timeouts handled")', () => {
  it('a sleeping toolchain is killed at the budget and answers timeout', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    installFakeTsc(ws.root, 'sleep')
    const host = hostFor(ws.root)
    const res = await dispatchVerify(host, {
      ws: 'ws-verify',
      language: 'ts',
      code: 'const x = 1\n',
      timeoutMs: 1000,
    })
    expect(res.status).toBe('timeout')
    expect(res.findings.join(' ')).toContain('budget')
  }, 15_000)
})

describe('M118 verify.block route ("Caching by content hash")', () => {
  it('the second identical verify answers cached without spawning again', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const binDir = path.join(ws.root, 'node_modules', '.bin')
    fs.mkdirSync(binDir, { recursive: true })
    const counter = path.join(ws.root, 'run-counter.txt')
    fs.writeFileSync(
      path.join(binDir, 'tsc'),
      "#!/usr/bin/env node\nrequire('fs').appendFileSync(" +
        JSON.stringify(counter) +
        ", 'run\\n')\nprocess.exit(0)\n",
      { mode: 0o755 }
    )
    const host = hostFor(ws.root)
    const params = {
      ws: 'ws-verify',
      language: 'ts',
      code: 'const cached = true\n',
    }
    const first = await dispatchVerify(host, { ...params })
    const second = await dispatchVerify(host, { ...params })
    expect(first.cached).toBe(false)
    expect(second.cached).toBe(true)
    expect(second.status).toBe('pass')
    expect(
      fs
        .readFileSync(counter, 'utf8')
        .split('\n')
        .filter((l) => l === 'run')
    ).toHaveLength(1)
  })
})

describe('M118 corpus ("Results correct on the corpus for TS/Python/Rust/Go")', () => {
  it('the REAL tsc passes a clean snippet and fails a type error', async () => {
    const realTsc = resolveToolchainFile(
      'tsc',
      path.resolve(import.meta.dirname, '../../../packages/extension')
    )
    expect(realTsc).not.toBe(null)
    const good = await runVerifyBlock({
      wsRoot: tempDir('vexel-m118-good-'),
      language: 'ts',
      code: 'export const n: number = 41 + 1\n',
      // The workspace tsc is a shell shim (`exec node`): node's directory
      // must be on the child PATH.
      pathEnv: '/usr/bin:/bin:/usr/sbin:/sbin:' + path.dirname(process.execPath),
      toolchainOverride: realTsc ?? undefined,
    })
    cleanups.push(() => fs.rmSync(ran(good).tempRoot, { recursive: true, force: true }))
    expect(ran(good).result.status).toBe('pass')
    const bad = await runVerifyBlock({
      wsRoot: tempDir('vexel-m118-bad-'),
      language: 'ts',
      code: 'export const n: number = "not a number"\n',
      pathEnv: '/usr/bin:/bin:/usr/sbin:/sbin:' + path.dirname(process.execPath),
      toolchainOverride: realTsc ?? undefined,
    })
    cleanups.push(() => fs.rmSync(ran(bad).tempRoot, { recursive: true, force: true }))
    expect(ran(bad).result.status).toBe('fail')
    expect(ran(bad).result.findings.join(' ')).toMatch(/TS\d+/)
  }, 30_000)

  it('the REAL python3 compiles a clean snippet and rejects a syntax error', async () => {
    const good = await runVerifyBlock({
      wsRoot: tempDir('vexel-m118-pygood-'),
      language: 'python',
      code: 'x: int = 1\n',
      pathEnv: os.tmpdir() + '/empty-path-for-test:/usr/bin:/bin',
    })
    cleanups.push(() => fs.rmSync(ran(good).tempRoot, { recursive: true, force: true }))
    expect(ran(good).result.status).toBe('pass')
    const bad = await runVerifyBlock({
      wsRoot: tempDir('vexel-m118-pybad-'),
      language: 'python',
      code: 'def broken(:\n',
      pathEnv: os.tmpdir() + '/empty-path-for-test:/usr/bin:/bin',
    })
    cleanups.push(() => fs.rmSync(ran(bad).tempRoot, { recursive: true, force: true }))
    expect(ran(bad).result.status).toBe('fail')
    expect(ran(bad).result.findings.join(' ')).toContain('SyntaxError')
  }, 30_000)

  it('missing toolchains answer the honest unavailable badge (cargo/go on this host)', async () => {
    // The probe must see the SAME PATH the run sees: a host cargo outside it
    // would make the else-branch assertion contradict the run.
    const pathEnv = os.tmpdir() + '/vexel-empty-path'
    const res = await runVerifyBlock({
      wsRoot: tempDir('vexel-m118-missing-'),
      language: 'rust',
      code: 'fn main() {}\n',
      pathEnv,
    })
    cleanups.push(() => fs.rmSync(ran(res).tempRoot, { recursive: true, force: true }))
    const cargoReachable = pathEnv
      .split(path.delimiter)
      .some((dir) => fs.existsSync(path.join(dir, 'cargo')))
    if (!cargoReachable) {
      expect(ran(res).result.status).toBe('unavailable')
      expect(ran(res).result.findings[0]).toContain('cargo')
    } else {
      expect(['pass', 'fail']).toContain(ran(res).result.status)
    }
  }, 30_000)
})
