/**
 * M72 — the palette search effect runner (split from effects.ts to keep
 * the M34 module budget): the epoch-verified `search.code` dispatch and
 * the snippet-pack attach (renderMatchPack → the M18 outbound gate → the
 * single Inserter → composer chip).
 */
import { t } from '@lingui/core/macro'
import type { NotifyFn } from '../notify.ts'
import type { PaletteMachine } from './machine.ts'
import type { Inserter } from './inserter.ts'
import type { SearchSource } from './search-source.ts'
import { renderMatchPack } from './search.ts'
import { guardOutboundDocument } from './outbound-guard.ts'

export interface SearchEffectsDeps {
  machine: PaletteMachine
  search: SearchSource
  inserter: Inserter
  notify: NotifyFn
  onAttach?: (chip: { kind: 'file' | 'skill' | 'pack'; label: string; relPath?: string }) => void
}

type SearchMatch = Parameters<typeof renderMatchPack>[0][number]

export function createSearchEffects(deps: SearchEffectsDeps) {
  const { machine, search, inserter, notify } = deps
  const dispatch = machine.dispatch.bind(machine)

  // M107: the `semantic` mode rides the same epoch-tagged call.
  function searchCode(mode: 'text' | 'symbol' | 'semantic', term: string, dir: string): void {
    const req = search.query({ mode, term, dir })
    void req.result.then((res) => {
      if (!search.isCurrent(res.epoch)) return
      if (res.result.ok) dispatch({ type: 'searchLoaded', result: res.result.value })
      else dispatch({ type: 'searchErrored', message: res.result.message })
    })
  }

  async function attachMatches(
    matches: ReadonlyArray<SearchMatch>,
    query: string,
    truncated: boolean,
    charsToStrip: number
  ): Promise<void> {
    if (matches.length === 0) {
      notify({ title: t`No search matches to attach`, kind: 'info' })
      return
    }
    const pack = renderMatchPack(matches, { query, truncated })
    const label = 'search:' + query
    const guarded = await guardOutboundDocument(notify, label, pack, {
      fromBridge: true,
      report: null,
    })
    if (guarded === null) return
    deps.onAttach?.({ kind: 'pack', label, relPath: label })
    inserter.attach(guarded, 'search-results.md', charsToStrip)
  }

  function run(
    effect:
      | { kind: 'searchCode'; mode: 'text' | 'symbol' | 'semantic'; term: string; dir: string }
      | {
          kind: 'attachMatches'
          matches: ReadonlyArray<SearchMatch>
          query: string
          truncated: boolean
          charsToStrip: number
        }
  ): void {
    if (effect.kind === 'searchCode') searchCode(effect.mode, effect.term, effect.dir)
    else void attachMatches(effect.matches, effect.query, effect.truncated, effect.charsToStrip)
  }

  return { searchCode, attachMatches, run }
}
