/**
 * package-sanity — the M119 package sanity surface.
 *
 *   M119 (milestones/M119.md): "Check dependencies suggested in answers
 *   against registries and local lockfiles, flagging nonexistent, very
 *   new, typosquatted, deprecated or incompatible-license packages." /
 *   "Inline warnings with safer alternatives."
 *
 * The engine lives in @vexel/core (parseSuggestedPackages +
 * checkPackageSanity — parsers, heuristics, license policy); the
 * companion reads the local lockfiles and owns the registry port with
 * its caching and offline mode. This module is the extension half:
 * on every completed turn the answer text rides the `packages.check`
 * wire method and flagged packages answer an inline warnings footer
 * with the evidence and the safer alternatives.
 *
 * Privacy discipline (the plan's acceptance criterion "No registry
 * calls without opt-in"): the request carries allowNetwork ONLY when
 * the user turned the network opt-in on
 * (`features.packageSanityNetwork`, default OFF) — the default posture
 * is offline (lockfiles + heuristics, zero registry calls), and the
 * response names the mode it answered in so the footer can show it.
 *
 * Non-blocking discipline (the M117 grounding precedent): the checker
 * never alters, holds or cancels the answer; a check failure logs and
 * leaves the card untouched; the kill switch (`features.packageSanity`)
 * disables the whole surface.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import type { CatalogData } from '@vexel/protocol'
import type { FeatureContext } from './host'

/** The wire response shape (mirrors core's PackageSanityReport). */
export type PackageSanityWireResult = CatalogData<'packages.check'>

/** The footer marker class (idempotent re-renders replace it). */
export const PACKAGE_SANITY_FOOTER_CLASS = 'vexel-package-sanity-footer'

/** The verdict → badge label map (i18n — the honest vocabulary). */
export function sanityVerdictLabel(verdict: string): string {
  switch (verdict) {
    case 'nonexistent':
      return t`Does not exist`
    case 'typosquat':
      return t`Possible typosquat`
    case 'very-new':
      return t`Very new`
    case 'low-usage':
      return t`Low usage`
    case 'deprecated':
      return t`Deprecated`
    case 'license-blocked':
      return t`License blocked`
    case 'unknown':
      return t`Unknown`
    default:
      return t`OK`
  }
}

/**
 * Check the answer text for suggested packages (wire-first). A failed
 * call answers null — the surface degrades to silence (one broken
 * companion never poisons the answer, and no chrome without findings).
 */
export async function checkAnswerPackages(
  rpc: FeatureContext['rpc'],
  text: string,
  allowNetwork: boolean
): Promise<PackageSanityWireResult | null> {
  const trimmed = text.trim()
  if (trimmed === '') return null
  try {
    const res = await rpc('packages.check', {
      ws: undefined,
      text: trimmed,
      allowNetwork,
    })
    if (res.ok && res.value.flagged > 0) return res.value
    return null
  } catch {
    return null
  }
}

/**
 * Render the inline warnings footer under the turn (the plan's "Inline
 * warnings with safer alternatives"). Every row names the verdict, the
 * package, the evidence and the safer alternatives — a bare verdict is
 * not rendered because the engine never answers one.
 */
export function renderSanityFooter(
  root: HTMLElement,
  result: PackageSanityWireResult
): HTMLElement | null {
  const existing = root.querySelector(':scope > .' + PACKAGE_SANITY_FOOTER_CLASS)
  if (existing !== null) existing.remove()
  const flagged = result.findings.filter((f) => f.verdict !== 'ok' && f.verdict !== 'unknown')
  if (flagged.length === 0) return null
  const footer = document.createElement('div')
  footer.className = PACKAGE_SANITY_FOOTER_CLASS
  footer.setAttribute('role', 'note')
  footer.setAttribute('aria-label', t`Package checks`)
  const heading = document.createElement('div')
  heading.textContent =
    t`Package checks: ${String(flagged.length)}` +
    (result.mode === 'offline' ? ' (' + t`offline` + ')' : '')
  footer.append(heading)
  for (const finding of flagged) {
    const row = document.createElement('div')
    row.className = 'vexel-package-sanity-row'
    const base =
      finding.ecosystem + ' · ' + finding.name + ' — ' + sanityVerdictLabel(finding.verdict)
    const evidence = finding.evidence.length > 0 ? ' — ' + finding.evidence.join(' ') : ''
    const alternatives =
      finding.alternatives.length > 0
        ? ' → ' + t`did you mean ${finding.alternatives[0] ?? ''}?`
        : ''
    row.textContent = base + evidence + alternatives
    footer.append(row)
  }
  root.append(footer)
  return footer
}

/**
 * Register the M119 surface: on every completed turn, the answer text
 * is checked (wire-first, offline by construction) and flagged packages
 * answer the warnings footer. The kill switch is read per turn: flipping
 * it stops the next turn from checking.
 */
export function initPackageSanity(ctx: FeatureContext): () => void {
  const check = (root: HTMLElement): void => {
    const settings = ctx.settings.snapshot()
    if (!settings.features.packageSanity) return
    const text = root.textContent ?? ''
    if (text.trim() === '') return
    void checkAnswerPackages(ctx.rpc, text, settings.features.packageSanityNetwork)
      .then((result) => {
        if (result !== null) renderSanityFooter(root, result)
      })
      .catch((err: unknown) => {
        ctx.log.warn('package-sanity', 'package sanity failed', { error: String(err) })
      })
  }
  const unsubscribe = ctx.adapter?.onTurnComplete((turn) => {
    ctx.scheduler(() => check(turn.root as HTMLElement))
  })
  return () => {
    unsubscribe?.()
  }
}
