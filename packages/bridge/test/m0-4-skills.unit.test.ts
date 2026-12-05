/**
 * M0.4 skills-registry + spawn exit tests (milestones/M0.md §M0.4). Each
 * `it()` pins one finding:
 *
 * - BUG-15: "Two front-matter parsers. The one used for **local** skills has
 *   no folded/literal (`>`/`|`) support, BOM handling, or quoting rules →
 *   many real skills show `>` as their description." → one parser in core
 *   with a YAML-subset test suite.
 * - BUG-17: "a transient network timeout stores `description: ''`
 *   permanently" → TTL negative cache (empty descriptions retry after 1 h).
 * - BUG-35: "`~/.cache` ignores `XDG_CACHE_HOME`/`%LOCALAPPDATA%`;
 *   concurrent `saveMetaCache` writes race (non-atomic); metadata keyed by
 *   bare skill name → two repos with the same skill name overwrite each
 *   other's **provenance**." → platform cache dir + tmp+rename + `repo/skill`
 *   keys.
 * - BUG-27: "`execFile('npx')` needs `npx.cmd`" → cross-platform spawn
 *   helper.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execNpx, resolveNpxCommand } from '../src/spawn.ts'
import {
  enrichLocalSkill,
  fetchRemoteSkillDescription,
  persistMetaCache,
  setEmptyDescriptionTtlForTests,
  type EnrichableSkill,
} from '../src/skills-registry.ts'

let xdgDir = ''
let origXdg = ''

beforeEach(() => {
  origXdg = process.env.XDG_CACHE_HOME || ''
  xdgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m0-4-cache-'))
  process.env.XDG_CACHE_HOME = xdgDir
  setEmptyDescriptionTtlForTests(60 * 60 * 1000)
})

afterEach(() => {
  if (origXdg) process.env.XDG_CACHE_HOME = origXdg
  else delete process.env.XDG_CACHE_HOME
  fs.rmSync(xdgDir, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

function metaCachePath(): string {
  // BUG-35: the cache lives under the platform cache dir (XDG on POSIX).
  return path.join(xdgDir, 'vexel', 'skills-meta.json')
}

describe('M0.4 skills — BUG-15 one frontmatter parser from core', () => {
  it('parses BOM + folded block descriptions via @vexel/core', async () => {
    // The local copy matched /^---/ which a BOM defeats, and joined folded
    // lines wrongly. The core parser handles BOM, CRLF, `>`/`|`/`>-`/`>+`.
    const md = '\uFEFF---\nname: demo\ndescription: >-\n  Pack a folder\n  with context\n---\nbody'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(md, { status: 200 }))
    )
    const desc = await fetchRemoteSkillDescription('acme/demo', 'demo', 'demo')
    expect(desc).toBe('Pack a folder with context')
  })

  it('parses quoted descriptions with escapes via @vexel/core', async () => {
    const md = '---\nname: demo\ndescription: "Uses the \\"pack\\" command"\n---\nbody'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(md, { status: 200 }))
    )
    const desc = await fetchRemoteSkillDescription('acme/quoted', 'quoted', 'quoted')
    expect(desc).toBe('Uses the "pack" command')
  })
})

describe('M0.4 skills — BUG-17 TTL on empty description results', () => {
  it('retries a failed description fetch after the TTL instead of caching it forever', async () => {
    // 1. Network failure → empty description (cached with a timestamp).
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down')
      })
    )
    const failed = await fetchRemoteSkillDescription('acme/ttl', 'ttl', 'ttl')
    expect(failed).toBe('')
    // 2. Within the TTL the empty result is still served (no retry storm).
    const cached = await fetchRemoteSkillDescription('acme/ttl', 'ttl', 'ttl')
    expect(cached).toBe('')
    // 3. TTL lapsed (0 = always expired) → the recovered network wins.
    setEmptyDescriptionTtlForTests(0)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response('---\nname: ttl\ndescription: Recovered description\n---\nbody', {
          status: 200,
        })
      })
    )
    const found = await fetchRemoteSkillDescription('acme/ttl', 'ttl', 'ttl')
    expect(found).toBe('Recovered description')
  })

  it('keeps positive description results past the TTL (no re-fetch)', async () => {
    setEmptyDescriptionTtlForTests(0)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response('---\nname: keep\ndescription: Kept forever\n---\nbody', {
          status: 200,
        })
      })
    )
    expect(await fetchRemoteSkillDescription('acme/keep', 'keep', 'keep')).toBe('Kept forever')
    // TTL 0 only expires EMPTY entries; this fetch must come from the cache.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('should not be called')
      })
    )
    expect(await fetchRemoteSkillDescription('acme/keep', 'keep', 'keep')).toBe('Kept forever')
  })
})

describe('M0.4 skills — BUG-35 platform cache dir, atomic writes, repo/skill keys', () => {
  it('stores the meta cache under XDG_CACHE_HOME/vexel', async () => {
    await persistMetaCache({ 'acme/tool': { sourceRepo: 'acme/tool' } })
    expect(fs.existsSync(metaCachePath())).toBe(true)
    const parsed = JSON.parse(fs.readFileSync(metaCachePath(), 'utf8')) as Record<
      string,
      { sourceRepo?: string }
    >
    expect(parsed['acme/tool']?.sourceRepo).toBe('acme/tool')
  })

  it('atomic write leaves no temp files behind', async () => {
    await persistMetaCache({ 'acme/tool': { installs: '2.5K' } })
    const leftovers = fs.readdirSync(path.join(xdgDir, 'vexel')).filter((f) => f.endsWith('.tmp'))
    expect(leftovers).toEqual([])
  })

  it('enrichLocalSkill prefers the repo/skill composite key', async () => {
    // Composite keys are `owner/repo/skill` (repo from the receipt + skill id).
    await persistMetaCache({
      'acme/toolbox/tool': { sourceRepo: 'acme/toolbox (1.2K)', installs: '1.2K' },
      'other/toolbox/tool': { sourceRepo: 'other/toolbox (9M)', installs: '9M' },
    })
    const enriched = await enrichLocalSkill<EnrichableSkill>(
      { name: 'tool', id: 'tool' },
      'acme/toolbox'
    )
    expect(enriched.sourceRepo).toBe('acme/toolbox (1.2K)')
    expect(enriched.installs).toBe('1.2K')
    const other = await enrichLocalSkill<EnrichableSkill>(
      { name: 'tool', id: 'tool' },
      'other/toolbox'
    )
    expect(other.sourceRepo).toBe('other/toolbox (9M)')
  })

  it('enrichLocalSkill still falls back to the bare legacy keys', async () => {
    await persistMetaCache({ legacy: { sourceRepo: 'legacy/repo', installs: '12' } })
    const enriched = await enrichLocalSkill<EnrichableSkill>({ name: 'legacy', id: 'legacy' })
    expect(enriched.sourceRepo).toBe('legacy/repo')
  })

  it('enrichLocalSkill without provenance returns the skill untouched', async () => {
    const enriched = await enrichLocalSkill<EnrichableSkill>({
      name: 'unknown-skill-xyz',
      id: 'unknown-skill-xyz',
    })
    expect(enriched.sourceRepo).toBeUndefined()
  })
})

describe('M0.4 spawn — BUG-27 cross-platform npx helper', () => {
  it('resolves npx directly on POSIX and via cmd.exe on Windows', () => {
    const cmd = resolveNpxCommand()
    if (process.platform === 'win32') {
      expect(cmd.file.toLowerCase()).toContain('cmd')
      expect(cmd.prefixArgs).toEqual(['/d', '/s', '/c', 'npx'])
    } else {
      expect(cmd.file).toBe('npx')
      expect(cmd.prefixArgs).toEqual([])
    }
  })

  it('execNpx runs a real npx command end-to-end on this platform', async () => {
    const res = await execNpx(['--version'], { timeout: 30000 })
    expect(res.stdout.trim()).toMatch(/^\d+\.\d+/)
  }, 60_000)
})
