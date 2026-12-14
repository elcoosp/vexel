/**
 * M128 example — knowledge sources without a browser.
 * Drives the same seam the palette rows and the companion daemon share:
 * detect → extract (the bridge extractors) → chunk plan (provenance) →
 * ingest into the workspace store → fused search → the attach payload the
 * composer receives, citations included.
 * Run: node examples/knowledge-sources.mts
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  detectKnowledgeFormat,
  planKnowledgeAttach,
  planKnowledgeChunks,
  renderKnowledgeAttachBlock,
} from '../packages/core/src/knowledge.ts'
import { extractKnowledgeDocument } from '../packages/bridge/src/knowledge/extract.ts'
import { KnowledgeIndex } from '../packages/bridge/src/knowledge/knowledge-index.ts'

const doc = [
  '---',
  'title: Deployment Guide',
  '---',
  '',
  '# Rollout',
  '',
  'Ship behind the feature flag and watch the error budget.',
  '',
  '## Rollback',
  '',
  'Revert the flag first; the migration is additive and safe to keep.',
].join('\n')

console.log('== M128 knowledge sources ==')

// 1. Detect: extension + container magic decide the format family.
const bytes = new TextEncoder().encode(doc)
const detection = detectKnowledgeFormat('ops/deploy.md', bytes.subarray(0, 8))
if (!detection.ok) throw new Error('unexpected refusal: ' + detection.reason)
console.log('[1] format:', detection.format)

// 2. Extract: the bridge extractor answers sections with provenance.
const extraction = extractKnowledgeDocument(detection.format, bytes)
if (!extraction.ok) throw new Error('extraction refused: ' + extraction.reason)
console.log('[2] title:', extraction.doc.title)
for (const section of extraction.doc.sections) {
  console.log('    section', section.order, JSON.stringify(section.headingPath))
}

// 3. Chunk plan: sections never split across chunks; provenance rides.
const plan = planKnowledgeChunks(extraction.doc)
console.log('[3] chunks:', plan.chunks.length, '(dropped sections:', plan.sectionsDropped, ')')

// 4. Ingest into a workspace store (here: a temp dir instead of <ws>/.vexel).
const dir = mkdtempSync(path.join(tmpdir(), 'vexel-knowledge-example-'))
try {
  const index = KnowledgeIndex.open({ dbPath: path.join(dir, 'knowledge.sqlite3') })
  const report = index.ingest('ops/deploy.md', detection.format, extraction.doc, bytes.length)
  console.log('[4] ingest changed:', report.changed, 'chunks:', report.chunks)

  // 5. Fused search: the semantic leg (M106 vectors) + the lexical leg.
  const hits = index.search('how do I roll back', { limit: 3 })
  console.log('[5] search hits:', hits.length)
  for (const hit of hits) {
    console.log(
      '    ' +
        JSON.stringify(hit.headingPath) +
        ' (semantic ' +
        hit.semantic.toFixed(3) +
        ' / lexical ' +
        hit.lexical.toFixed(3) +
        ')'
    )
  }

  // 6. Attach: the selected chunks ride the citation blocks (the composer
  // payload the daemon renders — here over the top hits).
  const attach = planKnowledgeAttach(
    hits.slice(0, 2).map((hit) => ({
      relPath: hit.relPath,
      headingPath: hit.headingPath,
      page: hit.page,
      text: hit.text,
    }))
  )
  if (!attach.ok) throw new Error('attach refused: ' + attach.refused)
  console.log('[6] attach citations:', attach.citations)
  for (const block of attach.blocks) {
    console.log('--- block ---')
    console.log(renderKnowledgeAttachBlock(block.citation, block.text))
  }
  index.close()
} finally {
  rmSync(dir, { recursive: true, force: true })
}
