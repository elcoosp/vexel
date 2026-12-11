/**
 * M193 (milestones/M193.md) — the repro bundle v3 semantics (RED first).
 *
 * The roadmap index pins the milestone:
 *   "Support tooling: repro bundles, triage automation, FAQ"
 * and its scope task 1 (quoted verbatim):
 *   "Repro bundle v3 (sanitized DOM, logs, settings) with preview and
 *    corpus integration."
 *
 * Acceptance criteria pinned here (quoted verbatim from the milestone):
 *   - "Bundles are reviewed by the user before sharing and contain no
 *     content." → `planReproShare` refuses every export without the
 *     explicit confirm, refuses an over-cap bundle, and the bundle
 *     builder runs the capture-time canary discipline: the sanitized DOM
 *     outline strips text/comments/script/style and non-allowlisted
 *     attributes, the settings digest keeps scalars only, and the final
 *     serialized envelope is path-scrubbed — the canaries below prove a
 *     bundle built from hostile inputs can never carry them.
 *   - "…with preview and corpus integration." → the envelope carries a
 *     stable `reproFingerprint` over the repro-defining fields (the
 *     dedup key the triage corpus clusters on), stable across rebuilds
 *     that differ only in generatedAt.
 *   - "≥ 60% of reports include a bundle after rollout." → a
 *     post-rollout product metric, out of CI's reach; the enabling
 *     capability (the one-click reviewed bundle this module builds) is
 *     what the suite pins.
 *
 * Test plan (milestone): "Canary/redaction tests." — this file.
 */
import { describe, expect, it } from 'vitest'
import {
  MAX_REPRO_BUNDLE_BYTES,
  MAX_REPRO_OUTLINE_BYTES,
  buildReproBundle,
  planReproShare,
  renderReproBundleMarkdown,
  reproFingerprint,
  sanitizeDomOutline,
  type ReproBundle,
  type ReproBundleInputs,
} from '../../src/features/repro-bundle.ts'
import {
  groupErrors,
  sanitizeErrorRecord,
  type ErrorGroup,
} from '../../src/features/error-capture.ts'

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)
const PROMPT_CANARY = 'PROMPT-CANARY-never-leak-7f3a'
const FILE_CANARY = 'FILE-CANARY-never-leak-91bd'
const PATH_CANARY = '/home/user/secret-dir/CANARY-44ce/app.ts'

function fixtureGroups(): ErrorGroup[] {
  const records = []
  for (let i = 0; i < 6; i++) {
    records.push(
      sanitizeErrorRecord(
        {
          name: 'TypeError',
          message: 'render failed at turn ' + i,
          stack: 'TypeError: render failed\n    at renderTurn (' + PATH_CANARY + ':3:1)',
          scope: 'repair',
          context: { prompt: PROMPT_CANARY, fileContent: FILE_CANARY, turnCount: i },
        },
        NOW + i
      )
    )
  }
  for (let i = 0; i < 4; i++) {
    records.push(
      sanitizeErrorRecord(
        {
          name: 'RangeError',
          message: 'stack exhausted',
          stack: 'RangeError\n    at walk (a.ts:1:1)',
          scope: 'core',
        },
        NOW + 20 + i
      )
    )
  }
  return groupErrors(records)
}

function hostileOutline(): string {
  return [
    '<!-- review comment: ' + PROMPT_CANARY + ' -->',
    '<style>.leak::before { content: "' + FILE_CANARY + '" }</style>',
    '<script>const token = "' + PROMPT_CANARY + '"</script>',
    '<textarea>' + PROMPT_CANARY + '</textarea>',
    '<div class="composer" id="leak" title="' +
      PROMPT_CANARY +
      '" aria-label="' +
      FILE_CANARY +
      '">',
    '  <span>PROMPT-CANARY-never-leak-inline</span>',
    '  <button role="button" data-act="send" aria-hidden="false" data-vexel-ui="true">Send</button>',
    '</div>',
  ].join('\n')
}

function fixtureInputs(): ReproBundleInputs {
  return {
    environment: {
      extensionVersion: '0.4.0',
      userAgent: 'fixture-agent',
      platform: 'Linux x86_64',
      locale: 'en',
    },
    domOutline: hostileOutline(),
    errors: fixtureGroups(),
    settings: {
      theme: 'dark',
      'features.errorLog': true,
      retryLimit: 3,
      nested: { hidden: PATH_CANARY },
      bridge: { pairing: 'SECRET-CANARY' },
    },
    bridgeReachable: true,
  }
}

describe('M193 sanitizeDomOutline (the "sanitized DOM" half of the repro bundle)', () => {
  it('strips every content channel: text nodes, comments, script/style/textarea bodies, non-allowlisted attributes', () => {
    const outline = sanitizeDomOutline(hostileOutline())
    expect(outline).not.toContain(PROMPT_CANARY)
    expect(outline).not.toContain(FILE_CANARY)
    expect(outline).not.toContain('PROMPT-CANARY-never-leak-inline')
    expect(outline).not.toContain('leak::before')
    expect(outline).not.toContain('const token')
    expect(outline).not.toContain('<!--')
    // the whitelisted structural attributes survive
    expect(outline).toContain('<button')
    expect(outline).toContain('data-act="send"')
    expect(outline).toContain('data-vexel-ui="true"')
    // the content-shaped attributes (title, aria-label, class, id) do not
    expect(outline).not.toContain('aria-label=')
    expect(outline).not.toContain('title=')
    expect(outline).not.toContain('class=')
  })

  it('caps the outline at the node and byte budgets', () => {
    const big = Array.from({ length: 2_000 }, () => '<div role="row"></div>').join('')
    const outline = sanitizeDomOutline(big)
    expect(outline.length).toBeLessThanOrEqual(MAX_REPRO_OUTLINE_BYTES)
  })

  it('answers an empty outline for empty input (honest, never throws)', () => {
    expect(sanitizeDomOutline('')).toBe('')
  })
})

describe('M193 buildReproBundle (the vexel-repro@1 envelope)', () => {
  it('builds the envelope: environment, sanitized DOM section, capped error groups, settings digest, bridge state', () => {
    const bundle = buildReproBundle(fixtureInputs(), { now: NOW })
    expect(bundle.format).toBe('vexel-repro@1')
    expect(bundle.environment.extensionVersion).toBe('0.4.0')
    expect(bundle.dom.outline).not.toContain(PROMPT_CANARY)
    expect(bundle.dom.note).toBe('content-outline')
    expect(bundle.errors.length).toBeGreaterThan(0)
    expect(bundle.errors.length).toBeLessThanOrEqual(10)
    expect(bundle.settings['theme']).toBe('dark')
    // the settings digest keeps scalars only — the nested object and the
    // bridge pairing section structurally cannot appear
    expect(bundle.settings['nested']).toBeUndefined()
    expect(bundle.settings['bridge']).toBeUndefined()
    expect(bundle.bridge.reachable).toBe(true)
    expect(bundle.byteSize).toBeGreaterThan(0)
  })

  it('carries no canary: prompt, file content, absolute paths and pairing secrets all absent', () => {
    const bundle = buildReproBundle(fixtureInputs(), { now: NOW })
    const json = JSON.stringify(bundle)
    expect(json).not.toContain(PROMPT_CANARY)
    expect(json).not.toContain(FILE_CANARY)
    expect(json).not.toContain(PATH_CANARY)
    expect(json).not.toContain('SECRET-CANARY')
    expect(json).not.toContain('/home/user')
  })

  it('honestly reports dom.unavailable when no content outline was captured', () => {
    const inputs = fixtureInputs()
    inputs.domOutline = null
    const bundle = buildReproBundle(inputs, { now: NOW })
    expect(bundle.dom.outline).toBeNull()
    expect(bundle.dom.note).toBe('unavailable')
  })

  it('caps the error sections at 10 groups (the wire stays bounded)', () => {
    const many: ErrorGroup[] = []
    for (let i = 0; i < 40; i++) {
      const record = sanitizeErrorRecord(
        {
          name: 'Error' + i,
          message: 'kind ' + i,
          stack: 'Error\n    at f' + i + ' (a.ts:1:1)',
          scope: 's',
        },
        NOW + i
      )
      many.push({
        signature: 'sig' + i,
        count: 1,
        firstAt: NOW + i,
        lastAt: NOW + i,
        sample: record,
      })
    }
    const bundle = buildReproBundle({ ...fixtureInputs(), errors: many }, { now: NOW })
    expect(bundle.errors.length).toBe(10)
  })
})

describe('M193 reproFingerprint (the "corpus integration" dedup key)', () => {
  it('is stable across rebuilds that differ only in generatedAt', () => {
    const a = buildReproBundle(fixtureInputs(), { now: NOW })
    const b = buildReproBundle(fixtureInputs(), { now: NOW + 90_000 })
    expect(reproFingerprint(a)).toBe(reproFingerprint(b))
  })

  it('diverges when the repro-defining fields diverge', () => {
    const a = buildReproBundle(fixtureInputs(), { now: NOW })
    const other = fixtureInputs()
    other.bridgeReachable = false
    const b = buildReproBundle(other, { now: NOW })
    expect(reproFingerprint(a)).not.toBe(reproFingerprint(b))
  })

  it('is a 16-hex string', () => {
    const bundle = buildReproBundle(fixtureInputs(), { now: NOW })
    expect(reproFingerprint(bundle)).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('M193 planReproShare ("Bundles are reviewed by the user before sharing")', () => {
  it('refuses every export without the explicit confirm', () => {
    const plan = planReproShare({ confirmed: false, byteSize: 100 })
    expect(plan).toEqual({ ok: false, reason: 'confirm-required' })
  })

  it('refuses an over-cap bundle even with the confirm', () => {
    const plan = planReproShare({ confirmed: true, byteSize: MAX_REPRO_BUNDLE_BYTES + 1 })
    expect(plan).toEqual({ ok: false, reason: 'too-large' })
  })

  it('accepts a confirmed, within-cap bundle', () => {
    const plan = planReproShare({ confirmed: true, byteSize: MAX_REPRO_BUNDLE_BYTES })
    expect(plan).toEqual({ ok: true, reason: 'confirmed' })
  })
})

describe('M193 renderReproBundleMarkdown (the reviewed human artifact)', () => {
  it('renders the environment, the DOM note, the error groups and the settings digest — and leaks no canary', () => {
    const bundle: ReproBundle = buildReproBundle(fixtureInputs(), { now: NOW })
    const markdown = renderReproBundleMarkdown(bundle)
    expect(markdown).toContain('# Vexel repro bundle')
    expect(markdown).toContain('vexel-repro@1')
    expect(markdown).toContain('TypeError')
    expect(markdown).toContain('theme: dark')
    expect(markdown).not.toContain(PROMPT_CANARY)
    expect(markdown).not.toContain(PATH_CANARY)
    expect(markdown).not.toContain('/home/user')
  })
})
