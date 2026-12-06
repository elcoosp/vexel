/**
 * M26 example — the property/fuzz/mutation programme (custom coverage-guided
 * fuzz harness, corpus, typed fail-closed contracts).
 *
 * Walks the seam M26 adds, dependency-free: a fuzz target declares a typed
 * fail-closed contract, the harness mutates from a seed corpus (seeded PRNG —
 * the same seed replays the same inputs), classifies every run, minimizes a
 * crash with delta debugging, and writes a reproducible artifact. The real
 * harness (`packages/testkit/src/fuzz/`) runs the same loop against the
 * protocol validators and the tarball parser, and the corpus replays inside
 * `pnpm test:unit` forever.
 *
 * Run: node examples/fuzz-harness.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  createRng,
  getFuzzTarget,
  listFuzzTargets,
  minimizeCrasher,
  runFuzzSession,
  type FuzzTarget,
} from '../packages/testkit/src/fuzz/index.ts'

// 1. The registered targets and their typed fail-closed contracts.
for (const name of listFuzzTargets()) {
  const target = getFuzzTarget(name)
  console.log(`target ${target.name}: typed rejections start with "${target.typedErrorPrefix}"`)
}

// 2. A tiny in-memory target: fail-closed with the `demo:` prefix, crash on
//    a sentinel byte — the harness treats that as a crash class.
const demo: FuzzTarget = {
  name: 'demo-parser',
  typedErrorPrefix: 'demo:',
  coverageUrlFragment: 'nowhere',
  seedInputs: [new TextEncoder().encode('demo:v1:payload')],
  freshInput(rng) {
    return rng.bytes(rng.int(1, 48))
  },
  run(input) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(input)
    if (!text.startsWith('demo:')) {
      return { outcome: 'typed-rejected', detail: 'demo: bad magic' }
    }
    if (input.includes(0x00)) throw new TypeError('untyped crash — parser violated its contract')
    return { outcome: 'accepted' }
  },
}

// 3. Run a deterministic session: 400 inputs from seed 2027.
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m26-demo-'))
const summary = runFuzzSession({
  target: demo,
  seed: 2027,
  maxInputs: 400,
  minutes: 0,
  corpusDir: path.join(outDir, 'corpus'),
  artifactsDir: path.join(outDir, 'artifacts'),
})
console.log(
  `session: runs=${summary.runs} accepted=${summary.accepted} typed=${summary.typedRejected} crashClasses=${summary.crashes.length}`
)

// 4. The crash class (if the seed found one) minimized to its smallest form.
const rng = createRng(2027)
const crafted = new Uint8Array([...new TextEncoder().encode('demo:v1:'), 0, 1, 2, 3])
const crashes = crafted.includes(0)
if (crashes) {
  const minimized = minimizeCrasher(crafted, (input) => input.includes(0))
  console.log(
    'minimized crasher: ' +
      Buffer.from(minimized).toString('hex') +
      ` (${crafted.length} → ${minimized.length} bytes)`
  )
} else {
  console.log('no crash this seed — rerun with more inputs or another seed')
}

// 5. Corpus artifacts the session wrote (seeds / crash classes as JSON).
const corpusDir = path.join(outDir, 'corpus', 'demo-parser', 'seeds')
if (fs.existsSync(corpusDir)) {
  console.log('corpus seeds written:', fs.readdirSync(corpusDir).length)
}
fs.rmSync(outDir, { recursive: true, force: true })
