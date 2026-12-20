/**
 * M162 generator — the compatibility-guarantee and API-stability docs
 * (`pnpm docs:compat`).
 *
 * Renders docs/compatibility-v3.md and docs/api-stability.md from the
 * LIVE versioning constants (packages/testkit/src/compat-doc.ts) and
 * writes them. The platform gate byte-compares the committed files
 * against a fresh render, so a version bump without its migration row —
 * or a hand edit — fails the gate.
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildApiStabilityDoc, buildCompatibilityDoc } from '../packages/testkit/src/compat-doc.ts'

const ROOT = path.resolve(import.meta.dirname, '..')

const compatDoc = path.join(ROOT, 'docs', 'compatibility-v3.md')
writeFileSync(compatDoc, buildCompatibilityDoc())
console.log('wrote', path.relative(ROOT, compatDoc))

const stabilityDoc = path.join(ROOT, 'docs', 'api-stability.md')
writeFileSync(stabilityDoc, buildApiStabilityDoc())
console.log('wrote', path.relative(ROOT, stabilityDoc))
