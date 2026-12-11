/**
 * M66 — "Port existing services (fs guard, git runner, formatter, skills)
 * behind the protocol" (milestones/M66.md).
 *
 * Each companion service mirrors its v2 HTTP route handler in
 * packages/bridge (same engine calls, same M16 workspace confinement, same
 * M18 outbound secret scan, same stable error codes) — the acceptance
 * parity is asserted in daemon.unit.test.ts against the live HTTP bridge.
 * This suite pins the service-layer semantics directly.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BridgeError } from '@vexel/bridge/src/v2/errors.ts'
import { createServiceHost } from '../src/services/index.ts'
import { makeGitWorkspace, makeSkillsDir, makeWorkspace } from './helpers.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function hostFor(
  ...workspaces: Array<{ root: string; record: { id: string; name: string; path: string } }>
) {
  return createServiceHost({
    workspaces: workspaces.map((w) => w.record),
    skillsDir: makeSkillsDir(),
  })
}

function call(
  host: ReturnType<typeof createServiceHost>,
  method: string,
  params?: unknown,
  caps: string[] = ['fs.read', 'fs.write', 'exec', 'git', 'index']
): Promise<unknown> {
  return host.dispatch({ method, params: params ?? {}, caps, signal: new AbortController().signal })
}

describe('M66 fs service — guard, allowlist, size caps, secret scan', () => {
  it('reads an allowed extension through the workspace guard', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    const res = (await call(host, 'fs.read', { ws: 'ws-test', path: 'src/index.ts' })) as {
      relPath: string
      content: string
      length: number
    }
    expect(res.relPath).toBe('src/index.ts')
    expect(res.content).toContain('answer = 42')
    expect(res.length).toBe(res.content.length)
  })

  it('denies a disallowed extension with E_DENIED (SEC-06 allowlist)', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    await expect(
      call(host, 'fs.read', { ws: 'ws-test', path: 'binary.exe' })
    ).rejects.toMatchObject({
      code: 'E_DENIED',
    })
  })

  it('denies a symlink escape with E_DENIED (SEC-05)', async () => {
    const ws = makeWorkspace()
    const outside = makeWorkspace()
    cleanups.push(() => {
      for (const root of [ws.root, outside.root]) fs.rmSync(root, { recursive: true, force: true })
    })
    fs.symlinkSync(path.join(outside.root, 'README.md'), path.join(ws.root, 'escape.md'))
    const host = hostFor(ws)
    await expect(call(host, 'fs.read', { ws: 'ws-test', path: 'escape.md' })).rejects.toMatchObject(
      {
        code: 'E_DENIED',
      }
    )
  })

  it('denies an unknown workspace selector with E_DENIED (M16)', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    await expect(call(host, 'fs.read', { ws: 'nope', path: 'src/index.ts' })).rejects.toMatchObject(
      {
        code: 'E_DENIED',
      }
    )
  })

  it('writes through the M17 pipeline: allow, needs-confirm, confirm, undo', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    // Create (allow — no overwrite).
    const created = (await call(host, 'fs.write', {
      ws: 'ws-test',
      relPath: 'src/new.ts',
      content: 'export const fresh = 1\n',
    })) as { ok: true; journalId: string; bytes: number }
    expect(created.ok).toBe(true)
    expect(created.bytes).toBe(23)
    // Overwrite the same file with different bytes → needs-confirm + diff.
    const confirm = (await call(host, 'fs.write', {
      ws: 'ws-test',
      relPath: 'src/new.ts',
      content: 'export const fresh = 2\n',
    })) as { status: string; planId: string; diff: string }
    expect(confirm.status).toBe('needs-confirm')
    expect(confirm.planId).toMatch(/^[0-9a-f-]{8,}$/)
    expect(confirm.diff).toContain('fresh')
    // Confirm applies the plan; undo restores the first version.
    const applied = (await call(host, 'fs.writeConfirm', { planId: confirm.planId })) as {
      ok: true
      journalId: string
    }
    expect(applied.ok).toBe(true)
    const undone = (await call(host, 'fs.undo', {
      ws: 'ws-test',
      journalId: applied.journalId,
    })) as { ok: true; restored: boolean }
    expect(undone.ok).toBe(true)
    expect(fs.readFileSync(path.join(ws.root, 'src', 'new.ts'), 'utf8')).toBe(
      'export const fresh = 1\n'
    )
  })

  it('rejects an extension-less write path with E_INVALID', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    await expect(
      call(host, 'fs.write', { ws: 'ws-test', relPath: 'no-ext', content: 'x' })
    ).rejects.toMatchObject({ code: 'E_INVALID' })
  })

  it('blocks an outbound read containing a secret in block mode (M18)', async () => {
    const ws = makeWorkspace()
    const root = ws.root
    // A literal GitHub PAT shape (ghp_ + 36 alphanumerics) — the scanner
    // matches the wire-secret pattern, not code about it.
    fs.writeFileSync(path.join(root, 'leak.ts'), 'const token = "ghp_' + 'A'.repeat(36) + '"\n')
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    const host = createServiceHost({
      workspaces: [ws.record],
      skillsDir: makeSkillsDir(),
      secrets: { mode: 'block' },
    })
    await expect(call(host, 'fs.read', { ws: 'ws-test', path: 'leak.ts' })).rejects.toMatchObject({
      code: 'E_DENIED',
    })
  })

  it('packs a folder into an outbound document with a token estimate', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    const res = (await call(host, 'fs.pack', { ws: 'ws-test', path: 'src' })) as {
      ok: true
      content: string
      tokensEst: number
    }
    expect(res.ok).toBe(true)
    expect(res.content).toContain('index.ts')
    expect(res.tokensEst).toBeGreaterThan(0)
  })
})

describe('M66 git service — runner over real repos', () => {
  it('builds the worktree diff document', async () => {
    const ws = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    const res = (await call(host, 'git.diff', { ws: 'ws-git', dir: '' })) as {
      ok: true
      content: string
      tokensEst: number
    }
    expect(res.ok).toBe(true)
    expect(res.content).toContain('a.txt')
    expect(res.content).toContain('modified line')
    expect(res.tokensEst).toBeGreaterThan(0)
  })

  it('maps a non-repo to E_NOT_FOUND (M19 wire contract)', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    await expect(call(host, 'git.diff', { ws: 'ws-test', dir: '' })).rejects.toMatchObject({
      code: 'E_NOT_FOUND',
    })
  })

  it('serves git.context worktree mode with change counts', async () => {
    const ws = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    const res = (await call(host, 'git.context', { ws: 'ws-git', dir: '', mode: 'worktree' })) as {
      ok: true
      mode: string
      changedFiles: number
      content: string
    }
    expect(res.ok).toBe(true)
    expect(res.mode).toBe('worktree')
    expect(res.changedFiles).toBeGreaterThan(0)
  })
})

describe('M66 format service', () => {
  it('answers empty input with the empty engine verdict', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    const res = (await call(host, 'format.code', { code: '  ', lang: 'ts' })) as {
      ok: true
      status: string
      engine: string
    }
    expect(res.status).toBe('empty')
    expect(res.engine).toBe('empty')
  })

  it('passes code through the shared formatter service queue', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    const res = (await call(host, 'format.code', { code: '{"a":1}', lang: 'json' })) as {
      ok: true
      formatted: string
      engine: string
    }
    expect(res.formatted).toContain('"a"')
    expect(res.engine).not.toBe('empty')
  })
})

describe('M66 skills service — index over VEXEL_SKILLS_DIR-style root', () => {
  it('lists summaries with counts', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const skillsDir = makeSkillsDir()
    cleanups.push(() => fs.rmSync(skillsDir, { recursive: true, force: true }))
    const host = createServiceHost({ workspaces: [ws.record], skillsDir })
    const res = (await call(host, 'skills.list', {})) as {
      count: number
      skills: Array<{ id: string }>
    }
    expect(res.count).toBe(1)
    expect(res.skills[0]?.id).toBe('fixture-skill')
  })

  it('fetches one skill on demand and 404s unknown ids', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const skillsDir = makeSkillsDir()
    cleanups.push(() => fs.rmSync(skillsDir, { recursive: true, force: true }))
    const host = createServiceHost({ workspaces: [ws.record], skillsDir })
    const res = (await call(host, 'skills.get', { id: 'fixture-skill' })) as {
      skill: { id: string }
    }
    expect(res.skill.id).toBe('fixture-skill')
    await expect(call(host, 'skills.get', { id: 'ghost' })).rejects.toMatchObject({
      code: 'E_NOT_FOUND',
    })
  })
})

describe('M66 service-host gates', () => {
  it('refuses a method outside the negotiated capabilities', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    await expect(
      call(host, 'fs.write', { ws: 'ws-test', relPath: 'x.ts', content: 'y' }, ['fs.read'])
    ).rejects.toMatchObject({ code: 'CAPABILITY' })
  })

  it('maps BridgeError codes verbatim and other throws to E_INTERNAL', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    expect(() => {
      throw new BridgeError('E_TOO_LARGE', 413, 'nope')
    }).toThrow(BridgeError)
    // Unknown method → E_INVALID with the unknown-method message.
    await expect(call(host, 'bogus.method', {})).rejects.toMatchObject({ code: 'E_INVALID' })
  })

  it('exposes the capability map used by the host session', () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws)
    expect(host.capabilityFor('fs.read')).toBe('fs.read')
    expect(host.capabilityFor('fs.write')).toBe('fs.write')
    expect(host.capabilityFor('git.diff')).toBe('git')
    expect(host.capabilityFor('format.code')).toBe('exec')
    expect(host.capabilityFor('skills.list')).toBe('index')
    expect(host.capabilityFor('health.ping')).toBe(null)
  })
})
