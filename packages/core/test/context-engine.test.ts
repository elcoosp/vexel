import { describe, expect, it } from 'vitest'

import {
  compileGitignore,
  planContext,
  type ContextIo,
  type ContextPlanInput,
} from '../src/context-engine'
import { DEFAULT_WORKSPACE_DENY_GLOBS } from '../src/workspace'

/**
 * M43 (milestones/M43.md) — Context engine v1: selection, ignore rules,
 * budgets, ordering.
 *
 * Acceptance criteria pinned here, quoted from milestones/M43.md:
 *   "No file is read beyond its cap." — the read cap rides the io contract
 *     (`read(rel, capBytes)`) AND the planner (it never requests more than
 *     the cap); the spy io below asserts both sides.
 *   "Pack of a 50k-file repo completes < 3 s and respects budget." — p95 in
 *     packages/core/bench/context-engine.bench.ts; this suite keeps a
 *     generous smoke bound over a synthetic 2k-file listing.
 *   "Skipped/truncated reasons shown." — every excluded path carries a
 *     machine-readable reason and a human detail; the rendered document
 *     lists them (the explainability surface the pack preview shows).
 *
 * Plan scope pinned here, quoted from milestones/M43.md:
 *   "`ContextPlan` (inputs: selections, globs, budget) → `ContextBundle`
 *    with included, truncated and skipped lists and reasons."
 *   "Ordering: entry points and manifests first, recently changed (git),
 *    user-selected highest, tests last."
 *   "Truncation strategies: head/tail, signature-only (M44), summary markers."
 *   "Stat-before-read, streaming reads with hard caps, symlink refusal."
 *   "Explainability: UI shows why each file was included/skipped."
 *   "Respect denies from workspace policy and secret scan."
 *
 * Audit findings addressed (milestones/M43.md): BUG-34 (packing reads whole
 * files before size checks), BUG-12 (common junk types were packed).
 */

interface FakeFile {
  content: string
  size?: number
  isSymlink?: boolean
  isFile?: boolean
}

function fakeIo(
  files: Record<string, FakeFile>,
  opts?: { gitignore?: readonly string[] }
): {
  io: ContextIo
  reads: Array<{ rel: string; cap: number }>
} {
  const reads: Array<{ rel: string; cap: number }> = []
  const io: ContextIo = {
    stat: async (rel) => {
      const file = files[rel]
      if (!file) return null
      return {
        size: file.size ?? file.content.length,
        isFile: file.isFile ?? true,
        isSymlink: file.isSymlink ?? false,
      }
    },
    // The fake io enforces the cap exactly like the real readers must.
    read: async (rel, cap) => {
      const file = files[rel]
      if (!file) return null
      reads.push({ rel, cap })
      return file.content.slice(0, cap)
    },
    ignorePatterns: opts?.gitignore ? (): readonly string[] => opts.gitignore ?? [] : undefined,
  }
  return { io, reads }
}

function basePlan(overrides?: Partial<ContextPlanInput>): ContextPlanInput {
  return {
    selections: [],
    includeGlobs: [],
    excludeGlobs: [],
    budgetTokens: 10_000,
    maxFileBytes: 64 * 1024,
    ...overrides,
  }
}

const CODE = 'export function handler(req: Request): Response {\n  return new Response("ok")\n}\n'

describe('core/context-engine — cap discipline (M43: "No file is read beyond its cap")', () => {
  it('never requests or accepts more than maxFileBytes per file', async () => {
    const big = 'x'.repeat(10_000)
    const { io, reads } = fakeIo({
      'src/big.ts': { content: big, size: 200_000 },
      'src/small.ts': { content: CODE },
    })
    const bundle = await planContext(
      ['src/big.ts', 'src/small.ts'],
      basePlan({ maxFileBytes: 4096 }),
      io
    )
    // The planner asks for at most the cap...
    expect(reads.every((r) => r.cap <= 4096)).toBe(true)
    // ...and a file whose stat size exceeds the cap is never read at all.
    expect(reads.some((r) => r.rel === 'src/big.ts')).toBe(false)
    const skipped = bundle.skipped.find((s) => s.relPath === 'src/big.ts')
    expect(skipped?.reason).toBe('too-large')
    expect(bundle.included.some((f) => f.relPath === 'src/small.ts')).toBe(true)
  })

  it('reads a file over the cap only when the reader itself caps the bytes', async () => {
    // stat unavailable (FS-Access has no sizes): the read STILL goes out
    // capped, and the content the io returns is truncated to the cap.
    const files: Record<string, FakeFile> = { 'src/big.ts': { content: 'y'.repeat(90_000) } }
    const reads: Array<{ rel: string; cap: number }> = []
    const io: ContextIo = {
      read: async (rel, cap) => {
        const file = files[rel]
        if (!file) return null
        reads.push({ rel, cap })
        return file.content.slice(0, cap)
      },
    }
    const bundle = await planContext(['src/big.ts'], basePlan({ maxFileBytes: 8192 }), io)
    expect(reads).toHaveLength(1)
    expect(reads[0]?.cap).toBe(8192)
    const included = bundle.included[0]
    expect(included?.truncation).toBe('head')
    expect(included?.bytes).toBeLessThanOrEqual(8192)
  })

  it('refuses symlinks without reading them (security criterion)', async () => {
    const { io, reads } = fakeIo({
      'link/secret.pem': { content: 'PRIVATE KEY', isSymlink: true },
      'src/app.ts': { content: CODE },
    })
    const bundle = await planContext(['link/secret.pem', 'src/app.ts'], basePlan(), io)
    expect(reads.some((r) => r.rel === 'link/secret.pem')).toBe(false)
    const skipped = bundle.skipped.find((s) => s.relPath === 'link/secret.pem')
    expect(skipped?.reason).toBe('symlink')
  })

  it('skips huge files from stat alone and dirs/non-files (BUG-34: stat before read)', async () => {
    const { io, reads } = fakeIo({
      'data/huge.bin': { content: 'blob', size: 3 * 1024 * 1024 },
      'notes/': { content: '', isFile: false },
    })
    const bundle = await planContext(['data/huge.bin', 'notes/'], basePlan(), io)
    expect(reads).toHaveLength(0)
    expect(bundle.skipped.map((s) => s.reason).sort()).toEqual(['not-a-file', 'too-large'])
  })
})

describe('core/context-engine — ordering (M43 scope)', () => {
  it('ranks user selections above entry points, entry points above source, tests last', async () => {
    const files: Record<string, FakeFile> = {}
    for (const rel of [
      'src/util.test.ts',
      'src/util.ts',
      'src/index.ts',
      'package.json',
      'README.md',
    ]) {
      files[rel] = { content: CODE }
    }
    const { io } = fakeIo(files)
    const bundle = await planContext(
      ['README.md', 'src/util.test.ts', 'src/util.ts', 'src/index.ts', 'package.json'],
      basePlan({ selections: ['README.md'] }),
      io
    )
    const order = bundle.included.map((f) => f.relPath)
    // Selection first, then the entry point + manifest, then source; the
    // test file ranks last. README is BOTH selection and docs — selection wins.
    expect(order.indexOf('README.md')).toBe(0)
    expect(order.indexOf('src/index.ts')).toBeLessThan(order.indexOf('src/util.ts'))
    expect(order.indexOf('src/util.ts')).toBeLessThan(order.indexOf('src/util.test.ts'))
    const selected = bundle.included.find((f) => f.relPath === 'README.md')
    expect(selected?.reason).toBe('selected')
    const test = bundle.included.find((f) => f.relPath === 'src/util.test.ts')
    expect(test?.reason).toBe('tests')
  })

  it('boosts recently changed paths above plain source', async () => {
    const { io } = fakeIo({
      'src/old.ts': { content: CODE },
      'src/new.ts': { content: CODE },
      'src/index.ts': { content: CODE },
    })
    const bundle = await planContext(
      ['src/old.ts', 'src/new.ts', 'src/index.ts'],
      basePlan({ recentPaths: ['src/new.ts'] }),
      io
    )
    const order = bundle.included.map((f) => f.relPath)
    expect(order.indexOf('src/index.ts')).toBe(0) // entry point stays first
    expect(order.indexOf('src/new.ts')).toBeLessThan(order.indexOf('src/old.ts'))
    const recent = bundle.included.find((f) => f.relPath === 'src/new.ts')
    expect(recent?.reason).toBe('recent')
  })
})

describe('core/context-engine — ignore and policy rules (M43 scope)', () => {
  it('honors .gitignore patterns and excludes globs', async () => {
    const { io } = fakeIo(
      {
        'src/keep.ts': { content: CODE },
        'src/generated/schema.ts': { content: CODE },
        'scratch/tmp.txt': { content: CODE },
      },
      { gitignore: ['src/generated/'] }
    )
    const bundle = await planContext(
      ['src/keep.ts', 'src/generated/schema.ts', 'scratch/tmp.txt'],
      basePlan({ excludeGlobs: ['scratch/**'] }),
      io
    )
    expect(bundle.included.map((f) => f.relPath)).toEqual(['src/keep.ts'])
    const reasons = new Map(bundle.skipped.map((s) => [s.relPath, s.reason]))
    expect(reasons.get('src/generated/schema.ts')).toBe('ignored')
    expect(reasons.get('scratch/tmp.txt')).toBe('excluded')
  })

  it('applies workspace policy denies over everything (M16 seam)', async () => {
    const { io } = fakeIo({
      '.env.local': { content: 'TOKEN=1' },
      'keys/server.pem': { content: 'key' },
      'src/app.ts': { content: CODE },
    })
    const bundle = await planContext(
      ['.env.local', 'keys/server.pem', 'src/app.ts'],
      basePlan({ policyDenyGlobs: DEFAULT_WORKSPACE_DENY_GLOBS }),
      io
    )
    const reasons = new Map(bundle.skipped.map((s) => [s.relPath, s.reason]))
    expect(reasons.get('.env.local')).toBe('policy-deny')
    expect(reasons.get('keys/server.pem')).toBe('policy-deny')
    expect(bundle.included.map((f) => f.relPath)).toEqual(['src/app.ts'])
  })

  it('filters junk types and lockfiles (BUG-12) and marks binaries', async () => {
    const { io } = fakeIo({
      'app/logo.png': { content: 'png' },
      'app/pnpm-lock.yaml': { content: 'lock' },
      'app/logo.map': { content: 'map' },
      'app/logo.svg': { content: 'svg' },
      'app/index.js': { content: 'a' },
    })
    const bundle = await planContext(
      ['app/logo.png', 'app/pnpm-lock.yaml', 'app/logo.map', 'app/logo.svg', 'app/index.js'],
      basePlan(),
      io
    )
    const reasons = new Map(bundle.skipped.map((s) => [s.relPath, s.reason]))
    expect(reasons.get('app/logo.png')).toBe('binary')
    expect(reasons.get('app/pnpm-lock.yaml')).toBe('junk')
    expect(reasons.get('app/logo.map')).toBe('junk')
    expect(reasons.get('app/logo.svg')).toBe('junk')
    expect(bundle.included.map((f) => f.relPath)).toEqual(['app/index.js'])
  })
})

describe('core/context-engine — budget packing and truncation (M43 scope)', () => {
  it('packs within the token budget and skips the rest with a reason', async () => {
    const files: Record<string, FakeFile> = {}
    const names: string[] = []
    for (let i = 0; i < 12; i++) {
      const rel = 'src/mod' + i + '.ts'
      names.push(rel)
      files[rel] = { content: 'export const v' + i + ' = "' + 'x'.repeat(300) + '"\n' }
    }
    const { io } = fakeIo(files)
    const bundle = await planContext(names, basePlan({ budgetTokens: 400 }), io)
    expect(bundle.totalTokens).toBeLessThanOrEqual(400)
    expect(bundle.withinBudget).toBe(true)
    expect(bundle.included.length).toBeGreaterThan(0)
    expect(bundle.included.length).toBeLessThan(12)
    expect(bundle.skipped.every((s) => s.reason === 'budget')).toBe(true)
  })

  it('truncates head and tail with visible markers, and signature-only for big code', async () => {
    const body = Array.from(
      { length: 120 },
      (_, i) => 'export function fn' + i + '(): void {}'
    ).join('\n')
    const { io } = fakeIo({
      'src/log.ts': { content: Array.from({ length: 200 }, (_, i) => 'log line ' + i).join('\n') },
      'src/big.ts': { content: body },
      'src/tail.log': { content: Array.from({ length: 100 }, (_, i) => 'entry ' + i).join('\n') },
    })
    const bundle = await planContext(
      ['src/log.ts', 'src/big.ts', 'src/tail.log'],
      basePlan({
        budgetTokens: 4000,
        maxFileBytes: 64 * 1024,
        maxFileChars: 700,
        defaultTruncation: 'head',
      }),
      io
    )
    const byPath = new Map(bundle.included.map((f) => [f.relPath, f]))
    expect(byPath.get('src/log.ts')?.truncation).toBe('head')
    expect(byPath.get('src/log.ts')?.content).toContain('[... truncated')
    expect(byPath.get('src/big.ts')?.truncation).toBe('signatures')
    expect(byPath.get('src/big.ts')?.content).toContain('function fn')
    const tail = await planContext(
      ['src/tail.log'],
      basePlan({ budgetTokens: 4000, maxFileChars: 300, defaultTruncation: 'tail' }),
      io
    )
    expect(tail.included[0]?.truncation).toBe('tail')
    expect(tail.included[0]?.content).toContain('[... truncated')
    // The kept tail really is the file's last lines (summary marker rides
    // after the kept block).
    expect(tail.included[0]?.content).toContain('entry 99')
  })

  it('respects secret-scan denies (M18 seam) with a reason', async () => {
    const secret = 'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\naws_secret_access_key=wJalrXUtnFEMI\n'
    const { io } = fakeIo({
      'deploy/env.txt': { content: secret },
      'src/app.ts': { content: CODE },
    })
    const bundle = await planContext(
      ['deploy/env.txt', 'src/app.ts'],
      basePlan({ secretScan: 'block' }),
      io
    )
    const skipped = bundle.skipped.find((s) => s.relPath === 'deploy/env.txt')
    expect(skipped?.reason).toBe('secret-blocked')
    expect(bundle.doc).not.toContain('AKIAIOSFODNN7EXAMPLE')
    const warned = await planContext(
      ['deploy/env.txt', 'src/app.ts'],
      basePlan({ secretScan: 'redact' }),
      io
    )
    // redact mode keeps the file in the bundle but redacts the content
    // (the M18 redaction format is `<REDACTED:rule-id>`).
    const redacted = warned.included.find((f) => f.relPath === 'deploy/env.txt')
    expect(redacted?.content).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(redacted?.content).toContain('REDACTED')
  })
})

describe('core/context-engine — explainability (M43: reasons shown)', () => {
  it('renders the reasons in the document for every skipped and truncated file', async () => {
    const { io } = fakeIo(
      {
        'src/app.ts': { content: CODE },
        'app/logo.png': { content: 'png' },
        'ignored/gen.ts': { content: CODE },
        'src/huge.ts': { content: 'z'.repeat(200_000), size: 200_000 },
      },
      { gitignore: ['ignored/'] }
    )
    const bundle = await planContext(
      ['src/app.ts', 'app/logo.png', 'ignored/gen.ts', 'src/huge.ts'],
      basePlan({ maxFileBytes: 1024, policyDenyGlobs: [] }),
      io
    )
    expect(bundle.doc).toContain('#### Included Files')
    expect(bundle.doc).toContain('#### Skipped')
    expect(bundle.doc).toContain('app/logo.png — binary')
    expect(bundle.doc).toContain('ignored/gen.ts — ignored')
    expect(bundle.doc).toContain('src/huge.ts — too-large')
    // Every included file states its ordering reason too.
    expect(bundle.doc).toContain('src/app.ts')
  })

  it('compiles .vexelignore plus .gitignore patterns into one matcher', () => {
    const matcher = compileGitignore(['dist/', '!dist/keep.txt', '*.log'])
    expect(matcher.matches('dist/x.js')).toBe(true)
    // gitignore(5): a negation cannot re-include a file whose parent
    // directory stays excluded (documented core/ignore behavior).
    expect(matcher.matches('dist/keep.txt')).toBe(true)
    expect(matcher.matches('debug.log')).toBe(true)
    expect(matcher.matches('src/app.ts')).toBe(false)
  })
})

describe('core/context-engine — perf smoke (M43: 50k files < 3 s, generous bound)', () => {
  it('plans a synthetic large listing far under the pathological bound', async () => {
    const files: Record<string, FakeFile> = {}
    const candidates: string[] = []
    for (let i = 0; i < 2000; i++) {
      const rel = 'src/mod' + i + '.ts'
      candidates.push(rel)
      files[rel] = { content: 'export const v' + i + ' = ' + i + '\n' }
    }
    const { io } = fakeIo(files)
    const t0 = performance.now()
    const bundle = await planContext(candidates, basePlan({ budgetTokens: 50_000 }), io)
    const elapsed = performance.now() - t0
    expect(bundle.totalTokens).toBeLessThanOrEqual(50_000)
    // 2000 files exercise every filter; the 50k acceptance lives in the
    // bench. CI machines are slow — 1500 ms is the pathological bound.
    expect(elapsed).toBeLessThan(1500)
  })
})
