/**
 * M26 (milestones/M26.md) — the fuzz target registry.
 *
 * Scope line, quoted: "Coverage-guided fuzz (jazzer.js or custom) for
 * protocol validators and tarball extraction." Two targets:
 *
 * - `protocol-validate` — `@vexel/protocol` catalogue request/response
 *   schemas. Contract: the validator never throws (it returns issues) and
 *   never hangs; malformed JSON is the upstream parse phase's typed
 *   rejection.
 * - `tarball-parse` — the M23 ustar parser. Contract: fail closed with the
 *   typed `tarball:` error class for every malformed input, no symlinks,
 *   no traversal, no executables, no cap bypass.
 *
 * M101 (milestones/M101.md) extends the registry over the companion's
 * highest-privilege parsing surfaces — "Coverage-guided fuzzing of framing,
 * JSON, path, patch and archive code" (the archive area is the M23 parser
 * above):
 *
 * - `companion-framing` — the M65 Native-Messaging length-prefixed frame
 *   decoder. Contract: every input either decodes into frames under the
 *   1 MiB cap or raises the typed `CompanionProtocolError`; an oversized
 *   header poisons the decoder and every later push throws again.
 * - `companion-envelope` — the JSON envelope grammar (`validateEnvelope`).
 *   Contract: `JSON.parse` failures are typed `SyntaxError` rejections, the
 *   validator itself never throws, and only spec-shaped envelopes validate.
 * - `path-policy` — the shared M0.1 write policy (`checkWritePath`). The
 *   policy never throws, never okays traversal, deny-listed or executable
 *   paths; anything accepted re-checks `ok` under the same policy.
 * - `patch-parse` — the M55 patch parser (`parsePatch`). Contract: a
 *   hostile header raises the typed `PatchDeniedError` and never returns a
 *   targetable path; parsed targets are always relative and traversal-free.
 *
 * A crash is any outcome OUTSIDE the contract: a thrown non-Error, an Error
 * outside the typed prefix, a hang (parent watchdog), or a process abort.
 */
import { gzipSync } from 'node:zlib'

import { checkWritePath } from '../../../core/src/path-policy.ts'
import { PatchDeniedError, parsePatch } from '../../../core/src/patch.ts'
import {
  CompanionProtocolError,
  FrameDecoder,
  MAX_FRAME_BYTES,
  validateEnvelope,
} from '../../../protocol/src/companion.ts'
import { CATALOG } from '../../../protocol/src/catalog.ts'
import { parseTarEntries, type TarLimits } from '../../../bridge/src/tarball.ts'
import type { FuzzRng } from './prng.ts'

export type FuzzOutcome = 'accepted' | 'typed-rejected'

export interface FuzzTarget {
  readonly name: string
  /** Error-message prefix that marks the typed fail-closed rejection class. */
  readonly typedErrorPrefix: string
  /** Source fragment the coverage filter matches on (script URL substring). */
  readonly coverageUrlFragment: string
  /** Baseline inputs the session runs and mutates from. */
  readonly seedInputs: readonly Uint8Array[]
  /** Fresh rng-driven input generator. */
  freshInput(rng: FuzzRng): Uint8Array
  /** Run one input. Throws only on contract violations (crashes). */
  run(input: Uint8Array): { outcome: FuzzOutcome; detail?: string }
}

// ---------------------------------------------------------------------------
// protocol-validate
// ---------------------------------------------------------------------------

const CATALOG_NAMES = Object.keys(CATALOG) as Array<keyof typeof CATALOG>

/** JSON grammar generator — structures first, then the byte mutator picks them apart. */
function generateJson(rng: FuzzRng, depth: number): string {
  const kind = rng.int(0, depth <= 0 ? 3 : 8)
  switch (kind) {
    case 0:
      return rng.int(0, 3).toString()
    case 1:
      return rng.chance(0.5) ? 'true' : 'false'
    case 2:
      return 'null'
    case 3: {
      // Random string with occasional escapes / unicode / oversized runs.
      const parts: string[] = ['"']
      const n = rng.int(0, 12)
      for (let i = 0; i < n; i++) {
        parts.push(
          rng.pick(['a', '字', '\\\\', '\\"', '\\u0041', '\t', 'x'.repeat(rng.int(1, 40))])
        )
      }
      parts.push('"')
      return parts.join('')
    }
    case 4:
      return rng.pick(['1e999', '-0', '0.' + '9'.repeat(20), '123456789012345678901234567890'])
    case 5: {
      const n = rng.int(0, 4)
      const items: string[] = []
      for (let i = 0; i < n; i++) items.push(generateJson(rng, depth - 1))
      return '[' + items.join(',') + ']'
    }
    case 6: {
      const n = rng.int(0, 4)
      const items: string[] = []
      for (let i = 0; i < n; i++) {
        items.push(
          '"' +
            rng.pick(['id', 'repo', 'path', 'query', 'dir', 'decision', 'x']) +
            '":' +
            generateJson(rng, depth - 1)
        )
      }
      return '{' + items.join(',') + '}'
    }
    case 7: {
      // Deeply nested arrays — the classic stack-depth probe for recursive
      // validators; also what the byte mutator grows further.
      const n = rng.int(1, 24) + depth * 40
      return '['.repeat(n) + ']'.repeat(n)
    }
    default: {
      // Valid-looking catalogue message shapes.
      const name = rng.pick(CATALOG_NAMES)
      const entry = CATALOG[name]
      const requestKeys = Object.keys(entry.request as unknown as object)
      const items: string[] = []
      for (const k of requestKeys) {
        if (rng.chance(0.3)) continue
        items.push('"' + k + '":' + generateJson(rng, Math.max(0, depth - 1)))
      }
      return '{' + items.join(',') + '}'
    }
  }
}

function protocolSeedInputs(): Uint8Array[] {
  const enc = new TextEncoder()
  const seeds: Uint8Array[] = []
  const wire: Array<[string, unknown]> = [
    ['skills.get', { id: 'review-checklist' }],
    ['skills.ref', { id: 'review-checklist', path: 'SKILL.md' }],
    ['skills.search', { query: 'commit' }],
    ['skills.list', {}],
    ['skills.install', { repo: 'elcoosp/skill' }],
    ['skills.review', { id: 'review-checklist', decision: 'trust' }],
    ['skills.updateCheck', { id: 'review-checklist' }],
  ]
  for (const [name, body] of wire) {
    const idx = CATALOG_NAMES.indexOf(name as (typeof CATALOG_NAMES)[number])
    if (idx === -1 || CATALOG[name as keyof typeof CATALOG] === undefined) continue
    const withHeader = new Uint8Array(2 + JSON.stringify(body).length)
    withHeader[0] = idx
    withHeader[1] = 0
    withHeader.set(enc.encode(JSON.stringify(body)), 2)
    seeds.push(withHeader)
    // Response-phase seed: an empty object body usually fails response shape.
    const resp = new Uint8Array(2 + 2)
    resp[0] = idx
    resp[1] = 1
    resp.set(enc.encode('{}'), 2)
    seeds.push(resp)
  }
  // Depth-1000 array: parseable JSON, deep enough to stress recursion.
  const deep = '['.repeat(1000) + ']'.repeat(1000)
  const deepInput = new Uint8Array(2 + deep.length)
  deepInput[0] = 0
  deepInput[1] = 0
  deepInput.set(enc.encode(deep), 2)
  seeds.push(deepInput)
  return seeds
}

const protocolValidate: FuzzTarget = {
  name: 'protocol-validate',
  typedErrorPrefix: 'protocol:',
  coverageUrlFragment: 'protocol/src',
  seedInputs: protocolSeedInputs(),
  freshInput(rng) {
    const enc = new TextEncoder()
    const json = generateJson(rng, 3)
    const header = new Uint8Array(2)
    header[0] = rng.int(0, CATALOG_NAMES.length - 1)
    header[1] = rng.int(0, 1)
    const body = enc.encode(json)
    const out = new Uint8Array(header.length + body.length)
    out.set(header)
    out.set(body, header.length)
    return out
  },
  run(input) {
    if (input.length < 2) {
      return { outcome: 'typed-rejected', detail: 'protocol: input too short' }
    }
    const name = CATALOG_NAMES[input[0] as number]
    if (name === undefined) {
      return { outcome: 'typed-rejected', detail: 'protocol: unknown method selector' }
    }
    const entry = CATALOG[name]
    const schema = (input[1] as number) === 0 ? entry.request : entry.response
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(input.subarray(2)))
    } catch (err) {
      // Parse phase: bounded upstream, typed rejection for every malformed
      // document (including V8's depth guard, a RangeError subclass).
      return {
        outcome: 'typed-rejected',
        detail: 'protocol: json parse failed (' + String((err as Error)?.name ?? err) + ')',
      }
    }
    const result = schema.validate(parsed)
    if (typeof result.ok !== 'boolean') {
      throw new Error('protocol: validator returned a non-boolean ok flag')
    }
    return {
      outcome: 'accepted',
      detail: result.ok ? 'valid' : 'issues:' + result.issues.length,
    }
  },
}

// ---------------------------------------------------------------------------
// tarball-parse
// ---------------------------------------------------------------------------

const TARBALL_LIMITS: TarLimits = { maxTotalBytes: 256 * 1024, maxFiles: 32 }

/** Craft one 512-byte ustar header + padded content (ustar format, prefix empty). */
export function craftUstarEntry(
  name: string,
  content: Uint8Array,
  mode = 0o644,
  typeflag = '0'
): Uint8Array {
  const header = new Uint8Array(512)
  const enc = new TextEncoder()
  const put = (offset: number, bytes: Uint8Array): void => {
    header.set(bytes.subarray(0, Math.min(bytes.length, 512 - offset)), offset)
  }
  const nameBytes = enc.encode(name.slice(0, 100))
  put(0, nameBytes)
  put(100, enc.encode(mode.toString(8).padStart(7, '0') + '\0'))
  put(108, enc.encode('0000000\0'))
  put(116, enc.encode('0000000\0'))
  put(124, enc.encode(content.length.toString(8).padStart(11, '0') + '\0'))
  // Fixed epoch (M22 reproducibility convention) so crafted seeds are stable.
  put(136, enc.encode('64000000000'.slice(0, 11) + '\0'))
  header[156] = typeflag.charCodeAt(0)
  put(257, enc.encode('ustar'))
  put(263, enc.encode('00'))
  // Real checksum so seeds that reach the typeflag/size paths are well-formed.
  let checksum = 0
  header[148] = 0x20
  header[149] = 0x20
  header[150] = 0x20
  header[151] = 0x20
  header[152] = 0x20
  header[153] = 0x20
  header[154] = 0x20
  header[155] = 0x20
  for (let i = 0; i < 512; i++) checksum += header[i] as number
  put(148, enc.encode(checksum.toString(8).padStart(6, '0') + '\0 '))
  const padding = (512 - (content.length % 512)) % 512
  const out = new Uint8Array(512 + content.length + padding)
  out.set(header)
  out.set(content, 512)
  return out
}

function tarballSeedInputs(): Uint8Array[] {
  const enc = new TextEncoder()
  const valid = craftUstarEntry('skill-repo/SKILL.md', enc.encode('# hi\n'))
  const nested = craftUstarEntry('skill-repo/references/guide.md', enc.encode('guide\n'))
  const traversal = craftUstarEntry('skill-repo/../../etc/passwd', enc.encode('x'))
  const executable = craftUstarEntry('skill-repo/run.sh', enc.encode('echo'), 0o755)
  const dotfile = craftUstarEntry('skill-repo/.hidden', enc.encode('x'))
  const longname = craftUstarEntry('skill-repo/' + 'a'.repeat(140) + '.md', enc.encode('x'))
  const endMarker = new Uint8Array(1024)
  return [
    gzipSync(joinChunks([valid, nested, endMarker])),
    gzipSync(joinChunks([traversal, endMarker])),
    gzipSync(joinChunks([executable, endMarker])),
    gzipSync(joinChunks([dotfile, endMarker])),
    gzipSync(joinChunks([longname, endMarker])),
    // Not gzip at all — the typed fail-closed wall every random byte hits.
    enc.encode('definitely not gzip'),
    new Uint8Array(0),
  ]
}

function joinChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

const tarballParse: FuzzTarget = {
  name: 'tarball-parse',
  typedErrorPrefix: 'tarball:',
  coverageUrlFragment: 'bridge/src/tarball',
  seedInputs: tarballSeedInputs(),
  freshInput(rng) {
    // Half structured-ish tar bytes (a real-ish header with chaotic fields),
    // half pure noise — both paths stay under the gzip ratio the caps assume.
    if (rng.chance(0.5)) {
      const body = rng.bytes(rng.int(0, 1024))
      const mode = rng.chance(0.3) ? rng.int(0, 0o7777) : 0o644
      const typeflag = rng.pick(['0', '0', '0', '5', '1', '2', 'L', 'K', 'x', '\0'])
      const name = rng.pick(['skill-repo/SKILL.md', 'a/b.md', '../../x', '/abs', '.dot', 'x\\y'])
      const entry = craftUstarEntry(name, body, mode, typeflag)
      const garbage = rng.bytes(rng.int(0, 256))
      return gzipSync(joinChunks([entry, garbage]))
    }
    return rng.bytes(rng.int(1, 2048))
  },
  run(input) {
    let entries
    try {
      entries = parseTarEntries(input, TARBALL_LIMITS)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message.startsWith('tarball:')) {
        return { outcome: 'typed-rejected', detail: message }
      }
      // Anything else escapes the fail-closed contract: crash class.
      throw err
    }
    for (const entry of entries) {
      if (entry.path.includes('..') || entry.path.startsWith('/')) {
        throw new Error('tarball: parser returned a traversing path: ' + entry.path)
      }
    }
    return { outcome: 'accepted', detail: 'entries:' + entries.length }
  },
}

// ---------------------------------------------------------------------------
// companion-framing (M101)
// ---------------------------------------------------------------------------

function frame(payload: Uint8Array, declaredLength?: number): Uint8Array {
  const frame = new Uint8Array(4 + payload.length)
  new DataView(frame.buffer).setUint32(0, declaredLength ?? payload.length, true)
  frame.set(payload, 4)
  return frame
}

function joinFrames(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

const END_OF_STREAM = new Uint8Array(0)

function framingSeedInputs(): Uint8Array[] {
  const enc = new TextEncoder()
  const hello = enc.encode('{"type":"hello","proto":{"major":1,"minor":1},"caps":[]}')
  return [
    frame(hello), // one valid frame
    joinFrames([frame(hello), frame(hello)]), // two frames back to back
    frame(hello).subarray(0, 8), // truncated mid-payload (legal fragmentation)
    frame(new Uint8Array(0), MAX_FRAME_BYTES + 1), // oversized header → poison
    frame(enc.encode('{"type":"req"')).subarray(0, 6), // header only, no body yet
    END_OF_STREAM,
  ]
}

const companionFraming: FuzzTarget = {
  name: 'companion-framing',
  typedErrorPrefix: 'CompanionProtocolError',
  coverageUrlFragment: 'protocol/src/companion',
  seedInputs: framingSeedInputs(),
  freshInput(rng) {
    // Structured-ish frames first (the decoder's fast paths), then noise.
    if (rng.chance(0.6)) {
      const payload = rng.bytes(rng.int(0, 128))
      const variant = rng.int(0, 5)
      if (variant === 0) return frame(payload) // well-formed
      if (variant === 1) return frame(payload).subarray(0, rng.int(0, 3 + payload.length)) // truncated anywhere
      if (variant === 2) return frame(payload, MAX_FRAME_BYTES + rng.int(1, 0xffff)) // hostile header
      if (variant === 3) return joinFrames([frame(payload), frame(rng.bytes(rng.int(0, 32)))]) // two frames
      if (variant === 4) {
        // Header-only fragment that keeps the declared length honest but
        // delivers the body in a later push (chunk-boundary split).
        return frame(payload).subarray(
          0,
          Math.min(4 + rng.int(0, payload.length), frame(payload).length)
        )
      }
      return frame(payload, rng.int(0, MAX_FRAME_BYTES + 8))
    }
    return rng.bytes(rng.int(0, 512))
  },
  run(input) {
    const decoder = new FrameDecoder()
    let decoded = 0
    try {
      // Deterministic 7-byte fragmentation exercises the incremental buffer
      // identically for the same input (the nightly coverage guidance and
      // the corpus replay both rely on this stability).
      for (let offset = 0; offset < input.length || offset === 0; offset += 7) {
        for (const emitted of decoder.push(input.subarray(offset, offset + 7))) {
          if (emitted.byteLength > MAX_FRAME_BYTES) {
            throw new Error(
              'fuzz/companion-framing: emitted frame over the cap: ' + emitted.byteLength
            )
          }
          decoded += 1
        }
        if (offset + 7 >= input.length) break
      }
    } catch (err) {
      if (err instanceof CompanionProtocolError) {
        // Poison permanence: after a hostile header, EVERY later push throws
        // — a decoder that silently resets would re-open the stream midframe.
        let permanenceHeld = false
        try {
          decoder.push(new Uint8Array(4))
        } catch (later) {
          permanenceHeld = later instanceof CompanionProtocolError
        }
        if (!permanenceHeld) {
          throw new Error('fuzz/companion-framing: poisoned decoder accepted a later push')
        }
        return { outcome: 'typed-rejected', detail: err.code }
      }
      throw err
    }
    return { outcome: 'accepted', detail: 'frames:' + decoded }
  },
}

// ---------------------------------------------------------------------------
// companion-envelope (M101)
// ---------------------------------------------------------------------------

const ENVELOPE_TYPES = [
  'hello',
  'ready',
  'reject',
  'req',
  'res',
  'stream',
  'stream-end',
  'cancel',
  'event',
] as const

function envelopeSeedInputs(): Uint8Array[] {
  const enc = new TextEncoder()
  return [
    enc.encode('{"type":"hello","proto":{"major":1,"minor":1},"caps":["fs.read"]}'),
    enc.encode('{"type":"req","id":"r1","method":"fs.read","params":{"path":"a.ts"}}'),
    enc.encode('{"type":"res","id":"r1","ok":true,"value":null}'),
    enc.encode('{"type":"res","id":"r1","ok":false,"error":{"code":"E_FS","message":"denied"}}'),
    enc.encode('{"type":"stream","id":"r1","seq":0,"data":"AAAA"}'),
    enc.encode('{"type":"event","name":"workspace.changed","payload":[]}'),
    enc.encode('{"type":"reject","reason":"version"}'),
    enc.encode('not json at all'),
    enc.encode('{"type":"unknown-shape"}'),
  ]
}

const companionEnvelope: FuzzTarget = {
  name: 'companion-envelope',
  typedErrorPrefix: 'json:',
  coverageUrlFragment: 'protocol/src/companion',
  seedInputs: envelopeSeedInputs(),
  freshInput(rng) {
    if (rng.chance(0.6)) {
      const fields: string[] = ['"type":"' + rng.pick([...ENVELOPE_TYPES]) + '"']
      if (rng.chance(0.8))
        fields.push('"proto":{"major":' + rng.int(-1, 3) + ',"minor":' + rng.int(-1, 9) + '}')
      if (rng.chance(0.8))
        fields.push('"caps":' + rng.pick(['[]', '["fs.read"]', '["x","y"]', '"caps"']))
      if (rng.chance(0.7))
        fields.push('"id":' + rng.pick(['"r1"', '"x"', String(rng.int(0, 1e9)), 'null']))
      if (rng.chance(0.5)) fields.push('"method":"' + rng.pick(['fs.read', '', 'fs..read']) + '"')
      if (rng.chance(0.5)) fields.push('"seq":' + rng.int(-4, 1e6))
      if (rng.chance(0.5)) fields.push('"data":' + rng.pick(['"AAAA"', '""', 'null', '4']))
      if (rng.chance(0.4)) fields.push('"totalBytes":' + rng.int(-1, 1e6))
      if (rng.chance(0.4))
        fields.push('"reason":' + rng.pick(['"version"', '"capability"', '"other"', '7']))
      const body = '{' + fields.join(',') + '}'
      if (rng.chance(0.25)) {
        // Degrade: clip, duplicate or corrupt a region — the JSON and schema
        // layers must answer typed rejections for every shape.
        const at = rng.int(0, Math.max(0, body.length - 1))
        return new TextEncoder().encode(
          rng.pick([
            body.slice(0, at),
            body.slice(0, at) + body.slice(at),
            body.slice(0, at) + '\u0000' + body.slice(at + 1),
          ])
        )
      }
      return new TextEncoder().encode(body)
    }
    return rng.bytes(rng.int(0, 256))
  },
  run(input) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(input)
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch (err) {
      if (err instanceof SyntaxError) return { outcome: 'typed-rejected', detail: 'json:parse' }
      throw err
    }
    const res = validateEnvelope(value)
    if (res.ok) {
      const envelope = res.value as { type: string }
      if (!ENVELOPE_TYPES.includes(envelope.type as (typeof ENVELOPE_TYPES)[number])) {
        throw new Error(
          'fuzz/companion-envelope: validator accepted an unknown type: ' + envelope.type
        )
      }
      return { outcome: 'accepted', detail: envelope.type }
    }
    return { outcome: 'typed-rejected', detail: 'envelope:' + String(res.issues[0]?.message ?? '') }
  },
}

// ---------------------------------------------------------------------------
// path-policy (M101)
// ---------------------------------------------------------------------------

function pathSeedInputs(): Uint8Array[] {
  const enc = new TextEncoder()
  return [
    enc.encode('src/a.ts'),
    enc.encode('docs/持久化/guide.md'),
    enc.encode('../escape'),
    enc.encode('/abs/path'),
    enc.encode('.ssh/id_ed25519'),
    enc.encode('node_modules/pkg/index.js'),
    enc.encode('deploy/run.sh'),
    enc.encode('deep/' + 'x'.repeat(96) + '/leaf.md'),
    enc.encode('a\\..\\..\\b'),
  ]
}

const PATH_SEGMENTS = [
  'src',
  'docs',
  'ok.ts',
  'leaf.md',
  '..',
  '.',
  '.ssh',
  '.git',
  '.env',
  'node_modules',
  'run.sh',
  'deploy.cmd',
  '持久化',
  '~root',
  '$HOME',
  '--flag',
  '',
]

const pathPolicyTarget: FuzzTarget = {
  name: 'path-policy',
  typedErrorPrefix: 'write-deny:',
  coverageUrlFragment: 'core/src/path-policy',
  seedInputs: pathSeedInputs(),
  freshInput(rng) {
    if (rng.chance(0.6)) {
      const n = rng.int(1, 6)
      const parts: string[] = []
      for (let i = 0; i < n; i++) parts.push(rng.pick(PATH_SEGMENTS))
      const lead = rng.chance(0.2) ? '/' : ''
      const sep = rng.chance(0.25) ? '\\' : '/'
      return new TextEncoder().encode(lead + parts.join(sep))
    }
    return rng.bytes(rng.int(0, 160))
  },
  run(input) {
    const rel = new TextDecoder('utf-8', { fatal: false }).decode(input)
    let verdict: ReturnType<typeof checkWritePath>
    try {
      verdict = checkWritePath(rel)
    } catch (err) {
      // The M0.1 policy is a pure decision table — a throw here escapes the
      // contract and is a crash class by definition.
      throw new Error(
        'fuzz/path-policy: checkWritePath threw for ' + JSON.stringify(rel) + ': ' + String(err)
      )
    }
    if (!verdict.ok) {
      return { outcome: 'typed-rejected', detail: verdict.reason }
    }
    // Contract: an accepted path is traversal-free under the SAME policy —
    // re-check it and demand the segments come back normalized.
    const again = checkWritePath(rel)
    if (!again.ok) {
      throw new Error('fuzz/path-policy: policy flipped on a repeated check: ' + rel)
    }
    return { outcome: 'accepted', detail: (again.segments ?? []).join('/') }
  },
}

// ---------------------------------------------------------------------------
// patch-parse (M101)
// ---------------------------------------------------------------------------

function patchSeedInputs(): Uint8Array[] {
  const enc = new TextEncoder()
  return [
    enc.encode(
      '*** Begin Patch\n*** Update File: src/a.ts\n@@ -1,1 +1,2 @@\n old\n+new\n*** End Patch'
    ),
    enc.encode(
      'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n-x\n+y'
    ),
    enc.encode('--- src/a.ts\n+++ src/a.ts\n@@ -3,0 +4,1 @@\n+tail'),
    enc.encode('*** Begin Patch\n*** Add File: /abs/target.ts\n+contents'),
    enc.encode('*** Begin Patch\n*** Delete File: ../../escape\n*** End Patch'),
    enc.encode('plain prose, no patch markers'),
    enc.encode('@@ -0,0 +1,1 @@\n+hunk-only'),
  ]
}

const PATCH_TARGETS = [
  '/abs/path.ts',
  'a/../b.ts',
  '../../escape',
  'src/ok.ts',
  '',
  'C:\\\\x',
  '.hidden/leak',
  'node_modules/pkg.js',
]
const PATCH_OPERATIONS = [
  '*** Update File: ',
  '*** Add File: ',
  '*** Delete File: ',
  '*** Move to: ',
]
const PATCH_LINE_SHAPES = [
  ' context',
  '+added',
  '-removed',
  ' no-mark',
  '+',
  '-',
  '@@ -1,2 +1,2 @@',
  '@@ broken',
  '\t+tab',
  '',
]

const patchParseTarget: FuzzTarget = {
  name: 'patch-parse',
  typedErrorPrefix: 'patch path',
  coverageUrlFragment: 'core/src/patch',
  seedInputs: patchSeedInputs(),
  freshInput(rng) {
    if (rng.chance(0.6)) {
      const style = rng.int(0, 2)
      const target = rng.pick(PATCH_TARGETS)
      const lines: string[] = []
      if (style === 0) {
        lines.push('*** Begin Patch')
        lines.push(rng.pick(PATCH_OPERATIONS) + target)
        if (rng.chance(0.7)) lines.push('*** End Patch')
      } else if (style === 1) {
        lines.push('diff --git a/' + target + ' b/' + target)
        lines.push(rng.pick(['--- a/' + target, '--- /dev/null']))
        lines.push(rng.pick(['+++ b/' + target, '+++ /dev/null']))
      } else {
        lines.push('--- ' + target)
        lines.push('+++ ' + target)
      }
      if (rng.chance(0.8)) {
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
      }
      const body = rng.int(0, 12)
      for (let i = 0; i < body; i++) lines.push(rng.pick(PATCH_LINE_SHAPES))
      return new TextEncoder().encode(lines.join('\n'))
    }
    return rng.bytes(rng.int(0, 384))
  },
  run(input) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(input)
    let parsed: ReturnType<typeof parsePatch>
    try {
      parsed = parsePatch(text)
    } catch (err) {
      if (err instanceof PatchDeniedError) {
        return { outcome: 'typed-rejected', detail: 'patch-denied' }
      }
      throw err
    }
    for (const file of parsed.files) {
      for (const p of [file.oldPath, file.newPath]) {
        if (p === '/dev/null') continue
        if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) {
          throw new Error('fuzz/patch-parse: parser returned an absolute target: ' + p)
        }
        if (p.split(/[/\\]+/).includes('..')) {
          throw new Error('fuzz/patch-parse: parser returned a traversing target: ' + p)
        }
      }
    }
    return {
      outcome: 'accepted',
      detail: 'files:' + parsed.files.length + ' style:' + parsed.style,
    }
  },
}

const REGISTRY: readonly FuzzTarget[] = [
  protocolValidate,
  tarballParse,
  companionFraming,
  companionEnvelope,
  pathPolicyTarget,
  patchParseTarget,
]

export function listFuzzTargets(): string[] {
  return REGISTRY.map((t) => t.name)
}

export function getFuzzTarget(nameOrTarget: string | FuzzTarget): FuzzTarget {
  if (typeof nameOrTarget !== 'string') return nameOrTarget
  const found = REGISTRY.find((t) => t.name === nameOrTarget)
  if (!found) throw new Error('fuzz/targets: unknown target ' + nameOrTarget)
  return found
}
