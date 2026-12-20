/**
 * M64 CLI — the release pipeline dry-run (`pnpm release:dry-run`).
 *
 * The static half of M64's "Full release pipeline dry-run": resolves
 * every `pnpm` script reference in .github/workflows/release.yml against
 * the root package scripts, prints the step classification, and
 * re-renders docs/releases/pipeline-dry-run.md (byte-deterministic; the
 * docs-match test pins it). A forward reference — a workflow step whose
 * script no package defines — is the failure mode that aborted every tag
 * build when the M195 step shipped ahead of its script; this CLI and its
 * gate row keep that class out.
 *
 * Exit codes: 0 = every reference resolves; 1 = at least one unresolved
 * reference (the GA gate fails closed on the same condition).
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  renderPipelineDryRunMarkdown,
  resolveReleasePipeline,
} from '../packages/testkit/src/release-gate/pipeline.ts'

const ROOT = path.resolve(import.meta.dirname, '..')

const workflow = readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8')
const packageJson = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
}
const report = resolveReleasePipeline(workflow, packageJson.scripts)

for (const step of report.steps) {
  const refs =
    step.usesOnly || step.scripts.length === 0
      ? '—'
      : step.scripts.map((s) => `pnpm ${s}`).join(', ')
  console.log(`  ${step.name}  →  ${refs}`)
}
console.log('')

const doc = path.join(ROOT, 'docs/releases/pipeline-dry-run.md')
writeFileSync(doc, renderPipelineDryRunMarkdown(report, packageJson.scripts))
console.log(`wrote ${path.relative(ROOT, doc)}`)

if (report.missing.length > 0) {
  console.error(`\nUNRESOLVED: ${report.missing.map((m) => `pnpm ${m}`).join(', ')}`)
  process.exit(1)
}
console.log('pipeline resolution complete: every reference resolves')
