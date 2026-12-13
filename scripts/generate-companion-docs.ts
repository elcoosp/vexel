/**
 * M103 — regenerate the companion docs from the engines.
 *
 *   node scripts/generate-companion-docs.ts
 *
 * Writes docs/companion/troubleshooting.md (+ the localized top-locale
 * variants), docs/companion/install-os.md and
 * docs/companion/security-model.md from the real modules. The unit tests
 * pin the committed bytes against the same renderers (docs-match-code),
 * so a stale file fails CI instead of lying to users.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  COMPANION_DOC_TOP_LOCALES,
  renderTroubleshootingMarkdown,
} from '../packages/companion/src/troubleshooting.ts'
import { renderOsInstallDocs } from '../packages/companion/src/install/os-docs.ts'
import { renderSecurityModelMarkdown } from '../packages/companion/src/security-doc.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.resolve(here, '..', 'docs', 'companion')
fs.mkdirSync(outDir, { recursive: true })

const files: Array<{ name: string; body: string }> = []
for (const locale of COMPANION_DOC_TOP_LOCALES) {
  const name = locale === 'en' ? 'troubleshooting.md' : `troubleshooting-${locale}.md`
  files.push({ name, body: renderTroubleshootingMarkdown(locale) })
}
files.push({ name: 'install-os.md', body: renderOsInstallDocs() })
files.push({ name: 'security-model.md', body: renderSecurityModelMarkdown() })

for (const file of files) {
  fs.writeFileSync(path.join(outDir, file.name), file.body)
  console.log('wrote docs/companion/' + file.name)
}
