/**
 * M29 (milestones/M29.md) — regenerate the generated artifacts from the
 * palette: packages/ui/tokens.css and docs/design-tokens.md.
 *
 * Run: node scripts/generate-tokens.ts   (tests pin the committed bytes)
 */
import fs from 'node:fs'
import path from 'node:path'
import { generateTokensCss, generateTokensDoc } from '../packages/ui/src/tokens-gen.ts'

const root = process.cwd()
const cssPath = path.join(root, 'packages/ui/tokens.css')
const docPath = path.join(root, 'docs/design-tokens.md')

fs.writeFileSync(cssPath, generateTokensCss())
fs.writeFileSync(docPath, generateTokensDoc())
console.log('✓ generated packages/ui/tokens.css and docs/design-tokens.md from the palette')
