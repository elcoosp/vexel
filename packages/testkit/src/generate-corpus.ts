/**
 * M8 — corpus generator CLI (`node packages/testkit/src/generate-corpus.ts`).
 *
 * Writes the deterministic fixture corpus into packages/testkit/fixtures:
 * every `<scenario>.html` plus its `<scenario>.sidecar.json`. Running it
 * twice produces byte-identical output (determinism acceptance criterion);
 * the generator refuses to silently delete fixtures it no longer knows —
 * removal is a manual, reviewed act (the corpus is an audited artifact).
 */
import fs from 'node:fs'
import path from 'node:path'
import { buildAllFixtures } from './corpus.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '..', 'fixtures')

function main(): void {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true })
  const built = buildAllFixtures()
  const known = new Set<string>()
  for (const fixture of built) {
    known.add(fixture.fixtureName)
    known.add(fixture.sidecarName)
    fs.writeFileSync(path.join(FIXTURES_DIR, fixture.fixtureName), fixture.fixtureHtml, 'utf8')
    fs.writeFileSync(path.join(FIXTURES_DIR, fixture.sidecarName), fixture.sidecarJson, 'utf8')
  }
  const leftovers = fs
    .readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith('.html') || f.endsWith('.json'))
    .filter((f) => !known.has(f))
  console.log('Wrote ' + built.length + ' fixture pairs to ' + FIXTURES_DIR)
  if (leftovers.length > 0) {
    console.log('NOTE: stale corpus files not regenerated (review before removing):')
    for (const f of leftovers) console.log('  - ' + f)
  }
}

main()
