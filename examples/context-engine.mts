/**
 * M43 example — the shared context engine (@vexel/core).
 *
 * The same planContext planner powers the bridge's POST /v1/context/plan
 * and the extension's local FS-Access folder pack; here it runs with an
 * in-memory I/O adapter to show the seam: ignore rules, ordering
 * (selections > entry points > recent > source > docs > tests), token
 * budgeting from the M42 estimator, truncation and full skip reasons.
 *
 * Run: node examples/context-engine.mts
 */
import { planContext, type ContextIo } from '../packages/core/src/index.ts'

const FILES: Record<string, string> = {
  'src/index.ts': 'export function main(): void {\n  boot()\n}\n',
  'src/app.ts': 'export const app = "handler"\n',
  'src/app.test.ts': 'test("app", () => {})\n',
  'docs/readme.md': '# Demo\n\nDocs rank below source.\n',
  'generated/schema.ts': 'export const gen = true\n',
  'app/logo.png': '\u0000not a png\u0000',
}

const io: ContextIo = {
  stat: async (rel) => {
    const content = FILES[rel]
    return content === undefined
      ? null
      : { size: new TextEncoder().encode(content).length, isFile: true, isSymlink: false }
  },
  read: async (rel, cap) => (FILES[rel] ?? '').slice(0, cap),
  ignorePatterns: () => ['generated/'],
}

const bundle = await planContext(
  Object.keys(FILES),
  {
    selections: ['src/app.ts'],
    includeGlobs: [],
    excludeGlobs: [],
    budgetTokens: 600,
    maxFileBytes: 64 * 1024,
    recentPaths: ['src/index.ts'],
    label: 'demo-workspace',
  },
  io
)

console.log(bundle.document)
console.log('---')
console.log('total tokens:', bundle.totalTokens, '| within budget:', bundle.withinBudget)
console.log(
  'included:',
  bundle.included.map((f) => f.relPath + ' (' + f.reason + ')')
)
console.log(
  'skipped:',
  bundle.skipped.map((s) => s.relPath + ' — ' + s.reason)
)
