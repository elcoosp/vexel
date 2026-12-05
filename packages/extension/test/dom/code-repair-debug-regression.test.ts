import { describe, expect, it } from 'vitest'

import {
  getRepairedCodeForContainer,
  scanAndRepairCodeBlocks,
} from '../../src/features/code-repair'

/**
 * Regression suite for coderepair bugs proven by the attached repair-debug HTML
 * bundles (captured 2026-12-04). Each test reproduces the EXACT broken case from
 * a specific debug report so reviewers can verify bug-fidelity:
 *
 *   B2  ts  12-56 / ts 13-57 / tsx 12-53 / tsx 12-58 — a truncated head leaves
 *       braces open, so the natural-language prose tail is force-absorbed as code
 *       (repairedCodeBraceBalance delta = 1). Root: the prose-break guard in
 *       repairBrokenSequenceFromCodeCard is AND-gated by `!stillOpen`, and the
 *       absorption disjunct force-absorbs whenever `stillOpen`.
 *
 *   B3  bash 18-37 — a closed bash heredoc whose HTML/SVG body has unbalanced
 *       braces is mis-flagged "still open", so a DISTINCT second <pre><code>
 *       card (Script 2) is force-merged into Script 1's tail and its HTML body
 *       is flattened to plain text. Root: hasUnclosedCodeDelimiter counts braces
 *       inside heredoc bodies as code; the separate-card absorption uses it.
 *
 *   B4  all 9 reports — `Diagnostics: []` even when the repair produced clearly
 *       unbalanced (delta=1) output. Root: formatWithBridge's fallback literal
 *       carries no diagnostic, and the post-repair brace-balance check is never
 *       emitted as a diagnostic.
 *
 * These tests are RED before the fixes; they go GREEN after.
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
        // Bridge unavailable -> fallback returns the assembled code untouched,
        // exactly like every captured debug report (engine: fallback).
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

/** Balanced braces/brackets/parens ignoring quotes — the repair must NOT leave
 * the assembled code with a structural imbalance (the delta=1 symptom). */
function isBalanced(code: string): boolean {
  let b = 0
  let p = 0
  let q = 0
  let quote: string | null = null
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if (ch === '{') b += 1
    else if (ch === '}') b -= 1
    else if (ch === '[') p += 1
    else if (ch === ']') p -= 1
    else if (ch === '(') q += 1
    else if (ch === ')') q -= 1
  }
  return b === 0 && p === 0 && q === 0 && quote === null
}

// ---------------------------------------------------------------------------
// B2 — prose tail is NOT absorbed as code when the head is truncated (ts/tsx)
// ---------------------------------------------------------------------------

describe('B2 — truncated head does not absorb the prose tail as code', () => {
  it('tsx 12-53: truncated `{paretoPoints.length > 0 ? (` head, prose tail stays out of code', async () => {
    // Exact shape of debug report vexel-repair-debug-tsx-2026-12-04T12-53-32-666Z.html:
    // head = `{paretoPoints.length > 0 ? (` then a <div data-testid="pareto-scatter">,
    // followed by natural-language prose ("`pareto-scatter` only renders when...").
    // Pre-fix the prose was spliced into record.code, giving {=3, }=2, delta=1.
    fallbackBridge()
    const head = '{paretoPoints.length > 0 ? ('
    const cardHtml =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_B2_TSX1" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">tsx</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    // The spilled sibling is the prose explanation (NOT code content of an open
    // string/template literal — there is no open quote/backtick here, only an
    // unbalanced `{`/`(` from the truncated expression).
    const prose =
      '<div class="n6owBd awi2gc" data-sfc-cp="">' +
      '`pareto-scatter` only renders when paretoPoints.length is greater than zero. ' +
      'When WhatsNewModal navigates to /results the OptimizerModal opens with no points.' +
      '</div>'
    makeTurn(cardHtml, prose)

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_B2_TSX1"]')!
    const record = getRepairedCodeForContainer(card)
    // The prose sibling MUST remain in the DOM (it was force-absorbed+deleted
    // pre-fix, splicing its text into record.code). Post-fix the prose is a real
    // sibling boundary, not code content.
    const proseEl = document.querySelector('.n6owBd.awi2gc')
    expect(proseEl).not.toBeNull()
    expect(proseEl?.textContent).toContain('only renders when')
    // And no broken record was created: if a record exists, its code must NOT
    // contain the prose and must be structurally balanced (no delta=1).
    if (record) {
      expect(record.code).not.toContain('only renders when')
      expect(record.code).not.toContain('WhatsNewModal')
      expect(isBalanced(record.code)).toBe(true)
    }
    clearBridge()
  })

  it('ts 12-56: truncated `if (found !== null) {` head, prose tail stays out of code', async () => {
    // Exact shape of debug report vexel-repair-debug-ts-2026-12-04T12-56-23-680Z.html:
    // head ends mid-function (`const rect = found.getBoundingClientRect();` after an
    // open `if (found !== null) {`), then a long prose explanation was absorbed,
    // giving {=1, }=0, delta=1.
    fallbackBridge()
    const head = [
      '      const found = document.querySelector(selector);',
      '      if (found !== null) {',
      '        resolve(found);',
      '        return;',
      '        const rect = found.getBoundingClientRect();',
    ].join(nl)
    const cardHtml =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_B2_TS1" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">ts</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    const prose =
      '<div class="n6owBd awi2gc" data-sfc-cp="">' +
      '`resolve(found); return;` was still above `getBoundingClientRect` so the wait returned early.' +
      '</div>'
    makeTurn(cardHtml, prose)

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_B2_TS1"]')!
    const record = getRepairedCodeForContainer(card)
    // The prose sibling MUST remain in the DOM (pre-fix it was force-absorbed into
    // record.code, leaving {=1, }=0, delta=1).
    const proseEl = document.querySelector('.n6owBd.awi2gc')
    expect(proseEl).not.toBeNull()
    expect(proseEl?.textContent).toContain('was still above')
    if (record) {
      expect(record.code).not.toContain('was still above')
      expect(isBalanced(record.code)).toBe(true)
    }
    clearBridge()
  })
})

// ---------------------------------------------------------------------------
// B3 — a closed bash heredoc (unbalanced-brace body) does not merge a 2nd card
// ---------------------------------------------------------------------------

describe('B3 — closed bash heredoc with HTML body does not merge a separate card', () => {
  it('bash 18-37: closed heredoc + distinct Script-2 card stays separate', async () => {
    // Exact shape of debug report vexel-repair-debug-bash-2026-12-04T18-37-22-942Z.html:
    // Script 1 = `cat << 'EOF' > /tmp/icons-v3-sheet.html` ... HTML body with <div>/{{ }} ...
    // `EOF`. Script 2 is a SEPARATE code card beginning `# Script 2 / 3` +
    // `cat > /tmp/icons-v3-sheet.html`. Pre-fix, because the HTML heredoc body has
    // unbalanced braces, hasUnclosedCodeDelimiter flagged Script 1 "still open" and
    // Script 2 was force-merged into Script 1's tail (its `cat >` line injected
    // mid-stream and the SVG body flattened to plain labels).
    fallbackBridge()
    // Script 1 = a LONG (>= TRUNCATION_MIN_CHARS) closed bash heredoc whose
    // HTML/CSS body has UNBALANCED braces (the `repeat(6, minmax(0, 1fr);` drops a
    // `)`). The heredoc marker EOF closes, so the block is structurally closed,
    // but pre-fix hasUnclosedCodeDelimiter counted the body braces as code and
    // flagged it "still open" — so the distinct Script-2 card below was force-
    // merged into Script 1's tail (its `cat >` injected mid-stream and the SVG
    // body flattened to plain labels). Mirrors debug report 18-37.
    const padding = Array.from({ length: 90 }, (_, i) => '  icon' + i + ' = ' + i).join(nl)
    const script1 = [
      "cat << 'EOF' > /tmp/icons-v3-sheet.html",
      '  .grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr); }',
      padding,
      'EOF',
      'echo generated sheet 1',
    ].join(nl)
    const card1 =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_B3_S1" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">bash</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      script1 +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    // A DISTINCT second code card (Script 2) — its own <pre><code>, not a spilled
    // [data-sfc-cp] sibling of card 1. Pre-fix it was force-merged into card 1's
    // tail because card 1's heredoc body was mis-flagged "still open".
    const script2 = [
      '# Script 2 / 3',
      'cat > /tmp/icons-v3-sheet.html',
      'PrattTrussIcon',
      'EOF',
    ].join(nl)
    const card2 =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_B3_S2" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">bash</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      script2 +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    makeTurn(card1, card2)

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 160))

    const s1 = document.querySelector<HTMLElement>('[data-hveid="CARD_B3_S1"]')!
    const s2 = document.querySelector<HTMLElement>('[data-hveid="CARD_B3_S2"]')!
    const rec1 = getRepairedCodeForContainer(s1)
    // Script 1 entered the absorption loop (it is long), but as a CLOSED heredoc
    // it must NOT pull Script 2's text into its tail:
    if (rec1) {
      expect(rec1.code).not.toContain('# Script 2 / 3')
      expect(rec1.code).not.toContain('PrattTrussIcon')
    }
    // Script 2 must remain its own DISTINCT card in the DOM (not deleted / absorbed
    // into card 1). Pre-fix it was force-merged and removed.
    expect(s2.isConnected).toBe(true)
    expect(s2.querySelector('pre code')?.textContent).toContain('# Script 2 / 3')
    clearBridge()
  })
})

// ---------------------------------------------------------------------------
// B4 — unbalanced post-repair output carries a local diagnostic (not [])
// ---------------------------------------------------------------------------

describe('B4 — unbalanced post-repair output emits a local diagnostic', () => {
  it('reports a brace-balance diagnostic when the repair leaves braces unbalanced', async () => {
    // Mirrors the delta=1 reports (ts 12-56, ts 13-57, tsx 12-53, tsx 12-58): the
    // fallback bridge returns the assembled code untouched, and that code is
    // structurally unbalanced. Pre-fix record.diagnostics is undefined (serialized
    // as `[]` in the debug report). Post-fix a local vexel-repair diagnostic must
    // be present so the corruption is observable.
    fallbackBridge()
    // A spilled CODE sibling closes only the inner `if` (a single `}`) but NOT the
    // function, so the assembled+repaired code is structurally unbalanced
    // (delta=1: one `{` from the function is never closed). Pre-fix the record
    // carried `Diagnostics: []`; post-fix a local vexel-repair brace diagnostic
    // MUST be present.
    const head = [
      'export function f() {',
      ...Array.from({ length: 200 }, (_, i) => '  const v' + i + ' = ' + i + ';'),
      '  if (true) {',
    ].join(nl)
    const cardHtml =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_B4" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">tsx</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    // Spilled CODE sibling: closes only the inner if — the function brace stays open.
    const spilled = '<div class="n6owBd awi2gc" data-sfc-cp="">  }</div>'
    makeTurn(cardHtml, spilled)

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 160))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_B4"]')!
    const record = getRepairedCodeForContainer(card)
    expect(record).toBeDefined()
    const diags = [
      ...(record?.diagnostics ?? []),
      ...(record?.diagnostic ? [record.diagnostic] : []),
    ]
    // The repaired code is structurally unbalanced (function brace never closed),
    // so a local vexel-repair brace-balance diagnostic MUST be present — the debug
    // report must no longer show `Diagnostics: []` for a delta != 0 card.
    expect(isBalanced(record?.code || '')).toBe(false)
    expect(diags.length).toBeGreaterThan(0)
    expect(diags.some((d) => /vexel-repair/i.test(d.tool))).toBe(true)
    expect(diags.some((d) => /unbalanced/i.test(d.message))).toBe(true)
    clearBridge()
  })

  it('does NOT emit a brace diagnostic for balanced post-repair output', async () => {
    // Counter-test (zero false positives): a clean, closed block must NOT get a
    // spurious brace-balance diagnostic even on the fallback path.
    fallbackBridge()
    const head = ['export function f() {', '  return 1', '}'].join(nl)
    const cardHtml =
      '<div class="BpxUDf aiModeUiCodeBlock__Container" data-hveid="CARD_B4_CLEAN" data-sfc-cp="">' +
      '<div><div class="a2TNg"><div class="GlO4G">ts</div></div>' +
      '<div class="PGvq2d"><pre><code>' +
      head +
      '</code></pre></div></div>' +
      '<div class="iMHp6c"><div class="ZIumpf">Caution</div><div class="YHsVn"><button aria-label="Copier">Copy</button></div></div>' +
      '</div>'
    makeTurn(cardHtml)

    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 120))

    const card = document.querySelector<HTMLElement>('[data-hveid="CARD_B4_CLEAN"]')!
    const record = getRepairedCodeForContainer(card)
    // Clean closed block is not repaired at all (no truncation):
    if (record) {
      const diags = [
        ...(record.diagnostics ?? []),
        ...(record.diagnostic ? [record.diagnostic] : []),
      ]
      expect(diags.filter((d) => /brace|balanc|unbalanc/i.test(d.message))).toHaveLength(0)
    }
    clearBridge()
  })
})
