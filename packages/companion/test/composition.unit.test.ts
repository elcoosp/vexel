/**
 * RFC-0002 — the companion composition surface over the REAL seams
 * (unit tests, RED first).
 *
 * docs/governance/rfc/rfc-0002-companion-tool-composition.md, quoted:
 *   - "Execution through the existing policy engine: every step
 *     re-checked, the run aborts fail-closed on the first denial." — the
 *     wire methods drive the SAME `requireGrant(p, 'mcp.call', params)`
 *     seam the single `mcp.call` method uses (services/index.ts), with
 *     the M74 policy store mounted; a denial aborts the run and the wire
 *     answers the same E_GRANT refusal shape.
 *   - "A human gate before every mutating step: preview, confirm, undo —
 *     the M17 write-pipeline contract, unchanged." — the mutating step's
 *     call happens ONLY after composition.confirm, the undo chain runs
 *     through the same real server, and a denied undo is surfaced.
 *   - "No background execution, no scheduling" — a run advances only when
 *     the caller sends composition.step/confirm; there is no daemon
 *     timer; an unknown run id refuses.
 *
 * Every tool result below comes from the REAL M97 manager: the stdio
 * fixture (`fixtures/mcp-server.mjs`) is a spawned process speaking the
 * MCP reference dialect; the manager performs the initialize handshake,
 * the catalog fetch and the tools/call round trips against it.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import {
  auditTargetForMethod,
  parseMcpServerConfig,
  signCompositionManifest,
  type CompositionManifest,
  type RegistryKeyLike,
} from '@vexel/core'
import { createCompanionMcpManager, type McpManager } from '../src/mcp.ts'
import { createPolicyStore } from '../src/policy.ts'
import { createAuditStore } from '../src/audit.ts'
import { createServiceHost, type ServiceHostDeps } from '../src/services/index.ts'
import { makeWorkspace } from './helpers.ts'

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'mcp-server.mjs'
)

const KEY: RegistryKeyLike = {
  keyId: 'composition-test-key',
  material: new TextEncoder().encode('vexel-composition-companion-test'),
}

const MANIFEST: CompositionManifest = {
  schema: 'vexel.composition/v1',
  id: 'echo-run',
  steps: [
    {
      id: 'scan',
      server: 'notes',
      tool: 'search',
      mutating: false,
      args: { q: 'draft' },
      undo: null,
    },
    {
      id: 'record',
      server: 'notes',
      tool: 'append',
      mutating: true,
      args: { text: 'hello' },
      undo: { tool: 'erase', args: { text: 'hello' } },
    },
    {
      id: 'verify',
      server: 'notes',
      tool: 'search',
      mutating: false,
      args: { q: 'hello' },
      undo: null,
    },
  ],
}

const managers: McpManager[] = []
afterAll(async () => {
  for (const manager of managers.splice(0)) await manager.stop()
})

function fixtureManager(): McpManager {
  // The parsed-config path the M97 tests use (the manager reads
  // envSecretRefs etc. off the parsed shape).
  const parsed = parseMcpServerConfig(
    JSON.stringify({
      schema: 'vexel.mcp-server/v1',
      name: 'notes',
      transport: 'stdio',
      command: process.execPath,
      args: [FIXTURE],
      trust: 'untrusted',
      timeoutMs: 5_000,
    })
  )
  if (!parsed.ok) throw new Error('fixture config invalid: ' + parsed.violations.join('; '))
  const manager = createCompanionMcpManager({ servers: [parsed.config], restartBaseMs: 20 })
  managers.push(manager)
  return manager
}

type Dispatch = (method: string, params?: unknown) => Promise<Record<string, unknown>>

async function hostFor(
  opts: Partial<ServiceHostDeps> = {}
): Promise<{ host: ReturnType<typeof createServiceHost>; dispatch: Dispatch }> {
  // M0.1 SEC-06: the host refuses to start without a registered workspace.
  const ws = makeWorkspace()
  const manager = opts.mcp ?? fixtureManager()
  // The M97 connect ceremony: spawning a server is a user-granted,
  // audited, high-risk action — composition never auto-connects behind
  // the caller's back; the session must be ready before steps run.
  const connected = await manager.connect('notes')
  if (!connected.ok) throw new Error('fixture server failed to connect: ' + connected.reason)
  const host = createServiceHost({
    workspaces: [ws.record],
    mcp: manager,
    ...opts,
  } as ServiceHostDeps)
  const dispatch: Dispatch = async (method, params) => {
    return (await host.dispatch({
      method,
      params: params ?? {},
      caps: ['mcp', 'policy'],
      signal: new AbortController().signal,
    })) as Record<string, unknown>
  }
  return { host, dispatch }
}

function refusal(err: unknown): { code: string; message: string } {
  const e = err as { code?: string; message?: string; detail?: string }
  return { code: e.code ?? '', message: (e.message ?? '') + (e.detail ?? '') }
}

// ---------------------------------------------------------------------------
// plan — the signed manifest in, the run id out
// ---------------------------------------------------------------------------

describe('composition.plan — "declared, signed, reviewed like the M141 bundles"', () => {
  it('refuses an unsigned manifest fail-closed', async () => {
    const { dispatch } = await hostFor({ compositionKeys: [KEY] })
    const err = await dispatch('composition.plan', { manifest: JSON.stringify(MANIFEST) }).catch(
      refusal
    )
    expect(err.code).toBe('E_INVALID')
    expect(err.message).toContain('UNSIGNED')
  })

  it('refuses scheduling surface before anything runs', async () => {
    const { dispatch } = await hostFor({ compositionKeys: [KEY] })
    const scheduled = {
      ...MANIFEST,
      steps: [{ id: 'scan', server: 'notes', tool: 'search', mutating: false, cron: '* * * * *' }],
    }
    const err = await dispatch('composition.plan', { manifest: JSON.stringify(scheduled) }).catch(
      refusal
    )
    expect(err.code).toBe('E_INVALID')
    expect(err.message).toContain('BACKGROUND_REFUSED')
  })

  it('refuses when no composition keys are mounted', async () => {
    const { dispatch } = await hostFor({})
    const signed = await signCompositionManifest(JSON.stringify(MANIFEST), KEY.keyId, KEY.material)
    const err = await dispatch('composition.plan', { manifest: signed }).catch(refusal)
    expect(err.code).toBe('E_INVALID')
    expect(err.message).toContain('keys not mounted')
  })

  it('accepts a signed manifest and answers the run id with the step summary', async () => {
    const { dispatch } = await hostFor({ compositionKeys: [KEY] })
    const signed = await signCompositionManifest(JSON.stringify(MANIFEST), KEY.keyId, KEY.material)
    const res = await dispatch('composition.plan', { manifest: signed })
    expect(res.ok).toBe(true)
    expect(res.total).toBe(3)
    expect(res.steps).toEqual([
      { id: 'scan', server: 'notes', tool: 'search', mutating: false },
      { id: 'record', server: 'notes', tool: 'append', mutating: true },
      { id: 'verify', server: 'notes', tool: 'search', mutating: false },
    ])
    expect(typeof res.runId).toBe('string')
  })
})

// ---------------------------------------------------------------------------
// the gated run — real server, real gate, real undo
// ---------------------------------------------------------------------------

describe('composition.step/confirm — "A human gate before every mutating step"', () => {
  it('runs the full chain through the real spawned server, gate included', async () => {
    const { dispatch } = await hostFor({ compositionKeys: [KEY] })
    const signed = await signCompositionManifest(JSON.stringify(MANIFEST), KEY.keyId, KEY.material)
    const plan = await dispatch('composition.plan', { manifest: signed })
    const runId = plan.runId as string

    // Step 1: a read — no gate, real tools/call round trip.
    const first = await dispatch('composition.step', { runId })
    expect(first).toMatchObject({
      ok: true,
      state: 'ready',
      text: 'search:{"q":"draft"}',
      isError: false,
    })

    // Step 2: the mutating step re-emits the gate with the preview.
    const gate = await dispatch('composition.step', { runId })
    expect(gate).toMatchObject({ ok: true, state: 'gate', needsConfirm: true })
    expect(gate.preview).toMatchObject({
      stepId: 'record',
      server: 'notes',
      tool: 'append',
      mutating: true,
      undoTool: 'erase',
    })
    // The gate re-emits until answered — the call never happens before confirm.
    const again = await dispatch('composition.step', { runId })
    expect(again).toMatchObject({ ok: true, state: 'gate', needsConfirm: true })

    // Confirm, then execute the gated step.
    const confirmed = await dispatch('composition.confirm', { runId, answer: 'confirm' })
    expect(confirmed).toMatchObject({ ok: true, state: 'ready' })
    const second = await dispatch('composition.step', { runId })
    expect(second).toMatchObject({
      ok: true,
      state: 'ready',
      text: 'append:{"text":"hello"}',
      isError: false,
    })

    // Step 3 runs without a gate; the chain completes.
    const third = await dispatch('composition.step', { runId })
    expect(third).toMatchObject({ ok: true, state: 'ready', text: 'search:{"q":"hello"}' })
    const done = await dispatch('composition.step', { runId })
    expect(done).toMatchObject({ ok: true, state: 'done' })
  })

  it('aborts at the gate on an abort answer and never calls the tool', async () => {
    const { dispatch } = await hostFor({ compositionKeys: [KEY] })
    const signed = await signCompositionManifest(JSON.stringify(MANIFEST), KEY.keyId, KEY.material)
    const plan = await dispatch('composition.plan', { manifest: signed })
    const runId = plan.runId as string
    await dispatch('composition.step', { runId }) // scan
    await dispatch('composition.step', { runId }) // gate
    const aborted = await dispatch('composition.confirm', { runId, answer: 'abort' })
    expect(aborted).toMatchObject({ ok: true, state: 'aborted', undone: [] })
    // The run is dead: further steps refuse.
    const after = await dispatch('composition.step', { runId })
    expect(after.ok).toBe(false)
    const status = await dispatch('composition.status', { runId })
    expect(status).toMatchObject({ ok: true, state: 'aborted', cursor: 1, executed: ['scan'] })
  })

  it('drains the declared undo chain through the real server on abort', async () => {
    const { dispatch } = await hostFor({ compositionKeys: [KEY] })
    const signed = await signCompositionManifest(JSON.stringify(MANIFEST), KEY.keyId, KEY.material)
    const plan = await dispatch('composition.plan', { manifest: signed })
    const runId = plan.runId as string
    await dispatch('composition.step', { runId }) // scan ok
    await dispatch('composition.step', { runId }) // the gate re-emits
    await dispatch('composition.confirm', { runId, answer: 'confirm' }) // gate answer
    await dispatch('composition.step', { runId }) // record ok (real append)
    const aborted = await dispatch('composition.abort', { runId })
    expect(aborted).toMatchObject({
      ok: true,
      state: 'aborted',
      undone: ['record'],
      undoDenials: [],
    })
    const status = await dispatch('composition.status', { runId })
    // ok: true — the erase call really completed over the spawned server.
    expect(status.undoResults).toEqual([{ stepId: 'record', ok: true }])
  })
})

// ---------------------------------------------------------------------------
// fail-closed denials — "every step re-checked, the run aborts fail-closed
// on the first denial."
// ---------------------------------------------------------------------------

describe('composition — fail-closed on the first policy denial', () => {
  it('refuses the very first step when the policy grants nothing', async () => {
    const { dispatch } = await hostFor({ compositionKeys: [KEY], policy: createPolicyStore(null) })
    const signed = await signCompositionManifest(JSON.stringify(MANIFEST), KEY.keyId, KEY.material)
    const plan = await dispatch('composition.plan', { manifest: signed })
    const runId = plan.runId as string
    const err = await dispatch('composition.step', { runId }).catch(refusal)
    expect(err.code).toBe('E_GRANT')
    const status = await dispatch('composition.status', { runId })
    expect(status).toMatchObject({ ok: true, state: 'aborted' })
    expect(String(status.abortReason)).toContain('mcp:notes/search')
  })

  it('aborts fail-closed on a mid-run denial and drains the undo chain', async () => {
    const policy = createPolicyStore(null)
    const { dispatch } = await hostFor({ compositionKeys: [KEY], policy })
    const signed = await signCompositionManifest(JSON.stringify(MANIFEST), KEY.keyId, KEY.material)
    const plan = await dispatch('composition.plan', { manifest: signed })
    const runId = plan.runId as string
    // The grant ceremony: one read (the first scan), then the gate record
    // grants the mutation and its declared undo — the THIRD step (a second
    // search) has no covering grant left, so the run fails closed there.
    policy.grant({
      cap: 'mcp',
      wsId: '*',
      scope: { kind: 'command', pattern: 'mcp:notes/search' },
      duration: 'once',
    })
    policy.grant({
      cap: 'mcp',
      wsId: '*',
      scope: { kind: 'command', pattern: 'mcp:notes/append' },
      duration: 'session',
    })
    policy.grant({
      cap: 'mcp',
      wsId: '*',
      scope: { kind: 'command', pattern: 'mcp:notes/erase' },
      duration: 'session',
    })
    await dispatch('composition.step', { runId }) // scan ok — consumes the once grant
    await dispatch('composition.step', { runId }) // the gate re-emits
    await dispatch('composition.confirm', { runId, answer: 'confirm' })
    await dispatch('composition.step', { runId }) // record ok — the granted mutation
    const err = await dispatch('composition.step', { runId }).catch(refusal) // verify: denied
    expect(err.code).toBe('E_GRANT')
    expect(String(err.message)).toContain('mcp:notes/search')
    const status = await dispatch('composition.status', { runId })
    expect(status).toMatchObject({ ok: true, state: 'aborted' })
    const aborted = await dispatch('composition.abort', { runId })
    expect(aborted.undone).toEqual(['record'])
    expect(aborted.undoDenials).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// audit + session discipline
// ---------------------------------------------------------------------------

describe('composition — audit rows and run hygiene', () => {
  it('audits plan/step/abort with run-scoped targets, arguments never ride', async () => {
    const audit = createAuditStore(null)
    const { dispatch } = await hostFor({ compositionKeys: [KEY], audit })
    const signed = await signCompositionManifest(JSON.stringify(MANIFEST), KEY.keyId, KEY.material)
    const plan = await dispatch('composition.plan', { manifest: signed })
    const runId = plan.runId as string
    await dispatch('composition.step', { runId })
    await dispatch('composition.abort', { runId })
    const { entries } = await audit.tail({ limit: 20 })
    const rows = entries.filter((e) => e.action.startsWith('composition.'))
    expect(rows.map((r) => r.action)).toContain('composition.plan')
    expect(rows.map((r) => r.action)).toContain('composition.step')
    expect(rows.map((r) => r.action)).toContain('composition.abort')
    // The plan row names the manifest (parsed from the signed document).
    expect(rows.find((r) => r.action === 'composition.plan')?.target).toBe('composition:echo-run')
    // The step/abort rows name the run.
    expect(rows.find((r) => r.action === 'composition.step')?.target).toBe('run:' + runId)
    // The tool arguments never ride the audit target (M97 discipline).
    for (const entry of entries) {
      expect(String(entry.target ?? '')).not.toContain('hello')
    }
  })

  it('refuses unknown run ids and keeps runs drive-along only', async () => {
    const { dispatch } = await hostFor({ compositionKeys: [KEY] })
    const err = await dispatch('composition.step', { runId: 'comp-nope' }).catch(refusal)
    expect(err.code).toBe('E_NOT_FOUND')
    expect(err.message).toContain('unknown run')
    const confirmed = await dispatch('composition.confirm', {
      runId: 'comp-nope',
      answer: 'confirm',
    }).catch(refusal)
    expect(confirmed.code).toBe('E_NOT_FOUND')
    const status = await dispatch('composition.status', { runId: 'comp-nope' }).catch(refusal)
    expect(status.code).toBe('E_NOT_FOUND')
  })

  it('pins the audit target builder for the composition methods', () => {
    expect(auditTargetForMethod('composition.plan', { manifest: '{"id":"echo-run"}' })).toBe(
      'composition:echo-run'
    )
    expect(auditTargetForMethod('composition.step', { runId: 'comp-7' })).toBe('run:comp-7')
    expect(auditTargetForMethod('composition.abort', { runId: 'comp-7' })).toBe('run:comp-7')
    expect(auditTargetForMethod('mcp.call', { server: 'notes', tool: 'search' })).toBe(
      'mcp:notes/search'
    )
  })
})
