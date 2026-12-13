/**
 * M84 — the companion git workflow wire surface (git.branch, git.commit;
 * the pure half lives in core/git-workflow.ts, the hardened runner in
 * bridge/git-runner.ts).
 *
 * milestones/M84.md scope, quoted verbatim:
 *   - "Safe git commands via the hardened runner (no hooks bypass
 *     without consent)."
 *   - "Branch naming from task/summary; protected branch warnings."
 *   - "Stage by hunk; commit with signing passthrough."
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "No destructive git command without confirmation." — the commit
 *     demands `confirm: true`; no destructive argv ever dispatches; the
 *     companion exposes NO push method at all (M84: "Push never
 *     automatic").
 *   - "Hooks run as the user configured (visible output)." — a real
 *     pre-commit hook writes a marker file and its output lands in the
 *     wire answer verbatim.
 *
 * Every fixture is a real temp git repo (the shared helpers discipline);
 * signing passthrough is honored by NEVER overriding the user's
 * commit.gpgsign — the fixtures pin it to false only because CI hosts
 * have no signing key.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { createServiceHost } from '../src/services/index.ts'
import { makeGitWorkspace, tempDir } from './helpers.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function wireHost(root: string) {
  const host = createServiceHost({
    workspaces: [{ id: 'ws-gitwf', name: 'gitwf', path: root }],
  })
  return (
    method: string,
    params?: unknown,
    caps: string[] = ['git', 'fs.read', 'fs.write']
  ): Promise<unknown> =>
    host.dispatch({ method, params: params ?? {}, caps, signal: new AbortController().signal })
}

function git(root: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: root, stdio: 'ignore' })
}

function stageFile(root: string, text: string): void {
  fs.writeFileSync(path.join(root, 'staged.txt'), text)
  git(root, 'add', 'staged.txt')
}

describe('git.branch (M84)', () => {
  it('creates a branch named from the task summary', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    const call = wireHost(root)
    const res = (await call('git.branch', { task: 'Fix the palette regression' })) as {
      ok: boolean
      branch: string
      created: boolean
    }
    expect(res).toMatchObject({ ok: true, branch: 'fix-the-palette-regression', created: true })
    const current = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim()
    expect(current).toBe('fix-the-palette-regression')
  })

  it('honors an explicit start point and an explicit name', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    const call = wireHost(root)
    const res = (await call('git.branch', { name: 'side-line', start: head })) as {
      ok: boolean
      branch: string
    }
    expect(res).toMatchObject({ ok: true, branch: 'side-line' })
  })

  it('refuses a protected branch with the specific reason (M84 warning)', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    const call = wireHost(root)
    const before = execFileSync('git', ['branch', '--list'], { cwd: root, encoding: 'utf8' })
    const res = (await call('git.branch', { name: 'main' })) as {
      ok: boolean
      protectedBranch?: boolean
      reason?: string
    }
    expect(res.ok).toBe(false)
    expect(res.protectedBranch).toBe(true)
    expect(res.reason).toContain('protected')
    const after = execFileSync('git', ['branch', '--list'], { cwd: root, encoding: 'utf8' })
    expect(after).toBe(before)
  })

  it('refuses a duplicate branch honestly', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    git(root, 'checkout', '-q', '-b', 'existing-branch')
    git(root, 'checkout', '-q', '-')
    const call = wireHost(root)
    const res = (await call('git.branch', { task: 'existing branch' })) as {
      ok: boolean
      reason?: string
    }
    expect(res.ok).toBe(false)
    expect(res.reason).toContain('exists')
  })

  it('refuses a destructive guard trip (adversarial start point)', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    const call = wireHost(root)
    // A start point shaped like a flag would make the final argv
    // `checkout -b ok-name --force` — the guard refuses before git runs.
    const res = (await call('git.branch', { name: 'ok-name', start: '--force' })) as {
      ok: boolean
      reason?: string
    }
    expect(res.ok).toBe(false)
    expect(res.reason).toContain('destructive')
    const branches = execFileSync('git', ['branch', '--list'], { cwd: root, encoding: 'utf8' })
    expect(branches).not.toContain('ok-name')
  })
})

describe('git.commit (M84)', () => {
  function installHook(root: string, script: string): void {
    fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true })
    fs.writeFileSync(path.join(root, '.git', 'hooks', 'pre-commit'), script, { mode: 0o755 })
  }

  it('commits the staged index and reports the sha and branch', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    git(root, 'config', 'commit.gpgsign', 'false')
    stageFile(root, 'answer = 42\n')
    const call = wireHost(root)
    const res = (await call('git.commit', {
      message: 'feat(core): stage the answer',
      confirm: true,
    })) as {
      ok: boolean
      sha?: string
      branch?: string
    }
    expect(res.ok).toBe(true)
    expect(res.sha).toMatch(/^[0-9a-f]{40}$/)
    const log = execFileSync('git', ['log', '--oneline'], { cwd: root, encoding: 'utf8' })
    expect(log).toContain('feat(core): stage the answer')
  })

  it('RUNS the user pre-commit hook and surfaces its output (M84 acceptance)', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    git(root, 'config', 'commit.gpgsign', 'false')
    stageFile(root, 'hooked\n')
    installHook(root, '#!/bin/sh\necho HOOK-VISIBLE >&2\ntouch hook-ran.txt\nexit 0\n')
    const call = wireHost(root)
    const res = (await call('git.commit', { message: 'feat: hooked', confirm: true })) as {
      ok: boolean
      hookOutput?: string
    }
    expect(res.ok).toBe(true)
    expect(fs.existsSync(path.join(root, 'hook-ran.txt'))).toBe(true)
    expect(res.hookOutput).toContain('HOOK-VISIBLE')
  })

  it('reports a failing hook without throwing and commits nothing', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    git(root, 'config', 'commit.gpgsign', 'false')
    stageFile(root, 'blocked\n')
    installHook(root, '#!/bin/sh\necho NOPE >&2\nexit 1\n')
    const call = wireHost(root)
    const res = (await call('git.commit', { message: 'feat: blocked', confirm: true })) as {
      ok: boolean
      hookOutput?: string
      reason?: string
    }
    expect(res.ok).toBe(false)
    expect(res.hookOutput).toContain('NOPE')
    const staged = execFileSync('git', ['diff', '--cached', '--name-only'], {
      cwd: root,
      encoding: 'utf8',
    })
    expect(staged).toContain('staged.txt')
  })

  it('refuses without confirm (the destructive-confirmation rule)', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    stageFile(root, 'no-confirm\n')
    const call = wireHost(root)
    await expect(call('git.commit', { message: 'feat: no confirm' })).rejects.toMatchObject({
      code: 'E_INVALID',
      message: expect.stringContaining('confirm'),
    })
  })

  it('refuses a plan-rejected message (option-shaped, empty)', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    stageFile(root, 'x\n')
    const call = wireHost(root)
    await expect(call('git.commit', { message: '--amend', confirm: true })).rejects.toMatchObject({
      code: 'E_INVALID',
    })
    await expect(call('git.commit', { message: '   ', confirm: true })).rejects.toMatchObject({
      code: 'E_INVALID',
    })
  })
})

describe('push never exists (M84: "Push never automatic")', () => {
  it('answers unknown method for git.push', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    const call = wireHost(root)
    await expect(call('git.push', { ws: 'gitwf' })).rejects.toMatchObject({
      code: 'E_INVALID',
    })
  })

  it('renders the copy command through the core plan instead', async () => {
    const { planPushCommand } = await import('@vexel/core')
    const plan = planPushCommand('fix-the-bug')
    expect(plan.ok ? plan.command : '').toBe('git push -u origin fix-the-bug')
  })
})

describe('audit + grant integration (M84)', () => {
  it('audits git.branch and git.commit on the mounted audit store', async () => {
    const { root, record } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    git(root, 'config', 'commit.gpgsign', 'false')
    stageFile(root, 'audited\n')
    const events: Array<{ action: string | undefined; target: string | null | undefined }> = []
    const host = createServiceHost({
      workspaces: [record],
      audit: {
        append: async (entry) => {
          events.push({ action: entry.action, target: entry.target ?? '' })
          return {
            seq: events.length,
            ts: new Date().toISOString(),
            actor: entry.actor,
            capability: entry.capability,
            action: entry.action ?? '',
            target: entry.target ?? '',
            outcome: entry.outcome,
            durationMs: entry.durationMs,
            hash: '0'.repeat(64),
            prev: '0'.repeat(64),
          }
        },
        tail: async () => ({ entries: [], total: 0 }),
        exportJsonl: async () => '',
        verifyChain: async () => ({ ok: true }),
        retention: () => ({ maxEntries: undefined, maxAgeDays: undefined }),
        setRetention: async () => undefined,
        size: () => 0,
        corrupt: false,
      },
    })
    const call = (method: string, params?: unknown): Promise<unknown> =>
      host.dispatch({
        method,
        params: params ?? {},
        caps: ['git'],
        signal: new AbortController().signal,
      })
    await call('git.branch', { task: 'audited branch' })
    await call('git.commit', { message: 'feat: audited', confirm: true })
    const actions = events.map((e) => e.action)
    expect(actions).toContain('git.branch')
    expect(actions).toContain('git.commit')
  })
})

describe('workspace guard (M84 rides the M16 confinement)', () => {
  it('refuses an unregistered workspace', async () => {
    const { root } = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    const other = tempDir('vexel-companion-notregistered-')
    cleanups.push(() => fs.rmSync(other, { recursive: true, force: true }))
    const call = wireHost(root)
    await expect(call('git.branch', { ws: 'not-registered', task: 'x' })).rejects.toMatchObject({
      code: 'E_DENIED',
    })
    void other
  })
})
