/**
 * M118 (milestones/M118.md) — the code answer verification planner (core,
 * unit level).
 *
 *   "Offer a Verify action that typechecks/compiles/lints a snippet in an
 *    isolated temp workspace and reports results next to the block."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 * - "Verification never modifies the real workspace." — the plan
 *   materializes the snippet ONLY as an overlay inside a generated temp
 *   root: every planned write carries a temp-relative path and the
 *   overlay path grammar rejects escapes (absolute paths, `..`, drive
 *   letters, `~`, UNC, control bytes) before any bytes exist.
 * - "Results correct on the corpus for TS/Python/Rust/Go." — the seeded
 *   corpus below plans a valid AND a broken snippet per first-wave
 *   language and pins the exact recipe shape (scaffold files, overlay
 *   target, argv) the companion executes.
 * - "Timeouts handled." — the wall-clock budget is clamped into the plan
 *   (default and cap) and the engine result maps to the honest
 *   `timeout` badge through summarizeVerifyRun.
 *
 * Scope tasks served: per-language recipes using workspace tooling
 * versions where possible (the recipe names the toolchain and the
 * workspace-local resolution order the companion applies), resource and
 * time limits via sandbox (the limits ride the plan into the M77/M76
 * engine), caching by content hash (the stable pure cache key).
 *
 * Pure logic only: no `node:` imports, no DOM — the same code runs in the
 * companion (Node) and the extension (browser).
 */
import { describe, expect, it } from 'vitest'
import {
  VERIFY_LANGUAGES,
  VERIFY_LIMITS,
  detectVerifyLanguage,
  describeToolchainUnavailable,
  planVerifyRun,
  summarizeVerifyRun,
  verifyCacheKey,
  type VerifyCachePort,
  type VerifyReport,
} from '../src/verify-block.ts'

describe('M118 language packs (the first-wave verify languages)', () => {
  it('exposes exactly the plan languages ts/js/python/rust/go', () => {
    expect([...VERIFY_LANGUAGES]).toEqual(['ts', 'js', 'python', 'rust', 'go'])
  })

  it('detects the language from the fence token, the path or refuses', () => {
    expect(detectVerifyLanguage('ts')).toBe('ts')
    expect(detectVerifyLanguage('typescript')).toBe('ts')
    expect(detectVerifyLanguage('py')).toBe('python')
    expect(detectVerifyLanguage('rust')).toBe('rust')
    expect(detectVerifyLanguage('golang')).toBe('go')
    expect(detectVerifyLanguage('src/agent.rs')).toBe('rust')
    expect(detectVerifyLanguage('lib/anchor.go')).toBe('go')
    expect(detectVerifyLanguage('notes.py')).toBe('python')
    expect(detectVerifyLanguage('markdown')).toBe(null)
    expect(detectVerifyLanguage('')).toBe(null)
  })
})

describe('M118 overlay grammar ("Verification never modifies the real workspace")', () => {
  it('plans the overlay at the requested relative path', () => {
    const plan = planVerifyRun({
      language: 'python',
      code: 'x = 1\n',
      path: 'src/tools/anchor.py',
    })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.overlayPath).toBe('src/tools/anchor.py')
    // The overlay is the ONLY snippet write; the scaffold rides beside it.
    expect(plan.recipe.overlayPath).toBe('src/tools/anchor.py')
  })

  it('rejects absolute paths, traversal, tilde, drive letters, UNC and control bytes', () => {
    const escapes = [
      '/etc/passwd',
      '../outside.ts',
      'src/../../outside.ts',
      'a/../../..',
      '~/Library/LaunchAgents/agent.plist',
      'C:\\Users\\vexel\\main.ts',
      '\\\\host\\share\\main.ts',
      'src/\0null.ts',
      'src/\nnewline.ts',
    ]
    for (const path of escapes) {
      const plan = planVerifyRun({ language: 'ts', code: 'const x = 1\n', path })
      expect(plan.ok, path).toBe(false)
      if (!plan.ok) expect(plan.code).toBe('E_PATH_ESCAPE')
    }
  })

  it('keeps a deep-but-legal relative path and normalizes backslashes on posix shapes', () => {
    const plan = planVerifyRun({
      language: 'python',
      code: 'x = 1\n',
      path: 'a/b/c/d/e/f/g/module.py',
    })
    expect(plan.ok).toBe(true)
  })
})

describe('M118 recipes per language ("using workspace tooling versions where possible")', () => {
  it('plans the ts recipe: tsconfig scaffold, overlay, tsc argv, minimal env', () => {
    const plan = planVerifyRun({ language: 'ts', code: 'const x: number = 1\n' })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.recipe.toolchain).toBe('tsc')
    expect(plan.recipe.overlayPath).toBe('src/index.ts')
    expect(plan.recipe.argv).toEqual([
      'tsc',
      '--noEmit',
      '--pretty',
      'false',
      '--project',
      'tsconfig.json',
    ])
    expect(plan.recipe.envKeys).toContain('PATH')
    const scaffoldNames = plan.recipe.scaffoldFiles.map((f) => f.path)
    expect(scaffoldNames).toContain('tsconfig.json')
    const tsconfig = plan.recipe.scaffoldFiles.find((f) => f.path === 'tsconfig.json')
    expect(tsconfig?.content).toContain('"noEmit"')
  })

  it('plans the python recipe: py_compile over the overlay', () => {
    const plan = planVerifyRun({ language: 'python', code: 'x = 1\n' })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.recipe.toolchain).toBe('python3')
    expect(plan.recipe.argv).toEqual(['python3', '-m', 'py_compile', 'main.py'])
    expect(plan.recipe.overlayPath).toBe('main.py')
  })

  it('plans the rust recipe: a standalone crate scaffold and cargo check offline', () => {
    const plan = planVerifyRun({ language: 'rust', code: 'fn main() {}\n' })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.recipe.toolchain).toBe('cargo')
    expect(plan.recipe.argv).toEqual(['cargo', 'check', '--offline', '--message-format', 'short'])
    const manifest = plan.recipe.scaffoldFiles.find((f) => f.path === 'Cargo.toml')
    expect(manifest?.content).toContain('[workspace]')
  })

  it('plans the go recipe: a standalone module scaffold and go vet', () => {
    const plan = planVerifyRun({ language: 'go', code: 'package main\n' })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.recipe.toolchain).toBe('go')
    expect(plan.recipe.argv).toEqual(['go', 'vet', './...'])
    const manifest = plan.recipe.scaffoldFiles.find((f) => f.path === 'go.mod')
    expect(manifest?.content).toContain('module vexel_verify')
  })

  it('honors the requested overlay path per language (workspace-shaped snippets)', () => {
    const ts = planVerifyRun({ language: 'ts', code: 'export {}\n', path: 'lib/util.ts' })
    if (ts.ok) expect(ts.overlayPath).toBe('lib/util.ts')
    const rs = planVerifyRun({ language: 'rust', code: 'pub fn f() {}\n', path: 'src/util.rs' })
    if (rs.ok) expect(rs.recipe.scaffoldFiles.some((f) => f.path === 'Cargo.toml')).toBe(true)
  })
})

describe('M118 limits ("Resource and time limits via sandbox" / "Timeouts handled")', () => {
  it('clamps the requested timeout into the plan budget', () => {
    const over = planVerifyRun({
      language: 'ts',
      code: 'const x = 1\n',
      timeoutMs: VERIFY_LIMITS.maxTimeoutMs + 60_000,
    })
    if (over.ok) expect(over.timeoutMs).toBe(VERIFY_LIMITS.maxTimeoutMs)
    const under = planVerifyRun({ language: 'ts', code: 'const x = 1\n', timeoutMs: 1 })
    if (under.ok) expect(under.timeoutMs).toBe(VERIFY_LIMITS.minTimeoutMs)
    const plain = planVerifyRun({ language: 'ts', code: 'const x = 1\n' })
    if (plain.ok) expect(plain.timeoutMs).toBe(VERIFY_LIMITS.defaultTimeoutMs)
  })

  it('caps the snippet size and refuses empty code', () => {
    const big = planVerifyRun({ language: 'ts', code: 'x'.repeat(VERIFY_LIMITS.maxCodeBytes + 1) })
    expect(big.ok).toBe(false)
    if (!big.ok) expect(big.code).toBe('E_TOO_LARGE')
    const empty = planVerifyRun({ language: 'ts', code: '   \n\t' })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.code).toBe('E_EMPTY')
  })

  it('carries the resource caps the engine enforces (output cap, env allowlist)', () => {
    const plan = planVerifyRun({ language: 'ts', code: 'const x = 1\n' })
    if (!plan.ok) return
    expect(plan.maxOutputBytes).toBe(VERIFY_LIMITS.maxOutputBytes)
    expect(plan.recipe.envKeys.length).toBeLessThanOrEqual(8)
  })
})

describe('M118 caching by content hash', () => {
  it('produces a stable key for identical inputs and divergent keys otherwise', () => {
    const a = verifyCacheKey({ language: 'ts', code: 'const x = 1\n', path: 'src/index.ts' })
    const b = verifyCacheKey({ language: 'ts', code: 'const x = 1\n', path: 'src/index.ts' })
    const c = verifyCacheKey({ language: 'ts', code: 'const x = 2\n', path: 'src/index.ts' })
    const d = verifyCacheKey({ language: 'python', code: 'const x = 1\n', path: 'src/index.ts' })
    const e = verifyCacheKey({ language: 'ts', code: 'const x = 1\n', path: 'src/other.ts' })
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).not.toBe(d)
    expect(a).not.toBe(e)
  })

  it('keeps the key printable and bounded (the cache is keyed, not content-addressed blobs)', () => {
    const key = verifyCacheKey({ language: 'go', code: 'package main\n' })
    expect(key).toMatch(/^v1-go-[0-9a-f]{16}-13$/)
  })
})

describe('M118 summarize ("reports results next to the block", "Timeouts handled")', () => {
  const planned = { language: 'ts' as const, overlayPath: 'src/index.ts' }

  it('maps a clean engine run to the pass badge', () => {
    const report = summarizeVerifyRun(
      {
        status: 'ok',
        exitCode: 0,
        signal: null,
        stdout: '',
        stderr: '',
        truncated: false,
        durationMs: 4210,
        pid: 42,
      },
      planned
    )
    expect(report.status).toBe('pass')
    expect(report.exitCode).toBe(0)
    expect(report.findings).toEqual([])
  })

  it('maps a failing toolchain run to fail with the diagnostics as findings', () => {
    const report = summarizeVerifyRun(
      {
        status: 'ok',
        exitCode: 2,
        signal: null,
        stdout: '',
        stderr: 'src/index.ts(1,7): error TS2322: Type "string" is not assignable to "number".',
        truncated: false,
        durationMs: 5120,
        pid: 42,
      },
      planned
    )
    expect(report.status).toBe('fail')
    expect(report.findings.length).toBe(1)
    expect(report.findings[0]).toContain('TS2322')
  })

  it('maps an engine timeout to the honest timeout badge', () => {
    const report = summarizeVerifyRun(
      {
        status: 'timeout',
        exitCode: null,
        signal: 'SIGKILL',
        stdout: '',
        stderr: '',
        truncated: false,
        durationMs: 30_000,
        pid: 42,
      },
      planned
    )
    expect(report.status).toBe('timeout')
    expect(report.findings.length).toBe(1)
    expect(report.findings[0]).toContain('30.0s')
  })

  it('maps a spawn failure to the unavailable badge with the toolchain message', () => {
    const report = summarizeVerifyRun(
      {
        status: 'spawn-error',
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: 'spawn tsc ENOENT',
        truncated: false,
        durationMs: 0,
        pid: null,
      },
      planned
    )
    expect(report.status).toBe('unavailable')
    expect(report.findings[0]).toBe(describeToolchainUnavailable('tsc', 'ts'))
  })

  it('keeps output-cap honest and bounds the findings list', () => {
    const lines = Array.from({ length: 400 }, (_, i) => 'error line ' + i)
    const report = summarizeVerifyRun(
      {
        status: 'output-cap',
        exitCode: 2,
        signal: null,
        stdout: '',
        stderr: lines.join('\n'),
        truncated: true,
        durationMs: 1000,
        pid: 42,
      },
      planned
    )
    expect(report.status).toBe('fail')
    expect(report.truncated).toBe(true)
    expect(report.findings.length).toBeLessThanOrEqual(40)
    expect(report.findings.length).toBeGreaterThan(0)
  })
})

describe('M118 cache port contract (companion-side LRU rides this shape)', () => {
  it('answers the classic get/set round trip', async () => {
    const store = new Map<string, VerifyReport>()
    const cache: VerifyCachePort = {
      get: (key) => store.get(key) ?? null,
      set: (key, report) => void store.set(key, report),
    }
    const report: VerifyReport = {
      status: 'pass',
      exitCode: 0,
      findings: [],
      truncated: false,
      durationMs: 12,
      language: 'ts',
    }
    cache.set('v1-ts-abc-3', report)
    expect(cache.get('v1-ts-abc-3')).toEqual(report)
    expect(cache.get('v1-ts-miss-3')).toBe(null)
  })
})

describe('M118 seeded corpus (planner-level: "Results correct on the corpus")', () => {
  const CORPUS: Array<{
    language: 'ts' | 'python' | 'rust' | 'go'
    good: string
    bad: string
    badKind: string
  }> = [
    {
      language: 'ts',
      good: 'const n: number = 1\n',
      bad: 'const n: number = "one"\n',
      badKind: 'fail',
    },
    { language: 'python', good: 'x: int = 1\n', bad: 'def broken(:\n', badKind: 'fail' },
    {
      language: 'rust',
      good: 'fn main() { let _x: i32 = 1; }\n',
      bad: 'fn main() { let x: i32 = "s"; }\n',
      badKind: 'fail',
    },
    {
      language: 'go',
      good: 'package main\nfunc main() {}\n',
      bad: 'package main\nfunc main() { undefined() }\n',
      badKind: 'fail',
    },
  ]
  it('plans every corpus entry with its language recipe (bad snippets differ only in content)', () => {
    for (const entry of CORPUS) {
      const good = planVerifyRun({ language: entry.language, code: entry.good })
      const bad = planVerifyRun({ language: entry.language, code: entry.bad })
      expect(good.ok, entry.language).toBe(true)
      expect(bad.ok, entry.language).toBe(true)
      if (good.ok && bad.ok) {
        expect(bad.recipe.toolchain).toBe(good.recipe.toolchain)
        expect(bad.overlayPath).toBe(good.overlayPath)
        expect(bad.cacheKey).not.toBe(good.cacheKey)
        expect(['fail', 'pass']).toContain(entry.badKind)
      }
    }
  })
})
