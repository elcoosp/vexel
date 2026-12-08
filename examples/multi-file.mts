/**
 * M56 example — multi-file answers: detect, group, apply all, download zip.
 *
 * Walks the exact flow the save drawer's batch panel runs
 * (milestones/M56.md): detecting the files of one answer (grouping by
 * inferred paths and headers), the duplicate/suspicious warnings, the
 * tree view skeleton, the atomic batch gate ("a 12-file answer applies
 * atomically or not at all"), the crash-injected rollback over an
 * in-memory executor, and the zip export whose structure matches the
 * inferred tree.
 *
 * Run: node examples/multi-file.mts
 */
import {
  buildFileTree,
  buildZip,
  planBatchApply,
  planMultiFileAnswer,
  runBatchApply,
  type BatchExecutor,
} from '../packages/core/src/index.ts'

// 1. A five-file answer — one block per file, each with an explicit header.
const blocks = [
  {
    heading: '### The entrypoint',
    lang: 'typescript',
    code: '// file: src/index.ts\nexport const start = 1\n',
  },
  {
    heading: '### Server wiring',
    lang: 'typescript',
    code: '// file: src/server.ts\nexport const listen = 2\n',
  },
  {
    heading: '### The util module',
    lang: 'typescript',
    code: '// file: src/lib/util.ts\nexport const util = 3\n',
  },
  {
    heading: '### Tests',
    lang: 'typescript',
    code: '// file: tests/app.test.ts\nexport const t = 4\n',
  },
  { heading: '### Docs', lang: 'markdown', code: '// file: docs/README.md\n# Demo\n' },
]

// 2. Detection + grouping ("Grouping by inferred paths and headers").
const answer = planMultiFileAnswer(blocks)
console.log(
  'multi-file answer:',
  answer.multiFile,
  '— files:',
  answer.files.map((f) => f.relPath)
)
console.log(
  'top-level groups:',
  answer.groups.map((g) => g.dir + '[' + g.files.length + ']')
)

// 3. Warnings: a duplicated target keeps the LAST block and warns.
const withDupe = planMultiFileAnswer([
  ...blocks,
  {
    heading: '### Server wiring (fixed)',
    lang: 'typescript',
    code: '// file: src/server.ts\nexport const listen = 99\n',
  },
])
console.log(
  '\nduplicate warning:',
  withDupe.warnings.find((w) => w.kind === 'duplicate-target')?.message
)

// 4. The tree view skeleton (the UI attaches status badges from disk state).
console.log('\ntree:')
const show = (nodes: ReturnType<typeof buildFileTree>, depth: number): void => {
  for (const n of nodes) {
    console.log('  '.repeat(depth) + (n.kind === 'dir' ? n.name + '/' : n.name))
    if (n.children) show(n.children, depth + 1)
  }
}
show(buildFileTree(answer.files.map((f) => f.relPath)), 1)

// 5. The atomic batch plan + a crash-injected rollback.
const disk = new Map<string, string>([['src/index.ts', 'export const start = 0\n']])
const plan = planBatchApply({
  entries: answer.files.map((f) => ({
    relPath: f.relPath,
    after: blocks[f.blockIndex]?.code ?? '',
    before: disk.get(f.relPath) ?? null,
  })),
})
console.log(
  '\nbatch plan ok:',
  plan.ok,
  '— writes:',
  plan.writes.length,
  '— undo steps:',
  plan.undo.length
)

const failing: BatchExecutor = {
  write: async (step) => {
    if (step.relPath === 'src/lib/util.ts') return { ok: false, error: 'E_PIPE_BROKEN (injected)' }
    disk.set(step.relPath, step.after)
    return { ok: true, journalId: 'j-' + step.relPath }
  },
  undo: async (journalId) => {
    const relPath = journalId.slice(2)
    const step = plan.undo.find((u) => u.relPath === relPath)
    if (!step) return false
    if (step.kind === 'delete') disk.delete(relPath)
    else disk.set(relPath, step.content ?? '')
    return true
  },
}
const outcome = await runBatchApply(plan, failing)
console.log('crash-injected run → failed at:', outcome.failed, '— rolled back:', outcome.undone)
console.log(
  'disk after rollback:',
  [...disk.entries()].map(([p, c]) => p + '=' + JSON.stringify(c))
)

// 6. Zip export — the structure matches the inferred tree.
const zip = buildZip(
  answer.files.map((f) => ({ relPath: f.relPath, content: blocks[f.blockIndex]?.code ?? '' }))
)
console.log(
  '\nzip entries:',
  zip.entries,
  '— bytes:',
  zip.bytes.length,
  '— refused:',
  zip.refused.length
)
