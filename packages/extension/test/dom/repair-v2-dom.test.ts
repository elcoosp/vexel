import { describe, expect, it } from 'vitest'

import {
  getRepairedCodeForContainer,
  peekRepairLoopGuard,
  scanAndRepairCodeBlocks,
} from '../../src/features/code-repair'

/**
 * M50 (milestones/M50.md) — repair v2 DOM contracts.
 *
 *   Scope task 2: "Authoritative path: replace head with payload code."
 *   Scope task 4: "Loop guard: signature includes content hash; max 3
 *   re-scans per card per stream."
 *   Acceptance criterion: "Idempotency and non-destructive bailout hold
 *   under fuzzing" (the fuzzing half lives in the unit suite's property
 *   tests; here the deterministic double-scan idempotency is pinned).
 */

const nl = String.fromCharCode(10)

function makeTurn(cardHtml: string, ...siblingHtml: string[]): HTMLElement {
  document.body.innerHTML = ''
  const turn = document.createElement('div')
  turn.setAttribute('data-scope-id', 'turn')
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

describe('M50 authoritative path — payload-backed card', () => {
  it('replaces the head with the payload full code and records authoritative provenance', async () => {
    fallbackBridge()
    const fullCode = [
      'export function payloadBacked() {',
      ...Array.from({ length: 40 }, (_, i) => '  const w' + i + ' = ' + i + ';'),
      '  return w0',
      '}',
    ].join(nl)
    // The visible <pre> holds only the truncated stream fragment; the page's
    // own data-layer payload (the documented Wiz comment) carries the full code.
    const payloadComment = '<!--' + 'TgQPHd|||' + JSON.stringify([['typescript', fullCode]]) + '-->'
    const head = fullCode.slice(0, fullCode.indexOf(nl) + 40)
    makeTurn(
      cardHtml('CARD_PAYLOAD', head) + payloadComment,
      '<div class="n6owBd awi2gc" data-sfc-cp="">  return w0;<br>}</div>'
    )

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_PAYLOAD"]')!
    const record = getRepairedCodeForContainer(card)
    expect(record).toBeDefined()
    expect(record!.provenance).toBe('authoritative')
    expect(record!.code).toBe(fullCode)
    expect(record!.debug?.path).toBe('authoritative')
    clearBridge()
  })
})

describe('M50 loop guard — content-hash signature + max 3 re-scans', () => {
  it('counts no-progress re-scans and blocks the card after 3, unblocking on growth', async () => {
    fallbackBridge()
    // An open-delimiter head (repair tries every pass) and NO siblings to
    // absorb: every pass is a no-progress re-scan.
    const head =
      'export function churn() {' +
      nl +
      Array.from({ length: 30 }, (_, i) => '  const c' + i + ' = ' + i + ';').join(nl)
    makeTurn(cardHtml('CARD_CHURN', head))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_CHURN"]')!
    const codeEl = card.querySelector('pre code')!
    expect(peekRepairLoopGuard(card).rescans).toBe(0)
    // Baseline scan: establishes the last-seen code length (growth reset).
    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 10))
    expect(peekRepairLoopGuard(card).rescans).toBe(0)

    // Simulate churn: a same-length content mutation between scans (the
    // entry signature differs, so each scan runs a repair pass that absorbs
    // nothing and the code never grows).
    for (let pass = 0; pass < 3; pass++) {
      codeEl.textContent = codeEl.textContent!.replace(/c(\d+) = /, 'd$1 = ')
      scanAndRepairCodeBlocks(document, () => {})
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(peekRepairLoopGuard(card).rescans).toBe(3)
    expect(peekRepairLoopGuard(card).blocked).toBe(true)

    // A 4th no-progress scan is skipped by the scan gate.
    codeEl.textContent = codeEl.textContent!.replace(/d(\d+) = /, 'e$1 = ')
    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 10))
    expect(peekRepairLoopGuard(card).rescans).toBe(3)

    // Real content growth re-arms the guard (the stream advanced).
    codeEl.textContent = codeEl.textContent! + nl + '  const grown = 1;'
    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 10))
    expect(peekRepairLoopGuard(card).blocked).toBe(false)
    clearBridge()
  })

  it('resets the budget when the repair absorbs real content', async () => {
    fallbackBridge()
    const head =
      'export function withSpill() {' +
      nl +
      Array.from({ length: 30 }, (_, i) => '  const s' + i + ' = ' + i + ';').join(nl)
    makeTurn(
      cardHtml('CARD_PROGRESS', head),
      '<div class="n6owBd awi2gc" data-sfc-cp="">  return 1;<br>}</div>'
    )
    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_PROGRESS"]')!

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 40))
    const record = getRepairedCodeForContainer(card)
    expect(record).toBeDefined()
    expect(record!.code).toContain('return 1;')
    // Absorption is progress: the budget is reset, not consumed.
    expect(peekRepairLoopGuard(card).rescans).toBe(0)
    expect(peekRepairLoopGuard(card).blocked).toBe(false)
    clearBridge()
  })
})

describe('M50 idempotency — a settled repair is a fixed point', () => {
  it('a second scan of a repaired card changes neither the record nor the DOM', async () => {
    fallbackBridge()
    const head =
      '// file: worker.ts' +
      nl +
      'export function idem() {' +
      nl +
      Array.from({ length: 200 }, (_, i) => '  const k' + i + ' = ' + i + ';').join(nl) +
      nl +
      '  if (k0 > 0) {'
    makeTurn(
      cardHtml('CARD_IDEM', head),
      '<div class="n6owBd awi2gc" data-sfc-cp="">    return k0;<br>}<br>}</div>'
    )
    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_IDEM"]')!

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))
    const first = getRepairedCodeForContainer(card)
    expect(first).toBeDefined()
    const tailsAfterFirst = card.querySelectorAll('[data-vexel-repaired-tail="true"]').length
    expect(tailsAfterFirst).toBe(1)
    const domAfterFirst = card.outerHTML

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))
    const second = getRepairedCodeForContainer(card)
    expect(second).toEqual(first)
    expect(card.querySelectorAll('[data-vexel-repaired-tail="true"]').length).toBe(1)
    expect(card.outerHTML).toBe(domAfterFirst)
    clearBridge()
  })
})
