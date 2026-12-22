/**
 * M82 — Patch pipeline v2: apply, format, verify, auto-revert (companion
 * half: the service execution over the real M17 write pipeline, the M57
 * formatter service and the M76 command runner).
 *
 * milestones/M82.md scope: "Run with checkpoint; on failure offer revert,
 * keep, or send failure to composer", "Idempotent re-run and
 * cancellation", "Audit entries and notifications".
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Failed verification reverts when configured, restoring bytes
 *     exactly." → a failing verify command over a patched workspace
 *     answers status 'reverted' and the workspace bytes are the ORIGINAL
 *     bytes (created files removed, modified files restored) — the LIFO
 *     journal undo lands byte-exact.
 *   - "Failure context ready to attach in one click." → the failure
 *     context names the failed step, carries the exit code and renders
 *     the fenced attach text with the command's stderr.
 *   - "Pipeline resumable after browser restart." → the same
 *     idempotencyKey replays the recorded result instead of re-applying;
 *     patch.pipeline.status answers found without re-running.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseConfigToml, type WorkspaceConfig } from '@vexel/core'
import { createEventBroker, type CompanionEventBroker } from '../src/events.ts'
import { createAuditStore, type AuditStore } from '../src/audit.ts'
import { createServiceHost, type ServiceHostDeps } from '../src/services/index.ts'
import { makeWorkspace, tempDir } from './helpers.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

const CONFIG: WorkspaceConfig = parseConfigToml(
  [
    'commands_allow = ["node"]',
    // PATH is declared: the engine forwards only declared env keys, and the
    // `node` argv must resolve on every platform.
    'command_verify_ok = ["node", "-e", "process.exit(0)"]',
    'command_verify_ok_env = ["PATH"]',
    'command_verify_fail = ["node", "-e", "console.error(\'boom: assertion failed\'); process.exit(1)"]',
    'command_verify_fail_env = ["PATH"]',
  ].join('\n')
)

const MODIFY_PATCH = [
  '--- a/a.txt',
  '+++ b/a.txt',
  '@@ -1,1 +1,2 @@',
  ' original bytes',
  '+added by the patch',
].join('\n')

const ORIG_CONTENT = 'original bytes\n'
const MODIFIED_CONTENT = 'original bytes\nadded by the patch\n'

const CREATE_AND_MODIFY_PATCH =
  MODIFY_PATCH +
  '\n' +
  ['--- /dev/null', '+++ b/new.md', '@@ -0,0 +1,1 @@', '+hello from the patch'].join('\n')

function hostFor(
  opts: Partial<ServiceHostDeps> & { workspaces: ReturnType<typeof makeWorkspace>['record'][] }
) {
  return createServiceHost({ skillsDir: tempDir('vexel-m82-skills-'), ...opts })
}

function call(
  host: ReturnType<typeof createServiceHost>,
  method: string,
  params?: unknown,
  caps: string[] = ['fs.read', 'fs.write', 'exec', 'git', 'index']
): Promise<unknown> {
  return host.dispatch({ method, params: params ?? {}, caps, signal: new AbortController().signal })
}

interface PipelineRunShape {
  ok: boolean
  id: string
  ws: string
  pipeline: string
  status: string
  steps: Array<{ kind: string; name: string; status: string; durationMs: number; detail?: string }>
  applied: Array<{ relPath: string; journalId: string; bytes: number; created: boolean }>
  reverted: Array<{ relPath: string; op: string; bytes: number }>
  failure: null | {
    pipeline: string
    step: string
    kind: string
    reason: string
    command?: string
    exitCode?: number
    stderrTail: string
    attachText: string
  }
  unknownCommands: string[]
}

function fixtureWorkspace(): ReturnType<typeof makeWorkspace> {
  const ws = makeWorkspace()
  fs.writeFileSync(path.join(ws.root, 'a.txt'), 'original bytes\n')
  cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
  return ws
}

function runPatch(
  host: ReturnType<typeof createServiceHost>,
  _ws: ReturnType<typeof makeWorkspace>,
  patch: string,
  extra: Record<string, unknown> = {}
): Promise<unknown> {
  return call(host, 'patch.pipeline.run', {
    ws: 'ws-test',
    patch,
    preset: 'apply-only',
    onFailure: 'revert',
    confirm: true,
    idempotencyKey: 'run-' + Math.random().toString(36).slice(2, 8),
    ...extra,
  })
}

describe('M82 patch.pipeline.run — "Failed verification reverts when configured, restoring bytes exactly"', () => {
  it('a failing verify reverts the applied writes byte-exactly (LIFO journal undo)', async () => {
    const ws = fixtureWorkspace()
    const host = hostFor({
      workspaces: [ws.record],
      loadConfig: () => CONFIG,
    })
    const res = (await runPatch(host, ws, CREATE_AND_MODIFY_PATCH, {
      verify: ['verify_fail'],
      idempotencyKey: 'm82-revert-1',
    })) as PipelineRunShape
    expect(res.ok).toBe(false)
    expect(res.status).toBe('reverted')
    expect(res.steps.map((s) => s.name)).toEqual(['apply', "verify 'verify_fail'"])
    // The exact prior bytes: the modified file reads the ORIGINAL content.
    expect(fs.readFileSync(path.join(ws.root, 'a.txt'), 'utf8')).toBe(ORIG_CONTENT)
    // The pipeline's own create is GONE after the revert.
    expect(fs.existsSync(path.join(ws.root, 'new.md'))).toBe(false)
    // The revert report mirrors the undo ops (restore + delete, LIFO).
    // bytes = the journaled write size the undo rewinds (the a.txt
    // overwrite journaled the patched content; the create deletes at 0).
    expect(res.reverted).toEqual([
      { relPath: 'new.md', op: 'delete', bytes: 0 },
      { relPath: 'a.txt', op: 'restore', bytes: MODIFIED_CONTENT.length },
    ])
  })

  it('onFailure keep leaves the applied bytes in place (the keep gate)', async () => {
    const ws = fixtureWorkspace()
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG })
    const res = (await runPatch(host, ws, MODIFY_PATCH, {
      verify: ['verify_fail'],
      onFailure: 'keep',
      idempotencyKey: 'm82-keep-1',
    })) as PipelineRunShape
    expect(res.ok).toBe(false)
    expect(res.status).toBe('completed')
    expect(res.reverted).toEqual([])
    expect(fs.readFileSync(path.join(ws.root, 'a.txt'), 'utf8')).toBe(MODIFIED_CONTENT)
  })

  it('a passing verify completes the pipeline with the patch applied', async () => {
    const ws = fixtureWorkspace()
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG })
    const res = (await runPatch(host, ws, MODIFY_PATCH, {
      verify: ['verify_ok'],
      idempotencyKey: 'm82-pass-1',
    })) as PipelineRunShape
    expect(res.ok).toBe(true)
    expect(res.status).toBe('completed')
    expect(res.failure).toBeNull()
    expect(fs.readFileSync(path.join(ws.root, 'a.txt'), 'utf8')).toBe(MODIFIED_CONTENT)
  })
})

describe('M82 patch.pipeline.run — "Failure context ready to attach in one click"', () => {
  it('carries the failed verify step, exit code and the fenced stderr attach text', async () => {
    const ws = fixtureWorkspace()
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG })
    const res = (await runPatch(host, ws, MODIFY_PATCH, {
      verify: ['verify_fail'],
      idempotencyKey: 'm82-ctx-1',
    })) as PipelineRunShape
    expect(res.failure).not.toBeNull()
    const ctx = res.failure!
    expect(ctx.step).toBe("verify 'verify_fail'")
    expect(ctx.kind).toBe('verify')
    expect(ctx.command).toBe('verify_fail')
    expect(ctx.exitCode).toBe(1)
    expect(ctx.stderrTail).toContain('boom: assertion failed')
    expect(ctx.attachText).toContain('~~~')
    expect(ctx.attachText).toContain('boom: assertion failed')
  })

  it('an unknown verify command is refused before anything spawns (E_INVALID)', async () => {
    const ws = fixtureWorkspace()
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG })
    await expect(
      runPatch(host, ws, MODIFY_PATCH, { verify: ['ghost'], idempotencyKey: 'm82-unknown-1' })
    ).rejects.toMatchObject({ code: 'E_INVALID' })
  })

  it('a patch the workspace policy denies (deny_globs) fails the apply step closed', async () => {
    const ws = fixtureWorkspace()
    // The M16 deny globs ride .vexel/policy.toml (the guard reads them at
    // resolve time, not the loadConfig seam).
    fs.mkdirSync(path.join(ws.root, '.vexel'), { recursive: true })
    fs.writeFileSync(path.join(ws.root, '.vexel', 'policy.toml'), 'deny_globs = ["secrets/**"]\n')
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG })
    const denyPatch = ['--- /dev/null', '+++ b/secrets/leak.txt', '@@ -0,0 +1,1 @@', '+token'].join(
      '\n'
    )
    const res = (await runPatch(host, ws, denyPatch, { idempotencyKey: 'm82-deny-1' })) as {
      ok: boolean
      status: string
      steps: Array<{ name: string; status: string; detail?: string }>
    }
    expect(res.ok).toBe(false)
    expect(res.steps[0]?.status).toBe('failed')
    expect(res.steps[0]?.detail).toContain('secrets/leak.txt')
  })
})

describe('M82 idempotent re-run + resume — "Pipeline resumable after browser restart"', () => {
  it('a replayed idempotencyKey returns the recorded result without re-applying', async () => {
    const ws = fixtureWorkspace()
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG })
    const first = (await runPatch(host, ws, MODIFY_PATCH, {
      verify: ['verify_fail'],
      idempotencyKey: 'm82-replay-key',
    })) as PipelineRunShape
    // The revert restored the file; a naive re-run would re-apply it.
    const second = (await call(host, 'patch.pipeline.run', {
      ws: 'ws-test',
      patch: MODIFY_PATCH,
      preset: 'apply-only',
      onFailure: 'revert',
      verify: ['verify_fail'],
      confirm: true,
      idempotencyKey: 'm82-replay-key',
    })) as PipelineRunShape
    expect(second.id).toBe(first.id)
    expect(second.status).toBe(first.status)
    expect(second.steps).toEqual(first.steps)
    // Nothing re-applied: the file still holds the original bytes.
    expect(fs.readFileSync(path.join(ws.root, 'a.txt'), 'utf8')).toBe('original bytes\n')
  })

  it('patch.pipeline.status answers the recorded run (found / not found)', async () => {
    const ws = fixtureWorkspace()
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG })
    const miss = (await call(host, 'patch.pipeline.status', { id: 'never-ran' })) as {
      ok: boolean
      found: boolean
    }
    expect(miss).toEqual({ ok: true, found: false })
    await runPatch(host, ws, MODIFY_PATCH, {
      verify: ['verify_ok'],
      idempotencyKey: 'm82-status-1',
    })
    const hit = (await call(host, 'patch.pipeline.status', { id: 'm82-status-1' })) as {
      ok: boolean
      found: boolean
      result?: PipelineRunShape
    }
    expect(hit.ok).toBe(true)
    expect(hit.found).toBe(true)
    expect(hit.result?.id).toBe('m82-status-1')
    expect(hit.result?.steps.length).toBeGreaterThan(0)
  })
})

describe('M82 pipeline surface — events, audit, format step', () => {
  it('emits one patch.pipeline.step event per completed step', async () => {
    const ws = fixtureWorkspace()
    const broker: CompanionEventBroker = createEventBroker()
    const seen: Array<{ name: string; payload: unknown }> = []
    broker.subscribe((name, payload) => seen.push({ name, payload }))
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG, events: broker })
    await runPatch(host, ws, MODIFY_PATCH, {
      verify: ['verify_ok'],
      idempotencyKey: 'm82-events-1',
    })
    const stepEvents = seen.filter((e) => e.name === 'patch.pipeline.step')
    expect(stepEvents.length).toBe(2)
    expect(stepEvents.map((e) => (e.payload as { step: { name: string } }).step.name)).toEqual([
      'apply',
      "verify 'verify_ok'",
    ])
  })

  it('records the audited patch.pipeline.run action in the M75 chain', async () => {
    const ws = fixtureWorkspace()
    const stateDir = tempDir('vexel-m82-audit-')
    cleanups.push(() => fs.rmSync(stateDir, { recursive: true, force: true }))
    const audit: AuditStore = createAuditStore({
      file: path.join(stateDir, 'audit.jsonl'),
    })
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG, audit })
    await runPatch(host, ws, MODIFY_PATCH, { verify: ['verify_ok'], idempotencyKey: 'm82-audit-1' })
    const tail = await audit.tail({ limit: 5 })
    const entry = tail.entries.find((e) => e.action === 'patch.pipeline.run')
    expect(entry).toBeDefined()
    expect(entry?.action).toBe('patch.pipeline.run')
    expect(entry?.outcome).toBe('ok')
  })

  it('the default preset includes the format step (skipped for .txt — no tool, a hint not a failure)', async () => {
    const ws = fixtureWorkspace()
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG })
    const res = (await call(host, 'patch.pipeline.run', {
      ws: 'ws-test',
      patch: MODIFY_PATCH,
      // default preset: apply → format
      onFailure: 'keep',
      confirm: true,
      idempotencyKey: 'm82-format-1',
    })) as PipelineRunShape
    const formatStep = res.steps.find((s) => s.kind === 'format')
    expect(formatStep).toBeDefined()
    expect(['ok', 'skipped']).toContain(formatStep?.status)
    expect(res.ok).toBe(true)
  })

  it('refuses to run without confirm: true (the run IS the M17 confirmation)', async () => {
    const ws = fixtureWorkspace()
    const host = hostFor({ workspaces: [ws.record], loadConfig: () => CONFIG })
    await expect(
      call(host, 'patch.pipeline.run', {
        ws: 'ws-test',
        patch: MODIFY_PATCH,
        idempotencyKey: 'm82-noconfirm-1',
      })
    ).rejects.toMatchObject({ code: 'E_INVALID' })
  })
})
