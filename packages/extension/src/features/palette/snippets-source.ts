/**
 * M127 (milestones/M127.md) — the palette's /snippet rows source.
 *
 * "Search and preview in palette." — the snippet library rides the SAME
 * skills list as /snippet-prefixed rows with LOCAL content (the M34
 * activate table inserts local-content rows byte-verbatim, "Insert
 * preserves exact content."). A refused query (the features.snippets kill
 * switch) or an old background degrades to zero snippet rows — never a
 * skills failure. Kept as its own module so providers.ts stays under the
 * M34 module budget.
 */
import { rpc } from '@vexel/protocol'
import { snippetSkillItems, type SnippetV1 } from '../snippet-library.ts'
import type { SkillItem } from '../palette-ui.ts'

/** The /snippet rows for the skills list (empty on any refusal). */
export async function fetchSnippetRows(): Promise<SkillItem[]> {
  const res = await rpc('snippets.query', {})
  const raw = res.ok ? res.value?.snippets : undefined
  const snippets: SnippetV1[] = Array.isArray(raw) ? (raw as SnippetV1[]) : []
  return snippetSkillItems(snippets)
}
