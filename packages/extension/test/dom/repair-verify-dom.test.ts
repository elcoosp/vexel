import { describe, expect, it } from 'vitest'

import {
  getRepairedCodeForContainer,
  scanAndRepairCodeBlocks,
} from '../../src/features/code-repair'

/**
 * M51 (milestones/M51.md) — the pill's `verified-syntax` badge.
 *
 *   Scope task 5: "Badge on pill (`verified-syntax`) when parse passes."
 *   Acceptance criterion: "Pill badge reflects oracle result."
 *
 * In the DOM suite the bridge rpc is unavailable, so the oracle runs its
 * documented heuristic fallback over the repaired code — the badge appears
 * exactly when the verdict is positive (zero false positives: broken
 * output must never carry it).
 */

const nl = String.fromCharCode(10)

function makeTurn(cardHtml: string, ...siblingHtml: string[]): HTMLElement {
  document.body.innerHTML = ''
  const turn = document.createElement('div')
  turn.setAttribute('data-scope-id', 'turn')
  turn.setAttribute('data-complete', 'true')
  const container = document.createElement('div')
  container.setAttribute('data-container-id', 'main-col')
  container.innerHTML = cardHtml + siblingHtml.join('')
  turn.appendChild(container)
  document.body.appendChild(turn)
  return turn
}

function fallbackBridge(): void {
  ;(globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome = {
    runtime: {
      id: 'vexel-test',
      sendMessage: (msg: { code?: string }, cb: (res: unknown) => void) => {
        cb({
          ok: true,
          data: {
            ok: true,
            formatted: msg.code ?? '',
            engine: 'fallback',
            status: 'unavailable',
          },
        })
      },
    },
  }
}

function clearBridge(): void {
  delete (globalThis as { chrome?: unknown }).chrome
}

function cardHtml(id: string, head: string, lang = 'ts'): string {
  return (
    '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="' +
    id +
    '" data-sfc-cp="">' +
    '<div><div class="a2TNg"><div class="GlO4G">' +
    lang +
    '</div></div>' +
    '<div class="PGvq2d"><pre><code>' +
    head +
    '</code></pre></div></div>' +
    '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
    '</div>'
  )
}

describe('M51 verified-syntax badge', () => {
  it('stamps the badge when the oracle verifies the repaired code', async () => {
    fallbackBridge()
    // A repair whose assembled output is closed and balanced: the spill
    // closes both the inner `if` and the function.
    const head = [
      'export function verified() {',
      ...Array.from({ length: 200 }, (_, i) => '  const v' + i + ' = ' + i + ';'),
      '  if (true) {',
    ].join(nl)
    makeTurn(
      cardHtml('CARD_M51_OK', head),
      '<div class="n6owBd awi2gc" data-sfc-cp="">    return 1;<br>}<br>}</div>'
    )

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 200))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_M51_OK"]')!
    const record = getRepairedCodeForContainer(card)
    expect(record).toBeDefined()
    expect(record!.verification).toBeDefined()
    expect(record!.verification!.verified).toBe(true)
    const badge = card
      .querySelector('[data-vexel-format-badge="true"]')
      ?.shadowRoot?.querySelector('[data-vexel-verified-badge="true"]')
    expect(badge).not.toBeNull()
    clearBridge()
  })

  it('never stamps the badge on structurally broken output (zero false positives)', async () => {
    fallbackBridge()
    // The B4 shape: the spilled sibling closes only the inner `if` — the
    // repaired code stays unbalanced, so the oracle must refuse it.
    const head = [
      'export function broken() {',
      ...Array.from({ length: 200 }, (_, i) => '  const v' + i + ' = ' + i + ';'),
      '  if (true) {',
    ].join(nl)
    makeTurn(cardHtml('CARD_M51_BAD', head), '<div class="n6owBd awi2gc" data-sfc-cp="">  }</div>')

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 200))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_M51_BAD"]')!
    const record = getRepairedCodeForContainer(card)
    expect(record).toBeDefined()
    expect(record!.verification).toBeDefined()
    expect(record!.verification!.verified).toBe(false)
    const badge = card
      .querySelector('[data-vexel-format-badge="true"]')
      ?.shadowRoot?.querySelector('[data-vexel-verified-badge="true"]')
    expect(badge).toBeNull()
    clearBridge()
  })
})
