/**
 * M165 — Neovim, Emacs and Helix integrations via CLI/LSP-style protocol
 * (pure half).
 *
 * milestones/M165.md scope, quoted verbatim:
 *   - "Neovim Lua plugin; Emacs package; Helix recipes."
 *   - "Commands: attach selection, buffer, diagnostics, diff; apply
 *     patches."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Core attach/apply flows work in each editor." — for EACH of the
 *     three editors the five flows plan onto the SAME M146/M163 wire
 *     surface (planTerminalEditorCommand delegates to planIdeAttach —
 *     the wire calls are byte-identical), and the apply round trip
 *     acks through the SAME confirmIdeApply gate (id + fingerprint).
 *   - "Docs verified by scripted run." — this test IS the scripted
 *     run: every `vexel editor …` command line printed in
 *     docs/editor-integrations.md and editors/helix/recipes.md must
 *     parse fail-closed; a doc line the engine refuses fails the gate.
 *
 * The thin-client rule (the M163/M164 mitigation, kept structural):
 * "CLI/LSP-style protocol" means the editors shell out to the M146
 * `vexel` CLI over ONE companion socket — no second daemon, no second
 * wire vocabulary, no per-editor page code.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { confirmIdeApply, planIdeApplyRequest, planIdeAttach } from '../src/editor-bridge.ts'
import {
  TERMINAL_EDITOR_CLIENT_FILES,
  TERMINAL_EDITOR_COMMANDS,
  TERMINAL_EDITOR_FLOWS,
  TERMINAL_EDITOR_TARGETS,
  confirmTerminalApply,
  parseTerminalEditorArgv,
  planIdeSessionTargetAll,
  planTerminalApplyPatch,
  planTerminalEditorClients,
  planTerminalEditorCommand,
  planTerminalEditorFlows,
  resolveTerminalEditorTarget,
} from '../src/terminal-editors.ts'

const NOW = 1_700_000_000_000

const DIAGNOSTICS = [
  { severity: 'error', path: 'src/a.ts', line: 11, message: 'x is not defined', source: 'tsc' },
  { severity: 'warning', path: 'src/b.py', line: 3, message: 'unused import' },
] as const

describe('M165: the terminal editor targets (scope: "Neovim Lua plugin; Emacs package; Helix recipes")', () => {
  it('carries exactly the three editors with their client technologies', () => {
    const ids = TERMINAL_EDITOR_TARGETS.map((t) => t.id)
    expect(ids).toEqual(['nvim', 'emacs', 'helix'])
    expect(TERMINAL_EDITOR_TARGETS.map((t) => t.client)).toEqual([
      'lua-plugin',
      'elisp-package',
      'recipes',
    ])
    // "CLI/LSP-style protocol": every member speaks the one CLI contract.
    for (const target of TERMINAL_EDITOR_TARGETS) {
      expect(target.protocol).toBe('cli/v1')
    }
  })

  it('resolves each target fail-closed and refuses unknown editors', () => {
    for (const target of TERMINAL_EDITOR_TARGETS) {
      const verdict = resolveTerminalEditorTarget(target.id)
      expect(verdict.ok).toBe(true)
      if (verdict.ok) expect(verdict.target.id).toBe(target.id)
    }
    expect(resolveTerminalEditorTarget('vscode').ok).toBe(false)
    expect(resolveTerminalEditorTarget('').ok).toBe(false)
  })

  it('unions the session-target vocabulary over all three families (one wire surface)', () => {
    // The M163/M164 families still resolve (unbroken), the M165 family
    // resolves into the SAME vocabulary, unknowns refuse.
    expect(planIdeSessionTargetAll('vscode')).toEqual({
      ok: true,
      target: 'vscode',
      family: 'vscode',
    })
    expect(planIdeSessionTargetAll('intellij')).toEqual({
      ok: true,
      target: 'intellij',
      family: 'jetbrains',
    })
    expect(planIdeSessionTargetAll('nvim')).toEqual({
      ok: true,
      target: 'nvim',
      family: 'terminal',
    })
    expect(planIdeSessionTargetAll('emacs')).toEqual({
      ok: true,
      target: 'emacs',
      family: 'terminal',
    })
    expect(planIdeSessionTargetAll('helix')).toEqual({
      ok: true,
      target: 'helix',
      family: 'terminal',
    })
    expect(planIdeSessionTargetAll('notepad').ok).toBe(false)
  })
})

describe('M165: the command vocabulary (scope: "Commands: attach selection, buffer, diagnostics, diff; apply patches")', () => {
  it('declares exactly the five planned commands as the flow ids', () => {
    expect(TERMINAL_EDITOR_COMMANDS).toEqual([
      'attach-selection',
      'attach-buffer',
      'attach-diagnostics',
      'attach-diff',
      'apply-patch',
    ])
    expect(TERMINAL_EDITOR_FLOWS).toEqual(TERMINAL_EDITOR_COMMANDS)
  })
})

describe('M165 acceptance: "Core attach/apply flows work in each editor"', () => {
  it('plans the attach commands onto the byte-identical M163 wire calls', () => {
    const selection = {
      path: 'src/a.ts',
      start: { line: 2, character: 0 },
      end: { line: 8, character: 4 },
      text: 'const answer = 42\n',
    }
    const terminal = planTerminalEditorCommand('attach-selection', selection)
    const m163 = planIdeAttach('attach-selection', selection)
    expect(terminal.ok).toBe(true)
    expect(m163.ok).toBe(true)
    if (terminal.ok && m163.ok) {
      expect(terminal.wire).toEqual(m163.wire)
      expect(terminal.wire.method).toBe('automation.insert')
      expect((terminal.wire.params as Record<string, unknown>)['position']).toBe('append')
    }

    const diagnostics = { diagnostics: [...DIAGNOSTICS] }
    const terminalDiag = planTerminalEditorCommand('attach-diagnostics', diagnostics)
    const m163Diag = planIdeAttach('attach-diagnostics', diagnostics)
    expect(terminalDiag.ok && m163Diag.ok).toBe(true)
    if (terminalDiag.ok && m163Diag.ok) expect(terminalDiag.wire).toEqual(m163Diag.wire)

    const diff = { path: 'src/a.ts', mode: 'range', ref: 'v1.2.0' }
    const terminalDiff = planTerminalEditorCommand('attach-diff', diff)
    const m163Diff = planIdeAttach('attach-diff', diff)
    expect(terminalDiff.ok && m163Diff.ok).toBe(true)
    if (terminalDiff.ok && m163Diff.ok) expect(terminalDiff.wire).toEqual(m163Diff.wire)
  })

  it('maps attach-buffer onto the M163 selection wire with the full-buffer range', () => {
    const buffer = {
      path: 'src/buffer.py',
      text: 'import os\nimport sys\n\ndef main():\n    pass\n',
    }
    const plan = planTerminalEditorCommand('attach-buffer', buffer)
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.wire.method).toBe('automation.insert')
    const text = (plan.wire.params as Record<string, unknown>)['text'] as string
    expect(text).toContain('### Selection — src/buffer.py (L1-L5)')
    expect(text).toContain('```python')
    expect(text).toContain('def main():')
    if (plan.payloadTokens !== undefined) expect(plan.payloadTokens).toBeGreaterThan(0)
  })

  it('carries the M163 grammar guardrails into the terminal path', () => {
    // Telemetry-free diagnostics (the M163 discipline) — refused by name.
    const leaky = { diagnostics: [{ ...DIAGNOSTICS[0], machineId: 'm-123' }] }
    const refused = planTerminalEditorCommand('attach-diagnostics', leaky)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reason).toBe('telemetry-field-refused')
    // Unsafe paths refuse.
    expect(planTerminalEditorCommand('attach-buffer', { path: '../escape', text: 'x' }).ok).toBe(
      false
    )
    // Empty buffers refuse (a non-empty text is the payload).
    expect(planTerminalEditorCommand('attach-buffer', { path: 'a.ts', text: '' }).ok).toBe(false)
  })

  it('renders the apply request as a unified patch with the SAME ack gate inputs', () => {
    const planned = planIdeApplyRequest(
      {
        workspaceRoot: '/work/demo',
        workspaceTrusted: true,
        files: [
          { path: 'src/a.ts', base: 'const a = 1\n', head: 'const a = 2\n' },
          { path: 'new.txt', base: '', head: 'created\n' },
        ],
        summary: 'the answer fix',
      },
      NOW
    )
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    const render = planTerminalApplyPatch(planned.request)
    expect(render.ok).toBe(true)
    if (!render.ok) return
    // The patch is a real unified diff the editors apply to their buffers.
    expect(render.patch).toContain('# vexel apply-patch ' + planned.request.id)
    expect(render.patch).toContain('# fingerprint: ' + planned.request.fingerprint)
    expect(render.patch).toContain('--- a/src/a.ts')
    expect(render.patch).toContain('+++ b/src/a.ts')
    expect(render.patch).toContain('-const a = 1')
    expect(render.patch).toContain('+const a = 2')
    expect(render.patch).toContain('--- /dev/null')
    expect(render.patch).toContain('+++ b/new.txt')
    expect(render.patch).toContain('vexel editor apply-resolve --id ' + planned.request.id)
    // The ack is the SAME M163 gate: id + fingerprint, or the setting.
    const acked = confirmTerminalApply({
      request: planned.request,
      ackId: render.ack.id,
      ackFingerprint: render.ack.fingerprint,
      autoApply: false,
      now: NOW + 1,
    })
    expect(acked).toEqual({ ok: true, ack: 'editor-confirm' })
    const staleFingerprint = confirmTerminalApply({
      request: planned.request,
      ackId: render.ack.id,
      ackFingerprint: 'deadbeef',
      autoApply: false,
      now: NOW + 1,
    })
    expect(staleFingerprint).toEqual({
      ok: false,
      reason: 'FINGERPRINT_MISMATCH',
    })
    // Byte-identical decisions to the shared M163 gate.
    const shared = confirmIdeApply({
      request: planned.request,
      ackId: render.ack.id,
      ackFingerprint: render.ack.fingerprint,
      autoApply: false,
      now: NOW + 1,
    })
    expect(acked).toEqual(shared)
  })

  it('gates the flows structurally per editor ("work in each editor")', () => {
    for (const target of TERMINAL_EDITOR_TARGETS) {
      const all = planTerminalEditorFlows(target.id, [...TERMINAL_EDITOR_COMMANDS])
      expect(all.ok).toBe(true)
    }
    const missing = planTerminalEditorFlows('nvim', ['attach-selection', 'attach-buffer'])
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.reason).toBe('parity-missing')
      expect(missing.missing).toEqual(['attach-diagnostics', 'attach-diff', 'apply-patch'])
    }
    const invented = planTerminalEditorFlows('emacs', [...TERMINAL_EDITOR_COMMANDS, 'auto-send'])
    expect(invented.ok).toBe(false)
    if (!invented.ok) expect(invented.reason).toBe('unknown-flow')
    expect(planTerminalEditorFlows('vscode', [...TERMINAL_EDITOR_COMMANDS]).ok).toBe(false)
  })
})

describe('M165: the CLI/LSP-style argv grammar ("Commands: …" over the M146 CLI)', () => {
  it('parses the documented editor commands fail-closed', () => {
    const selection = parseTerminalEditorArgv([
      'editor',
      'attach-selection',
      '--path',
      'src/a.ts',
      '--start',
      '2:0',
      '--end',
      '8:4',
      '--text',
      'const answer = 42\n',
    ])
    expect(selection.ok).toBe(true)
    if (selection.ok) {
      expect(selection.command).toBe('attach-selection')
      const plan = planTerminalEditorCommand(selection.command, selection.params)
      expect(plan.ok).toBe(true)
    }
    const buffer = parseTerminalEditorArgv([
      'editor',
      'attach-buffer',
      '--path',
      'src/b.py',
      '--text',
      'print(1)\n',
    ])
    expect(buffer.ok).toBe(true)
    const diagnostics = parseTerminalEditorArgv([
      'editor',
      'attach-diagnostics',
      '--params',
      JSON.stringify({ diagnostics: [...DIAGNOSTICS] }),
    ])
    expect(diagnostics.ok).toBe(true)
    const diff = parseTerminalEditorArgv([
      'editor',
      'attach-diff',
      '--path',
      'src/a.ts',
      '--mode',
      'range',
      '--ref',
      'v1.2.0',
    ])
    expect(diff.ok).toBe(true)
  })

  it('refuses send-shaped verbs, missing flags and malformed positions by name', () => {
    expect(parseTerminalEditorArgv(['editor']).ok).toBe(false)
    const send = parseTerminalEditorArgv(['editor', 'send'])
    expect(send.ok).toBe(false)
    if (!send.ok) expect(send.reason).toBe('send-refused')
    expect(parseTerminalEditorArgv(['editor', 'attach-selection', '--path', 'a.ts']).ok).toBe(false)
    expect(
      parseTerminalEditorArgv([
        'editor',
        'attach-selection',
        '--path',
        'a.ts',
        '--start',
        '9:0',
        '--end',
        '2:0',
        '--text',
        'x',
      ]).ok
    ).toBe(false)
    expect(
      parseTerminalEditorArgv([
        'editor',
        'attach-buffer',
        '--path',
        'a.ts',
        '--text',
        'x',
        '--json',
      ]).ok
    ).toBe(true)
  })

  it('parses the apply-flow verbs (pending / patch / resolve)', () => {
    const pending = parseTerminalEditorArgv(['editor', 'apply-pending'])
    expect(pending.ok).toBe(true)
    if (pending.ok) expect(pending.command).toBe('apply-pending')
    const patch = parseTerminalEditorArgv(['editor', 'apply-patch', '--id', 'ide-apply-1'])
    expect(patch.ok).toBe(true)
    const resolve = parseTerminalEditorArgv([
      'editor',
      'apply-resolve',
      '--id',
      'ide-apply-1',
      '--ok',
    ])
    expect(resolve.ok).toBe(true)
    const missingId = parseTerminalEditorArgv(['editor', 'apply-patch'])
    expect(missingId.ok).toBe(false)
  })
})

describe('M165 acceptance: "Docs verified by scripted run."', () => {
  const DOC_LINES_RE = /^\s*\$\s+(vexel editor .+)$/gm

  /** Shell-true tokenization: the documented lines ARE shell commands. */
  function tokenize(line: string): string[] {
    const tokens: string[] = []
    let current = ''
    let quote: "'" | '"' | null = null
    for (const ch of line) {
      if (quote !== null) {
        if (ch === quote) quote = null
        else current += ch
      } else if (ch === "'" || ch === '"') {
        quote = ch
      } else if (ch === ' ') {
        if (current.length > 0) tokens.push(current)
        current = ''
      } else {
        current += ch
      }
    }
    if (current.length > 0) tokens.push(current)
    return tokens
  }

  function docCommandLines(path: string): string[][] {
    const source = readFileSync(resolve(import.meta.dirname, path), 'utf8')
    return [...source.matchAll(DOC_LINES_RE)].map((m) => tokenize((m[1] ?? '').trim()))
  }

  // M26: repo-root docs/editors artifacts, absent in the Stryker sandbox;
  // enforced in every normal vitest pass and in CI.
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'every documented `vexel editor` line parses fail-closed',
    () => {
      const lines = [
        ...docCommandLines('../../../docs/editor-integrations.md'),
        ...docCommandLines('../../../editors/helix/recipes.md'),
      ]
      expect(lines.length).toBeGreaterThanOrEqual(5)
      for (const argv of lines) {
        const parsed = parseTerminalEditorArgv(argv)
        expect(parsed.ok, 'doc line must parse: ' + argv.join(' ')).toBe(true)
      }
    }
  )

  // M26: repo-root docs/editors artifacts, absent in the Stryker sandbox;
  // enforced in every normal vitest pass and in CI.
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'the doc commands cover every command of every editor (the scripted coverage gate)',
    () => {
      const lines = [
        ...docCommandLines('../../../docs/editor-integrations.md'),
        ...docCommandLines('../../../editors/helix/recipes.md'),
      ]
      const commands = new Set<string>()
      for (const argv of lines) {
        const parsed = parseTerminalEditorArgv(argv)
        if (parsed.ok) commands.add(parsed.command)
      }
      for (const command of TERMINAL_EDITOR_COMMANDS) {
        if (command === 'apply-patch') {
          // The documented apply flow shows pending/patch/resolve as its verbs.
          expect(commands.has('apply-patch') || commands.has('apply-pending')).toBe(true)
        } else {
          expect(commands.has(command), 'docs must show ' + command).toBe(true)
        }
      }
    }
  )
})

describe('M165 scope: "Neovim Lua plugin; Emacs package; Helix recipes" — the client artifacts', () => {
  it('maps each editor onto its committed client artifact', () => {
    expect(TERMINAL_EDITOR_CLIENT_FILES.map((f) => f.path)).toEqual([
      'editors/nvim/vexel.lua',
      'editors/emacs/vexel.el',
      'editors/helix/recipes.md',
    ])
  })

  // M26: skipped while Stryker mutates — the committed client artifacts
  // (editors/*) live at the REPO root, outside the package sandbox; the
  // drift check runs in every normal vitest pass and in CI.
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'each client source declares every command flow (the thin clients cannot drift)',
    () => {
      for (const client of TERMINAL_EDITOR_CLIENT_FILES) {
        const source = readFileSync(resolve(import.meta.dirname, '../../../' + client.path), 'utf8')
        const verdict = planTerminalEditorClients(client.editorId, source)
        expect(verdict.ok, client.path + ' must declare every flow').toBe(true)
      }
      // A source missing a flow refuses with the named ids.
      const verdict = planTerminalEditorClients('nvim', 'local M = {}\nreturn M')
      expect(verdict.ok).toBe(false)
      if (!verdict.ok) expect(verdict.missing.length).toBe(TERMINAL_EDITOR_FLOWS.length)
    }
  )
})
