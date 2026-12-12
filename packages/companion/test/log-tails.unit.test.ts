/**
 * M80 — the companion tail reader and the logs.* service surface.
 *
 * milestones/M80.md: "Tail service with rotation handling and
 * backpressure", "Redaction runs before anything leaves the companion"
 * (the canary pin below), "Rotation never loses lines" (the
 * truncate-and-rewrite pin), and the filter surface (level, regex, time
 * window, dedupe) riding the wire.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readTailWindow } from '../src/tails.ts'
import { createServiceHost } from '../src/services/index.ts'
import { makeSkillsDir, makeWorkspace } from './helpers.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function tempLog(initial: string): { dir: string; abs: string } {
  const dir = fs.mkdtempSync('vexel-tail-')
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const abs = path.join(dir, 'run.log')
  fs.writeFileSync(abs, initial)
  return { dir, abs }
}

describe('M80 readTailWindow — cursor, healing, rotation', () => {
  it('reads complete lines from the cursor and advances it', async () => {
    const log = tempLog('l1\nl2\nl3\n')
    const first = await readTailWindow(log.abs, 0)
    expect(first.records.map((r) => r.text)).toEqual(['l1', 'l2', 'l3'])
    expect(first.cursor).toBe(9)
    expect(first.rotated).toBe(false)
    fs.appendFileSync(log.abs, 'l4\n')
    const second = await readTailWindow(log.abs, first.cursor)
    expect(second.records.map((r) => r.text)).toEqual(['l4'])
    expect(second.cursor).toBe(12)
  })

  it('heals a partial last line instead of emitting it torn', async () => {
    const log = tempLog('complete line\nincompl')
    const first = await readTailWindow(log.abs, 0)
    expect(first.healedPartial).toBe(true)
    expect(first.records.map((r) => r.text)).toEqual(['complete line'])
    // The cursor rewound to the start of the partial line.
    expect(first.cursor).toBe(14)
    fs.appendFileSync(log.abs, 'ete line now\n')
    const second = await readTailWindow(log.abs, first.cursor)
    expect(second.healedPartial).toBe(false)
    expect(second.records.map((r) => r.text)).toEqual(['incomplete line now'])
    expect(second.cursor).toBe(first.cursor + Buffer.byteLength('incomplete line now\n'))
  })

  it('rotation (truncate + rewrite) never loses the new lines', async () => {
    const log = tempLog('old-1\nold-2\nold-3\n')
    const before = await readTailWindow(log.abs, 0)
    expect(before.rotated).toBe(false)
    // newsyslog-style rotation: the file is truncated and rewritten.
    fs.writeFileSync(log.abs, 'new-1\nnew-2\n')
    const after = await readTailWindow(log.abs, before.cursor)
    expect(after.rotated).toBe(true)
    expect(after.records.map((r) => r.text)).toEqual(['new-1', 'new-2'])
    expect(after.cursor).toBe(12)
  })

  it('caps the read at maxBytes and reports truncated windows', async () => {
    const lines = Array.from({ length: 50 }, (_, i) => 'line-' + String(i)).join('\n') + '\n'
    const log = tempLog(lines)
    const res = await readTailWindow(log.abs, 0, { maxLines: 10 })
    expect(res.records.length).toBe(10)
    expect(res.truncated).toBe(true)
    // The newest lines win the window.
    expect(res.records[0]?.text).toBe('line-40')
    expect(res.records[9]?.text).toBe('line-49')
  })
})

describe('M80 logs.* services — guard, ext allowlist, redaction before the wire', () => {
  function hostFor(root: string) {
    return createServiceHost({
      workspaces: [{ id: 'ws-test', name: 'fixture', path: root }],
      skillsDir: makeSkillsDir(),
    })
  }
  function call(
    host: ReturnType<typeof createServiceHost>,
    method: string,
    params?: unknown,
    caps: string[] = ['fs.read', 'fs.write', 'exec', 'git', 'index']
  ): Promise<unknown> {
    return host.dispatch({
      method,
      params: params ?? {},
      caps,
      signal: new AbortController().signal,
    })
  }

  it('tails a workspace log through the guard with filters applied', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    fs.writeFileSync(
      path.join(ws.root, 'run.log'),
      '2026-03-01T10:00:00Z INFO boot\n2026-03-01T10:00:01Z ERROR db down\n2026-03-01T10:00:02Z INFO ok\n'
    )
    const host = hostFor(ws.root)
    const res = (await call(host, 'logs.tail', {
      ws: 'ws-test',
      path: 'run.log',
      levels: ['error'],
    })) as { ok: boolean; records: Array<{ level: string; text: string }>; cursor: number }
    expect(res.ok).toBe(true)
    expect(res.records.length).toBe(1)
    expect(res.records[0]?.level).toBe('error')
    expect(res.records[0]?.text).toBe('2026-03-01T10:00:01Z ERROR db down')
  })

  it('redacts a planted secret BEFORE the response leaves the daemon', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    fs.writeFileSync(
      path.join(ws.root, 'run.log'),
      'credential AWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2 loaded\nall good\n'
    )
    const host = hostFor(ws.root)
    const res = (await call(host, 'logs.tail', { ws: 'ws-test', path: 'run.log' })) as {
      records: Array<{ text: string }>
      secretRedactions: number
    }
    const joined = res.records.map((r) => r.text).join('\n')
    expect(joined).not.toContain('AKIAQZXD4PLNK7ZJBOC2')
    expect(joined).toContain('<REDACTED:')
    expect(res.secretRedactions).toBe(1)
  })

  it('composes the attach snapshot with the summary header and budget meter', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    fs.writeFileSync(
      path.join(ws.root, 'run.log'),
      '2026-03-01T10:00:00Z INFO boot\n2026-03-01T10:00:02Z ERROR boom\n'
    )
    const host = hostFor(ws.root)
    const res = (await call(host, 'logs.attach', {
      ws: 'ws-test',
      path: 'run.log',
      budgetTokens: 4000,
    })) as {
      ok: boolean
      payload: string
      attachTokens: number
      budgetTokens: number
      withinBudget: boolean
      summary: { totalLines: number; keptLines: number }
    }
    expect(res.ok).toBe(true)
    expect(res.payload).toContain('Log tail')
    expect(res.payload).toContain('ERROR boom')
    expect(res.withinBudget).toBe(true)
    expect(res.summary.totalLines).toBe(2)
    expect(res.summary.keptLines).toBe(2)
    expect(res.attachTokens).toBeGreaterThan(0)
  })

  it('denies non-log extensions and traversal with the stable codes', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws.root)
    // The ext allowlist rides the E_DENIED family with the E_PATH sub-code
    // (the fs.read SEC-06 convention).
    await expect(
      call(host, 'logs.tail', { ws: 'ws-test', path: 'src/index.ts' })
    ).rejects.toMatchObject({ code: 'E_DENIED' })
    await expect(
      call(host, 'logs.tail', { ws: 'ws-test', path: '../outside/run.log' })
    ).rejects.toMatchObject({ code: 'E_DENIED' })
    await expect(
      call(host, 'logs.tail', { ws: 'ws-test', path: 'missing.log' })
    ).rejects.toMatchObject({ code: 'E_NOT_FOUND' })
  })

  it('refuses a session without the fs.read capability', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    fs.writeFileSync(path.join(ws.root, 'run.log'), 'hello\n')
    const host = hostFor(ws.root)
    await expect(
      call(host, 'logs.tail', { ws: 'ws-test', path: 'run.log' }, ['exec'])
    ).rejects.toThrow(/requires the fs\.read capability/)
  })
})
