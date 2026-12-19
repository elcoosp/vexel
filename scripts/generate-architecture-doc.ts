/**
 * M12 (milestones/M12.md) — generate `docs/architecture.md`, the first
 * public architecture overview with diagrams of core/protocol/adapter/hub.
 * The docs-match test (packages/testkit/test/release-cut.test.ts) compares
 * the committed file against `buildArchitectureDoc()`; run this script
 * after any structural change:
 *
 *   node scripts/generate-architecture-doc.ts
 */
import { writeFileSync } from 'node:fs'
import { buildArchitectureDoc } from '../packages/testkit/src/release-cut/architecture-doc.ts'

const target = new URL('../docs/architecture.md', import.meta.url)
writeFileSync(target, buildArchitectureDoc(), 'utf8')
console.log('wrote', target.pathname)
