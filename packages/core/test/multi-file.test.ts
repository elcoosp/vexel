import { describe, expect, it } from 'vitest'

import {
  buildFileTree,
  buildZip,
  planBatchApply,
  planMultiFileAnswer,
  runBatchApply,
} from '../src/multi-file.ts'
import type { BatchApplyPlan, BatchExecutor, BatchWriteStep } from '../src/multi-file.ts'

/**
 * M56 (milestones/M56.md) — Multi-file answers: detect, group, apply all,
 * download zip. Pinned from ROADMAP.md §5 "P2 — Core Product Excellence":
 *
 *   "[M56](milestones/M56.md) Multi-file answers: detect, group, apply all,
 *    download zip"
 *
 * Acceptance criteria pinned here, quoted from milestones/M56.md:
 *   "A 12-file answer applies atomically or not at all."
 *   "Zip structure matches inferred tree."
 *   "Undo restores all files."
 * Scope items pinned below: "Grouping by inferred paths and headers",
 * "Warn on suspicious paths and duplicates", "Batch apply with ordering and
 * rollback of the whole batch on failure" (crash-injection mid-batch from
 * the milestone test plan).
 */

interface AnswerBlock {
  code: string
  lang?: string
  heading?: string
}

/** A 12-file answer whose blocks carry explicit `// file:` header paths. */
function twelveFileAnswer(): AnswerBlock[] {
  const blocks: AnswerBlock[] = []
  const paths = [
    'src/index.ts',
    'src/server.ts',
    'src/routes/api.ts',
    'src/lib/format.ts',
    'src/lib/parse.ts',
    'tests/index.test.ts',
    'tests/api.test.ts',
    'docs/README.md',
    'docs/ARCHITECTURE.md',
    'config/settings.json',
    'config/defaults.json',
    'py/lib.py',
  ]
  for (const relPath of paths) {
    blocks.push({
      heading: '### Update: ' + relPath,
      lang: relPath.endsWith('.ts') ? 'typescript' : 'txt',
      code:
        '// file: ' + relPath + '\nexport const placeholder = ' + String(blocks.length + 1) + '\n',
    })
  }
  return blocks
}

describe('core/multi-file — planMultiFileAnswer grouping (M56)', () => {
  it('detects a 12-file answer, groups by top-level directory in answer order', () => {
    const answer = planMultiFileAnswer(twelveFileAnswer())
    expect(answer.multiFile).toBe(true)
    expect(answer.files).toHaveLength(12)
    // Explicit-header provenance wins for every block.
    expect(answer.files.every((f) => f.source === 'explicit-header')).toBe(true)
    // Files keep the answer order (blockIndex ascending).
    for (let i = 0; i < answer.files.length; i++) expect(answer.files[i]?.blockIndex).toBe(i)
    const dirs = answer.groups.map((g) => g.dir)
    expect(dirs).toEqual(['config', 'docs', 'py', 'src', 'tests'])
    expect(answer.groups.find((g) => g.dir === 'src')?.files).toHaveLength(5)
    expect(answer.groups.find((g) => g.dir === '')).toBeUndefined()
  })

  it('a single-block answer is not a multi-file answer', () => {
    const one = planMultiFileAnswer([{ lang: 'python', code: 'print("hello")\n' }])
    expect(one.multiFile).toBe(false)
    expect(one.files).toHaveLength(1)
    expect(one.groups).toHaveLength(1)
    expect(one.warnings).toHaveLength(0)
  })

  it('uses the heading text as the header-proximity signal (grouping by headers)', () => {
    const answer = planMultiFileAnswer([
      {
        heading: 'The file lives at src/app.ts in the repo',
        lang: 'typescript',
        code: 'export {}\n',
      },
      { heading: '', lang: 'typescript', code: 'export const other = 1\n' },
    ])
    expect(answer.files[0]?.relPath).toBe('src/app.ts')
    expect(answer.files[0]?.source).toBe('nearby-text')
    expect(answer.files[1]?.source).toBe('language-default')
  })

  it('warns on duplicate inferred targets and keeps the last block content plan input', () => {
    const answer = planMultiFileAnswer([
      { lang: 'typescript', code: '// file: src/dupe.ts\nexport const v1 = 1\n' },
      { lang: 'typescript', code: 'export {}\n' },
      { lang: 'typescript', code: '// file: src/dupe.ts\nexport const v2 = 2\n' },
    ])
    expect(answer.multiFile).toBe(true)
    const dupe = answer.files.filter((f) => f.relPath === 'src/dupe.ts')
    expect(dupe).toHaveLength(1)
    // Last block wins: the final version of the file is applied.
    expect(dupe[0]?.blockIndex).toBe(2)
    const warning = answer.warnings.find((w) => w.kind === 'duplicate-target')
    expect(warning?.blockIndices).toEqual([0, 2])
    expect(warning?.relPath).toBe('src/dupe.ts')
  })

  it('warns on suspicious paths: case-insensitive collisions and policy-blocked names', () => {
    const answer = planMultiFileAnswer([
      { lang: 'typescript', code: '// file: SRC/app.ts\nexport const a = 1\n' },
      { lang: 'typescript', code: '// file: src/app.ts\nexport const b = 2\n' },
      { lang: 'shell', code: '// file: run.sh\necho hi\n' },
    ])
    const collision = answer.warnings.find((w) => w.kind === 'suspicious-path')
    expect(collision?.message).toContain('SRC/app.ts')
    const policy = answer.warnings.find((w) => w.kind === 'policy-blocked')
    expect(policy?.relPath).toBe('run.sh')
  })
})

describe('core/multi-file — buildFileTree (tree view with status badges)', () => {
  it('builds a deterministic dir-first tree over the inferred paths', () => {
    const tree = buildFileTree(['src/lib/b.ts', 'src/lib/a.ts', 'src/index.ts', 'README.md'])
    expect(tree.map((n) => n.name)).toEqual(['src', 'README.md'])
    const src = tree[0]
    expect(src?.kind).toBe('dir')
    expect(src?.children?.map((n) => n.name)).toEqual(['lib', 'index.ts'])
    const lib = src?.children?.find((n) => n.name === 'lib')
    expect(lib?.children?.map((n) => n.name)).toEqual(['a.ts', 'b.ts'])
  })
})

describe('core/multi-file — planBatchApply (atomic upfront gate + undo plan)', () => {
  function entriesFrom(
    blocks: AnswerBlock[]
  ): Array<{ relPath: string; after: string; before: string | null }> {
    const answer = planMultiFileAnswer(blocks)
    return answer.files.map((f) => ({
      relPath: f.relPath,
      after: blocks[f.blockIndex]?.code ?? '',
      before: null,
    }))
  }

  it('a 12-file answer produces 12 ordered write steps and one undo step each', () => {
    const plan = planBatchApply({ entries: entriesFrom(twelveFileAnswer()) })
    expect(plan.ok).toBe(true)
    expect(plan.refusals).toHaveLength(0)
    expect(plan.writes).toHaveLength(12)
    expect(plan.writes.every((w) => w.verdict === 'allow')).toBe(true)
    expect(plan.undo).toHaveLength(12)
    expect(plan.undo.every((u) => u.kind === 'delete')).toBe(true)
  })

  it('one policy-blocked entry refuses the WHOLE batch before any write (atomic or not at all)', () => {
    const entries = entriesFrom(twelveFileAnswer())
    entries.push({ relPath: 'evil.sh', after: 'rm -rf /\n', before: null })
    const plan = planBatchApply({ entries })
    expect(plan.ok).toBe(false)
    expect(plan.writes).toHaveLength(0)
    expect(plan.undo).toHaveLength(0)
    expect(plan.refusals.map((r) => r.relPath)).toEqual(['evil.sh'])
    expect(plan.refusals[0]?.reasons[0]).toContain('SEC-06')
  })

  it('overwrites keep their needs-confirm verdict and restore-undo steps', () => {
    const plan = planBatchApply({
      entries: [
        { relPath: 'src/index.ts', after: 'export const v = 2\n', before: 'export const v = 1\n' },
        { relPath: 'src/new.ts', after: 'export const n = 1\n', before: null },
      ],
    })
    expect(plan.ok).toBe(true)
    expect(plan.writes[0]?.verdict).toBe('needs-confirm')
    expect(plan.writes[0]?.needsConfirm).toBe(true)
    expect(plan.undo[0]).toEqual({
      relPath: 'src/index.ts',
      kind: 'restore',
      content: 'export const v = 1\n',
    })
    expect(plan.undo[1]).toEqual({ relPath: 'src/new.ts', kind: 'delete', content: null })
  })
})

describe('core/multi-file — runBatchApply (crash-injection mid-batch)', () => {
  function planFromTwelve(): BatchApplyPlan {
    return planBatchApply({
      entries: planMultiFileAnswer(twelveFileAnswer()).files.map((f) => ({
        relPath: f.relPath,
        after: twelveFileAnswer()[f.blockIndex]?.code ?? '',
        before: null,
      })),
    })
  }

  it('rolls the whole batch back when a mid-batch write fails (atomic or not at all)', async () => {
    const plan = planFromTwelve()
    expect(plan.ok).toBe(true)
    const writes: string[] = []
    const undone: string[] = []
    const exec: BatchExecutor = {
      write: async (step: BatchWriteStep) => {
        writes.push(step.relPath)
        // Crash injected mid-batch: the 5th write fails after 4 succeeded.
        if (writes.length === 5) return { ok: false, error: 'E_PIPE_BROKEN' }
        return { ok: true, journalId: 'j-' + step.relPath }
      },
      undo: async (journalId: string) => {
        undone.push(journalId)
        return true
      },
    }
    const outcome = await runBatchApply(plan, exec)
    expect(outcome.failed?.relPath).toBe(plan.writes[4]?.relPath)
    expect(outcome.committed).toHaveLength(0)
    expect(outcome.undone).toHaveLength(4)
    // Undo ran in REVERSE write order (rollback of the whole batch).
    expect(outcome.undone).toEqual([
      'src/lib/format.ts',
      'src/routes/api.ts',
      'src/server.ts',
      'src/index.ts',
    ])
    expect(undone).toEqual([
      'j-src/lib/format.ts',
      'j-src/routes/api.ts',
      'j-src/server.ts',
      'j-src/index.ts',
    ])
  })

  it('commits every step in order when nothing fails', async () => {
    const plan = planFromTwelve()
    const committed: string[] = []
    const exec: BatchExecutor = {
      write: async (step) => {
        committed.push(step.relPath)
        return { ok: true, journalId: 'j-' + step.relPath }
      },
      undo: async () => false,
    }
    const outcome = await runBatchApply(plan, exec)
    expect(outcome.failed).toBeNull()
    expect(outcome.undone).toHaveLength(0)
    expect(committed).toHaveLength(12)
    expect(outcome.committed).toEqual(committed)
    // Each committed step carries its transport journal id (Undo-all source).
    expect(outcome.journals.get('py/lib.py')).toBe('j-py/lib.py')
  })

  it('refused plans never call the executor', async () => {
    const refused = planBatchApply({
      entries: [{ relPath: '.git/hooks/x', after: 'nope\n', before: null }],
    })
    expect(refused.ok).toBe(false)
    let called = 0
    const exec: BatchExecutor = {
      write: async () => {
        called += 1
        return { ok: true }
      },
      undo: async () => true,
    }
    const outcome = await runBatchApply(refused, exec)
    expect(called).toBe(0)
    expect(outcome.committed).toHaveLength(0)
    expect(outcome.failed).toBeNull()
  })
})

describe('core/multi-file — planBatchApply undo restores all files (M56 acceptance)', () => {
  it('applying the undo plan over an in-memory disk restores every before-content', async () => {
    const disk = new Map<string, string>([
      ['src/index.ts', 'const before = 1\n'],
      ['src/other.ts', 'const other = true\n'],
    ])
    const plan = planBatchApply({
      entries: [
        { relPath: 'src/index.ts', after: 'const after = 2\n', before: 'const before = 1\n' },
        { relPath: 'src/created.ts', after: 'new content\n', before: null },
      ],
    })
    const exec: BatchExecutor = {
      write: async (step) => {
        disk.set(step.relPath, step.after)
        return { ok: true, journalId: step.relPath }
      },
      undo: async () => true,
    }
    const outcome = await runBatchApply(plan, exec)
    expect(outcome.failed).toBeNull()
    // The M56 acceptance "Undo restores all files": every undo step returns
    // the disk to its pre-batch state.
    for (const step of plan.undo) {
      if (step.kind === 'restore') disk.set(step.relPath, step.content ?? '')
      else disk.delete(step.relPath)
    }
    expect(disk.get('src/index.ts')).toBe('const before = 1\n')
    expect(disk.has('src/created.ts')).toBe(false)
    expect(disk.get('src/other.ts')).toBe('const other = true\n')
  })
})

// ---------------------------------------------------------------------------
// buildZip — a minimal STORE-method zip reader for the structural check.
// ---------------------------------------------------------------------------

interface ZipParsedEntry {
  name: string
  content: string
}

function readZip(bytes: Uint8Array): ZipParsedEntry[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // Locate the EOCD record (scan the last 64 KiB, no zip comment support).
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('no EOCD')
  const count = dv.getUint16(eocd + 10, true)
  let ptr = dv.getUint32(eocd + 16, true)
  const out: ZipParsedEntry[] = []
  const td = new TextDecoder()
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(ptr, true) !== 0x02014b50) throw new Error('bad central directory')
    const method = dv.getUint16(ptr + 10, true)
    const size = dv.getUint32(ptr + 24, true)
    const nameLen = dv.getUint16(ptr + 28, true)
    const extraLen = dv.getUint16(ptr + 30, true)
    const commentLen = dv.getUint16(ptr + 32, true)
    const localOff = dv.getUint32(ptr + 42, true)
    const name = td.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen))
    // Local header: name may differ (extra field), re-read content there.
    if (dv.getUint32(localOff, true) !== 0x04034b50) throw new Error('bad local header ' + name)
    const lNameLen = dv.getUint16(localOff + 26, true)
    const lExtraLen = dv.getUint16(localOff + 28, true)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    const raw = bytes.subarray(dataStart, dataStart + size)
    if (method !== 0) throw new Error('non-STORE entry ' + name)
    out.push({ name, content: td.decode(raw) })
    ptr += 46 + nameLen + extraLen + commentLen
  }
  return out
}

describe('core/multi-file — buildZip (M56 acceptance: zip structure matches tree)', () => {
  it('preserves the inferred tree exactly over a 12-file answer', () => {
    const answer = planMultiFileAnswer(twelveFileAnswer())
    const zip = buildZip(
      answer.files.map((f) => ({
        relPath: f.relPath,
        content: twelveFileAnswer()[f.blockIndex]?.code ?? '',
      }))
    )
    expect(zip.refused).toHaveLength(0)
    expect(zip.entries).toHaveLength(12)
    const parsed = readZip(zip.bytes)
    expect(parsed.map((e) => e.name)).toEqual(answer.files.map((f) => f.relPath))
    for (const entry of parsed) {
      expect(entry.content).toContain('// file: ' + entry.name)
    }
    // Deterministic bytes: same input, same output (reproducible-build rule).
    const again = buildZip(
      answer.files.map((f) => ({
        relPath: f.relPath,
        content: twelveFileAnswer()[f.blockIndex]?.code ?? '',
      }))
    )
    expect(Array.from(again.bytes)).toEqual(Array.from(zip.bytes))
  })

  it('refuses traversal, executables and duplicate paths instead of writing them', () => {
    const zip = buildZip([
      { relPath: 'ok.txt', content: 'fine\n' },
      { relPath: '../escape.txt', content: 'nope\n' },
      { relPath: 'run.sh', content: 'echo\n' },
      { relPath: 'ok.txt', content: 'dupe\n' },
    ])
    expect(zip.entries).toEqual(['ok.txt'])
    expect(zip.refused.map((r) => r.relPath)).toEqual(['../escape.txt', 'run.sh', 'ok.txt'])
    const parsed = readZip(zip.bytes)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.content).toBe('fine\n')
  })
})
