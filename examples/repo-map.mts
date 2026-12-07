/**
 * M44 example — the repo map engine (@vexel/core).
 *
 * The same buildRepoMap planner the bridge exposes at POST /v1/repo/map
 * (backed by the lazy tree-sitter grammar loader) runs here with the
 * bundled regex fallback extractor over an in-memory fixture: reference-
 * graph ranking puts the hub module first, the token budget elides what
 * it cannot pay for, and the content-hash cache makes the incremental
 * rebuild free for unchanged files.
 *
 * Run: node examples/repo-map.mts
 */
import { buildRepoMap, type RepoMapFileInput } from '../packages/core/src/index.ts'

const HUB = [
  '/** Parses the input into a plan. */',
  'export function parsePlan(input: string): Plan {',
  '  return { steps: [input] }',
  '}',
  '',
  '/** Renders the plan. */',
  'export function renderPlan(plan: Plan): string {',
  '  return plan.steps.join("\\n")',
  '}',
].join('\n')

const SATELLITE = [
  "import { parsePlan, renderPlan } from './hub'",
  '',
  'export function boot(): void {',
  '  const plan = parsePlan("build")',
  '  renderPlan(plan)',
  '}',
].join('\n')

const files: RepoMapFileInput[] = [
  { relPath: 'src/hub.ts', content: HUB },
  { relPath: 'src/boot.ts', content: SATELLITE },
  {
    relPath: 'src/tool.py',
    content: 'def run(path: str) -> int:\n    """Run it."""\n    return 1\n',
  },
  { relPath: 'assets/logo.bin', content: '\u0000bin\u0000' },
]

const cache = new Map()
const first = buildRepoMap(files, { budgetTokens: 260, label: 'demo-repo', cache })
console.log(first.doc)
console.log('---')
console.log(
  'ranks:',
  first.ranks.map((r) => r.relPath + ' (' + r.score.toFixed(4) + ')')
)
console.log(
  'extracted:',
  first.extracted,
  '| reused:',
  first.reused,
  '| skipped:',
  first.skippedFiles
)

// Incremental rebuild: only the touched file re-extracts (cache seam).
const touched = files.map((f) =>
  f.relPath === 'src/boot.ts' ? { ...f, content: f.content + '\n// touched\n' } : f
)
const second = buildRepoMap(touched, { budgetTokens: 260, label: 'demo-repo', cache })
console.log('---')
console.log('after one touch → extracted:', second.extracted, '| reused:', second.reused)
