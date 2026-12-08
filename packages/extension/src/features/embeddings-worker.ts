/**
 * embeddings-worker — the M106 engine Worker transport body.
 *
 *   M106 scope: "Worker pipeline with quantization (int8) and batching."
 *
 * The Worker is created by the manager from THIS module (`new Worker(new
 * URL('./embeddings-worker.ts', import.meta.url), { type: 'module' })`) —
 * a bundled extension-package asset, never a remote script. The body is a
 * thin request/reply loop over the pure engine (`embeddings.ts`): one
 * message in, one message out, no network — this file is part of the
 * egress static scan convention (`AI_EGRESS_BLOCKED_PATTERNS`).
 */
import { embedChunks, chunkText, quantizeEmbedding } from './embeddings.ts'

interface EmbeddingTask {
  id: number
  req: {
    texts: string[]
    dim?: number
  }
}

type EmbeddingReply = { ok: true; vectors: QuantizedVectorWire[] } | { ok: false; reason: string }

interface EmbeddingResult {
  id: number
  reply: EmbeddingReply
}

interface QuantizedVectorWire {
  vec: string
  normQ: number
  scale: number
  dim: number
  chunks: number
}

self.addEventListener('message', (ev: MessageEvent<EmbeddingTask>) => {
  const task = ev.data
  let reply: EmbeddingResult['reply']
  try {
    const model = 'bundled-hashed-v1' as const
    const vectors = task.req.texts.map((text) => {
      const vec = embedChunks(chunkText(text), task.req.dim)
      const quantized = quantizeEmbedding(vec, model)
      return {
        vec: quantized.vec,
        normQ: quantized.normQ,
        scale: quantized.scale,
        dim: quantized.dim,
        chunks: chunkText(text).length,
      }
    })
    reply = { ok: true, vectors }
  } catch (err) {
    reply = { ok: false, reason: String(err) }
  }
  const result: EmbeddingResult = { id: task.id, reply }
  ;(self as unknown as Worker).postMessage(result)
})
