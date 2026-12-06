/**
 * M20 (milestones/M20.md) bench — the encrypted answer cache pays for its
 * privacy only where it must:
 *
 *   Risk note: "Risk: encryption adds latency. Mitigation: encrypt only
 *   cache payloads, benchmark."
 *
 * What is measured: a full seal (AES-GCM encrypt) and unseal (decrypt) of a
 * realistic snapshot (~8 KiB prompt + answer markdown, like one streamed
 * turn). The seal runs once per snapshot WRITE and the unseal once per
 * preview-card mount — both are off the streaming hot path, so the budget
 * is generous (≤ 2 ms p95) but still enforced so a future cipher/parameter
 * change cannot silently regress the feature.
 */
import { performance } from 'node:perf_hooks'
import {
  encryptJson,
  decryptJson,
  getOrCreateVaultKey,
  createInMemoryKeyStore,
} from '../src/privacy/vault.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

const subtle = globalThis.crypto.subtle
const randomBytes = (n: number): Uint8Array<ArrayBuffer> =>
  globalThis.crypto.getRandomValues(new Uint8Array(n))

const key = await getOrCreateVaultKey({ subtle, keyStore: createInMemoryKeyStore() })

// A realistic snapshot: one prompt + one streamed answer (~8 KiB of text).
const answer = (
  '```ts\nexport function repair(card: Element): void {\n  const sig = signature(card)\n  if (sig === cached(card)) return\n  walk(card)\n}\n```\n\n' +
  'Streaming paragraph with **markdown** inline code `planFolderPack` and a longer prose tail. '
).repeat(24)
const payload = JSON.stringify({
  prompt: 'Refactor the repair walker to use the shared observer hub dirty roots',
  answerMarkdown: answer.slice(0, 8192),
  turnCount: 12,
})

// Warm-up (JIT + algorithm negotiation).
for (let i = 0; i < 200; i++) {
  const env = await encryptJson(key, payload, { subtle, randomBytes })
  await decryptJson(key, env, { subtle })
}

const sealTimings: number[] = []
for (let i = 0; i < 2000; i++) {
  const t0 = performance.now()
  await encryptJson(key, payload, { subtle, randomBytes })
  sealTimings.push(performance.now() - t0)
}
sealTimings.sort((a, b) => a - b)

const env = await encryptJson(key, payload, { subtle, randomBytes })
const unsealTimings: number[] = []
for (let i = 0; i < 2000; i++) {
  const t0 = performance.now()
  await decryptJson(key, env, { subtle })
  unsealTimings.push(performance.now() - t0)
}
unsealTimings.sort((a, b) => a - b)

const sealP95 = percentile(sealTimings, 95)
const unsealP95 = percentile(unsealTimings, 95)
const budget = 2

console.log('M20 cache-vault bench:')
console.log('  snapshot bytes:', payload.length)
console.log('  seal p95:', sealP95.toFixed(4), 'ms (budget <=' + budget + ' ms)')
console.log('  unseal p95:', unsealP95.toFixed(4), 'ms (budget <=' + budget + ' ms)')
const ok = sealP95 <= budget && unsealP95 <= budget
console.log(ok ? 'BUDGET OK' : 'BUDGET FAIL')
process.exit(ok ? 0 : 1)
