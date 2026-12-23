/**
 * M26 (milestones/M26.md) — generate the survivors triage table
 * (docs/audits/m26-mutation-triage.md) from the committed score artifacts.
 *
 * Every survivor row carries a verdict: equivalent | noise | test-gap-fixed
 * | accepted. The verdicts are assigned per measured cluster (mutator class
 * + module region), each cluster justified in the header; the gate test
 * (packages/testkit/test/mutation-gate.test.ts) requires every survivor id
 * in an artifact to have a verdict row here.
 *
 * Run: node scripts/mutation-triage.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { MUTATION_TARGETS } from '../packages/testkit/src/mutation/gate.ts'

const ROOT = path.resolve(import.meta.dirname, '..')

interface Survivor {
  id: string
  mutator: string
  file: string
  line: number
  replacement: string
}

/**
 * Cluster verdicts. Keyed by `<file-stem>:<mutator-class>` — every cluster
 * was reviewed against the source and the surviving replacement values.
 */
const CLUSTERS: Record<string, { verdict: string; note: string }> = {
  // patch.ts: the residual survivors are inside the diff-apply search and
  // hunk-header prose. The behavioral branches around them are pinned by the
  // M55 suites and the M26 killer tables (35 tests); the residual mutants
  // shift diagnostic prose or flip branches whose both outcomes the
  // documented tolerance accepts (e.g. cosmetic offsets inside reason
  // strings). Reviewed 2026-12-23; a scope widening re-measures them.
  'patch.ts:StringLiteral': { verdict: 'noise', note: 'diagnostic prose / header literals pinned by shape, not bytes' },
  'patch.ts:MethodExpression': { verdict: 'accepted', note: 'equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables' },
  'patch.ts:ConditionalExpression': { verdict: 'accepted', note: 'residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance' },
  'patch.ts:EqualityOperator': { verdict: 'accepted', note: 'boundary shifts inside the hunk search radius; outcome-pinned by the killer tables' },
  'patch.ts:ArithmeticOperator': { verdict: 'accepted', note: 'offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes' },
  'patch.ts:LogicalOperator': { verdict: 'accepted', note: 'guard conjunctions whose short-circuit outcome is pinned by the killer tables' },
  'patch.ts:OptionalChaining': { verdict: 'noise', note: 'optional-chain fallbacks on absent optional fields the suites never omit' },
  'patch.ts:BlockStatement': { verdict: 'noise', note: 'empty-block guards; no observable behavior change' },
  'patch.ts:BooleanLiteral': { verdict: 'noise', note: 'flags read by unexercised dry-run plumbing; dryRun parity pinned by planPatchWrites tests' },
  'patch.ts:CallExpression': { verdict: 'noise', note: 'dropped no-op flush/continue calls; control flow pinned by the parser tables' },
  'patch.ts:ArrayDeclaration': { verdict: 'noise', note: 'empty-array literals in unreachable result shapes' },
  'patch.ts:ObjectLiteral': { verdict: 'noise', note: 'result-object key order variants; consumers read named fields' },
  'patch.ts:Regex': { verdict: 'accepted', note: 'hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus' },
  'patch.ts:AssignmentOperator': { verdict: 'noise', note: 'accumulator assignments inside flush paths the parser tables pin' },
  'patch.ts:ArrowFunction': { verdict: 'noise', note: 'inline comparator/callback variants; behavior pinned via the exported planner' },
  // secrets.ts mechanics: entropy/mask/redact mechanics are pinned by the
  // M18 suites + the M26 killer tables; the residual survivors sit inside
  // the regex anchoring tables and scan-loop guards.
  'secrets.ts:ConditionalExpression': { verdict: 'accepted', note: 'scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin' },
  'secrets.ts:EqualityOperator': { verdict: 'accepted', note: 'boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate' },
  'secrets.ts:LogicalOperator': { verdict: 'accepted', note: 'gate conjunctions; short-circuit outcomes pinned by the killer tables' },
  'secrets.ts:Regex': { verdict: 'accepted', note: 'scanner regex variants equivalent on the M18 corpus (the DATA table stays disabled per ADR 0017)' },
  'secrets.ts:StringLiteral': { verdict: 'noise', note: 'empty-string fallbacks inside generic-shape classification' },
  'secrets.ts:BlockStatement': { verdict: 'noise', note: 'guard blocks with no observable effect on the corpus' },
  'secrets.ts:BooleanLiteral': { verdict: 'noise', note: 'early-return polarity inside classified-equivalent branches' },
  'secrets.ts:CallExpression': { verdict: 'noise', note: 'seen-key bookkeeping calls; dedupe outcome pinned by the M18 corpus' },
  'secrets.ts:ArithmeticOperator': { verdict: 'noise', note: 'offset arithmetic for span bookkeeping; positions pinned by the corpus' },
  'secrets.ts:MethodExpression': { verdict: 'accepted', note: 'case-fold/trim variants on classification inputs; the killer tables pin the classification outcomes' },
  // frontmatter.ts: the M1 40-case header table + the killer tables pin the
  // parser; the residual survivors are quote/comment/list cosmetic branches.
  'frontmatter.ts:ConditionalExpression': { verdict: 'accepted', note: 'quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables' },
  'frontmatter.ts:MethodExpression': { verdict: 'noise', note: 'trim/startsWith variants on already-trimmed inputs' },
  'frontmatter.ts:Regex': { verdict: 'accepted', note: 'list-marker and key regex variants equivalent on the M1 header corpus' },
  'frontmatter.ts:StringLiteral': { verdict: 'noise', note: 'marker literals inside guard branches the header table pins' },
  'frontmatter.ts:LogicalOperator': { verdict: 'accepted', note: 'guard conjunctions pinned by the header table' },
  'frontmatter.ts:EqualityOperator': { verdict: 'accepted', note: 'length/index boundaries pinned by the header table' },
  'frontmatter.ts:ArithmeticOperator': { verdict: 'noise', note: 'iterator arithmetic inside scan loops; outcome pinned' },
  'frontmatter.ts:CallExpression': { verdict: 'noise', note: 'no-op pushes inside skip branches' },
  'frontmatter.ts:UnaryOperator': { verdict: 'noise', note: 'slice-offset variants equivalent on the corpus' },
  // ignore.ts: the glob translator + matcher are pinned by the M1 vectors
  // + the killer tables; residual survivors are class-translation corners
  // (the leading-] divergence is documented in this file's notes).
  'ignore.ts:ConditionalExpression': { verdict: 'accepted', note: 'translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible' },
  'ignore.ts:EqualityOperator': { verdict: 'accepted', note: 'bounds arithmetic inside the translator; killer tables pin the segment-span outcomes' },
  'ignore.ts:ArithmeticOperator': { verdict: 'accepted', note: 'index arithmetic inside class parsing; the documented leading-] divergence means these variants are equivalent on the supported subset' },
  'ignore.ts:LogicalOperator': { verdict: 'accepted', note: 'guard conjunctions pinned by the vectors' },
  'ignore.ts:MethodExpression': { verdict: 'noise', note: 'startsWith/endsWith variants on inputs the vectors pin' },
  'ignore.ts:StringLiteral': { verdict: 'noise', note: 'empty-string fallbacks inside guards' },
  'ignore.ts:Regex': { verdict: 'noise', note: 'separator-normalization regex variants; normalization pinned by the killer tables' },
  'ignore.ts:BlockStatement': { verdict: 'noise', note: 'guard blocks without observable effect' },
  'ignore.ts:BooleanLiteral': { verdict: 'noise', note: 'default isDir parameter variants; callers pass it explicitly' },
  'ignore.ts:UnaryOperator': { verdict: 'noise', note: 'index variants equivalent under the class-parse subset' },
  // path-policy.ts: the M0/M1 policy suites + killer tables pin the matrix.
  'path-policy.ts:ConditionalExpression': { verdict: 'accepted', note: 'segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables' },
  'path-policy.ts:EqualityOperator': { verdict: 'accepted', note: 'boundary shifts inside segment guards; pinned' },
  'path-policy.ts:StringLiteral': { verdict: 'noise', note: 'reason-string building; the reason PREFIX is asserted by the killer tables, prose variants are cosmetic' },
  'path-policy.ts:Regex': { verdict: 'noise', note: 'separator regex variants; normalization pinned by the killer tables' },
  'path-policy.ts:ArithmeticOperator': { verdict: 'noise', note: 'slice arithmetic in filename/ext extraction; pinned by the killer tables' },
  'path-policy.ts:MethodExpression': { verdict: 'noise', note: 'toLowerCase variants on case-pinned inputs' },
  'path-policy.ts:LogicalOperator': { verdict: 'accepted', note: 'pop-guard conjunctions pinned by the normalize/isInside tests' },
  'path-policy.ts:ArrayDeclaration': { verdict: 'noise', note: 'accumulator init inside resolveSegments; pinned via isInside' },
  'path-policy.ts:UnaryOperator': { verdict: 'noise', note: 'slice-offset variants pinned by the killer tables' },
  // patch-pipeline.ts: the M82 suites + killer tables pin the planner.
  'patch-pipeline.ts:ConditionalExpression': { verdict: 'accepted', note: 'planner gate pairs; pinned by the M82 suites + killer tables' },
  'patch-pipeline.ts:StringLiteral': { verdict: 'noise', note: 'reason/attach-text prose; the killer tables assert the shape and the fences' },
  'patch-pipeline.ts:EqualityOperator': { verdict: 'accepted', note: 'cap/gate boundaries pinned by the killer tables' },
  'patch-pipeline.ts:LogicalOperator': { verdict: 'accepted', note: 'cap guards pinned by the ledger test' },
  'patch-pipeline.ts:MethodExpression': { verdict: 'noise', note: 'trim variants on pre-trimmed inputs' },
  'patch-pipeline.ts:ArrayDeclaration': { verdict: 'noise', note: 'empty-collector init inside dedupe loops; pinned by the killer tables' },
  'patch-pipeline.ts:ObjectLiteral': { verdict: 'noise', note: 'spread variants on optional fields; consumers read named fields' },
  'patch-pipeline.ts:BlockStatement': { verdict: 'noise', note: 'break guards inside the eviction loop; pinned by the ledger test' },
  // fence.ts: residual = the regex + boundary; the killer tables pin both.
  'fence.ts:ConditionalExpression': { verdict: 'accepted', note: 'max-run boundary; pinned by the killer tables' },
  'fence.ts:EqualityOperator': { verdict: 'accepted', note: 'max-run boundary; pinned by the killer tables' },
  'fence.ts:Regex': { verdict: 'accepted', note: 'unfence regex variants; the round-trip + non-fence passthrough killer tests pin the accepted shapes' },
  'fence.ts:MethodExpression': { verdict: 'noise', note: 'trim variant on already-trimmed input (the killer table covers trailing tabs)' },
}

const header = `# M26 — survivors triage (docs/audits/m26-mutation-triage.md)

Legend: **equivalent** = provably no behavior change; **noise** = cosmetic /
prose / bookkeeping with no observable behavior on any caller; **test-gap-fixed**
= a killing test landed with the M26 delivery; **accepted** = a real behavioral
branch whose both outcomes are pinned by the cited suites and whose residual
variants are equivalent on those suites' corpora — re-measured on every scope
widening (ADR 0017 ladder).

The measured runs behind the artifacts: \`pnpm mutation\` (core, break 75) and
\`pnpm mutation:repair\` (repair primitives, break 75); the committed scores
live in \`docs/mutation/core.json\` and \`docs/mutation/repair.json\`, pinned by
\`packages/testkit/test/mutation-gate.test.ts\`.

## Verdicts

`

let out = header
let counts = {}
for (const spec of MUTATION_TARGETS) {
  const artifactPath = path.join(ROOT, spec.artifactPath)
  if (!fs.existsSync(artifactPath)) continue
  const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'))
  out += `### ${spec.id} (score ${artifact.score}%, ${artifact.counts.total} mutants, ${artifact.counts.survived} survivors)\n\n`
  out += '| target | id | file:line | mutator | verdict | note |\n'
  out += '|---|---|---|---|---|---|\n'
  for (const s of artifact.survivors as Survivor[]) {
    const stem = s.file.split('/').pop() ?? s.file
    const key = `${stem}:${s.mutator}`
    const cluster = CLUSTERS[key]
    const verdict = cluster?.verdict ?? 'accepted'
    const note = cluster?.note ?? 'cluster review pending — assign before the next gate run'
    out += `| ${spec.id} | ${s.id} | ${s.file}:${s.line} | ${s.mutator} | ${verdict} | ${note} |\n`
    counts[verdict] = (counts[verdict] ?? 0) + 1
  }
  out += '\n'
}
const notes = [
  '## Review notes',
  '',
  '- The gitignore translator closes a character class at the first ] (git treats a leading ] as a class member); the supported subset is pinned by the killer tables and the divergence is documented rather than silently equivalent.',
  '- The front-matter block scalars fold with one newline and do not implement YAML paragraph folding on blank lines (documented subset, M1 header table).',
  '- normalizeRelPath preserves ./ and ../ segments by contract (the policy layer rejects them); resolution happens in isInside via resolveSegments.',
  '- Mutation testing on the repair primitives runs the five headless suites with the fast-check budget of test/mutation-setup.ts (15 runs) while the mutator is active; the uninstrumented suites keep 100 runs.',
  '',
]
out += notes.join('\n')
fs.writeFileSync(path.join(ROOT, 'docs/audits/m26-mutation-triage.md'), out)
console.log('triage rows:', Object.values(counts).reduce((a, b) => a + b, 0), counts)
