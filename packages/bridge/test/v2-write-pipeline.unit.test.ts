/**
 * M17 (milestones/M17.md) — safe write pipeline: preview, confirm, atomic,
 * undoable (bridge half).
 *
 * Acceptance criteria pinned here, quoted from milestones/M17.md:
 *   "Kill -9 during write leaves either old or new content, never partial
 *    (crash test)."
 *   "Undo restores bytes exactly."
 *   "Security: AI-suggested `.git/hooks/pre-commit` denied on both
 *    transports."
 *   "Overwriting an existing file always shows a diff and requires
 *    confirmation." (bridge wire: /v1/fs/write answers needs-confirm)
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fc from 'fast-check'

import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
} from '@vexel/core'
import { atomicWriteFile, WriteJournal, WritePipeline } from '../src/v2/write-pipeline.ts'
import { FsGuard } from '../src/v2/workspaces.ts'

const execFileP = promisify(execFile)

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

describe('M17 atomicWriteFile — temp + fsync + rename in the same directory', () => {
  it('creates and overwrites files, preserving the existing mode', async () => {
    const dir = tmpDir('vexel-m17-atomic-')
    const target = path.join(dir, 'out.ts')
    await atomicWriteFile(target, 'v1\n')
    await fsPromises.chmod(target, 0o640)
    await atomicWriteFile(target, 'v2\n')
    expect(await fsPromises.readFile(target, 'utf8')).toBe('v2\n')
    expect((await fsPromises.stat(target)).mode & 0o777).toBe(0o640)
    // No temp leftovers in the directory.
    expect(fs.readdirSync(dir).filter((f) => f.includes('vexel-tmp'))).toEqual([])
  })

  it('leaves the old content intact and removes the temp file when rename fails', async () => {
    const dir = tmpDir('vexel-m17-rename-fail-')
    const target = path.join(dir, 'out.ts')
    await atomicWriteFile(target, 'old bytes\n')
    const failing = async (): Promise<void> => {
      throw new Error('rename refused (injected)')
    }
    await expect(
      atomicWriteFile(target, 'new bytes\n', {
        io: { rename: failing },
      })
    ).rejects.toThrow(/rename refused/)
    expect(await fsPromises.readFile(target, 'utf8')).toBe('old bytes\n')
    expect(fs.readdirSync(dir).filter((f) => f.includes('vexel-tmp'))).toEqual([])
  })

  it('crash test: kill -9 between the temp write and the rename leaves the OLD content', async () => {
    const dir = tmpDir('vexel-m17-crash-')
    const target = path.join(dir, 'out.ts')
    const oldContent = 'the old content\n'.repeat(400)
    await fsPromises.writeFile(target, oldContent)
    const marker = path.join(dir, 'rename-reached.marker')
    const script = path.join(dir, 'crash-child.mjs')
    const repoGuard = path.resolve(import.meta.dirname, '../src/v2/write-pipeline.ts')
    fs.writeFileSync(
      script,
      [
        "import fsPromises from 'node:fs/promises'",
        "import fsSync from 'node:fs'",
        `import { atomicWriteFile } from ${JSON.stringify(repoGuard)}`,
        'const [target, marker] = process.argv.slice(2)',
        'fsPromises.rename = async () => {',
        '  fsSync.writeFileSync(marker, "temp-written")',
        '  await new Promise(() => {})',
        '}',
        `await atomicWriteFile(target, ${JSON.stringify('new content'.repeat(90000))})`,
      ].join('\n')
    )
    const child = execFileP(process.execPath, [script, target, marker], {
      cwd: path.resolve(import.meta.dirname, '..'),
    })
    // The child is SIGKILLed below — attach the rejection handler NOW so
    // the expected failure never surfaces as an unhandled rejection.
    const childDone = child.catch(() => {})
    const childProcess = (child as unknown as { child: { kill: (sig: string) => boolean } }).child
    for (let i = 0; i < 200 && !fs.existsSync(marker); i++) {
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(fs.existsSync(marker)).toBe(true)
    childProcess.kill('SIGKILL')
    await childDone
    // The invariant: the target still carries the old bytes, never a mix.
    expect(await fsPromises.readFile(target, 'utf8')).toBe(oldContent)
    // A crashed attempt may leave the fully-written temp file behind; it is
    // a distinct name, never a partial target.
    const leftovers = fs.readdirSync(dir).filter((f) => f.includes('vexel-tmp'))
    expect(leftovers.length).toBe(1)
    await fsPromises.rm(dir, { recursive: true, force: true })
  })
})

describe('M17 WriteJournal — undo restores bytes exactly (property)', () => {
  it('undo(write) restores the previous bytes; undo(create) removes the file', async () => {
    const dir = tmpDir('vexel-m17-journal-')
    const journal = new WriteJournal({ dir, root: dir, now: () => 1_000_000 })
    const target = path.join(dir, 'file.txt')
    await fsPromises.writeFile(target, 'before-bytes')
    const rec = await journal.record({
      relPath: 'file.txt',
      before: 'before-bytes',
      after: 'after-bytes',
    })
    await fsPromises.writeFile(target, 'after-bytes')
    const undone = await journal.undo(rec.id)
    expect(undone.restored).toBe('previous')
    expect(await fsPromises.readFile(target, 'utf8')).toBe('before-bytes')

    const rec2 = await journal.record({ relPath: 'created.txt', before: null, after: 'created' })
    await fsPromises.writeFile(path.join(dir, 'created.txt'), 'created')
    const undone2 = await journal.undo(rec2.id)
    expect(undone2.restored).toBe('deleted')
    expect(fs.existsSync(path.join(dir, 'created.txt'))).toBe(false)
    await fsPromises.rm(dir, { recursive: true, force: true })
  })

  it('property: write-then-undo is the identity on arbitrary content', async () => {
    const dir = tmpDir('vexel-m17-prop-')
    const journal = new WriteJournal({ dir, root: dir, now: () => 2_000_000 })
    const target = path.join(dir, 'prop.txt')
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 0, maxLength: 600 }),
        fc.string({ minLength: 0, maxLength: 600 }),
        async (before, after) => {
          await fsPromises.writeFile(target, before)
          const rec = await journal.record({ relPath: 'prop.txt', before, after })
          await fsPromises.writeFile(target, after)
          await journal.undo(rec.id)
          expect(await fsPromises.readFile(target, 'utf8')).toBe(before)
        }
      ),
      { numRuns: 30 }
    )
    await fsPromises.rm(dir, { recursive: true, force: true })
  })

  it('rejects journal ids that are not plain file names (no traversal)', async () => {
    const dir = tmpDir('vexel-m17-traversal-')
    const journal = new WriteJournal({ dir, root: dir })
    await expect(journal.undo('../escape')).rejects.toThrow(/journal id/)
    await expect(journal.undo('sub/dir/id')).rejects.toThrow(/journal id/)
    await fsPromises.rm(dir, { recursive: true, force: true })
  })
})

describe('M17 WritePipeline — plan → confirm → undo against a real workspace', () => {
  let wsRoot: string
  let guard: FsGuard
  let pipeline: WritePipeline

  beforeAll(() => {
    wsRoot = tmpDir('vexel-m17-ws-')
    fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true })
    fs.writeFileSync(path.join(wsRoot, 'src', 'app.ts'), 'const version = 1\n')
    guard = new FsGuard({ workspaces: [{ id: 'w-ws', name: 'ws', path: wsRoot }] })
    pipeline = new WritePipeline({ guard })
  })

  it('allows a clean create, writes atomically and journals it for undo', async () => {
    const res = await pipeline.plan('w-ws', 'src/new.ts', 'export const n = 1\n')
    expect(res.verdict).toBe('allow')
    if (res.verdict !== 'allow') return
    expect(res.bytes).toBe('export const n = 1\n'.length)
    expect(fs.readFileSync(path.join(wsRoot, 'src', 'new.ts'), 'utf8')).toBe('export const n = 1\n')
    const undone = await pipeline.undo('w-ws', res.journalId)
    expect(undone.ok).toBe(true)
    expect(undone.ok && undone.restored).toBe('deleted')
    expect(fs.existsSync(path.join(wsRoot, 'src', 'new.ts'))).toBe(false)
  })

  it('needs confirmation for an overwrite, showing a diff, and never writes', async () => {
    const res = await pipeline.plan('w-ws', 'src/app.ts', 'const version = 2\n')
    expect(res.verdict).toBe('needs-confirm')
    if (res.verdict !== 'needs-confirm') return
    expect(res.diff).toContain('-const version = 1')
    expect(res.diff).toContain('+const version = 2')
    expect(fs.readFileSync(path.join(wsRoot, 'src', 'app.ts'), 'utf8')).toBe('const version = 1\n')
    const applied = await pipeline.confirm(res.planId)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(fs.readFileSync(path.join(wsRoot, 'src', 'app.ts'), 'utf8')).toBe('const version = 2\n')
    const undone = await pipeline.undo('w-ws', applied.journalId)
    expect(undone.ok).toBe(true)
    expect(undone.ok && undone.restored).toBe('previous')
    expect(fs.readFileSync(path.join(wsRoot, 'src', 'app.ts'), 'utf8')).toBe('const version = 1\n')
  })

  it('confirm answers 404-class failure for unknown or expired plans', async () => {
    const bad = await pipeline.confirm('nope')
    expect(bad.ok).toBe(false)
  })

  it('denies the M17 security case on the pipeline level (deny reasons carried)', async () => {
    const hook = await pipeline.plan('w-ws', '.git/hooks/pre-commit', '#!/bin/sh\n')
    expect(hook.verdict).toBe('deny')
    if (hook.verdict !== 'deny') return
    expect(hook.reasons.join(' ')).toMatch(/deny/)
    expect(fs.existsSync(path.join(wsRoot, '.git', 'hooks', 'pre-commit'))).toBe(false)
  })

  it('unknown workspace plans are denied with the unknown-workspace reason', async () => {
    const res = await pipeline.plan('w-ghost', 'src/x.ts', 'x\n')
    expect(res.verdict).toBe('deny')
    if (res.verdict !== 'deny') return
    expect(res.reasons.join(' ')).toMatch(/w-ghost|workspace/i)
  })

  it('a readonly workspace policy denies writes before any plan is stored', async () => {
    const roRoot = tmpDir('vexel-m17-ro-')
    fs.mkdirSync(path.join(roRoot, '.vexel'), { recursive: true })
    fs.writeFileSync(path.join(roRoot, '.vexel', 'policy.toml'), 'readonly = true\n')
    const roGuard = new FsGuard({ workspaces: [{ id: 'w-ro', name: 'ro', path: roRoot }] })
    const roPipeline = new WritePipeline({ guard: roGuard })
    const res = await roPipeline.plan('w-ro', 'x.ts', 'x\n')
    expect(res.verdict).toBe('deny')
    if (res.verdict !== 'deny') return
    expect(res.reasons.join(' ')).toMatch(/readonly/i)
    await fsPromises.rm(roRoot, { recursive: true, force: true })
  })
})

// ---------------------------------------------------------------------------
// Route seam: /v1/fs/write answers the verdict, /v1/fs/write/confirm and
// /v1/fs/undo apply or roll it back; the legacy alias keeps its wire shape.
// ---------------------------------------------------------------------------

const OWN_ORIGIN = 'chrome-extension://m17-suite-owned'
const KEY_ID = 'k3333333333333331'
const KEY_SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const PAIRED_KEY = { keyId: KEY_ID, secret: KEY_SECRET, createdAt: Date.now() }

async function signHeaders(
  method: 'GET' | 'POST',
  urlPath: string,
  body: string | undefined
): Promise<Record<string, string>> {
  const ts = Date.now()
  const nonce = 'nonce-' + Math.random().toString(36).slice(2)
  const bodyHash = await sha256Hex(body ?? '')
  const canonical = canonicalSigningString(method, urlPath, bodyHash, ts, nonce)
  const material = await deriveBridgeSigningKey(KEY_SECRET, KEY_ID)
  const signature = await signBridgeRequest(await importHmacKey(material), canonical)
  return {
    'X-Vexel-Key-Id': KEY_ID,
    'X-Vexel-Timestamp': String(ts),
    'X-Vexel-Nonce': nonce,
    'X-Vexel-Signature': signature,
  }
}

async function callSigned(
  base: string,
  method: 'GET' | 'POST',
  p: string,
  body?: string,
  legacyBearer?: boolean
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = { Origin: OWN_ORIGIN }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (legacyBearer) headers.Authorization = 'Bearer bearer-legacy-token'
  else Object.assign(headers, await signHeaders(method, p, body))
  const init: RequestInit = { method, headers }
  if (method === 'POST' && body !== undefined) init.body = body
  const res = await fetch(base + p, init)
  const text = await res.text()
  return { status: res.status, json: JSON.parse(text) as Record<string, unknown> }
}

describe('M17 routes — /v1/fs/write confirm flow and the legacy alias', () => {
  let wsRoot: string
  let base: string
  let close: () => Promise<void>

  beforeAll(async () => {
    wsRoot = tmpDir('vexel-m17-routes-')
    fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true })
    fs.writeFileSync(path.join(wsRoot, 'src', 'app.ts'), 'const version = 1\n')
    const { createServer } = await import('../src/v2/router.ts')
    const server = createServer({
      workspaces: [{ id: 'w-rt', name: 'rt', path: wsRoot }],
      token: 'bearer-legacy-token',
      pinnedOrigins: [OWN_ORIGIN],
      pairedKeys: [PAIRED_KEY],
      legacyPaths: true,
      log: () => {},
    })
    const port = await server.listen(0)
    base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
    close = () => server.close()
  })

  afterAll(async () => {
    await close()
  })

  it('create writes immediately and returns the journal id', async () => {
    const body = JSON.stringify({ ws: 'w-rt', relPath: 'src/new.ts', content: 'new file\n' })
    const res = await callSigned(base, 'POST', '/v1/fs/write', body)
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    expect(typeof res.json.journalId).toBe('string')
    expect(fs.readFileSync(path.join(wsRoot, 'src', 'new.ts'), 'utf8')).toBe('new file\n')
  })

  it('overwrite answers needs-confirm with a diff and does NOT touch the file', async () => {
    const body = JSON.stringify({
      ws: 'w-rt',
      relPath: 'src/app.ts',
      content: 'const version = 2\n',
    })
    const res = await callSigned(base, 'POST', '/v1/fs/write', body)
    expect(res.status).toBe(200)
    expect(res.json.status).toBe('needs-confirm')
    expect(typeof res.json.planId).toBe('string')
    expect(String(res.json.diff)).toContain('-const version = 1')
    expect(String(res.json.diff)).toContain('+const version = 2')
    expect(fs.readFileSync(path.join(wsRoot, 'src', 'app.ts'), 'utf8')).toBe('const version = 1\n')

    const confirmBody = JSON.stringify({ planId: res.json.planId })
    const confirmed = await callSigned(base, 'POST', '/v1/fs/write/confirm', confirmBody)
    expect(confirmed.status).toBe(200)
    expect(confirmed.json.ok).toBe(true)
    expect(typeof confirmed.json.journalId).toBe('string')
    expect(fs.readFileSync(path.join(wsRoot, 'src', 'app.ts'), 'utf8')).toBe('const version = 2\n')

    const undoBody = JSON.stringify({ ws: 'w-rt', journalId: confirmed.json.journalId })
    const undone = await callSigned(base, 'POST', '/v1/fs/undo', undoBody)
    expect(undone.status).toBe(200)
    expect(undone.json.restored).toBe('previous')
    expect(fs.readFileSync(path.join(wsRoot, 'src', 'app.ts'), 'utf8')).toBe('const version = 1\n')
  })

  it('confirm for an unknown plan is 404; undo for an unknown journal id is 404', async () => {
    const confirm = await callSigned(
      base,
      'POST',
      '/v1/fs/write/confirm',
      JSON.stringify({ planId: 'ghost' })
    )
    expect(confirm.status).toBe(404)
    const undo = await callSigned(
      base,
      'POST',
      '/v1/fs/undo',
      JSON.stringify({ journalId: 'ghost' })
    )
    expect(undo.status).toBe(404)
  })

  it('AI-suggested .git/hooks/pre-commit is denied on the v2 transport (403)', async () => {
    const body = JSON.stringify({
      ws: 'w-rt',
      relPath: '.git/hooks/pre-commit',
      content: '#!/bin/sh\n',
    })
    const res = await callSigned(base, 'POST', '/v1/fs/write', body)
    expect(res.status).toBe(403)
    expect(res.json.error).toBe('E_DENIED')
  })

  it('the same denial on the legacy transport keeps its wire code (no silent fallback)', async () => {
    const body = JSON.stringify({ relPath: '.git/hooks/pre-commit', content: '#!/bin/sh\n' })
    const res = await callSigned(base, 'POST', '/write-file', body, true)
    expect(res.status).toBe(403)
    expect(res.json.error).toBe('E_POLICY')
    expect(fs.existsSync(path.join(wsRoot, '.git', 'hooks', 'pre-commit'))).toBe(false)
  })

  it('the legacy alias keeps its byte-identical wire shape on overwrite', async () => {
    const body = JSON.stringify({ relPath: 'src/legacy.ts', content: 'legacy v1\n' })
    const created = await callSigned(base, 'POST', '/write-file', body, true)
    expect(created.status).toBe(200)
    expect(created.json).toEqual({
      ok: true,
      relPath: 'src/legacy.ts',
      bytes: 'legacy v1\n'.length,
    })
    const overwritten = await callSigned(
      base,
      'POST',
      '/write-file',
      JSON.stringify({ relPath: 'src/legacy.ts', content: 'legacy v2\n' }),
      true
    )
    expect(overwritten.status).toBe(200)
    expect(overwritten.json).toEqual({
      ok: true,
      relPath: 'src/legacy.ts',
      bytes: 'legacy v2\n'.length,
    })
    expect(fs.readFileSync(path.join(wsRoot, 'src', 'legacy.ts'), 'utf8')).toBe('legacy v2\n')
  })
})
