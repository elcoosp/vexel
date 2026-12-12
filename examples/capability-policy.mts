/**
 * M74 example — capability permissions and policy enforcement.
 *
 * Walks the surface M74 introduces (milestones/M74.md) over the companion
 * service host with a trust ledger and a policy store:
 *
 *   fs.write           -> E_GRANT while ungranted ("No capability
 *                         executes without a matching grant")
 *   capability.check   -> the prompt payload: exact target + risk label +
 *                         the once/session/always durations
 *   capability.grant   -> the recorded decision (once)
 *   fs.write           -> lands (the once grant is consumed by the attempt)
 *   fs.write           -> E_GRANT again — a once grant is spent
 *   capability.grant   -> a session-scoped grant
 *   fs.write           -> lands again (session grants never persist)
 *   capability.revoke  -> the always grant unwound; next call denied
 *                         immediately ("Revocation is effective
 *                         immediately")
 *   capability.lock    -> the managed-policy lock refuses new decisions
 *                         (the Enterprise lock placeholder)
 *
 * Run: node examples/capability-policy.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServiceHost } from '../packages/companion/src/services/index.ts'
import { createPolicyStore } from '../packages/companion/src/policy.ts'
import { createTrustStore } from '../packages/companion/src/trust.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m74-demo-'))
fs.mkdirSync(path.join(root, 'src', 'app'), { recursive: true })

const record = { id: 'w-m74-demo', name: 'm74-demo', path: root }
const trust = createTrustStore(null)
trust.set(record.id, 'trusted') // the workspace is trusted; the ACTIONS need grants
const policy = createPolicyStore(null) // the daemon persists policy.json in its state dir

const host = createServiceHost({ workspaces: [record], trust, policy })
const CAPS = ['fs.read', 'fs.write', 'exec', 'git', 'index', 'workspace', 'policy']

const call = async (method: string, params: unknown): Promise<unknown> =>
  host.dispatch({ method, params, caps: CAPS, signal: new AbortController().signal })

const show = (label: string, value: unknown): void => {
  console.log(label, JSON.stringify(value))
}

// 1 — the ungranted write answers the specific E_GRANT code.
try {
  await call('fs.write', { ws: record.id, relPath: 'src/app/main.ts', content: 'export {}\n' })
} catch (err) {
  show('[fs.write] denied:', {
    code: (err as Error & { code: string }).code,
    message: (err as Error).message,
  })
}

// 2 — capability.check previews the prompt without executing or consuming.
const check = (await call('capability.check', {
  cap: 'fs.write',
  wsId: record.id,
  target: 'src/app',
  targetKind: 'directory',
})) as { decision: string; prompt?: { headline: string; risk: string; durations: string[] } }
show('[capability.check]', check)

// 3 — the user decides: a once grant for the src/app directory.
const granted = (await call('capability.grant', {
  wsId: record.id,
  cap: 'fs.write',
  scope: { kind: 'directory', dir: 'src/app' },
  duration: 'once',
})) as { grant: { id: string } }
show('[capability.grant once]', granted)

// 4 — the write lands; the once grant is consumed by the attempt.
show(
  '[fs.write] granted:',
  await call('fs.write', {
    ws: record.id,
    relPath: 'src/app/main.ts',
    content: 'export {}\n',
  })
)

// 5 — the next write is denied again: a once grant is spent.
try {
  await call('fs.write', { ws: record.id, relPath: 'src/app/other.ts', content: 'export {}\n' })
} catch (err) {
  show('[fs.write] denied again:', { code: (err as Error & { code: string }).code })
}

// 6 — a session grant remembers the decision without persisting it.
await call('capability.grant', {
  wsId: record.id,
  cap: 'fs.write',
  scope: { kind: 'workspace' },
  duration: 'session',
})
show(
  '[fs.write] session grant:',
  await call('fs.write', {
    ws: record.id,
    relPath: 'docs/notes.md',
    content: '# notes\n',
  })
)

// 7 — an always grant persists — and revocation is effective immediately.
// The revoke by cap selector unwinds the session grant from step 6 too.
const grantedAlways = (await call('capability.grant', {
  wsId: record.id,
  cap: 'fs.write',
  scope: { kind: 'workspace' },
  duration: 'always',
})) as { grant: { id: string } }
show('[capability.grant always]', grantedAlways)
const revoked = (await call('capability.revoke', { cap: 'fs.write' })) as { revoked: number }
show('[capability.revoke]', revoked)
try {
  await call('fs.write', { ws: record.id, relPath: 'src/app/next.ts', content: 'export {}\n' })
} catch (err) {
  show('[fs.write] after revoke:', { code: (err as Error & { code: string }).code })
}

// 8 — the managed-policy lock refuses new decisions entirely.
await call('capability.lock', { managed: true })
try {
  await call('capability.grant', {
    wsId: record.id,
    cap: 'fs.write',
    scope: { kind: 'workspace' },
    duration: 'always',
  })
} catch (err) {
  show('[capability.grant] locked:', { code: (err as Error & { code: string }).code })
}
await call('capability.lock', { managed: false })

fs.rmSync(root, { recursive: true, force: true })
console.log('done — the capability policy surface walked end to end')
