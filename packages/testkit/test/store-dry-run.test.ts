/**
 * M12 (milestones/M12.md) — the store submission dry-run.
 *
 * M12.md scope line pinned here (quoted verbatim):
 *   "Store submission dry-run (`pnpm store:dry-run`) on Chrome, Edge, Firefox."
 *
 * The row's tool must run against the REAL store interfaces:
 * - Chrome Web Store: the pinned `extship` CLI (0.1.2 exposes SUBCOMMANDS —
 *   `chrome publish --dry-run --publisher-id … --item-id … --zip …`; the
 *   pre-release `--target`/`--validate-only` flag shapes predate the
 *   published tool and fail on release day with unknown-flag errors, the
 *   exact drift `.github/workflows/release.yml` reports in its comment).
 * - Firefox AMO: `addons-linter` — the same validator AMO runs at
 *   submission — is the credential-free validation leg for the Firefox zip.
 * - Edge Add-ons: no official CLI exists; the leg validates the archive
 *   and the 300x300 Partner Center icon locally (release-checks §3).
 *
 * extship's dry-run "stops after reading the status, which proves the
 * token and the IDs", so it requires store credentials
 * (CHROME_WEB_STORE_ACCESS_TOKEN + publisher/item IDs — the ROADMAP §4.1.7
 * escalation class). The harness reports that row as blocked-credential
 * and FAILS CLOSED unless `allowMissingCredentials` is set (CI degrades
 * to a notice; release day aborts).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  addonsLinterArgs,
  EXTSHIP_VERSION,
  extshipDryRunArgs,
  runStoreDryRun,
  StoreCredentialError,
  type ExtshipRunner,
  type RunnerResult,
} from '../src/supply-chain/store-dry-run.ts'
import { buildDeterministicZip } from '../src/supply-chain/deterministic-zip.ts'
import { rgbaPngBytes } from '../src/supply-chain/png.ts'
import { FIREFOX_GECKO_ID } from '../src/supply-chain/store-zips.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')

const readRootPackageJson = (): {
  scripts: Record<string, string>
  devDependencies: Record<string, string>
} => JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

const FULL_CREDENTIALS = {
  CHROME_WEB_STORE_ACCESS_TOKEN: 'tok',
  EXTSHIP_CHROME_PUBLISHER_ID: 'pub-1',
  EXTSHIP_CHROME_ITEM_ID: 'item-9',
}

/** Minimal dist + release fixture so the artifact legs pass without a full build. */
function makeFixtureStores(): {
  distDir: string
  releaseDir: string
  edgeIconPath: string
  cleanup: () => void
} {
  const distDir = fs.mkdtempSync(path.join(HERE, 'store-dry-run-dist-'))
  fs.writeFileSync(
    path.join(distDir, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: 'Vexel', version: '0.4.0' })
  )
  const releaseDir = fs.mkdtempSync(path.join(HERE, 'store-dry-run-release-'))
  const edgeIconPath = path.join(releaseDir, 'store-icon-300x300.png')
  fs.writeFileSync(edgeIconPath, rgbaPngBytes(300, 300, new Uint8Array(300 * 300 * 4).fill(255)))
  const zipFor = (manifest: Record<string, unknown>): Uint8Array =>
    buildDeterministicZip([
      { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest)) },
      { name: 'icons/icon-16.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
      { name: 'icons/icon-48.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
      { name: 'icons/icon-128.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    ])
  fs.writeFileSync(
    path.join(releaseDir, 'vexel-extension-store.zip'),
    zipFor({ manifest_version: 3, version: '0.4.0' })
  )
  fs.writeFileSync(
    path.join(releaseDir, 'vexel-extension-firefox.zip'),
    zipFor({ manifest_version: 2, browser_specific_settings: { gecko: { id: FIREFOX_GECKO_ID } } })
  )
  return {
    distDir,
    releaseDir,
    edgeIconPath,
    cleanup: (): void => {
      fs.rmSync(distDir, { recursive: true, force: true })
      fs.rmSync(releaseDir, { recursive: true, force: true })
    },
  }
}

describe('M12 store submission dry-run ("Store submission dry-run (`pnpm store:dry-run`) on Chrome, Edge, Firefox.")', () => {
  it('pins extship and addons-linter exactly in devDependencies (dependency policy §2)', () => {
    const pkg = readRootPackageJson()
    expect(pkg.devDependencies['extship']).toBe(EXTSHIP_VERSION)
    expect(pkg.devDependencies['addons-linter']).toBe('10.18.0')
    // exact pins, no caret/tilde — the release-critical toolchain
    for (const dep of ['extship', 'addons-linter']) {
      expect(pkg.devDependencies[dep], dep).toMatch(/^\d+\.\d+\.\d+$/)
    }
    // and the lockfile resolves exactly those versions
    const lockfile = fs.readFileSync(path.join(ROOT, 'pnpm-lock.yaml'), 'utf8')
    expect(lockfile).toContain(`extship@${EXTSHIP_VERSION}`)
    expect(lockfile).toContain('addons-linter@10.18.0')
  })

  it('wires pnpm store:dry-run through the runnable script, not the pre-release flag shapes', () => {
    const pkg = readRootPackageJson()
    expect(pkg.scripts['store:dry-run']).toBe('pnpm zip:store && node scripts/store-dry-run.ts')
    expect(pkg.scripts['store:dry-run:ci']).toBe(
      'pnpm zip:store && node scripts/store-dry-run.ts --allow-missing-credentials'
    )
    expect(pkg.scripts['store:validate']).toBe(
      'node scripts/store-dry-run.ts --skip-zip --allow-missing-credentials'
    )
    // the drift guard: the pre-release extship shapes must never return
    for (const name of [
      'store:dry-run',
      'store:validate',
      'store:sync',
      'store:sync:chrome',
      'store:sync:edge',
      'store:sync:firefox',
    ]) {
      const script = pkg.scripts[name] ?? ''
      expect(script, name).not.toContain('--validate-only')
      expect(script, name).not.toContain('--target')
    }
  })

  it('assembles the real extship 0.1.2 subcommand argv for the Chrome dry-run and publish legs', () => {
    expect(
      extshipDryRunArgs({
        publisherId: 'pub-1',
        itemId: 'item-9',
        zipPath: 'release/vexel-extension-store.zip',
      })
    ).toEqual([
      'chrome',
      'publish',
      '--dry-run',
      '--publisher-id',
      'pub-1',
      '--item-id',
      'item-9',
      '--zip',
      'release/vexel-extension-store.zip',
    ])
  })

  it('assembles the real addons-linter argv for the Firefox AMO leg', () => {
    // v10.x takes the package as the positional argument, JSON out
    expect(addonsLinterArgs('release/vexel-extension-firefox.zip')).toEqual([
      'release/vexel-extension-firefox.zip',
      '--output',
      'json',
    ])
  })

  it('fails closed with E_STORE_CREDENTIALS when the store credential set is absent', async () => {
    // fixture stores so the artifact legs pass and the credential leg is reached
    const stores = makeFixtureStores()
    const runner: ExtshipRunner = async () => {
      throw new Error('runner must not be invoked without credentials')
    }
    let caught: unknown
    await runStoreDryRun({
      root: ROOT,
      distDir: stores.distDir,
      releaseDir: stores.releaseDir,
      edgeIconPath: stores.edgeIconPath,
      extshipRunner: runner,
      addonsLinterRunner: async (): Promise<RunnerResult> => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
      }),
      credentials: {},
    }).catch((err: unknown) => {
      caught = err
    })
    stores.cleanup()
    expect(caught).toBeInstanceOf(StoreCredentialError)
    const err = caught as StoreCredentialError
    expect(err.code).toBe('E_STORE_CREDENTIALS')
    // the error names every env var the maintainer must set
    expect(err.message).toContain('CHROME_WEB_STORE_ACCESS_TOKEN')
    expect(err.message).toContain('EXTSHIP_CHROME_PUBLISHER_ID')
    expect(err.message).toContain('EXTSHIP_CHROME_ITEM_ID')
    expect(err.missing).toEqual([
      'CHROME_WEB_STORE_ACCESS_TOKEN',
      'EXTSHIP_CHROME_PUBLISHER_ID',
      'EXTSHIP_CHROME_ITEM_ID',
    ])
  })

  it('runs the real extship argv when credentials are present, and reports blocked-credential under allowMissingCredentials', async () => {
    const stores = makeFixtureStores()
    const calls: string[][] = []
    const runner: ExtshipRunner = async (args: string[]) => {
      calls.push(args)
      return { exitCode: 0, stdout: 'item status: ok', stderr: '' }
    }
    const withCreds = await runStoreDryRun({
      root: ROOT,
      distDir: stores.distDir,
      releaseDir: stores.releaseDir,
      edgeIconPath: stores.edgeIconPath,
      extshipRunner: runner,
      addonsLinterRunner: async (): Promise<RunnerResult> => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
      }),
      credentials: FULL_CREDENTIALS,
    })
    const expectedZip = path.relative(
      ROOT,
      path.join(stores.releaseDir, 'vexel-extension-store.zip')
    )
    expect(calls).toEqual([
      extshipDryRunArgs({ publisherId: 'pub-1', itemId: 'item-9', zipPath: expectedZip }),
    ])
    expect(withCreds.ok).toBe(true)
    expect(withCreds.verdicts.find((v) => v.leg === 'chrome-extship-dry-run')?.status).toBe('pass')

    const blocked = await runStoreDryRun({
      root: ROOT,
      distDir: stores.distDir,
      releaseDir: stores.releaseDir,
      edgeIconPath: stores.edgeIconPath,
      extshipRunner: async (): Promise<RunnerResult> => ({ exitCode: 0, stdout: '', stderr: '' }),
      addonsLinterRunner: async (): Promise<RunnerResult> => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
      }),
      credentials: {},
      allowMissingCredentials: true,
    })
    stores.cleanup()
    const credentialRow = blocked.verdicts.find((v) => v.leg === 'chrome-extship-dry-run')
    expect(credentialRow?.status).toBe('blocked-credential')
    expect(blocked.ok).toBe(true)
    expect(blocked.blockedCredentials).toBe(true)
  })

  it('surfaces a nonzero extship dry-run as a failing verdict with the tool stderr', async () => {
    const stores = makeFixtureStores()
    const report = await runStoreDryRun({
      root: ROOT,
      distDir: stores.distDir,
      releaseDir: stores.releaseDir,
      edgeIconPath: stores.edgeIconPath,
      extshipRunner: async (): Promise<RunnerResult> => ({
        exitCode: 3,
        stdout: '',
        stderr: 'item not found',
      }),
      addonsLinterRunner: async (): Promise<RunnerResult> => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
      }),
      credentials: FULL_CREDENTIALS,
    })
    stores.cleanup()
    const row = report.verdicts.find((v) => v.leg === 'chrome-extship-dry-run')
    expect(row?.status).toBe('fail')
    expect(row?.detail).toContain('item not found')
    expect(report.ok).toBe(false)
  })

  it('validates the store archives from the release dir: zip integrity, MV3 manifest, icons, Edge icon geometry', async () => {
    // Build the two store archives the way build-store-zips.ts does, from a
    // minimal fake dist, so the leg does not require a full pnpm build.
    const fakeDist = fs.mkdtempSync(path.join(HERE, 'store-dry-run-dist-'))
    fs.writeFileSync(
      path.join(fakeDist, 'manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'Vexel', version: '0.4.0' })
    )
    for (const size of [16, 48, 128]) {
      fs.writeFileSync(
        path.join(fakeDist, `icon-${size}.png`),
        Buffer.from([0x89, 0x50, 0x4e, 0x47])
      )
    }
    const releaseDir = fs.mkdtempSync(path.join(HERE, 'store-dry-run-release-'))
    const edgeIconPath = path.join(releaseDir, 'store-icon-300x300.png')
    fs.writeFileSync(edgeIconPath, rgbaPngBytes(300, 300, new Uint8Array(300 * 300 * 4).fill(255)))
    const zipFor = (manifest: Record<string, unknown>): Uint8Array =>
      buildDeterministicZip([
        { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest)) },
        { name: 'icons/icon-16.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
        { name: 'icons/icon-48.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
        { name: 'icons/icon-128.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
      ])
    fs.writeFileSync(
      path.join(releaseDir, 'vexel-extension-store.zip'),
      zipFor({ manifest_version: 3, version: '0.4.0' })
    )
    fs.writeFileSync(
      path.join(releaseDir, 'vexel-extension-firefox.zip'),
      zipFor({
        manifest_version: 2,
        browser_specific_settings: { gecko: { id: FIREFOX_GECKO_ID } },
      })
    )

    const report = await runStoreDryRun({
      root: ROOT,
      distDir: fakeDist,
      releaseDir,
      edgeIconPath,
      extshipRunner: async (): Promise<RunnerResult> => ({ exitCode: 0, stdout: '', stderr: '' }),
      addonsLinterRunner: async (): Promise<RunnerResult> => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
      }),
      credentials: FULL_CREDENTIALS,
    })
    for (const leg of ['chrome-artifacts', 'edge-artifacts', 'firefox-artifacts']) {
      const row = report.verdicts.find((v) => v.leg === leg)
      expect(row?.status, `${leg}: ${row?.detail}`).toBe('pass')
    }
    fs.rmSync(fakeDist, { recursive: true, force: true })
    fs.rmSync(releaseDir, { recursive: true, force: true })
  })

  it('reports a failing artifact leg with its reason and flips ok to false', async () => {
    const emptyRelease = fs.mkdtempSync(path.join(HERE, 'store-dry-run-empty-'))
    const report = await runStoreDryRun({
      root: ROOT,
      distDir: path.join(ROOT, 'packages/extension/dist'),
      releaseDir: emptyRelease,
      extshipRunner: async (): Promise<RunnerResult> => ({ exitCode: 0, stdout: '', stderr: '' }),
      addonsLinterRunner: async (): Promise<RunnerResult> => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
      }),
      credentials: {
        CHROME_WEB_STORE_ACCESS_TOKEN: 'tok',
        EXTSHIP_CHROME_PUBLISHER_ID: 'pub-1',
        EXTSHIP_CHROME_ITEM_ID: 'item-9',
      },
    })
    const chrome = report.verdicts.find((v) => v.leg === 'chrome-artifacts')
    expect(chrome?.status).toBe('fail')
    expect(chrome?.detail).toContain('vexel-extension-store.zip')
    expect(report.ok).toBe(false)
    fs.rmSync(emptyRelease, { recursive: true, force: true })
  })

  it('spawns the REAL pinned extship binary and it fails closed on the missing token (the true seam)', () => {
    const bin = path.join(ROOT, 'node_modules', 'extship', 'dist', 'bin.mjs')
    expect(fs.existsSync(bin), 'extship 0.1.2 must be installed as a devDependency').toBe(true)
    const run = spawnSync(
      process.execPath,
      [bin, ...extshipDryRunArgs({ publisherId: 'pub', itemId: 'item', zipPath: 'nope.zip' })],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60_000,
        env: {
          ...process.env,
          CHROME_WEB_STORE_ACCESS_TOKEN: '',
          EXTSHIP_CHROME_PUBLISHER_ID: '',
          EXTSHIP_CHROME_ITEM_ID: '',
        },
      }
    )
    expect(run.status).not.toBe(0)
    const noise = `${run.stderr}${run.stdout}`
    expect(noise).toContain('CHROME_WEB_STORE_ACCESS_TOKEN')
  })

  it('spawns the REAL addons-linter binary on a minimal Firefox MV2 fixture and lints it clean', () => {
    const bin = path.join(ROOT, 'node_modules', 'addons-linter', 'bin', 'addons-linter')
    expect(fs.existsSync(bin), 'addons-linter 10.18.0 must be installed as a devDependency').toBe(
      true
    )
    const manifest = {
      manifest_version: 2,
      name: 'vexel store dry-run fixture',
      version: '0.4.0',
      description: 'minimal MV2 fixture for the addons-linter seam test',
      browser_specific_settings: { gecko: { id: FIREFOX_GECKO_ID } },
      background: { scripts: ['bg.js'] },
    }
    const zip = buildDeterministicZip([
      { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest)) },
      { name: 'bg.js', data: new TextEncoder().encode('// fixture background\n') },
    ])
    const fixtureZip = path.join(HERE, 'store-dry-run-fixture.zip')
    fs.writeFileSync(fixtureZip, zip)
    const run = spawnSync(process.execPath, [bin, ...addonsLinterArgs(fixtureZip)], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 120_000,
    })
    expect(run.status, `addons-linter failed: ${run.stderr}${run.stdout}`).toBe(0)
    const summary = JSON.parse(run.stdout) as { summary: { errors: number; warnings: number } }
    expect(summary.summary.errors).toBe(0)
    fs.rmSync(fixtureZip, { force: true })
  })

  it('keeps release.yml on the pinned tooling: no ad-hoc npm i -g, the CI script with blocked-credential semantics', () => {
    const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8')
    expect(workflow).not.toContain('npm i -g extship')
    expect(workflow).toContain('pnpm store:dry-run:ci')
    // the job still wires the credential secrets for the release-day run
    expect(workflow).toContain('CHROME_WEB_STORE_ACCESS_TOKEN')
    expect(workflow).toContain('EXTSHIP_CHROME_PUBLISHER_ID')
    expect(workflow).toContain('EXTSHIP_CHROME_ITEM_ID')
  })
})
