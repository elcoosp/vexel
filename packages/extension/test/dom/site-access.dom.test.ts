/**
 * site-access-surface — the M160 options-page permission surface (DOM
 * tests).
 *
 * ROADMAP.md §14 pins the milestone (see copilot-adapter.test.ts for the
 * verbatim ROADMAP row). Acceptance criterion pinned here (quoted
 * verbatim from milestones/M160.md):
 *   - "New origins require explicit permission." → the surface flow: the
 *     Enable action carries the per-origin prompt, a grant renders the
 *     host row and a denial renders the honest reason without adding a
 *     row (the fail-closed direction), and Revoke removes the row.
 * Test plan (milestones/M160.md): "Permission flow tests." → the ports
 * are injected (the same recorded fakes site-access.test.ts pins the
 * logic with); this suite pins the UI binding over them.
 */
import { describe, expect, it } from 'vitest'

import { mountSiteAccess, type SiteAccessPorts } from '../../src/adapters/site-access-surface.ts'
import { SITE_ACCESS_HOSTS_KEY } from '../../src/adapters/origin-permissions.ts'

interface Harness {
  shadow: ShadowRoot
  requested: string[][]
  registered: Array<{ id: string; matches: string[] }>
  storage: Map<string, unknown>
  requestAnswer: { value: boolean }
}

function harness(requestAnswer: boolean): Harness {
  // Each test mounts its own surface — a leftover host would make the
  // querySelector below grab the previous test's mount.
  document.body.innerHTML = ''
  const storage = new Map<string, unknown>()
  const requested: string[][] = []
  const registered: Array<{ id: string; matches: string[] }> = []
  const h: Harness = {
    shadow: null as unknown as ShadowRoot,
    requested,
    registered,
    storage,
    requestAnswer: { value: requestAnswer },
  }
  const ports: SiteAccessPorts = {
    storage: {
      get: async (key) => storage.get(key),
      set: async (key, value) => {
        storage.set(key, value)
      },
    },
    permissions: {
      request: async (origins) => {
        requested.push(origins)
        return h.requestAnswer.value
      },
      remove: async () => true,
      contains: async () => false,
    },
    contentScripts: {
      register: async (entry) => {
        registered.push({ id: entry.id, matches: entry.matches })
      },
      unregister: async () => {},
    },
    now: () => 1_000,
  }
  const root = document.createElement('div')
  root.id = 'site-access-root'
  document.body.append(root)
  mountSiteAccess(root, ports)
  const host = document.querySelector('vexel-site-access') as unknown as {
    shadowRoot: ShadowRoot
  }
  expect(host, 'surface host mounted').toBeTruthy()
  h.shadow = host.shadowRoot
  return h
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

function buttonByText(shadow: ShadowRoot, label: string): HTMLButtonElement {
  const found = [...shadow.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent === label
  )
  expect(found, 'button ' + label).toBeTruthy()
  return found!
}

describe('M160 — the site-access options surface', () => {
  it('grants an origin: the prompt carries exactly that origin, the row renders', async () => {
    const h = harness(true)
    await flush()
    const input = h.shadow.querySelector<HTMLInputElement>('.grant-input')!
    input.value = 'https://forum.example.org/thread?id=7'
    buttonByText(h.shadow, 'Enable on this site').click()
    await flush()
    expect(h.requested).toEqual([['*://forum.example.org/*']])
    expect(h.registered[0]?.id).toBe('vexel-loader-forum.example.org')
    const rows = [...h.shadow.querySelectorAll('.grant .host')].map((el) => el.textContent)
    expect(rows).toEqual(['forum.example.org'])
    // The flat hosts index rides the same flow (the loader's boot gate).
    expect(h.storage.get(SITE_ACCESS_HOSTS_KEY)).toEqual(['forum.example.org'])
  })

  it('a denial renders the honest reason and writes nothing', async () => {
    const h = harness(false)
    await flush()
    const input = h.shadow.querySelector<HTMLInputElement>('.grant-input')!
    input.value = 'https://forum.example.org/thread'
    buttonByText(h.shadow, 'Enable on this site').click()
    await flush()
    expect(h.requested).toHaveLength(1)
    expect(h.registered).toHaveLength(0)
    expect([...h.shadow.querySelectorAll('.grant')]).toHaveLength(0)
    const status = h.shadow.querySelector('.status.error')
    expect(status?.textContent).toContain('denied')
  })

  it('revoke removes the granted row', async () => {
    const h = harness(true)
    await flush()
    const input = h.shadow.querySelector<HTMLInputElement>('.grant-input')!
    input.value = 'https://forum.example.org/'
    buttonByText(h.shadow, 'Enable on this site').click()
    await flush()
    expect(h.shadow.querySelectorAll('.grant')).toHaveLength(1)
    buttonByText(h.shadow, 'Revoke').click()
    await flush()
    expect(h.shadow.querySelectorAll('.grant')).toHaveLength(0)
    expect(h.storage.get(SITE_ACCESS_HOSTS_KEY)).toEqual([])
  })
})
