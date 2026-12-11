/**
 * M175 (milestones/M175.md) — generate the documentation platform
 * artifacts from the live registries:
 *
 *   node scripts/generate-docs-site.ts            # docs/references/*.md,
 *                                                 # docs/cookbook.md, docs/site/
 *   node scripts/generate-docs-site.ts --archive 0.3.0
 *                                                 # snapshot the current pages as
 *                                                 # docs/site-archives/0.3.0.json
 *
 * The docs-match-code test (packages/testkit/test/docs-platform.test.ts)
 * compares the committed files against what the registries render, so any
 * registry change without a regeneration fails CI (ADR 0058).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildCoreSiteInput } from '../packages/testkit/src/docs-platform/compose.ts'
import {
  buildDocsSite,
  buildPageSpecs,
  cookbookToMarkdown,
  renderReferenceMarkdown,
} from '../packages/testkit/src/docs-platform/index.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const archiveIndex = argv.indexOf('--archive')
const archiveVersion = archiveIndex >= 0 ? argv[archiveIndex + 1] : undefined

const input = buildCoreSiteInput()
const REF_DIR = path.join(ROOT, 'docs', 'references')
fs.mkdirSync(REF_DIR, { recursive: true })
for (const reference of input.references) {
  const target = path.join(REF_DIR, `${reference.id}.md`)
  fs.writeFileSync(target, renderReferenceMarkdown(reference), 'utf8')
  console.log('wrote', path.relative(ROOT, target))
}

const cookbookTarget = path.join(ROOT, 'docs', 'cookbook.md')
fs.writeFileSync(cookbookTarget, cookbookToMarkdown(), 'utf8')
console.log('wrote', path.relative(ROOT, cookbookTarget))

if (archiveVersion) {
  const archiveDir = path.join(ROOT, 'docs', 'site-archives')
  fs.mkdirSync(archiveDir, { recursive: true })
  const pages = buildPageSpecs(input).map((page) => ({
    path: page.path,
    title: page.title,
    section: page.section,
    body: page.body,
  }))
  const target = path.join(archiveDir, `${archiveVersion}.json`)
  fs.writeFileSync(
    target,
    JSON.stringify({ version: archiveVersion, pages }, null, 2) + '\n',
    'utf8'
  )
  console.log('wrote', path.relative(ROOT, target))
}

const site = buildDocsSite(buildCoreSiteInput())
const siteDir = path.join(ROOT, 'docs', 'site')
for (const [file, content] of site) {
  const target = path.join(siteDir, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf8')
}
console.log(`wrote docs/site/ (${site.size} files)`)
