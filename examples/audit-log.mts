/**
 * M75 example — the audit log: hash chain, tail filters, verify-chain,
 * retention.
 *
 * Walks the surface M75 introduces (milestones/M75.md) over the companion
 * service host with a mounted audit store:
 *
 *   fs.read            -> the attachment read lands in the log ("reads of
 *                         attachments, writes, commands, installs")
 *   fs.write           -> a granted write lands with outcome ok and its
 *                         duration; an ungranted one lands as 'denied'
 *   audit.tail         -> newest-first pages with capability/outcome/text
 *                         filters
 *   audit.verify       -> the chain recomputes ("Tampering is detected by
 *                         verify-chain")
 *   tamper             -> an edited line on disk breaks the chain at that
 *                         position
 *   audit.export       -> the JSONL export (oldest first)
 *   audit.retention    -> the retention settings trim the store to the
 *                         newest cap
 *
 * Run: node examples/audit-log.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServiceHost } from '../packages/companion/src/services/index.ts'
import { createPolicyStore } from '../packages/companion/src/policy.ts'
import { createAuditStore } from '../packages/companion/src/audit.ts'
import { createTrustStore } from '../packages/companion/src/trust.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m75-demo-'))
fs.mkdirSync(path.join(root, 'src'), { recursive: true })
fs.writeFileSync(path.join(root, 'src', 'index.ts'), 'export const answer = 42\n')

const record = { id: 'w-m75-demo', name: 'm75-demo', path: root }
const trust = createTrustStore(null)
trust.set(record.id, 'trusted')
const policy = createPolicyStore(null)
const audit = createAuditStore({ file: path.join(root, '.audit-demo.jsonl') })

const host = createServiceHost({ workspaces: [record], trust, policy, audit })
const CAPS = ['fs.read', 'fs.write', 'exec', 'git', 'index', 'workspace', 'policy']
const call = async (method: string, params: unknown): Promise<unknown> =>
  host.dispatch({ method, params, caps: CAPS, signal: new AbortController().signal })
const show = (label: string, value: unknown): void => console.log(label, JSON.stringify(value))

// 1 — sensitive actions land in the log with outcomes and durations.
show('[fs.read]', await call('fs.read', { ws: record.id, path: 'src/index.ts' }))
await call('capability.grant', {
  wsId: record.id,
  cap: 'fs.write',
  scope: { kind: 'workspace' },
  duration: 'session',
})
show(
  '[fs.write] granted:',
  await call('fs.write', { ws: record.id, relPath: 'src/new.ts', content: 'x\n' })
)
try {
  // The session grant covers this write too — it lands; the revocation
  // below is what starts denying.
  await call('fs.write', { ws: record.id, relPath: 'src/other.ts', content: 'y\n' })
} catch {
  // The audit record is the interesting part, not the error.
}
await call('capability.revoke', { cap: 'fs.write' })
try {
  await call('fs.write', { ws: record.id, relPath: 'src/after-revoke.ts', content: 'z\n' })
} catch (err) {
  show('[fs.write] after revoke (denied entry):', { code: (err as Error & { code: string }).code })
}

// 2 — tail filters answer newest-first.
const tail = (await call('audit.tail', { limit: 10 })) as {
  total: number
  entries: Array<{ seq: number; action: string; outcome: string; durationMs?: number }>
}
show('[audit.tail] total:', tail.total)
console.log(
  '[audit.tail] newest-first:',
  tail.entries.map((e) => e.seq + ':' + e.action + ':' + e.outcome)
)
show(
  '[audit.tail] denied only:',
  ((await call('audit.tail', { outcome: 'denied' })) as { total: number }).total
)

// 3 — verify-chain recomputes the whole chain.
show('[audit.verify]', await call('audit.verify', {}))

// 4 — tampering is detected at the edited position.
const lines = fs.readFileSync(path.join(root, '.audit-demo.jsonl'), 'utf8').trim().split('\n')
const record2 = JSON.parse(lines[1]!) as Record<string, unknown>
record2.target = 'src/tampered.ts'
lines[1] = JSON.stringify(record2)
fs.writeFileSync(path.join(root, '.audit-demo.jsonl'), lines.join('\n') + '\n')
const tampered = createAuditStore({ file: path.join(root, '.audit-demo.jsonl') })
show('[audit.verify] after tamper:', await tampered.verifyChain())

// 5 — export JSONL (oldest first) and retention.
const exported = (await call('audit.export', {})) as { count: number }
show('[audit.export] count:', exported.count)
show('[audit.retention]', await call('audit.retention', { maxEntries: 2 }))
show('[audit.tail] after retention:', ((await call('audit.tail', {})) as { total: number }).total)

fs.rmSync(root, { recursive: true, force: true })
console.log('done — the audit log walked end to end')
