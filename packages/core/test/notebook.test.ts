/**
 * M133 (milestones/M133.md) — Notebook mode: executable cells from
 * answers. ROADMAP.md §5 P4 pins the item as "[M133] Notebook mode:
 * executable cells from answers" (deps M77, M53 — both in code: the
 * core sandbox decision table + the code block toolbar).
 *
 * Acceptance criteria pinned here (quoted verbatim from M133.md):
 *   - "Cells cannot access page DOM, storage or workspace without
 *     grant." → shell cells refuse without the `exec` capability grant
 *     (the M74 vocabulary); the JS-worker and Pyodide runtimes are
 *     structurally DOM-free and network-free — the plan carries
 *     `domAccess: false` / `network: false` and no grants at all.
 *   - "Timeouts enforced." → every plan carries a positive timeout
 *     clamped to the exported cap; an over-cap request refuses as data
 *     instead of silently clamping.
 *   - "Outputs render safely (sanitized)." → the SVG display payload
 *     goes through the allowlist sanitizer (an escape corpus of script/
 *     event-handler/javascript:-URL/foreignObject/data-URI payloads is
 *     stripped or refused) and the output model is byte-capped with an
 *     honest omission marker.
 *
 * Scope tasks pinned here: "Runtime sandboxes per language with
 * resource caps and no network by default." (the per-language runtime
 * table + exported budget constants), "Cell UI with outputs, errors,
 * rich display (tables, plots)." (the output/display model), "State
 * persistence within a session and reset." (the fail-closed
 * vexel.notebook/v1 session manifest), "Dependency policy (preapproved
 * packages)." (the import scan + allowlist verdicts).
 *
 * "Security review of isolation." + the test plan's "Security: escape
 * tests." ride the sanitizer corpus below and the static egress scan
 * (the M126/M128 idiom): the module sources carry no network
 * primitives, so the pure half cannot open a channel by itself.
 *
 * The execution seams (the extension's Worker seam, the Pyodide loader,
 * the companion sandboxed runner) are consumed — not defined — here:
 * planNotebookRun answers the plan a runner must obey, exactly like the
 * M77 decision table answers the argv a spawner must apply.
 *
 * Pure logic only: no `node:` imports, no DOM, no chrome.*.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  NOTEBOOK_CELLS_MAX,
  NOTEBOOK_CODE_CHARS_MAX,
  NOTEBOOK_OUTPUT_BYTES_MAX,
  NOTEBOOK_SCHEMA,
  NOTEBOOK_SVG_BYTES_MAX,
  NOTEBOOK_TIMEOUT_MS_MAX,
  capNotebookOutput,
  createNotebookSession,
  detectNotebookRuntime,
  parseNotebookSession,
  planNotebookRun,
  recordNotebookRun,
  resetNotebookSession,
  sanitizeNotebookSvg,
  scanNotebookImports,
  serializeNotebookSession,
  type NotebookCell,
  type NotebookOutputBlock,
} from '../src/notebook'

// ---- Fixtures -------------------------------------------------------------

function cell(overrides: Partial<NotebookCell> = {}): NotebookCell {
  return { id: 'cell-1', language: 'python', code: 'print(2 + 2)', ...overrides }
}

// ---- Runtime table (scope: "Runtime sandboxes per language") ---------------

describe('M133 runtime table (scope: "Runtime sandboxes per language...")', () => {
  it('maps the three planned runtimes from fence languages', () => {
    expect(detectNotebookRuntime('js')).toBe('js-worker')
    expect(detectNotebookRuntime('javascript')).toBe('js-worker')
    expect(detectNotebookRuntime('typescript')).toBe('js-worker')
    expect(detectNotebookRuntime('python')).toBe('pyodide')
    expect(detectNotebookRuntime('py')).toBe('pyodide')
    expect(detectNotebookRuntime('sh')).toBe('shell-companion')
    expect(detectNotebookRuntime('bash')).toBe('shell-companion')
    expect(detectNotebookRuntime('shell')).toBe('shell-companion')
    expect(detectNotebookRuntime('zsh')).toBe('shell-companion')
    // Case-insensitive, whitespace tolerated (the fence info string).
    expect(detectNotebookRuntime(' Python ')).toBe('pyodide')
  })

  it('answers null for languages with no planned runtime', () => {
    expect(detectNotebookRuntime('rust')).toBeNull()
    expect(detectNotebookRuntime('mermaid')).toBeNull()
    expect(detectNotebookRuntime(null)).toBeNull()
    expect(detectNotebookRuntime('')).toBeNull()
  })
})

// ---- Run plan (acceptance: "Cells cannot access page DOM, storage or
// workspace without grant." + "Timeouts enforced.") ---------------------------

describe('M133 run plan (acceptance: "Cells cannot access page DOM, storage or workspace without grant.")', () => {
  it('refuses a shell cell without the exec grant and plans it with the no-network sandbox profile', () => {
    const refused = planNotebookRun({ cell: cell({ language: 'bash' }), grants: [] })
    expect(refused).toEqual({
      ok: false,
      refused: 'missing-grant',
      requiredGrant: 'exec',
      runtime: 'shell-companion',
    })
    const planned = planNotebookRun({
      cell: cell({ language: 'bash', code: 'echo hi' }),
      grants: ['exec'],
    })
    if (!planned.ok) throw new Error('expected a plan')
    expect(planned.plan.runtime).toBe('shell-companion')
    expect(planned.plan.requiredGrants).toEqual(['exec'])
    expect(planned.plan.sandboxProfile).toBe('no-network')
    expect(planned.plan.network).toBe(false)
    expect(planned.plan.outputBytesMax).toBe(NOTEBOOK_OUTPUT_BYTES_MAX)
  })

  it('plans js/pyodide cells with zero grants: worker isolation is structural', () => {
    for (const language of ['js', 'python']) {
      const planned = planNotebookRun({ cell: cell({ language }), grants: [] })
      if (!planned.ok) throw new Error('expected a plan for ' + language)
      expect(planned.plan.requiredGrants).toEqual([])
      expect(planned.plan.domAccess).toBe(false)
      expect(planned.plan.network).toBe(false)
    }
  })

  it('never plans a write-path grant: cells cannot reach the workspace fs', () => {
    const planned = planNotebookRun({
      cell: cell({ language: 'bash', code: 'rm -rf /' }),
      grants: ['exec', 'fs.write', 'git'],
    })
    if (!planned.ok) throw new Error('expected a plan')
    expect(planned.plan.requiredGrants).toEqual(['exec'])
  })
})

describe('M133 run plan (acceptance: "Timeouts enforced.")', () => {
  it('carries a positive clamped timeout on every plan', () => {
    const planned = planNotebookRun({
      cell: cell({ language: 'python', timeoutMs: 500 }),
      grants: [],
    })
    if (!planned.ok) throw new Error('expected a plan')
    expect(planned.plan.timeoutMs).toBe(500)
    const defaultPlan = planNotebookRun({ cell: cell(), grants: [] })
    if (!defaultPlan.ok) throw new Error('expected a plan')
    expect(defaultPlan.plan.timeoutMs).toBeGreaterThan(0)
    expect(defaultPlan.plan.timeoutMs).toBeLessThanOrEqual(NOTEBOOK_TIMEOUT_MS_MAX)
  })

  it('refuses an over-cap timeout as data instead of clamping silently', () => {
    const refused = planNotebookRun({
      cell: cell({ language: 'python', timeoutMs: NOTEBOOK_TIMEOUT_MS_MAX + 1 }),
      grants: [],
    })
    expect(refused).toEqual({
      ok: false,
      refused: 'over-timeout-cap',
      capMs: NOTEBOOK_TIMEOUT_MS_MAX,
    })
  })
})

describe('M133 run plan refusals (data, not exceptions)', () => {
  it('refuses unknown languages, empty cells and over-cap code', () => {
    expect(planNotebookRun({ cell: cell({ language: 'rust' }), grants: [] })).toMatchObject({
      ok: false,
      refused: 'unknown-language',
    })
    expect(planNotebookRun({ cell: cell({ code: '   ' }), grants: [] })).toMatchObject({
      ok: false,
      refused: 'empty-cell',
    })
    expect(
      planNotebookRun({ cell: cell({ code: 'x'.repeat(NOTEBOOK_CODE_CHARS_MAX + 1) }), grants: [] })
    ).toMatchObject({ ok: false, refused: 'over-code-cap', capChars: NOTEBOOK_CODE_CHARS_MAX })
  })

  it('refuses non-preapproved JS imports (scope: "Dependency policy (preapproved packages).")', () => {
    const hostile = planNotebookRun({
      cell: cell({ language: 'js', code: "import fs from 'node:fs'\nconst t = fs\n" }),
      grants: [],
    })
    expect(hostile).toMatchObject({ ok: false, refused: 'import-not-approved', source: 'node:fs' })
    const friendly = planNotebookRun({
      cell: cell({ language: 'js', code: "import dayjs from 'dayjs'\ndayjs()\n" }),
      grants: [],
    })
    if (!friendly.ok) throw new Error('expected a plan')
    expect(friendly.plan.imports).toEqual([{ source: 'dayjs', status: 'approved' }])
  })

  it('refuses network-style installs for pyodide cells (no network by default)', () => {
    const refused = planNotebookRun({
      cell: cell({
        language: 'python',
        code: "import micropip\nmicropip.install('requests')\n",
      }),
      grants: [],
    })
    expect(refused).toMatchObject({ ok: false, refused: 'import-not-approved', source: 'micropip' })
  })
})

describe('M133 import scan (scope: "Dependency policy (preapproved packages).")', () => {
  it('finds static, dynamic and require imports in js cells', () => {
    const code = [
      "import dayjs from 'dayjs'",
      "const z = await import('zod')",
      "const _ = require('lodash')",
    ].join('\n')
    expect(scanNotebookImports('js-worker', code)).toEqual([
      { source: 'dayjs', builtin: false },
      { source: 'zod', builtin: false },
      { source: 'lodash', builtin: false },
    ])
  })

  it('finds python import forms and flags the runtime builtins', () => {
    const code = ['import math', 'from statistics import median', 'import numpy'].join('\n')
    expect(scanNotebookImports('pyodide', code)).toEqual([
      { source: 'math', builtin: true },
      { source: 'statistics', builtin: true },
      { source: 'numpy', builtin: true },
    ])
  })

  it('returns an empty scan for shell cells (the companion allowlists commands)', () => {
    expect(scanNotebookImports('shell-companion', 'curl https://example.com')).toEqual([])
  })
})

// ---- Outputs (acceptance: "Outputs render safely (sanitized).") ------------

describe('M133 outputs (acceptance: "Outputs render safely (sanitized).")', () => {
  it('caps the output model with an honest omission marker', () => {
    const block: NotebookOutputBlock = {
      kind: 'stdout',
      text: Array.from({ length: 40 }, (_, i) => 'line ' + String(i)).join('\n'),
    }
    const capped = capNotebookOutput([block], { maxLines: 10 })
    expect(capped.truncated).toBe(true)
    expect(capped.omittedLines).toBe(30)
    expect(capped.blocks[0]?.text).toContain('…')
    expect(capped.blocks[0]?.text).toContain('30 lines omitted')
    expect(capped.blocks[0]?.text).toContain('line 0')
    expect(capped.blocks[0]?.text).toContain('line 39')
  })

  it('control-strips display table cells (a hostile value cannot forge escapes)', () => {
    const capped = capNotebookOutput([
      {
        kind: 'display',
        display: {
          kind: 'table',
          columns: ['name'],
          rows: [['evil\u001b[31mvalue\u0000']],
        },
      },
    ])
    const first = capped.blocks[0]
    if (
      first === undefined ||
      first.kind !== 'display' ||
      first.display === undefined ||
      first.display.kind !== 'table'
    ) {
      throw new Error('expected a table display')
    }
    expect(first.display.rows[0]?.[0]).toBe('evil[31mvalue')
  })

  it('bounds the byte cap over many blocks', () => {
    const blocks: NotebookOutputBlock[] = Array.from({ length: 64 }, () => ({
      kind: 'stdout' as const,
      text: 'x'.repeat(64 * 1024),
    }))
    const capped = capNotebookOutput(blocks, { maxBytes: NOTEBOOK_OUTPUT_BYTES_MAX })
    expect(capped.bytes).toBeLessThanOrEqual(NOTEBOOK_OUTPUT_BYTES_MAX)
    expect(capped.truncated).toBe(true)
    expect(capped.omittedBlocks).toBeGreaterThan(0)
  })
})

describe('M133 SVG sanitizer (acceptance: "Outputs render safely (sanitized).")', () => {
  it('passes a benign chart through with its viewBox intact', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">' +
      '<title>latency</title><rect x="0" y="0" width="10" height="10"></rect></svg>'
    const res = sanitizeNotebookSvg(svg)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.svg).toContain('<title>latency</title>')
      expect(res.svg).toContain('viewBox')
    }
  })

  it('strips script elements, event handlers and foreignObject (escape corpus)', () => {
    const corpus = [
      '<svg><script>alert(1)</script><rect></rect></svg>',
      '<svg><rect onload="alert(1)"></rect></svg>',
      '<svg><a xlink:href="javascript:alert(1)"><rect></rect></a></svg>',
      '<svg><foreignObject><body>x</body></foreignObject></svg>',
      '<svg><image href="data:text/html,<script>alert(1)</script>"></image></svg>',
      '<svg><set attributeName="href" to="javascript:alert(1)"></set></svg>',
    ]
    for (const svg of corpus) {
      const res = sanitizeNotebookSvg(svg)
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.svg).not.toContain('script')
        expect(res.svg).not.toContain('onload')
        expect(res.svg).not.toContain('javascript:')
        expect(res.svg).not.toContain('foreignObject')
        expect(res.svg).not.toContain('data:text/html')
        expect(res.svg).not.toContain('attributeName')
      }
    }
  })

  it('refuses over-cap and non-SVG payloads as data', () => {
    expect(sanitizeNotebookSvg('<svg>' + 'x'.repeat(NOTEBOOK_SVG_BYTES_MAX) + '</svg>')).toEqual({
      ok: false,
      reason: 'over-svg-cap',
    })
    expect(sanitizeNotebookSvg('<div>not svg</div>')).toEqual({
      ok: false,
      reason: 'not-an-svg-root',
    })
  })
})

// ---- Session (scope: "State persistence within a session and reset.") ------

describe('M133 session (scope: "State persistence within a session and reset.")', () => {
  const NOW = 1_700_000_000_000

  it('round-trips a session manifest through its vexel.notebook/v1 schema', () => {
    const created = createNotebookSession('thread-1', NOW)
    expect(created.version).toBe(1)
    const recorded = recordNotebookRun(created, 'cell-1', 'python', 'ok', NOW + 5)
    if (!recorded.ok) throw new Error('expected a record')
    const withRun = recorded.manifest
    expect(withRun.runs).toBe(1)
    const round = parseNotebookSession(serializeNotebookSession(withRun))
    expect(round.ok).toBe(true)
    if (round.ok) {
      expect(round.manifest).toEqual(withRun)
      expect(round.manifest.cells[0]?.lastVerdict).toBe('ok')
    }
    expect(serializeNotebookSession(withRun)).toContain(NOTEBOOK_SCHEMA)
  })

  it('refuses hostile session payloads fail-closed', () => {
    expect(parseNotebookSession('not json')).toEqual({ ok: false, reason: 'not-json' })
    expect(parseNotebookSession('{"version":2}')).toEqual({
      ok: false,
      reason: 'unsupported-version',
    })
    expect(parseNotebookSession('{"version":1,"threadId":"t"}')).toEqual({
      ok: false,
      reason: 'bad-shape',
    })
    const hostile =
      '{"version":1,"threadId":"t","runs":0,"resetAt":null,"cells":[{"cellId":"__proto__",' +
      '"language":null,"runs":0,"lastVerdict":null,"updatedAt":1}]}'
    expect(parseNotebookSession(hostile)).toEqual({ ok: false, reason: 'bad-shape' })
    const tooMany = JSON.stringify({
      version: 1,
      threadId: 't',
      runs: 0,
      resetAt: null,
      createdAt: 1,
      cells: Array.from({ length: NOTEBOOK_CELLS_MAX + 1 }, (_, i) => ({
        cellId: 'c' + String(i),
        language: null,
        runs: 0,
        lastVerdict: null,
        updatedAt: 1,
      })),
    })
    expect(parseNotebookSession(tooMany)).toEqual({ ok: false, reason: 'over-cell-cap' })
  })

  it('tracks per-cell run counters across repeated runs', () => {
    let manifest = createNotebookSession('t', NOW)
    for (let i = 0; i < 3; i += 1) {
      const next = recordNotebookRun(
        manifest,
        'cell-1',
        'python',
        i === 2 ? 'timeout' : 'ok',
        NOW + i
      )
      expect(next.ok).toBe(true)
      if (!next.ok) throw new Error('expected a record')
      manifest = next.manifest
    }
    expect(manifest.runs).toBe(3)
    expect(manifest.cells[0]?.runs).toBe(3)
    expect(manifest.cells[0]?.lastVerdict).toBe('timeout')
  })

  it('reset clears the cell records and stamps resetAt (the reset affordance)', () => {
    const base = recordNotebookRun(createNotebookSession('t', NOW), 'cell-1', 'python', 'ok', NOW)
    if (!base.ok) throw new Error('expected a record')
    const reset = resetNotebookSession(base.manifest, NOW + 100)
    expect(reset.cells).toEqual([])
    expect(reset.runs).toBe(0)
    expect(reset.resetAt).toBe(NOW + 100)
  })
})

// ---- Security review (test plan: "Security: escape tests.") ----------------

describe('M133 security review (test plan: "Security: escape tests.")', () => {
  // M26: skipped while Stryker mutates — source-text scans read the
  // INSTRUMENTED text in the mutator sandbox (the instrumenter's own glue
  // pollutes the module source), so the scan would flag Stryker's
  // scaffolding. The pristine-source scan runs in every normal vitest pass
  // and in CI; `.stryker-tmp` in the cwd is the mutator-active signal.
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'carries no network primitives in the module sources (static egress scan)',
    () => {
      const src = readFileSync(path.join(import.meta.dirname, '../src/notebook.ts'), 'utf8')
      for (const primitive of [
        'fetch(',
        'XMLHttpRequest',
        'WebSocket',
        'sendBeacon',
        'import(',
        'connectNative',
        'eval(',
        'new Function',
      ]) {
        expect(src).not.toContain(primitive)
      }
    }
  )
})
