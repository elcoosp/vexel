/**
 * M8 (milestones/M8.md) — the fixture contract suite.
 *
 * Acceptance criteria pinned (quoted from the milestone):
 * - "≥ 40 fixtures with sidecar contracts all green."
 * - "Fixture contract tests: for every fixture, assert turns/code-cards
 *    counts equal an expected sidecar JSON."
 * - Matrix coverage: "1-turn, 30-turn, streaming mid-way, truncated code,
 *    heredoc, SQL, tables, citations, error states, dark theme, 6 UI
 *    languages (en/fr/de/es/ja/ko), mobile viewport."
 *
 * Every check runs the REAL google-ai-mode adapter over the fixture DOM
 * (linkedom) — the corpus is what the canary (M8) and the conformance work
 * (M155+) inherit.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSidecar } from '../../../testkit/src/sidecar.ts'
import { checkFixture } from '../../../testkit/src/canary.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../../testkit/fixtures')

function listFixtures(): string[] {
  return fs
    .readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith('.html'))
    .sort()
}

describe('M8 — fixture corpus shape', () => {
  const fixtures = listFixtures()

  it('commits at least 40 fixtures with a sidecar each', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(40)
    for (const name of fixtures) {
      const sidecarPath = path.join(FIXTURES_DIR, name.replace(/\.html$/, '.sidecar.json'))
      expect(fs.existsSync(sidecarPath), 'missing sidecar for ' + name).toBe(true)
    }
  })

  it('covers the milestone matrix (kinds, locales, viewport, theme)', () => {
    const sidecars = fixtures.map((name) =>
      readSidecar(path.join(FIXTURES_DIR, name.replace(/\.html$/, '.sidecar.json')))
    )
    const kinds = new Set(sidecars.map((s) => s.kind))
    for (const kind of [
      'basic',
      'long',
      'streaming',
      'code',
      'composer',
      'theme',
      'viewport',
      'locale',
      'edge',
    ]) {
      expect(kinds.has(kind), 'matrix missing kind ' + kind).toBe(true)
    }
    const langs = new Set(sidecars.map((s) => s.lang))
    for (const lang of ['en', 'fr', 'de', 'es', 'ja', 'ko']) {
      expect(langs.has(lang), 'matrix missing locale ' + lang).toBe(true)
    }
    expect(sidecars.some((s) => s.viewport === 'mobile')).toBe(true)
    expect(sidecars.some((s) => s.theme === 'dark')).toBe(true)
    // Scenario names must be unique (stable keys).
    const scenarios = sidecars.map((s) => s.scenario)
    expect(new Set(scenarios).size).toBe(scenarios.length)
  })
})

describe('M8 — per-fixture adapter contracts (adapter vs sidecar)', () => {
  const fixtures = listFixtures()

  for (const name of fixtures) {
    it('contract: ' + name, () => {
      const html = fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8')
      // The same check the canary runs — one comparison, one source of truth.
      const check = checkFixture(name, html, FIXTURES_DIR)
      expect(check.failures, name + ': ' + check.failures.join('; ')).toEqual([])
      expect(check.ok).toBe(true)
    })
  }

  it('every fixture is privacy-clean (corpus-wide sweep)', () => {
    for (const name of fixtures) {
      const html = fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8')
      const check = checkFixture(name, html, FIXTURES_DIR)
      expect(check.privacy, name).toEqual([])
    }
  })

  it('streaming fixtures carry unfinalized turns (matrix sanity)', () => {
    const streaming = fixtures.filter((f) => f.startsWith('streaming') || f.includes('streaming'))
    expect(streaming.length).toBeGreaterThanOrEqual(5)
    for (const name of streaming) {
      const sidecar = readSidecar(path.join(FIXTURES_DIR, name.replace(/\.html$/, '.sidecar.json')))
      expect(sidecar.expected.streamingTurnCount, name).toBeGreaterThan(0)
    }
  })

  it('the long thread keeps 30 turns and 10 code cards (the M59-scale fixture)', () => {
    const sidecar = readSidecar(path.join(FIXTURES_DIR, 'long-30-turn.sidecar.json'))
    expect(sidecar.expected.turnCount).toBe(30)
    expect(sidecar.expected.codeCardCount).toBe(10)
  })
})
