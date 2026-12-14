/**
 * answer-grounding — the M117 answer grounding surface.
 *
 *   M117 (milestones/M117.md): "Check code answers against the workspace
 *   index and flag references to files, symbols and imports that do not
 *   exist." / "Inline annotations with explanations and quick-fix
 *   suggestions."
 *
 * The engine lives in @vexel/core (groundCodeBlock — language packs,
 * extraction, resolution, precision gating); the companion resolves over
 * the M71 index and the declared root manifests through the
 * `grounding.check` wire method. This module is the extension half:
 * wire-first checking with the honest degradation (an unavailable
 * companion answers `skipped: 'no-index'` — the engine flags only
 * definitive misses, so silence is always the fallback), the inline
 * annotation footer under each checked code card, and the turn-complete
 * wiring (the same M9 lifecycle seam the other surfaces ride).
 *
 * Non-blocking discipline (the plan's acceptance criterion "Annotations
 * are non-blocking"): the checker never alters, holds or cancels the
 * answer; a check failure logs and leaves the card untouched; the
 * kill switch (`features.answerGrounding`) disables the whole surface.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { detectGroundingLanguage } from '@vexel/core'
import type { CatalogData } from '@vexel/protocol'
import type { FeatureContext } from './host'
import type { AdapterCodeCard } from '../adapters/types'

/** The wire response shape (mirrors core's GroundingResult). */
export type GroundingWireResult = CatalogData<'grounding.check'>

export interface GroundableBlock {
  /** Workspace-relative path when known (drives language detection). */
  path?: string
  /** The block's `language-*` token ('ts', 'python', …) when present. */
  lang?: string | null
  code: string
}

/**
 * Check blocks against the workspace index (wire-first). Each block is
 * one `grounding.check` call; a failed call degrades to
 * `skipped: 'no-index'` for that block only — one broken block never
 * poisons the others (the per-block budget stays per-block).
 */
export async function groundBlocks(
  rpc: FeatureContext['rpc'],
  blocks: readonly GroundableBlock[]
): Promise<Map<number, GroundingWireResult>> {
  const results = new Map<number, GroundingWireResult>()
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]
    if (!block) continue
    // The `language-*` class may carry the prefix — normalize to the token.
    const langToken = block.lang ? block.lang.replace(/^language-/, '') : null
    const language = langToken
      ? detectGroundingLanguage(langToken)
      : detectGroundingLanguage(block.path ?? '')
    if (language === null) {
      results.set(index, {
        ok: true,
        language: null,
        skipped: true,
        skipReason: 'language-unsupported',
        checked: 0,
        annotations: [],
        truncated: false,
        elapsedMs: 0,
      })
      continue
    }
    try {
      const res = await rpc('grounding.check', {
        ws: undefined,
        path: block.path,
        code: block.code,
      })
      if (res.ok) {
        results.set(index, res.value)
      } else {
        results.set(index, noIndexResult(language))
      }
    } catch {
      results.set(index, noIndexResult(language))
    }
  }
  return results
}

function noIndexResult(language: GroundingWireResult['language']): GroundingWireResult {
  return {
    ok: true,
    language,
    skipped: true,
    skipReason: 'no-index',
    checked: 0,
    annotations: [],
    truncated: false,
    elapsedMs: 0,
  }
}

/** The annotation footer marker class (idempotent re-renders replace it). */
export const GROUNDING_FOOTER_CLASS = 'vexel-grounding-footer'

/**
 * Render the inline annotation footer under one code card (the plan's
 * "Inline annotations with explanations and quick-fix suggestions").
 * Skipped results render nothing (no chrome without findings); capped
 * results name the truncation.
 */
export function renderGroundingFooter(
  card: HTMLElement,
  result: GroundingWireResult
): HTMLElement | null {
  const existing = card.querySelector(':scope > .' + GROUNDING_FOOTER_CLASS)
  if (existing !== null) existing.remove()
  if (result.skipped || result.annotations.length === 0) return null
  const footer = document.createElement('div')
  footer.className = GROUNDING_FOOTER_CLASS
  footer.setAttribute('role', 'note')
  footer.setAttribute('aria-label', t`Grounding checks`)
  const heading = document.createElement('div')
  heading.textContent =
    t`Grounding checks: ${String(result.annotations.length)}` +
    (result.truncated ? t` (capped)` : '')
  footer.append(heading)
  const KIND_LABELS: Record<string, string> = {
    'unknown-import': t`import`,
    'unknown-path': t`path`,
    'unknown-symbol': t`symbol`,
  }
  for (const annotation of result.annotations) {
    const row = document.createElement('div')
    row.className = 'vexel-grounding-row'
    const confidence = annotation.confidence === 'high' ? t`high confidence` : t`medium confidence`
    const line =
      (KIND_LABELS[annotation.kind] ?? annotation.kind) + ' · L' + String(annotation.line)
    row.textContent =
      line +
      ' — ' +
      annotation.text +
      ' (' +
      confidence +
      '): ' +
      annotation.message +
      (annotation.suggestion ? ' → ' + t`did you mean ${annotation.suggestion}?` : '')
    footer.append(row)
  }
  card.append(footer)
  return footer
}

/** True when the card's code is worth checking (grounded language pack). */
function cardBlock(card: AdapterCodeCard): GroundableBlock | null {
  const code = card.code?.textContent ?? ''
  if (code.trim() === '') return null
  // The `language-*` class may carry the prefix — normalize to the token.
  const lang = card.lang ? card.lang.replace(/^language-/, '') : null
  return { lang, code }
}

/**
 * Register the M117 surface: on every completed turn, the turn's code
 * cards are grounded (wire-first) and answered with their inline footer.
 * Cards are checked once per element (a WeakSet — re-renders of the SAME
 * element re-check, new elements never inherit stale answers). The kill
 * switch is read per turn: flipping it stops the next turn from checking.
 */
export function initAnswerGrounding(ctx: FeatureContext): () => void {
  const seen = new WeakSet<Element>()
  const checkCards = (cards: readonly AdapterCodeCard[]): void => {
    const settings = ctx.settings.snapshot()
    if (!settings.features.answerGrounding) return
    const fresh = cards.filter((card) => {
      const root = card.root ?? card.pre
      if (root === null) return false
      if (seen.has(root)) return false
      seen.add(root)
      return true
    })
    // Keep the block↔card pairing: a card without code produces no block,
    // and the results map is keyed by the BLOCK index (never the card's).
    const pairs = fresh
      .map((card) => ({ card, block: cardBlock(card) }))
      .filter(
        (pair): pair is { card: AdapterCodeCard; block: GroundableBlock } => pair.block !== null
      )
    if (pairs.length === 0) return
    void groundBlocks(
      ctx.rpc,
      pairs.map((pair) => pair.block)
    )
      .then((results) => {
        for (let index = 0; index < pairs.length; index++) {
          const pair = pairs[index]
          const result = results.get(index)
          if (!pair || !result) continue
          const target = pair.card.root ?? pair.card.pre
          if (target === null) continue
          renderGroundingFooter(target as HTMLElement, result)
        }
      })
      .catch((err: unknown) => {
        ctx.log.warn('grounding', 'answer grounding failed', { error: String(err) })
      })
  }
  const unsubscribe = ctx.adapter?.onTurnComplete((turn) => {
    ctx.scheduler(() => checkCards(ctx.adapter?.codeCards(turn.root) ?? []))
  })
  return () => {
    unsubscribe?.()
  }
}
