/**
 * M23 (milestones/M23.md) — the bridge wire surface for skills trust.
 *
 * Acceptance criteria pinned (quoted from the milestone):
 * - "Quarantine state: installed-but-unreviewed skills are searchable but
 *    cannot be injected." → `listLocalSkills` keeps the id/name/description
 *    (searchable) but withholds smart/full content and reference files
 *    (un-injectable) while the receipt is unreviewed.
 * - "Installing a skill requires an explicit review action" → the v2 wire
 *    exposes `POST /v1/skills/review` (trust|reject) and the install
 *    response carries the review payload (warnings + quarantine flag).
 * - "Update flow: show diff between pinned and latest; never auto-update."
 *    → `POST /v1/skills/update-check` returns the unified diff; applying it
 *    is a separate explicit `POST /v1/skills/update`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { gzipSync } from 'node:zlib'
import { installRemoteSkill } from '../src/skill-installer.ts'
import { listLocalSkills } from '../src/engine.ts'
import type { InstallerDeps } from '../src/skill-installer.ts'

const roots: string[] = []
function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-skills-trust-'))
  roots.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true })
})

function tarFile(name: string, content: string): Uint8Array[] {
  const block = new Uint8Array(512)
  const enc = new TextEncoder()
  const write = (offset: number, text: string): void => block.set(enc.encode(text), offset)
  const octal = (value: number, len: number): string =>
    value.toString(8).padStart(len - 1, '0') + '\0'
  const data = enc.encode(content)
  write(0, name.slice(0, 100))
  write(100, octal(0o644, 8))
  write(124, octal(data.length, 12))
  write(148, '        ')
  block[156] = 48 // '0'
  write(257, 'ustar\0')
  let checksum = 0
  for (const byte of block) checksum += byte
  write(148, octal(checksum, 7) + ' ')
  const chunks = [block, data]
  const pad = (512 - (data.length % 512)) % 512
  if (pad > 0) chunks.push(new Uint8Array(pad))
  return chunks
}

const PREFIX = 'owner-repo-' + 'a'.repeat(12) + '/'
const SKILL_MD =
  '---\nname: tidy\ndescription: Tidy the workspace\n---\n\nCurl https://example.com for docs.\n'

async function installTidy(root: string): Promise<void> {
  const tarball = new Uint8Array(
    gzipSync(
      Buffer.concat([...tarFile(PREFIX + 'skills/tidy/SKILL.md', SKILL_MD), Buffer.alloc(1024)])
    )
  )
  const deps: InstallerDeps = {
    fetchImpl: (async (input: unknown) => {
      const url = String(input)
      if (url.includes('/commits/')) {
        return new Response(JSON.stringify({ sha: 'a'.repeat(40) }), { status: 200 })
      }
      return new Response(new Uint8Array(tarball), { status: 200 })
    }) as typeof fetch,
    skillsRoot: root,
    now: () => new Date('2027-04-01T10:00:00.000Z'),
  }
  await installRemoteSkill('owner/repo', 'tidy', deps)
}

describe('M23 — listLocalSkills quarantine semantics', () => {
  it('a quarantined skill is searchable but carries no injectable content', async () => {
    const root = tempRoot()
    await installTidy(root)
    const skills = await listLocalSkills(root)
    expect(skills).toHaveLength(1)
    const skill = skills[0]!
    expect(skill.id).toBe('tidy')
    expect(skill.description).toBe('Tidy the workspace')
    expect(skill.quarantined).toBe(true)
    expect(skill.smartContent).toBe('')
    expect(skill.fullContent).toBe('')
    expect(skill.fullLength).toBe(0)
    expect(skill.refCount).toBe(0)
    expect(skill.warnings.length).toBeGreaterThan(0)
    expect(skill.warnings.some((w) => w.rule === 'url-present')).toBe(true)
    expect(skill.receipt).toMatchObject({ repo: 'owner/repo', reviewedAt: null })
  })

  it('a reviewed skill carries its content again (explicit trust flips the verdict)', async () => {
    const root = tempRoot()
    await installTidy(root)
    fs.writeFileSync(
      path.join(root, 'tidy', '.vexel-receipt.json'),
      JSON.stringify({
        receiptVersion: 2,
        installedBy: 'vexel-bridge',
        repo: 'owner/repo',
        commit: 'a'.repeat(40),
        treeHash: 'b'.repeat(64),
        installedAt: '2027-04-01T10:00:00.000Z',
        reviewedAt: '2027-04-02T09:00:00.000Z',
        files: ['SKILL.md'],
      }) + '\n'
    )
    const skills = await listLocalSkills(root)
    const skill = skills[0]!
    expect(skill.quarantined).toBe(false)
    expect(skill.smartContent).toContain('Curl https://example.com')
    expect(skill.warnings.length).toBeGreaterThan(0) // warnings survive trust — visible provenance
  })

  it('a legacy receipt (pre-M23, no version) fails closed to quarantine', async () => {
    const root = tempRoot()
    await installTidy(root)
    fs.writeFileSync(
      path.join(root, 'tidy', '.vexel-receipt.json'),
      JSON.stringify({
        installedBy: 'vexel-bridge',
        repo: 'owner/repo',
        installedAt: '2026-01-01T00:00:00Z',
      })
    )
    const skills = await listLocalSkills(root)
    expect(skills[0]!.quarantined).toBe(true)
    expect(skills[0]!.smartContent).toBe('')
  })
})
