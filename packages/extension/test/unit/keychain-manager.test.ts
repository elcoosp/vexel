/**
 * M86 (milestones/M86.md) — the keychain manager model (pure client
 * half): the masked rows ("UI for add/remove/test with masked inputs"),
 * the rotation states ("Rotation reminders"), and the action plans whose
 * display strings can never carry a value ("Secret values never appear
 * in logs, storage or messages (canary scan)").
 */
import { describe, expect, it } from 'vitest'

import {
  createKeychainManager,
  planSecretAdd,
  planSecretRemove,
  planSecretTest,
  renderSecretRows,
  type KeychainPort,
} from '../../src/features/keychain-manager.ts'

const NOW = '2028-07-01T00:00:00.000Z'

describe('renderSecretRows — the masked-input discipline', () => {
  it('renders masked rows with rotation states and never a value', () => {
    const rows = renderSecretRows(
      [
        { ref: 'secret://github/default', lastSet: '2028-04-12T00:00:00.000Z' },
        { ref: 'secret://npm/elcoosp', lastSet: '2028-06-20T00:00:00.000Z' },
      ],
      NOW
    )
    expect(rows.map((r) => r.ref)).toEqual(['secret://github/default', 'secret://npm/elcoosp'])
    expect(rows[0].masked).toBe('••••••••')
    expect(rows[0].rotation.action).toBe('remind')
    expect(rows[1].rotation.action).toBe('ok')
    expect(JSON.stringify(rows)).not.toContain('ghp_')
  })

  it('drops malformed references and unknown-age rows remind', () => {
    const rows = renderSecretRows(
      [
        { ref: 'not-a-ref', lastSet: 'x' },
        { ref: 'secret://gh/one', lastSet: '' },
      ],
      NOW
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].rotation.action).toBe('remind')
  })
})

describe('planSecretAdd / planSecretTest / planSecretRemove', () => {
  it('plans the add with the value in the request, never in display', () => {
    const plan = planSecretAdd('secret://github/default', 'ghp_supersecretvalue')
    expect(plan.ok).toBe(true)
    expect(plan.request).toEqual({ ref: 'github/default', value: 'ghp_supersecretvalue' })
    expect(plan.display).toBe('github/default')
    expect(JSON.stringify(plan.display)).not.toContain('ghp_')
  })

  it('refuses malformed refs and empty values before any port call', () => {
    expect(planSecretAdd('ghp_raw', 'x').ok).toBe(false)
    expect(planSecretAdd('secret://github/default', '').ok).toBe(false)
    expect(planSecretTest('secret://nope').ok).toBe(false)
  })

  it('the remove plan names its dependents (fail closed)', () => {
    const refused = planSecretRemove('secret://github/default', [])
    expect(refused.ok).toBe(false)
    const plan = planSecretRemove('secret://github/default', ['task-capture.issue'])
    expect(plan.ok).toBe(true)
    expect(plan.request?.dependents).toEqual(['task-capture.issue'])
  })
})

describe('createKeychainManager — the port-bound facade', () => {
  function fakePort(log: Array<[string, unknown]>): KeychainPort {
    return {
      async list() {
        log.push(['secret.list', {}])
        return {
          refs: [{ ref: 'secret://github/default', lastSet: '2028-04-12T00:00:00.000Z' }],
          backend: 'encrypted-file',
        }
      },
      async test(ref) {
        log.push(['secret.test', { ref }])
        return { reachable: true, backend: 'encrypted-file' }
      },
      async set(input) {
        log.push(['secret.set', input])
        return { ok: true, ref: input.ref, rotation: 'ok' }
      },
      async remove(input) {
        log.push(['secret.delete', input])
        return { ok: true, revoked: input.dependents ?? [] }
      },
    }
  }

  it('refresh, add, test and remove ride the four wire methods', async () => {
    const log: Array<[string, unknown]> = []
    const manager = createKeychainManager(fakePort(log))

    const view = await manager.refresh(NOW)
    expect(view.rows).toHaveLength(1)
    expect(view.backend).toBe('encrypted-file')

    const added = await manager.add('secret://github/default', 'ghp_v')
    expect(added.ok).toBe(true)
    const tested = await manager.test('secret://github/default')
    expect(tested.display).toContain('reachable')
    const removed = await manager.remove('secret://github/default', ['task-capture.issue'])
    expect(removed.display).toContain('revoke task-capture.issue')

    expect(log.map(([m]) => m)).toEqual([
      'secret.list',
      'secret.set',
      'secret.test',
      'secret.delete',
    ])
    // The canary across the interaction log: the value rides ONLY the
    // secret.set request (the one sanctioned transport) — list/test/
    // delete and every display string stay value-free.
    const setCalls = log.filter(([m]) => m === 'secret.set')
    expect(setCalls).toHaveLength(1)
    expect(JSON.stringify(setCalls[0])).toContain('ghp_v')
    const rest = log.filter(([m]) => m !== 'secret.set')
    expect(JSON.stringify(rest)).not.toContain('ghp_v')
  })
})
