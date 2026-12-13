/**
 * M102 (milestones/M102.md, ROADMAP §5 P3) — cross-platform parity QA and
 * ARM support. Scope lines and acceptance criteria, quoted:
 *
 *   "Test matrix with VM/cloud runners for each OS/arch."
 *   "Unicode, long path, case-insensitive FS, network drive and WSL scenarios."
 *   "Matrix green with documented exceptions only."
 *   "Install success rate ≥ 98% in the scripted matrix."
 *   "Long-path and Unicode tests pass."
 *
 * The harness lives in `packages/testkit/src/platform-parity/`: hostile
 * fixture trees (Unicode, > 260-char paths, case collisions, Windows
 * reserved device names, trailing dots/spaces, illegal chars), scenario
 * plans that run against the REAL policy code (`checkWritePath`,
 * `isInside`) over a fs port, the documented-exception matrix with the
 * same code-enforced gap discipline the M151 browser parity uses, and the
 * scripted install matrix over the REAL M67 registration derivations.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { checkWritePath, isInside } from '../../core/src/path-policy.ts'
import { isCaseSensitive } from '../../core/src/path-policy.ts'
import { buildHostileTree, HOSTILE_TREE_CASES } from '../src/platform-parity/fixtures.ts'
import {
  buildPlatformMatrix,
  PLATFORM_TARGETS,
  renderPlatformParityMatrix,
  summarizeScenarioRuns,
} from '../src/platform-parity/matrix.ts'
import { runInstallMatrix } from '../src/platform-parity/install-matrix.ts'
import { runPlatformScenarios } from '../src/platform-parity/scenarios.ts'

const HOST_PLATFORM = (() => {
  switch (os.platform()) {
    case 'win32':
      return 'win32'
    case 'darwin':
      return 'darwin'
    default:
      return 'linux'
  }
})()

describe('M102 fixture trees — hostile names are table-driven, never invented per test', () => {
  it('builds the hostile tree over every documented case class', () => {
    expect(HOSTILE_TREE_CASES.map((c) => c.id)).toEqual(
      expect.arrayContaining([
        'unicode-cjk',
        'unicode-rtl',
        'unicode-combining',
        'long-path-260',
        'long-path-1024',
        'case-collision',
        'reserved-device-name',
        'trailing-dot',
        'trailing-space',
        'illegal-char',
      ])
    )
    const tree = buildHostileTree()
    expect(tree.length).toBeGreaterThanOrEqual(10)
    for (const entry of tree) {
      expect(entry.relPath.length).toBeGreaterThan(0)
      expect(entry.label.length).toBeGreaterThan(0)
    }
    // The long-path classes really are over the MAX_PATH boundary.
    const long260 = tree.find((e) => e.id === 'long-path-260')
    expect(long260?.relPath.length).toBeGreaterThan(260)
    const long1024 = tree.find((e) => e.id === 'long-path-1024')
    expect(long1024?.relPath.length).toBeGreaterThan(1024)
  })
})

describe('M102 scenarios — Unicode and long-path pass on every host (the plan bar)', () => {
  it('runs the host-runnable scenarios against the real fs with zero fails', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m102-'))
    try {
      const summary = runPlatformScenarios({ platform: HOST_PLATFORM, fsRoot: root })
      const fails = summary.verdicts.filter((v) => v.verdict === 'fail')
      expect(fails, 'no scenario may fail on its own platform: ' + JSON.stringify(fails)).toEqual(
        []
      )
      // The plan's explicit bar: "Long-path and Unicode tests pass."
      for (const id of ['unicode-cjk', 'unicode-rtl', 'unicode-combining', 'long-path-260']) {
        const verdict = summary.verdicts.find((v) => v.scenarioId === id)
        expect(verdict, `scenario ${id} must run on ${HOST_PLATFORM}`).toBeDefined()
        expect(verdict?.verdict, `${id} must pass or carry a documented exception`).not.toBe('fail')
        if (verdict?.verdict === 'documented-exception') {
          expect(verdict.gapText?.length ?? 0).toBeGreaterThan(10)
          expect(verdict.owningSeam?.length ?? 0).toBeGreaterThan(3)
        }
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('every scenario answers a typed verdict — never a silent skip', () => {
    const summary = runPlatformScenarios({
      platform: HOST_PLATFORM,
      fsRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m102-b-')),
    })
    expect(summary.verdicts.length).toBeGreaterThanOrEqual(8)
    for (const verdict of summary.verdicts) {
      expect(['pass', 'documented-exception', 'unsupported-on-host', 'fail']).toContain(
        verdict.verdict
      )
      if (verdict.verdict === 'unsupported-on-host') {
        expect(verdict.unsupportedWhy, 'a skip must name why the host cannot reach it').toContain(
          verdict.platform
        )
      }
    }
  })

  it('preserves Unicode byte-identity through the real fs round-trip', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m102-c-'))
    try {
      const summary = runPlatformScenarios({ platform: HOST_PLATFORM, fsRoot: root })
      const unicode = summary.verdicts.filter((v) => v.scenarioId.startsWith('unicode'))
      expect(unicode.length).toBeGreaterThanOrEqual(3)
      for (const verdict of unicode) {
        expect(verdict.verdict).toBe('pass')
        expect(verdict.evidence?.contentIdentical).toBe(true)
        expect(verdict.evidence?.namePreserved).toBe(true)
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('M102 matrix — green with documented exceptions only (code-enforced)', () => {
  it('declares the full OS/arch target set including ARM (the plan title)', () => {
    const labels = PLATFORM_TARGETS.map((t) => t.label)
    expect(labels).toEqual(
      expect.arrayContaining([
        'windows-x64',
        'windows-arm64',
        'macos-x64',
        'macos-arm64',
        'linux-x64',
        'linux-arm64',
      ])
    )
  })

  it('refuses to build a matrix whose degraded rows lack gap text and an owning seam', () => {
    const broken = PLATFORM_TARGETS.map((t) => ({ ...t, expectations: {} }))
    expect(() => buildPlatformMatrix(broken)).toThrow()
    const matrix = buildPlatformMatrix(PLATFORM_TARGETS)
    expect(matrix.rows.length).toBe(PLATFORM_TARGETS.length)
  })

  it('every degraded expectation names a documented gap and an owning seam', () => {
    const matrix = buildPlatformMatrix(PLATFORM_TARGETS)
    for (const row of matrix.rows) {
      for (const cell of row.cells) {
        if (cell.expected === 'documented-exception') {
          expect(cell.gapText?.length ?? 0).toBeGreaterThan(10)
          expect(cell.owningSeam?.length ?? 0).toBeGreaterThan(3)
        }
        if (cell.expected === 'unsupported-on-host') {
          expect(cell.gapText?.length ?? 0).toBeGreaterThan(10)
        }
      }
    }
  })

  it('pins the committed docs/platform-parity.md matrix lines against the engine (docs-match-code)', () => {
    const matrix = buildPlatformMatrix(PLATFORM_TARGETS)
    const rendered = renderPlatformParityMatrix(matrix)
    const docsPath = path.resolve(import.meta.dirname, '../../../docs/platform-parity.md')
    const docs = fs.readFileSync(docsPath, 'utf8')
    // Every rendered matrix line must appear verbatim in the committed doc —
    // a stale docs/platform-parity.md fails here instead of lying to users.
    for (const line of rendered.split('\n')) {
      if (!line.startsWith('| `')) continue
      expect(docs.split('\n'), `docs/platform-parity.md must carry the line: ${line}`).toContain(
        line
      )
    }
  })
})

describe('M102 scripted install matrix — success rate ≥ 98% over the real M67 derivations', () => {
  it('drives every platform × browser registration target to a valid manifest', () => {
    const result = runInstallMatrix({
      home: '/home/vexel-m102',
      devExtensionIds: ['vexel-dev-fixture'],
    })
    expect(result.pairs).toBeGreaterThan(20)
    expect(result.successRate).toBeGreaterThanOrEqual(0.98)
    expect(result.failures).toEqual([])
    // Windows rows answer registry commands, never manifest dirs.
    const winRows = result.rows.filter((r) => r.platform === 'win32')
    expect(winRows.length).toBeGreaterThan(0)
    for (const row of winRows) {
      expect(row.registryKey).toContain('HKCU\\')
      expect(row.manifestValid).toBe(true)
    }
  })
})

describe('M102 policy parity — the case-fold decision matches the platform class', () => {
  it('isCaseSensitive matches the host OS and isInside honors it', () => {
    const hostCaseSensitive = HOST_PLATFORM === 'linux'
    expect(isCaseSensitive(HOST_PLATFORM)).toBe(hostCaseSensitive)
    // On a case-insensitive platform the policy's caseFold option must
    // treat A.ts and a.ts as the same file; on Linux they are distinct.
    const root = '/ws'
    if (hostCaseSensitive) {
      expect(isInside(root, '/WS/child', { caseFold: false })).toBe(false)
      expect(isInside(root, '/WS/child', { caseFold: true })).toBe(true)
    }
    expect(isInside(root, root + '/child')).toBe(true)
    expect(isInside(root, root + '/../outside')).toBe(false)
  })

  it('the hostile tree paths stay policy-clean or deny with a stable reason', () => {
    for (const entry of buildHostileTree()) {
      const verdict = checkWritePath(entry.relPath)
      if (entry.policyAllowed) expect(verdict.ok, entry.relPath).toBe(true)
      else expect(verdict.ok, entry.relPath).toBe(false)
    }
  })
})

describe('M102 summarize — the CLI gate is honest about skips', () => {
  it('summarizeScenarioRuns separates passes from documented exceptions', () => {
    const summary = runPlatformScenarios({
      platform: HOST_PLATFORM,
      fsRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m102-d-')),
    })
    const rollup = summarizeScenarioRuns(summary)
    expect(rollup.passes + rollup.exceptions + rollup.unsupported + rollup.fails).toBe(
      summary.verdicts.length
    )
    expect(rollup.fails).toBe(0)
    expect(rollup.green).toBe(true)
  })
})
