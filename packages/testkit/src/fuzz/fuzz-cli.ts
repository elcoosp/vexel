/**
 * M26 (milestones/M26.md) — the fuzz CLI parent (nightly entry point).
 *
 * Scope line, quoted: "Nightly fuzz job with 30 min budget and crash
 * artifact upload." The parent splits the budget across the target
 * registry, spawns one worker per target with `NODE_V8_COVERAGE` enabled,
 * and enforces the stall watchdog: a worker that stops appending progress
 * for `--stall-seconds` (a hung target input) is killed and recorded as a
 * hang crash artifact. Exit code 1 on any crash class — the nightly
 * workflow uploads `.fuzz/artifacts` and files the issue.
 *
 * Run: pnpm fuzz            (short smoke: 2 minutes per target)
 *      pnpm fuzz:nightly    (15 minutes per target — 30 total, the plan's budget)
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'

import { listFuzzTargets as listTargets, getFuzzTarget } from './targets.ts'

const WORKER = path.resolve(import.meta.dirname, 'fuzz-worker.ts')

interface CliArgs {
  targets: string[]
  minutesPerTarget: number
  seed: number
  outDir: string
  corpusRoot: string
  stallSeconds: number
}

function parseArgs(argv: readonly string[]): CliArgs {
  const get = (name: string): string | undefined => {
    const idx = argv.indexOf(name)
    return idx === -1 ? undefined : argv[idx + 1]
  }
  const targetsArg = get('--target')
  return {
    targets:
      targetsArg === undefined || targetsArg === 'all' ? [...listTargets()] : targetsArg.split(','),
    minutesPerTarget: Number(get('--minutes') ?? '2'),
    seed: Number(get('--seed') ?? String(Math.floor(Date.now() / 86400000))),
    outDir: get('--out') ?? '.fuzz',
    corpusRoot: get('--corpus-root') ?? 'packages/testkit/corpus',
    stallSeconds: Number(get('--stall-seconds') ?? '15'),
  }
}

async function runTarget(
  args: CliArgs,
  target: string
): Promise<{ crashed: boolean; hung: boolean }> {
  const safeTarget = getFuzzTarget(target).name // resolve + validate
  const summaryPath = path.join(args.outDir, 'summary-' + safeTarget + '.json')
  const progressPath = path.join(args.outDir, 'progress-' + safeTarget + '.jsonl')
  fs.mkdirSync(args.outDir, { recursive: true })
  fs.rmSync(summaryPath, { force: true })
  fs.rmSync(progressPath, { force: true })

  const child = spawn(
    process.execPath,
    [
      WORKER,
      '--target',
      safeTarget,
      '--seed',
      String(args.seed),
      '--minutes',
      String(args.minutesPerTarget),
      '--max-inputs',
      '1000000',
      '--corpus-root',
      args.corpusRoot,
      '--artifacts-dir',
      path.join(args.outDir, 'artifacts'),
      '--coverage-dir',
      path.join(args.outDir, 'cov'),
      '--out',
      summaryPath,
      '--progress',
      progressPath,
    ],
    {
      env: { ...process.env, NODE_V8_COVERAGE: path.join(args.outDir, 'cov') },
      stdio: ['ignore', 'inherit', 'inherit'],
    }
  )

  // Stall watchdog: a healthy worker appends progress at least every few
  // seconds; silence beyond the stall window means a hung input.
  let hung = false
  const watchdog = setInterval(() => {
    let lastWrite = 0
    try {
      lastWrite = fs.statSync(progressPath).mtimeMs
    } catch {
      lastWrite = Date.now()
    }
    if (Date.now() - lastWrite > args.stallSeconds * 1000 && child.exitCode === null) {
      hung = true
      console.error('[fuzz-cli] stall detected on ' + safeTarget + ' — killing worker')
      child.kill('SIGKILL')
    }
  }, 2000)

  const exitCode: number = await new Promise((resolve) => {
    child.on('exit', (code) => {
      clearInterval(watchdog)
      resolve(code ?? -1)
    })
  })

  if (hung) {
    // Recover the in-flight input from the last progress line for the artifact.
    let lastInput = 'unknown'
    try {
      const lines = fs.readFileSync(progressPath, 'utf8').trim().split('\n')
      const parsed = JSON.parse(lines[lines.length - 1] ?? '{}') as { inputHash?: string }
      lastInput = parsed.inputHash ?? 'unknown'
    } catch {
      // No progress at all — the worker hung before the first input.
    }
    const dir = path.join(args.outDir, 'artifacts', safeTarget, 'hang-' + args.seed)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'meta.json'),
      JSON.stringify(
        {
          target: safeTarget,
          kind: 'hang',
          seed: args.seed,
          lastInput,
          stallSeconds: args.stallSeconds,
        },
        null,
        2
      ) + '\n'
    )
    return { crashed: true, hung: true }
  }

  if (exitCode !== 0 || !fs.existsSync(summaryPath)) {
    console.error(
      '[fuzz-cli] worker for ' + safeTarget + ' exited ' + exitCode + ' without a summary'
    )
    return { crashed: true, hung: false }
  }
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8')) as {
    runs: number
    accepted: number
    typedRejected: number
    interesting: number
    crashes: unknown[]
  }
  console.log(
    '[fuzz-cli] ' +
      safeTarget +
      ': runs=' +
      summary.runs +
      ' accepted=' +
      summary.accepted +
      ' typed=' +
      summary.typedRejected +
      ' interesting=' +
      summary.interesting +
      ' crashClasses=' +
      summary.crashes.length
  )
  return { crashed: summary.crashes.length > 0, hung: false }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const started = Date.now()
  let anyCrash = false
  for (const target of args.targets) {
    const result = await runTarget(args, target)
    anyCrash = anyCrash || result.crashed
  }
  const elapsed = Math.round((Date.now() - started) / 1000)
  console.log(
    '[fuzz-cli] session over in ' + elapsed + 's — ' + (anyCrash ? 'CRASHES FOUND' : 'no crashes')
  )
  process.exitCode = anyCrash ? 1 : 0
}

void main()
