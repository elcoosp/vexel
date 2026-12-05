import { describe, expect, it } from 'vitest'

import {
  getRepairedCodeForContainer,
  scanAndRepairCodeBlocks,
} from '../../src/features/code-repair'

/**
 * M1 — Adversarial DOM fixtures for the code-repair orchestrator.
 *
 * Pins the two critical orchestrator bugs found in the pre-handoff audit
 * (docs/audits/repair-audit.md):
 *
 *   C-1  `repairBrokenSequenceFromCodeCard` wraps its body in `try { … } catch {}`
 *        with no logging/recovery and commits DOM mutations (sib.remove()) before
 *        rendering the tail. A throw between mutation and render leaves the page
 *        with deleted siblings and no tail/badge, and the `finally` re-arms an
 *        80ms re-scan that re-throws forever.
 *
 *   C-3  The visible tail is sliced via `formattedLines.slice(headLinesCount)` where
 *        `headLinesCount = headCode.split('\n').length`. If the formatter changes the
 *        line count of the head (collapses a multi-line construct, re-wraps), the
 *        slice starts at the wrong offset and the visible `<pre>` shows a corrupted
 *        mix (duplicate last head line or dropped first tail line) even though
 *        `RepairedCodeRecord.code` is correct.
 *
 * Before M2 these tests are RED. After M2 they are GREEN.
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

// ---------------------------------------------------------------------------
// C-1 — Non-transactional repair: a throw must not delete siblings + leave no tail
// ---------------------------------------------------------------------------

describe('C-1 — repair is transactional (no half-render on degraded formatter)', () => {
  it('completes coherently when the bridge throws (fallback path, no half-render)', async () => {
    // The bridge sendMessage throws synchronously (simulating an invalidated
    // extension context). formatWithBridge catches that and returns a fallback
    // result (engine 'fallback', status 'unavailable', formatted = input code).
    // The repair must still complete coherently: a tail is rendered, siblings are
    // removed, and a record is stored. Pre-M2 a throw anywhere in the render path
    // left a card marked repaired with neither tail nor badge (a half-render) and
    // an empty catch swallowed the failure silently.
    ;(globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome = {
      runtime: {
        id: 'vexel-test',
        sendMessage: () => {
          throw new Error('Extension context invalidated')
        },
      },
    }

    const head = [
      'export function f() {',
      ...Array.from({ length: 200 }, (_, i) => '  const v' + i + ' = ' + i + ';'),
      '  if (true) {',
    ].join(nl)
    const cardHtml =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_THROW" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">typescript</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head.replace(/</g, '&lt;').replace(/>/g, '&gt;') +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    const spilled = '<div class="n6owBd awi2gc" data-sfc-cp="">  return 1;<br>}</div>'

    makeTurn(cardHtml, spilled)

    const toasts: string[] = []
    scanAndRepairCodeBlocks(document, (m) => toasts.push(m))
    await new Promise((r) => setTimeout(r, 260))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_THROW"]')!
    const record = getRepairedCodeForContainer(card)
    // The repair completed (fallback) and produced a record:
    expect(record).toBeDefined()
    expect(record?.status).toBe('unavailable')
    expect(record?.code).toContain('return 1')
    // No half-render: the spilled code is reflected in the visible <pre>:
    const visible = card.querySelector('pre code')?.textContent || ''
    expect(visible).toContain('return 1')
    expect(visible).toContain('}')
    // A repaired card carries a badge (fallback pill) rather than a broken empty card:
    expect(card.querySelector('[data-vexel-format-badge="true"]')).not.toBeNull()

    delete (globalThis as { chrome?: unknown }).chrome
  })

  it('does not leave a half-rendered tail span when render throws', async () => {
    // A repair that committed sib.remove() but failed before appending the tail
    // leaves a [data-vexel-repaired="1"] card with no [data-vexel-repaired-tail]
    // and no badge — a permanently broken card. After M2 the card must not be
    // marked repaired unless the tail is actually rendered (or fully rolled back).
    ;(globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome = {
      runtime: {
        id: 'vexel-test',
        sendMessage: (_msg: unknown, cb: (res: unknown) => void) => {
          // Return a payload that triggers the syntax_error pill path, then
          // simulate the pill mount throwing by injecting a bad diagnostic.
          cb({
            ok: true,
            data: {
              ok: true,
              status: 'syntax_error',
              formatted: 'fn main() {',
              engine: 'rustfmt',
              diagnostic: { tool: 'rustfmt', line: 1, message: 'broken' },
            },
          })
        },
      },
    }

    const head = [
      'fn main() {',
      ...Array.from({ length: 160 }, (_, i) => '    let v' + i + ' = ' + i + ';'),
      '    if true {',
    ].join(nl)
    const cardHtml =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_HALF" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">rust</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div></div>'
    const spilled = '<div class="n6owBd awi2gc" data-sfc-cp="">    }<br>}</div>'

    makeTurn(cardHtml, spilled)
    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_HALF"]')!
    const isRepaired = card.hasAttribute('data-vexel-repaired')
    const tailPresent = card.querySelector('[data-vexel-repaired-tail="true"]') !== null
    const badgePresent = card.querySelector('[data-vexel-format-badge="true"]') !== null
    // The contract: a card marked repaired MUST have either a rendered tail or a
    // rendered badge (the repair produced visible output). A repaired card with
    // neither is a half-rendered corruption.
    if (isRepaired) {
      expect(tailPresent || badgePresent).toBe(true)
    }
    delete (globalThis as { chrome?: unknown }).chrome
  })
})

// ---------------------------------------------------------------------------
// C-3 — Visible tail is correct when the formatter changes line count
// ---------------------------------------------------------------------------

describe('C-3 — visible tail survives formatter line-count change', () => {
  it('renders the full formatted code when the formatter collapses the head', async () => {
    // Head is 3 lines with a multi-line const that the formatter collapses to 1,
    // reducing head line count. The slice `formattedLines.slice(headLinesCount)`
    // then starts too far and drops the real tail lines from the visible `<pre>`.
    ;(globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome = {
      runtime: {
        id: 'vexel-test',
        sendMessage: (msg: { code?: string }, cb: (res: unknown) => void) => {
          // Simulate ruff-style collapse: head goes from 3 lines to 2.
          const formatted = [
            'export function f() {',
            '  const a = 1, b = 2;',
            '  return a + b;',
            '}',
          ].join(nl)
          cb({ ok: true, data: { ok: true, formatted, engine: 'oxfmt', status: 'formatted' } })
          void msg
        },
      },
    }

    const head = ['export function f() {', '  const a = 1,', '        b = 2;'].join(nl) // 3 lines, unclosed {
    const cardHtml =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_COLLAPSE" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">typescript</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    const spilled = '<div class="n6owBd awi2gc" data-sfc-cp="">  return a + b;<br>}</div>'

    makeTurn(cardHtml, spilled)
    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_COLLAPSE"]')!
    const record = getRepairedCodeForContainer(card)
    expect(record).toBeDefined()
    // The stored record is correct (full formatted code):
    expect(record?.code).toContain('const a = 1, b = 2;')
    expect(record?.code).toContain('return a + b;')
    // The VISIBLE <pre> must also contain the full formatted code — not a slice
    // that dropped `return a + b;` because headLinesCount (3) no longer matches
    // the collapsed head (2).
    const visible = card.querySelector('pre code')?.textContent || ''
    expect(visible).toContain('const a = 1, b = 2;')
    expect(visible).toContain('return a + b;')
    expect(visible).toContain('}')
    delete (globalThis as { chrome?: unknown }).chrome
  })

  it('renders the full formatted code when the formatter expands the head', async () => {
    // Symmetric: formatter expands head from 1 to 3 lines. slice(headLinesCount=1)
    // then starts too early and duplicates the last head line in the tail.
    ;(globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome = {
      runtime: {
        id: 'vexel-test',
        sendMessage: (_msg: unknown, cb: (res: unknown) => void) => {
          const formatted = [
            'export function f() {',
            '  const a = 1,',
            '        b = 2;',
            '  return a + b;',
            '}',
          ].join(nl)
          cb({ ok: true, data: { ok: true, formatted, engine: 'oxfmt', status: 'formatted' } })
        },
      },
    }

    const head = 'export function f() {  const a = 1, b = 2;' // 1 line, unclosed {
    const cardHtml =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_EXPAND" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">typescript</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    const spilled = '<div class="n6owBd awi2gc" data-sfc-cp="">  return a + b;<br>}</div>'

    makeTurn(cardHtml, spilled)
    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_EXPAND"]')!
    const record = getRepairedCodeForContainer(card)
    expect(record).toBeDefined()
    expect(record?.code.split(nl).length).toBe(5)
    const visible = card.querySelector('pre code')?.textContent || ''
    // The visible code must equal the record's code (the full formatted output),
    // not a head+misaligned-tail concatenation that duplicates lines.
    expect(visible.replace(/\n+$/, '')).toBe(record?.code.replace(/\n+$/, ''))
    delete (globalThis as { chrome?: unknown }).chrome
  })
})

// ---------------------------------------------------------------------------
// Invariant 1 — clean long code blocks are never altered (no false repair)
// ---------------------------------------------------------------------------

describe('Invariant 1+3 — clean backtick-containing code is not flagged open or repaired', () => {
  it('does not repair a closed TS block that uses template literals', async () => {
    // C-2′: hasUnclosedCodeDelimiter flags any backtick pair as open, so a clean
    // TS block with a template literal is wrongly treated as truncated and the
    // following prose sibling is absorbed. Pre-M2 this is a false-positive repair.
    document.body.innerHTML = ''
    const clean = [
      'export function tag() {',
      '  const t = `hello ${name}`',
      '  return t',
      '}',
    ].join(nl)
    const turn = document.createElement('div')
    turn.setAttribute('data-scope-id', 'turn')
    turn.setAttribute('data-complete', 'true')
    turn.innerHTML =
      '<div data-hveid="CARD_BT">' +
      '<div><div>typescript</div></div>' +
      '<pre><code>' +
      clean +
      '</code></pre>' +
      '</div>' +
      '<div data-sfc-cp="" data-hveid="PROSE_BT">Voici comment utiliser la fonction ci-dessus.</div>'
    document.body.appendChild(turn)

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 80))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_BT"]')!
    expect(card.hasAttribute('data-vexel-repaired')).toBe(false)
    expect(getRepairedCodeForContainer(card)).toBeUndefined()
    // The prose sibling must remain.
    const prose = document.querySelector('[data-hveid="PROSE_BT"]')
    expect(prose).not.toBeNull()
    expect(prose?.textContent).toContain('Voici comment utiliser')
  })

  it('does not repair a closed Rust block with a doc comment containing backticks', async () => {
    const clean = [
      '/// Returns `Result<T, E>` for the given input.',
      'pub fn parse(s: &str) -> Result<u32, String> {',
      '    s.parse().map_err(|e| e.to_string())',
      '}',
    ].join(nl)
    document.body.innerHTML = ''
    const turn = document.createElement('div')
    turn.setAttribute('data-scope-id', 'turn')
    turn.setAttribute('data-complete', 'true')
    turn.innerHTML =
      '<div data-hveid="CARD_RUST_DOC">' +
      '<div><div>rust</div></div>' +
      '<pre><code>' +
      clean +
      '</code></pre>' +
      '</div>' +
      '<div data-sfc-cp="" data-hveid="PROSE_RUST">See the example above.</div>'
    document.body.appendChild(turn)

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 80))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_RUST_DOC"]')!
    expect(card.hasAttribute('data-vexel-repaired')).toBe(false)
    expect(getRepairedCodeForContainer(card)).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// M2b — absorption continues past prose when the assembled code is still open
// (the user-reported case: an open TS template literal whose content includes
// French email-greeting prose, then code that closes the literal + function)
// ---------------------------------------------------------------------------

describe('M2b — absorption continues past prose-while-unclosed; no-finalize-while-unclosed', () => {
  it('absorbs prose siblings that are content of an open template literal, then the closer', async () => {
    // The head ends inside `return html\`` with no closing backtick. The next
    // sibling is French email prose (Bonjour …) — which is the CONTENT of the
    // open template literal, not a sibling boundary. Then a sibling with the
    // closing `</p>\`;}` and the function close. Pre-M2b the prose break fired
    // and the block stayed open; post-M2b absorption continues to the closer.
    document.body.innerHTML = ''
    const head = [
      'export class NotificationBuilder {',
      '  static buildHtmlEmail(order: Order): string {',
      '    return html`',
      '      <p>Statut : ${order.status}</p>',
      '      <p>ADRESSE : ${order.address}</p>',
    ].join(nl)
    const proseSpilled = 'Bonjour ${order.customer.firstName} ${order.customer.lastName},'
    const closerSpilled = '      Merci pour votre commande.</p>`;' + nl + '  }' + nl + '}'

    const turn = document.createElement('div')
    turn.setAttribute('data-scope-id', 'turn')
    turn.setAttribute('data-complete', 'true')
    const container = document.createElement('div')
    container.setAttribute('data-container-id', 'main-col')
    container.innerHTML =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_M2B" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">typescript</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>' +
      '<div class="n6owBd awi2gc" data-sfc-cp="">' +
      proseSpilled +
      '</div>' +
      '<div class="n6owBd awi2gc" data-sfc-cp="">' +
      closerSpilled +
      '</div>'
    turn.appendChild(container)
    document.body.appendChild(turn)

    // Bridge returns the assembled code unchanged (local fallback) so the
    // visible <pre> reflects the reassembled head+tail.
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

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_M2B"]')!
    const record = getRepairedCodeForContainer(card)
    expect(record).toBeDefined()
    // The prose content of the open template literal was absorbed (not left as a
    // spilled sibling), and the closer was absorbed too:
    expect(record?.code).toContain('Bonjour')
    expect(record?.code).toContain('Merci pour votre commande')
    // The template literal and the function/class braces are now closed:
    expect(hasEvenBraces(record?.code || '')).toBe(true)
    // The spilled siblings were removed (absorbed into the card):
    expect(document.querySelectorAll('.n6owBd').length).toBe(0)

    delete (globalThis as { chrome?: unknown }).chrome
  })

  it('does not finalize a card whose assembled code is still unclosed', async () => {
    // A truncated head with no closer in any sibling. The card must be repaired
    // (tail rendered) but NOT stamped data-vexel-repaired-final, because the
    // assembled code is still open — a later streaming wave must be able to
    // extend it. Pre-M2b the prose-break set reachedTerminalBoundary and the
    // card was wrongly finalized while still open.
    document.body.innerHTML = ''
    const head = [
      'export class NotificationBuilder {',
      '  static buildHtmlEmail(order: Order): string {',
      '    return html`',
      '      <p>Statut : ${order.status}</p>',
    ].join(nl)
    const proseSpilled = 'Bonjour ${order.customer.firstName},'

    const turn = document.createElement('div')
    turn.setAttribute('data-scope-id', 'turn')
    turn.setAttribute('data-complete', 'true')
    const container = document.createElement('div')
    container.setAttribute('data-container-id', 'main-col')
    container.innerHTML =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_M2B_OPEN" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">typescript</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>' +
      '<div class="n6owBd awi2gc" data-sfc-cp="">' +
      proseSpilled +
      '</div>'
    turn.appendChild(container)
    document.body.appendChild(turn)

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

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_M2B_OPEN"]')!
    // Repaired (tail rendered) but NOT finalized — the code is still open:
    expect(card.hasAttribute('data-vexel-repaired')).toBe(true)
    expect(card.hasAttribute('data-vexel-repaired-final')).toBe(false)

    delete (globalThis as { chrome?: unknown }).chrome
  })
})

// helper: balanced braces/brackets/parens ignoring quotes
function hasEvenBraces(code: string): boolean {
  let b = 0
  let p = 0
  let q = 0
  let quote: string | null = null
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if (ch === '{') b++
    else if (ch === '}') b--
    else if (ch === '[') p++
    else if (ch === ']') p--
    else if (ch === '(') q++
    else if (ch === ')') q--
  }
  return b === 0 && p === 0 && q === 0 && quote === null
}
