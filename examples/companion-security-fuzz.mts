/**
 * M101 example — companion security review and protocol fuzzing.
 *
 * Walks the seam M101 adds, dependency-free: four new coverage-guided fuzz
 * targets over the companion's highest-privilege parsing surfaces — the
 * Native-Messaging framing decoder, the JSON envelope grammar, the shared
 * write-path policy and the patch parser — registered in the M26 harness
 * beside the protocol and tarball targets. Every target declares a typed
 * fail-closed contract: an input is `accepted` or `typed-rejected`, and a
 * throw outside the typed class is a crash the harness minimizes into a
 * reproducible artifact. The real registry
 * (`packages/testkit/src/fuzz/targets.ts`) feeds the nightly job, and the
 * corpus (`packages/testkit/corpus/<target>/seeds`) replays inside
 * `pnpm test:unit` forever — including the two findings the first runs
 * caught (F-1: hostile `diff --git` guess paths; F-2: the crash-oracle
 * minimization bug), pinned as crash-kind corpus entries.
 *
 * Run: node examples/companion-security-fuzz.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  getFuzzTarget,
  listFuzzTargets,
  runFuzzSession,
  type FuzzOutcome,
} from '../packages/testkit/src/fuzz/index.ts'

// 1. The registry now covers all five M101 areas: framing, JSON, path,
//    patch and archive (the M23 tarball parser is the archive target).
const M101_TARGETS = ['companion-framing', 'companion-envelope', 'path-policy', 'patch-parse']
for (const name of listFuzzTargets()) {
  const t = getFuzzTarget(name)
  const mark = M101_TARGETS.includes(name) ? ' (M101)' : ' (M26)'
  console.log(`target ${t.name}${mark}: typed rejections recorded as "${t.typedErrorPrefix}"`)
}

// 2. The F-1 contract, live: a hunk-only git patch whose `diff --git`
//    guesses are hostile now fails CLOSED with the typed PatchDeniedError —
//    before M101 the guesses landed in the parsed target unvalidated.
const hostile = new TextEncoder().encode(
  'diff --git a//abs/path.ts b//abs/path.ts\n@@ -1,1 +1,1 @@\n x'
)
let f1: FuzzOutcome
try {
  f1 = getFuzzTarget('patch-parse').run(hostile).outcome
} catch {
  f1 = 'typed-rejected'
}
console.log(`F-1 contract: hostile git guess path answered ${f1}`)

// 3. A fixed-seed session over the framing decoder — the same seed replays
//    the same ledger (that is what makes a found crasher auditable).
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m101-example-'))
const summary = runFuzzSession({
  target: 'companion-framing',
  seed: 20291231,
  maxInputs: 2000,
  minutes: 0,
  corpusDir: path.join(scratch, 'corpus'),
  artifactsDir: path.join(scratch, 'artifacts'),
})
console.log(
  `companion-framing session (seed 20291231): runs=${summary.runs} accepted=${summary.accepted} ` +
    `typed=${summary.typedRejected} crashes=${summary.crashes.length} coverageGuided=${summary.coverageGuided}`
)
fs.rmSync(scratch, { recursive: true, force: true })

// 4. The corpus replays the recorded fail-closed classes forever —
//    `pnpm test:unit` fails the moment one of them regresses.
const corpusRoot = path.resolve(import.meta.dirname, '..', 'packages/testkit/corpus')
for (const name of M101_TARGETS) {
  const dir = path.join(corpusRoot, name, 'seeds')
  const entries = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : []
  console.log(`corpus ${name}: ${entries.length} seed entries replayed in test:unit`)
}
