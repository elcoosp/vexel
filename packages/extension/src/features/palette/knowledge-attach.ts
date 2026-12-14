/**
 * M128 (milestones/M128.md) — the palette's knowledge attach effect.
 *
 * "Attach selected chunks with provenance." — one `knowledge.attach`
 * fetch for the document's leading chunks (bounded by the core attach
 * caps daemon-side); the answer's blocks are the citation-headed,
 * collision-safe-fenced composer payload, inserted verbatim through the
 * same Inserter seam the readSkill effect answers with (M24 lazy
 * content). Split out of effects.ts for the M34 module budget.
 */
import { rpc } from '@vexel/protocol'
import { t } from '@lingui/core/macro'
import { knowledgeAttachPayload } from '../knowledge.ts'
import type { NotifyFn } from '../notify.ts'
import type { Inserter } from './inserter.ts'

interface KnowledgeAttachDeps {
  inserter: Inserter
  notify: NotifyFn
}

interface ReadKnowledgeEffect {
  relPath: string
  charsToStrip: number
}

/** Fetch the attach blocks and insert the payload (async, fire-and-forget). */
export function runKnowledgeAttach(effect: ReadKnowledgeEffect, deps: KnowledgeAttachDeps): void {
  void rpc('knowledge.attach', {
    ws: undefined,
    path: effect.relPath,
    chunkIds: undefined,
    maxChunks: undefined,
  }).then((rpcRes) => {
    const blocks = rpcRes.ok ? rpcRes.value?.blocks : undefined
    const payload = Array.isArray(blocks) ? knowledgeAttachPayload(blocks) : null
    if (!rpcRes.ok || payload === null) {
      deps.notify({ title: t`Could not load knowledge content`, kind: 'error' })
      return
    }
    const fileName = effect.relPath.split('/').join('-')
    const toast = t`Knowledge from "${effect.relPath}" attached`
    deps.inserter.insertInline(payload, fileName, toast, effect.charsToStrip)
  })
}
