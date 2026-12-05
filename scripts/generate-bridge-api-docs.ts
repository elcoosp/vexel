/**
 * M14 (milestones/M14.md) — regenerate `docs/bridge-api.md` from the v2
 * route table ("the table is the single source for docs generation").
 *
 * Run after changing any route descriptor:
 *
 *   node scripts/generate-bridge-api-docs.ts
 *
 * The docs-match-code test (packages/bridge/test/v2-server.unit.test.ts)
 * fails when the committed doc drifts from the table.
 */
import fsSync from 'node:fs'
import path from 'node:path'
import { renderBridgeApiMarkdown } from '../packages/bridge/src/v2/docs.ts'

const outPath = path.join(process.cwd(), 'docs', 'bridge-api.md')
fsSync.writeFileSync(outPath, renderBridgeApiMarkdown(), 'utf8')
console.log('[bridge-api-docs] wrote ' + outPath)
