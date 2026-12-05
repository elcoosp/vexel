/**
 * M8 — capture pipeline: page HTML → sanitized fixture + adapter sidecar.
 *
 * The pure half of the capture CLI: any HTML (a live Playwright capture or
 * a synthetic builder output) goes through {@link buildFixtureFromHtml} to
 * produce the two committable artifacts. The adapter sidecar is computed by
 * RUNNING the real google-ai-mode adapter over the sanitized DOM, so the
 * committed expectation always describes what the adapter itself resolves.
 */
import { parseHTML } from 'linkedom'
import { createGoogleAiModeAdapter } from '../../extension/src/adapters/google-ai-mode/index.ts'
import { sanitizeHtml } from './sanitize.ts'
import { scanFixturePrivacy } from './privacy.ts'
import { serializeSidecar, type FixtureSidecar, type SidecarExpectations } from './sidecar.ts'

export interface FixtureMeta {
  scenario: string
  kind: string
  lang: string
  viewport: 'desktop' | 'mobile'
  theme: 'light' | 'dark'
  /** M9 — declared per-turn turnState expectations (canary-verified). */
  turnStates?: Array<'idle' | 'streaming' | 'complete'>
}

export interface BuiltFixture {
  fixtureName: string
  fixtureHtml: string
  sidecarName: string
  sidecarJson: string
  sidecar: FixtureSidecar
}

/** Compute the adapter expectations over a parsed fixture document. */
export function computeExpected(doc: Document): SidecarExpectations {
  const adapter = createGoogleAiModeAdapter({ doc })
  try {
    const detected = adapter.detect()
    const turns = adapter.turns()
    const cards = adapter.codeCards()
    const health = adapter.health()
    return {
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
  } finally {
    adapter.dispose()
  }
}

/**
 * Build the fixture + sidecar pair from raw (captured) HTML.
 * Throws when the sanitized output still carries privacy violations — the
 * corpus must never gain a dirty fixture.
 */
export function buildFixtureFromHtml(html: string, meta: FixtureMeta): BuiltFixture {
  const fixtureHtml = sanitizeHtml(html)
  const violations = scanFixturePrivacy(fixtureHtml)
  if (violations.length > 0) {
    throw new Error(
      'sanitized fixture still carries privacy violations: ' +
        violations.map((v) => v.kind + ' …' + v.excerpt).join('; ')
    )
  }
  const fixtureName = meta.scenario + '.html'
  const sidecarName = meta.scenario + '.sidecar.json'
  const { document } = parseHTML(fixtureHtml)
  if (!document) throw new Error('sanitized fixture failed to parse')
  const sidecar: FixtureSidecar = {
    fixture: fixtureName,
    scenario: meta.scenario,
    kind: meta.kind,
    lang: meta.lang,
    viewport: meta.viewport,
    theme: meta.theme,
    source: 'generated',
    expected: {
      ...computeExpected(document),
      ...(meta.turnStates ? { turnStates: [...meta.turnStates] } : {}),
    },
  }
  return {
    fixtureName,
    fixtureHtml,
    sidecarName,
    sidecarJson: serializeSidecar(sidecar),
    sidecar,
  }
}
