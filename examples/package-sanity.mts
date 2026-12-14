/**
 * M119 example — package sanity without a browser.
 *
 * Drives the pure engine the companion route and the warnings footer
 * share: the suggestion parsers across the four ecosystems (npm,
 * PyPI, crates, Go — install commands AND import forms with the
 * stdlib/relative filtering), the typosquat heuristics over the
 * popular-name seed vocabulary ("name similarity to popular
 * packages"), the registry port shapes — offline (zero I/O, the
 * "No registry calls without opt-in." half) and a mock network port
 * (the 404 = definitive nonexistent fact) — the license policy check,
 * the local-lockfile shortcut, and the evidence-bearing warnings
 * ("Warnings explain evidence.") with the safer alternatives.
 *
 * A real deployment reads the workspace lockfiles and contacts the
 * registries companion-side (TTL-cached, opt-in network); this example
 * runs the identical pure path offline with a mock port.
 *
 * Run: node examples/package-sanity.mts
 */
import {
  checkPackageSanity,
  licenseBlocked,
  parseSuggestedPackages,
  typosquatCandidates,
  type PackageRegistryInfo,
  type PackageRegistryPort,
} from '../packages/core/src/package-sanity.ts'

// 1. The parsers: install commands and imports across four ecosystems.
const ANSWER = [
  'Install deps: `npm install express lodashes` and `pnpm add -D @scope/tool@^2`.',
  'Python side: `pip install requests[security] fastapi1` — then `import numpy`.',
  'Rust: `cargo add serde clapp` and `use serde::Serialize;`',
  'Go: `go get github.com/pkg/errors` and `import "github.com/spf13/viper"`.',
  "Also `import { z } from 'zod'` (not './local-util.ts' — relative imports never count).",
].join('\n')
const suggestions = parseSuggestedPackages(ANSWER)
console.log('[parsed]', suggestions.length, 'suggestions (deduped, capped):')
for (const s of suggestions) console.log('  ', s.ecosystem.padEnd(7), s.name)

// 2. The typosquat heuristics over the popular-name seed vocabulary.
console.log('\n[typosquat]', 'name similarity to popular packages:')
for (const suspect of ['reqeusts', 'lodashes', 'fastap1', 'react']) {
  const eco = typosquatCandidates(suspect, 'npm').length > 0 ? 'npm' : 'pypi'
  console.log(
    '  ',
    suspect.padEnd(10),
    '(' + eco + ')',
    '→',
    JSON.stringify(typosquatCandidates(suspect, eco))
  )
}

// 3. The ports: offline (zero I/O) vs a mock network port.
const REGISTRY: Record<string, PackageRegistryInfo> = {
  'npm:express': {
    exists: true,
    ageDays: 5200,
    downloadsMonth: 30_000_000,
    maintainers: 46,
    license: 'MIT',
  },
  'npm:lodashes': { exists: false },
  'npm:legacy-left-pad': { exists: true, deprecated: true, license: 'MIT' },
  'pypi:requests': {
    exists: true,
    ageDays: 5200,
    downloadsMonth: 300_000_000,
    maintainers: 12,
    license: 'Apache-2.0',
  },
  'pypi:fastapi1': { exists: false },
}
const offlinePort: PackageRegistryPort = {
  async lookup() {
    return null
  },
}
const networkPort: PackageRegistryPort = {
  async lookup(name, ecosystem) {
    // The mock registry: a 404 rides back as the definitive nonexistent.
    return REGISTRY[ecosystem + ':' + name] ?? null
  },
}

// 4. The checks: offline mode flags shape typosquats + lockfile facts only.
const localNames = new Set(['zod'])
const offline = await checkPackageSanity(suggestions, offlinePort, { localNames })
console.log('\n[offline]', 'mode with ZERO registry calls — flagged:', offline.flagged)
for (const f of offline.findings.filter((f) => f.verdict !== 'ok' && f.verdict !== 'unknown')) {
  console.log(
    '  ',
    f.ecosystem.padEnd(7),
    f.name.padEnd(16),
    f.verdict.padEnd(10),
    '→',
    f.alternatives.join(', ') || '-'
  )
}

// 5. The network-backed check: existence, age, downloads, deprecation.
const networked = await checkPackageSanity(suggestions, networkPort, {})
console.log('\n[network]', 'flagged:', networked.flagged)
for (const f of networked.findings) {
  console.log(
    '  ',
    f.ecosystem.padEnd(7),
    f.name.padEnd(16),
    f.verdict.padEnd(10),
    '—',
    f.evidence[0] ?? ''
  )
}

// 6. The license policy check.
console.log(
  '\n[license]',
  'GPL-3.0 vs the workspace policy:',
  licenseBlocked('GPL-3.0', { mode: 'denylist', licenses: ['GPL-3.0', 'AGPL-3.0'] }),
  '| MIT:',
  licenseBlocked('MIT', { mode: 'denylist', licenses: ['GPL-3.0'] })
)
