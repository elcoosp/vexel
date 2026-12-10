/**
 * M8 — the canary engine: fixture contracts + drift report + issue body.
 *
 *   "Scheduled GitHub Action (every 6 h) runs the adapter against live
 *    google.com … when `health()` drops or any fixture contract fails it
 *    files/updates a single issue with the anchor diff and screenshots."
 *   "Fixture contract tests: for every fixture, assert turns/code-cards
 *    counts equal an expected sidecar JSON."
 *
 * Every check runs the REAL site adapter over the fixture HTML (committed
 * corpus, or a live capture served by the fixture server) and compares
 * against the sidecar. M156/M157: the sidecar's `adapter` field dispatches
 * the factory — a sidecar without the field is a google-ai-mode fixture
 * (every pre-M156 corpus entry), so the existing corpus is untouched.
 * The report is the workflow's payload: it names each drifted fixture, the
 * expected-vs-actual diff and the adapter anchor report.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { measureCodeProvenance } from '../../extension/src/adapters/response-model.ts'
import { createGoogleAiModeAdapter } from '../../extension/src/adapters/google-ai-mode/index.ts'
import { createGeminiAdapter } from '../../extension/src/adapters/gemini/index.ts'
import { createChatGptAdapter } from '../../extension/src/adapters/chatgpt/index.ts'
import { createClaudeAdapter } from '../../extension/src/adapters/claude/index.ts'
import { createPerplexityAdapter } from '../../extension/src/adapters/perplexity/index.ts'
import { createCopilotAdapter } from '../../extension/src/adapters/copilot/index.ts'
import { createMistralAdapter } from '../../extension/src/adapters/mistral/index.ts'
import { createDeepseekAdapter } from '../../extension/src/adapters/deepseek/index.ts'
import { createGrokAdapter } from '../../extension/src/adapters/grok/index.ts'
import type { SiteAdapter } from '../../extension/src/adapters/types.ts'
import { readSidecar, type SidecarAdapterId } from './sidecar.ts'
import { scanFixturePrivacy, type PrivacyViolation } from './privacy.ts'

/**
 * M156/M157/M158/M159 — the adapter registry for the corpus sweep: one
 * factory per bootstrapped adapter, keyed by the sidecar's `adapter`
 * field (a sidecar without the field is a google-ai-mode fixture — the
 * whole pre-M156 corpus).
 */
function adapterFor(sidecarAdapter: SidecarAdapterId | undefined): (doc: Document) => SiteAdapter {
  if (sidecarAdapter === 'gemini') return (doc) => createGeminiAdapter({ doc })
  if (sidecarAdapter === 'chatgpt') return (doc) => createChatGptAdapter({ doc })
  if (sidecarAdapter === 'claude') return (doc) => createClaudeAdapter({ doc })
  if (sidecarAdapter === 'perplexity') return (doc) => createPerplexityAdapter({ doc })
  if (sidecarAdapter === 'copilot') return (doc) => createCopilotAdapter({ doc })
  if (sidecarAdapter === 'mistral') return (doc) => createMistralAdapter({ doc })
  if (sidecarAdapter === 'deepseek') return (doc) => createDeepseekAdapter({ doc })
  if (sidecarAdapter === 'grok') return (doc) => createGrokAdapter({ doc })
  return (doc) => createGoogleAiModeAdapter({ doc })
}

export interface CanaryCheck {
  fixture: string
  scenario: string
  ok: boolean
  failures: string[]
  healthScore: number
  missingAnchors: string[]
  privacy: PrivacyViolation[]
  /**
   * M49 (milestones/M49.md) — "`authoritative` coverage reported by the
   * canary": how many of the fixture's code blocks are backed by the
   * page's data-layer payload vs rebuilt from DOM text. Zero code blocks
   * is a healthy zero (no cards in the fixture), not a failure.
   */
  payloadCoverage: {
    codeBlocks: number
    authoritative: number
    reconstructed: number
    authoritativeRatio: number
  }
}

export interface DriftReport {
  ranAt: string
  source: string
  fixtureCount: number
  failures: number
  checks: CanaryCheck[]
}

export interface CanaryOptions {
  /** Serve fixtures over HTTP (drill / live capture pipeline). */
  baseUrl?: string
  /** Read fixtures from disk (CI contract sweep). */
  fixturesDir?: string
  fetchImpl?: typeof fetch
  now?: () => string
}

function listFixtures(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.html'))
    .sort()
}

async function fetchFixture(name: string, opts: CanaryOptions): Promise<string> {
  const url = (opts.baseUrl ?? '').replace(/\/$/, '') + '/' + name
  const doFetch = opts.fetchImpl ?? fetch
  const res = await doFetch(url)
  if (!res.ok) throw new Error('fixture fetch failed: ' + name + ' → ' + res.status)
  return res.text()
}

/** Run one fixture through the adapter and diff against its sidecar. */
export function checkFixture(name: string, html: string, dir: string): CanaryCheck {
  const failures: string[] = []
  const sidecar = readSidecar(path.join(dir, name.replace(/\.html$/, '.sidecar.json')))
  const privacy = scanFixturePrivacy(html)
  if (privacy.length > 0) {
    failures.push('privacy violations in fixture: ' + privacy.map((v) => v.kind).join(', '))
  }
  const { document } = parseHTML(html)
  if (!document) {
    return {
      fixture: name,
      scenario: sidecar.scenario,
      ok: false,
      failures: [...failures, 'fixture does not parse'],
      healthScore: 0,
      missingAnchors: [],
      privacy,
      payloadCoverage: { codeBlocks: 0, authoritative: 0, reconstructed: 0, authoritativeRatio: 0 },
    }
  }
  const adapter = adapterFor(sidecar.adapter)(document)
  let healthScore = 0
  let missingAnchors: string[] = []
  let payloadCoverage: CanaryCheck['payloadCoverage']
  try {
    const detected = adapter.detect()
    const turns = adapter.turns()
    const cards = adapter.codeCards()
    const health = adapter.health()
    healthScore = health.score
    missingAnchors = health.anchors.filter((a) => !a.resolved).map((a) => a.anchor)
    const actual = {
      turnCount: turns.length,
      codeCardCount: cards.length,
      completeTurnCount: turns.filter((t) => t.complete).length,
      streamingTurnCount: turns.filter((t) => !t.complete).length,
      codeLangs: cards
        .map((c) => c.lang ?? '')
        .filter((l) => l !== '')
        .sort(),
      detectAiMode: detected,
      minHealthScore: health.score,
    }
    const exp = sidecar.expected
    if (actual.turnCount !== exp.turnCount) {
      failures.push('turnCount: expected ' + exp.turnCount + ', got ' + actual.turnCount)
    }
    if (actual.codeCardCount !== exp.codeCardCount) {
      failures.push(
        'codeCardCount: expected ' + exp.codeCardCount + ', got ' + actual.codeCardCount
      )
    }
    if (actual.completeTurnCount !== exp.completeTurnCount) {
      failures.push(
        'completeTurnCount: expected ' + exp.completeTurnCount + ', got ' + actual.completeTurnCount
      )
    }
    if (actual.streamingTurnCount !== exp.streamingTurnCount) {
      failures.push(
        'streamingTurnCount: expected ' +
          exp.streamingTurnCount +
          ', got ' +
          actual.streamingTurnCount
      )
    }
    if (actual.codeLangs.join(',') !== exp.codeLangs.join(',')) {
      failures.push(
        'codeLangs: expected [' +
          exp.codeLangs.join(',') +
          '], got [' +
          actual.codeLangs.join(',') +
          ']'
      )
    }
    if (actual.detectAiMode !== exp.detectAiMode) {
      failures.push(
        'detectAiMode: expected ' +
          String(exp.detectAiMode) +
          ', got ' +
          String(actual.detectAiMode)
      )
    }
    if (health.score < exp.minHealthScore) {
      failures.push(
        'health score ' +
          health.score.toFixed(2) +
          ' dropped below sidecar floor ' +
          exp.minHealthScore.toFixed(2)
      )
    }
    // M9 — per-turn state contract: when the sidecar declares turnStates,
    // the adapter's state machine is evaluated over the quiesced frame (a
    // capture is not mutating) and compared turn by turn, oldest first.
    if (exp.turnStates) {
      const gotStates = turns.map((t) => adapter.turnState(t))
      const expected = exp.turnStates.join(',')
      const got = gotStates.join(',')
      if (expected !== got) {
        failures.push('turnStates: expected [' + expected + '], got [' + got + ']')
      }
    }
  } finally {
    // M49 — the `authoritative` coverage report: the code-card provenance
    // stats over the same quiesced frame (the cheap card-local path — no
    // full model walk) ride the check payload, so the six-hour canary
    // tracks how often the page's data layer (the TgQPHd carrier) backs
    // the code blocks. A build failure is itself a drift signal —
    // recorded, never fatal here (the fixture contracts above own the
    // pass/fail verdict).
    payloadCoverage = buildPayloadCoverageQuietly(adapter)
    adapter.dispose()
  }
  return {
    fixture: name,
    scenario: sidecar.scenario,
    ok: failures.length === 0,
    failures,
    healthScore,
    missingAnchors,
    privacy,
    payloadCoverage,
  }
}

/** M49 — best-effort payload coverage for the report; never throws. */
function buildPayloadCoverageQuietly(adapter: SiteAdapter): {
  codeBlocks: number
  authoritative: number
  reconstructed: number
  authoritativeRatio: number
} {
  try {
    return measureCodeProvenance(adapter.codeCards())
  } catch {
    return { codeBlocks: 0, authoritative: 0, reconstructed: 0, authoritativeRatio: 0 }
  }
}

/** Run the whole corpus; returns the drift report (failures = count). */
export async function runCanary(opts: CanaryOptions): Promise<DriftReport> {
  // `fixturesDir` names the corpus (sidecar list lives there); when
  // `baseUrl` is set the bodies are fetched over HTTP instead of read from
  // disk — the drill / staged-drift mode.
  const dir = opts.fixturesDir ?? path.resolve(import.meta.dirname, '..', 'fixtures')
  const names = listFixtures(dir)
  const checks: CanaryCheck[] = []
  for (const name of names) {
    const html = opts.baseUrl
      ? await fetchFixture(name, opts)
      : fs.readFileSync(path.join(dir, name), 'utf8')
    checks.push(checkFixture(name, html, dir))
  }
  const ranAt = (opts.now ?? (() => new Date().toISOString()))()
  return {
    ranAt,
    source: opts.baseUrl ?? dir,
    fixtureCount: checks.length,
    failures: checks.filter((c) => !c.ok).length,
    checks,
  }
}

/** Render the GitHub issue body for a report (single issue, updated in place). */
export function formatIssueBody(report: DriftReport): string {
  const lines: string[] = []
  lines.push('## DOM drift canary report')
  lines.push('')
  lines.push('- Ran at: `' + report.ranAt + '`')
  lines.push('- Source: `' + report.source + '`')
  lines.push('- Fixtures checked: ' + report.fixtureCount)
  lines.push('- Failures: **' + report.failures + '**')
  lines.push('')
  lines.push('The AI-Mode anchors drifted: the adapter no longer resolves a fixture')
  lines.push('the way its sidecar documents. SLA: triage within **6 h**, hotfix within')
  lines.push('**24 h** (see docs/runbooks/dom-drift.md).')
  lines.push('')
  const drifted = report.checks.filter((c) => !c.ok)
  if (drifted.length === 0) {
    lines.push('All fixture contracts passed. (This issue should have been closed.)')
  } else {
    lines.push('| fixture | anchor | failure |')
    lines.push('|---|---|---|')
    for (const check of drifted) {
      const anchors =
        check.missingAnchors.length > 0
          ? check.missingAnchors.join(', ')
          : '(resolved but counts drifted)'
      for (const failure of check.failures) {
        lines.push('| ' + check.fixture + ' | ' + anchors + ' | ' + failure + ' |')
      }
    }
  }
  lines.push('')
  lines.push('<details><summary>full anchor report of the first drifted fixture</summary>')
  lines.push('')
  const first = drifted[0]
  if (first) {
    lines.push('```json')
    lines.push(
      JSON.stringify(
        {
          fixture: first.fixture,
          missingAnchors: first.missingAnchors,
          healthScore: first.healthScore,
        },
        null,
        2
      )
    )
    lines.push('```')
  }
  lines.push('')
  lines.push('</details>')
  return lines.join('\n')
}
