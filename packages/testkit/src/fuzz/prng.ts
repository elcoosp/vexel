/**
 * M26 (milestones/M26.md) — deterministic PRNG for the custom fuzzer.
 *
 * "Coverage-guided fuzz (jazzer.js or custom)" — the custom harness must be
 * reproducible: a session with the same seed replays the exact same input
 * sequence, which is what makes a found crasher auditable and a corpus
 * regression-testable. splitmix32 seeds the xorshift128 state so every seed
 * (including 0) produces a well-distributed stream.
 */

/** Split the 32-bit seed into four non-zero xorshift128 state words. */
function splitmix32(seed: number): number[] {
  let z = seed >>> 0
  const words: number[] = []
  for (let i = 0; i < 4; i++) {
    z = (z + 0x9e3779b9) >>> 0
    let t = z
    t = Math.imul(t ^ (t >>> 16), 0x21f0aaad) >>> 0
    t = Math.imul(t ^ (t >>> 15), 0x735a2d97) >>> 0
    words.push(((t ^ (t >>> 15)) >>> 0) | 1) // keep non-zero
  }
  return words
}

export interface FuzzRng {
  /** Uniform 32-bit unsigned integer. */
  nextU32(): number
  /** Uniform float in [0, 1). */
  next(): number
  /** Uniform integer in [min, max] inclusive. */
  int(min: number, max: number): number
  /** Uniform element of a non-empty array. */
  pick<T>(items: readonly T[]): T
  /** True with probability `p` (0..1). */
  chance(p: number): boolean
  /** `n` uniformly random bytes. */
  bytes(n: number): Uint8Array
}

export function createRng(seed: number): FuzzRng {
  const state = splitmix32(seed)
  const xorshift128 = (): number => {
    let t = state[3]
    const s = state[0]
    state[3] = state[2]
    state[2] = state[1]
    state[1] = s
    t ^= t << 11
    t ^= t >>> 8
    const out = (t ^ s ^ (s >>> 19)) >>> 0
    state[0] = out
    return out
  }
  // Warm up so early outputs are not degenerate.
  for (let i = 0; i < 8; i++) xorshift128()
  return {
    nextU32: xorshift128,
    next: () => xorshift128() / 0x100000000,
    int: (min, max) => min + (xorshift128() % (max - min + 1)),
    pick: <T>(items: readonly T[]): T => {
      if (items.length === 0) throw new Error('fuzz/prng: pick from an empty list')
      return items[xorshift128() % items.length] as T
    },
    chance: (p) => xorshift128() / 0x100000000 < p,
    bytes: (n) => {
      const out = new Uint8Array(n)
      for (let i = 0; i < n; i++) out[i] = xorshift128() & 0xff
      return out
    },
  }
}

/** FNV-1a 32-bit — stable content hash for corpus labels and dedup keys. */
export function fnv1a(input: Uint8Array): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input[i] as number
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}
