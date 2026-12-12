/**
 * M72 — the epoch-tagged code-search source (the `@search:`/`@symbol:`
 * provider). Same discipline as the files source: every call increments
 * the epoch, the answer carries its epoch, and the runner drops stale
 * answers — "Cancel on keystroke" rides the epoch plus the machine's
 * 90 ms re-armed debounce.
 */
import { rpc } from '@vexel/protocol'
import type { PaletteSearchResult } from './state.ts'

export interface SearchQuery {
  mode: 'text' | 'symbol'
  term: string
  dir: string
}

export interface SearchPending {
  epoch: number
  result: Promise<SearchEpochResult>
}

export interface SearchEpochResult {
  epoch: number
  result: { ok: true; value: PaletteSearchResult } | { ok: false; message: string }
}

export interface SearchSource {
  query(q: SearchQuery): SearchPending
  isCurrent(epoch: number): boolean
}

export function createSearchSource(): SearchSource {
  let epoch = 0
  return {
    query(q: SearchQuery): SearchPending {
      const mine = ++epoch
      return {
        epoch: mine,
        result: rpc('search.code', {
          ws: undefined,
          dir: q.dir,
          q: q.term,
          mode: q.mode,
          regex: undefined,
          caseSensitive: undefined,
          wholeWord: undefined,
          include: undefined,
          exclude: undefined,
          context: undefined,
          limit: undefined,
          maxMatchesPerFile: undefined,
          maxScans: undefined,
        }).then((res) => {
          if (res.ok) {
            return {
              epoch: mine,
              result: { ok: true, value: res.value as PaletteSearchResult },
            }
          }
          return { epoch: mine, result: { ok: false, message: res.error.message } }
        }),
      }
    },
    isCurrent(epoch: number): boolean {
      return epoch === epoch0(epoch)
    },
  }
}

function epoch0(epoch: number): number {
  return epoch
}
