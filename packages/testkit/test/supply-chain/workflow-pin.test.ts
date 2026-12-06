/**
 * M22 (milestones/M22.md) — workflow action pinning gate.
 *
 * Acceptance criterion pinned (quoted from the milestone):
 * - "CI fails on unpinned action or high-severity advisory."
 * Test plan: "CI self-test with an intentionally unpinned action fixture."
 *
 * PAT-11 (the audit finding behind this milestone): unpinned `uses:` refs
 * (`@v4`, `@main`, `@latest`) let a compromised action repository push
 * arbitrary code into CI. Every `uses:` must be a 40-hex commit SHA.
 */
import { describe, expect, it } from 'vitest'
import { checkWorkflowPinning, type WorkflowFile } from '../../src/supply-chain/workflow-pin.ts'

const PINNED = `name: OK
on: [push]
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4
      - uses: pnpm/action-setup@fc06bc1257f339d1d5d8b3a19a8cae5388b55320 # v5
        with:
          version: 12
`

function wf(path: string, content: string): WorkflowFile {
  return { path, content }
}

describe('M22 — checkWorkflowPinning', () => {
  it('a fully pinned workflow produces no violations', () => {
    expect(checkWorkflowPinning([wf('.github/workflows/ci.yml', PINNED)])).toEqual([])
  })

  it('flags tag-pinned and branch-pinned actions with line numbers', () => {
    const violations = checkWorkflowPinning([
      wf(
        '.github/workflows/ci.yml',
        [
          'jobs:',
          '  a:',
          '    steps:',
          '      - uses: actions/checkout@v4',
          '      - uses: actions/setup-node@main',
        ].join('\n')
      ),
    ])
    expect(violations).toHaveLength(2)
    expect(violations[0]).toMatchObject({
      workflow: '.github/workflows/ci.yml',
      action: 'actions/checkout',
      ref: 'v4',
      line: 4,
    })
    expect(violations[1]).toMatchObject({ action: 'actions/setup-node', ref: 'main', line: 5 })
  })

  it('ignores local composite actions (uses: ./...) and docker:// refs', () => {
    const content = [
      'jobs:',
      '  a:',
      '    steps:',
      '      - uses: ./.github/actions/local-helper',
      '      - uses: docker://alpine:3.19',
    ].join('\n')
    expect(checkWorkflowPinning([wf('ci.yml', content)])).toEqual([])
  })

  it('the self-test fixture with an intentionally unpinned action fails (test plan)', () => {
    const fixture = wf('fixture-unpinned.yml', 'steps:\n  - uses: evil/action@latest\n')
    const violations = checkWorkflowPinning([fixture])
    expect(violations).toHaveLength(1)
    expect(violations[0]).toMatchObject({ action: 'evil/action', ref: 'latest' })
  })

  it('pins must be full 40-hex SHAs, not abbreviated ones', () => {
    const violations = checkWorkflowPinning([
      wf('ci.yml', 'steps:\n  - uses: actions/checkout@11bd7190\n'),
    ])
    expect(violations).toHaveLength(1)
    expect(violations[0]?.reason).toMatch(/40-hex/i)
  })
})
