/**
 * M75 (milestones/M75.md) — the audit log: entry schema, hash chain,
 * retention and the audited-method table.
 *
 * ROADMAP.md §14 pins the milestone row "M75 Audit log and activity
 * timeline (SEC)". Scope pinned here (quoted verbatim from
 * milestones/M75.md):
 *   - "Append-only log with per-entry hash chain and rotation" → the chain
 *     primitives (genesis prev, recomputable per-entry hash) the companion
 *     store persists; rotation is the store's half
 *     (packages/companion/test/audit.unit.test.ts).
 *   - "Entry schema with actor, capability, target, outcome, duration;
 *     secrets never logged." → buildAuditEntry validates the schema and
 *     redacts detail fields through the M18 engine before they land.
 *   - "Export JSONL and verify-chain command." → verifyAuditChain +
 *     serializeAuditJsonl.
 *   - "Retention settings." → planRetention (newest-kept, bounded).
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Tampering is detected by verify-chain." → every field flip answers
 *     brokenAt with the first corrupted seq.
 *   - "No sensitive content in the log (canary test)." → a detail string
 *     carrying an AWS access key or a GitHub token lands redacted.
 */
import { describe, expect, it } from 'vitest'
import {
  AUDIT_GENESIS,
  AUDITED_METHODS,
  auditTargetForMethod,
  buildAuditEntry,
  parseAuditJsonl,
  planRetention,
  serializeAuditJsonl,
  verifyAuditChain,
  type AuditEntry,
} from '../src/audit-log.ts'

const BASE = {
  actor: 'extension' as const,
  capability: 'fs.write',
  action: 'fs.write',
  target: 'src/app/main.ts',
  outcome: 'ok' as const,
}

async function chain(n: number): Promise<AuditEntry[]> {
  const entries: AuditEntry[] = []
  let prev = AUDIT_GENESIS
  for (let i = 1; i <= n; i++) {
    const entry = await buildAuditEntry(
      { ...BASE, target: 'src/file-' + i + '.ts', detail: i % 2 === 0 ? 'batch ' + i : undefined },
      { seq: i, prevHash: prev, now: '2026-12-12T00:00:0' + (i % 10) + '.000Z' }
    )
    entries.push(entry)
    prev = entry.hash
  }
  return entries
}

describe('M75 — the entry schema and the hash chain', () => {
  it('builds schema-complete entries linked to the genesis hash', async () => {
    const entries = await chain(3)
    expect(entries[0]?.prev).toBe(AUDIT_GENESIS)
    expect(entries[1]?.prev).toBe(entries[0]?.hash)
    expect(entries[1]?.seq).toBe(2)
    for (const entry of entries) {
      expect(entry.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      expect(entry.actor).toBe('extension')
      expect(entry.capability).toBe('fs.write')
      expect(entry.outcome).toBe('ok')
      expect(entry.hash).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  it('records durationMs when the caller measured it', async () => {
    const entry = await buildAuditEntry(
      { ...BASE, durationMs: 12 },
      { seq: 1, prevHash: AUDIT_GENESIS, now: '2026-12-12T00:00:00.000Z' }
    )
    expect(entry.durationMs).toBe(12)
    expect(
      'durationMs' in
        (await buildAuditEntry(BASE, {
          seq: 1,
          prevHash: AUDIT_GENESIS,
          now: '2026-12-12T00:00:00.000Z',
        }))
    ).toBe(false)
  })

  it('verifies an untouched chain (the verify-chain command)', async () => {
    const entries = await chain(10)
    const verdict = await verifyAuditChain(entries)
    expect(verdict.ok).toBe(true)
    expect(verdict.brokenAt).toBeUndefined()
  })

  it('detects tampering of any field (acceptance: "Tampering is detected by verify-chain")', async () => {
    const entries = await chain(6)
    for (const flip of [
      (e: AuditEntry) => ({ ...e, target: 'src/evil.ts' }),
      (e: AuditEntry) => ({ ...e, outcome: 'denied' as const }),
      (e: AuditEntry) => ({ ...e, actor: 'cli' as const }),
      (e: AuditEntry) => ({ ...e, ts: '2020-01-01T00:00:00.000Z' }),
      (e: AuditEntry) => ({ ...e, seq: 99 }),
    ]) {
      for (const at of [0, 3, 5]) {
        const tampered = entries.map((e, i) => (i === at ? flip(e) : e))
        const verdict = await verifyAuditChain(tampered)
        expect(verdict.ok).toBe(false)
        expect(verdict.brokenAt).toBe(at + 1)
      }
    }
  })

  it('refuses a broken seq order and an unknown first prev', async () => {
    const entries = await chain(3)
    expect((await verifyAuditChain([entries[1]!, entries[2]!])).ok).toBe(false)
    expect(
      (await verifyAuditChain([{ ...entries[0]!, prev: 'f'.repeat(64) }, entries[1]!])).ok
    ).toBe(false)
  })
})

describe('M75 — secrets never logged (the canary)', () => {
  it('redacts secret-shaped detail before the entry exists', async () => {
    // Assembled from parts so this test file itself never carries a live
    // secret shape (the M18 corpus discipline).
    const aws = ['AKIA', 'QZXD4PLNK7ZJBOC2'].join('')
    const entry = await buildAuditEntry(
      { ...BASE, detail: 'wrote config with AWS_ACCESS_KEY_ID=' + aws },
      { seq: 1, prevHash: AUDIT_GENESIS, now: '2026-12-12T00:00:00.000Z' }
    )
    expect(entry.detail).toBeDefined()
    expect(entry.detail).not.toContain(aws)
    expect(entry.detail).toContain('<REDACTED:')
    const scan = await verifyAuditChain([entry])
    expect(scan.ok).toBe(true)
  })

  it('redacts GitHub tokens in thread labels too', async () => {
    const token = ['ghp_', 'RqStUvWxYz0123456789AbCdEfGhIjKlMnOp'].join('')
    const entry = await buildAuditEntry(
      { ...BASE, thread: 'token ' + token, detail: undefined },
      { seq: 1, prevHash: AUDIT_GENESIS, now: '2026-12-12T00:00:00.000Z' }
    )
    expect(entry.thread).toBeDefined()
    expect(entry.thread).not.toContain(token)
  })
})

describe('M75 — the audited-method table and targets', () => {
  it('pins exactly the sensitive actions the companion records', () => {
    // "Record every sensitive action (reads of attachments, writes,
    // commands, installs)" — the policy decisions ride the same log (M74:
    // "Audit events emitted for each decision").
    expect(AUDITED_METHODS).toEqual([
      'fs.read',
      'fs.write',
      'fs.writeConfirm',
      'fs.undo',
      'git.diff',
      'git.context',
      'format.code',
      'commands.list',
      'commands.run',
      'skills.install',
      'skills.update',
      'skills.remove',
      'workspace.trust',
      'capability.grant',
      'capability.revoke',
      'capability.lock',
      // M81: checkpoints touch the whole workspace (snapshots capture it,
      // restores rewrite it) — every checkpoint action is audited.
      'checkpoint.snapshot',
      'checkpoint.restore',
      'checkpoint.prune',
      'patch.pipeline.run',
      'review.revertHunk',
      'review.stage',
      'git.branch',
      'git.commit',
      // M86: the keychain surface — "Audit entries on access"; the target
      // is the reference (the value never reaches the entry builder).
      'secret.set',
      'secret.delete',
      'secret.list',
      'secret.test',
      // M97: the MCP power flows — connect (process spawn) and every
      // tools/call, targeted by the server (or server/tool pair); the
      // call arguments never ride the target.
      'mcp.connect',
      'mcp.call',
      // RFC-0002: the composition surface — the signed manifest arriving,
      // every drive-along step, the gate answer and the abort (with its
      // undo chain) are audited with the manifest id / run id; the tool
      // arguments never ride the target (the M97 rule).
      'composition.plan',
      'composition.step',
      'composition.confirm',
      'composition.abort',
      // M146: the automation surface — every CLI/external automation
      // action is audited with its target; there is no send method.
      'automation.open',
      'automation.attach',
      'automation.insert',
      'automation.authorize',
      // M163: the editor-bridge surface — the IDE attach commands ride
      // the automation queue and the apply round trip audits with the
      // request id (the write audits as fs.write with its path).
      'ide.attach',
      'ide.apply.confirm',
      'ide.apply.resolve',
    ])
  })

  it('resolves the exact target from wire params', () => {
    expect(auditTargetForMethod('fs.read', { path: 'src/index.ts' })).toBe('src/index.ts')
    expect(auditTargetForMethod('fs.write', { relPath: 'src/a.ts' })).toBe('src/a.ts')
    expect(auditTargetForMethod('format.code', { lang: 'ts' })).toBe('format:ts')
    expect(auditTargetForMethod('skills.install', { repo: 'o/r', name: 'n' })).toBe('skills:n')
    expect(auditTargetForMethod('capability.grant', { cap: 'fs.write' })).toBe('policy:fs.write')
    expect(auditTargetForMethod('workspace.trust', { ws: 'w-1', decision: 'trust' })).toBe(
      'trust:w-1'
    )
    expect(auditTargetForMethod('fs.browse', {})).toBeNull()
    expect(auditTargetForMethod('nope', {})).toBeNull()
  })
})

describe('M75 — JSONL export and retention settings', () => {
  it('round-trips entries through the JSONL export', async () => {
    const entries = await chain(4)
    const jsonl = serializeAuditJsonl(entries)
    expect(jsonl.split('\n').filter((l) => l !== '')).toHaveLength(4)
    expect(parseAuditJsonl(jsonl)).toEqual(entries)
  })

  it('planRetention keeps the newest entries within the cap', () => {
    const entries = [1, 2, 3, 4, 5].map((seq) => ({ seq })) as unknown as AuditEntry[]
    const plan = planRetention(entries, { maxEntries: 2, now: '2026-12-12T00:00:00.000Z' })
    expect(plan.keep.map((e) => e.seq)).toEqual([4, 5])
    expect(plan.dropped).toBe(3)
  })

  it('planRetention honors the age setting', () => {
    const entries = [
      { seq: 1, ts: '2026-01-01T00:00:00.000Z' },
      { seq: 2, ts: '2026-12-12T00:00:00.000Z' },
    ] as unknown as AuditEntry[]
    const plan = planRetention(entries, { maxAgeDays: 30, now: '2026-12-12T00:00:00.000Z' })
    expect(plan.keep.map((e) => e.seq)).toEqual([2])
    expect(plan.dropped).toBe(1)
  })
})
