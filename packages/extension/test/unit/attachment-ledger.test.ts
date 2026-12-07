/**
 * M41 (milestones/M41.md) — Attachment manager panel: the pure ledger.
 *
 * M41.md scope lines pinned here (quoted verbatim):
 *   "Panel anchored to the composer with list, per-item size/tokens/secret
 *    status."
 *   "Total budget meter with warnings."
 *   "Rename and reorder where the host allows, else re-attach."
 *
 * M41.md acceptance criteria pinned here (quoted verbatim):
 *   - "Totals accurate within ±5%." ← the totals test below (the token
 *     model is the shared len/4 stub, so the panel total matches the
 *     composer-visible math exactly; the ±5% bar is pinned as a ratio).
 *   - "Removing in the panel removes the real attachment." ← DOM side,
 *     test/dom/attachment-panel.test.ts.
 *
 * PURE module (no DOM beyond the inert chip handle type): the aggregation,
 * totals math, secret-status mapping and reorder algebra stay headless.
 * The panel (`features/attachment-panel.ts`) renders this ledger; the
 * adapter (`adapters/google-ai-mode`) feeds its host-chip half.
 */
import { describe, expect, it } from 'vitest'
import { estimateTokens } from '@vexel/core'
import {
  BUDGET_WARN_RATIO,
  buildAttachmentLedger,
  reorderNames,
  type LedgerInputChip,
  type LedgerInputFile,
} from '../../src/features/attachment-ledger'
import type { SiteAdapter } from '../../src/adapters/types'

function chip(name: string | null): LedgerInputChip {
  const root = { isConnected: true } as unknown as HTMLElement
  return { name, root, removeControl: null }
}

describe('M41 — the ledger aggregates both attachment sources', () => {
  const files: LedgerInputFile[] = [
    { name: 'paste-code-python-3f2a1b9c.py', bytes: 4096, content: 'print(1)\n' },
    { name: 'notes.txt', bytes: 800, content: null },
  ]
  const chips = [chip('blob.bin'), chip(null)]

  it('file-input items come first, chips after, with stable ids', () => {
    const ledger = buildAttachmentLedger(files, chips, { tokenBudget: 60_000, scanMode: 'warn' })
    expect(ledger.items.map((i) => i.source)).toEqual([
      'file-input',
      'file-input',
      'host-chip',
      'host-chip',
    ])
    expect(ledger.items.map((i) => i.id)).toEqual([
      'input:paste-code-python-3f2a1b9c.py',
      'input:notes.txt',
      'chip:0',
      'chip:1',
    ])
  })

  it('dedupes by name — the file-input entry (content known) wins', () => {
    const both: LedgerInputFile[] = [{ name: 'same.txt', bytes: 10, content: 'hi' }]
    const same = [chip('same.txt')]
    const ledger = buildAttachmentLedger(both, same, { tokenBudget: 60_000, scanMode: 'warn' })
    expect(ledger.items).toHaveLength(1)
    expect(ledger.items[0]?.source).toBe('file-input')
  })

  it('renameable/reorderable only where the host allows (M41: "else re-attach")', () => {
    const ledger = buildAttachmentLedger(files, chips, { tokenBudget: 60_000, scanMode: 'warn' })
    expect(
      ledger.items.every((i) => (i.source === 'file-input' ? i.renameable && i.reorderable : true))
    ).toBe(true)
    expect(
      ledger.items.every((i) => (i.source === 'host-chip' ? !i.renameable && !i.reorderable : true))
    ).toBe(true)
    // removeable: input-backed always; a chip without a remove control is not
    expect(ledger.items[0]?.removeable).toBe(true)
    expect(ledger.items[2]?.removeable).toBe(false)
  })
})

describe('M41 — "Totals accurate within ±5%"', () => {
  it('totals.tokens matches the shared token model exactly (hint parity)', () => {
    const many: LedgerInputFile[] = [
      { name: 'a.py', bytes: 4000, content: 'x'.repeat(4000) },
      { name: 'b.txt', bytes: 800, content: null },
    ]
    const ledger = buildAttachmentLedger(many, [], { tokenBudget: 60_000, scanMode: 'warn' })
    // M42: the shared model is the calibrated estimator with the file-name
    // hint; the ledger must not run a second opinion.
    const expected = estimateTokens('x'.repeat(4000), 'a.py') + Math.max(1, Math.round(800 / 4))
    expect(ledger.totals.tokens).toBe(expected)
    expect(ledger.totals.bytes).toBe(4800)
    expect(ledger.totals.count).toBe(2)
  })

  it('a mixed ledger matches the shared calibrated model (one formula, no second opinion)', () => {
    // The M41 ±5% bar pinned ledger-vs-stub parity; M42 keeps the property
    // as ledger-vs-calibrated-model — the accuracy bar against the gpt2
    // references lives in packages/core/test/tokens.test.ts.
    const known = 'word '.repeat(1000)
    const ledger = buildAttachmentLedger([{ name: 'known.md', bytes: 5000, content: known }], [], {
      tokenBudget: 60_000,
      scanMode: 'warn',
    })
    expect(ledger.totals.tokens).toBe(estimateTokens(known, 'known.md'))
  })
})

describe('M42 — "thresholds configurable per model assumption" + Worker deferral', () => {
  const file = (name: string, content: string): LedgerInputFile[] => [
    { name, bytes: content.length, content },
  ]

  it('warnRatio moves the warning line (default stays 0.8)', () => {
    const budget = 1000
    // 500 x-chars ≈ 1 + ceil(491/4) = 124 tokens = 12.4% of the budget.
    const content = 'x'.repeat(500)
    const strict = buildAttachmentLedger(file('a.txt', content), [], {
      tokenBudget: budget,
      scanMode: 'warn',
      warnRatio: 0.1,
    })
    expect(strict.totals.warn).toBe(true)
    const lenient = buildAttachmentLedger(file('a.txt', content), [], {
      tokenBudget: budget,
      scanMode: 'warn',
      warnRatio: 0.5,
    })
    expect(lenient.totals.warn).toBe(false)
    // The stored threshold rides the totals so refinements keep it.
    expect(strict.totals.warnRatio).toBe(0.1)
    expect(lenient.totals.warnRatio).toBe(0.5)
    expect(BUDGET_WARN_RATIO).toBe(0.8)
  })

  it('calibrationFactor scales the counted tokens', () => {
    const content = 'export const value = "literal"\n'.repeat(20)
    const base = buildAttachmentLedger(file('mod.ts', content), [], {
      tokenBudget: 60_000,
      scanMode: 'warn',
    })
    const biased = buildAttachmentLedger(file('mod.ts', content), [], {
      tokenBudget: 60_000,
      scanMode: 'warn',
      calibrationFactor: 1.5,
    })
    expect(biased.totals.tokens).toBe(Math.round(base.totals.tokens * 1.5))
  })

  it('deferTokensOverBytes defers big items and tokenOverrides land the exact count', () => {
    const content = 'x'.repeat(250_000) // over the 200 kB threshold
    const deferred = buildAttachmentLedger(file('big.ts', content), [], {
      tokenBudget: 60_000,
      scanMode: 'warn',
      deferTokensOverBytes: 200_000,
    })
    expect(deferred.items[0]?.tokensPending).toBe(true)
    // The placeholder is the byte-ratio formula, NOT a silent second opinion.
    expect(deferred.items[0]?.tokens).toBe(Math.max(1, Math.round(250_000 / 4)))
    const refined = buildAttachmentLedger(file('big.ts', content), [], {
      tokenBudget: 60_000,
      scanMode: 'warn',
      deferTokensOverBytes: 200_000,
      tokenOverrides: new Map([['input:big.ts', estimateTokens(content, 'big.ts')]]),
    })
    expect(refined.items[0]?.tokensPending).toBe(false)
    expect(refined.items[0]?.tokens).toBe(estimateTokens(content, 'big.ts'))
    expect(refined.totals.tokens).toBe(refined.items[0]?.tokens)
  })
})

describe('M41 — "Total budget meter with warnings"', () => {
  it('warn at >80% and over at >100% of the context token budget', () => {
    const budget = 1000
    const file = (content: string): LedgerInputFile[] => [
      { name: 'a.txt', bytes: content.length, content },
    ]
    const under = buildAttachmentLedger(file('x'.repeat(500)), [], {
      tokenBudget: budget,
      scanMode: 'warn',
    })
    expect(under.totals.warn).toBe(false)
    expect(under.totals.over).toBe(false)
    // 3400 chars ≈ 850 tokens = 85% of the 1000-token budget.
    const warn = buildAttachmentLedger(file('x'.repeat(3400)), [], {
      tokenBudget: budget,
      scanMode: 'warn',
    })
    expect(warn.totals.warn).toBe(true)
    expect(warn.totals.over).toBe(false)
    // 4200 chars ≈ 1050 tokens = over the budget.
    const over = buildAttachmentLedger(file('x'.repeat(4200)), [], {
      tokenBudget: budget,
      scanMode: 'warn',
    })
    expect(over.totals.over).toBe(true)
    expect(BUDGET_WARN_RATIO).toBe(0.8)
  })
})

describe('M41 — per-item secret status (the M18 engine, same decision)', () => {
  it('content-known items scan; host chips report unknown', () => {
    const files: LedgerInputFile[] = [
      {
        name: 'leak.txt',
        bytes: 60,
        content: 'aws_access_key_id = AKIAIOSFODNN7EXAMPLE',
      },
      { name: 'safe.txt', bytes: 12, content: 'nothing here' },
    ]
    const ledger = buildAttachmentLedger(files, [chip('blob.bin')], {
      tokenBudget: 60_000,
      scanMode: 'warn',
    })
    expect(ledger.items[0]?.secretStatus).toBe('findings')
    expect(ledger.items[0]?.findingsCount ?? 0).toBeGreaterThan(0)
    expect(ledger.items[1]?.secretStatus).toBe('clean')
    expect(ledger.items[2]?.secretStatus).toBe('unknown')
  })

  it('scanMode off keeps every content-known item clean', () => {
    const ledger = buildAttachmentLedger(
      [{ name: 'leak.txt', bytes: 60, content: 'aws_access_key_id = AKIAIOSFODNN7EXAMPLE' }],
      [],
      { tokenBudget: 60_000, scanMode: 'off' }
    )
    expect(ledger.items[0]?.secretStatus).toBe('clean')
  })
})

describe('M41 — reorder where the host allows', () => {
  it('reorderNames moves one input-backed file and keeps the rest stable', () => {
    expect(reorderNames(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c'])
    expect(reorderNames(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b'])
  })

  it('out-of-range moves are no-ops (never a dropped file)', () => {
    expect(reorderNames(['a', 'b'], -1, 0)).toEqual(['a', 'b'])
    expect(reorderNames(['a', 'b'], 0, 5)).toEqual(['a', 'b'])
  })
})

describe('M41 — the adapter attachment API (optional, degrading)', () => {
  it('features degrade when the adapter predates the M41 seam', () => {
    // A pre-M41 adapter (test doubles all over the repo) has no methods —
    // optional members keep the M7 contract backward compatible.
    const legacy = { id: 'google-ai-mode' } as unknown as SiteAdapter
    expect(legacy.attachments).toBeUndefined()
    expect(legacy.removeAttachment).toBeUndefined()
  })
})
