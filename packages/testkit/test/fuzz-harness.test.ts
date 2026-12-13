/**
 * M26 (milestones/M26.md, ROADMAP §5 P1) — harness-level tests for the
 * custom coverage-guided fuzzer. Quoted from the milestone's scope and test
 * plan ("jazzer.js or custom" — this repo ships a custom, seeded, V8
 * coverage-guided fuzzer):
 *
 *   "Coverage-guided fuzz (jazzer.js or custom) for protocol validators and
 *    tarball extraction."
 *   Test plan: "Meta: injected bug in `fence` is caught."
 *   Test plan: "Fuzz target harness smoke."
 *   Test plan: "Corpus minimizer test."
 *
 * The nightly job (`.github/workflows/fuzz-nightly.yml`) runs the same
 * session runner with a 30-minute budget; here it runs with fixed seeds and
 * small caps so `pnpm test:unit` stays fast and deterministic.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'

import { createRng } from '../src/fuzz/prng.ts'
import { minimizeCrasher } from '../src/fuzz/mutate.ts'
import { runFuzzSession } from '../src/fuzz/session.ts'
import { getFuzzTarget } from '../src/fuzz/targets.ts'
import { fence, unfence } from '../../core/src/fence.ts'

function tmpDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m26-' + label + '-'))
}

describe('M26 fuzz harness smoke', () => {
  it('runs every target for a fixed-seed session with no crash and a sane ledger', () => {
    for (const name of ['protocol-validate', 'tarball-parse']) {
      const out = tmpDir(name)
      const summary = runFuzzSession({
        target: name,
        seed: 20271226,
        maxInputs: 400,
        minutes: 0,
        corpusDir: out + '/corpus',
        artifactsDir: out + '/artifacts',
      })
      expect(summary.runs).toBe(400)
      expect(summary.runs).toBe(summary.accepted + summary.typedRejected + summary.crashes.length)
      expect(summary.crashes, `${name} must not crash under the harness`).toEqual([])
      expect(fs.existsSync(out + '/artifacts')).toBe(false)
    }
  })

  it('every failing input is a typed fail-closed rejection, never a bare throw', () => {
    const t = getFuzzTarget('tarball-parse')
    const rng = createRng(7)
    for (let i = 0; i < 2000; i++) {
      const input = new Uint8Array(512 + Math.floor(rng.nextU32() % 2048))
      crypto.getRandomValues(input)
      let outcome: { outcome: string }
      try {
        outcome = t.run(input)
      } catch (err) {
        throw new Error('tarball target threw outside its typed contract: ' + String(err))
      }
      expect(['accepted', 'typed-rejected']).toContain(outcome.outcome)
    }
  })

  it('is deterministic: the same seed yields the same run ledger', () => {
    const a = runFuzzSession({
      target: 'tarball-parse',
      seed: 424242,
      maxInputs: 250,
      minutes: 0,
      corpusDir: tmpDir('det-a') + '/corpus',
      artifactsDir: tmpDir('det-a') + '/artifacts',
    })
    const b = runFuzzSession({
      target: 'tarball-parse',
      seed: 424242,
      maxInputs: 250,
      minutes: 0,
      corpusDir: tmpDir('det-b') + '/corpus',
      artifactsDir: tmpDir('det-b') + '/artifacts',
    })
    expect(a.accepted).toBe(b.accepted)
    expect(a.typedRejected).toBe(b.typedRejected)
    expect(a.interesting).toBe(b.interesting)
  })

  it('the harness self-test: an injected crash is caught, minimized and recorded', () => {
    // Injected bug: a "parser" that crashes (untyped TypeError) on any input
    // containing 0xFF — the harness must catch it, minimize it, and write
    // the crash artifact. Typed errors (`injected:` prefix) stay typed.
    const broken = {
      name: 'injected-crash',
      typedErrorPrefix: 'injected:',
      coverageUrlFragment: 'nowhere',
      seedInputs: [new Uint8Array([0x01, 0x02, 0x03])],
      freshInput(rng: ReturnType<typeof createRng>): Uint8Array {
        const out = new Uint8Array(24)
        for (let i = 0; i < out.length; i++) out[i] = rng.int(0, 255)
        if (rng.chance(0.6)) out[2] = 0xff
        if (rng.chance(0.5)) out[5] = 0xfe
        return out
      },
      run(input: Uint8Array): { outcome: 'accepted' | 'typed-rejected' } {
        if (input.includes(0xff)) throw new TypeError('boom: untyped crash class')
        if (input.includes(0xfe)) throw new Error('injected: typed reject')
        return { outcome: 'accepted' }
      },
    }
    const out = tmpDir('injected')
    const summary = runFuzzSession({
      target: broken,
      seed: 99,
      maxInputs: 300,
      minutes: 0,
      corpusDir: out + '/corpus',
      artifactsDir: out + '/artifacts',
    })
    expect(summary.crashes.length).toBeGreaterThan(0)
    const artifactDir = path.join(out, 'artifacts', 'injected-crash')
    const crashDirs = fs.readdirSync(artifactDir)
    expect(crashDirs.length).toBe(summary.crashes.length)
    for (const dir of crashDirs) {
      expect(fs.existsSync(path.join(artifactDir, dir, 'input.bin'))).toBe(true)
      expect(fs.existsSync(path.join(artifactDir, dir, 'meta.json'))).toBe(true)
      expect(fs.existsSync(path.join(artifactDir, dir, 'repro.mjs'))).toBe(true)
      // M101 F-2 regression: the minimized artifact must actually REPRODUCE
      // the crash class. The session oracle used to test a pinned copy of
      // the original input, so every artifact minimized to a 0-byte
      // non-reproducer and `repro.mjs` replayed nothing.
      const minimized = new Uint8Array(fs.readFileSync(path.join(artifactDir, dir, 'input.bin')))
      expect(
        minimized.length,
        'a minimized artifact of length 0 cannot reproduce the crash'
      ).toBeGreaterThan(0)
      expect(() => broken.run(minimized)).toThrow()
    }
  })
})

describe('M26 corpus minimizer', () => {
  it('shrinks a crasher while the crash persists, byte-for-byte under the oracle', () => {
    const crashing = new TextEncoder().encode(
      'AAAA large prefix that is irrelevant CACACACACA tail padding'
    )
    const isCrash = (input: Uint8Array): boolean =>
      new TextDecoder().decode(input).includes('CA') &&
      new TextDecoder().decode(input).includes('prefix')
    const minimized = minimizeCrasher(crashing, isCrash)
    expect(isCrash(minimized)).toBe(true)
    expect(minimized.length).toBeLessThan(crashing.length)
    // Deterministic: same input, same minimization.
    const again = minimizeCrasher(crashing, isCrash)
    expect(Buffer.from(again).toString('hex')).toBe(Buffer.from(minimized).toString('hex'))
  })
})

describe('M26 meta — injected bug in fence is caught', () => {
  // The M26 test plan's meta requirement: the property suite must demonstrably
  // catch a regression. `brokenFence` re-implements `fence` WITHOUT the
  // out-running of nested backtick runs (the M1 bug class), and the property
  // below must fail for it while holding for the real implementation.
  function brokenFence(content: string, lang?: string): string {
    const run = 3
    const open = '`'.repeat(run) + (lang ?? '') + '\n'
    return open + content + (content.endsWith('\n') ? '' : '\n') + '`'.repeat(run)
  }
  const arb = fc.string({ minLength: 0, maxLength: 120 })

  it('holds for the real fence implementation', () => {
    expect(() =>
      fc.assert(
        fc.property(arb, (x) => unfence(fence(x)) === x),
        { numRuns: 300 }
      )
    ).not.toThrow()
  })

  it('catches the injected bug (nested backtick runs are not escaped)', () => {
    // Backtick-heavy alphabet with a fixed seed: a run of 4+ backticks is
    // guaranteed to appear, and the broken fence cannot round-trip it.
    const arb = fc.string({
      unit: fc.constantFrom('`', 'a', '\n'),
      minLength: 1,
      maxLength: 40,
    })
    expect(() =>
      fc.assert(
        fc.property(arb, (x) => unfence(brokenFence(x)) === x),
        {
          numRuns: 500,
          seed: 20271226,
        }
      )
    ).toThrow(/failed|counterexample/i)
  })
})
