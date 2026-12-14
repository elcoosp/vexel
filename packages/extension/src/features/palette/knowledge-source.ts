/**
 * M128 (milestones/M128.md) — the palette's knowledge rows source.
 *
 * "Attach selected chunks with provenance." — the stored documents ride
 * the SAME skills list (the M127 /snippet precedent, the M24 lazy
 * content): one metadata row per document, the attach fetched on demand
 * through `knowledge.attach`. A refused query (the features.knowledge
 * kill switch) or an unpaired bridge degrades to zero knowledge rows —
 * never a skills failure. Kept as its own module so providers.ts stays
 * under the M34 module budget.
 */
import { rpc } from '@vexel/protocol'
import { knowledgeSkillItems, type KnowledgeDocRow } from '../knowledge.ts'
import type { SkillItem } from '../palette-ui.ts'

/** The knowledge rows for the skills list (empty on any refusal). */
export async function fetchKnowledgeRows(): Promise<SkillItem[]> {
  const res = await rpc('knowledge.list', { ws: undefined })
  const raw = res.ok ? res.value?.docs : undefined
  const docs: KnowledgeDocRow[] = Array.isArray(raw) ? (raw as KnowledgeDocRow[]) : []
  return knowledgeSkillItems(docs) as SkillItem[]
}
