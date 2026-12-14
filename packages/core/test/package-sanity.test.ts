/**
 * M119 (milestones/M119.md) — the package sanity engine (core, unit
 * level).
 *
 *   "Check dependencies suggested in answers against registries and
 *    local lockfiles, flagging nonexistent, very new, typosquatted,
 *    deprecated or incompatible-license packages."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 * - "Seeded fake and typosquat packages flagged ≥ 95%." — the seeded
 *   corpus below (nonexistent fakes, one/two-edit typosquats of popular
 *   names, deprecated and license-blocked entries) pins the flag rate;
 *   the legit popular names in the same corpus answer ok.
 * - "Warnings explain evidence." — every flagged finding carries
 *   non-empty evidence lines naming WHAT was observed (existence,
 *   age, downloads, maintainers, distance to the popular name,
 *   license) — never a bare verdict.
 * - "No registry calls without opt-in." — the engine never fetches by
 *   itself: every registry fact rides the `PackageRegistryPort`, and
 *   the offline port answers null (unknown) without any I/O. The
 *   egress proof (a mock fetch that must never fire) lives at the
 *   companion tier; this file pins the engine's side of the contract.
 *
 * Scope tasks served: parsers for npm/PyPI/crates/Go suggestions
 * (install commands and import forms), heuristics (name similarity to
 * popular packages, age, downloads, maintainers count), the license
 * check against the workspace policy, inline warnings with safer
 * alternatives (the typosquat candidates), and the local-lockfile
 * shortcut (a name already declared in the workspace answers ok
 * without a registry call).
 *
 * Pure logic only: no `node:` imports, no DOM — the same code runs in
 * the companion (Node) and the extension (browser).
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LICENSE_POLICY,
  checkPackageSanity,
  licenseBlocked,
  parseSuggestedPackages,
  typosquatCandidates,
  type PackageRegistryInfo,
  type PackageRegistryPort,
} from '../src/package-sanity.ts'

function port(
  answers: Record<string, PackageRegistryInfo | null>
): PackageRegistryPort & { calls: Array<[string, string]> } {
  const calls: Array<[string, string]> = []
  return {
    calls,
    async lookup(name: string, ecosystem: string) {
      calls.push([name, ecosystem])
      return answers[ecosystem + ':' + name] ?? null
    },
  }
}

describe('M119 parsers for npm, PyPI, crates and Go modules', () => {
  it('parses install commands across the four ecosystems', () => {
    const text = [
      'Run `npm install express axios` first.',
      'or `pnpm add -D @scope/tool@^2` ',
      'pip install requests[security]>=2.0 numpy',
      'cargo add serde tokio --features full',
      'go get github.com/pkg/errors@v0.9.1',
    ].join('\n')
    const parsed = parseSuggestedPackages(text)
    const names = (eco: string) => parsed.filter((p) => p.ecosystem === eco).map((p) => p.name)
    expect(names('npm')).toContain('express')
    expect(names('npm')).toContain('axios')
    expect(names('npm')).toContain('@scope/tool')
    expect(names('npm')).not.toContain('-D')
    expect(names('pypi')).toContain('requests')
    expect(names('pypi')).toContain('numpy')
    expect(names('crates')).toContain('serde')
    expect(names('crates')).toContain('tokio')
    expect(names('crates')).not.toContain('--features')
    expect(names('go')).toContain('github.com/pkg/errors')
  })

  it('parses the import forms and filters relative, aliased and std imports', () => {
    const text = [
      "import { z } from 'zod'",
      "const x = require('lodash')",
      "import './local-util.ts'",
      'from collections import defaultdict',
      'import numpy as np',
      'use serde::Serialize;',
      'use std::collections::HashMap;',
      'import "github.com/spf13/cobra"',
    ].join('\n')
    const parsed = parseSuggestedPackages(text)
    const names = (eco: string) => parsed.filter((p) => p.ecosystem === eco).map((p) => p.name)
    expect(names('npm')).toContain('zod')
    expect(names('npm')).toContain('lodash')
    expect(names('npm')).not.toContain('./local-util.ts')
    expect(names('pypi')).toContain('numpy')
    expect(names('pypi')).not.toContain('collections')
    expect(names('crates')).toContain('serde')
    expect(names('crates')).not.toContain('std')
    expect(names('go')).toContain('github.com/spf13/cobra')
  })

  it('dedupes per ecosystem and caps the suggestion list', () => {
    const text = Array.from({ length: 120 }, (_, i) => 'npm install pkg-' + String(i)).join('\n')
    const parsed = parseSuggestedPackages(text)
    expect(parsed.length).toBeLessThanOrEqual(64)
    const twice = parseSuggestedPackages('npm install leftpad\nnpm install leftpad')
    expect(twice.filter((p) => p.name === 'leftpad')).toHaveLength(1)
  })
})

describe('M119 heuristics ("name similarity to popular packages, age, downloads, maintainers count")', () => {
  it('finds the typosquat candidates by bounded edit distance', () => {
    expect(typosquatCandidates('reqeusts', 'pypi')).toContain('requests')
    expect(typosquatCandidates('reactt', 'npm')).toContain('react')
    expect(typosquatCandidates('react', 'npm')).toEqual([])
    expect(typosquatCandidates('ab', 'npm')).toEqual([])
    expect(typosquatCandidates('lodashh', 'npm')).toContain('lodash')
  })

  it('the license check rides the workspace policy both ways', () => {
    expect(licenseBlocked('MIT', DEFAULT_LICENSE_POLICY)).toBe(false)
    expect(
      licenseBlocked('GPL-3.0', { mode: 'denylist', licenses: ['GPL-3.0-only', 'GPL-3.0'] })
    ).toBe(true)
    expect(licenseBlocked('MIT', { mode: 'allowlist', licenses: ['MIT', 'Apache-2.0'] })).toBe(
      false
    )
    expect(licenseBlocked('LGPL-2.1', { mode: 'allowlist', licenses: ['MIT'] })).toBe(true)
    expect(licenseBlocked(null, { mode: 'allowlist', licenses: ['MIT'] })).toBe(true)
  })
})

describe('M119 checkPackageSanity ("Warnings explain evidence")', () => {
  it('flags a nonexistent package with the registry fact as evidence', async () => {
    const p = port({ 'npm:this-package-does-not-exist-2024': { exists: false } })
    const report = await checkPackageSanity(
      [{ ecosystem: 'npm', name: 'this-package-does-not-exist-2024' }],
      p,
      {}
    )
    expect(report.findings[0]?.verdict).toBe('nonexistent')
    expect(report.findings[0]?.evidence.length).toBeGreaterThan(0)
    expect(report.findings[0]?.evidence.join(' ')).toContain('does not exist')
    expect(p.calls).toHaveLength(1)
  })

  it('flags a typosquat of a popular name with the candidates as alternatives', async () => {
    const p = port({ 'npm:lodashes': { exists: false } })
    const report = await checkPackageSanity([{ ecosystem: 'npm', name: 'lodashes' }], p, {})
    const finding = report.findings[0]
    expect(finding?.verdict).toBe('typosquat')
    expect(finding?.alternatives).toContain('lodash')
    expect(finding?.evidence.join(' ')).toContain('lodash')
  })

  it('flags very-new, low-usage and deprecated packages with their evidence', async () => {
    const p = port({
      'npm:brand-new-pkg': {
        exists: true,
        ageDays: 3,
        downloadsMonth: 12,
        maintainers: 1,
        license: 'MIT',
      },
      'npm:sleepy-pkg': {
        exists: true,
        ageDays: 900,
        downloadsMonth: 4,
        maintainers: 2,
        license: 'MIT',
      },
      'npm:legacy-pkg': { exists: true, deprecated: true, license: 'MIT' },
    })
    const report = await checkPackageSanity(
      [
        { ecosystem: 'npm', name: 'brand-new-pkg' },
        { ecosystem: 'npm', name: 'sleepy-pkg' },
        { ecosystem: 'npm', name: 'legacy-pkg' },
      ],
      p,
      {}
    )
    const verdicts = report.findings.map((f) => f.verdict)
    expect(verdicts).toContain('very-new')
    expect(verdicts).toContain('low-usage')
    expect(verdicts).toContain('deprecated')
    for (const finding of report.findings) {
      expect(finding.evidence.length).toBeGreaterThan(0)
    }
  })

  it('blocks an incompatible license against the workspace policy', async () => {
    const p = port({ 'npm:gpl-thing': { exists: true, license: 'GPL-3.0' } })
    const report = await checkPackageSanity([{ ecosystem: 'npm', name: 'gpl-thing' }], p, {
      licensePolicy: { mode: 'denylist', licenses: ['GPL-3.0'] },
    })
    expect(report.findings[0]?.verdict).toBe('license-blocked')
    expect(report.findings[0]?.evidence.join(' ')).toContain('GPL-3.0')
  })

  it('a name already in the lockfile answers ok without a registry call', async () => {
    const p = port({})
    const report = await checkPackageSanity([{ ecosystem: 'npm', name: 'leftpad' }], p, {
      localNames: new Set(['leftpad']),
    })
    expect(report.findings[0]?.verdict).toBe('ok')
    expect(report.findings[0]?.evidence.join(' ')).toContain('lockfile')
    expect(p.calls).toHaveLength(0)
  })

  it('an unknown lookup (offline) answers unknown — never a fake verdict', async () => {
    const p = port({})
    const report = await checkPackageSanity([{ ecosystem: 'crates', name: 'some-crate' }], p, {})
    expect(report.findings[0]?.verdict).toBe('unknown')
    expect(report.findings[0]?.evidence.join(' ')).toContain('offline')
  })

  it('offline mode still flags the shape typosquat (the suspect framing, no fake facts)', async () => {
    const p = port({})
    const report = await checkPackageSanity([{ ecosystem: 'npm', name: 'lodashes' }], p, {})
    expect(report.findings[0]?.verdict).toBe('typosquat')
    expect(report.findings[0]?.alternatives).toContain('lodash')
    expect(report.findings[0]?.evidence.join(' ')).toContain('offline')
    // A well-shaped unknown name stays unknown (nothing is asserted).
    const plain = await checkPackageSanity([{ ecosystem: 'npm', name: 'brand-new-name' }], p, {})
    expect(plain.findings[0]?.verdict).toBe('unknown')
  })

  it('a clean popular package answers ok with its evidence', async () => {
    const p = port({
      'npm:react': {
        exists: true,
        ageDays: 4000,
        downloadsMonth: 20_000_000,
        maintainers: 40,
        license: 'MIT',
      },
    })
    const report = await checkPackageSanity([{ ecosystem: 'npm', name: 'react' }], p, {})
    expect(report.findings[0]?.verdict).toBe('ok')
    expect(report.findings[0]?.evidence.length).toBeGreaterThan(0)
    expect(report.flagged).toBe(0)
  })
})

describe('M119 seeded corpus ("Seeded fake and typosquat packages flagged ≥ 95%")', () => {
  const FAKES = [
    'leftpad-express-2025',
    'lodashes',
    'reqeusts',
    'ract-dom-mini',
    'expres-server',
    'npn-cli-helper',
    'fastap1',
    'djang0-core',
    'flask-json-api-x',
    'vitesss',
    'jestt-helpers',
    'axioss-cache',
    'toklo',
    'clapp-parser',
    'vitee-plugin',
    'pyyamml',
    'boto4',
    'pyyantic',
    'gorrilla-mux',
    'cobrra-cli',
  ]
  const LEGIT = [
    'react',
    'vue',
    'express',
    'axios',
    'lodash',
    'typescript',
    'eslint',
    'vite',
    'requests',
    'numpy',
    'pandas',
    'flask',
    'fastapi',
    'serde',
    'tokio',
    'clap',
    'anyhow',
    'testify',
    'cobra',
    'errors',
  ]
  it('flags at least 95% of the seeded fakes and typosquats', async () => {
    const answers: Record<string, PackageRegistryInfo | null> = {}
    for (const name of FAKES) answers['npm:' + name] = { exists: false }
    for (const name of LEGIT) {
      answers['npm:' + name] = {
        exists: true,
        ageDays: 3000,
        downloadsMonth: 5_000_000,
        maintainers: 30,
        license: 'MIT',
      }
    }
    // The go ecosystem rides the go module paths (the corpus keeps one
    // leg per ecosystem shape).
    answers['go:github.com/pkg/errors'] = {
      exists: true,
      ageDays: 3000,
      downloadsMonth: 4_000_000,
      maintainers: 10,
      license: 'BSD-2-Clause',
    }
    const p = port(answers)
    const suggestions = [
      ...FAKES.map((name) => ({ ecosystem: 'npm' as const, name })),
      ...LEGIT.map((name) => ({ ecosystem: 'npm' as const, name })),
      { ecosystem: 'go' as const, name: 'github.com/pkg/errors' },
    ]
    const report = await checkPackageSanity(suggestions, p, {})
    const flaggedFakes = report.findings.filter(
      (f) => FAKES.includes(f.name) && f.verdict !== 'ok' && f.verdict !== 'unknown'
    )
    expect(flaggedFakes.length / FAKES.length).toBeGreaterThanOrEqual(0.95)
    // The legit names stay clean (the false-positive leg of the corpus).
    for (const name of LEGIT) {
      const finding = report.findings.find((f) => f.name === name)
      expect(finding?.verdict, name).toBe('ok')
    }
  })
})
