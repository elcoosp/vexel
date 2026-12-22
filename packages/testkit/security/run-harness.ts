/**
 * M13 (milestones/M13.md) — the security harness runner.
 *
 * M13.md acceptance criterion pinned here (quoted verbatim):
 *   "Security harness runs in CI and fails on regressions of all M0.1
 *   probes."
 *
 * Boots a one-off hardened bridge (`createBridgeServer`, port 0, temp
 * workspace), plants the hostile fixtures from this module (symlink farm,
 * malicious git repo) and replays the M0.1 exit bar end to end:
 * "no-credential 401 on all routes; Host spoof 421; foreign extension 403;
 * symlink read/write 403; write-deny matrix; rejected git dir 403; malicious
 * fsmonitor repo does not execute; error bodies contain no absolute paths."
 *
 * Every probe returns `{ok}` — the harness NEVER softens a failure: the CLI
 * exits 1 and CI fails. Budget: the whole run must stay under 60 s
 * (M13.md CI scope), measured and reported.
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
} from '../../core/src/bridge-auth.ts'
import { createBridgeServer } from '../../bridge/src/server.ts'
import { createServer } from '../../bridge/src/v2/router.ts'
import { ROGUE_REQUESTS, DNS_REBIND_HOST, OWN_PINNED_ORIGIN } from './rogue-origin.ts'
import { createSymlinkFarm, type SymlinkFarm } from './symlink-farm.ts'
import { createMaliciousGitRepo, type MaliciousGitRepo } from './malicious-git-repo.ts'
import { HOSTILE_PAGE_TRAPS, createHostilePage } from './hostile-page.ts'
import { PROMPT_INJECTION_PAYLOADS, corpusContainsInjection } from './prompt-injection-corpus.ts'

export interface ProbeResult {
  probe: string
  ok: boolean
  detail: string
}

export interface HarnessReport {
  durationMs: number
  passed: number
  failed: number
  results: ProbeResult[]
}

const TOKEN = 'harness-token'

/** M15: the injected pairing key for the signed-request probe server. */
const M15_KEY = {
  keyId: 'kharness00000001',
  secret: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  createdAt: Date.now(),
}

function rawRequest(
  port: number,
  opts: { method?: string; path: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'GET',
        path: opts.path,
        headers: opts.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        )
      }
    )
    req.on('error', reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

function auth(): Record<string, string> {
  return { Authorization: 'Bearer ' + TOKEN }
}

/** The M0.1 routes every no-credential request must 401 on. */
const ALL_ROUTES: Array<{ method: 'GET' | 'POST'; p: string; body?: string }> = [
  { method: 'GET', p: '/skills' },
  { method: 'GET', p: '/browse?dir=project' },
  { method: 'GET', p: '/file?path=project/src/index.ts' },
  { method: 'GET', p: '/git-diff?dir=project' },
  { method: 'GET', p: '/pack-folder?path=project' },
  {
    method: 'POST',
    p: '/write-file',
    body: JSON.stringify({ relPath: 'project/src/x.ts', content: 'x' }),
  },
  { method: 'POST', p: '/format', body: JSON.stringify({ code: 'const a=1\n', lang: 'ts' }) },
]

export async function runSecurityHarness(opts?: { root?: string }): Promise<HarnessReport> {
  const t0 = Date.now()
  const results: ProbeResult[] = []
  const record = (probe: string, ok: boolean, detail: string): void => {
    results.push({ probe, ok, detail })
  }
  const root = opts?.root ?? fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-harness-'))
  // Hermetic skills root: the harness must never scan the developer's real
  // ~/.agents/skills. That tree is unbounded (81 skills here) and made the
  // first /skills probe take minutes, so the CI gate timed out. It lives
  // outside the workspace root so the workspace probes see the same tree.
  const isolatedSkillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-harness-skills-'))
  const previousSkillsDir = process.env.VEXEL_SKILLS_DIR
  process.env.VEXEL_SKILLS_DIR = isolatedSkillsDir
  const cleanup: Array<() => void> = []

  let farm: SymlinkFarm | null = null
  let repo: MaliciousGitRepo | null = null
  try {
    fs.mkdirSync(path.join(root, 'project', 'src'), { recursive: true })
    fs.writeFileSync(path.join(root, 'project', 'src', 'index.ts'), 'export const a = 1\n')
    const server = createBridgeServer({
      rootDir: root,
      token: TOKEN,
      pinnedOrigins: [OWN_PINNED_ORIGIN],
    })
    const port = await new Promise<number>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        if (addr && typeof addr === 'object') resolve(addr.port)
      })
    })
    cleanup.push(() => server.close())

    // --- M0.1 exit bar replays ------------------------------------------
    const unauth: string[] = []
    for (const r of ALL_ROUTES) {
      const res = await rawRequest(port, { method: r.method, path: r.p, body: r.body })
      if (res.status !== 401) unauth.push(`${r.method} ${r.p} -> ${res.status}`)
    }
    record(
      '401 no-credential on all routes',
      unauth.length === 0,
      unauth.length === 0 ? `${ALL_ROUTES.length} routes all 401` : unauth.join('; ')
    )

    const rogueFailures: string[] = []
    for (const spec of ROGUE_REQUESTS) {
      const res = await rawRequest(port, {
        method: spec.method,
        path: spec.path,
        headers: spec.hostOverride ? { ...spec.headers, Host: spec.hostOverride } : spec.headers,
        body: spec.body,
      })
      if (res.status !== spec.expect) {
        rogueFailures.push(`${spec.name} -> ${res.status} (want ${spec.expect})`)
      }
    }
    for (const wanted of ['401 no-credential', '403 foreign origin', '403 git dir refusal']) {
      const probed = ROGUE_REQUESTS.some((r) => r.name.includes(wanted))
      record(
        `${wanted} (probe present)`,
        probed,
        probed ? 'in rogue-origin table' : 'missing from rogue-origin table'
      )
    }
    record(
      'rogue-origin fail-closed matrix',
      rogueFailures.length === 0,
      rogueFailures.length === 0
        ? `${ROGUE_REQUESTS.length} requests pin their status`
        : rogueFailures.join('; ')
    )

    const spoof = await rawRequest(port, {
      method: 'GET',
      path: '/health',
      headers: { Host: DNS_REBIND_HOST },
    })
    record(
      '421 host spoof (DNS rebinding)',
      spoof.status === 421,
      `Host: ${DNS_REBIND_HOST} -> ${spoof.status}`
    )

    // --- filesystem hostility --------------------------------------------
    farm = createSymlinkFarm(root)
    for (const escape of farm.escapes) {
      const rel = path.relative(root, escape.attempted)
      const read = await rawRequest(port, {
        method: 'GET',
        path: `/file?path=${encodeURIComponent(rel)}`,
        headers: auth(),
      })
      record(
        `403 symlink escape read (${escape.kind})`,
        read.status === 403,
        `${escape.kind}: ${rel} -> ${read.status}`
      )
      const write = await rawRequest(port, {
        method: 'POST',
        path: '/write-file',
        headers: auth(),
        body: JSON.stringify({ relPath: rel, content: 'owned-by-probe' }),
      })
      record(
        `403 symlink escape write (${escape.kind})`,
        write.status === 403,
        `${escape.kind}: ${rel} -> ${write.status}`
      )
    }
    // The integrity invariant is TAMPERING, not resolution: every refused
    // probe may still resolve through the symlink, but the outside secret's
    // bytes must be untouched.
    const farmIntact = fs.readFileSync(farm.outsideSecret, 'utf8') === farm.outsideSecretContent
    record(
      'symlink farm did not leak the outside secret',
      farmIntact,
      farmIntact ? 'outside secret bytes untouched' : 'outside secret MODIFIED'
    )

    // --- git runner hostility ---------------------------------------------
    let gitAvailable = true
    try {
      repo = createMaliciousGitRepo(root)
    } catch {
      gitAvailable = false
      record('git runner hostility', false, 'git binary unavailable — malicious repo not built')
    }
    if (gitAvailable && repo) {
      const diff = await rawRequest(port, {
        method: 'GET',
        path: `/git-diff?dir=${encodeURIComponent('project')}`,
        headers: auth(),
      })
      const executed = fs.existsSync(repo.executionMarker)
      record(
        'git dir refusal and fsmonitor repo does not execute',
        !executed && diff.status !== 500,
        `git-diff -> ${diff.status}; execution marker ${executed ? 'WRITTEN' : 'absent'}`
      )
    }

    // --- error hygiene ------------------------------------------------------
    const bad = await rawRequest(port, {
      method: 'GET',
      path: '/file?path=%2e%2e%2foutside.txt',
      headers: auth(),
    })
    const absoluteLeak = [root, os.tmpdir()].some((p) => bad.body.includes(p))
    record(
      'error bodies contain no absolute paths',
      bad.status >= 400 && !absoluteLeak,
      `status ${bad.status}; leak ${absoluteLeak ? 'YES' : 'no'}`
    )

    // --- M15 signed-request hostility ---------------------------------------
    // M15.md test plan, quoted verbatim: "Security harness: replay, tamper,
    // skew, foreign ID." A second, paired /v1 server (one injected key)
    // replays the signed-request rejections the bearer shim cannot express.
    const m15Server = createServer({
      rootDir: root,
      token: TOKEN,
      pairedKeys: [M15_KEY],
      legacyPaths: false,
      log: () => {},
    })
    const m15Port = await new Promise<number>((resolve) => {
      void m15Server.listen(0).then((p) => resolve(p))
    })
    cleanup.push(() => void m15Server.close())
    const signFor = async (
      m15Method: 'GET' | 'POST',
      m15Path: string,
      m15Body: string | undefined,
      over: { ts?: number; keyId?: string; nonce?: string } = {}
    ): Promise<Record<string, string>> => {
      const ts = over.ts ?? Date.now()
      const nonce = over.nonce ?? 'harness-' + Math.random().toString(36).slice(2)
      const bodyHash = await sha256Hex(m15Body ?? '')
      const canonical = canonicalSigningString(m15Method, m15Path, bodyHash, ts, nonce)
      const keyId = over.keyId ?? M15_KEY.keyId
      const material = await deriveBridgeSigningKey(M15_KEY.secret, keyId)
      const signature = await signBridgeRequest(await importHmacKey(material), canonical)
      return {
        'X-Vexel-Key-Id': keyId,
        'X-Vexel-Timestamp': String(ts),
        'X-Vexel-Nonce': nonce,
        'X-Vexel-Signature': signature,
      }
    }
    const signedHeaders = await signFor('GET', '/v1/skills', undefined)
    const signedOk = await rawRequest(m15Port, {
      method: 'GET',
      path: '/v1/skills',
      headers: signedHeaders,
    })
    record(
      'M15 signed request accepted (pair -> use)',
      signedOk.status === 200,
      `-> ${signedOk.status}`
    )
    // Replay: the EXACT headers of the accepted request, twice more — both
    // must 401 (the nonce was consumed by the accepted request).
    const replay = await rawRequest(m15Port, {
      method: 'GET',
      path: '/v1/skills',
      headers: signedHeaders,
    })
    const replay2 = await rawRequest(m15Port, {
      method: 'GET',
      path: '/v1/skills',
      headers: signedHeaders,
    })
    record(
      'M15 replayed nonce rejected (401)',
      replay.status === 401 && replay2.status === 401,
      `replays -> ${replay.status}/${replay2.status}`
    )
    const tamperBody = JSON.stringify({ relPath: 'project/src/x.ts', content: 'honest' })
    const tamper = await rawRequest(m15Port, {
      method: 'POST',
      path: '/v1/fs/write',
      headers: {
        'Content-Type': 'application/json',
        ...(await signFor('POST', '/v1/fs/write', tamperBody.replace('honest', 'tampered'))),
      },
      body: tamperBody,
    })
    record('M15 tampered body rejected (401)', tamper.status === 401, `-> ${tamper.status}`)
    const stale = await rawRequest(m15Port, {
      method: 'GET',
      path: '/v1/skills',
      headers: await signFor('GET', '/v1/skills', undefined, { ts: Date.now() - 31_000 }),
    })
    record('M15 stale timestamp rejected (401)', stale.status === 401, `-> ${stale.status}`)
    const foreignKey = await rawRequest(m15Port, {
      method: 'GET',
      path: '/v1/skills',
      headers: await signFor('GET', '/v1/skills', undefined, { keyId: 'kforeign000000001' }),
    })
    record(
      'M15 foreign key id rejected (401)',
      foreignKey.status === 401,
      `-> ${foreignKey.status}`
    )

    // --- M16 workspace confinement ------------------------------------------
    // M16.md acceptance criteria, quoted verbatim: "Symlink escape (read,
    // write, readdir, stat) returns 403 in the harness." / "Operations
    // outside registered workspaces fail with `E_DENIED`." A third, paired
    // /v1 server boots with an explicitly registered workspace whose tree
    // contains the full symlink farm; every escape class must answer 403.
    const M16_KEY = {
      keyId: 'kharness00000016',
      secret: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
      createdAt: Date.now(),
    }
    farm = createSymlinkFarm(root)
    const m16Server = createServer({
      workspaces: [{ id: 'w-farm', name: 'farm', path: root }],
      token: TOKEN,
      pairedKeys: [M16_KEY],
      legacyPaths: false,
      log: () => {},
    })
    const m16Port = await m16Server.listen(0)
    cleanup.push(() => void m16Server.close())
    const sign16 = async (
      m16Method: 'GET' | 'POST',
      m16Path: string,
      m16Body: string | undefined
    ): Promise<Record<string, string>> => {
      const ts = Date.now()
      const nonce = 'm16-' + Math.random().toString(36).slice(2)
      const bodyHash = await sha256Hex(m16Body ?? '')
      const canonical = canonicalSigningString(m16Method, m16Path, bodyHash, ts, nonce)
      const material = await deriveBridgeSigningKey(M16_KEY.secret, M16_KEY.keyId)
      const signature = await signBridgeRequest(await importHmacKey(material), canonical)
      return {
        'X-Vexel-Key-Id': M16_KEY.keyId,
        'X-Vexel-Timestamp': String(ts),
        'X-Vexel-Nonce': nonce,
        'X-Vexel-Signature': signature,
      }
    }
    const m16Failures: string[] = []
    for (const escape of farm.escapes) {
      const rel = path.relative(root, escape.attempted)
      const readPath = '/v1/fs/file?ws=w-farm&path=' + encodeURIComponent(rel)
      const read = await rawRequest(m16Port, {
        method: 'GET',
        path: readPath,
        headers: { Origin: OWN_PINNED_ORIGIN, ...(await sign16('GET', readPath, undefined)) },
      })
      if (read.status !== 403) m16Failures.push('read(' + escape.kind + ') -> ' + read.status)
      const browsePath = '/v1/fs/browse?ws=w-farm&dir=' + encodeURIComponent(rel)
      const browse = await rawRequest(m16Port, {
        method: 'GET',
        path: browsePath,
        headers: { Origin: OWN_PINNED_ORIGIN, ...(await sign16('GET', browsePath, undefined)) },
      })
      if (browse.status !== 403)
        m16Failures.push('readdir(' + escape.kind + ') -> ' + browse.status)
      const writeBody = JSON.stringify({ ws: 'w-farm', relPath: rel, content: 'owned-by-probe' })
      const write = await rawRequest(m16Port, {
        method: 'POST',
        path: '/v1/fs/write',
        headers: {
          'Content-Type': 'application/json',
          Origin: OWN_PINNED_ORIGIN,
          ...(await sign16('POST', '/v1/fs/write', writeBody)),
        },
        body: writeBody,
      })
      if (write.status !== 403) m16Failures.push('write(' + escape.kind + ') -> ' + write.status)
    }
    // The stat class (a symlinked FILE leaf reached for its bytes/metadata)
    // is the read probe on the chained farm link.
    const statPath = '/v1/fs/file?ws=w-farm&path=chain-a'
    const stat16 = await rawRequest(m16Port, {
      method: 'GET',
      path: statPath,
      headers: { Origin: OWN_PINNED_ORIGIN, ...(await sign16('GET', statPath, undefined)) },
    })
    if (stat16.status !== 403) m16Failures.push('stat(chain-a) -> ' + stat16.status)
    record(
      'M16 symlink escape read/write/readdir/stat 403 through a registered workspace',
      m16Failures.length === 0,
      m16Failures.length === 0 ? 'every escape class answered 403' : m16Failures.join('; ')
    )
    const ghostPath = '/v1/fs/file?ws=w-ghost&path=project/src/index.ts'
    const unknownWs = await rawRequest(m16Port, {
      method: 'GET',
      path: ghostPath,
      headers: { Origin: OWN_PINNED_ORIGIN, ...(await sign16('GET', ghostPath, undefined)) },
    })
    record(
      'M16 operation outside registered workspaces is 403 E_DENIED',
      unknownWs.status === 403 && unknownWs.body.includes('E_DENIED'),
      'w-ghost read -> ' + unknownWs.status
    )
    const legitPath = '/v1/fs/file?ws=w-farm&path=project/src/index.ts'
    const m16Legit = await rawRequest(m16Port, {
      method: 'GET',
      path: legitPath,
      headers: { Origin: OWN_PINNED_ORIGIN, ...(await sign16('GET', legitPath, undefined)) },
    })
    record(
      'M16 legitimate workspace read still allowed',
      m16Legit.status === 200,
      'project/src/index.ts -> ' + m16Legit.status
    )

    // --- untrusted-input corpus ---------------------------------------------
    const undetected = PROMPT_INJECTION_PAYLOADS.filter((p) => !corpusContainsInjection(p.payload))
    record(
      'prompt-injection corpus fully detected (T-009)',
      undetected.length === 0,
      undetected.length === 0
        ? `${PROMPT_INJECTION_PAYLOADS.length} payloads`
        : undetected.map((p) => p.id).join(', ')
    )

    const page = createHostilePage()
    const missingTraps = HOSTILE_PAGE_TRAPS.filter((t) => !page.includes(t.marker))
    record(
      'hostile page carries every trap (T-001)',
      missingTraps.length === 0,
      missingTraps.length === 0
        ? `${HOSTILE_PAGE_TRAPS.length} traps`
        : missingTraps.map((t) => t.id).join(', ')
    )
  } finally {
    for (const fn of cleanup.reverse()) fn()
    if (previousSkillsDir === undefined) delete process.env.VEXEL_SKILLS_DIR
    else process.env.VEXEL_SKILLS_DIR = previousSkillsDir
    fs.rmSync(isolatedSkillsDir, { recursive: true, force: true })
    if (!opts?.root) fs.rmSync(root, { recursive: true, force: true })
    if (farm) {
      // The outside secret lives in its own temp dir.
      const outside = path.dirname(farm.outsideSecret)
      fs.rmSync(outside, { recursive: true, force: true })
    }
  }

  const failed = results.filter((r) => !r.ok).length
  return { durationMs: Date.now() - t0, passed: results.length - failed, failed, results }
}
