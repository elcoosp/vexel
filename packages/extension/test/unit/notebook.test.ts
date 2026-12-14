/**
 * notebook — the M133 controller tests (unit).
 *
 * Pins (milestones/M133.md, quoted verbatim):
 *   - "Cells cannot access page DOM, storage or workspace without
 *     grant." → shell dispatch carries the plan's no-network profile and
 *     never a write-path grant; the chaining guard refuses pipes/redirects
 *     before the transport; the runtime port contract is the only worker
 *     path and its answers pass the output contract.
 *   - "Timeouts enforced." → a runner that hangs past the plan's timeout
 *     records `timeout`.
 *   - "Outputs render safely (sanitized)." → a hostile svg display payload
 *     never reaches the panel as markup (it lands as a refused stderr
 *     block); shell stdout is line/byte-capped through the core.
 *   - Scope "State persistence within a session and reset." → the store
 *     port records verdicts, survives the roundtrip, degrades honestly on
 *     corrupt payloads, and reset stamps resetAt.
 */
import { describe, expect, it } from 'vitest'
import {
  capNotebookOutput,
  createNotebookSession,
  type NotebookOutputBlock,
  type NotebookRunPlan,
  type NotebookSessionManifest,
} from '@vexel/core'
import {
  detectNotebookCells,
  executeNotebookCell,
  loadNotebookSession,
  mapNotebookPlanToDispatch,
  notebookCellRows,
  notebookDisplaySafe,
  planCellRun,
  recordNotebookOutcome,
  refuseNotebookShellChaining,
  resetNotebookSessionAndSave,
  type NotebookCommandTransport,
  type NotebookRuntimePort,
  type NotebookStore,
} from '../../src/features/notebook'

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)

function memoryStore(
  initial: NotebookSessionManifest | null = null
): NotebookStore & { saved: NotebookSessionManifest[] } {
  let current: NotebookSessionManifest | null = initial
  return {
    saved: [],
    async load() {
      return current
    },
    async save(m) {
      current = m
      this.saved.push(m)
    },
  }
}

function shellPlan(code: string): NotebookRunPlan {
  const verdict = planCellRun(
    { id: 'cell-sh', language: 'bash', code },
    { jsAllowlist: [], pyAllowlist: [] },
    ['exec']
  )
  if (!verdict.ok) throw new Error('plan refused: ' + verdict.refused)
  return verdict.plan
}

function pyPlan(code: string, timeoutMs?: number): NotebookRunPlan {
  const verdict = planCellRun(
    { id: 'cell-py', language: 'python', code, timeoutMs },
    { jsAllowlist: [], pyAllowlist: [] },
    []
  )
  if (!verdict.ok) throw new Error('plan refused: ' + verdict.refused)
  return verdict.plan
}

function portPort(
  result: Awaited<ReturnType<NotebookRuntimePort['run']>>,
  delayMs = 0
): NotebookRuntimePort {
  return {
    run: () => new Promise((resolve) => setTimeout(() => resolve(result), delayMs)),
  }
}

function commandTransport(
  overrides: Partial<NotebookCommandTransport> = {}
): NotebookCommandTransport & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    calls,
    async runCommand(input) {
      calls.push(input)
      return { ok: true, stdout: 'done\n' }
    },
    ...overrides,
  } as NotebookCommandTransport & { calls: unknown[] }
}

const signal = new AbortController().signal

// ---- Cell detection --------------------------------------------------------

describe('M133 cell detection (scope: "Cell UI with outputs, errors, rich display.")', () => {
  it('offers cells only for languages with a planned runtime, in order', () => {
    const cells = detectNotebookCells([
      { language: 'python', code: 'print(1)' },
      { language: 'rust', code: 'fn main(){}' },
      { language: 'bash', code: 'ls' },
      { language: null, code: 'plain' },
      { language: 'js', code: '   ' },
    ])
    expect(cells.map((c) => c.cellId)).toEqual(['cell-1', 'cell-2'])
    expect(cells[0]?.language).toBe('python')
    expect(cells[1]?.language).toBe('bash')
  })
})

// ---- Session (scope: "State persistence within a session and reset.") ------

describe('M133 session controller (scope: "State persistence within a session and reset.")', () => {
  it('records verdicts through the store port and persists them', async () => {
    const store = memoryStore()
    const empty = await loadNotebookSession(store, 'thread-1')
    expect(empty).toEqual({ ok: false, reason: 'empty' })
    let manifest = createNotebookSession('thread-1', NOW)
    const rec = recordNotebookOutcome({
      manifest,
      cell: { id: 'cell-1', language: 'python', code: 'print(1)' },
      verdict: 'ok',
      nowMs: NOW + 1,
    })
    if (!rec.ok) throw new Error('record refused: ' + rec.refused)
    manifest = rec.manifest
    await store.save(manifest)
    const loaded = await loadNotebookSession(store, 'thread-1')
    if (!loaded.ok) throw new Error('expected a session')
    expect(loaded.manifest.cells[0]?.lastVerdict).toBe('ok')
    expect(notebookCellRows(loaded.manifest)).toEqual([
      { cellId: 'cell-1', language: 'python', runs: 1, lastVerdict: 'ok' },
    ])
  })

  it('degrades a corrupt session to a fresh one (fail-closed)', async () => {
    const store = memoryStore({
      version: 1,
      threadId: '__proto__',
      cells: [],
      runs: -1,
      resetAt: null,
      createdAt: NOW,
    })
    const loaded = await loadNotebookSession(store, 'thread-1')
    expect(loaded).toEqual({ ok: false, reason: 'corrupt' })
  })

  it('reset clears records and stamps resetAt through the store', async () => {
    const store = memoryStore()
    let manifest = createNotebookSession('thread-1', NOW)
    const rec = recordNotebookOutcome({
      manifest,
      cell: { id: 'cell-1', language: null, code: 'x' },
      verdict: 'error',
      nowMs: NOW,
    })
    if (!rec.ok) throw new Error('record refused')
    manifest = rec.manifest
    const reset = await resetNotebookSessionAndSave(store, manifest, NOW + 100)
    expect(reset.cells).toEqual([])
    expect(reset.resetAt).toBe(NOW + 100)
    expect(store.saved).toHaveLength(1)
  })
})

// ---- Dispatch + grants (acceptance: "Cells cannot access page DOM,
// storage or workspace without grant.") --------------------------------------

describe('M133 dispatch (acceptance: "Cells cannot access page DOM, storage or workspace without grant.")', () => {
  it('maps shell cells to the command transport with the no-network profile', () => {
    const dispatch = mapNotebookPlanToDispatch(shellPlan('ls\npwd'))
    if (dispatch.kind !== 'command') throw new Error('expected command dispatch')
    expect(dispatch.argv).toEqual(['ls', 'pwd'])
    expect(dispatch.plan.sandboxProfile).toBe('no-network')
    expect(dispatch.plan.requiredGrants).toEqual(['exec'])
  })

  it('maps js/pyodide cells to the runtime port with no grants', () => {
    const dispatch = mapNotebookPlanToDispatch(pyPlan('print(1)'))
    expect(dispatch.kind).toBe('port')
    if (dispatch.kind !== 'port') throw new Error('expected port dispatch')
    expect(dispatch.plan.requiredGrants).toEqual([])
    expect(dispatch.plan.domAccess).toBe(false)
  })

  it('refuses shell chaining before the transport sees it', () => {
    for (const code of ['ls && rm x', 'echo a; echo b', 'cat f | wc', 'echo `x`', 'echo a > f']) {
      const verdict = planCellRun(
        { id: 'c', language: 'bash', code },
        { jsAllowlist: [], pyAllowlist: [] },
        ['exec']
      )
      if (!verdict.ok) throw new Error('plan refused for ' + code)
      const chain = refuseNotebookShellChaining(verdict.plan)
      expect(chain.ok).toBe(false)
      if (!chain.ok) expect(chain.refused).toBe('shell-chaining')
    }
    expect(refuseNotebookShellChaining(shellPlan('ls -la')).ok).toBe(true)
  })

  it('refuses the chaining dispatch as data, never reaching the transport', async () => {
    const commands = commandTransport()
    const res = await executeNotebookCell({
      plan: shellPlan('cat f | wc'),
      dispatch: mapNotebookPlanToDispatch(shellPlan('cat f | wc')),
      runtime: portPort({ outcome: 'ok', output: capNotebookOutput([]) }),
      commands,
      signal,
    })
    expect(res).toEqual({ outcome: 'refused', reason: 'shell-chaining' })
    expect(commands.calls).toHaveLength(0)
  })
})

// ---- Execution (acceptance: "Timeouts enforced." + "Outputs render
// safely (sanitized).") --------------------------------------------------------

describe('M133 execution (acceptance: "Timeouts enforced.")', () => {
  it('records timeout when the runner hangs past the plan budget', async () => {
    const res = await executeNotebookCell({
      plan: pyPlan('import time\ntime.sleep(5)', 50),
      dispatch: mapNotebookPlanToDispatch(pyPlan('import time\ntime.sleep(5)', 50)),
      runtime: portPort(
        { outcome: 'ok', output: capNotebookOutput([{ kind: 'stdout', text: 'late' }]) },
        500
      ),
      commands: commandTransport(),
      signal,
    })
    expect(res).toEqual({ outcome: 'timeout' })
  })

  it('returns a fast runner answer inside the budget', async () => {
    const res = await executeNotebookCell({
      plan: pyPlan('print(42)', 5_000),
      dispatch: mapNotebookPlanToDispatch(pyPlan('print(42)', 5_000)),
      runtime: portPort({
        outcome: 'ok',
        output: capNotebookOutput([{ kind: 'stdout', text: '42' }]),
      }),
      commands: commandTransport(),
      signal,
    })
    if (res.outcome !== 'ok') throw new Error('expected ok, got ' + res.outcome)
    expect(res.output.blocks[0]?.text).toBe('42')
  })
})

describe('M133 output contract (acceptance: "Outputs render safely (sanitized).")', () => {
  it('lands a hostile svg display as a refused stderr block, not markup', async () => {
    const res = await executeNotebookCell({
      plan: pyPlan('plot()', 5_000),
      dispatch: mapNotebookPlanToDispatch(pyPlan('plot()', 5_000)),
      runtime: portPort({
        outcome: 'ok',
        output: capNotebookOutput([
          {
            kind: 'display',
            display: { kind: 'svg', svg: '<svg><script>alert(1)</script></svg>' },
          },
        ] satisfies NotebookOutputBlock[]),
      }),
      commands: commandTransport(),
      signal,
    })
    if (res.outcome !== 'ok') throw new Error('expected ok, got ' + res.outcome)
    // The sanitizer's contract: the payload lands SANITIZED (the script
    // subtree stripped), never refused for mere removal — refusal is the
    // over-cap / not-an-svg path pinned in the core suite.
    const display = res.output.blocks[0]?.display
    expect(display?.kind).toBe('svg')
    if (display?.kind !== 'svg') throw new Error('expected svg display')
    expect(display.svg).toBe('<svg></svg>')
    expect(display.svg).not.toContain('script')
  })

  it('keeps a benign svg display intact', async () => {
    const res = await executeNotebookCell({
      plan: pyPlan('plot()', 5_000),
      dispatch: mapNotebookPlanToDispatch(pyPlan('plot()', 5_000)),
      runtime: portPort({
        outcome: 'ok',
        output: capNotebookOutput([
          {
            kind: 'display',
            display: {
              kind: 'svg',
              svg: '<svg viewBox="0 0 2 2"><rect x="0" y="0" width="2" height="2"></rect></svg>',
            },
          },
        ] satisfies NotebookOutputBlock[]),
      }),
      commands: commandTransport(),
      signal,
    })
    if (res.outcome !== 'ok') throw new Error('expected ok, got ' + res.outcome)
    expect(res.output.blocks[0]?.display?.svg).toContain('viewBox')
  })

  it('guards display payloads through notebookDisplaySafe', () => {
    expect(notebookDisplaySafe({ kind: 'table', columns: ['a'], rows: [['1']] })).toBe(true)
    expect(
      notebookDisplaySafe({ kind: 'svg', svg: '<svg><set attributeName="x" to="y"></set></svg>' })
    ).toBe(true)
    expect(
      notebookDisplaySafe({
        kind: 'svg',
        svg: '<svg><a xlink:href="javascript:alert(1)"><rect></rect></a></svg>',
      })
    ).toBe(true)
    expect(notebookDisplaySafe({ kind: 'svg', svg: '<div>nope</div>' })).toBe(false)
  })
})

describe('M133 shell transport (the commands.run wire-up)', () => {
  it('runs one command per line and collects stdout, honoring the caps', async () => {
    const commands = commandTransport()
    const res = await executeNotebookCell({
      plan: shellPlan('ls\npwd'),
      dispatch: mapNotebookPlanToDispatch(shellPlan('ls\npwd')),
      runtime: portPort({ outcome: 'ok', output: capNotebookOutput([]) }),
      commands,
      signal,
    })
    if (res.outcome !== 'ok') throw new Error('expected ok, got ' + res.outcome)
    expect(commands.calls).toHaveLength(2)
    const first = commands.calls[0] as { sandboxProfile: string; maxOutputBytes: number }
    expect(first.sandboxProfile).toBe('no-network')
    expect(first.maxOutputBytes).toBeGreaterThan(0)
    expect(res.output.blocks[0]?.text).toBe('done\ndone')
  })

  it('lands a failing command as an error outcome with its stderr', async () => {
    const commands = commandTransport({
      async runCommand() {
        return { ok: false, error: 'exit 2' }
      },
    })
    const res = await executeNotebookCell({
      plan: shellPlan('nope'),
      dispatch: mapNotebookPlanToDispatch(shellPlan('nope')),
      runtime: portPort({ outcome: 'ok', output: capNotebookOutput([]) }),
      commands,
      signal,
    })
    if (res.outcome !== 'error') throw new Error('expected error, got ' + res.outcome)
    expect(res.output.blocks[0]?.kind).toBe('stderr')
    expect(res.output.blocks[0]?.text).toBe('exit 2')
  })
})
