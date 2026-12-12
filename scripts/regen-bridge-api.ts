// One-off: regenerate docs/bridge-api.md from the live route table
// (docs-match-code contract — the committed file must equal a fresh render).
import fs from 'node:fs'
import path from 'node:path'
import { renderBridgeApiMarkdown } from '../packages/bridge/src/v2/docs.ts'

const out = renderBridgeApiMarkdown()
const target = path.join(import.meta.dirname, '..', 'docs', 'bridge-api.md')
fs.writeFileSync(target, out)
console.log('regenerated', target, out.length, 'bytes')
