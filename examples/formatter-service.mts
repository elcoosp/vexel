/**
 * M57 example — the formatter service: queue, cache, taxonomy.
 *
 * Creates a fake formatter binary on PATH, then walks the seams the
 * format.code route runs through (milestones/M57.md): the shared
 * concurrency-2 queue ("Parallel 50 requests never exceed 2 processes"),
 * the content-hash LRU ("Cache hit rate > 80% during streaming replay"),
 * the exit taxonomy ("rustfmt missing-edition no longer reported as
 * syntax error") and the format/fix mode split.
 *
 * Run: node examples/formatter-service.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createFormatterService } from '../packages/bridge/src/formatter-service.ts'
import { classifyExit } from '../packages/bridge/src/formatter.ts'

// 1. A fake `gofmt` on PATH: a version branch (the cache-key ingredient),
//    a start/end marker log (real process-concurrency evidence), passthrough.
const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-fmt-example-'))
const fmtLog = path.join(binDir, 'fmt.log')
fs.writeFileSync(
  path.join(binDir, 'gofmt'),
  [
    '#!/bin/sh',
    'if [ "$1" = "--version" ]; then echo "gofmt fake 1.0"; exit 0; fi',
    'printf \'%s\\n\' "start $$ $(date +%s%N)" >> "$VEXEL_FMT_LOG"',
    'sleep 0.1',
    'cat',
    'printf \'%s\\n\' "end $$ $(date +%s%N)" >> "$VEXEL_FMT_LOG"',
  ].join('\n'),
  { mode: 0o755 }
)
process.env.PATH = binDir + path.delimiter + process.env.PATH
process.env.VEXEL_FMT_LOG = fmtLog

// 2. The exit taxonomy (per-tool table + shared defaults).
console.log('taxonomy:')
console.log(
  '  rustfmt exit 1 "Unrecognized option: --edition" →',
  classifyExit('rustfmt', 1, 'error: Unrecognized option: --edition'),
  '(usage-error, not a syntax error in user code)'
)
console.log(
  '  rustfmt exit 2 "expected `;`"                   →',
  classifyExit('rustfmt', 2, 'error: expected `;`')
)
console.log('  gofmt signal exit                               →', classifyExit('gofmt', null, ''))

// 3. The shared service: queue + LRU + deadlines.
const svc = createFormatterService({ concurrency: 2 })
const codes = Array.from({ length: 12 }, (_, i) => 'package main\n// request ' + String(i) + '\n')
const results = await Promise.all(codes.map((code) => svc.format({ code, lang: 'go' })))
console.log(
  '\n12 concurrent requests → all formatted:',
  results.every((r) => r.status === 'formatted')
)
console.log('metrics after 12 uniques:', svc.metrics())

// 4. Streaming replay: the SAME content again → answered from the cache.
const replay = await svc.format({ code: codes[0] ?? '', lang: 'go' })
console.log('\nreplay of request 0 → cached:', replay.cached, '— metrics:', svc.metrics())

// 5. The formatter never ran more than 2 processes at a time (measured by
//    the fake tools themselves, not just the service's own counter).
const events = fs.readFileSync(fmtLog, 'utf8').split('\n').filter(Boolean)
let cur = 0
let max = 0
for (const line of events) {
  cur += line.startsWith('start ') ? 1 : -1
  if (cur > max) max = cur
}
console.log('\nmax concurrent formatter processes (log evidence):', max)
console.log(
  'process spawns for 13 requests (12 uniques + 1 replay):',
  events.filter((l) => l.startsWith('start ')).length
)

fs.rmSync(binDir, { recursive: true, force: true })
