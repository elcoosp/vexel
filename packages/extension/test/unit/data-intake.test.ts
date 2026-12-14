/**
 * data-intake — the M134 attach transform tests (unit).
 *
 * Pins (milestones/M134.md, quoted verbatim):
 *   - "Attach tabular data as schema + sample + statistics instead of
 *     raw dumps" → an over-budget CSV answers the summary payload; a
 *     small clean CSV within the budget answers raw (the M48 path
 *     unchanged).
 *   - "Raw data ... risks leaking records" → flagged columns ride the
 *     redaction plan in EVERY summary payload — even when the raw file
 *     would have fit the budget, a PII-flagged CSV summarizes with the
 *     redacted sample instead of leaking the column raw.
 *   - Reliability: a malformed tabular file degrades to raw (the attach
 *     never breaks on bad input).
 */
import { describe, expect, it } from 'vitest'
import { planTabularAttach } from '../../src/features/data-intake'

function csv(rows: readonly string[]): string {
  return rows.join('\n')
}

describe('M134 tabular attach decision (scope: "Summary format and preview.")', () => {
  it('answers raw for non-tabular files (the M48 text path unchanged)', async () => {
    const plan = await planTabularAttach({ name: 'notes.md', text: 'hello', tokenBudget: 1000 })
    expect(plan).toEqual({ mode: 'raw' })
  })

  it('summarizes an over-budget CSV into the schema+stats+sample payload', async () => {
    const rows = ['id,name,amount']
    for (let i = 0; i < 5000; i += 1) rows.push(String(i) + ',Ada,' + String(i) + '.5')
    const text = csv(rows)
    const plan = await planTabularAttach({ name: 'sales.csv', text, tokenBudget: 500 })
    if (plan.mode !== 'summary') throw new Error('expected summary mode')
    expect(plan.payload).toContain('sales.csv')
    expect(plan.payload).toContain('**Rows:** 5000')
    expect(plan.rawTokens).toBeGreaterThan(plan.summaryTokens)
  })

  it('answers raw for a small clean CSV within the budget', async () => {
    const plan = await planTabularAttach({
      name: 'tiny.csv',
      text: csv(['id,name', '1,Ada']),
      tokenBudget: 100_000,
    })
    expect(plan).toEqual({ mode: 'raw' })
  })

  it('redacts flagged columns even when the raw file fits the budget', async () => {
    const plan = await planTabularAttach({
      name: 'leaky.csv',
      text: csv(['id,notes', '1,aws_key AKIAIOSFODNN7EXAMPLE']),
      tokenBudget: 100_000,
    })
    if (plan.mode !== 'summary') throw new Error('expected summary mode for a leaky file')
    expect(plan.redactedColumns).toEqual(['notes'])
    expect(plan.payload).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(plan.payload).toContain('⚠')
  })

  it('degrades malformed tabular input to raw', async () => {
    const plan = await planTabularAttach({
      name: 'broken.ndjson',
      text: 'not json at all',
      tokenBudget: 100_000,
    })
    expect(plan).toEqual({ mode: 'raw' })
  })
})
