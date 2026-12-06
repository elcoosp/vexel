/**
 * M26 (milestones/M26.md, ROADMAP §5 P1: "Property, fuzz and mutation
 * testing programme") — acceptance criterion, quoted:
 *
 *   "Corpus replay is part of `test:unit`."
 *   "Corpus repository with minimized failing cases, auto-added as
 *    regression tests."
 *
 * The corpus at `packages/testkit/corpus/` holds, per fuzz target, the
 * coverage seeds the nightly fuzzer grew and the minimized failing cases it
 * found (each with a `.meta.json` pinning the expected fail-closed class).
 * Every corpus entry is replayed against its target here, so a regression
 * that reopens a recorded crash — or changes a recorded fail-closed class —
 * fails `pnpm test:unit` without needing the fuzzer.
 */
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { getFuzzTarget, listFuzzTargets } from '../src/fuzz/targets.ts'
import { loadCorpusEntries } from '../src/fuzz/corpus.ts'

const CORPUS_ROOT = path.resolve(import.meta.dirname, '../corpus')

describe('M26 fuzz corpus — replay is part of test:unit', () => {
  it('registers the plan-mandated fuzz targets', () => {
    expect(listFuzzTargets()).toEqual(
      expect.arrayContaining(['protocol-validate', 'tarball-parse'])
    )
  })

  it('has grown a seed corpus for every target (the nightly job feeds on it)', () => {
    for (const target of listFuzzTargets()) {
      const entries = loadCorpusEntries(CORPUS_ROOT, target)
      const seeds = entries.filter((e) => e.kind === 'seed')
      expect(
        seeds.length,
        `corpus/${target}/seeds must hold at least 6 entries`
      ).toBeGreaterThanOrEqual(6)
    }
  })

  it('replays every corpus entry without any crash and without any untyped throw', () => {
    for (const target of listFuzzTargets()) {
      const t = getFuzzTarget(target)
      for (const entry of loadCorpusEntries(CORPUS_ROOT, target)) {
        let observed: string
        try {
          const outcome = t.run(entry.input)
          observed = outcome.outcome
        } catch (err) {
          observed = 'crash:' + String((err as Error)?.name ?? 'Error')
        }
        expect(observed, `${target} corpus entry ${entry.file}`).toBe(entry.expectedOutcome)
      }
    }
  })

  it('pins minimized failing cases with a typed fail-closed class, not a bare crash', () => {
    for (const target of listFuzzTargets()) {
      for (const entry of loadCorpusEntries(CORPUS_ROOT, target)) {
        if (entry.kind !== 'crash') continue
        expect(
          entry.expectedOutcome.startsWith('typed-rejected'),
          `${entry.file}: failing cases must replay as a typed rejection`
        ).toBe(true)
      }
    }
  })
})
