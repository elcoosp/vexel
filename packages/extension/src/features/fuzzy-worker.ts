/**
 * M36 (milestones/M36.md) — the fuzzy search Worker body.
 *
 * "Typed-array index of paths; incremental updates; matching in a Worker
 *  with cancellable queries." This module owns the FuzzyIndex and the
 * frecency ledger on the worker side; the main thread talks to it through
 * the typed protocol below (seed → search/record). Cancellation lives on
 * the caller side (fuzzy-search.ts): superseded request ids are resolved
 * empty and late answers for dead ids are dropped, so a slow worker answer
 * can never repaint newer query state — the same epoch discipline the
 * palette's providers enforce.
 *
 * The worker is lazily started on the first `@` search and kept warm for a
 * bounded idle window (M36 risk note: "Mitigation: lazy start on first `@`,
 * keep warm 30 s") — see fuzzy-search.ts.
 */
import { FuzzyIndex, recordFrecencyUse, type FrecencyRecords } from '@vexel/core'

export interface FuzzySeedEntry {
  relPath: string
  name: string
  isDir: boolean
}

export interface FuzzyHit {
  relPath: string
  name: string
  isDir: boolean
  /** Blended score (structural × frecency multiplier), higher is better. */
  score: number
  /** Matched ranges on relPath, for rendering (ordered, non-overlapping). */
  ranges: Array<{ start: number; end: number }>
}

export type FuzzyWorkerRequest =
  | { kind: 'seed'; entries: FuzzySeedEntry[] }
  | { kind: 'search'; id: number; query: string; limit: number; now: number }
  | { kind: 'record'; path: string; now: number }
  | { kind: 'hydrate'; records: FrecencyRecords }

export type FuzzyWorkerResponse = { kind: 'results'; id: number; hits: FuzzyHit[] }

const index = new FuzzyIndex()
const meta = new Map<string, FuzzySeedEntry>()
let ledger: FrecencyRecords = {}

const ctx = self as unknown as {
  onmessage: ((ev: MessageEvent) => void) | null
  postMessage: (msg: FuzzyWorkerResponse) => void
}

ctx.onmessage = (ev: MessageEvent) => {
  const msg = ev.data as FuzzyWorkerRequest
  switch (msg.kind) {
    case 'seed': {
      for (const entry of msg.entries) {
        if (index.add(entry.relPath)) meta.set(entry.relPath, entry)
      }
      break
    }
    case 'search': {
      const hits = index.search(msg.query, {
        limit: msg.limit,
        frecency: ledger,
        now: msg.now,
      })
      const out: FuzzyHit[] = []
      for (const hit of hits) {
        const m = meta.get(hit.path)
        if (!m) continue
        out.push({
          relPath: hit.path,
          name: m.name,
          isDir: m.isDir,
          score: hit.score,
          ranges: hit.ranges,
        })
      }
      ctx.postMessage({ kind: 'results', id: msg.id, hits: out })
      break
    }
    case 'record': {
      ledger = recordFrecencyUse(ledger, msg.path, msg.now)
      break
    }
    case 'hydrate': {
      // Fresh worker (respawn after idle teardown): restore the persisted
      // ledger so frecency ranking survives the keep-warm window.
      ledger = msg.records
      break
    }
  }
}
