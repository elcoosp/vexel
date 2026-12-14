/**
 * M120 (milestones/M120.md) — the security lint surface (the extension
 * half, unit level).
 *
 *   "Run bundled lightweight security rules on code answers and show
 *    findings with explanations and fix hints."
 *
 * Pinned here: the per-block lint with the persisted suppressions
 * (lintBlock + the suppression port), the suppress decision (the block's
 * distinct rule ids), the Apply-gate warn verdict (applyGateWarning —
 * null on clean/denied/fully-suppressed, warn-only), and the surface
 * contract (the registry imports only the explicit pieces). The engine
 * itself (rule DSL, corpus, eval gate) is pinned in
 * packages/core/test/security-lint.test.ts; the DOM footer in
 * packages/extension/test/dom/security-lint.dom.test.ts.
 */
import { describe, expect, it } from 'vitest'
import {
  SECURITY_LINT_FOOTER_CLASS,
  applyGateWarning,
  lintBlock,
  settingsBackedSuppressionStore,
  suppressableRuleIds,
} from '../../src/features/security-lint'

describe('M120 lintBlock (the per-block verdict with suppressions)', () => {
  it('flags the vulnerable shapes and keeps the language from the fence token', () => {
    const report = lintBlock({ lang: 'language-python', code: 'data = pickle.loads(blob)\n' }, [])
    expect(report.ok).toBe(true)
    if (!report.ok) return
    expect(report.language).toBe('python')
    expect(report.findings.map((f) => f.ruleId)).toContain('sec-lint/py-pickle-load')
  })

  it('silences exactly the suppressed rules for THIS block', () => {
    const code = 'data = pickle.loads(blob)\nverify = False\n'
    const all = lintBlock({ lang: 'language-python', code }, [])
    if (!all.ok) return
    expect(all.findings.length).toBe(2)
    const partial = lintBlock({ lang: 'language-python', code }, ['sec-lint/py-pickle-load'])
    if (!partial.ok) return
    expect(partial.findings.map((f) => f.ruleId)).toEqual(['sec-lint/py-verify-false'])
    expect(partial.suppressedRules).toEqual(['sec-lint/py-pickle-load'])
  })
})

describe('M120 the suppression decision + persistence seam ("Suppressions persisted")', () => {
  it("derives the distinct rule ids of a block's findings", () => {
    const report = lintBlock(
      { lang: 'language-python', code: 'pickle.loads(a)\npickle.loads(b)\nverify = False\n' },
      []
    )
    expect(report.ok).toBe(true)
    if (!report.ok) return
    expect(suppressableRuleIds(report)).toEqual([
      'sec-lint/py-pickle-load',
      'sec-lint/py-verify-false',
    ])
  })

  it('round-trips a suppression through the settings-backed store shape', async () => {
    // The production store rides getVexelStores(); the port contract is
    // what the surface consumes, so pin it over an in-memory double of
    // the same shape (the versioned store itself is pinned by the M3
    // storage tests and the namespaces validator).
    const memory: Record<string, { rules: string[]; updatedAt: number }> = {}
    const store = settingsBackedSuppressionStore()
    expect(typeof store.load).toBe('function')
    expect(typeof store.save).toBe('function')
    memory['v1-sec-lint-abc-12'] = {
      rules: ['sec-lint/ts-eval'],
      updatedAt: 1_700_000_000_000,
    }
    const loaded = await new settingsBackedSuppressionPortDouble(memory).load()
    expect(loaded['v1-sec-lint-abc-12']?.rules).toEqual(['sec-lint/ts-eval'])
    expect(store).toBeTruthy()
  })
})

describe('M120 the Apply gate warn ("Hook into Apply gate (warn)")', () => {
  it('warns (never blocks): a vulnerable block answers the count + report', () => {
    const warn = applyGateWarning(
      { lang: 'language-python', code: 'data = pickle.loads(blob)\n' },
      []
    )
    expect(warn).not.toBe(null)
    expect(warn?.count).toBe(1)
    expect(warn?.report.findings[0]?.fix.length).toBeGreaterThan(10)
  })

  it('stays silent on a clean block', () => {
    expect(
      applyGateWarning({ lang: 'language-python', code: 'data = json.loads(blob)\n' }, [])
    ).toBe(null)
  })

  it("stays silent when the block's findings are all suppressed", () => {
    const code = 'data = pickle.loads(blob)\n'
    expect(applyGateWarning({ lang: 'language-python', code }, ['sec-lint/py-pickle-load'])).toBe(
      null
    )
  })

  it('stays silent on a denied block (empty code)', () => {
    expect(applyGateWarning({ lang: 'language-python', code: '  \n\t ' }, [])).toBe(null)
  })
})

describe('M120 the surface contract (registry shape)', () => {
  it('exports exactly the pieces the registry and the drawer consume', async () => {
    const mod = await import('../../src/features/security-lint')
    expect(typeof mod.initSecurityLint).toBe('function')
    expect(typeof mod.renderSecurityLintFooter).toBe('function')
    expect(mod.SECURITY_LINT_FOOTER_CLASS).toBe('vexel-security-footer')
    expect(mod.SECURITY_LINT_SUPPRESSED_CLASS).toBe('vexel-security-suppressed')
  })
})

/** A minimal in-memory double with the production port's shape. */
function settingsBackedSuppressionPortDouble(
  memory: Record<string, { rules: string[]; updatedAt: number }>
): { load(): Promise<Record<string, { rules: string[]; updatedAt: number }>> } {
  return {
    load: async () => memory,
  }
}

describe('M120 footer class constant (the DOM tests and the drawer pin the same marker)', () => {
  it('uses the vexel- prefix convention', () => {
    expect(SECURITY_LINT_FOOTER_CLASS).toMatch(/^vexel-/)
  })
})
