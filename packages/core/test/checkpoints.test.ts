/**
 * M81 — checkpoints: shadow-git snapshots and one-click rollback (core
 * half: the pure decision tables the companion plumbing executes).
 *
 * milestones/M81.md scope: "snapshot only tracked/allowed files with size
 * caps", "Retention policy and pruning; handle large binaries by
 * exclusion", "restore (full or per-file)".
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "Restore returns the exact prior bytes for all included files" —
 *     the restore plan names the exact file set and byte counts the
 *     companion writes via `git checkout-index` (the companion suite
 *     proves the round trip with real git).
 *   - "User `.git` untouched (test)" — the include plan never admits
 *     `.git` internals, and the companion plumbing pins the user's
 *     `.git` byte-identical across snapshot+restore.
 *   - "Checkpoint of a 50k-file repo < 2 s incremental" — the companion
 *     bench (packages/companion/bench/checkpoints.bench.ts) gates the
 *     incremental snapshot; this suite pins the decision shapes it runs.
 */
import { describe, expect, it } from 'vitest'
import {
  planCheckpointInclude,
  planCheckpointRestore,
  planCheckpointRetention,
  type CheckpointEntry,
  type CheckpointEntryWithFiles,
} from '../src/checkpoints.ts'

function entry(
  id: string,
  ts: number,
  opts: { label?: string; auto?: boolean; files?: number; bytes?: number; pinned?: boolean } = {}
): CheckpointEntry {
  return {
    id,
    ts,
    ...(opts.label !== undefined ? { label: opts.label } : {}),
    ...(opts.auto === true ? { auto: true } : {}),
    files: opts.files ?? 1,
    bytes: opts.bytes ?? 100,
    ...(opts.pinned === true ? { pinned: true } : {}),
  }
}

describe('M81 planCheckpointInclude — size caps, defaults, globs', () => {
  const files = [
    { relPath: 'src/main.ts', sizeBytes: 1200 },
    { relPath: 'assets/logo.png', sizeBytes: 300 },
    { relPath: 'assets/video.mp4', sizeBytes: 5 * 1024 * 1024 },
    { relPath: '.git/HEAD', sizeBytes: 41 },
    { relPath: '.vexel/cache.json', sizeBytes: 10 },
    { relPath: 'build/out.js', sizeBytes: 900 },
  ]

  it('includes the small source files and classifies the rest honestly', () => {
    const plan = planCheckpointInclude(files)
    const verdict = (relPath: string): string =>
      plan.decisions.find((d) => d.relPath === relPath)?.verdict ?? 'missing'
    expect(plan.include.map((f) => f.relPath)).toEqual([
      'src/main.ts',
      'assets/logo.png',
      'build/out.js',
    ])
    expect(verdict('assets/video.mp4')).toBe('too-large')
    expect(verdict('.git/HEAD')).toBe('ignored')
    expect(verdict('.vexel/cache.json')).toBe('ignored')
    expect(plan.includedBytes).toBe(1200 + 300 + 900)
    expect(plan.droppedFiles).toBe(3)
  })

  it('honors a custom size cap and extra exclude globs', () => {
    const plan = planCheckpointInclude(files, { maxFileBytes: 1000, excludeGlobs: ['build/**'] })
    expect(plan.include.map((f) => f.relPath)).toEqual(['assets/logo.png'])
    const verdict = (relPath: string): string =>
      plan.decisions.find((d) => d.relPath === relPath)?.verdict ?? 'missing'
    expect(verdict('src/main.ts')).toBe('too-large')
    expect(verdict('build/out.js')).toBe('excluded')
    expect(verdict('assets/logo.png')).toBe('included')
  })

  it('is honest about a mid-file size (the plan reports, never silently trims)', () => {
    const plan = planCheckpointInclude(files, { maxFileBytes: 0 })
    expect(plan.include.length).toBe(0)
    expect(plan.droppedFiles).toBe(files.length)
  })

  it('respects the hard file cap (stop including, keep counting)', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ relPath: 'f' + String(i), sizeBytes: 1 }))
    const plan = planCheckpointInclude(many, { maxFiles: 3 })
    expect(plan.include.length).toBe(3)
    expect(plan.droppedFiles).toBe(7)
  })
})

describe('M81 planCheckpointRetention — newest-first, pinned survive', () => {
  const now = Date.parse('2026-03-01T12:00:00Z')
  const day = 24 * 60 * 60 * 1000
  const entries: readonly CheckpointEntry[] = [
    entry('c1', now - 1 * day, { label: 'before refactor' }),
    entry('c2', now - 2 * day, { auto: true }),
    entry('c3', now - 40 * day, { pinned: true }),
    entry('c4', now - 41 * day, { label: 'ancient, unpinned' }),
    entry('c5', now - 3 * day),
  ]

  it('keeps the newest maxCount entries (plus the pinned set) and drops the rest', () => {
    const res = planCheckpointRetention(entries, { maxCount: 2, now })
    // Newest first: c1 (1d) then c2 (2d); c5 (3d) misses the budget; the
    // pinned c3 survives the count budget by design.
    expect(res.keep.map((e) => e.id)).toEqual(['c1', 'c2', 'c3'])
    expect(res.dropped.map((e) => e.id)).toEqual(['c5', 'c4'])
  })

  it('pinned entries always survive the count and the age budget', () => {
    const res = planCheckpointRetention(entries, { maxCount: 2, maxAgeDays: 10, now })
    // c1/c2 fit the budget; c5 misses it (stale is not the issue — the
    // count is); the pinned c3 keeps despite 40 days of age.
    expect(res.keep.map((e) => e.id)).toEqual(['c1', 'c2', 'c3'])
    expect(res.dropped.map((e) => e.id)).toEqual(['c5', 'c4'])
  })

  it('the age budget drops stale unpinned entries even under the count', () => {
    const res = planCheckpointRetention(entries, { maxCount: 10, maxAgeDays: 10, now })
    expect(res.keep.map((e) => e.id)).toEqual(['c1', 'c2', 'c5', 'c3'])
    expect(res.dropped.map((e) => e.id)).toEqual(['c4'])
  })

  it('an empty budget keeps nothing but the pinned set', () => {
    const res = planCheckpointRetention(entries, { maxCount: 0, now })
    expect(res.keep.map((e) => e.id)).toEqual(['c3'])
    expect(res.dropped.length).toBe(4)
  })
})

describe('M81 planCheckpointRestore — full and per-file plans', () => {
  const files = [
    { relPath: 'src/a.ts', bytes: 100 },
    { relPath: 'src/b.ts', bytes: 200 },
    { relPath: 'docs/readme.md', bytes: 50 },
  ]
  const entries: readonly CheckpointEntryWithFiles[] = [
    { id: 'c1', ts: 1, files: files.length, bytes: 350, fileList: files },
    { id: 'c2', ts: 2, files: 0, bytes: 0, fileList: [] },
  ]

  it('plans the FULL restore over the exact snapshot content', () => {
    const res = planCheckpointRestore(entries, 'c1')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.plan.mode).toBe('full')
    expect(res.plan.files.map((f) => f.relPath)).toEqual(['src/a.ts', 'src/b.ts', 'docs/readme.md'])
    expect(res.plan.totalBytes).toBe(350)
    expect(res.plan.requested).toEqual([])
  })

  it('plans a per-file restore over the requested subset', () => {
    const res = planCheckpointRestore(entries, 'c1', { paths: ['src/b.ts', 'docs/readme.md'] })
    if (!res.ok) return
    expect(res.plan.mode).toBe('files')
    expect(res.plan.files.map((f) => f.relPath)).toEqual(['src/b.ts', 'docs/readme.md'])
    expect(res.plan.totalBytes).toBe(250)
    expect(res.plan.requested).toEqual(['src/b.ts', 'docs/readme.md'])
  })

  it('an unknown checkpoint id is E_NO_ENTRY (never a fabricated plan)', () => {
    const res = planCheckpointRestore(entries, 'nope')
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.code).toBe('E_NO_ENTRY')
  })

  it('a requested path the snapshot never held is E_UNKNOWN_PATH', () => {
    const res = planCheckpointRestore(entries, 'c1', { paths: ['src/ghost.ts'] })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.code).toBe('E_UNKNOWN_PATH')
    expect(res.reason).toContain('src/ghost.ts')
  })

  it('an absent or empty path request IS the full restore (no accidental no-op)', () => {
    const res = planCheckpointRestore(entries, 'c1', { paths: [] })
    if (!res.ok) return
    expect(res.plan.mode).toBe('full')
    expect(res.plan.files.length).toBe(3)
  })
})
