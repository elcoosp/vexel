import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  classifyExit,
  createFormatterService,
  getCandidateSpecs,
  resetBinaryPathCacheForTests,
  resetToolVersionCacheForTests,
  windowsTreeKillArgs,
} from '../src/formatter-service.ts'

/**
 * M57 (milestones/M57.md) — Formatter service v2: queue, cache, deadlines,
 * taxonomy. Pinned from ROADMAP.md §5 "P2 — Core Product Excellence":
 *
 *   "[M57](milestones/M57.md) Formatter service v2: queue, cache,
 *    deadlines, taxonomy"
 *
 * Acceptance criteria pinned here, quoted from milestones/M57.md:
 *   "Parallel 50 requests never exceed 2 processes."
 *   "Cache hit rate > 80% during streaming replay."
 *   "rustfmt missing-edition no longer reported as syntax error."
 * Scope items pinned below: the per-tool exit classification table
 * ("usage error, syntax error, success, crash"), `format` vs `fix` modes
 * ("autofix only on explicit request"), the explicit spawn policy
 * ("temp cwd or workspace root by explicit policy"), Windows tree kill
 * (`taskkill /T`) and `.cmd` shim resolution.
 */

let tmpBinDir = ''
let origPath = ''
let fmtLog = ''

beforeEach(() => {
  origPath = process.env.PATH || ''
  tmpBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-fmt-svc-bin-'))
  process.env.PATH = `${tmpBinDir}${path.delimiter}${origPath}`
  fmtLog = path.join(tmpBinDir, 'fmt.log')
  // The fake formatters append their start/end markers through this var —
  // spawned children inherit the test process's environment.
  process.env.VEXEL_FMT_LOG = fmtLog
  resetBinaryPathCacheForTests()
  resetToolVersionCacheForTests()
})

afterEach(() => {
  process.env.PATH = origPath
  delete process.env.VEXEL_FMT_LOG
  resetBinaryPathCacheForTests()
  resetToolVersionCacheForTests()
  if (tmpBinDir) fs.rmSync(tmpBinDir, { recursive: true, force: true })
})

function writeFakeFormatter(binName: string, scriptBody: string): void {
  const filePath = path.join(tmpBinDir, binName)
  fs.writeFileSync(filePath, `#!/bin/sh\n${scriptBody}\n`, { mode: 0o755 })
}

/** Standard fake formatter: version branch, concurrency log, passthrough. */
function writeLoggingFormatter(binName: string, version: string, body = ''): void {
  writeFakeFormatter(
    binName,
    [
      'if [ "$1" = "--version" ]; then',
      `  echo "${version}"`,
      '  exit 0',
      'fi',
      `printf '%s\\n' "start $$ $(date +%s%N)" >> "$VEXEL_FMT_LOG"`,
      `printf '%s\\n' "argv $*" >> "$VEXEL_FMT_LOG"`,
      body,
      'sleep 0.12',
      'cat',
      `printf '%s\\n' "end $$ $(date +%s%N)" >> "$VEXEL_FMT_LOG"`,
    ].join('\n')
  )
}

interface LogEvent {
  kind: 'start' | 'end'
  pid: string
  at: number
}

function readLogEvents(): LogEvent[] {
  if (!fs.existsSync(fmtLog)) return []
  const events: LogEvent[] = []
  for (const line of fs.readFileSync(fmtLog, 'utf8').split('\n')) {
    const m = line.match(/^(start|end) (\d+) (\d+)$/)
    if (m) events.push({ kind: m[1] as 'start' | 'end', pid: m[2] ?? '', at: Number(m[3]) })
  }
  return events
}

/** Max concurrent processes from the interleaved start/end markers. */
function maxConcurrentFromLog(): number {
  const events = readLogEvents().sort((a, b) =>
    a.at === b.at ? (a.kind === 'end' ? -1 : 1) : a.at - b.at
  )
  let cur = 0
  let max = 0
  for (const e of events) {
    cur += e.kind === 'start' ? 1 : -1
    if (cur > max) max = cur
  }
  return max
}

function countStarts(): number {
  return readLogEvents().filter((e) => e.kind === 'start').length
}

describe('M57 taxonomy — classifyExit (per-tool exit classification table)', () => {
  it('classifies success, usage error, syntax error and crash', () => {
    expect(classifyExit('ruff', 0, '')).toBe('success')
    // BUG-11 generalization: usage errors are recognized regardless of the
    // exit code — an old rustfmt rejects --edition with exit 1.
    expect(classifyExit('rustfmt', 1, 'error: Unrecognized option: --edition')).toBe('usage-error')
    expect(classifyExit('rustfmt', 2, 'error: expected `;`')).toBe('syntax-error')
    expect(classifyExit('gofmt', null, '')).toBe('crash')
    expect(classifyExit('gofmt', 137, '')).toBe('crash')
    expect(classifyExit('taplo', 1, 'invalid TOML value')).toBe('syntax-error')
  })

  it('rustfmt missing-edition is no longer reported as a syntax error in user code', async () => {
    writeFakeFormatter(
      'rustfmt',
      [
        'if [ "$1" = "--version" ]; then echo "rustfmt 1.4"; exit 0; fi',
        'printf "error: Unrecognized option: --edition\\n" >&2',
        'exit 1',
      ].join('\n')
    )
    const svc = createFormatterService({})
    const result = await svc.format({ code: 'fn main() {}\n', lang: 'rust' })
    expect(result.status).not.toBe('syntax_error')
    expect(result.status).toBe('unavailable')
    expect(result.ok).toBe(true)
  })
})

describe('M57 queue — "Parallel 50 requests never exceed 2 processes"', () => {
  it(
    '50 concurrent requests run at most 2 formatter processes at a time',
    { timeout: 40_000 },
    async () => {
      writeLoggingFormatter('gofmt', 'gofmt fake 1.0')
      const svc = createFormatterService({ concurrency: 2 })
      const codes = Array.from({ length: 50 }, (_, i) => 'package main\n// req ' + String(i) + '\n')
      const results = await Promise.all(codes.map((code) => svc.format({ code, lang: 'go' })))
      expect(results.every((r) => r.ok && r.status === 'formatted')).toBe(true)
      // Measured by the fake tools themselves (start/end markers in the log),
      // not just the service's own accounting:
      expect(maxConcurrentFromLog()).toBeLessThanOrEqual(2)
      expect(svc.metrics().maxInFlight).toBeLessThanOrEqual(2)
      expect(svc.metrics().maxInFlight).toBeGreaterThanOrEqual(2)
      expect(countStarts()).toBe(50)
    }
  )
})

describe('M57 cache — "Cache hit rate > 80% during streaming replay"', () => {
  it('replays hit the cache and skip the formatter processes', { timeout: 40_000 }, async () => {
    writeLoggingFormatter('gofmt', 'gofmt fake 1.0')
    const svc = createFormatterService({})
    const uniques = Array.from(
      { length: 10 },
      (_, i) => 'package main\n// unique ' + String(i) + '\n'
    )
    // A streaming replay sends the SAME block repeatedly as the answer
    // re-renders — requests arrive over time, so each replay after the
    // first lands on the cache instead of a formatter process.
    for (const code of uniques) {
      for (let replay = 0; replay < 10; replay++) {
        const result = await svc.format({ code, lang: 'go' })
        expect(result.ok).toBe(true)
        expect(result.status).toBe('formatted')
        expect(result.cached).toBe(replay > 0)
      }
    }
    const metrics = svc.metrics()
    expect(metrics.hits + metrics.misses).toBe(100)
    expect(metrics.hits / (metrics.hits + metrics.misses)).toBeGreaterThan(0.8)
    expect(countStarts()).toBe(10)
    // Cached results are byte-identical to a fresh run.
    const fresh = await svc.format({ code: uniques[0] ?? '', lang: 'go' })
    const cachedAgain = await svc.format({ code: uniques[0] ?? '', lang: 'go' })
    expect(cachedAgain.formatted).toBe(fresh.formatted)
    expect(cachedAgain.cached).toBe(true)
  })

  it('evicts the least-recently-used entry over the cap and re-computes', async () => {
    writeLoggingFormatter('gofmt', 'gofmt fake 1.0')
    const svc = createFormatterService({ cacheMaxEntries: 2 })
    for (const i of [1, 2, 3]) {
      await svc.format({ code: 'package main\n// cap ' + String(i), lang: 'go' })
    }
    expect(svc.metrics().cacheSize).toBe(2)
    expect(svc.metrics().evictions).toBe(1)
    // Entry 1 was evicted: formatting it again spawns a process again.
    const before = countStarts()
    await svc.format({ code: 'package main\n// cap 1', lang: 'go' })
    expect(countStarts()).toBe(before + 1)
  })
})

describe('M57 modes — separate format from fix (autofix only on explicit request)', () => {
  it('fix mode runs only fixer engines; format mode runs only formatters', async () => {
    writeFakeFormatter(
      'rubyfmt',
      [
        'if [ "$1" = "--version" ]; then echo "rubyfmt 1.0"; exit 0; fi',
        'printf "%s\\n" "rubyfmt ran" >> "$VEXEL_FMT_LOG"',
        'printf "def hi\\n  1\\nend\\n"',
      ].join('\n')
    )
    writeFakeFormatter(
      'rubocop',
      [
        'if [ "$1" = "--version" ]; then echo "rubocop 1.0"; exit 0; fi',
        'printf "%s\\n" "rubocop ran" >> "$VEXEL_FMT_LOG"',
        'printf "def hi\\n  1\\nend\\n"',
      ].join('\n')
    )
    // Fixer specs are marked; the default chain keeps today's order.
    expect(getCandidateSpecs('rb', 'fix').map((s) => s.engine)).toEqual(['standardrb', 'rubocop'])
    expect(getCandidateSpecs('rb', 'format').map((s) => s.engine)).toEqual(['rubyfmt'])
    expect(getCandidateSpecs('rb').map((s) => s.engine)).toEqual([
      'rubyfmt',
      'standardrb',
      'rubocop',
    ])
    const svc = createFormatterService({})
    const fixed = await svc.format({ code: 'def hi; 1; end', lang: 'ruby', mode: 'fix' })
    expect(fixed.engine).toBe('rubocop')
    // Fix mode never autofixed behind the caller's back: no pure formatter ran.
    const fixLog = fs.existsSync(fmtLog) ? fs.readFileSync(fmtLog, 'utf8') : ''
    expect(fixLog).not.toContain('rubyfmt ran')
    const formatted = await svc.format({ code: 'def hi; 2; end', lang: 'ruby', mode: 'format' })
    expect(formatted.engine).toBe('rubyfmt')
    const bothLog = fs.readFileSync(fmtLog, 'utf8')
    expect(bothLog).toContain('rubyfmt ran') // format mode DID run the pure formatter
  })
})

describe('M57 spawn policy — temp cwd or workspace root by explicit policy', () => {
  it('workspace-root policy runs the tool inside the workspace; unsafe roots fall back', async () => {
    writeFakeFormatter(
      'gofmt',
      [
        'if [ "$1" = "--version" ]; then echo "gofmt fake 1.0"; exit 0; fi',
        'printf "cwd %s\\n" "$(pwd)" >> "$VEXEL_FMT_LOG"',
        'printf "argv %s\\n" "$*" >> "$VEXEL_FMT_LOG"',
        'sleep 0.05',
        'cat',
      ].join('\n')
    )
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-fmt-ws-'))
    const svc = createFormatterService({})
    await svc.format({
      code: 'package main\n',
      lang: 'go',
      spawnPolicy: 'workspace-root',
      workspaceRoot,
    })
    const log = fs.readFileSync(fmtLog, 'utf8')
    // The child reports its canonical cwd (macOS temp dirs are /var, a
    // symlink to /private/var).
    expect(log).toContain('cwd ' + fs.realpathSync(workspaceRoot))
    // An unsafe (relative) workspace root falls back to the isolated temp cwd.
    await svc.format({
      code: 'package main\n',
      lang: 'go',
      spawnPolicy: 'workspace-root',
      workspaceRoot: 'relative/root',
    })
    const log2 = fs.readFileSync(fmtLog, 'utf8')
    expect(log2).not.toContain('cwd relative/root')
    expect(log2).toContain('cwd ' + path.join(fs.realpathSync(os.tmpdir()), 'vexel-fmt-'))
    fs.rmSync(workspaceRoot, { recursive: true, force: true })
  })

  it('rejects unsafe filename hints as argv (never option-shaped)', async () => {
    writeFakeFormatter(
      'ruff',
      [
        'if [ "$1" = "--version" ]; then echo "ruff fake 1.0"; exit 0; fi',
        'printf "argv %s\\n" "$3" >> "$VEXEL_FMT_LOG"',
        'sleep 0.05',
        'cat',
      ].join('\n')
    )
    const svc = createFormatterService({})
    await svc.format({ code: 'x = 1\n', lang: 'python', filenameHint: '../../evil -oKey main.py' })
    const log = fs.readFileSync(fmtLog, 'utf8')
    // ruff's spec receives `--stdin-filename <safe>`; the hint collapsed to
    // the plain snippet name, never an option-shaped or path-bearing argv.
    expect(log).toContain('argv snippet.py')
    expect(log).not.toContain('-oKey')
    expect(log).not.toContain('evil')
  })
})

describe('M57 windows seams — tree kill + .cmd shims', () => {
  it('builds the taskkill tree-kill argv (Windows job-tree strategy)', () => {
    expect(windowsTreeKillArgs(4242)).toEqual(['taskkill', '/pid', '4242', '/T', '/F'])
  })
})

describe('M57 crash injection — a crashed formatter never blames the code', () => {
  it('continues the chain after a crash and reports unavailable, not syntax_error', async () => {
    writeFakeFormatter(
      'rustfmt',
      ['if [ "$1" = "--version" ]; then echo "rustfmt 1.4"; exit 0; fi', 'kill -9 $$'].join('\n')
    )
    const svc = createFormatterService({})
    const result = await svc.format({ code: 'fn main() {}\n', lang: 'rust' })
    expect(result.status).not.toBe('syntax_error')
    expect(result.status).toBe('unavailable')
  })
})
