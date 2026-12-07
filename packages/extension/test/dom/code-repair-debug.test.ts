import { describe, expect, it } from 'vitest'

import {
  scanAndRepairCodeBlocks,
  getRepairedCodeForContainer,
} from '../../src/features/code-repair'

const nl = String.fromCharCode(10)

/**
 * Debug feature (1-click download) tests.
 *
 * Verifies the format-status pill renders a debug download button on every
 * repaired card, and clicking it builds a self-contained HTML report with the
 * repair metadata + pre/post-repair card outerHTML and triggers a download.
 */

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

describe('debug feature — 1-click repair debug download', () => {
  it('renders a debug download button on the pill of a repaired card', async () => {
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
    const head = [
      'export function f() {',
      ...Array.from({ length: 200 }, (_, i) => '  const v' + i + ' = ' + i + ';'),
      '  if (true) {',
    ].join(nl)
    const cardHtml =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_DBG" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">typescript</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    const spilled = '<div class="n6owBd awi2gc" data-sfc-cp="">  return 1;<br>}</div>'
    makeTurn(cardHtml, spilled)

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_DBG"]')!
    const badge = card.querySelector('[data-vexel-format-badge="true"]')
    expect(badge).not.toBeNull()
    // The pill is the first button in the shadow root; the debug button is the
    // second button (the download icon). Find a button whose title mentions
    // "debug".
    const shadow = (badge as HTMLElement).shadowRoot
    expect(shadow).not.toBeNull()
    const buttons = shadow!.querySelectorAll('button')
    expect(buttons.length).toBeGreaterThanOrEqual(2)
    const dbgBtn = Array.from(buttons).find((b) => /debug/i.test(b.title || ''))
    expect(dbgBtn).toBeDefined()
    expect(dbgBtn?.title.toLowerCase()).toContain('debug')

    delete (globalThis as { chrome?: unknown }).chrome
  })

  it('clicking the debug button downloads a self-contained HTML report built on demand (M50 v2: no retained outerHTML)', async () => {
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
    const head = [
      'export function f() {',
      ...Array.from({ length: 200 }, (_, i) => '  const v' + i + ' = ' + i + ';'),
      '  if (true) {',
    ].join(nl)
    const cardHtml =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_DBG2" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">typescript</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    const spilled = '<div class="n6owBd awi2gc" data-sfc-cp="">  return 1;<br>}</div>'
    makeTurn(cardHtml, spilled)

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_DBG2"]')!
    const record = getRepairedCodeForContainer(card)!
    expect(record).toBeDefined()
    // M50 debug bundle v2 (scope task 5: "on demand only, no retained
    // outerHTML"): the record carries metadata + code text — the HTML
    // snapshots are read from the live DOM at click time.
    expect(record.debug).toBeDefined()
    expect(record.debug!.headCode).toContain('export function f()')
    expect(record.debug!.combinedTailRaw).toContain('return 1;')
    expect(record.debug!.path).toBe('reconstructed')
    expect(record.debug!.finalized).toBe(false)
    expect('preRepairHtml' in (record.debug ?? {})).toBe(false)
    expect('postRepairHtml' in (record.debug ?? {})).toBe(false)
    expect(record.provenance).toBe('reconstructed')

    // Mock the download path (linkedom anchor click + URL.createObjectURL).
    const origCreate = document.createElement.bind(document)
    let downloadedName = ''
    let blobUrl = ''
    document.createElement = ((tag: string) => {
      const el = origCreate(tag)
      if (tag === 'a') {
        ;(el as HTMLAnchorElement).click = () => {
          downloadedName = (el as HTMLAnchorElement).download
        }
      }
      return el
    }) as typeof document.createElement
    ;(globalThis as { URL: typeof URL }).URL.createObjectURL = ((blob: Blob) => {
      blobUrl = 'blob:debug-mock'
      void blob
      return blobUrl
    }) as typeof URL.createObjectURL
    ;(globalThis as { URL: typeof URL }).URL.revokeObjectURL = () => {}

    const badge = card.querySelector('[data-vexel-format-badge="true"]') as HTMLElement
    const dbgBtn = Array.from(badge.shadowRoot!.querySelectorAll('button')).find((b) =>
      /debug/i.test(b.title || '')
    )!
    dbgBtn.click()

    expect(downloadedName).toMatch(/^vexel-repair-debug-typescript-.*\.html$/)
    expect(blobUrl).toBe('blob:debug-mock')

    document.createElement = origCreate
    delete (globalThis as { chrome?: unknown }).chrome
  })
})
