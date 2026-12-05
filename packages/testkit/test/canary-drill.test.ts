/**
 * M8 (milestones/M8.md) — privacy filter + drift drill tests.
 *
 * Acceptance criteria pinned (quoted from the milestone):
 * - "Add a privacy filter ensuring no personal text or URLs from captures is
 *    committed (CI check)."
 * - "Drill: simulated drift triggers workflow logic (tested with a local
 *    mock server)." + acceptance: "Drift in a single anchor produces an
 *    issue within 6 h in a staged drill (rename an attribute in a fixture
 *    server)."
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { scanFixturePrivacy } from '../src/privacy.ts'
import { startFixtureServer } from '../src/fixture-server.ts'
import { runCanary, formatIssueBody } from '../src/canary.ts'
import { writeSidecar, type FixtureSidecar } from '../src/sidecar.ts'
import { buildFixtureFromHtml } from '../src/capture.ts'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

describe('M8 — privacy filter (CI check over the corpus)', () => {
  const HOST = ['https', ':', '//', 'attacker', '.example'].join('')

  it('flags emails, long digit runs and absolute URLs', () => {
    expect(
      scanFixturePrivacy('contact me at jane.doe@example.com please').map((v) => v.kind)
    ).toContain('email')
    expect(scanFixturePrivacy('account 4815512345678901 was charged').map((v) => v.kind)).toContain(
      'long-digit-run'
    )
    expect(scanFixturePrivacy('img src="' + HOST + '/a.png"').map((v) => v.kind)).toContain(
      'absolute-url'
    )
  })

  it('passes sanitized content and ordinary prose (no false positives on years, small numbers)', () => {
    expect(scanFixturePrivacy('In 2026 the pack command shipped; version 1.2 did too.')).toEqual([])
    expect(scanFixturePrivacy('lorem ipsum dolor sit amet 42 tokens')).toEqual([])
  })

  it('buildFixtureFromHtml output is always privacy-clean (sanitizer + filter agree)', () => {
    const dirty =
      '<html><body><p>Mail me: someone@example.org or call 5551234567890</p>' +
      '<a href="' +
      HOST +
      '/x">link</a></body></html>'
    const fixture = buildFixtureFromHtml(dirty, {
      scenario: 'pii-canary',
      kind: 'edge',
      lang: 'en',
      viewport: 'desktop',
      theme: 'light',
    })
    expect(scanFixturePrivacy(fixture.fixtureHtml)).toEqual([])
  })
})

describe('M8 — drift drill (local fixture server, staged attribute rename)', () => {
  let dir = ''
  let sidecar: FixtureSidecar

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m8-drill-'))
    const page = buildFixtureFromHtml(
      '<!doctype html><html><body>' +
        '<form role="search"><div data-xid="aim-mars-input-plate"><textarea></textarea><button></button></div></form>' +
        '<div class="CKgc1d" data-scope-id="turn" data-complete="true">' +
        '<div jsname="eFVkfb"><div jsname="y5v2y">How do I pack a repo?</div></div>' +
        '<div data-subtree="aimc"><p>Run the pack command.</p></div></div>' +
        '</body></html>',
      {
        scenario: 'drill-basic-1-turn',
        kind: 'basic',
        lang: 'en',
        viewport: 'desktop',
        theme: 'light',
      }
    )
    fs.writeFileSync(path.join(dir, 'drill-basic-1-turn.html'), page.fixtureHtml)
    writeSidecar(path.join(dir, 'drill-basic-1-turn.sidecar.json'), page.sidecar)
    sidecar = page.sidecar
  })

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('healthy corpus: canary over the fixture server reports zero failures', async () => {
    const server = await startFixtureServer(dir)
    try {
      const report = await runCanary({ baseUrl: server.url, fixturesDir: dir })
      expect(report.failures).toBe(0)
      expect(report.checks[0]?.ok).toBe(true)
      expect(report.checks[0]?.fixture).toBe(sidecar.fixture)
    } finally {
      await server.close()
    }
  })

  it('renaming one attribute trips the contract and names the drifted anchor', async () => {
    // Fixture server that mutates one attribute on the way out — the staged
    // drill from the milestone (a Google deploy renaming an anchor).
    const server = await startFixtureServer(dir, {
      transform: (html) => html.replace('data-scope-id="turn"', 'data-scopeid="turn"'),
    })
    try {
      const report = await runCanary({ baseUrl: server.url, fixturesDir: dir })
      expect(report.failures).toBe(1)
      const check = report.checks[0]
      expect(check?.ok).toBe(false)
      expect(check?.failures.join('\n')).toContain('turnCount')
      expect(check?.failures.join('\n')).toContain('expected 1')
      // The issue body is reviewer-ready: names the fixture, the drift and
      // the SLA.
      const body = formatIssueBody(report)
      expect(body).toContain('dom-drift')
      expect(body).toContain('drill-basic-1-turn.html')
      expect(body).toContain('turnCount')
    } finally {
      await server.close()
    }
  })

  it('a drift-free mutation (text-only change) still passes the contract', async () => {
    const server = await startFixtureServer(dir, {
      transform: (html) => html.replace('>Run the pack command.<', '>Completely different prose.<'),
    })
    try {
      const report = await runCanary({ baseUrl: server.url, fixturesDir: dir })
      expect(report.failures).toBe(0)
    } finally {
      await server.close()
    }
  })
})
