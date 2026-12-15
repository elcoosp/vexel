/**
 * M164 — JetBrains plugin (pure half).
 *
 * milestones/M164.md scope, quoted verbatim:
 *   - "Plugin using the companion protocol."
 *   - "Attach/apply flows with IDE diff UI."
 *   - "Compat across IDE versions."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Parity with VS Code integration core flows." — planJetBrainsFlows
 *     requires the SAME flow ids the M163 editor-bridge defines; a
 *     declared surface missing one refuses with the named ids.
 *   - "Works on IntelliJ, PyCharm, WebStorm." — JETBRAINS_TARGETS
 *     carries the three (plus the rest of the family) and
 *     resolveJetBrainsCompat resolves each.
 *   - "Passes plugin verifier." — planPluginVerifierChecks fails the
 *     verdict on any error-severity check, carries warnings named, and
 *     refuses unknown check ids (the verifier cannot smuggle an
 *     unreviewed check past the gate).
 *
 * "Plugin using the companion protocol" is structural: the session
 * target vocabulary (resolveIdeSessionTarget) unions the M163
 * EDITOR_TARGETS with the JetBrains targets — one wire surface, the IDE
 * identity is a validated target field, never a second protocol.
 */
import { describe, expect, it } from 'vitest'
import {
  JETBRAINS_REQUIRED_FLOWS,
  JETBRAINS_TARGETS,
  parseJetBrainsBuild,
  planIdeDiffPreview,
  planJetBrainsFlows,
  planPluginVerifierChecks,
  resolveIdeSessionTarget,
  resolveJetBrainsCompat,
} from '../src/jetbrains.ts'
import { planIdeApplyRequest } from '../src/editor-bridge.ts'

const NOW = 1_700_000_000_000

describe('M164 the JetBrains target vocabulary (acceptance: works on IntelliJ, PyCharm, WebStorm)', () => {
  it('carries the three pinned IDEs plus the family', () => {
    const ids = JETBRAINS_TARGETS.map((t) => t.id)
    expect(ids).toContain('intellij')
    expect(ids).toContain('pycharm')
    expect(ids).toContain('webstorm')
    for (const target of JETBRAINS_TARGETS) {
      expect(target.product.length).toBeGreaterThan(0)
      expect(Number.isInteger(target.minBuild)).toBe(true)
    }
  })

  it('resolves each declared target and refuses unknown ones', () => {
    for (const target of JETBRAINS_TARGETS) {
      const verdict = resolveJetBrainsCompat(target.id, '241.18034.55')
      expect(verdict).toMatchObject({ ok: true })
    }
    expect(resolveJetBrainsCompat('eclipse', '241.18034.55')).toMatchObject({
      ok: false,
      reason: 'unknown-target',
    })
  })
})

describe('M164 the build grammar (scope: compat across IDE versions)', () => {
  it('parses the <branch>.<build>[.<fix>] grammar', () => {
    expect(parseJetBrainsBuild('241.18034.55')).toMatchObject({
      ok: true,
      branch: 241,
      build: 18034,
      fix: 55,
    })
    expect(parseJetBrainsBuild('241.18034')).toMatchObject({ ok: true, branch: 241, build: 18034 })
  })

  it('refuses malformed builds', () => {
    for (const value of ['', 'abc', '241', '241..55', '241.18034.x', '99999.1']) {
      expect(parseJetBrainsBuild(value).ok).toBe(false)
    }
  })

  it('refuses a branch below the target minimum — named, for the verifier row', () => {
    expect(resolveJetBrainsCompat('intellij', '222.1.1')).toMatchObject({
      ok: false,
      reason: 'build-below-minimum',
    })
    expect(resolveJetBrainsCompat('intellij', '231.9100.1')).toMatchObject({ ok: true })
  })
})

describe('M164 the plugin verifier (acceptance: passes plugin verifier)', () => {
  it('passes a clean report and carries warnings named', () => {
    const planned = planPluginVerifierChecks({
      targetId: 'intellij',
      build: '241.18034.55',
      checks: [
        { id: 'api-compatibility', severity: 'warning', message: 'uses an API deprecated in 242' },
        { id: 'deprecated-api-usage', severity: 'warning', message: 'ActionManager.getAction' },
      ],
    })
    expect(planned).toMatchObject({ ok: true, verdict: 'pass', errors: 0 })
    if (planned.ok) expect(planned.rows).toHaveLength(2)
  })

  it('fails on any error-severity check — the gate', () => {
    const planned = planPluginVerifierChecks({
      targetId: 'intellij',
      build: '241.18034.55',
      checks: [{ id: 'api-compatibility', severity: 'error', message: 'calls a removed API' }],
    })
    expect(planned).toMatchObject({ ok: true, verdict: 'fail', errors: 1 })
  })

  it('synthesizes the since-build-coverage error below the target minimum', () => {
    const planned = planPluginVerifierChecks({
      targetId: 'intellij',
      build: '231.9100.1',
      declaredSinceBuild: 222,
      checks: [],
    })
    expect(planned).toMatchObject({ ok: true, verdict: 'fail' })
    if (planned.ok) {
      const synthesized = planned.rows.find((r) => r.id === 'since-build-coverage')
      expect(synthesized?.severity).toBe('error')
    }
  })

  it('refuses an unknown check id — no unreviewed check passes the gate', () => {
    const planned = planPluginVerifierChecks({
      targetId: 'intellij',
      build: '241.18034.55',
      checks: [{ id: 'my-own-check', severity: 'warning', message: 'x' }],
    })
    expect(planned).toMatchObject({ ok: false, reason: 'unknown-check' })
  })
})

describe('M164 the IDE diff UI plan (scope: attach/apply flows with IDE diff UI)', () => {
  const planned = planIdeApplyRequest(
    {
      workspaceRoot: '/work/demo',
      workspaceTrusted: true,
      files: [
        { path: 'src/a.ts', base: 'one\ntwo\n', head: 'one\ntwo changed\nthree\n' },
        { path: 'src/new.ts', base: '', head: 'new file\n' },
        { path: 'src/gone.ts', base: 'old\n', head: '' },
      ],
      summary: 'the fix',
    },
    NOW
  )

  it('renders one row per file with the change kind and line counts', () => {
    if (!planned.ok) throw new Error('planning failed')
    const preview = planIdeDiffPreview(planned.request)
    expect(preview.rows).toHaveLength(3)
    expect(preview.rows[0]).toMatchObject({
      path: 'src/a.ts',
      kind: 'modified',
      baseLines: 2,
      headLines: 3,
    })
    expect(preview.rows[1]).toMatchObject({
      path: 'src/new.ts',
      kind: 'added',
      baseLines: 0,
      headLines: 1,
    })
    expect(preview.rows[2]).toMatchObject({
      path: 'src/gone.ts',
      kind: 'deleted',
      baseLines: 1,
      headLines: 0,
    })
    expect(preview.rows[0]!.label).toContain('src/a.ts')
    expect(preview.rows[0]!.acceptLabel).toBe('Apply')
    expect(preview.rows[0]!.rejectLabel).toBe('Reject')
  })

  it('the accept path is the SAME confirmIdeApply gate (one ack discipline)', () => {
    if (!planned.ok) throw new Error('planning failed')
    const preview = planIdeDiffPreview(planned.request)
    expect(preview.confirmGate.requestId).toBe(planned.request.id)
    expect(preview.confirmGate.fingerprint).toBe(planned.request.fingerprint)
  })
})

describe('M164 flow parity (acceptance: parity with VS Code integration core flows)', () => {
  it('requires exactly the M163 core flow ids', () => {
    expect(JETBRAINS_REQUIRED_FLOWS).toEqual([
      'attach-selection',
      'attach-file',
      'attach-diagnostics',
      'attach-diff',
      'apply-ack',
      'workspace-sync',
    ])
  })

  it('the shipped surface passes with zero missing flows', () => {
    const planned = planJetBrainsFlows(JETBRAINS_REQUIRED_FLOWS)
    expect(planned).toMatchObject({ ok: true, missing: [] })
  })

  it('a surface missing a flow refuses with the named ids', () => {
    const planned = planJetBrainsFlows(['attach-selection', 'apply-ack'])
    expect(planned).toMatchObject({ ok: false, reason: 'parity-missing' })
    if (!planned.ok) {
      expect(planned.missing).toEqual([
        'attach-file',
        'attach-diagnostics',
        'attach-diff',
        'workspace-sync',
      ])
    }
  })

  it('an unknown declared flow id refuses (no invented flows)', () => {
    const planned = planJetBrainsFlows([...JETBRAINS_REQUIRED_FLOWS, 'auto-send'])
    expect(planned).toMatchObject({ ok: false, reason: 'unknown-flow' })
  })
})

describe('M164 the session target vocabulary (scope: plugin using the companion protocol)', () => {
  it('unions the VS Code family and the JetBrains targets over one wire', () => {
    expect(resolveIdeSessionTarget('vscode')).toMatchObject({ ok: true, family: 'vscode' })
    expect(resolveIdeSessionTarget('cursor')).toMatchObject({ ok: true, family: 'vscode' })
    expect(resolveIdeSessionTarget('intellij')).toMatchObject({ ok: true, family: 'jetbrains' })
    expect(resolveIdeSessionTarget('pycharm')).toMatchObject({ ok: true, family: 'jetbrains' })
    expect(resolveIdeSessionTarget('webstorm')).toMatchObject({ ok: true, family: 'jetbrains' })
    // M165 landed the terminal family, so emacs is a known editor now —
    // an id from NO family still refuses.
    expect(resolveIdeSessionTarget('textpad')).toMatchObject({
      ok: false,
      reason: 'unknown-editor',
    })
  })
})
