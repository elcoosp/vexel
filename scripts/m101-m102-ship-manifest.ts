/**
 * Ship manifest generator — one [[commit]] block per dirty file, ordered so
 * dependencies land first (core fix → harness → tests → corpus → CI → docs →
 * example → plan ticks). Run: node scripts/m101-m102-ship-manifest.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'

const REPO = '/home/z/my-project/vexel'
process.chdir(REPO)

const dirty = execSync('git status --porcelain -uall', { encoding: 'utf8' })
  .split('\n')
  .filter((l) => l.trim() !== '')
  .map((l) => l.slice(3).trim())
  .sort()

/** Commit message per file — dependency order and per-file specificity. */
const MESSAGES: Record<string, string> = {
  // --- M101: core fixes first (the layer that owns the contract) ---
  'packages/core/src/patch.ts': 'fix(core): guard the diff --git guess paths with checkPatchPath',
  'packages/core/src/path-policy.ts': 'feat(core): add the isCaseSensitive platform case class',
  'packages/companion/src/services/index.ts':
    'fix(companion): stage review patches in an O_EXCL mkdtemp dir',
  'packages/core/test/patch.test.ts':
    'test(core): pin the hostile git-guess-path denial regression',
  // --- M101: fuzz targets (impl before registry consumers) ---
  'packages/testkit/src/fuzz/targets.ts':
    'feat(testkit): register the four M101 companion fuzz targets',
  'packages/testkit/src/fuzz/session.ts':
    'fix(testkit): make the crash oracle test the minimized candidate',
  // --- M101: corpus seeds (data the tests and nightly replay) ---
  'packages/testkit/corpus/companion-framing/seeds/empty-stream.json':
    'test(testkit): seed the empty-stream framing corpus entry',
  'packages/testkit/corpus/companion-framing/seeds/header-only-fragment.json':
    'test(testkit): seed the header-only fragment framing entry',
  'packages/testkit/corpus/companion-framing/seeds/max-cap-exact-frame.json':
    'test(testkit): seed the max-cap exact frame entry',
  'packages/testkit/corpus/companion-framing/seeds/oversized-header-poisons.json':
    'test(testkit): seed the oversized-header poison framing entry',
  'packages/testkit/corpus/companion-framing/seeds/truncated-mid-payload.json':
    'test(testkit): seed the truncated-mid-payload framing entry',
  'packages/testkit/corpus/companion-framing/seeds/two-frames-back-to-back.json':
    'test(testkit): seed the two-frame back-to-back entry',
  'packages/testkit/corpus/companion-framing/seeds/valid-hello-frame.json':
    'test(testkit): seed the valid hello frame entry',
  'packages/testkit/corpus/companion-envelope/seeds/malformed-json.json':
    'test(testkit): seed the malformed-json envelope entry',
  'packages/testkit/corpus/companion-envelope/seeds/truncated-utf8.json':
    'test(testkit): seed the truncated-utf8 envelope entry',
  'packages/testkit/corpus/companion-envelope/seeds/unknown-shape.json':
    'test(testkit): seed the unknown-shape envelope entry',
  'packages/testkit/corpus/companion-envelope/seeds/valid-event.json':
    'test(testkit): seed the valid event envelope entry',
  'packages/testkit/corpus/companion-envelope/seeds/valid-hello.json':
    'test(testkit): seed the valid hello envelope entry',
  'packages/testkit/corpus/companion-envelope/seeds/valid-reject.json':
    'test(testkit): seed the valid reject envelope entry',
  'packages/testkit/corpus/companion-envelope/seeds/valid-req.json':
    'test(testkit): seed the valid req envelope entry',
  'packages/testkit/corpus/companion-envelope/seeds/valid-res-err.json':
    'test(testkit): seed the valid res-err envelope entry',
  'packages/testkit/corpus/companion-envelope/seeds/valid-res-ok.json':
    'test(testkit): seed the valid res-ok envelope entry',
  'packages/testkit/corpus/companion-envelope/seeds/valid-stream.json':
    'test(testkit): seed the valid stream envelope entry',
  'packages/testkit/corpus/companion-envelope/seeds/wrong-field-type.json':
    'test(testkit): seed the wrong-field-type envelope entry',
  'packages/testkit/corpus/path-policy/seeds/clean-relative-path.json':
    'test(testkit): seed the clean-relative-path policy entry',
  'packages/testkit/corpus/path-policy/seeds/env-file-deny.json':
    'test(testkit): seed the env-file deny policy entry',
  'packages/testkit/corpus/path-policy/seeds/executable-ext-deny.json':
    'test(testkit): seed the executable-ext deny policy entry',
  'packages/testkit/corpus/path-policy/seeds/hidden-segment-deny.json':
    'test(testkit): seed the hidden-segment deny policy entry',
  'packages/testkit/corpus/path-policy/seeds/leading-separator-stripped.json':
    'test(testkit): seed the leading-separator policy entry',
  'packages/testkit/corpus/path-policy/seeds/long-normalized-path.json':
    'test(testkit): seed the long-normalized-path policy entry',
  'packages/testkit/corpus/path-policy/seeds/plain-nested-path-accepted.json':
    'test(testkit): seed the plain-nested-path policy entry',
  'packages/testkit/corpus/path-policy/seeds/traversal-deny.json':
    'test(testkit): seed the traversal-deny policy entry',
  'packages/testkit/corpus/path-policy/seeds/unicode-segments.json':
    'test(testkit): seed the unicode-segments policy entry',
  'packages/testkit/corpus/path-policy/seeds/windows-separator-traversal.json':
    'test(testkit): seed the windows-separator traversal entry',
  'packages/testkit/corpus/patch-parse/seeds/absolute-target-denied.json':
    'test(testkit): seed the absolute-target patch denial entry',
  'packages/testkit/corpus/patch-parse/seeds/backslash-path-denied.json':
    'test(testkit): seed the backslash-path patch denial entry',
  'packages/testkit/corpus/patch-parse/seeds/begin-patch-update.json':
    'test(testkit): seed the begin-patch update entry',
  'packages/testkit/corpus/patch-parse/seeds/git-style-patch.json':
    'test(testkit): seed the git-style patch entry',
  'packages/testkit/corpus/patch-parse/seeds/hunk-only-document.json':
    'test(testkit): seed the hunk-only patch document entry',
  'packages/testkit/corpus/patch-parse/seeds/plain-prose-zero-files.json':
    'test(testkit): seed the plain-prose zero-files entry',
  'packages/testkit/corpus/patch-parse/seeds/traversal-target-denied.json':
    'test(testkit): seed the traversal-target patch denial entry',
  'packages/testkit/corpus/patch-parse/seeds/unified-style-patch.json':
    'test(testkit): seed the unified-style patch entry',
  'packages/testkit/corpus/patch-parse/crashes/pin-git-guess-absolute-target.json':
    'test(testkit): pin the git-guess absolute-target crash corpus entry',
  'packages/testkit/corpus/patch-parse/crashes/pin-git-guess-traversal-target.json':
    'test(testkit): pin the git-guess traversal-target crash entry',
  'scripts/m101-corpus-bootstrap.ts':
    'test(testkit): add the verified M101 corpus bootstrap script',
  // --- M101: tests ---
  'packages/testkit/test/companion-fuzz.test.ts':
    'test(testkit): pin the M101 target contracts and session suites',
  'packages/testkit/test/fuzz-harness.test.ts':
    'test(testkit): assert the minimized crash artifact reproduces',
  'packages/extension/test/dom/workflow-runner.dom.test.ts':
    'test(extension): restore the M95 resume insert counter',
  // --- M101: bench, CI, docs, example, changeset ---
  'packages/testkit/bench/companion-fuzz.bench.ts':
    'feat(testkit): bench the M101 fuzz-target run cost',
  '.github/workflows/static-analysis.yml': 'ci(security): add the CodeQL static-analysis workflow',
  '.github/workflows/fuzz-nightly.yml':
    'ci(fuzz): note the six-target budget split in the nightly job',
  'docs/security/companion-privilege-review.md':
    'docs(security): the M101 companion privilege review',
  'docs/security/pen-test-readiness.md':
    'docs(security): the M101 pen-test scope and remediation tracker',
  'examples/companion-security-fuzz.mts':
    'docs(examples): the M101 companion-security fuzz walkthrough',
  '.changeset/m101-companion-security.md': 'chore(changeset): the M101 release note',
  // --- M102: harness (impl before consumers) ---
  'packages/testkit/src/platform-parity/fixtures.ts':
    'feat(testkit): the M102 hostile fixture tree tables',
  'packages/testkit/src/platform-parity/scenarios.ts':
    'feat(testkit): the M102 parity scenario runner over real fs',
  'packages/testkit/src/platform-parity/matrix.ts':
    'feat(testkit): the M102 OS/arch parity matrix engine',
  'packages/testkit/src/platform-parity/install-matrix.ts':
    'feat(testkit): the M102 scripted install matrix over M67 derivations',
  'packages/testkit/src/platform-parity/parity-cli.ts': 'feat(testkit): the pnpm parity gate CLI',
  'packages/testkit/src/platform-parity/index.ts': 'feat(testkit): the platform-parity public seam',
  'packages/testkit/test/platform-parity.test.ts':
    'test(testkit): pin the M102 parity acceptance criteria',
  'packages/testkit/bench/platform-parity.bench.ts':
    'feat(testkit): bench the parity harness scenario cost',
  // --- M102: CI, docs, example, changeset ---
  '.github/workflows/ci.yml': 'ci(ci): run the parity gate and add the ARM and Intel mac legs',
  'docs/platform-parity.md': 'docs(platform): the generated M102 platform parity matrix',
  'examples/platform-parity.mts': 'docs(examples): the M102 platform parity walkthrough',
  '.changeset/m102-platform-parity.md': 'chore(changeset): the M102 release note',
  // --- shared wiring ---
  'package.json': 'build(repo): wire the parity script and the two M101/M102 benches',
  'scripts/m101-m102-ship-manifest.ts':
    'build(repo): generate the one-commit-per-file ship manifest',
  'AGENTS.md': 'docs(agents): map the M101 fuzz and M102 parity seams',
  // --- plan ticks last ---
  'milestones/M101.md': 'docs(plan): tick the delivered m101 scope and criteria',
  'milestones/M102.md': 'docs(plan): tick the delivered m102 scope and criteria',
  'packages/companion/test/mcp-server-host.unit.test.ts': 'test(companion): type the dispatch wrapper context',
'packages/companion/src/bin.ts': 'fix(companion): probe the Bun runtime through globalThis',
  'packages/companion/src/daemon.ts': 'fix(companion): stop redeclaring the daemon store flags as booleans',
  'packages/companion/src/live-context-host.ts': 'fix(companion): underscore the unused watcher id',
  'packages/companion/src/mcp-server-host.ts': 'fix(companion): record MCP tool calls under the companion actor',
  'packages/companion/src/services/index.ts': 'fix(companion): the M101 privilege-review surface corrections',
  'packages/companion/test/checkpoints.unit.test.ts': 'test(companion): pass the id-only workspace to the manifest path',
  'packages/companion/test/commands.unit.test.ts': 'test(companion): type the deny-path error shape',
  'packages/companion/test/git-workflow.unit.test.ts': 'test(companion): complete the audit stub and event types',
  'packages/companion/test/patch-pipeline.unit.test.ts': 'test(companion): underscore the unused workspace fixture',
  'packages/companion/test/update.unit.test.ts': 'test(companion): type the update manifest fixtures end to end',

}

const missing = dirty.filter((f) => MESSAGES[f] === undefined)
if (missing.length > 0) {
  console.error('no commit message mapped for:\n' + missing.join('\n'))
  process.exit(1)
}
const unused = Object.keys(MESSAGES).filter((f) => !dirty.includes(f))
if (unused.length > 0) {
  console.error('mapped messages for non-dirty files:\n' + unused.join('\n'))
  process.exit(1)
}

const base = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim()

const order = [
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('fix(')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('feat(')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('test(') && f.includes('corpus')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('test(') && !f.includes('corpus')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('ci(')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('docs(se')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('docs(plat')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('docs(examples')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('chore(')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('build(')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('docs(agents')),
  ...Object.keys(MESSAGES).filter((f) => MESSAGES[f].startsWith('docs(plan')),
]
if (order.length !== dirty.length || new Set(order).size !== order.length) {
  console.error('order construction mismatch', order.length, dirty.length)
  process.exit(1)
}

const lines: string[] = []
lines.push('# Ship manifest — M101 (companion security review + protocol fuzzing)')
lines.push('# and M102 (cross-platform parity QA + ARM). Generated by')
lines.push('# scripts/m101-m102-ship-manifest.ts; one conventional commit per file,')
lines.push('# dependencies land first (core fix → harness → corpus → tests → CI → docs).')
lines.push('')
lines.push('[delivery]')
lines.push('branch = "feat/m101-m102-security-parity"')
lines.push('pr_title = "feat: m101 companion security fuzzing and m102 platform parity"')
lines.push('pr_body = ".github/pr-body.md"')
lines.push(`base_commit = "${base}"`)
lines.push('')
for (const file of order) {
  lines.push('[[commit]]')
  lines.push(`message = "${MESSAGES[file]}"`)
  lines.push(`files = ["${file}"]`)
  lines.push('')
}
fs.writeFileSync(path.join(REPO, 'ship.toml'), lines.join('\n'))
console.log('ship.toml written:', order.length, 'commit blocks; base', base)
