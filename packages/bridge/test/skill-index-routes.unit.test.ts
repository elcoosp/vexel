/**
 * M24 (milestones/M24.md) — the skill index on the v2 wire.
 *
 * Pins the scope lines against the real router:
 *   "List endpoint returns metadata + lengths; content and references
 *    fetched on demand (`/v1/skills/:id`, `/refs/:path`)."
 * plus the M14 wire rules the new routes inherit: the exact table wins
 * over patterns (`/v1/skills/search` is never shadowed by `/v1/skills/:id`),
 * the legacy `/skills` alias keeps the pre-M24 full-content shape, and
 * path traversal in a ref path is rejected, never read.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
} from '@vexel/core'
import { createServer } from '../src/v2/router.ts'

const TOKEN = 'm24-route-suite'
const OWN_ORIGIN = 'chrome-extension://m24-suite-owned'
const KEY_ID = 'k1111111111111111'
const KEY_SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const PAIRED_KEY = { keyId: KEY_ID, secret: KEY_SECRET, createdAt: Date.now() }

async function signHeaders(
  method: 'GET' | 'POST',
  urlPath: string,
  body: string | undefined
): Promise<Record<string, string>> {
  const ts = Date.now()
  const nonce = 'nonce-' + Math.random().toString(36).slice(2)
  const bodyHash = await sha256Hex(body ?? '')
  const canonical = canonicalSigningString(method, urlPath, bodyHash, ts, nonce)
  const material = await deriveBridgeSigningKey(KEY_SECRET, KEY_ID)
  const signature = await signBridgeRequest(await importHmacKey(material), canonical)
  return {
    'X-Vexel-Key-Id': KEY_ID,
    'X-Vexel-Timestamp': String(ts),
    'X-Vexel-Nonce': nonce,
    'X-Vexel-Signature': signature,
  }
}

let skillsDir = ''
let origSkillsDir: string | undefined
let base = ''
let close = () => Promise.resolve()

async function call(
  method: 'GET' | 'POST',
  p: string,
  opts: { body?: string } = {}
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = { Origin: OWN_ORIGIN }
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  Object.assign(headers, await signHeaders(method, p, opts.body))
  const init: RequestInit = { method, headers }
  if (method === 'POST' && opts.body !== undefined) init.body = opts.body
  const res = await fetch(base + p, init)
  const text = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    json = { raw: text }
  }
  return { status: res.status, json }
}

function writeSkill(id: string, opts: { refs?: boolean; quarantined?: boolean } = {}): void {
  const dir = path.join(skillsDir, id)
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    '---\nname: ' + id + ' name\ndescription: the ' + id + ' skill\n---\n# body of ' + id
  )
  if (opts.refs) {
    fs.writeFileSync(path.join(dir, 'references', 'guide.md'), 'reference content of ' + id)
  }
  const receipt = {
    receiptVersion: 2,
    installedBy: 'vexel-bridge',
    repo: 'acme/' + id,
    commit: 'a'.repeat(40),
    treeHash: 'b'.repeat(64),
    installedAt: new Date().toISOString(),
    reviewedAt: opts.quarantined ? null : new Date().toISOString(),
    files: opts.refs ? ['SKILL.md', 'references/guide.md'] : ['SKILL.md'],
  }
  fs.writeFileSync(path.join(dir, '.vexel-receipt.json'), JSON.stringify(receipt))
}

beforeAll(async () => {
  skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-routes-'))
  // M24: the routes resolve the managed root through VEXEL_SKILLS_DIR.
  origSkillsDir = process.env['VEXEL_SKILLS_DIR']
  process.env['VEXEL_SKILLS_DIR'] = skillsDir
  writeSkill('alpha', { refs: true })
  writeSkill('beta', { quarantined: true })
  const server = createServer({
    rootDir: skillsDir,
    token: TOKEN,
    pinnedOrigins: [OWN_ORIGIN],
    pairedKeys: [PAIRED_KEY],
    legacyPaths: true,
    log: () => {},
  })
  const port = await server.listen(0)
  base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
  close = () => server.close()
})

afterAll(async () => {
  await close()
  if (origSkillsDir === undefined) delete process.env['VEXEL_SKILLS_DIR']
  else process.env['VEXEL_SKILLS_DIR'] = origSkillsDir
  fs.rmSync(skillsDir, { recursive: true, force: true })
})

describe('M24 — the skill index on the v2 wire', () => {
  it('GET /v1/skills returns metadata + lengths only (no content, no review file)', async () => {
    const { status, json } = await call('GET', '/v1/skills')
    expect(status).toBe(200)
    const skills = json['skills'] as Record<string, unknown>[]
    expect(skills).toHaveLength(2)
    for (const s of skills) {
      expect(typeof s['smartLength']).toBe('number')
      expect(typeof s['fullLength']).toBe('number')
      expect('smartContent' in s).toBe(false)
      expect('fullContent' in s).toBe(false)
      expect('reviewMainContent' in s).toBe(false)
    }
    const alpha = skills.find((s) => s['id'] === 'alpha')
    expect(alpha?.['refMeta']).toEqual([
      { relPath: 'references/guide.md', length: 'reference content of alpha'.length },
    ])
    expect(alpha?.['quarantined']).toBe(false)
    const receipt = alpha?.['receipt'] as Record<string, unknown> | undefined
    expect(receipt?.['repo']).toBe('acme/alpha')
  })

  it('GET /v1/skills/:id returns the full record; /refs/:refPath returns one file', async () => {
    const { status, json } = await call('GET', '/v1/skills/alpha')
    expect(status).toBe(200)
    const skill = json['skill'] as Record<string, unknown>
    expect(skill['smartContent']).toContain('body of alpha')
    expect(skill['smartContent']).toContain('References available for this skill')
    expect((skill['refs'] as Record<string, unknown>[])[0]['content']).toContain(
      'reference content of alpha'
    )

    const refRes = await call('GET', '/v1/skills/alpha/refs/references/guide.md')
    expect(refRes.status).toBe(200)
    const ref = refRes.json['ref'] as Record<string, unknown>
    expect(ref['relPath']).toBe('references/guide.md')
    expect(ref['content']).toContain('reference content of alpha')
  })

  it('quarantined skills keep M23 semantics on the on-demand route', async () => {
    const { status, json } = await call('GET', '/v1/skills/beta')
    expect(status).toBe(200)
    const skill = json['skill'] as Record<string, unknown>
    expect(skill['quarantined']).toBe(true)
    expect(skill['smartContent']).toBe('')
    expect(skill['fullContent']).toBe('')
    expect(skill['refs'] as unknown[]).toEqual([])
    // The reviewer still gets the verbatim main file (M23).
    expect(skill['reviewMainContent']).toContain('body of beta')
    // And the refs route withholds too (fail closed).
    const refRes = await call('GET', '/v1/skills/beta/refs/references/guide.md')
    expect(refRes.status).toBe(404)
  })

  it('exact paths win over patterns; traversal and unknown ids are rejected', async () => {
    // `/v1/skills/search` is an exact route — the `:id` pattern must not shadow it.
    const search = await call('GET', '/v1/skills/search?q=')
    expect(search.status).toBe(200)
    expect(search.json['skills']).toEqual([])

    const missing = await call('GET', '/v1/skills/does-not-exist')
    expect(missing.status).toBe(404)
    expect(missing.json['error']).toBe('E_NOT_FOUND')

    // A %2F-encoded traversal reaches the server as one raw request path
    // (fetch cannot normalize it away) — the refs route must refuse it.
    // Raw `..` segments are collapsed by the HTTP client itself before the
    // server sees them, so their rejection is pinned at the engine level
    // (getSkillRef, skill-index.unit.test.ts).
    const escape = await call('GET', '/v1/skills/alpha/refs/..%2F..%2Fsecrets.txt')
    expect(escape.status).toBe(403)
  })

  it('the legacy /skills alias keeps the pre-M24 full-content shape', async () => {
    // The legacy alias answers the bearer shim (M14 window) — no signature.
    const res = await fetch(base + '/skills', {
      headers: { Authorization: 'Bearer ' + TOKEN, Origin: OWN_ORIGIN },
    })
    expect(res.status).toBe(200)
    const json = (await res.json()) as { skills: Record<string, unknown>[] }
    const alpha = json.skills.find((s) => s['id'] === 'alpha')
    expect(typeof alpha?.['smartContent']).toBe('string')
    const refs = alpha?.['refs'] as Record<string, unknown>[] | undefined
    expect(refs?.[0]?.['content']).toContain('reference content of alpha')
  })
})
