/**
 * M26 (milestones/M26.md) — fuzz worker, the child-process half of the CLI.
 *
 * The CLI parent spawns one worker per target with `NODE_V8_COVERAGE`
 * enabled so the session's coverage guidance works at process level. The
 * worker writes a progress JSONL file (the parent's stall watchdog input)
 * and a summary JSON file when the session completes. If the parent kills
 * it (stall = hang suspicion, or budget), no summary is written and the
 * parent turns the last progress line into a hang artifact.
 *
 * Run: node packages/testkit/src/fuzz/fuzz-worker.ts --target tarball-parse
 *        --seed 0 --minutes 15 --max-inputs 1000000
 *        --corpus-root packages/testkit/corpus --artifacts-dir .fuzz/artifacts
 *        --coverage-dir .fuzz/cov --out .fuzz/summary-tarball-parse.json
 *        --progress .fuzz/progress-tarball-parse.jsonl
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { ensureCorpusDirs } from './corpus.ts'
import { runFuzzSession } from './session.ts'
import { listFuzzTargets } from './targets.ts'

interface WorkerArgs {
  target: string
  seed: number
  minutes: number
  maxInputs: number
  corpusRoot: string
  artifactsDir: string
  coverageDir: string
  out: string
  progress: string
}

function parseArgs(argv: readonly string[]): WorkerArgs {
  const get = (name: string): string | undefined => {
    const idx = argv.indexOf(name)
    return idx === -1 ? undefined : argv[idx + 1]
  }
  const target = get('--target')
  const out = get('--out')
  if (target === undefined || out === undefined) {
    throw new Error('fuzz-worker: --target and --out are required')
  }
  if (!listFuzzTargets().includes(target)) {
    throw new Error('fuzz-worker: unknown target ' + target)
  }
  return {
    target,
    seed: Number(get('--seed') ?? '0'),
    minutes: Number(get('--minutes') ?? '0'),
    maxInputs: Number(get('--max-inputs') ?? '1000000'),
    corpusRoot: get('--corpus-root') ?? 'packages/testkit/corpus',
    artifactsDir: get('--artifacts-dir') ?? '.fuzz/artifacts',
    coverageDir: get('--coverage-dir') ?? '.fuzz/cov',
    out,
    progress: get('--progress') ?? out + '.progress.jsonl',
  }
}

const args = parseArgs(process.argv.slice(2))
fs.mkdirSync(path.dirname(args.out), { recursive: true })
fs.mkdirSync(args.coverageDir, { recursive: true })
fs.mkdirSync(path.dirname(args.progress), { recursive: true })
fs.rmSync(args.progress, { force: true })
ensureCorpusDirs(args.corpusRoot, args.target)

const summary = runFuzzSession({
  target: args.target,
  seed: args.seed,
  minutes: args.minutes,
  maxInputs: args.maxInputs,
  corpusDir: args.corpusRoot,
  artifactsDir: args.artifactsDir,
  progressFile: args.progress,
})

fs.writeFileSync(args.out, JSON.stringify(summary, null, 2) + '\n')
console.log(
  '[fuzz-worker] ' +
    args.target +
    ' — runs ' +
    summary.runs +
    ', accepted ' +
    summary.accepted +
    ', typed ' +
    summary.typedRejected +
    ', interesting ' +
    summary.interesting +
    ', crash classes ' +
    summary.crashes.length
)
