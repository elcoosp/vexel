/**
 * M39 example — the paste pipeline v2 plan.
 *
 * Walks the pure seams the milestone added, with NO DOM:
 * 1. the unique hash naming — `paste-<sha256 short id><ext>`, deterministic
 *    per content (no same-second collisions) with the M40 extension
 *    inference hook,
 * 2. the canonical fallback chain — file input → synthetic drop → chunked
 *    text insert → clipboard, pruned by what the target supports,
 * 3. the chunked-insert plan — bounded steps that rejoin losslessly.
 *
 * The DOM executor (`features/file-upload.ts`) runs these plans against
 * the live page and verifies attachment evidence within 1.5 s before it
 * considers a paste attached; every degraded route notifies.
 *
 * Run: node examples/paste-pipeline.mts
 */
import {
  buildPasteFileName,
  inferPasteExtension,
  planChunkInsert,
  planPasteChain,
} from '../packages/extension/src/features/paste-plan.ts'

// 1. Naming: same body → same name; different bodies → different names;
// a fenced body infers its extension (the M40 hook extends the map).
const py = '```python\nprint("hello")\n```'
console.log('1. name(prose)   →', await buildPasteFileName('a plain prose body'))
console.log('1. name(fenced)  →', await buildPasteFileName(py))
console.log('1. name(same)    →', await buildPasteFileName(py), '(deterministic)')
console.log('1. infer(js)     →', inferPasteExtension('```js\nlet x = 1\n```'))

// 2. The chain: the executor prunes what the target cannot do.
console.log(
  '2. full composer   →',
  planPasteChain({ fileInputAvailable: true, insertPossible: true }).join(' → ')
)
console.log(
  '2. no upload input →',
  planPasteChain({ fileInputAvailable: false, insertPossible: true }).join(' → ')
)
console.log(
  '2. non-editable    →',
  planPasteChain({ fileInputAvailable: false, insertPossible: false }).join(' → ')
)

// 3. The chunked-insert plan: bounded steps, lossless rejoin.
const body = 'y'.repeat(95_000)
const plan = planChunkInsert(body)
console.log('3. chunk count     →', String(plan.count))
console.log('3. chunk sizes     →', plan.chunks.map((c) => c.length).join(', '))
console.log('3. lossless rejoin →', String(plan.chunks.join('') === body))
