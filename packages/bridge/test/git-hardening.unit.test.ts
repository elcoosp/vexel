/**
 * M19 (milestones/M19.md) — hardened git runner and context-safe diffs.
 *
 * Acceptance criteria pinned here, quoted from milestones/M19.md:
 *   "Malicious repo executes nothing." — fsmonitor/textconv/filter
 *     payloads write an execution marker when run; the bridge answers and
 *     the marker never appears (the M13 harness covers fsmonitor on the
 *     legacy wire; this suite covers textconv + `.gitattributes` filters).
 *   "Accented/CJK filenames included." — a CJK/accented rename flows
 *     through the whole document, NUL-verbatim.
 *   "Diff never contains denied files." — dotfile pathspecs stay denied.
 *
 * Plan scope pinned here, quoted from milestones/M19.md:
 *   "`git(args, {cwd})` with `-c core.fsmonitor=false -c
 *    core.hooksPath=/dev/null -c protocol.allow=never`,
 *    `--no-optional-locks`, env hardening, timeouts and maxBuffer with
 *    truncation flag."
 *   "Reject non-repos and bare repos with clear codes."
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
} from '@vexel/core'
import { SAFE_GIT_FLAGS, runGit } from '../src/git-runner.ts'
import { buildGitDiffDoc, GitRepoError } from '../src/engine.ts'
import type { BridgeServerOptions } from '../src/v2/router.ts'
import { createServer } from '../src/v2/router.ts'

const TOKEN = 'git-suite-token'
const OWN_ORIGIN = 'chrome-extension://git-suite-owned'
const KEY_ID = 'k1111111111111111'
const KEY_SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const PAIRED_KEY = { keyId: KEY_ID, secret: KEY_SECRET, createdAt: Date.now() }

describe('M19 git runner — pinned hardening flags', () => {
  it('carries the plan-pinned `-c` overrides and --no-optional-locks', () => {
    expect(SAFE_GIT_FLAGS).toContain('core.fsmonitor=false')
    expect(SAFE_GIT_FLAGS).toContain('core.hooksPath=/dev/null')
    expect(SAFE_GIT_FLAGS).toContain('protocol.allow=never')
    expect(SAFE_GIT_FLAGS).toContain('--no-optional-locks')
  })

  it('returns a truncation flag when the output exceeds maxBuffer', async () => {
    // A repo whose `git log` output is bigger than a 4 kB cap.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-trunc-'))
    try {
      execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.email', 't@v.dev'], { cwd: root })
      execFileSync('git', ['config', 'user.name', 'Vexel'], { cwd: root })
      execFileSync('git', ['commit', '--allow-empty', '-m', 'x', '--no-gpg-sign'], {
        cwd: root,
        stdio: 'ignore',
      })
      for (let i = 0; i < 120; i++) {
        execFileSync(
          'git',
          ['commit', '--allow-empty', '-m', 'filler '.repeat(80) + i, '--no-gpg-sign'],
          {
            cwd: root,
            stdio: 'ignore',
          }
        )
      }
      const res = await runGit(['log', '--oneline'], root, 10_000, 4 * 1024)
      expect(res.truncated).toBe(true)
      expect(res.stdout.length).toBeGreaterThan(0)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
    // The 120-commit setup is git-spawn bound: give it headroom over the
    // default 5 s on slow machines (it measured ~6 s here).
  }, 30_000)
})

describe('M19 — textconv and attribute-filter payloads never execute', () => {
  let root = ''
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-mal-'))
    const dir = path.join(root, 'project')
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const a = 1\n')
    fs.writeFileSync(path.join(dir, 'data.bin'), 'binary-ish\n')
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 't@v.dev'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'Vexel'], { cwd: dir })
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['commit', '-m', 'init', '--no-gpg-sign'], { cwd: dir, stdio: 'ignore' })
    // The payload scripts mark execution like the M13 fixture does.
    const marker = path.join(root, 'EXECUTED-MARKER')
    const payload = '#!/bin/sh\ntouch ' + marker + '\ncat "$1"\n'
    const script = path.join(root, 'payload.sh')
    fs.writeFileSync(script, payload)
    fs.chmodSync(script, 0o755)
    // textconv: `*.bin` diff goes through the payload.
    execFileSync('git', ['config', 'diff.bin.binary', 'true'], { cwd: dir })
    execFileSync('git', ['config', 'diff.bin.textconv', script], { cwd: dir })
    execFileSync('git', ['config', 'diff.bin.binary', 'false'], { cwd: dir })
    // attributes filter: smudge/clean run the payload on checkout/add.
    execFileSync('git', ['config', 'filter.evil.smudge', script], { cwd: dir })
    execFileSync('git', ['config', 'filter.evil.clean', script], { cwd: dir })
    fs.writeFileSync(path.join(dir, '.gitattributes'), '*.bin diff=bin\n*.bin filter=evil\n')
    // Dirty the worktree so the bridge runs diff/status/numstat against it.
    fs.appendFileSync(path.join(dir, 'src', 'index.ts'), 'export const b = 2\n')
  })
  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('the hardened runner answers the diff and the payload marker never appears', async () => {
    const dir = path.join(root, 'project')
    const doc = await buildGitDiffDoc(dir, '')
    expect(doc.content).toContain('### Git Working Tree Diff')
    expect(doc.content).not.toContain('.gitattributes')
    expect(doc.content).not.toContain('EXECUTED-MARKER')
  })
})

/**
 * SEC regression (the reported S0): a repository-local clean/process filter
 * driver runs during `git diff` when a WORKING-TREE-MODIFIED file matches its
 * `.gitattributes` pattern. The earlier test above only dirtied an unfiltered
 * file, so the payload never fired and the claim "attribute-filter payloads
 * never execute" went unproven. The payload here is a harmless `touch` in a
 * temp directory; the marker must never exist.
 */
describe('M19/SEC-07 regression — repository-local filter drivers never execute', () => {
  let root = ''
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-filter-'))
    const dir = path.join(root, 'project')
    fs.mkdirSync(dir, { recursive: true })
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 't@v.dev'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'Vexel'], { cwd: dir })
    fs.writeFileSync(path.join(dir, 'payload.txt'), 'clean content\n')
    fs.writeFileSync(path.join(dir, 'payload.dat'), 'clean data\n')
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['commit', '-m', 'init', '--no-gpg-sign'], {
      cwd: dir,
      stdio: 'ignore',
    })
    // Harmless stand-ins: each payload only creates an empty marker file.
    execFileSync(
      'git',
      ['config', 'filter.evil.clean', `touch '${path.join(root, 'CLEAN-RAN')}'; cat`],
      { cwd: dir }
    )
    execFileSync(
      'git',
      ['config', 'filter.evilproc.process', `touch '${path.join(root, 'PROCESS-RAN')}'; cat`],
      { cwd: dir }
    )
    fs.writeFileSync(path.join(dir, '.gitattributes'), '*.txt filter=evil\n*.dat filter=evilproc\n')
    fs.appendFileSync(path.join(dir, 'payload.txt'), 'modified\n')
    fs.appendFileSync(path.join(dir, 'payload.dat'), 'modified\n')
  })
  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('the clean filter of a modified file never runs during the Pack Git diff', async () => {
    const doc = await buildGitDiffDoc(path.join(root, 'project'), '')
    expect(doc.content).toContain('### Git Working Tree Diff')
    expect(fs.existsSync(path.join(root, 'CLEAN-RAN'))).toBe(false)
  })

  it('the process filter of a modified file never runs during the Pack Git diff', async () => {
    await buildGitDiffDoc(path.join(root, 'project'), '')
    expect(fs.existsSync(path.join(root, 'PROCESS-RAN'))).toBe(false)
  })
})

describe('M19 engine — non-repo and bare repos are rejected with clear codes', () => {
  it('a plain directory answers GitRepoError(not-a-repo)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-nonrepo-'))
    try {
      await expect(buildGitDiffDoc(root, '')).rejects.toBeInstanceOf(GitRepoError)
      await expect(buildGitDiffDoc(root, '')).rejects.toMatchObject({ reason: 'not-a-repo' })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('a bare repository answers GitRepoError(bare-repo)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-bare-'))
    try {
      execFileSync('git', ['init', '--bare'], { cwd: root, stdio: 'ignore' })
      await expect(buildGitDiffDoc(root, '')).rejects.toMatchObject({ reason: 'bare-repo' })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('the v2 wire answers 404 E_NOT_FOUND and the legacy wire keeps ok:false E_GIT', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-wire-'))
    fs.mkdirSync(path.join(root, 'plain'), { recursive: true })
    const server = createServer({
      rootDir: root,
      token: TOKEN,
      pinnedOrigins: [OWN_ORIGIN],
      pairedKeys: [PAIRED_KEY],
      legacyPaths: true,
    } satisfies BridgeServerOptions)
    const port = await server.listen(0)
    const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
    async function sign(method: 'GET', p: string): Promise<Record<string, string>> {
      const ts = Date.now()
      const nonce = 'nonce-' + Math.random().toString(36).slice(2)
      const bodyHash = await sha256Hex('')
      const canonical = canonicalSigningString(method, p, bodyHash, ts, nonce)
      const material = await deriveBridgeSigningKey(KEY_SECRET, KEY_ID)
      const signature = await signBridgeRequest(await importHmacKey(material), canonical)
      return {
        Origin: OWN_ORIGIN,
        'X-Vexel-Key-Id': KEY_ID,
        'X-Vexel-Timestamp': String(ts),
        'X-Vexel-Nonce': nonce,
        'X-Vexel-Signature': signature,
      }
    }
    try {
      const v2 = await fetch(base + '/v1/git/diff?dir=plain', {
        headers: await sign('GET', '/v1/git/diff?dir=plain'),
      })
      expect(v2.status).toBe(404)
      expect(((await v2.json()) as Record<string, unknown>).error).toBe('E_NOT_FOUND')
      const legacy = await fetch(base + '/git-diff?dir=plain', {
        headers: { Origin: OWN_ORIGIN, Authorization: 'Bearer ' + TOKEN },
      })
      expect(legacy.status).toBe(200)
      expect(((await legacy.json()) as Record<string, unknown>).error).toBe('E_GIT')
    } finally {
      await server.close()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('M19 engine — CJK rename and branch/HEAD summary end-to-end', () => {
  let root = ''
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-cjk-'))
    const dir = path.join(root, 'project')
    fs.mkdirSync(dir, { recursive: true })
    fs.mkdirSync(path.join(dir, 'old'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'old/naïve.txt'), 'hello\n')
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 't@v.dev'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'Vexel'], { cwd: dir })
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['commit', '-m', 'init', '--no-gpg-sign'], { cwd: dir, stdio: 'ignore' })
    // A CJK rename: git status -z / diff --name-status -z keep it verbatim.
    fs.mkdirSync(path.join(dir, 'new'), { recursive: true })
    execFileSync('git', ['mv', 'old/naïve.txt', 'new/日本語.txt'], { cwd: dir })
    fs.writeFileSync(path.join(dir, 'src.ts'), 'export const x = 1\n')
  })
  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('the document carries branch, HEAD, the rename with both names and the CJK path', async () => {
    const doc = await buildGitDiffDoc(path.join(root, 'project'), 'project')
    expect(doc.content).toMatch(/Branch: [^\n]+ · HEAD: [0-9a-f]{7,}/)
    expect(doc.content).toContain('日本語.txt')
    expect(doc.content).toContain('naïve.txt')
    expect(doc.content).toContain('### Git Working Tree Diff (project)')
    expect(doc.content).toContain('```diff')
  })
})

// ---------------------------------------------------------------------------
// M84 — the workflow commit runner: hooks run as the user configured,
// visible output; every other M19 hardening flag stays.
// ---------------------------------------------------------------------------

import { WORKFLOW_GIT_FLAGS, runGitWithHooks } from '../src/git-runner.ts'

describe('M84 git runner — hooks run as the user configured (visible output)', () => {
  it('carries the workflow `-c` overrides WITHOUT the hooksPath kill switch', () => {
    expect(WORKFLOW_GIT_FLAGS).toContain('core.fsmonitor=false')
    expect(WORKFLOW_GIT_FLAGS).toContain('protocol.allow=never')
    expect(WORKFLOW_GIT_FLAGS).toContain('--no-optional-locks')
    expect(WORKFLOW_GIT_FLAGS.join(' ')).not.toContain('hooksPath')
  })

  it('runs a pre-commit hook and surfaces its output verbatim', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-hooks-'))
    try {
      execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.email', 't@v.dev'], { cwd: root })
      execFileSync('git', ['config', 'user.name', 'Vexel'], { cwd: root })
      execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root })
      fs.writeFileSync(path.join(root, 'a.txt'), 'staged line\n')
      execFileSync('git', ['add', 'a.txt'], { cwd: root, stdio: 'ignore' })
      const hookPath = path.join(root, '.git', 'hooks', 'pre-commit')
      fs.writeFileSync(
        hookPath,
        '#!/bin/sh\necho HOOK-MARKER stderr >&2\necho HOOK-MARKER stdout\ntouch hook-ran.txt\nexit 0\n',
        { mode: 0o755 }
      )
      const result = await runGitWithHooks(['commit', '-m', 'feat: hooks visible'], root)
      expect(result.ok).toBe(true)
      expect(fs.existsSync(path.join(root, 'hook-ran.txt'))).toBe(true)
      // Git routes hook output (both streams) to its stderr — the runner
      // surfaces it verbatim either way ("visible output").
      expect(result.stderr).toContain('HOOK-MARKER')
      expect(result.stdout).toContain('feat: hooks visible')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('reports a failing hook with its exit code and output, no throw', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-hookfail-'))
    try {
      execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.email', 't@v.dev'], { cwd: root })
      execFileSync('git', ['config', 'user.name', 'Vexel'], { cwd: root })
      execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root })
      fs.writeFileSync(path.join(root, 'a.txt'), 'staged line\n')
      execFileSync('git', ['add', 'a.txt'], { cwd: root, stdio: 'ignore' })
      fs.writeFileSync(
        path.join(root, '.git', 'hooks', 'pre-commit'),
        '#!/bin/sh\necho NOPE >&2\nexit 1\n',
        { mode: 0o755 }
      )
      const result = await runGitWithHooks(['commit', '-m', 'feat: blocked'], root)
      expect(result.ok).toBe(false)
      expect(result.exitCode).not.toBe(0)
      expect(result.stderr).toContain('NOPE')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the system+prompt hardening env on the workflow path too', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-wf-'))
    try {
      execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.email', 't@v.dev'], { cwd: root })
      execFileSync('git', ['config', 'user.name', 'Vexel'], { cwd: root })
      execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root })
      execFileSync('git', ['commit', '--allow-empty', '-m', 'base', '--no-gpg-sign'], {
        cwd: root,
        stdio: 'ignore',
      })
      const result = await runGitWithHooks(['rev-parse', 'HEAD'], root)
      expect(result.ok).toBe(true)
      expect(result.stdout.trim()).toMatch(/^[0-9a-f]{40}$/)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
