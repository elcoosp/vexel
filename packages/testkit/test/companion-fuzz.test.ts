/**
 * M101 (milestones/M101.md, ROADMAP §5 P3) — companion security review and
 * protocol fuzzing. Scope line and acceptance criteria, quoted:
 *
 *   "Coverage-guided fuzzing of framing, JSON, path, patch and archive code."
 *   "No crash or hang found in 24 h × 4 fuzz runs."
 *   "All high findings closed."
 *
 * The archive area is already covered by the M26 `tarball-parse` target
 * (the M23 ustar parser); this suite pins the four NEW targets M101 adds to
 * the registry — `companion-framing`, `companion-envelope` (the JSON
 * envelope grammar), `path-policy` and `patch-parse` — against the M26
 * harness contract: every input is classified `accepted` / `typed-rejected`,
 * a throw outside the target's typed class is a crash, and the same seed
 * replays the same ledger. Fixed-seed, small-cap sessions keep
 * `pnpm test:unit` fast and deterministic; the nightly job
 * (`.github/workflows/fuzz-nightly.yml`) runs the long-budget sessions.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

import {
  CompanionProtocolError,
  FrameDecoder,
  MAX_FRAME_BYTES,
} from '../../protocol/src/companion.ts'
import { checkRelativePath, checkWritePath } from '../../core/src/path-policy.ts'
import { PatchDeniedError, parsePatch } from '../../core/src/patch.ts'
import { createRng } from '../src/fuzz/prng.ts'
import { runFuzzSession } from '../src/fuzz/session.ts'
import { getFuzzTarget, listFuzzTargets, type FuzzTarget } from '../src/fuzz/targets.ts'

const M101_TARGETS = [
  'companion-framing',
  'companion-envelope',
  'path-policy',
  'patch-parse',
] as const

function tmpDir(label: string): string {
  // A stable per-target scratch dir under os.tmpdir keeps the smoke sessions
  // dependency-free; the harness creates and cleans its own subdirectories.
  return '/tmp/vexel-m101-' + label + '-' + String(process.pid)
}

describe('M101 fuzz targets — registry coverage of the five plan areas', () => {
  it('registers the framing, JSON, path and patch targets (archive is the existing tarball-parse)', () => {
    expect(listFuzzTargets()).toEqual(expect.arrayContaining([...M101_TARGETS]))
  })

  it('each new target declares the coverage fragment of the code it fuzzes', () => {
    for (const name of M101_TARGETS) {
      const t: FuzzTarget = getFuzzTarget(name)
      expect(t.coverageUrlFragment.length).toBeGreaterThan(4)
    }
    expect(getFuzzTarget('companion-framing').coverageUrlFragment).toContain(
      'protocol/src/companion'
    )
    expect(getFuzzTarget('companion-envelope').coverageUrlFragment).toContain(
      'protocol/src/companion'
    )
    expect(getFuzzTarget('path-policy').coverageUrlFragment).toContain('core/src/path-policy')
    expect(getFuzzTarget('patch-parse').coverageUrlFragment).toContain('core/src/patch')
  })
})

describe('M101 fuzz sessions — no crash, no hang, sane ledger', () => {
  for (const name of M101_TARGETS) {
    it(`runs ${name} for a fixed-seed session with zero crash classes`, () => {
      const out = tmpDir(name)
      const summary = runFuzzSession({
        target: name,
        seed: 20291231,
        maxInputs: 300,
        minutes: 0,
        corpusDir: out + '/corpus',
        artifactsDir: out + '/artifacts',
      })
      expect(summary.runs).toBe(300)
      expect(summary.runs).toBe(summary.accepted + summary.typedRejected + summary.crashes.length)
      expect(summary.crashes, `${name} must not crash under the harness`).toEqual([])
      expect(fs.existsSync(out + '/artifacts')).toBe(false)
    })
  }

  it('is deterministic: the same seed yields the same run ledger (companion-framing)', () => {
    const a = runFuzzSession({
      target: 'companion-framing',
      seed: 101,
      maxInputs: 200,
      minutes: 0,
      corpusDir: tmpDir('det-a') + '/corpus',
      artifactsDir: tmpDir('det-a') + '/artifacts',
    })
    const b = runFuzzSession({
      target: 'companion-framing',
      seed: 101,
      maxInputs: 200,
      minutes: 0,
      corpusDir: tmpDir('det-b') + '/corpus',
      artifactsDir: tmpDir('det-b') + '/artifacts',
    })
    expect({ ...a, crashes: [] }).toEqual({ ...b, crashes: [] })
  })
})

describe('M101 target contracts — every rejection is typed, never a bare throw', () => {
  it('companion-framing: every input decodes or raises CompanionProtocolError; frames stay under the cap', () => {
    const t = getFuzzTarget('companion-framing')
    const rng = createRng(10101)
    for (let i = 0; i < 2000; i++) {
      const input = rng.chance(0.5) ? rng.bytes(rng.int(1, 512)) : frameLike(rng)
      let outcome: { outcome: string; detail?: string }
      try {
        outcome = t.run(input)
      } catch (err) {
        throw new Error('framing target threw outside its typed contract: ' + String(err))
      }
      expect(['accepted', 'typed-rejected']).toContain(outcome.outcome)
    }
    // The decoder's fail-closed failure semantics: an oversized header
    // poisons the decoder, and every later push throws again (never resets).
    const dec = new FrameDecoder()
    const oversized = new Uint8Array(4)
    new DataView(oversized.buffer).setUint32(0, MAX_FRAME_BYTES + 1, true)
    expect(() => dec.push(oversized)).toThrow(CompanionProtocolError)
    expect(() => dec.push(new Uint8Array([1, 2, 3, 4]))).toThrow(CompanionProtocolError)
  })

  it('companion-envelope: validateEnvelope never throws and every JSON parse failure is typed', () => {
    const t = getFuzzTarget('companion-envelope')
    const rng = createRng(10102)
    for (let i = 0; i < 2000; i++) {
      const input = rng.chance(0.5)
        ? new TextEncoder().encode(jsonish(rng))
        : rng.bytes(rng.int(0, 256))
      let outcome: { outcome: string }
      try {
        outcome = t.run(input)
      } catch (err) {
        throw new Error('envelope target threw outside its typed contract: ' + String(err))
      }
      expect(['accepted', 'typed-rejected']).toContain(outcome.outcome)
    }
  })

  it('path-policy: the write policy never throws and never okays traversal or deny-listed paths', () => {
    const t = getFuzzTarget('path-policy')
    const rng = createRng(10103)
    for (let i = 0; i < 2000; i++) {
      const input = rng.chance(0.5)
        ? new TextEncoder().encode(pathish(rng))
        : rng.bytes(rng.int(0, 192))
      let outcome: { outcome: string; detail?: string }
      try {
        outcome = t.run(input)
      } catch (err) {
        throw new Error('path-policy target threw outside its typed contract: ' + String(err))
      }
      expect(['accepted', 'typed-rejected']).toContain(outcome.outcome)
      if (outcome.outcome !== 'accepted') continue
      // Contract: an accepted path must be clean under the SAME policy the
      // bridge and the companion enforce — re-run the policy and demand ok.
      const rel = new TextDecoder().decode(input)
      const verdict = checkWritePath(rel)
      expect(verdict.ok, 'accepted path must pass checkWritePath: ' + rel).toBe(true)
    }
    // Direct policy properties over hostile shapes. (`/abs/path` is NOT
    // hostile here: the bridge resolveSafePath contract strips leading
    // separators — the caller's root sandboxes the result. `run.sh` is a
    // legal relative path — the executable-ext denial is write-specific.)
    expect(checkWritePath('run.sh').ok, 'write policy must deny run.sh').toBe(false)
    for (const hostile of ['../escape', 'a/../../b', '.ssh/id_ed25519', 'x/.env']) {
      expect(checkWritePath(hostile).ok, 'write policy must deny ' + hostile).toBe(false)
      expect(checkRelativePath(hostile).ok).toBe(false)
    }
  })

  it('patch-parse: parsePatch never throws except PatchDeniedError and never returns an absolute target', () => {
    const t = getFuzzTarget('patch-parse')
    const rng = createRng(10104)
    for (let i = 0; i < 2000; i++) {
      const input = rng.chance(0.5)
        ? new TextEncoder().encode(patchish(rng))
        : rng.bytes(rng.int(0, 512))
      let outcome: { outcome: string }
      try {
        outcome = t.run(input)
      } catch (err) {
        throw new Error('patch-parse target threw outside its typed contract: ' + String(err))
      }
      expect(['accepted', 'typed-rejected']).toContain(outcome.outcome)
    }
    // Direct parser properties over hostile headers.
    expect(() => parsePatch('*** Begin Patch\n*** Update File: /abs/path\n+line')).toThrow(
      PatchDeniedError
    )
    const parsed = parsePatch('*** Begin Patch\n*** Update File: src/a.ts\n+ok\n*** End Patch')
    expect(parsed.files.length).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Input generators (structured shapes first, then the byte mutator picks
// them apart — the M26 generator discipline).
// ---------------------------------------------------------------------------

/** A length-prefixed frame or a truncated/prefix-consistent fragment. */
function frameLike(rng: ReturnType<typeof createRng>): Uint8Array {
  const payload = rng.bytes(rng.int(0, 96))
  const frame = new Uint8Array(4 + payload.length)
  new DataView(frame.buffer).setUint32(0, payload.length, true)
  frame.set(payload, 4)
  const variant = rng.int(0, 5)
  if (variant === 0) return frame.subarray(0, rng.int(0, frame.length)) // truncated
  if (variant === 1) {
    const header = new Uint8Array(4)
    new DataView(header.buffer).setUint32(0, MAX_FRAME_BYTES + rng.int(1, 0xffff), true)
    return header
  }
  if (variant === 2) {
    // Two frames back to back (chunk-boundary splitting is legal).
    return join([frame, frame])
  }
  return frame
}

/** A JSON document shaped like a companion envelope, then degraded. */
function jsonish(rng: ReturnType<typeof createRng>): string {
  const types = [
    'hello',
    'ready',
    'reject',
    'req',
    'res_ok',
    'res_err',
    'stream',
    'stream_end',
    'cancel',
    'event',
  ]
  const type = rng.pick(types)
  const fields: string[] = ['"type":"' + type + '"']
  if (rng.chance(0.8)) fields.push('"proto":{"major":1,"minor":' + rng.int(-1, 9) + '}')
  if (rng.chance(0.7)) fields.push('"id":"' + rng.int(0, 1e9) + '"')
  if (rng.chance(0.6)) fields.push('"seq":' + rng.int(-5, 1e6))
  if (rng.chance(0.5)) fields.push('"payload":' + rng.pick(['null', '{}', '"x"', '{"b64":"AAAA"}']))
  if (rng.chance(0.4)) fields.push('"cap":"' + rng.pick(['fs.read', 'unknown.cap', '']) + '"')
  if (rng.chance(0.3)) fields.push('"totalBytes":' + rng.int(-1, 1e6))
  const body = '{' + fields.join(',') + '}'
  if (rng.chance(0.25)) {
    // Degrade: clip, duplicate, or corrupt a byte region.
    const at = rng.int(0, body.length - 1)
    return rng.pick([
      body.slice(0, at),
      body.slice(0, at) + body.slice(at),
      body.slice(0, at) + '\u0000' + body.slice(at + 1),
    ])
  }
  return body
}

/** A relative path over hostile segment vocabulary. */
function pathish(rng: ReturnType<typeof createRng>): string {
  const segments = [
    'src',
    'a b',
    '..',
    '.',
    '.ssh',
    '.git',
    'node_modules',
    '.env',
    'ok.ts',
    'run.sh',
    '持久化',
    'x'.repeat(rng.int(1, 60)),
    '~',
    '$HOME',
    '',
    '--flag',
  ]
  const n = rng.int(1, 6)
  const parts: string[] = []
  for (let i = 0; i < n; i++) parts.push(rng.pick(segments))
  const lead = rng.chance(0.2) ? '/' : ''
  const sep = rng.chance(0.2) ? '\\' : '/'
  return lead + parts.join(sep)
}

/** A unified/git/begin patch document over hostile header vocabulary. */
function patchish(rng: ReturnType<typeof createRng>): string {
  const style = rng.int(0, 2)
  const target = rng.pick([
    'src/a.ts',
    '/abs/path.ts',
    'a/../b.ts',
    '../../escape',
    'ok.ts',
    '',
    'C:\\\\x',
  ])
  const lines: string[] = []
  if (style === 0) {
    lines.push('*** Begin Patch')
    lines.push(rng.pick(['*** Update File: ', '*** Add File: ', '*** Delete File: ']) + target)
  } else if (style === 1) {
    lines.push('diff --git a/' + target + ' b/' + target)
    lines.push('--- a/' + target)
    lines.push('+++ b/' + target)
  } else {
    lines.push('--- ' + target)
    lines.push('+++ ' + target)
  }
  lines.push(
    '@@ -' +
      rng.int(0, 40) +
      ',' +
      rng.int(0, 9) +
      ' +' +
      rng.int(0, 40) +
      ',' +
      rng.int(0, 9) +
      ' @@'
  )
  for (let i = 0; i < rng.int(0, 12); i++) {
    lines.push(
      rng.pick([
        ' context',
        '+added',
        '-removed',
        '<context no space',
        '+',
        '-',
        '@@ broken',
        '\t+tab',
      ])
    )
  }
  if (style === 0 && rng.chance(0.7)) lines.push('*** End Patch')
  return lines.join('\n')
}

function join(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}
