import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { installRemoteSkill } from '../src/skill-installer.ts'
import { enrichLocalSkill, removeLocalSkill, searchRemoteSkills } from '../src/skills-registry.ts'

describe('skills-registry.ts enrichment, remote search & security sandbox', () => {
  let tmpSkillsDir = ''
  beforeAll(() => {
    tmpSkillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-skills-test-'))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  afterAll(() => {
    fs.rmSync(tmpSkillsDir, { recursive: true, force: true })
  })

  it('enriches local skills and enforces safe removal sandbox', async () => {
    const skillDir = path.join(tmpSkillsDir, 'audit-api')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: audit-api\n---\nBody')
    const enriched = await enrichLocalSkill({ id: 'audit-api', name: 'audit-api' })
    expect(enriched.id).toBe('audit-api')
    await expect(removeLocalSkill('../evil', skillDir)).rejects.toThrow()
    await expect(removeLocalSkill('', skillDir)).rejects.toThrow()
    expect((await removeLocalSkill('audit-api', skillDir)).ok).toBe(true)
    expect(fs.existsSync(skillDir)).toBe(true)
  })

  it('rejects invalid repo identifiers and handles remote search + 429', async () => {
    await expect(installRemoteSkill('bad-repo')).rejects.toThrow('Invalid repository')
    expect(await searchRemoteSkills('a')).toEqual([])
    vi.stubGlobal('fetch', async (input: string | URL) => {
      if (String(input).includes('/api/search')) {
        return new Response(
          JSON.stringify({
            skills: [{ source: 'acme/skills', name: 'stripe-audit', installs: 2500 }],
          }),
          { status: 200 }
        )
      }
      return new Response('---\ndescription: Stripe audit\n---\nBody', { status: 200 })
    })
    const items = await searchRemoteSkills('stripe')
    expect(items[0]?.installs).toBe('2.5K')
    vi.stubGlobal('fetch', async () => new Response('Rate limited', { status: 429 }))
    expect(await searchRemoteSkills('rate-limit-check')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// M90 (milestones/M90.md): the multi-registry engine's transport half —
// the `local` registry kind scans <dir>/<name>/SKILL.md frontmatter, an
// unconfigured remote kind degrades SPECIFICALLY ("Errors are specific,
// never an empty list."), and the skills-sh transport keeps the M0 pins
// (the same endpoint, the 429 window) while answering the badge fields.
// ---------------------------------------------------------------------------
describe('M90 multi-registry search (transport half)', () => {
  afterEach(() => {
    delete process.env['VEXEL_SKILL_REGISTRIES']
    vi.unstubAllGlobals()
  })

  it('searches a local registry source by scanning SKILL.md metadata', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-local-registry-'))
    fs.mkdirSync(path.join(dir, 'audit-api'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'audit-api', 'SKILL.md'),
      '---\nname: audit-api\ndescription: Audits an API surface.\n---\nBody'
    )
    process.env['VEXEL_SKILL_REGISTRIES'] = JSON.stringify({
      sources: [{ id: 'local-disk', kind: 'local', url: dir, priority: 0 }],
    })
    const { searchSkillsMultiRegistry } = await import('../src/skills-registry.ts')
    const result = await searchSkillsMultiRegistry('audit')
    expect(result.items.map((i) => i.id)).toEqual(['audit-api'])
    expect(result.items[0]?.description).toBe('Audits an API surface.')
    expect(result.degraded).toEqual([])
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('degrades a not-yet-transported registry kind with a specific error', async () => {
    process.env['VEXEL_SKILL_REGISTRIES'] = JSON.stringify({
      sources: [{ id: 'corp-git', kind: 'git', url: 'https://git.corp/skills.git', priority: 0 }],
    })
    const { searchSkillsMultiRegistry } = await import('../src/skills-registry.ts')
    const result = await searchSkillsMultiRegistry('review')
    expect(result.items).toEqual([])
    expect(result.degraded.map((d) => d.sourceId)).toEqual(['corp-git'])
    expect(result.degraded[0]?.code).toBe('INVALID_CONFIG')
  })

  it('maps the skills-sh transport through the engine (429 degrades, never swallows)', async () => {
    vi.stubGlobal('fetch', async () => new Response('Rate limited', { status: 429 }))
    const { searchSkillsMultiRegistry } = await import('../src/skills-registry.ts')
    const result = await searchSkillsMultiRegistry('rate-limit-m90')
    expect(result.items).toEqual([])
    expect(result.degraded.map((d) => d.code)).toEqual(['RATE_LIMITED'])
    expect(result.degraded[0]?.sourceId).toBe('skills-sh')
  })
})
