/**
 * M103 (milestones/M103.md) — the security-model explainer pin.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Security model explainer for users."
 *
 * The committed docs/companion/security-model.md must equal the
 * module-rendered bytes; the enforcement table inside is generated from
 * the real core tables so user-facing prose cannot outlive the code.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AUDITED_METHODS, POLICY_ENFORCED_METHODS } from '@vexel/core'
import {
  renderAuditedReadMethods,
  renderSecurityModelMarkdown,
  renderSecurityModelTable,
} from '../src/security-doc.ts'

describe('M103 security model explainer ("Security model explainer for users.")', () => {
  it('renders one table row per policy-enforced method, with honest risk labels', () => {
    const table = renderSecurityModelTable()
    expect(table[0]).toBe('| Wire method | Grant gate | Risk label | Audit |')
    expect(table.length - 2).toBe(POLICY_ENFORCED_METHODS.length)
    for (const [index, method] of POLICY_ENFORCED_METHODS.entries()) {
      expect(table[index + 2]).toContain('`' + method + '`')
    }
    // exec-power rows label themselves high.
    const commandsRow = table.find((row) => row.includes('`commands.run`'))!
    expect(commandsRow).toContain(' high ')
  })

  it('lists the audited read-shaped methods from the real AUDITED_METHODS table', () => {
    const reads = renderAuditedReadMethods().split(', ')
    const enforced = new Set(POLICY_ENFORCED_METHODS as readonly string[])
    const expected = (AUDITED_METHODS as readonly string[]).filter((m) => !enforced.has(m))
    expect(reads.map((m) => m.slice(1, -1))).toEqual(expected)
  })

  it('pins the committed docs/companion/security-model.md against the renderer (docs-match-code)', () => {
    const docsPath = path.resolve(import.meta.dirname, '../../../docs/companion/security-model.md')
    const docs = fs.readFileSync(docsPath, 'utf8')
    expect(docs).toBe(renderSecurityModelMarkdown())
  })
})
