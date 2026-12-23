/**
 * M26 (milestones/M26.md) — survivor-killer suite, patch.ts + patch-pipeline.ts.
 *
 * Scope row: "Stryker mutation testing on core and repair primitives with
 * score threshold >= 75% and survivors reviewed." The first measured core
 * run scored 65.81 (break 75 exit 1) with the patch surface carrying the
 * bulk of the survivors — including 106 NoCoverage mutants over whole
 * functions that no suite executed (`looksLikePatch`, `renderRejReport`,
 `planPatchWrites` delete/rename routing, the git rename and /dev/null
 * header refinements, the begin-patch parser). This file kills those
 * mutants with table-driven behavior tests over the REAL exports; every
 * block cites the cluster it pins. The remaining survivors are triaged in
 * docs/audits/m26-mutation-triage.md.
 */
import { describe, expect, it } from 'vitest'

import {
  applyPatchFile,
  looksLikePatch,
  parsePatch,
  planPatchWrites,
  renderRejReport,
  reversePatch,
  type ParsedPatch,
} from '../src/patch.ts'
import {
  PATCH_PIPELINE_PRESETS,
  PIPELINE_LEDGER_MAX_ENTRIES,
  PIPELINE_STDERR_TAIL_CHARS,
  pipelineFailureContext,
  planPatchPipeline,
  PipelineRunLedger,
} from '../src/patch-pipeline.ts'

describe('M26 killers — looksLikePatch (was 100% NoCoverage)', () => {
  it.each([
    ['*** Begin Patch\n*** End Patch', true, 'begin-patch marker'],
    ['diff --git a/x.ts b/x.ts', true, 'git diff marker alone'],
    ['--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@', true, 'unified pair'],
    ['--- a/x.ts\n+no plus-plus marker', false, '--- without a +++ sibling'],
    ['@@ -1,3 +1,4 @@', true, 'bare hunk header'],
    ['@@ -1,3 +1,4 no closing marker', false, 'no hunk header with the closing @@'],
    ['just prose', false, 'plain text'],
  ])('%s → %j (%s)', (text, expected, _label) => {
    expect(looksLikePatch(text)).toBe(expected)
  })
})

describe('M26 killers — parsePatch style detection + hunk-body edges', () => {
  it('classifies git / unified / begin styles and the no-marker document', () => {
    expect(parsePatch('diff --git a/a b/b\n@@ -1 +1 @@\n-x\n+y').style).toBe('git')
    expect(parsePatch('--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y').style).toBe('unified')
    expect(parsePatch('*** Begin Patch\n*** End Patch').style).toBe('begin')
    expect(parsePatch('not a patch')).toEqual({ style: 'unified', files: [] })
  })

  it('parses the begin-patch style: update/add/delete ops and @@ separators', () => {
    const parsed = parsePatch(
      [
        '*** Begin Patch',
        '*** Update File: src/a.ts',
        '@@',
        ' context',
        '-old',
        '+new',
        '*** Add File: src/new.ts',
        '+created',
        '*** Delete File: src/old.ts',
        '*** End Patch',
      ].join('\n'),
    )
    expect(parsed.style).toBe('begin')
    expect(parsed.files.map((f) => f.op)).toEqual(['update', 'create', 'delete'])
    expect(parsed.files[0].oldPath).toBe('src/a.ts')
    expect(parsed.files[0].hunks[0].lines).toEqual([
      { type: 'context', text: 'context' },
      { type: 'del', text: 'old' },
      { type: 'add', text: 'new' },
    ])
    expect(parsed.files[1].hunks[0].lines).toEqual([{ type: 'add', text: 'created' }])
    expect(parsed.files[2].oldPath).toBe('src/old.ts')
    expect(parsed.files[2].newPath).toBe('')
  })

  it('survives a begin patch with no terminator (runs to end of input)', () => {
    const parsed = parsePatch('*** Begin Patch\n*** Update File: a.txt\n+tail')
    expect(parsed.files[0].op).toBe('update')
    expect(parsed.files[0].hunks[0].lines).toEqual([{ type: 'add', text: 'tail' }])
  })

  it('git patches with hunk-only bodies keep the diff --git path guesses (M101 F-1)', () => {
    const parsed = parsePatch('diff --git a/guess/me.ts b/guess/me.ts\n@@ -1 +1 @@\n-x\n+y')
    expect(parsed.files).toHaveLength(1)
    expect(parsed.files[0].oldPath).toBe('guess/me.ts')
    expect(parsed.files[0].newPath).toBe('guess/me.ts')
    expect(parsed.files[0].op).toBe('update')
  })

  it('git extended headers: new file, deleted file and rename-from/rename-to', () => {
    const created = parsePatch(
      'diff --git a/new.ts b/new.ts\nnew file mode 100644\n--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1 @@\n+hi',
    )
    expect(created.files[0].op).toBe('create')
    expect(created.files[0].oldPath).toBe('')
    expect(created.files[0].newPath).toBe('new.ts')

    const deleted = parsePatch(
      'diff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye',
    )
    expect(deleted.files[0].op).toBe('delete')
    expect(deleted.files[0].newPath).toBe('')

    const renamed = parsePatch(
      'diff --git a/old.ts b/renamed.ts\nrename from old.ts\nrename to renamed.ts\n@@ -1 +1 @@\n-x\n+y',
    )
    expect(renamed.files[0].op).toBe('rename')
    expect(renamed.files[0].oldPath).toBe('old.ts')
    expect(renamed.files[0].newPath).toBe('renamed.ts')
  })

  it('a --- header without a +++ sibling is skipped', () => {
    const parsed = parsePatch('--- a/orphan.ts\nsome prose line\n')
    expect(parsed.files).toEqual([])
  })

  it('unified /dev/null headers route create and delete without git', () => {
    const created = parsePatch('--- /dev/null\n+++ b/made.ts\n@@ -0,0 +1 @@\n+body')
    expect(created.style).toBe('unified')
    expect(created.files[0].op).toBe('create')
    expect(created.files[0].oldPath).toBe('')

    const deleted = parsePatch('--- a/dropped.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-body')
    expect(deleted.files[0].op).toBe('delete')
    expect(deleted.files[0].newPath).toBe('')
  })

  it('hunk-body edges: \\ No newline marker, blank-line continuation, non-prefixed context', () => {
    const parsed = parsePatch(
      ['--- a/f.ts', '+++ b/f.ts', '@@ -1,2 +1,2 @@', ' a', '\\ No newline at end of file', '-b', '+b2', '', ' c'].join('\n'),
    )
    const hunk = parsed.files[0].hunks[0]
    // The blank line continues the body (the next line is a body-class
    // member), so the trailing context line lands in the SAME hunk.
    expect(hunk.lines).toEqual([
      { type: 'context', text: 'a' },
      { type: 'del', text: 'b' },
      { type: 'add', text: 'b2' },
      { type: 'context', text: 'c' },
    ])
  })

  it('a line with no prefix inside a hunk body is context verbatim', () => {
    const parsed = parsePatch('--- a/f.ts\n+++ b/f.ts\n@@ -1 +1 @@\nbare context line')
    expect(parsed.files[0].hunks[0].lines).toEqual([{ type: 'context', text: 'bare context line' }])
  })
})

describe('M26 killers — applyPatchFile op outcomes and rejection reasons', () => {
  const updatePatch = (): ParsedPatch =>
    parsePatch('--- a/f.ts\n+++ b/f.ts\n@@ -2,3 +2,3 @@\n two\n-three\n+three!\n four')

  it('delete with content on disk succeeds; missing/empty file fails with the reason', () => {
    const file = parsePatch('--- a/gone.ts\n+++ /dev/null').files[0]
    const ok = applyPatchFile({ ...file, op: 'delete', oldPath: 'gone.ts' }, 'content\n')
    expect(ok.ok).toBe(true)
    expect(ok.after).toBeNull()
    expect(ok.before).toBe('content\n')
    const missing = applyPatchFile({ ...file, op: 'delete', oldPath: 'gone.ts' }, null)
    expect(missing.ok).toBe(false)
    expect(missing.reason).toBe('file missing on disk (nothing to delete)')
  })

  it('rename carries the disk bytes; a missing source fails with the reason', () => {
    const file: ParsedPatch['files'][number] = {
      op: 'rename',
      oldPath: 'a.ts',
      newPath: 'b.ts',
      hunks: [],
    }
    const ok = applyPatchFile(file, 'payload')
    expect(ok.ok).toBe(true)
    expect(ok.path).toBe('b.ts')
    expect(ok.after).toBe('payload')
    const missing = applyPatchFile(file, null)
    expect(missing.ok).toBe(false)
    expect(missing.reason).toBe('rename source missing on disk')
  })

  it('create on an occupied path fails; create honours a trailing empty add line', () => {
    const file = parsePatch('--- /dev/null\n+++ b/new.ts\n@@ -0,0 +2 @@\n+one\n+').files[0]
    const occupied = applyPatchFile(file, 'already here')
    expect(occupied.ok).toBe(false)
    expect(occupied.reason).toBe('file already exists on disk')
    const created = applyPatchFile(file, null)
    // the trailing empty add line suppresses the final newline
    expect(created.after).toBe('one\n')
  })

  it('update on a missing file fails with the actionable reason', () => {
    const result = applyPatchFile(updatePatch().files[0], null)
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('file missing on disk (an update needs an existing file)')
  })

  it('rejected hunks carry the reviewer reason and do not fail the apply', () => {
    const result = applyPatchFile(updatePatch().files[0], 'one\ntwo\nthree\nfour\n', {
      acceptedHunks: new Set(),
    })
    expect(result.hunks[0]).toMatchObject({
      applied: false,
      confidence: 0,
      reason: 'rejected by reviewer (not in the accepted set)',
    })
    expect(result.ok).toBe(true)
    expect(result.after).toBe('one\ntwo\nthree\nfour\n')
  })

  it('a pure insertion hunk lands at its declared position', () => {
    const file = parsePatch('--- a/f.ts\n+++ b/f.ts\n@@ -2,0 +3,2 @@\n+ins1\n+ins2').files[0]
    const result = applyPatchFile(file, 'a\nb\nc')
    expect(result.ok).toBe(true)
    expect(result.after).toBe('a\nins1\nins2\nb\nc')
    expect(result.hunks[0]).toMatchObject({ applied: true, offset: 0, confidence: 1 })
  })

  it('an unmatched hunk fails with the search-scope reason', () => {
    const file = parsePatch('--- a/f.ts\n+++ b/f.ts\n@@ -2,1 +2,1 @@\n-absent context\n+new').files[0]
    const result = applyPatchFile(file, 'a\nb\nc\n')
    expect(result.ok).toBe(false)
    expect(result.hunks[0].reason).toBe(
      'no match found for hunk context (searched the whole file, exact and whitespace-tolerant)',
    )
  })

  it('a whitespace-tolerant match keeps the disk bytes on context lines', () => {
    const file = parsePatch('--- a/f.ts\n+++ b/f.ts\n@@ -1,2 +1,2 @@\n ctx\n-x\n+y').files[0]
    // exact match fails on the trailing spaces; the trimEnd-tolerant pass
    // matches and the context line keeps the DISK bytes verbatim.
    const result = applyPatchFile(file, 'ctx  \nx\n')
    expect(result.hunks[0]).toMatchObject({ applied: true, confidence: 0.8 })
    expect(result.after).toBe('ctx  \ny\n')
  })
})

describe('M26 killers — reversePatch and renderRejReport', () => {
  it('reverse swaps sides, ops and paths (apply(reverse(p)) restores)', () => {
    const patch = parsePatch(
      'diff --git a/old.ts b/renamed.ts\nrename from old.ts\nrename to renamed.ts\n--- a/old.ts\n+++ b/renamed.ts\n@@ -1,2 +1,2 @@\n ctx\n-old\n+new',
    )
    const reversed = reversePatch(patch)
    const file = reversed.files[0]
    expect(file.op).toBe('rename')
    expect(file.oldPath).toBe('renamed.ts')
    expect(file.newPath).toBe('old.ts')
    expect(file.hunks[0]).toMatchObject({ oldStart: 1, oldCount: 2, newStart: 1, newCount: 2 })
    expect(file.hunks[0].lines).toEqual([
      { type: 'context', text: 'ctx' },
      { type: 'add', text: 'old' },
      { type: 'del', text: 'new' },
    ])
  })

  it('reverse flips create↔delete', () => {
    const created = reversePatch(parsePatch('--- /dev/null\n+++ b/made.ts\n@@ -0,0 +1 @@\n+x'))
    expect(created.files[0].op).toBe('delete')
    const deleted = reversePatch(parsePatch('--- a/dropped.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x'))
    expect(deleted.files[0].op).toBe('create')
  })

  it('renderRejReport writes the .rej document for failed hunks only', () => {
    const patch = parsePatch('--- a/f.ts\n+++ b/f.ts\n@@ -2,1 +2,1 @@\n-absent\n+present')
    const result = applyPatchFile(patch.files[0], 'a\nb\nc\n')
    const report = renderRejReport(patch, [result])
    expect(report).toBe(
      [
        '--- f.ts.rej',
        '+++ f.ts.rej',
        '# Hunk #1 — no match found for hunk context (searched the whole file, exact and whitespace-tolerant)',
        '@@ -2,1 +2,1 @@',
        '-absent',
        '+present',
      ].join('\n'),
    )
  })

  it('renderRejReport is empty when everything applied or the path is unknown', () => {
    const patch = parsePatch('--- a/f.ts\n+++ b/f.ts\n@@ -1,1 +1,1 @@\n-a\n+b')
    const applied = applyPatchFile(patch.files[0], 'a\n')
    expect(renderRejReport(patch, [applied])).toBe('')
    const stranger = { ...applied, path: 'not/in/patch.ts' }
    expect(renderRejReport(patch, [stranger])).toBe('')
  })
})

describe('M26 killers — planPatchWrites routing', () => {
  const policy = { denyGlobs: ['sealed/**'] }

  it('deny-glob targets are blocked with the policy reason', () => {
    const patch = parsePatch('--- /dev/null\n+++ b/sealed/x.ts\n@@ -0,0 +1 @@\n+data')
    const plan = planPatchWrites(patch, () => null, policy)
    expect(plan.plans).toEqual([])
    expect(plan.blocked).toEqual([
      { op: 'create', path: 'sealed/x.ts', reason: 'write-deny: denied by policy glob' },
    ])
  })

  it('delete and rename are blocked with the ADR 0073 reason, not silently dropped', () => {
    const del = parsePatch('--- a/gone.ts\n+++ /dev/null').files[0]
    const plan = planPatchWrites({ style: 'git', files: [del] }, () => 'bytes')
    expect(plan.blocked).toEqual([
      {
        op: 'delete',
        path: 'gone.ts',
        reason:
          'delete/rename is not a content write (the M17 journal has no delete-shaped record; ADR 0073 §4)',
      },
    ])
    const ren: ParsedPatch['files'][number] = { op: 'rename', oldPath: 'a', newPath: 'b', hunks: [] }
    const plan2 = planPatchWrites({ style: 'git', files: [ren] }, () => 'bytes')
    expect(plan2.blocked[0].op).toBe('rename')
  })

  it('create/update produce validated write plans and per-path accepted hunk subsets', () => {
    const patch = parsePatch(
      '--- a/f.ts\n+++ b/f.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n@@ -3,1 +3,1 @@\n-c\n+d',
    )
    const accepted = new Set<number>([0])
    const plan = planPatchWrites(patch, () => 'a\nb\nc\n', undefined, {
      acceptedHunks: new Map([['f.ts', accepted]]),
    })
    expect(plan.results[0].hunks[0].applied).toBe(true)
    expect(plan.results[0].hunks[1]).toMatchObject({ applied: false })
    expect(plan.plans).toHaveLength(1)
    expect(plan.plans[0].path).toBe('f.ts')
    // the patch rewrote an existing file → mode overwrite → needs-confirm
    expect(plan.plans[0].verdict.verdict).toBe('needs-confirm')
    expect(plan.plans[0].plan.after).toBe('b\nb\nc\n')
  })
})

describe('M26 killers — planPatchPipeline + failure context + ledger', () => {
  it('an unknown preset fails with the known-preset list; a bad gate fails E_INVALID', () => {
    const bad = planPatchPipeline({ preset: 'nope' }, {})
    expect(bad).toMatchObject({ ok: false, code: 'E_PRESET' })
    expect(bad.ok === false && bad.reason).toContain('known: ' + Object.keys(PATCH_PIPELINE_PRESETS).join(', '))
    const badGate = planPatchPipeline({ onFailure: 'explode' }, {})
    expect(badGate).toMatchObject({ ok: false, code: 'E_INVALID' })
  })

  it('verify names are trimmed, deduplicated and unknown ones reported, never planned', () => {
    const plan = planPatchPipeline(
      { preset: 'default', verify: [' fmt ', 'fmt', ' fmt', '', 'mystery'] },
      { commands: { fmt: 'oxfmt' } },
    )
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.plan.unknownCommands).toEqual(['mystery'])
    expect(plan.plan.steps.filter((s) => s.kind === 'verify').map((s) => 'command' in s ? s.command : '')).toEqual(['fmt'])
  })

  it('pipelineFailureContext embeds the exit code and the stderr tail fence', () => {
    const ctx = pipelineFailureContext({
      pipeline: 'm82',
      stepName: 'fmt',
      kind: 'verify',
      reason: 'formatter refused',
      command: 'oxfmt',
      exitCode: 2,
      stderr: 'x'.repeat(PIPELINE_STDERR_TAIL_CHARS + 40),
    })
    expect(ctx.command).toBe('oxfmt')
    expect(ctx.exitCode).toBe(2)
    expect(ctx.stderrTail).toHaveLength(PIPELINE_STDERR_TAIL_CHARS)
    expect(ctx.attachText).toContain('exit code 2')
    expect(ctx.attachText).toContain('~~~')
    const quiet = pipelineFailureContext({
      pipeline: 'p',
      stepName: 's',
      kind: 'format',
      reason: 'r',
      stdout: 'out only',
    })
    // the tail falls back to stdout when stderr is empty
    expect(quiet.stderrTail).toBe('out only')
    expect(quiet.attachText).toContain('~~~')
    const silent = pipelineFailureContext({
      pipeline: 'p',
      stepName: 's',
      kind: 'format',
      reason: 'r',
    })
    expect(silent.stderrTail).toBe('')
    expect(silent.attachText).not.toContain('~~~')
    expect(silent.attachText).not.toContain('exit code')
  })

  it('the run ledger evicts the oldest entry beyond the cap (bounded memory)', () => {
    const ledger = new PipelineRunLedger({ maxEntries: PIPELINE_LEDGER_MAX_ENTRIES })
    for (let i = 0; i < PIPELINE_LEDGER_MAX_ENTRIES + 4; i++) {
      ledger.record('run-' + i, {
        id: 'run-' + i,
        ws: 'w',
        pipeline: 'default',
        status: 'completed',
        ok: true,
        steps: [],
        applied: [],
        reverted: [],
        failure: null,
        unknownCommands: [],
      })
    }
    expect(ledger.begin('run-0')).toBe(true)
    expect(ledger.lookup('run-0')).toBeNull()
    expect(ledger.lookup('run-3')).toBeNull()
    expect(ledger.lookup('run-7')).not.toBeNull()
    expect(ledger.begin('run-7')).toBe(false)
  })
})
