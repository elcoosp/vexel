/**
 * M75 (milestones/M75.md) — the companion audit store and the service-host
 * integration.
 *
 * ROADMAP.md §14 pins the milestone row "M75 Audit log and activity
 * timeline (SEC)". Scope pinned here (quoted verbatim from
 * milestones/M75.md):
 *   - "Append-only log with per-entry hash chain and rotation; stored by
 *     the companion with 0600 permissions." → audit.jsonl 0600, per-entry
 *     chain persisted and resumed across restarts, size-based rotation.
 *   - "Export JSONL and verify-chain command." → the audit.{export,verify}
 *     wire methods over the store.
 *   - "Retention settings." → audit.retention get/set with the newestkept
 *     trim.
 *   - "Record every sensitive action (reads of attachments, writes,
 *     commands, installs)" (the milestone goal) → the service host appends
 *     one entry per audited method with the outcome and duration; denials
 *     (E_GRANT/E_TRUST/E_DENIED) record outcome 'denied'.
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Tampering is detected by verify-chain." → an edited line on disk
 *     breaks the chain at that seq.
 *   - "Viewer filters 100k entries smoothly." → the store keeps a bounded
 *     in-memory index (bench: packages/companion/bench/audit.bench.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createServiceHost, type ServiceHostDeps } from '../src/services/index.ts'
import { createAuditStore, type AuditStore } from '../src/audit.ts'
import { createPolicyStore } from '../src/policy.ts'
import { createTrustStore } from '../src/trust.ts'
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

function makeWorkspaceShim() {
  const ws = makeWorkspace()
  cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
  return ws
}

function hostFor(
  opts: Partial<ServiceHostDeps> & {
    workspaces: ReturnType<typeof makeWorkspace>['record'][]
    audit?: AuditStore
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

describe('M75 — the append-only store with hash chain and rotation', () => {
  it('appends JSONL entries at 0600 and resumes the chain on restart', async () => {
    const dir = tempDir('vexel-m75-audit-')
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'audit.jsonl')
    const store = createAuditStore({ file })
    await store.append({
      actor: 'extension',
      capability: 'fs.write',
      action: 'fs.write',
      target: 'src/a.ts',
      outcome: 'ok',
    })
    await store.append({
      actor: 'extension',
      capability: 'exec',
      action: 'format.code',
      target: 'format:ts',
      outcome: 'ok',
    })
    expect((fs.statSync(file).mode & 0o777) === 0o600).toBe(true)
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    // "Restart": the fresh store seeds the chain from the last entry.
    const store2 = createAuditStore({ file })
    await store2.append({
      actor: 'extension',
      capability: 'fs.write',
      action: 'fs.undo',
      target: 'src/a.ts',
      outcome: 'ok',
    })
    const verdict = await store2.verifyChain()
    expect(verdict.ok).toBe(true)
  })

  it('detects on-disk tampering through verify-chain (acceptance)', async () => {
    const dir = tempDir('vexel-m75-audit-')
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'audit.jsonl')
    const store = createAuditStore({ file })
    for (let i = 0; i < 3; i++) {
      await store.append({
        actor: 'extension',
        capability: 'fs.read',
        action: 'fs.read',
        target: 'src/file-' + i + '.ts',
        outcome: 'ok',
      })
    }
    // Flip the second entry's target on disk — the chain must break there.
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
    const record = JSON.parse(lines[1]!) as Record<string, unknown>
    record.target = 'src/tampered.ts'
    lines[1] = JSON.stringify(record)
    fs.writeFileSync(file, lines.join('\n') + '\n')
    const store2 = createAuditStore({ file })
    const verdict = await store2.verifyChain()
    expect(verdict.ok).toBe(false)
    expect(verdict.brokenAt).toBe(2)
  })

  it('rotates the file when it outgrows rotationBytes and keeps verifying', async () => {
    const dir = tempDir('vexel-m75-audit-')
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'audit.jsonl')
    const store = createAuditStore({ file, rotationBytes: 400 })
    for (let i = 0; i < 8; i++) {
      await store.append({
        actor: 'extension',
        capability: 'fs.read',
        action: 'fs.read',
        target: 'src/rotation-check-' + i + '.ts',
        outcome: 'ok',
      })
    }
    expect(fs.existsSync(file + '.1')).toBe(true)
    const verdict = await store.verifyChain()
    expect(verdict.ok).toBe(true)
    // The rotated generation keeps the older entries verifiable too.
    const rotated =
      file + '.1'
        ? fs
            .readFileSync(file + '.1', 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l) as { seq: number })
        : []
    expect(rotated.length).toBeGreaterThan(0)
    expect(rotated[0]!.seq).toBe(1)
  })
})

describe('M75 — tail filters, export and retention', () => {
  async function seeded(): Promise<{ store: AuditStore; dir: string; file: string }> {
    const dir = tempDir('vexel-m75-audit-')
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const store = createAuditStore({ file: path.join(dir, 'audit.jsonl') })
    await store.append({
      actor: 'extension',
      capability: 'fs.read',
      action: 'fs.read',
      target: 'src/a.ts',
      outcome: 'ok',
      thread: 't-1',
    })
    await store.append({
      actor: 'extension',
      capability: 'fs.write',
      action: 'fs.write',
      target: 'src/b.ts',
      outcome: 'ok',
    })
    await store.append({
      actor: 'extension',
      capability: 'fs.write',
      action: 'fs.write',
      target: 'src/c.ts',
      outcome: 'denied',
    })
    await store.append({
      actor: 'cli',
      capability: 'exec',
      action: 'format.code',
      target: 'format:ts',
      outcome: 'error',
    })
    return { store, dir, file: path.join(dir, 'audit.jsonl') }
  }

  it('tail filters by capability, actor, outcome and text', async () => {
    const { store } = await seeded()
    expect((await store.tail({})).total).toBe(4)
    expect((await store.tail({ capability: 'fs.write' })).entries).toHaveLength(2)
    expect((await store.tail({ actor: 'cli' })).entries.map((e) => e.action)).toEqual([
      'format.code',
    ])
    expect((await store.tail({ outcome: 'denied' })).entries.map((e) => e.target)).toEqual([
      'src/c.ts',
    ])
    expect((await store.tail({ q: 'src/b' })).entries.map((e) => e.target)).toEqual(['src/b.ts'])
    expect((await store.tail({ thread: 't-1' })).entries.map((e) => e.target)).toEqual(['src/a.ts'])
  })

  it('tail answers newest-first with the limit cutting the oldest', async () => {
    const { store } = await seeded()
    const page = await store.tail({ limit: 2 })
    expect(page.total).toBe(4)
    expect(page.entries.map((e) => e.target)).toEqual(['format:ts', 'src/c.ts'])
  })

  it('export JSONL is oldest-first and complete', async () => {
    const { store } = await seeded()
    const jsonl = await store.exportJsonl()
    const seqs = jsonl
      .trim()
      .split('\n')
      .map((l) => (JSON.parse(l) as { seq: number }).seq)
    expect(seqs).toEqual([1, 2, 3, 4])
    const denied = await store.exportJsonl({ outcome: 'denied' })
    expect(JSON.parse(denied.trim()) as { target: string }).toMatchObject({ target: 'src/c.ts' })
  })

  it('retention settings trim the store to the newest cap', async () => {
    const { store, file } = await seeded()
    await store.setRetention({ maxEntries: 2 })
    expect(store.retention().maxEntries).toBe(2)
    const tail = await store.tail({})
    expect(tail.total).toBe(2)
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(await store.verifyChain()).toMatchObject({ ok: true })
  })
})

describe('M75 — the service host records every sensitive action', () => {
  it('appends ok / denied / error outcomes with durations', async () => {
    const { record } = makeWorkspaceShim()
    const dir = tempDir('vexel-m75-audit-')
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const audit = createAuditStore({ file: path.join(dir, 'audit.jsonl') })
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const policy = createPolicyStore(null)
    const host = hostFor({ workspaces: [record], trust, policy, audit })

    await call(host, 'fs.read', { ws: record.id, path: 'src/index.ts' })
    await expect(
      call(host, 'fs.write', { ws: record.id, relPath: 'src/app/main.ts', content: 'export {}\n' })
    ).rejects.toMatchObject({ code: 'E_GRANT' })
    await expect(call(host, 'format.code', { code: 'a', lang: 'ts' })).rejects.toMatchObject({
      code: 'E_GRANT',
    })

    const { entries } = await audit.tail({})
    // The timeline answers newest-first.
    expect(entries.map((e) => [e.action, e.outcome])).toEqual([
      ['format.code', 'denied'],
      ['fs.write', 'denied'],
      ['fs.read', 'ok'],
    ])
    for (const entry of entries) expect(typeof entry.durationMs).toBe('number')
    expect(await audit.verifyChain()).toMatchObject({ ok: true })
  })

  it('policy decisions land in the audit log (M74 acceptance companion)', async () => {
    const { record } = makeWorkspaceShim()
    const audit = createAuditStore(null)
    const trust = createTrustStore(null)
    trust.set(record.id, 'trusted')
    const policy = createPolicyStore(null)
    const host = hostFor({ workspaces: [record], trust, policy, audit })
    await call(host, 'capability.grant', {
      wsId: record.id,
      cap: 'fs.write',
      scope: { kind: 'workspace' },
      duration: 'always',
    })
    await call(host, 'capability.revoke', { cap: 'fs.write' })
    const { entries } = await audit.tail({})
    expect(entries.map((e) => [e.action, e.outcome])).toEqual([
      ['capability.revoke', 'ok'],
      ['capability.grant', 'ok'],
    ])
    expect(entries[0]!.target).toBe('policy:fs.write')
    expect(entries[1]!.target).toBe('policy:fs.write')
  })

  it('a faulting audited method records outcome error and still fails the call', async () => {
    const { record } = makeWorkspaceShim()
    const audit = createAuditStore(null)
    const host = hostFor({ workspaces: [record], audit })
    // A missing readable file maps to E_NOT_FOUND — an execution failure,
    // not a policy denial (a guard refusal would be outcome 'denied').
    await expect(
      call(host, 'fs.read', { ws: record.id, path: 'src/missing.ts' })
    ).rejects.toBeTruthy()
    const { entries } = await audit.tail({})
    expect(entries.map((e) => e.outcome)).toEqual(['error'])
  })
})

describe('M75 — the audit wire surface', () => {
  it('audit.* ride the policy capability', async () => {
    const { record } = makeWorkspaceShim()
    const host = hostFor({ workspaces: [record], audit: createAuditStore(null) })
    await expect(
      host.dispatch({
        method: 'audit.tail',
        params: {},
        caps: ['fs.read', 'fs.write', 'exec', 'git', 'index', 'workspace'],
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ code: 'CAPABILITY' })
  })

  it('audit.tail / verify / export / retention answer over the wire', async () => {
    const { record } = makeWorkspaceShim()
    const audit = createAuditStore(null)
    const host = hostFor({ workspaces: [record], audit })
    await call(host, 'fs.read', { ws: record.id, path: 'src/index.ts' })
    const tail = (await call(host, 'audit.tail', { limit: 10 })) as {
      total: number
      entries: unknown[]
    }
    expect(tail.total).toBe(1)
    expect(tail.entries).toHaveLength(1)
    expect(await call(host, 'audit.verify', {})).toMatchObject({ ok: true })
    const exported = (await call(host, 'audit.export', {})) as { jsonl: string; count: number }
    expect(exported.count).toBe(1)
    const retention = (await call(host, 'audit.retention', { maxEntries: 500 })) as {
      maxEntries: number
    }
    expect(retention.maxEntries).toBe(500)
  })
})
