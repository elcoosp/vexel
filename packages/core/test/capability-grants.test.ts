/**
 * M74 (milestones/M74.md) — capability permissions: the pure grant model.
 *
 * ROADMAP.md §14 pins the milestone row "M74 Capability permissions UX and
 * policy enforcement (SEC)". Scope pinned here (quoted verbatim from
 * milestones/M74.md):
 *   - "Permission model with scopes (workspace, directory, command pattern)
 *     and durations (once, session, always)." → the ledger parse/serialize
 *     round trip, the specificity-ordered matchGrant decision and the
 *     duration semantics.
 *   - "Prompt UI states what will happen, with the exact path/command and
 *     risk label." → planGrantPrompt carries the exact target, the risk
 *     label and the offered durations.
 *   - "Enterprise lock (managed policy) placeholder." → the lock section of
 *     the ledger envelope, fail-closed on parse.
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "No capability executes without a matching grant." → matchGrant
 *     answers null for every request without a covering grant (default
 *     deny), and the enforced-method table pins exactly which wire methods
 *     the companion gates.
 *   - "Revocation is effective immediately." → the store half pins this in
 *     packages/companion/test/policy.unit.test.ts; the model half guarantees
 *     a revoked (absent) grant never matches.
 */
import { describe, expect, it } from 'vitest'
import {
  grantTargetForMethod,
  matchGrant,
  parsePolicyLedger,
  planGrantPrompt,
  POLICY_ENFORCED_METHODS,
  POLICY_GRANTABLE_CAPS,
  POLICY_VERSION,
  riskForRequest,
  serializePolicyLedger,
  type CapabilityGrant,
} from '../src/capability-grants.ts'

function grant(overrides: Partial<CapabilityGrant> = {}): CapabilityGrant {
  return {
    id: 'g-write-src',
    wsId: 'ws-test',
    cap: 'fs.write',
    scope: { kind: 'workspace' },
    duration: 'session',
    createdAt: '2026-12-12T00:00:00.000Z',
    ...overrides,
  }
}

describe('M74 — the grant ledger envelope (fail-closed parse)', () => {
  it('round-trips grants through the versioned envelope', () => {
    const ledger = [
      grant(),
      grant({
        id: 'g-exec-format',
        cap: 'exec',
        wsId: '*',
        scope: { kind: 'command', pattern: 'format:ts' },
        duration: 'always',
      }),
    ]
    const parsed = parsePolicyLedger(serializePolicyLedger(ledger))
    // The serializer orders grants by id for stable files — compare as sets.
    const byId = (grants: CapabilityGrant[]): Map<string, CapabilityGrant> =>
      new Map(grants.map((g) => [g.id, g]))
    expect(byId(parsed.grants)).toEqual(byId(ledger))
    expect(parsed.lock.managed).toBe(false)
  })

  it('pins the envelope version', () => {
    expect(POLICY_VERSION).toBe(1)
    const src = serializePolicyLedger([grant()])
    expect(JSON.parse(src).version).toBe(POLICY_VERSION)
  })

  it('refuses wrong versions, non-object envelopes and malformed grants', () => {
    expect(() => parsePolicyLedger('{"version":99,"lock":{"managed":false},"grants":[]}')).toThrow()
    expect(() => parsePolicyLedger('[]')).toThrow()
    expect(() => parsePolicyLedger('not json')).toThrow()
    expect(() =>
      parsePolicyLedger('{"version":1,"lock":{"managed":false},"grants":[{}]}')
    ).toThrow()
    // A grant for a cap no prompt can offer is refused (default deny stays).
    expect(() => parsePolicyLedger(serializePolicyLedger([grant({ cap: 'fs.read' })]))).toThrow()
  })

  it('refuses duplicate grant ids and path-unsafe directory scopes', () => {
    expect(() => parsePolicyLedger(serializePolicyLedger([grant(), grant()]))).toThrow()
    expect(() =>
      parsePolicyLedger(
        serializePolicyLedger([grant({ scope: { kind: 'directory', dir: '../escape' } })])
      )
    ).toThrow()
  })

  it('only the power capabilities are grantable', () => {
    // M97 adds `mcp` — connecting a server (process spawn) and calling a
    // tool are outside power and need the M74 consent flow.
    expect(POLICY_GRANTABLE_CAPS).toEqual(['fs.write', 'exec', 'git', 'secrets', 'mcp'])
  })
})

describe('M74 — matchGrant: no capability executes without a matching grant', () => {
  it('denies by default (no grants at all)', () => {
    expect(matchGrant([], { cap: 'fs.write', wsId: 'ws-test' })).toBeNull()
  })

  it('matches a workspace-scoped grant and ignores other workspaces', () => {
    const grants = [grant()]
    expect(matchGrant(grants, { cap: 'fs.write', wsId: 'ws-test' })?.id).toBe('g-write-src')
    expect(matchGrant(grants, { cap: 'fs.write', wsId: 'ws-other' })).toBeNull()
  })

  it('matches capability exactly — a write grant never covers exec', () => {
    expect(matchGrant([grant()], { cap: 'exec', wsId: 'ws-test' })).toBeNull()
  })

  it('prefers the most specific scope: command > directory > workspace', () => {
    const grants = [
      grant({ id: 'g-wide' }),
      grant({ id: 'g-dir', scope: { kind: 'directory', dir: 'src' } }),
      grant({ id: 'g-cmd', cap: 'exec', scope: { kind: 'command', pattern: 'format:ts' } }),
    ]
    expect(matchGrant(grants, { cap: 'fs.write', wsId: 'ws-test', dir: 'src' })?.id).toBe('g-dir')
    expect(matchGrant(grants, { cap: 'fs.write', wsId: 'ws-test', dir: 'docs' })?.id).toBe('g-wide')
    expect(matchGrant(grants, { cap: 'exec', wsId: 'ws-test', command: 'format:ts' })?.id).toBe(
      'g-cmd'
    )
  })

  it('directory scope covers nested request dirs but not siblings', () => {
    const grants = [grant({ scope: { kind: 'directory', dir: 'src' } })]
    expect(matchGrant(grants, { cap: 'fs.write', wsId: 'ws-test', dir: 'src' })?.id).toBe(
      'g-write-src'
    )
    expect(matchGrant(grants, { cap: 'fs.write', wsId: 'ws-test', dir: 'src/nested' })?.id).toBe(
      'g-write-src'
    )
    expect(matchGrant(grants, { cap: 'fs.write', wsId: 'ws-test', dir: 'docs' })).toBeNull()
  })

  it('command patterns match exactly or by trailing-* prefix', () => {
    const grants = [grant({ cap: 'exec', scope: { kind: 'command', pattern: 'format:*' } })]
    expect(matchGrant(grants, { cap: 'exec', wsId: 'ws-test', command: 'format:ts' })?.id).toBe(
      'g-write-src'
    )
    expect(matchGrant(grants, { cap: 'exec', wsId: 'ws-test', command: 'exec:rm' })).toBeNull()
  })

  it('a global grant (wsId "*") covers every workspace', () => {
    const grants = [grant({ wsId: '*' })]
    expect(matchGrant(grants, { cap: 'fs.write', wsId: 'any-ws' })?.id).toBe('g-write-src')
  })
})

describe('M74 — the enforced-method table (companion-side gate)', () => {
  it('pins exactly the wire methods the companion grant-gates', () => {
    // Writes, process runs and installs — the M74 "why now": "Execution and
    // write power need consent that is understandable and revocable."
    // Continuation calls of an already-granted flow (fs.writeConfirm,
    // fs.undo over an existing plan) ride the original grant; reads are
    // never gated (the M70 rule).
    expect(POLICY_ENFORCED_METHODS).toEqual([
      'fs.write',
      'format.code',
      'commands.run',
      'skills.install',
      'skills.update',
      'skills.remove',
      'patch.pipeline.run',
      'review.revertHunk',
      'review.stage',
      'git.branch',
      'git.commit',
      // M86: the keychain writes the OS credential store — the same
      // consent gate applies (cap `secrets`, high risk); list/test stay
      // read-shaped behind the capability alone (the M70 rule).
      'secret.set',
      'secret.delete',
      // M97: the MCP power flows — connecting a server spawns its local
      // process with keychain-resolved env, and every tools/call hands
      // the request to that process; status/disconnect/tools stay
      // read-shaped behind the capability alone (the M70 rule).
      'mcp.connect',
      'mcp.call',
      // M118: the Verify action spawns a toolchain process (tsc/
      // py_compile/cargo check/go vet) over an isolated temp workspace —
      // exec power needs a matching grant before the temp root is
      // materialized, exactly like commands.run.
      'verify.block',
    ])
  })

  it('resolves the enforcement target from wire params (exact path/command)', () => {
    expect(grantTargetForMethod('fs.write', { ws: 'ws-test', relPath: 'src/app/main.ts' })).toEqual(
      {
        cap: 'fs.write',
        wsId: 'ws-test',
        target: 'src/app',
        targetKind: 'directory',
      }
    )
    expect(grantTargetForMethod('format.code', { lang: 'ts' })).toEqual({
      cap: 'exec',
      wsId: '*',
      target: 'format:ts',
      targetKind: 'command',
    })
    expect(grantTargetForMethod('skills.install', { repo: 'o/r', name: 'n' })).toEqual({
      cap: 'fs.write',
      wsId: '*',
      target: 'skills:n',
      targetKind: 'command',
    })
    expect(grantTargetForMethod('fs.read', { ws: 'ws-test', path: 'a.ts' })).toBeNull()
    expect(grantTargetForMethod('nope.method', {})).toBeNull()
  })
})

describe('M74 — the prompt model: what will happen, exact target, risk label', () => {
  it('labels exec high, writes medium, and offers every duration', () => {
    expect(riskForRequest({ cap: 'exec', wsId: 'ws-test', command: 'format:ts' })).toBe('high')
    expect(riskForRequest({ cap: 'fs.write', wsId: 'ws-test', dir: 'src' })).toBe('medium')
    expect(riskForRequest({ cap: 'git', wsId: 'ws-test' })).toBe('medium')
  })

  it('builds the prompt with the exact path/command and risk label', () => {
    const prompt = planGrantPrompt({
      cap: 'fs.write',
      wsId: 'ws-test',
      wsName: 'fixture',
      target: 'src/app',
      targetKind: 'directory',
    })
    expect(prompt.risk).toBe('medium')
    expect(prompt.detail.join('\n')).toContain('src/app')
    expect(prompt.durations).toEqual(['once', 'session', 'always'])
    expect(prompt.headline).toContain('fixture')
  })

  it('builds an exec prompt naming the exact command', () => {
    const prompt = planGrantPrompt({
      cap: 'exec',
      wsId: '*',
      wsName: '',
      target: 'format:ts',
      targetKind: 'command',
    })
    expect(prompt.risk).toBe('high')
    expect(prompt.detail.join('\n')).toContain('format:ts')
  })
})
