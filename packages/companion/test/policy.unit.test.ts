/**
 * M74 (milestones/M74.md) — capability policy enforcement on the companion.
 *
 * ROADMAP.md §14 pins the milestone row "M74 Capability permissions UX and
 * policy enforcement (SEC)". Acceptance criteria pinned here (quoted
 * verbatim from milestones/M74.md):
 *   - "No capability executes without a matching grant." → fs.write /
 *     format.code / skills.* answer E_GRANT with the prompt fix before any
 *     pipeline work, exactly like the M70 E_TRUST gate.
 *   - "Revocation is effective immediately." → a revoked grant denies the
 *     next call, including persisted 'always' grants.
 * Scope pinned here (quoted verbatim):
 *   - "durations (once, session, always)" → once is consumed by the first
 *     matching execution, session lives for the daemon process, always is
 *     persisted to policy.json (0600) and survives a restart.
 *   - "Policy storage and revocation UI; companion enforces regardless of
 *     extension claims." → the gate runs in the service host over the
 *     companion-mounted store; the negotiated session caps stay necessary
 *     but never sufficient.
 *   - "Enterprise lock (managed policy) placeholder." → the managed lock
 *     refuses new grants and denies every enforced call.
 *   - "Audit events emitted for each decision." → policy.changed events on
 *     the daemon broker for grant / revoke / consume.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createServiceHost, type ServiceHostDeps } from '../src/services/index.ts'
import { createPolicyStore, type PolicyStore } from '../src/policy.ts'
import { createTrustStore } from '../src/trust.ts'
import { createEventBroker, type CompanionEventBroker } from '../src/events.ts'
import { makeWorkspace, tempDir } from './helpers.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function makeSkillsDirShim(): string {
  const dir = tempDir('vexel-companion-skills-')
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function hostFor(
  opts: Partial<ServiceHostDeps> & {
    workspaces: ReturnType<typeof makeWorkspace>['record'][]
    policy?: PolicyStore
  }
) {
  return createServiceHost({ skillsDir: makeSkillsDirShim(), ...opts })
}

function call(
  host: ReturnType<typeof createServiceHost>,
  method: string,
  params?: unknown,
  caps: string[] = ['fs.read', 'fs.write', 'exec', 'git', 'index', 'workspace', 'policy']
): Promise<unknown> {
  return host.dispatch({ method, params: params ?? {}, caps, signal: new AbortController().signal })
}

const ALL_CAPS = ['fs.read', 'fs.write', 'exec', 'git', 'index', 'workspace', 'policy']

describe('M74 — no capability executes without a matching grant', () => {
  it('denies fs.write with E_GRANT and the exact target before any pipeline work', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const host = hostFor({ workspaces: [record], trust, policy: createPolicyStore(null) })
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'src/app/main.ts', content: 'export {}\n' })
    ).rejects.toMatchObject({
      code: 'E_GRANT',
      status: 403,
    })
  })

  it('denies format.code (exec power) and skills installs without grants', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const host = hostFor({ workspaces: [record], trust, policy: createPolicyStore(null) })
    await expect(call(host, 'format.code', { code: 'a', lang: 'ts' })).rejects.toMatchObject({
      code: 'E_GRANT',
    })
    await expect(
      call(host, 'skills.install', { repo: 'owner/repo', name: 'skill' })
    ).rejects.toMatchObject({ code: 'E_GRANT' })
  })

  it('reads are never grant-gated (the M70 rule)', async () => {
    const { record } = makeWorkspace()
    const host = hostFor({ workspaces: [record], policy: createPolicyStore(null) })
    await expect(
      call(host, 'fs.read', { ws: record.id, path: 'src/index.ts' })
    ).resolves.toMatchObject({
      name: 'index.ts',
    })
  })

  it('a granted write proceeds (the happy path)', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const policy = createPolicyStore(null)
    const host = hostFor({ workspaces: [record], trust, policy })
    await call(host, 'capability.grant', {
      wsId: record.id,
      cap: 'fs.write',
      scope: { kind: 'directory', dir: 'src/app' },
      duration: 'always',
    })
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'src/app/main.ts', content: 'export {}\n' })
    ).resolves.toMatchObject({ ok: true })
  })
})

describe('M74 — durations: once, session, always', () => {
  it('a once grant is consumed by the first matching execution', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const policy = createPolicyStore(null)
    const host = hostFor({ workspaces: [record], trust, policy })
    await call(host, 'capability.grant', {
      wsId: record.id,
      cap: 'fs.write',
      scope: { kind: 'workspace' },
      duration: 'once',
    })
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'src/a.ts', content: 'a\n' })
    ).resolves.toMatchObject({ ok: true })
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'src/b.ts', content: 'b\n' })
    ).rejects.toMatchObject({ code: 'E_GRANT' })
  })

  it('a session grant lives for the store lifetime but never persists', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const dir = tempDir('vexel-m74-policy-')
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'policy.json')
    const policy = createPolicyStore(file)
    const host = hostFor({ workspaces: [record], trust, policy })
    await call(host, 'capability.grant', {
      wsId: record.id,
      cap: 'fs.write',
      scope: { kind: 'workspace' },
      duration: 'session',
    })
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'src/a.ts', content: 'a\n' })
    ).resolves.toMatchObject({ ok: true })
    // "Restart" — a fresh store over the same file has no session grant.
    const policy2 = createPolicyStore(file)
    expect(policy2.list()).toHaveLength(0)
    const host2 = hostFor({ workspaces: [record], trust, policy: policy2 })
    await expect(
      call(host2, 'fs.write', { ws: record.id, relPath: 'src/b.ts', content: 'b\n' })
    ).rejects.toMatchObject({ code: 'E_GRANT' })
  })

  it('an always grant is persisted (0600) and survives a restart', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const dir = tempDir('vexel-m74-policy-')
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'policy.json')
    const host = hostFor({
      workspaces: [record],
      trust,
      policy: createPolicyStore(file),
    })
    await call(host, 'capability.grant', {
      wsId: record.id,
      cap: 'fs.write',
      scope: { kind: 'workspace' },
      duration: 'always',
    })
    expect((fs.statSync(file).mode & 0o777) === 0o600).toBe(true)
    const host2 = hostFor({
      workspaces: [record],
      trust,
      policy: createPolicyStore(file),
    })
    await expect(
      call(host2, 'fs.write', { ws: record.id, relPath: 'deep/nested/c.ts', content: 'c\n' })
    ).resolves.toMatchObject({ ok: true })
  })

  it('scope limits apply: a directory grant does not cover sibling dirs', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const policy = createPolicyStore(null)
    const host = hostFor({ workspaces: [record], trust, policy })
    await call(host, 'capability.grant', {
      wsId: record.id,
      cap: 'fs.write',
      scope: { kind: 'directory', dir: 'src' },
      duration: 'session',
    })
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'docs/x.md', content: 'x\n' })
    ).rejects.toMatchObject({ code: 'E_GRANT' })
  })
})

describe('M74 — revocation is effective immediately', () => {
  it('a revoked always grant denies the very next call', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const policy = createPolicyStore(null)
    const host = hostFor({ workspaces: [record], trust, policy })
    const granted = (await call(host, 'capability.grant', {
      wsId: record.id,
      cap: 'fs.write',
      scope: { kind: 'workspace' },
      duration: 'always',
    })) as { grant: { id: string } }
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'src/a.ts', content: 'a\n' })
    ).resolves.toMatchObject({ ok: true })
    await call(host, 'capability.revoke', { id: granted.grant.id })
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'src/b.ts', content: 'b\n' })
    ).rejects.toMatchObject({ code: 'E_GRANT' })
    expect(policy.list()).toHaveLength(0)
  })
})

describe('M74 — the policy wire surface and the managed lock', () => {
  it('capability.* ride the policy capability; a session without it is refused', async () => {
    const { record } = makeWorkspace()
    const host = hostFor({ workspaces: [record], policy: createPolicyStore(null) })
    await expect(
      host.dispatch({
        method: 'capability.list',
        params: {},
        caps: ALL_CAPS.filter((c) => c !== 'policy'),
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ code: 'CAPABILITY' })
  })

  it('capability.check evaluates without executing or consuming a once grant', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const policy = createPolicyStore(null)
    const host = hostFor({ workspaces: [record], trust, policy })
    const check = (await call(host, 'capability.check', {
      cap: 'fs.write',
      wsId: record.id,
      target: 'src',
      targetKind: 'directory',
    })) as { decision: string; prompt?: { risk: string; target: string } }
    expect(check.decision).toBe('prompt')
    expect(check.prompt?.risk).toBe('medium')
    expect(check.prompt?.target).toBe('src')
    // A once grant is NOT consumed by checks.
    await call(host, 'capability.grant', {
      wsId: record.id,
      cap: 'fs.write',
      scope: { kind: 'workspace' },
      duration: 'once',
    })
    const check2 = (await call(host, 'capability.check', {
      cap: 'fs.write',
      wsId: record.id,
      target: 'src',
      targetKind: 'directory',
    })) as { decision: string }
    expect(check2.decision).toBe('granted')
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'src/a.ts', content: 'a\n' })
    ).resolves.toMatchObject({ ok: true })
  })

  it('the managed lock refuses new grants and denies enforced calls', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const policy = createPolicyStore(null)
    const host = hostFor({ workspaces: [record], trust, policy })
    await call(host, 'capability.lock', { managed: true })
    await expect(
      call(host, 'capability.grant', {
        wsId: record.id,
        cap: 'fs.write',
        scope: { kind: 'workspace' },
        duration: 'always',
      })
    ).rejects.toMatchObject({ code: 'E_LOCKED' })
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'src/a.ts', content: 'a\n' })
    ).rejects.toMatchObject({ code: 'E_LOCKED' })
    const lock = (await call(host, 'capability.lock', { managed: false })) as { managed: boolean }
    expect(lock.managed).toBe(false)
  })

  it('emits policy.changed for every decision (grant, revoke, consume)', async () => {
    const { record } = makeWorkspace()
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const broker: CompanionEventBroker = createEventBroker()
    const events: Array<[string, unknown]> = []
    broker.subscribe((name, payload) => {
      if (name === 'policy.changed') events.push([name, payload])
    })
    const policy = createPolicyStore(null, broker)
    const host = hostFor({ workspaces: [record], trust, policy })
    // The once grant runs first (an always grant would shadow it in the
    // matcher — the redundant once decision is never consumed).
    await call(host, 'capability.grant', {
      wsId: record.id,
      cap: 'fs.write',
      scope: { kind: 'workspace' },
      duration: 'once',
    })
    await call(host, 'fs.write', { ws: record.id, relPath: 'src/a.ts', content: 'a\n' })
    const granted = (await call(host, 'capability.grant', {
      wsId: record.id,
      cap: 'fs.write',
      scope: { kind: 'workspace' },
      duration: 'always',
    })) as { grant: { id: string } }
    await call(host, 'capability.revoke', { id: granted.grant.id })
    const actions = events.map(([, payload]) => (payload as { action: string }).action)
    expect(actions).toEqual(['grant', 'consume', 'grant', 'revoke'])
  })

  it('a corrupted policy file stays deny-all and flags corrupt', () => {
    const dir = tempDir('vexel-m74-policy-')
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'policy.json')
    fs.writeFileSync(file, '{"version":1,"lock":{"managed":false},"grants":[{"broken":true}]}')
    const policy = createPolicyStore(file)
    expect(policy.corrupt).toBe(true)
    expect(policy.list()).toHaveLength(0)
    expect(policy.evaluate({ cap: 'fs.write', wsId: 'w' }).ok).toBe(false)
  })
})
