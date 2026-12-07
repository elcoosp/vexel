/**
 * M42 (milestones/M42.md) — the token-counting Worker body.
 *
 * Scope line pinned here (quoted verbatim): "Worker execution for > 200 kB
 * inputs." The Worker owns no state beyond one incremental estimator per
 * streaming request: counting runs through @vexel/core's calibrated engine
 * (same function the main thread uses for small inputs — one opinion), so
 * a refined ledger lands exactly the numbers a synchronous count would
 * have produced, just off the main thread.
 *
 * Message protocol: `{ kind: 'count', id, text, hint }` in,
 * `{ kind: 'result', id, tokens }` out; `{ kind: 'countChunk', id, chunk }`
 * feeds the incremental estimator for a request id and
 * `{ kind: 'flush', id }` closes it — streaming edits never re-scan the
 * whole prefix.
 */

import { createIncrementalEstimator, estimateTokens, type IncrementalEstimator } from '@vexel/core'

export type TokenWorkerRequest =
  | { kind: 'count'; id: number; text: string; hint?: string }
  | { kind: 'countChunk'; id: number; chunk: string; hint?: string }
  | { kind: 'flush'; id: number }

export type TokenWorkerResponse = { kind: 'result'; id: number; tokens: number }

const streams = new Map<number, IncrementalEstimator>()

function run(request: TokenWorkerRequest): TokenWorkerResponse | null {
  if (request.kind === 'count') {
    return { kind: 'result', id: request.id, tokens: estimateTokens(request.text, request.hint) }
  }
  if (request.kind === 'countChunk') {
    let stream = streams.get(request.id)
    if (!stream) {
      stream = createIncrementalEstimator({ hint: request.hint })
      streams.set(request.id, stream)
    }
    stream.push(request.chunk)
    return null
  }
  const stream = streams.get(request.id)
  streams.delete(request.id)
  return stream === null || stream === undefined
    ? null
    : { kind: 'result', id: request.id, tokens: (stream.flush(), stream.value) }
}

self.onmessage = (ev: MessageEvent<TokenWorkerRequest>): void => {
  const result = run(ev.data)
  if (result !== null) self.postMessage(result)
}
