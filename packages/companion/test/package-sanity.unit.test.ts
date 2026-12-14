/**
 * M119 (milestones/M119.md) — package sanity (the companion half,
 * service + route level).
 *
 *   "Check dependencies suggested in answers against registries and
 *    local lockfiles, flagging nonexistent, very new, typosquatted,
 *    deprecated or incompatible-license packages."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 * - "No registry calls without opt-in." — THE egress test: with the
 *   request's allowNetwork absent (the default), the mock registry
 *   fetch is NEVER invoked (zero calls, provable); with the opt-in the
 *   network port fires, TTL-caches, and a 404 becomes the definitive
 *   nonexistent fact. The offline mode still flags the shape
 *   typosquats (the core heuristic) and honors the local lockfile
 *   (already-declared names answer ok without a registry call).
 * - "Warnings explain evidence." — every flagged finding rides the
 *   wire with its evidence lines and the safer alternatives.
 * - "Seeded fake and typosquat packages flagged ≥ 95%." — the corpus
 *   engine test lives in core; here the wire path proves the same
 *   engine reaches the wire with the mode it answered in.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createServiceHost } from '../src/services/index.ts'
import { createRegistryPort, runPackageCheck } from '../src/services/package-sanity.ts'
import { makeWorkspace, tempDir } from './helpers.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function hostFor(wsRoot: string) {
  return createServiceHost({
    workspaces: [{ id: 'ws-sanity', name: 'sanity', path: wsRoot }],
    skillsDir: tempDir('vexel-m119-skills-'),
  })
}

interface SanityWireResult {
  ok: boolean
  mode: 'offline' | 'network'
  checked: number
  flagged: number
  findings: Array<{
    name: string
    ecosystem: string
    verdict: string
    evidence: string[]
    alternatives: string[]
  }>
}

async function dispatchCheck(
  host: ReturnType<typeof createServiceHost>,
  params: Record<string, unknown>
): Promise<SanityWireResult> {
  return (await host.dispatch({
    method: 'packages.check',
    params,
    caps: ['index'],
    signal: new AbortController().signal,
  })) as SanityWireResult
}

describe('M119 packages.check route ("No registry calls without opt-in")', () => {
  it('answers offline by default with ZERO registry calls, flagging shape typosquats', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor(ws.root)
    const res = await dispatchCheck(host, {
      ws: 'ws-sanity',
      text: 'npm install lodashes\nthen npm install brand-new-name',
    })
    expect(res.ok).toBe(true)
    expect(res.mode).toBe('offline')
    const lodashes = res.findings.find((f) => f.name === 'lodashes')
    expect(lodashes?.verdict).toBe('typosquat')
    expect(lodashes?.alternatives).toContain('lodash')
    expect(lodashes?.evidence.join(' ')).toContain('offline')
    // The well-shaped unknown name is NOT flagged (nothing asserted).
    const plain = res.findings.find((f) => f.name === 'brand-new-name')
    expect(plain?.verdict).toBe('unknown')
    expect(res.flagged).toBe(1)
  })

  it('a name already in the workspace lockfile answers ok with the lockfile evidence', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    fs.writeFileSync(
      path.join(ws.root, 'package.json'),
      JSON.stringify({ name: 'ws-fixture', dependencies: { leftpad: '^1.0.0' } })
    )
    const host = hostFor(ws.root)
    const res = await dispatchCheck(host, {
      ws: 'ws-sanity',
      text: 'npm install leftpad',
    })
    const leftpad = res.findings.find((f) => f.name === 'leftpad')
    expect(leftpad?.verdict).toBe('ok')
    expect(leftpad?.evidence.join(' ')).toContain('lockfile')
  })
})

describe('M119 the network port (opt-in, cache, tolerant facts)', () => {
  function mockFetch(responses: Record<string, { status: number; body?: unknown }>): {
    fetch: (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>
    calls: () => number
  } {
    let calls = 0
    return {
      calls: () => calls,
      fetch: async (url: string) => {
        calls += 1
        const hit = responses[url] ?? { status: 500 }
        return {
          ok: hit.status >= 200 && hit.status < 300,
          status: hit.status,
          json: async () => hit.body,
        }
      },
    }
  }

  it('the offline port performs zero fetches (the structural half of the opt-in)', async () => {
    const mock = mockFetch({})
    const port = createRegistryPort({ mode: 'offline', fetchImpl: mock.fetch })
    const info = await port.lookup('lodashes', 'npm')
    expect(info).toBe(null)
    expect(mock.calls()).toBe(0)
  })

  it('the network port fires on the opt-in, caches, and maps 404 to the definitive nonexistent', async () => {
    let clock = Date.parse('2029-01-01T00:00:00.000Z')
    const mock = mockFetch({
      'https://registry.npmjs.org/lodashes': { status: 404 },
      'https://registry.npmjs.org/express': {
        status: 200,
        body: {
          license: 'MIT',
          time: { created: '2010-11-02T00:00:00.000Z' },
          maintainers: [{ name: 'a' }, { name: 'b' }],
        },
      },
    })
    const port = createRegistryPort({
      mode: 'network',
      fetchImpl: mock.fetch,
      now: () => clock,
      ttlMs: 60_000,
    })
    const missing = await port.lookup('lodashes', 'npm')
    expect(missing).toEqual({ exists: false })
    const express = await port.lookup('express', 'npm')
    expect(express?.exists).toBe(true)
    expect(express?.license).toBe('MIT')
    expect(express?.maintainers).toBe(2)
    expect(express?.ageDays).toBeGreaterThan(0)
    // The cache answers without a second fetch.
    clock += 30_000
    await port.lookup('express', 'npm')
    expect(mock.calls()).toBe(2)
    // Past the TTL the fetch fires again.
    clock += 120_000
    await port.lookup('express', 'npm')
    expect(mock.calls()).toBe(3)
  })

  it('a failed registry call answers unknown (never a guess), and the route rides the mode', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const mock = mockFetch({ 'https://registry.npmjs.org/express': { status: 500 } })
    const res = await runPackageCheck({
      wsRoot: ws.root,
      text: 'npm install express',
      allowNetwork: true,
      fetchImpl: mock.fetch,
    })
    expect(res.mode).toBe('network')
    expect(res.findings[0]?.verdict).toBe('unknown')
    expect(res.flagged).toBe(0)
  })
})
