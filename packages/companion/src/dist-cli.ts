/**
 * dist-cli — the M68 distribution CLI half.
 *
 *   vexel-companion dist --artifacts <dir> --out <dir> --version x.y.z
 *                        [--mode dev|release] [--key-id ID] [--json]
 *
 * "Ship the companion through the channels developers use." The pure
 * plan lives in @vexel/core (`distribution.ts`): this module walks the
 * artifacts directory (the CI job's compiled binaries, one per
 * DIST_TARGETS row under their fixed names), hashes every artifact with
 * sha256 over the REAL bytes, feeds the plan gate (release mode reads
 * the `<artifact>.sig` base64 sidecar the maintainer-gated signing job
 * produced — ROADMAP §11.3 keeps the certificates a human decision) and
 * writes the deterministic release tree: checksums, install script,
 * Homebrew cask, winget manifest, scoop bucket, deb control + rpm spec,
 * PKGBUILD, npm shim, provenance + SBOM.
 *
 * Exit codes: 0 = tree written (dry-runnable, byte-deterministic);
 * 1 = refusal (missing artifact, missing signature, malformed digest).
 */
import { createHash } from 'node:crypto'
import fsSync from 'node:fs'
import path from 'node:path'
import {
  DIST_TARGETS,
  type DistArtifact,
  DIST_UNSIGNED_NOTICE,
  planCompanionDist,
  validateDistPlan,
  type DistPlan,
  type DistSigningMode,
} from '@vexel/core'

export interface DistCliOptions {
  readonly artifactsDir: string
  readonly outDir: string
  readonly version: string
  readonly mode: DistSigningMode
  /** release mode: the key id recorded in every signature row. */
  readonly keyId?: string
  /**
   * M191: the generated THIRD-PARTY-NOTICES.md content — shipped beside
   * the binaries and published with the npm shim. Omitted → the tree
   * carries no notices (the M191 artifacts leg reports the gap).
   */
  readonly notices?: string
  readonly json?: boolean
}

export interface DistCliIo {
  /** The artifact bytes, or null when the file is missing. */
  readArtifactFile(fileName: string): Uint8Array | null
  /** The base64 signature sidecar, or null when absent. */
  readSignatureFile(fileName: string): string | null
  writeFile(outDir: string, name: string, contents: string, executable?: boolean): void
}

/** The production IO over the real filesystem (the suite uses a double). */
export const nodeDistIo: DistCliIo = {
  readArtifactFile(fileName) {
    try {
      return new Uint8Array(fsSync.readFileSync(fileName))
    } catch {
      return null
    }
  },
  readSignatureFile(fileName) {
    try {
      return fsSync.readFileSync(fileName, 'utf8').trim()
    } catch {
      return null
    }
  },
  writeFile(outDir, name, contents, executable = false) {
    const target = path.join(outDir, name)
    fsSync.mkdirSync(path.dirname(target), { recursive: true })
    fsSync.writeFileSync(target, contents)
    if (executable) fsSync.chmodSync(target, 0o755)
  },
}

export interface DistCliResult {
  readonly ok: boolean
  readonly reason: string | null
  readonly plan: DistPlan | null
  /** The files written under outDir (relative paths), on success. */
  readonly written: readonly string[]
}

function sha256OfBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Plan + write the full companion distribution tree. Refuses
 * fail-closed: every DIST_TARGETS artifact must exist under its fixed
 * name, digests come from the real bytes, and release mode requires the
 * `.sig` sidecar per artifact.
 */
export async function buildDistRelease(
  options: DistCliOptions,
  io: DistCliIo = nodeDistIo
): Promise<DistCliResult> {
  const artifacts: DistArtifact[] = []
  for (const target of DIST_TARGETS) {
    const file = path.join(options.artifactsDir, target.fileName)
    const bytes = io.readArtifactFile(file)
    if (bytes === null) {
      return {
        ok: false,
        reason:
          'missing artifact ' +
          target.fileName +
          ' under ' +
          options.artifactsDir +
          ' — ' +
          'the channels ship every supported platform or none',
        plan: null,
        written: [],
      }
    }
    let signature: { keyId: string; value: string } | undefined
    if (options.mode === 'release') {
      const sidecar = io.readSignatureFile(file + '.sig')
      if (sidecar === null || sidecar === '') {
        return {
          ok: false,
          reason:
            'missing signature sidecar ' +
            target.fileName +
            '.sig — ' +
            'release mode ships signed, verifiable artifacts only',
          plan: null,
          written: [],
        }
      }
      signature = { keyId: options.keyId ?? 'dist-release', value: sidecar }
    }
    artifacts.push({
      target: target.id,
      fileName: target.fileName,
      bytes: bytes.byteLength,
      sha256: sha256OfBytes(bytes),
      ...(signature !== undefined ? { signature } : {}),
    })
  }
  let plan: DistPlan
  try {
    plan = planCompanionDist({
      version: options.version,
      mode: options.mode,
      artifacts,
      ...(options.notices !== undefined ? { notices: options.notices } : {}),
    })
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
      plan: null,
      written: [],
    }
  }
  const verdict = validateDistPlan(plan)
  if (!verdict.ok) {
    return {
      ok: false,
      reason: 'dist plan failed the cross-channel gate: ' + verdict.violations.join('; '),
      plan: null,
      written: [],
    }
  }
  const written: string[] = [
    'sha256sums.txt',
    'install.sh',
    'homebrew/vexel-companion.rb',
    'winget/vexel-companion.yaml',
    'scoop/vexel-companion.json',
    'deb/control.arm64',
    'deb/control.amd64',
    'rpm/vexel-companion.aarch64.spec',
    'rpm/vexel-companion.x86_64.spec',
    'aur/PKGBUILD',
    'npm-shim/package.json',
    'npm-shim/bin.js',
    'npm-shim/dist-manifest.json',
    'provenance/provenance.json',
    'sbom/companion.cdx.json',
  ]
  io.writeFile(options.outDir, 'sha256sums.txt', plan.checksums)
  io.writeFile(options.outDir, 'install.sh', plan.installScript, true)
  io.writeFile(options.outDir, 'homebrew/vexel-companion.rb', plan.cask)
  io.writeFile(options.outDir, 'winget/vexel-companion.yaml', plan.winget)
  io.writeFile(options.outDir, 'scoop/vexel-companion.json', plan.scoop)
  io.writeFile(options.outDir, 'deb/control.arm64', plan.deb['linux-arm64'])
  io.writeFile(options.outDir, 'deb/control.amd64', plan.deb['linux-x64'])
  io.writeFile(options.outDir, 'rpm/vexel-companion.aarch64.spec', plan.rpm['linux-arm64'])
  io.writeFile(options.outDir, 'rpm/vexel-companion.x86_64.spec', plan.rpm['linux-x64'])
  io.writeFile(options.outDir, 'aur/PKGBUILD', plan.pkgbuild)
  for (const [name, contents] of Object.entries(plan.npmShim.files)) {
    io.writeFile(options.outDir, 'npm-shim/' + name, contents, name === 'bin.js')
  }
  // M191: the release tree ships the third-party notices beside the
  // binaries and the npm shim publishes them (the files array already
  // lists the file when the plan carries one).
  if (plan.notices !== null) {
    io.writeFile(options.outDir, 'THIRD-PARTY-NOTICES.md', plan.notices)
    io.writeFile(options.outDir, 'npm-shim/THIRD-PARTY-NOTICES.md', plan.notices)
    written.push('THIRD-PARTY-NOTICES.md', 'npm-shim/THIRD-PARTY-NOTICES.md')
  }
  io.writeFile(options.outDir, 'provenance/provenance.json', plan.provenanceJson)
  io.writeFile(options.outDir, 'sbom/companion.cdx.json', plan.sbomJson)
  return { ok: true, reason: null, plan, written }
}

function parseArgs(argv: readonly string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (arg === '--json') {
      args['json'] = true
      continue
    }
    if (arg.startsWith('--')) {
      const value = argv[i + 1]
      if (value !== undefined && !value.startsWith('--')) {
        args[arg.slice(2)] = value
        i++
      } else {
        args[arg.slice(2)] = true
      }
    }
  }
  return args
}

/**
 * The `vexel-companion dist` verb. Returns the process exit code.
 */
export async function runDistCommand(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv)
  const artifactsDir = args['artifacts']
  const outDir = args['out']
  const version = args['version']
  const mode = args['mode'] === 'release' ? 'release' : 'dev'
  if (
    typeof artifactsDir !== 'string' ||
    typeof outDir !== 'string' ||
    typeof version !== 'string'
  ) {
    console.error(
      'usage: vexel-companion dist --artifacts <dir> --out <dir> --version x.y.z [--mode dev|release] [--key-id ID] [--json]'
    )
    return 1
  }
  const result = await buildDistRelease({
    artifactsDir,
    outDir,
    version,
    mode,
    ...(typeof args['key-id'] === 'string' ? { keyId: args['key-id'] } : {}),
    json: args['json'] === true,
  })
  if (!result.ok || result.plan === null) {
    console.error('dist: ' + (result.reason ?? 'refused'))
    return 1
  }
  if (args['json'] === true) {
    console.log(
      JSON.stringify({
        version: result.plan.version,
        mode: result.plan.mode,
        artifacts: result.plan.artifacts.map((a) => ({
          target: a.target,
          sha256: a.sha256,
          bytes: a.bytes,
          signed: a.signature !== null,
        })),
        universalDarwin: result.plan.universalDarwin,
        written: result.written,
        ...(result.plan.unsignedNotice !== null ? { notice: DIST_UNSIGNED_NOTICE } : {}),
      })
    )
  } else {
    console.log(
      'dist: ' +
        result.plan.version +
        ' (' +
        result.plan.mode +
        ') — ' +
        String(result.written.length) +
        ' files under ' +
        outDir
    )
    for (const row of result.plan.artifacts) {
      console.log(
        '  ' + row.fileName + '  ' + row.sha256 + (row.signature === null ? '  (unsigned)' : '')
      )
    }
  }
  return 0
}
