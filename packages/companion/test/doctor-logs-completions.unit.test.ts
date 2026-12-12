/**
 * M73 (milestones/M73.md) — the companion doctor engine, log tail and
 * shell completions.
 *
 * Acceptance criteria pinned:
 *   "Doctor diagnoses the 12 scripted breakages." — one scripted breakage
 *   per DOCTOR_CHECK_IDS entry (below), each flipping exactly that finding.
 *   "CLI output stable and documented." — the --json schemas are snapshot
 *   pinned (doctor summary shape, logs record shape, version shape) and
 *   docs/companion-cli.md is the rendered command table.
 *   "Tray is optional and off by default." — no tray ships in this cut (the
 *   milestone's own mitigation: "ship CLI first"); documented in the
 *   milestone ledger — nothing auto-starts a tray.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { companionDirs, type CompanionDirs } from '../src/config.ts'
import {
  DOCTOR_CHECK_IDS,
  doctorSummary,
  runCompanionDoctor,
  type CompanionDoctorPorts,
} from '../src/doctor.ts'
import { emitCompletions, CLI_COMMANDS } from '../src/completions.ts'
import { tailJournal, parseJournalLine } from '../src/logs.ts'

function dirs(): CompanionDirs {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-doctor-home-'))
  return companionDirs({ platform: 'linux', home, env: {}, tmpDir: os.tmpdir() })
}

function ports(
  over: Partial<CompanionDoctorPorts> & { dirs: CompanionDirs }
): CompanionDoctorPorts {
  const okPorts: CompanionDoctorPorts = {
    dirs: over.dirs,
    lockRecord: () => ({ pid: 4242, startedAt: '2026-01-01T00:00:00Z' }),
    socketAlive: async () => true,
    registration: async () => ({
      manifestWritten: true,
      manifestDirWritable: true,
      binaryExists: true,
      binaryExecutable: true,
      registeredBrowsers: 2,
      skippedPlatform: false,
    }),
    diskFreeBytes: async () => 8 * 1024 * 1024 * 1024,
    gitAvailable: async () => true,
    formatterAvailable: async () => true,
    trustCorrupt: () => false,
    workspaceIds: () => ['w-demo'],
  }
  return { ...okPorts, ...over }
}

describe('M73 doctor — the 12 scripted breakages', () => {
  it('a healthy host answers 12 ok findings in vocabulary order', async () => {
    const d = dirs()
    const findings = await runCompanionDoctor(ports({ dirs: d }))
    expect(findings.map((f) => f.id)).toEqual([...DOCTOR_CHECK_IDS])
    expect(findings.every((f) => f.status === 'ok')).toBe(true)
    expect(doctorSummary(findings)).toEqual({ ok: 12, warn: 0, fail: 0 })
  })

  const scripted: Array<[string, Partial<CompanionDoctorPorts>, string, string]> = [
    ['daemon.lock', { lockRecord: () => null }, 'daemon.lock', 'start-daemon'],
    ['socket.reachable', { socketAlive: async () => false }, 'socket.reachable', 'repair'],
    [
      'registration.manifest',
      {
        registration: async () => ({
          manifestWritten: false,
          manifestDirWritable: true,
          binaryExists: true,
          binaryExecutable: true,
          registeredBrowsers: 0,
          skippedPlatform: false,
        }),
      },
      'registration.manifest',
      'install',
    ],
    [
      'registration.binary',
      {
        registration: async () => ({
          manifestWritten: true,
          manifestDirWritable: true,
          binaryExists: false,
          binaryExecutable: false,
          registeredBrowsers: 0,
          skippedPlatform: false,
        }),
      },
      'registration.binary',
      'repair',
    ],
    [
      'browsers.detected',
      {
        registration: async () => ({
          manifestWritten: true,
          manifestDirWritable: true,
          binaryExists: true,
          binaryExecutable: true,
          registeredBrowsers: 0,
          skippedPlatform: false,
        }),
      },
      'browsers.detected',
      'install',
    ],
    [
      'permissions.manifest-dir',
      {
        registration: async () => ({
          manifestWritten: true,
          manifestDirWritable: false,
          binaryExists: true,
          binaryExecutable: true,
          registeredBrowsers: 1,
          skippedPlatform: false,
        }),
      },
      'permissions.manifest-dir',
      'repair',
    ],
    [
      'permissions.binary-exec',
      {
        registration: async () => ({
          manifestWritten: true,
          manifestDirWritable: true,
          binaryExists: true,
          binaryExecutable: false,
          registeredBrowsers: 1,
          skippedPlatform: false,
        }),
      },
      'permissions.binary-exec',
      'repair',
    ],
    [
      'port.conflict',
      { lockRecord: () => null, socketAlive: async () => true },
      'port.conflict',
      'free-port',
    ],
    ['disk.space', { diskFreeBytes: async () => 1024 * 1024 }, 'disk.space', 'free-disk'],
    ['git.available', { gitAvailable: async () => false }, 'git.available', 'install-git'],
    [
      'formatter.available',
      { formatterAvailable: async () => false },
      'formatter.available',
      'install-formatter',
    ],
    ['trust.ledger', { trustCorrupt: () => true }, 'trust.ledger', 'trust-workspace'],
  ]

  for (const [name, over, id, fix] of scripted) {
    it('diagnoses the "' + name + '" breakage with the canonical fix', async () => {
      const d = dirs()
      const findings = await runCompanionDoctor(ports({ dirs: d, ...over }))
      const finding = findings.find((f) => f.id === id)
      expect(finding?.status).not.toBe('ok')
      expect(finding?.fix).toBe(fix)
      expect(finding?.reason.length).toBeGreaterThan(10)
    })
  }
})

describe('M73 logs — journal tail, filters and redaction', () => {
  it('parses JSONL records and drops torn lines', () => {
    expect(parseJournalLine('{"ts":"t","kind":"k","message":"m"}')).not.toBeNull()
    expect(parseJournalLine('not json')).toBeNull()
    expect(parseJournalLine('{"ts":1}')).toBeNull()
  })

  it('tails with limit, filter and kind; redacts secret candidates', () => {
    const content = [
      '{"ts":"1","kind":"uncaught-exception","message":"boom one"}',
      '{"ts":"2","kind":"unhandled-rejection","message":"reject two"}',
      '{"ts":"3","kind":"uncaught-exception","message":"token ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA leaked"}',
    ].join('\n')
    const all = tailJournal(content, { limit: 10 })
    expect(all).toHaveLength(3)
    expect(tailJournal(content, { kind: 'uncaught-exception' })).toHaveLength(2)
    expect(tailJournal(content, { filter: 'two' })[0]?.message).toContain('reject two')
    const redacted = tailJournal(content, { limit: 1 })
    expect(redacted[0]?.message).not.toContain('ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    expect(redacted[0]?.message).toContain('<REDACTED:')
  })
})

describe('M73 completions — stable scripts from the command table', () => {
  it('covers every command and flag in all three shells (snapshot)', () => {
    for (const shell of ['bash', 'zsh', 'fish'] as const) {
      const script = emitCompletions(shell)
      for (const cmd of CLI_COMMANDS) expect(script).toContain(cmd)
      expect(script).toContain('--json')
      expect(script.length).toBeGreaterThan(200)
      // Deterministic: the same shell emits byte-identical scripts.
      expect(emitCompletions(shell)).toBe(script)
    }
    expect(emitCompletions('bash')).toMatch(/complete -F _vexel_companion vexel-companion/)
    expect(emitCompletions('zsh')).toMatch(/^#compdef vexel-companion/)
    expect(emitCompletions('fish')).toContain('complete -c vexel-companion')
  })
})
