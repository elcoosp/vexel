/**
 * ai-engine-worker — the M105 fallback engine's Worker transport body.
 *
 *   M105 scope: "Fallback engine (transformers.js/WebLLM class) in a
 *   Worker, lazily fetched from extension package only, never remote
 *   code."
 *
 * The Worker is created by the manager from THIS module (`new Worker(new
 * URL('./ai-engine-worker.ts', import.meta.url), { type: 'module' })`) —
 * a bundled extension-package asset, never a remote script. The body is a
 * thin request/reply loop over the pure engine (`ai-engine.ts`): one
 * message in, one message out, no streaming (the extractive engine
 * answers in one shot), no network — this file is part of the egress
 * static scan (`AI_EGRESS_BLOCKED_PATTERNS`).
 */
import { runExtractiveEngine, type EngineReply, type EngineRequest } from './ai-engine.ts'

interface EngineTask {
  id: number
  req: EngineRequest
}

interface EngineResult {
  id: number
  reply: EngineReply
}

self.addEventListener('message', (ev: MessageEvent<EngineTask>) => {
  const task = ev.data
  let reply: EngineReply
  try {
    reply = runExtractiveEngine(task.req)
  } catch (err) {
    reply = { ok: false, code: 'empty-input', message: String(err) }
  }
  const result: EngineResult = { id: task.id, reply }
  ;(self as unknown as Worker).postMessage(result)
})
