/**
 * M0.4 formatter exit tests (milestones/M0.md, section "M0.4 — Bridge
 * correctness"). Each `it()` pins one finding:
 *
 * - BUG-10: "`isPureDecorationLine` regex is malformed:
 *   `/[\s:|││…=[]0-9]+/` closes the class at the first `]`, so digits are
 *   **not** stripped … Verified: `\"123\"` → `\"123\"`" → table-driven tests.
 * - BUG-11: "Any non-zero exit → `syntax_error`. `rustfmt --edition 2024`
 *   fails on older toolchains and a missing flag is reported to the user as
 *   a **syntax error in their code** … detect \"unknown option\"/\"edition\"
 *   stderr as `unavailable`."
 * - BUG-29: "Plain-object lookups: `LANG_TO_EXT['constructor']` returns a
 *   function and `['__proto__']` an object" → `Object.hasOwn` guards.
 * - BUG-33: "No stdout cap, no process-group kill (grandchild processes
 *   survive SIGKILL), no global deadline: the fallback chain can take N×8 s
 *   while the extension aborts at 9 s."
 * - BUG-17: "Negative results cached forever: a formatter installed after
 *   the bridge started is never found" → TTL negative cache (30 s).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  formatCodeWithNativeTool,
  getCandidateSpecs,
  isPureDecorationLine,
  resetBinaryPathCacheForTests,
  resolveTargetExtension,
  setBinarySearchDirsForTests,
  setBinaryCacheTtlForTests,
} from '../src/formatter.ts'

const GRANDCHILD_MARKER = 'VEXEL-M0-4-GRANDCHILD-PROBE'

describe('M0.4 formatter — BUG-10 isPureDecorationLine (table-driven)', () => {
  const VECTORS: Array<{ line: string; pure: boolean; why: string }> = [
    { line: '12 | foo', pure: false, why: 'source-context line keeps its code content' },
    { line: '123', pure: true, why: 'digits are decoration (the audit: "123" stayed "123")' },
    { line: '0-9]', pure: true, why: 'the malformed class literally matched "0-9]"' },
    { line: '──────────', pure: true, why: 'box-drawing rule' },
    { line: '┌──────────┐', pure: true, why: 'box top border' },
    { line: '└──[ 42 ]──┘', pure: true, why: 'border with digits inside' },
    { line: 'a = 1', pure: false, why: 'real code content' },
    { line: '', pure: true, why: 'empty line' },
    { line: '   ', pure: true, why: 'whitespace-only' },
  ]
  for (const v of VECTORS) {
    it(`${JSON.stringify(v.line)} → ${v.pure} (${v.why})`, () => {
      expect(isPureDecorationLine(v.line)).toBe(v.pure)
    })
  }
})

describe('M0.4 formatter — BUG-11 exit-code classification', () => {
  let tmpBinDir = ''
  let origPath = ''

  beforeEach(() => {
    origPath = process.env.PATH || ''
    tmpBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m0-4-fmt-bin-'))
    process.env.PATH = `${tmpBinDir}${path.delimiter}${origPath}`
    resetBinaryPathCacheForTests()
  })

  afterEach(() => {
    process.env.PATH = origPath
    resetBinaryPathCacheForTests()
    if (tmpBinDir) fs.rmSync(tmpBinDir, { recursive: true, force: true })
  })

  function writeFakeFormatter(binName: string, scriptBody: string): void {
    fs.writeFileSync(path.join(tmpBinDir, binName), `#!/bin/sh\n${scriptBody}\n`, { mode: 0o755 })
  }

  it('maps a usage-error exit (unknown option) to unavailable, not syntax_error', async () => {
    // rustfmt --edition 2024 on an old toolchain: exit 2 + usage text.
    writeFakeFormatter('rustfmt', 'echo "error: Unrecognized option: --edition" >&2\nexit 2')
    const res = await formatCodeWithNativeTool('fn main() {}\n', 'rust')
    expect(res.status).toBe('unavailable')
    expect(res.engine).toBe('fallback')
  })

  it('still reports real syntax errors for exit code 1', async () => {
    // The real rustfmt shape: the headline on one line, the location on the
    // next (`--> file:line:col`) — the parser reads the headline above it.
    writeFakeFormatter(
      'rustfmt',
      'echo "error: expected a semicolon" >&2\necho " --> snippet.rs:1:14" >&2\nexit 1'
    )
    const res = await formatCodeWithNativeTool('fn main() {}\n', 'rust')
    expect(res.status).toBe('syntax_error')
    expect(res.diagnostic?.message ?? '').toContain('expected')
  })
})

describe('M0.4 formatter — BUG-29 prototype-safe lookups', () => {
  it('resolveTargetExtension never inherits Object.prototype members', () => {
    // Keys are lowercased before lookup, so the dangerous forms are the
    // lowercase ones — none may resolve through the prototype.
    expect(resolveTargetExtension('constructor')).toBe('constructor')
    expect(resolveTargetExtension('__proto__')).toBe('__proto__')
    expect(resolveTargetExtension('toString')).toBe('tostring')
    expect(resolveTargetExtension('hasOwnProperty')).toBe('hasownproperty')
    expect(resolveTargetExtension('typescript')).toBe('ts')
  })

  it('getCandidateSpecs never returns Object.prototype members', () => {
    expect(getCandidateSpecs('constructor')).toEqual([])
    expect(getCandidateSpecs('__proto__')).toEqual([])
    expect(getCandidateSpecs('toString')).toEqual([])
    expect(getCandidateSpecs('ts').map((s) => s.engine)).toEqual(['oxfmt', 'biome'])
  })
})

describe('M0.4 formatter — BUG-33 deadline, stream cap, process group', () => {
  let tmpBinDir = ''
  let origPath = ''

  beforeEach(() => {
    origPath = process.env.PATH || ''
    tmpBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m0-4-fmt-bin2-'))
    process.env.PATH = `${tmpBinDir}${path.delimiter}${origPath}`
    resetBinaryPathCacheForTests()
  })

  afterEach(() => {
    process.env.PATH = origPath
    resetBinaryPathCacheForTests()
    setBinaryCacheTtlForTests(30_000)
    if (tmpBinDir) fs.rmSync(tmpBinDir, { recursive: true, force: true })
  })

  function writeFakeFormatter(binName: string, scriptBody: string): void {
    fs.writeFileSync(path.join(tmpBinDir, binName), `#!/bin/sh\n${scriptBody}\n`, { mode: 0o755 })
  }

  it('enforces a global deadline across the fallback chain (extension aborts at 9 s)', async () => {
    // oxfmt burns ~5 s and then exits 2 (usage error → unavailable); biome
    // hangs. Without a global deadline the chain runs 5 s + the full 8 s
    // per-tool timeout ≈ 13 s while the extension gives up at 9 s.
    writeFakeFormatter('oxfmt', 'sleep 5\necho "error: Unrecognized option: --foo" >&2\nexit 2')
    writeFakeFormatter('biome', 'sleep 30\n')
    const started = Date.now()
    const res = await formatCodeWithNativeTool('const a = 1\n', 'ts')
    const elapsed = Date.now() - started
    expect(res.status).toBe('timeout')
    expect(elapsed).toBeLessThan(9_500)
  }, 30_000)

  it('kills the whole process group on timeout (grandchildren do not survive)', async () => {
    // The fake formatter spawns a grandchild that lives for 30 s; when the
    // 1 s timeout fires, the group kill must reap it too.
    writeFakeFormatter(
      'rustfmt',
      "node -e 'setInterval(function(){},500) /* " + GRANDCHILD_MARKER + " */' &\nsleep 30"
    )
    const started = Date.now()
    const res = await formatCodeWithNativeTool('fn main() {}\n', 'rust')
    expect(Date.now() - started).toBeLessThan(9_500)
    expect(res.status).toBe('timeout')
    // Give the reaper a beat, then look for the marker process.
    await new Promise((r) => setTimeout(r, 500))
    let survivors = ''
    try {
      survivors = execFileSync('pgrep', ['-f', GRANDCHILD_MARKER], { encoding: 'utf8' })
    } catch {
      survivors = ''
    }
    expect(survivors.trim()).toBe('')
  }, 30_000)

  it('caps captured stdout instead of buffering without bound', async () => {
    // ~40 MB of formatted output must not blow the buffer; the response is
    // capped, the process still counts as formatted.
    writeFakeFormatter(
      'gofmt',
      'node -e "process.stdout.write(Buffer.alloc(40*1024*1024, 120).toString())"\n'
    )
    const res = await formatCodeWithNativeTool('package main\n', 'go')
    expect(res.status).toBe('formatted')
    expect(res.formatted.length).toBeLessThanOrEqual(9 * 1024 * 1024)
  }, 30_000)
})

describe('M0.4 formatter — BUG-17 TTL negative cache', () => {
  let tmpBinDir = ''
  let origPath = ''

  beforeEach(() => {
    origPath = process.env.PATH || ''
    tmpBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m0-4-fmt-bin3-'))
    // Hermetic PATH: the resolver falls back to `which`, and a developer
    // machine may already have taplo installed (homebrew, cargo, …), which
    // would void the "negative result" premise. The shell built-ins the fake
    // formatter needs live in /usr/bin and /bin.
    process.env.PATH =
      process.platform === 'win32'
        ? `${tmpBinDir}${path.delimiter}${origPath}`
        : [tmpBinDir, '/usr/bin', '/bin'].join(path.delimiter)
    setBinarySearchDirsForTests([tmpBinDir])
  })

  afterEach(() => {
    process.env.PATH = origPath
    setBinarySearchDirsForTests(null)
    resetBinaryPathCacheForTests()
    setBinaryCacheTtlForTests(30_000)
    if (tmpBinDir) fs.rmSync(tmpBinDir, { recursive: true, force: true })
  })

  it('finds a formatter installed after the bridge started (TTL expiry re-resolves)', async () => {
    // 1. Miss: the binary does not exist yet — negative result is cached.
    const before = await formatCodeWithNativeTool('answer = 42\n', 'toml')
    expect(before.status).toBe('unavailable')
    // 2. The operator installs the tool while the bridge keeps running.
    fs.writeFileSync(path.join(tmpBinDir, 'taplo'), '#!/bin/sh\ncat\n', { mode: 0o755 })
    // 3. Within the TTL the negative result still holds.
    const cached = await formatCodeWithNativeTool('answer = 42\n', 'toml')
    expect(cached.status).toBe('unavailable')
    // 4. Once the TTL lapses, the cache re-resolves and finds it (TTL 0 =
    //    always expired — the test steps run inside one wall-clock ms).
    setBinaryCacheTtlForTests(0)
    const found = await formatCodeWithNativeTool('answer = 42\n', 'toml')
    expect(found.status).toBe('formatted')
    expect(found.engine).toBe('taplo')
  })
})
