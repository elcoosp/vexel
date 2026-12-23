/**
 * M12 (milestones/M12.md) — the store submission dry-run harness.
 *
 * M12.md scope line pinned here (quoted verbatim):
 *   "Store submission dry-run (`pnpm store:dry-run`) on Chrome, Edge, Firefox."
 *
 * The harness exercises the REAL store interfaces, one leg per store:
 * - `chrome-artifacts` / `edge-artifacts` / `firefox-artifacts`: the store
 *   archives built by `build-store-zips.ts` exist, parse as zips (central
 *   directory) and carry what each store requires; the Chrome MV3 manifest
 *   in `dist/` is the submission source of truth.
 * - `firefox-amo-lint`: `addons-linter` (pinned devDependency) — the same
 *   validator Mozilla Add-ons runs at submission — lints the Firefox zip.
 *   This is the credential-free validation leg, runnable locally and in CI.
 * - `chrome-extship-dry-run`: the pinned `extship` CLI's published dry-run
 *   (`chrome publish --dry-run` "stops after reading the status, which
 *   proves the token and the IDs"). extship 0.1.2 is Chrome-only and takes
 *   SUBCOMMANDS; the pre-release `--target`/`--validate-only` shapes fail
 *   on release day with unknown-flag errors (the drift release.yml
 *   reports). The dry-run needs store credentials
 *   (CHROME_WEB_STORE_ACCESS_TOKEN, EXTSHIP_CHROME_PUBLISHER_ID,
 *   EXTSHIP_CHROME_ITEM_ID) — the ROADMAP §4.1.7 escalation class — so
 *   without them the harness FAILS CLOSED with `E_STORE_CREDENTIALS`
 *   unless `allowMissingCredentials` is set (CI degrades to a notice).
 *
 * Edge Add-ons has no official CLI; `edge-artifacts` validates the archive
 * and the 300×300 Partner Center icon locally, and the manual upload path
 * is documented in docs/releases/v0.4.0-release-checks.md §3.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readZipCentralDirectory } from './deterministic-zip.ts'
import { EDGE_ICON_SIZE, decodePng, PngDecodeError } from './png.ts'

/** The exact extship version pinned in the root devDependencies (release.yml pins the same). */
export const EXTSHIP_VERSION = '0.1.2'
/** The exact addons-linter version pinned in the root devDependencies. */
export const ADDONS_LINTER_VERSION = '10.18.0'

export const STORE_ZIP_CHROME = 'vexel-extension-store.zip'
export const STORE_ZIP_FIREFOX = 'vexel-extension-firefox.zip'
export const EDGE_ICON_REL = path.join('docs', 'assets', 'store-icon-300x300.png')

export const CREDENTIAL_ENV_VARS = [
  'CHROME_WEB_STORE_ACCESS_TOKEN',
  'EXTSHIP_CHROME_PUBLISHER_ID',
  'EXTSHIP_CHROME_ITEM_ID',
] as const

/** The published extship 0.1.2 interface: subcommands, exact flags, no extras. */
export function extshipDryRunArgs(opts: {
  publisherId: string
  itemId: string
  zipPath: string
}): string[] {
  return [
    'chrome',
    'publish',
    '--dry-run',
    '--publisher-id',
    opts.publisherId,
    '--item-id',
    opts.itemId,
    '--zip',
    opts.zipPath,
  ]
}

/** The published extship 0.1.2 publish argv (the `store:sync:chrome` leg). */
export function extshipPublishArgs(opts: {
  publisherId: string
  itemId: string
  zipPath: string
  publishType?: 'default' | 'staged'
}): string[] {
  const type = opts.publishType ?? 'default'
  return [
    'chrome',
    'publish',
    '--publisher-id',
    opts.publisherId,
    '--item-id',
    opts.itemId,
    '--zip',
    opts.zipPath,
    '--publish-type',
    type,
  ]
}

/** The real addons-linter interface: positional package, JSON summary out. */
export function addonsLinterArgs(zipPath: string): string[] {
  return [zipPath, '--output', 'json']
}

export interface RunnerResult {
  exitCode: number
  stdout: string
  stderr: string
}

export type ExtshipRunner = (args: string[]) => Promise<RunnerResult>
export type AddonsLinterRunner = (args: string[]) => Promise<RunnerResult>

export interface StoreCredentials {
  CHROME_WEB_STORE_ACCESS_TOKEN?: string
  EXTSHIP_CHROME_PUBLISHER_ID?: string
  EXTSHIP_CHROME_ITEM_ID?: string
}

/** Fail-closed signal: the Chrome credential leg cannot run without the full set. */
export class StoreCredentialError extends Error {
  readonly code = 'E_STORE_CREDENTIALS'
  readonly missing: string[]
  /** The verdicts of the legs that already ran (artifact + addons-linter rows). */
  readonly verdicts: StoreDryRunVerdict[]
  constructor(missing: string[], verdicts: StoreDryRunVerdict[] = []) {
    super(
      'E_STORE_CREDENTIALS: the store submission credential set is incomplete — set ' +
        missing.join(', ') +
        ' (Chrome Web Store credentials are the ROADMAP §4.1.7 escalation class; ' +
        'extship reads the token from the environment only — no flag, no .env file). ' +
        'The other legs (artifact validation, the addons-linter Firefox leg) already ran; ' +
        'see docs/releases/v0.4.0-release-checks.md §3 for the release-day path.'
    )
    this.name = 'StoreCredentialError'
    this.missing = missing
    this.verdicts = verdicts
  }
}

export type StoreDryRunStatus = 'pass' | 'fail' | 'blocked-credential'

export interface StoreDryRunVerdict {
  store: 'chrome' | 'edge' | 'firefox'
  leg:
    | 'chrome-artifacts'
    | 'edge-artifacts'
    | 'firefox-artifacts'
    | 'firefox-amo-lint'
    | 'chrome-extship-dry-run'
  status: StoreDryRunStatus
  detail: string
}

export interface StoreDryRunReport {
  verdicts: StoreDryRunVerdict[]
  /** true when no leg FAILED (blocked-credential rows under the allow flag do not flip it) */
  ok: boolean
  /** true when the Chrome credential leg was reported blocked instead of run */
  blockedCredentials: boolean
}

export interface StoreDryRunOptions {
  /** Repository root (default: resolved from this module). */
  root?: string
  /** Dist dir carrying the MV3 manifest (default: packages/extension/dist). */
  distDir?: string
  /** Release dir carrying the store archives (default: release/). */
  releaseDir?: string
  /** Edge Partner Center icon (default: docs/assets/store-icon-300x300.png, generated by pnpm zip:store). */
  edgeIconPath?: string
  extshipRunner?: ExtshipRunner
  addonsLinterRunner?: AddonsLinterRunner
  credentials?: StoreCredentials
  /** CI semantics: report the credential leg as blocked-credential instead of failing closed. */
  allowMissingCredentials?: boolean
}

const pngMagic = (bytes: Uint8Array): boolean =>
  bytes.length > 8 &&
  bytes[0] === 0x89 &&
  bytes[1] === 0x50 &&
  bytes[2] === 0x4e &&
  bytes[3] === 0x47

/** Zip exists, parses to a central directory, and carries every required entry. */
function checkZip(zipPath: string, requiredEntries: string[]): { ok: boolean; detail: string } {
  if (!fs.existsSync(zipPath)) {
    return { ok: false, detail: `${path.basename(zipPath)} missing — run pnpm zip:store first` }
  }
  let entries
  try {
    entries = readZipCentralDirectory(new Uint8Array(fs.readFileSync(zipPath)))
  } catch (err: unknown) {
    return {
      ok: false,
      detail: `${path.basename(zipPath)} is not a readable zip: ${(err as Error).message}`,
    }
  }
  const names = new Set(entries.map((e) => e.name))
  const missingEntries = requiredEntries.filter((req) => !names.has(req))
  if (missingEntries.length > 0) {
    return {
      ok: false,
      detail: `${path.basename(zipPath)} misses required entries: ${missingEntries.join(', ')}`,
    }
  }
  return { ok: true, detail: `${entries.length} entries, manifest + assets present` }
}

function checkChromeArtifacts(
  distDir: string,
  releaseDir: string
): { ok: boolean; detail: string } {
  const zipCheck = checkZip(path.join(releaseDir, STORE_ZIP_CHROME), [
    'manifest.json',
    'icons/icon-16.png',
    'icons/icon-48.png',
    'icons/icon-128.png',
  ])
  if (!zipCheck.ok) return zipCheck
  const manifestPath = path.join(distDir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    return {
      ok: false,
      detail: 'dist manifest.json missing — the Chrome submission source is gone',
    }
  }
  let manifest: { manifest_version?: number; version?: string; name?: string }
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as typeof manifest
  } catch (err: unknown) {
    return { ok: false, detail: `dist manifest.json does not parse: ${(err as Error).message}` }
  }
  if (manifest.manifest_version !== 3) {
    return {
      ok: false,
      detail: `dist manifest is manifest_version ${String(manifest.manifest_version)}, the Chrome Web Store requires 3`,
    }
  }
  if (!manifest.version || !manifest.name) {
    return { ok: false, detail: 'dist manifest is missing name/version' }
  }
  return { ok: true, detail: `store zip + MV3 manifest (v${manifest.version}) + icons verified` }
}

function checkEdgeArtifacts(
  releaseDir: string,
  edgeIconPath: string
): { ok: boolean; detail: string } {
  // Edge Add-ons consumes the same Chromium MV3 archive; the Edge-specific
  // asset is the 300x300 Partner Center listing icon (no official CLI).
  const zipCheck = checkZip(path.join(releaseDir, STORE_ZIP_CHROME), ['manifest.json'])
  if (!zipCheck.ok) return zipCheck
  if (!fs.existsSync(edgeIconPath)) {
    return {
      ok: false,
      detail: `${path.relative(process.cwd(), edgeIconPath) || edgeIconPath} missing — run pnpm zip:store (it generates the Edge icon)`,
    }
  }
  const bytes = new Uint8Array(fs.readFileSync(edgeIconPath))
  if (!pngMagic(bytes)) {
    return {
      ok: false,
      detail: `${path.relative(process.cwd(), edgeIconPath) || edgeIconPath} is not a PNG`,
    }
  }
  try {
    const decoded = decodePng(bytes)
    if (decoded.width !== EDGE_ICON_SIZE || decoded.height !== EDGE_ICON_SIZE) {
      return {
        ok: false,
        detail: `${path.relative(process.cwd(), edgeIconPath) || edgeIconPath} is ${String(decoded.width)}x${String(decoded.height)}, Partner Center requires ${String(EDGE_ICON_SIZE)}x${String(EDGE_ICON_SIZE)}`,
      }
    }
  } catch (err: unknown) {
    if (err instanceof PngDecodeError) {
      return {
        ok: false,
        detail: `${path.relative(process.cwd(), edgeIconPath) || edgeIconPath} does not decode: ${err.message}`,
      }
    }
    throw err
  }
  return {
    ok: true,
    detail: `Chromium archive + ${String(EDGE_ICON_SIZE)}x${String(EDGE_ICON_SIZE)} Partner Center icon verified`,
  }
}

function checkFirefoxArtifacts(releaseDir: string): { ok: boolean; detail: string } {
  return checkZip(path.join(releaseDir, STORE_ZIP_FIREFOX), ['manifest.json'])
}

const missingCredentials = (credentials: StoreCredentials): string[] =>
  CREDENTIAL_ENV_VARS.filter((name) => {
    const value = credentials[name]
    return value === undefined || value === ''
  })

const defaultRunner = (
  bin: string[],
  label: string
): ((args: string[]) => Promise<RunnerResult>) => {
  return (args: string[]): Promise<RunnerResult> =>
    new Promise((resolve) => {
      const child = spawn(bin[0], [...bin.slice(1), ...args], {
        cwd: process.cwd(),
        env: process.env,
        shell: false,
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString()
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })
      const timer = setTimeout(() => child.kill('SIGKILL'), 180_000)
      child.on('error', (err: Error) => {
        clearTimeout(timer)
        resolve({ exitCode: -1, stdout, stderr: `${label} failed to spawn: ${err.message}` })
      })
      child.on('close', (code: number | null) => {
        clearTimeout(timer)
        resolve({ exitCode: code ?? -1, stdout, stderr })
      })
    })
}

/** Real pinned binaries: node_modules/extship/dist/bin.mjs and node_modules/addons-linter/bin/addons-linter. */
export function defaultExtshipRunner(root: string): ExtshipRunner {
  return defaultRunner(
    [process.execPath, path.join(root, 'node_modules', 'extship', 'dist', 'bin.mjs')],
    'extship'
  )
}

export function defaultAddonsLinterRunner(root: string): AddonsLinterRunner {
  return defaultRunner(
    [process.execPath, path.join(root, 'node_modules', 'addons-linter', 'bin', 'addons-linter')],
    'addons-linter'
  )
}

const tail = (text: string, max = 400): string => {
  const trimmed = text.trim()
  return trimmed.length <= max ? trimmed : `…${trimmed.slice(trimmed.length - max)}`
}

/**
 * Run every leg. Order: artifact legs first (cheap, local), then the
 * addons-linter Firefox leg, then the credential Chrome leg. Artifact
 * failures short-circuit the credential leg (no point proving the token
 * when the archive is broken) — reported as rows, never thrown (except
 * the fail-closed credential error).
 */
export async function runStoreDryRun(options: StoreDryRunOptions = {}): Promise<StoreDryRunReport> {
  const root = options.root ?? path.resolve()
  const distDir = options.distDir ?? path.join(root, 'packages', 'extension', 'dist')
  const releaseDir = options.releaseDir ?? path.join(root, 'release')
  const edgeIconPath = options.edgeIconPath ?? path.join(root, EDGE_ICON_REL)
  const verdicts: StoreDryRunVerdict[] = []

  const pushArtifact = (
    leg: StoreDryRunVerdict['leg'],
    store: StoreDryRunVerdict['store'],
    check: { ok: boolean; detail: string }
  ): boolean => {
    verdicts.push({ store, leg, status: check.ok ? 'pass' : 'fail', detail: check.detail })
    return check.ok
  }

  const chromeOk = pushArtifact(
    'chrome-artifacts',
    'chrome',
    checkChromeArtifacts(distDir, releaseDir)
  )
  pushArtifact('edge-artifacts', 'edge', checkEdgeArtifacts(releaseDir, edgeIconPath))
  const firefoxZipOk = pushArtifact(
    'firefox-artifacts',
    'firefox',
    checkFirefoxArtifacts(releaseDir)
  )

  const linter = options.addonsLinterRunner ?? defaultAddonsLinterRunner(root)
  if (!firefoxZipOk) {
    verdicts.push({
      store: 'firefox',
      leg: 'firefox-amo-lint',
      status: 'fail',
      detail: 'skipped — the Firefox archive failed its artifact check',
    })
  } else {
    const lint = await linter(addonsLinterArgs(path.join(releaseDir, STORE_ZIP_FIREFOX)))
    if (lint.exitCode === 0) {
      verdicts.push({
        store: 'firefox',
        leg: 'firefox-amo-lint',
        status: 'pass',
        detail: 'addons-linter: 0 errors (AMO submission validator)',
      })
    } else {
      verdicts.push({
        store: 'firefox',
        leg: 'firefox-amo-lint',
        status: 'fail',
        detail: `addons-linter exited ${String(lint.exitCode)}: ${tail(lint.stderr || lint.stdout)}`,
      })
    }
  }

  let blockedCredentials = false
  const extship = options.extshipRunner ?? defaultExtshipRunner(root)
  const missing = missingCredentials(options.credentials ?? readCredentialsFromEnv())
  const credentialRow = (status: StoreDryRunStatus, detail: string): void => {
    verdicts.push({ store: 'chrome', leg: 'chrome-extship-dry-run', status, detail })
  }
  if (!chromeOk) {
    credentialRow('fail', 'skipped — the Chrome archive failed its artifact check')
  } else if (missing.length > 0) {
    if (options.allowMissingCredentials) {
      blockedCredentials = true
      credentialRow(
        'blocked-credential',
        `credentials absent (${missing.join(', ')}) — run with the full set on release day; see release-checks §3`
      )
    } else {
      throw new StoreCredentialError(missing, verdicts)
    }
  } else {
    const run = await extship(
      extshipDryRunArgs({
        publisherId:
          options.credentials?.EXTSHIP_CHROME_PUBLISHER_ID ??
          process.env.EXTSHIP_CHROME_PUBLISHER_ID ??
          '',
        itemId:
          options.credentials?.EXTSHIP_CHROME_ITEM_ID ?? process.env.EXTSHIP_CHROME_ITEM_ID ?? '',
        // extship runs from the repo root; the relative path keeps the argv
        // deterministic across machines (pinned by the argv contract test).
        zipPath: path.relative(root, path.join(releaseDir, STORE_ZIP_CHROME)),
      })
    )
    if (run.exitCode === 0) {
      credentialRow(
        'pass',
        `extship ${EXTSHIP_VERSION} dry-run proved the token + IDs: ${tail(run.stdout, 200)}`
      )
    } else {
      credentialRow(
        'fail',
        `extship ${EXTSHIP_VERSION} exited ${String(run.exitCode)}: ${tail(run.stderr || run.stdout)}`
      )
    }
  }

  return {
    verdicts,
    ok: verdicts.every((v) => v.status !== 'fail'),
    blockedCredentials,
  }
}

/** Read the store credential set from the environment (extship's only source). */
export function readCredentialsFromEnv(): StoreCredentials {
  return {
    CHROME_WEB_STORE_ACCESS_TOKEN: process.env.CHROME_WEB_STORE_ACCESS_TOKEN,
    EXTSHIP_CHROME_PUBLISHER_ID: process.env.EXTSHIP_CHROME_PUBLISHER_ID,
    EXTSHIP_CHROME_ITEM_ID: process.env.EXTSHIP_CHROME_ITEM_ID,
  }
}
