/**
 * M26 (milestones/M26.md) — byte mutators and the corpus minimizer.
 *
 * The mutators are the classic file-mutation set (bit flips, interesting
 * bytes, chunk delete/duplicate/insert, dictionary splices, whole-input
 * splices). The minimizer is a deterministic delta-debugging loop: it keeps
 * removing chunks while the crash oracle still fires, so every minimized
 * failing case in the corpus is the smallest form the oracle still accepts
 * as crashing.
 */
import { fnv1a, type FuzzRng } from './prng.ts'

const INTERESTING_BYTES = [0, 1, 2, 0x7f, 0x80, 0xfe, 0xff] as const

/** Fuzz dictionary tokens that steer bytes past format gates (gzip magic, JSON, tar paths). */
export const DEFAULT_DICT: readonly string[] = [
  '{',
  '}',
  '[',
  ']',
  ':',
  '"',
  '\\u0000',
  '\\ud800',
  '1e999',
  '-0',
  '9'.repeat(24),
  'a/',
  '../',
  './',
  '\x1f\x8b',
  'ustar',
  'SKILL.md',
  'name',
]

function randomChunk(rng: FuzzRng, len: number): { start: number; size: number } {
  const size = rng.int(1, Math.max(1, Math.min(len, 64)))
  const start = rng.int(0, len - size)
  return { start, size }
}

export function mutateBytes(rng: FuzzRng, input: Uint8Array, dict: readonly string[]): Uint8Array {
  const out = new Uint8Array(input)
  if (out.length === 0) {
    out[0] = rng.int(0, 255)
    return out.subarray(0, 1)
  }
  const passes = rng.int(1, 4)
  for (let p = 0; p < passes; p++) {
    const kind = rng.int(0, 8)
    switch (kind) {
      case 0: {
        // Single-bit flip.
        const idx = rng.int(0, out.length - 1)
        out[idx] = (out[idx] as number) ^ (1 << rng.int(0, 7))
        break
      }
      case 1: {
        // Interesting byte overwrite.
        const idx = rng.int(0, out.length - 1)
        out[idx] = rng.pick(INTERESTING_BYTES)
        break
      }
      case 2: {
        // Delete a chunk.
        const { start, size } = randomChunk(rng, out.length)
        out.copyWithin(start, start + size, out.length)
        return out.subarray(0, out.length - size)
      }
      case 3: {
        // Duplicate a chunk (append at end).
        const { start, size } = randomChunk(rng, out.length)
        const chunk = out.slice(start, start + size)
        const merged = new Uint8Array(out.length + chunk.length)
        merged.set(out)
        merged.set(chunk, out.length)
        return merged
      }
      case 4: {
        // Insert dictionary token bytes at a random offset.
        const token = new TextEncoder().encode(rng.pick([...dict]))
        const idx = rng.int(0, out.length)
        const merged = new Uint8Array(out.length + token.length)
        merged.set(out.subarray(0, idx))
        merged.set(token, idx)
        merged.set(out.subarray(idx), idx + token.length)
        return merged
      }
      case 5: {
        // Insert interesting bytes.
        const idx = rng.int(0, out.length)
        const n = rng.int(1, 8)
        const merged = new Uint8Array(out.length + n)
        merged.set(out.subarray(0, idx))
        for (let i = 0; i < n; i++) merged[idx + i] = rng.pick(INTERESTING_BYTES)
        merged.set(out.subarray(idx), idx + n)
        return merged
      }
      case 6: {
        // Overwrite a run with one byte.
        const { start, size } = randomChunk(rng, out.length)
        const b = rng.int(0, 255)
        for (let i = 0; i < size; i++) out[start + i] = b
        break
      }
      case 7: {
        // Increment/decrement a byte.
        const idx = rng.int(0, out.length - 1)
        out[idx] = ((out[idx] as number) + (rng.chance(0.5) ? 1 : 255)) & 0xff
        break
      }
      default: {
        // Truncate or extend.
        if (rng.chance(0.5)) return out.subarray(0, rng.int(1, out.length))
        const extra = rng.bytes(rng.int(1, 64))
        const merged = new Uint8Array(out.length + extra.length)
        merged.set(out)
        merged.set(extra, out.length)
        return merged
      }
    }
  }
  return out
}

export type CrashOracle = (input: Uint8Array) => boolean

/**
 * Delta-debugging minimization (deterministic): repeatedly try removing
 * chunks from large to small, keeping every removal the oracle still accepts
 * as crashing. Returns the smallest crashing input found.
 */
export function minimizeCrasher(input: Uint8Array, isCrash: CrashOracle): Uint8Array {
  if (!isCrash(input)) return input
  let current = input.slice()
  let chunkSize = Math.max(1, Math.floor(current.length / 2))
  while (chunkSize >= 1) {
    let removed = false
    let start = 0
    while (start < current.length) {
      const size = Math.min(chunkSize, current.length - start)
      const candidate = new Uint8Array(current.length - size)
      candidate.set(current.subarray(0, start))
      candidate.set(current.subarray(start + size), start)
      if (isCrash(candidate)) {
        current = candidate.length === 0 ? new Uint8Array(0) : candidate
        removed = true
        // Retry the same offset — more chunks may now be removable.
        continue
      }
      start += size
    }
    if (!removed) chunkSize = Math.floor(chunkSize / 2)
  }
  return current
}

/** Stable label for a crash class (message + minimized shape), used for dedup. */
export function crashClassKey(errorName: string, message: string, minimized: Uint8Array): string {
  const shape = new TextEncoder().encode(errorName + '\0' + message.split('\n')[0])
  return fnv1a(shape) + '-' + fnv1a(minimized.subarray(0, Math.min(256, minimized.length)))
}
