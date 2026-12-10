/**
 * M8 (milestones/M8.md) — the fixture sidecar contract format.
 *
 *   "Fixture contract tests: for every fixture, assert turns/code-cards
 *    counts equal an expected sidecar JSON."
 *
 * The sidecar is a small JSON file next to each fixture
 * (`<name>.html` + `<name>.sidecar.json`). Serialization is deterministic
 * (fixed key order, 2-space indent, trailing newline) so re-running the
 * corpus generator never produces a diff, and the ADR (docs/adr/0005)
 * records the format decision.
 */
import fs from 'node:fs'

export interface SidecarExpectations {
  turnCount: number
  codeCardCount: number
  completeTurnCount: number
  streamingTurnCount: number
  /** Sorted `language-*` values found on code cards (may repeat). */
  codeLangs: string[]
  /** The adapter's structural detect() verdict over the fixture. */
  detectAiMode: boolean
  /** Adapter health() score must always be >= this floor. */
  minHealthScore: number
  /**
   * M9 — optional per-turn `adapter.turnState()` expectations, oldest first.
   * Declared only where the FRAME carries the evidence (a completion stamp
   * or the composer's stop affordance); the canary evaluates the state
   * machine quiesced and compares.
   */
  turnStates?: Array<'idle' | 'streaming' | 'complete'>
}

export interface FixtureSidecar {
  /** Fixture file name (with extension). */
  fixture: string
  /** Stable scenario id (the generator's key). */
  scenario: string
  /** Matrix bucket: basic | long | streaming | code | composer | theme | viewport | locale | edge. */
  kind: string
  lang: string
  viewport: 'desktop' | 'mobile'
  theme: 'light' | 'dark'
  source: 'generated' | 'captured'
  /**
   * M156/M157/M158/M159 — the adapter the canary drives over this
   * fixture. Optional for backward compatibility: a sidecar without the
   * field is a google-ai-mode fixture (every pre-M156 corpus entry). The
   * vocabulary mirrors `AdapterId` (packages/extension/src/adapters/
   * types.ts) without importing it — this schema module stays
   * dependency-free.
   */
  adapter?: SidecarAdapterId
  expected: SidecarExpectations
}

/** The adapter vocabulary the canary dispatches on (see the field doc). */
export type SidecarAdapterId =
  | 'google-ai-mode'
  | 'gemini'
  | 'chatgpt'
  | 'claude'
  | 'perplexity'
  | 'copilot'
  | 'mistral'
  | 'deepseek'
  | 'grok'

export class SidecarValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SidecarValidationError'
  }
}

/** Validate a parsed sidecar object; throws with a precise message. */
export function validateSidecar(value: unknown): FixtureSidecar {
  const sidecar = value as FixtureSidecar
  if (!sidecar || typeof sidecar !== 'object') {
    throw new SidecarValidationError('sidecar is not an object')
  }
  for (const key of ['fixture', 'scenario', 'kind', 'lang'] as const) {
    if (typeof sidecar[key] !== 'string' || (sidecar[key] as string).length === 0) {
      throw new SidecarValidationError('sidecar.' + key + ' must be a non-empty string')
    }
  }
  if (sidecar.viewport !== 'desktop' && sidecar.viewport !== 'mobile') {
    throw new SidecarValidationError('sidecar.viewport must be desktop|mobile')
  }
  if (sidecar.theme !== 'light' && sidecar.theme !== 'dark') {
    throw new SidecarValidationError('sidecar.theme must be light|dark')
  }
  if (sidecar.source !== 'generated' && sidecar.source !== 'captured') {
    throw new SidecarValidationError('sidecar.source must be generated|captured')
  }
  if (
    sidecar.adapter !== undefined &&
    sidecar.adapter !== 'google-ai-mode' &&
    sidecar.adapter !== 'gemini' &&
    sidecar.adapter !== 'chatgpt' &&
    sidecar.adapter !== 'claude' &&
    sidecar.adapter !== 'perplexity' &&
    sidecar.adapter !== 'copilot' &&
    sidecar.adapter !== 'mistral' &&
    sidecar.adapter !== 'deepseek' &&
    sidecar.adapter !== 'grok'
  ) {
    throw new SidecarValidationError(
      'sidecar.adapter must be google-ai-mode|gemini|chatgpt|claude|perplexity|copilot|mistral|deepseek|grok (M156–M160 multi-adapter canary)'
    )
  }
  const exp = sidecar.expected
  if (!exp || typeof exp !== 'object') {
    throw new SidecarValidationError('sidecar.expected is missing')
  }
  for (const key of [
    'turnCount',
    'codeCardCount',
    'completeTurnCount',
    'streamingTurnCount',
  ] as const) {
    if (typeof exp[key] !== 'number' || !Number.isInteger(exp[key]) || exp[key] < 0) {
      throw new SidecarValidationError(
        'sidecar.expected.' + key + ' must be a non-negative integer'
      )
    }
  }
  if (!Array.isArray(exp.codeLangs) || exp.codeLangs.some((l) => typeof l !== 'string')) {
    throw new SidecarValidationError('sidecar.expected.codeLangs must be string[]')
  }
  if (typeof exp.detectAiMode !== 'boolean') {
    throw new SidecarValidationError('sidecar.expected.detectAiMode must be boolean')
  }
  if (typeof exp.minHealthScore !== 'number' || exp.minHealthScore < 0 || exp.minHealthScore > 1) {
    throw new SidecarValidationError('sidecar.expected.minHealthScore must be within [0, 1]')
  }
  if (exp.turnStates !== undefined) {
    const states: Array<'idle' | 'streaming' | 'complete'> = ['idle', 'streaming', 'complete']
    if (
      !Array.isArray(exp.turnStates) ||
      exp.turnStates.length !== exp.turnCount ||
      exp.turnStates.some((s) => !states.includes(s))
    ) {
      throw new SidecarValidationError(
        'sidecar.expected.turnStates must be a turnCount-length array of idle|streaming|complete'
      )
    }
  }
  return sidecar
}

/** Deterministic bytes: fixed key order, 2-space indent, trailing newline. */
export function serializeSidecar(sidecar: FixtureSidecar): string {
  const ordered: FixtureSidecar = {
    fixture: sidecar.fixture,
    scenario: sidecar.scenario,
    kind: sidecar.kind,
    lang: sidecar.lang,
    viewport: sidecar.viewport,
    theme: sidecar.theme,
    source: sidecar.source,
    ...(sidecar.adapter !== undefined ? { adapter: sidecar.adapter } : {}),
    expected: {
      turnCount: sidecar.expected.turnCount,
      codeCardCount: sidecar.expected.codeCardCount,
      completeTurnCount: sidecar.expected.completeTurnCount,
      streamingTurnCount: sidecar.expected.streamingTurnCount,
      codeLangs: [...sidecar.expected.codeLangs].sort(),
      detectAiMode: sidecar.expected.detectAiMode,
      minHealthScore: sidecar.expected.minHealthScore,
      ...(sidecar.expected.turnStates ? { turnStates: [...sidecar.expected.turnStates] } : {}),
    },
  }
  return JSON.stringify(ordered, null, 2) + '\n'
}

export function writeSidecar(path: string, sidecar: FixtureSidecar): void {
  fs.writeFileSync(path, serializeSidecar(sidecar), 'utf8')
}

export function readSidecar(path: string): FixtureSidecar {
  const raw = fs.readFileSync(path, 'utf8')
  return validateSidecar(JSON.parse(raw))
}

/** `<name>.html` → `<name>.sidecar.json` convention. */
export function sidecarPathFor(fixturePath: string): string {
  return fixturePath.replace(/\.html$/, '.sidecar.json')
}
