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
 * A crash is any outcome OUTSIDE the contract: a thrown non-Error, an Error
 * outside the typed prefix, a hang (parent watchdog), or a process abort.
 */
import { gzipSync } from 'node:zlib'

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

const REGISTRY: readonly FuzzTarget[] = [protocolValidate, tarballParse]

export function listFuzzTargets(): string[] {
  return REGISTRY.map((t) => t.name)
}

export function getFuzzTarget(nameOrTarget: string | FuzzTarget): FuzzTarget {
  if (typeof nameOrTarget !== 'string') return nameOrTarget
  const found = REGISTRY.find((t) => t.name === nameOrTarget)
  if (!found) throw new Error('fuzz/targets: unknown target ' + nameOrTarget)
  return found
}
