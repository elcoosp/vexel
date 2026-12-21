/**
 * verify-block — the M118 Verify action surface.
 *
 *   M118 (milestones/M118.md): "Offer a Verify action that
 *   typechecks/compiles/lints a snippet in an isolated temp workspace
 *   and reports results next to the block." / "Result badge and
 *   expandable output; link to apply."
 *
 * The planner lives in @vexel/core (planVerifyRun — recipes, overlay
 * grammar, limits, cache keys); the companion materializes the temp
 * workspace and spawns the toolchain through the `verify.block` wire
 * method. This module is the extension half: a Verify trigger on every
 * fresh supported code card, the wire-first run with the honest
 * degradation (an unavailable companion answers the `unavailable` badge
 * — nothing ran, and the footer says exactly that), the result badge
 * with duration + cache provenance, the expandable diagnostics, and the
 * apply link that forwards to the card's existing save-to-file flow
 * (the write path stays behind code-save's pipeline and grants — Verify
 * never writes the real workspace, so its apply link reuses the apply
 * power the user already has).
 *
 * Trigger discipline: the action is USER-initiated (a click), so the
 * spawn is always deliberate; the M6 kill switch
 * (`features.verifyBlock`) removes the trigger and disables the whole
 * surface.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { adoptVexelTheme, defineVxElement, VxButtonElement } from '@vexel/ui'
import { detectVerifyLanguage } from '@vexel/core'
import type { CatalogData } from '@vexel/protocol'
import type { FeatureContext } from './host'
import type { AdapterCodeCard } from '../adapters/types'

// Register the primitives this module creates by tag name
// (@vexel/ui is sideEffects:false).
defineVxElement('vx-button', VxButtonElement)

/** The wire response shape (mirrors core's VerifyReport). */
export type VerifyWireResult = CatalogData<'verify.block'>

/** The footer marker classes (idempotent re-renders replace them). */
export const VERIFY_FOOTER_CLASS = 'vexel-verify-footer'
export const VERIFY_TRIGGER_CLASS = 'vexel-verify-trigger'

/** The verifyable block shape (fence language or path driven). */
export interface VerifyableBlock {
  lang?: string | null
  code: string
}

/** True when the card's fence language has a verify recipe. */
export function cardVerifyLanguage(card: VerifyableBlock): string | null {
  const langToken = card.lang ? card.lang.replace(/^language-/, '') : null
  if (langToken === null || langToken === '') return null
  return detectVerifyLanguage(langToken)
}

/** The degraded wire result (an unavailable companion — nothing ran). */
function unavailableResult(langToken: string | null): VerifyWireResult {
  const language = langToken !== null ? detectVerifyLanguage(langToken) : null
  return {
    ok: true,
    language,
    status: 'unavailable',
    exitCode: null,
    findings: [],
    truncated: false,
    cached: false,
    durationMs: 0,
    elapsedMs: 0,
    toolchain: null,
    message: 'verify failed',
  }
}

/**
 * Verify one block over the wire (wire-first). A failed call degrades
 * to the honest `unavailable` badge for that block only — one broken
 * call never poisons the card.
 */
export async function verifyBlock(
  rpc: FeatureContext['rpc'],
  block: VerifyableBlock
): Promise<VerifyWireResult> {
  const langToken = block.lang ? block.lang.replace(/^language-/, '') : null
  try {
    const res = await rpc('verify.block', {
      ws: undefined,
      language: langToken ?? undefined,
      path: undefined,
      code: block.code,
      timeoutMs: undefined,
    })
    if (res.ok) return res.value
    return unavailableResult(langToken)
  } catch {
    return unavailableResult(langToken)
  }
}

/** The status → badge label map (i18n — the honest vocabulary). */
export function verifyBadgeLabel(status: VerifyWireResult['status']): string {
  switch (status) {
    case 'pass':
      return t`Verified`
    case 'fail':
      return t`Failed`
    case 'timeout':
      return t`Timed out`
    case 'error':
      return t`Cancelled`
    default:
      return t`Toolchain unavailable`
  }
}

/**
 * The apply seam: the card's existing save-to-file trigger (mounted by
 * the code-save feature — light DOM container + open shadow root).
 * Answers null when save is not mounted (the link then renders disabled
 * with the honest title).
 */
export function findApplyTrigger(card: HTMLElement): HTMLElement | null {
  const container = card.querySelector('[data-vexel-save]')
  if (container === null) return null
  const shadowButton = container.shadowRoot?.querySelector('vx-button')
  if (shadowButton !== null && shadowButton !== undefined) return shadowButton as HTMLElement
  const lightButton = container.querySelector('vx-button')
  return lightButton as HTMLElement | null
}

/**
 * Render the result footer under one code card (the plan's "Result
 * badge and expandable output; link to apply"). The badge ALWAYS shows
 * (the user asked for this run — silence would be dishonest); the
 * diagnostics render only when there are findings; the apply link
 * forwards to the existing save flow or renders disabled.
 */
export function renderVerifyFooter(
  card: HTMLElement,
  result: VerifyWireResult
): HTMLElement | null {
  const existing = card.querySelector(':scope > .' + VERIFY_FOOTER_CLASS)
  if (existing !== null) existing.remove()
  const footer = document.createElement('div')
  footer.className = VERIFY_FOOTER_CLASS
  footer.setAttribute('role', 'status')
  footer.setAttribute('aria-label', t`Verification`)
  const badge = document.createElement('span')
  badge.className = 'vexel-verify-badge'
  badge.setAttribute('data-verify-status', result.status ?? 'error')
  const duration =
    result.durationMs >= 1000
      ? ' (' +
        (result.durationMs / 1000).toFixed(1) +
        's' +
        (result.cached ? ', ' + t`cached` : '') +
        ')'
      : result.cached
        ? ' (' + t`cached` + ')'
        : ''
  badge.textContent = verifyBadgeLabel(result.status) + duration
  footer.append(badge)
  if (result.findings.length > 0 || (result.message !== undefined && result.message !== '')) {
    const details = document.createElement('details')
    details.className = 'vexel-verify-diagnostics'
    const summary = document.createElement('summary')
    summary.textContent = t`Diagnostics`
    details.append(summary)
    const body = document.createElement('div')
    body.className = 'vexel-verify-diagnostics-body'
    const lines = result.findings.length > 0 ? result.findings : [result.message ?? '']
    for (const line of lines) {
      const row = document.createElement('div')
      row.className = 'vexel-verify-finding'
      row.textContent = line
      body.append(row)
    }
    details.append(body)
    footer.append(details)
  }
  const apply = document.createElement('a')
  apply.className = 'vexel-verify-apply'
  apply.href = '#'
  apply.setAttribute('role', 'button')
  const trigger = findApplyTrigger(card)
  if (trigger !== null) {
    apply.setAttribute('aria-label', t`Apply this block with the save flow`)
    apply.textContent = t`Apply`
    apply.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      trigger.click()
    })
  } else {
    apply.setAttribute('aria-disabled', 'true')
    apply.title = t`Save flow unavailable — enable code save to apply this block.`
    apply.textContent = t`Apply`
  }
  footer.append(apply)
  card.append(footer)
  return footer
}

/**
 * Register the M118 surface: every fresh supported code card gets a
 * Verify trigger (user-initiated spawn); a click runs the wire call and
 * renders the result footer. Cards are mounted once per element (a
 * WeakSet — re-renders of the SAME element never grow a second trigger).
 * The kill switch is read per turn: flipping it stops the next turn from
 * mounting triggers.
 */
export function initVerifyBlock(ctx: FeatureContext): () => void {
  const mounted = new WeakSet<Element>()
  const mountTriggers = (cards: readonly AdapterCodeCard[]): void => {
    const settings = ctx.settings.snapshot()
    if (!settings.features.verifyBlock) return
    for (const card of cards) {
      const target = card.root ?? card.pre
      if (target === null) continue
      if (mounted.has(target)) continue
      const code = card.code?.textContent ?? ''
      if (code.trim() === '') continue
      if (cardVerifyLanguage({ lang: card.lang ?? null, code }) === null) continue
      mounted.add(target)
      const triggerHost = document.createElement('span')
      triggerHost.className = VERIFY_TRIGGER_CLASS
      triggerHost.setAttribute('data-vexel-ui', 'true')
      triggerHost.style.display = 'inline-flex'
      triggerHost.style.alignItems = 'center'
      triggerHost.style.marginLeft = '8px'
      const shadow = triggerHost.attachShadow({ mode: 'open' })
      adoptVexelTheme(shadow)
      const triggerBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
      triggerBtn.setAttribute('size', 'sm')
      triggerBtn.setAttribute('variant', 'soft')
      triggerBtn.setAttribute('aria-label', t`Verify code block in a sandbox`)
      const labelSpan = document.createElement('span')
      labelSpan.textContent = t`Verify`
      triggerBtn.append(labelSpan)
      shadow.append(triggerBtn)
      triggerBtn.addEventListener('click', (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        const currentCode = card.code?.textContent ?? ''
        if (currentCode.trim() === '') return
        labelSpan.textContent = t`Verifying…`
        triggerBtn.setAttribute('aria-busy', 'true')
        void verifyBlock(ctx.rpc, { lang: card.lang ?? null, code: currentCode })
          .then((result) => {
            const footerTarget = card.root ?? card.pre
            if (footerTarget !== null) {
              renderVerifyFooter(footerTarget as HTMLElement, result)
            }
          })
          .catch((err: unknown) => {
            ctx.log.warn('verify', 'verify block failed', { error: String(err) })
          })
          .finally(() => {
            labelSpan.textContent = t`Verify`
            triggerBtn.removeAttribute('aria-busy')
          })
      })
      ;(target as HTMLElement).prepend(triggerHost)
    }
  }
  const unsubscribe = ctx.adapter?.onTurnComplete((turn) => {
    ctx.scheduler(() => mountTriggers(ctx.adapter?.codeCards(turn.root) ?? []))
  })
  return () => {
    unsubscribe?.()
  }
}
