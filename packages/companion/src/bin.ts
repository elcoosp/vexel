#!/usr/bin/env node
/**
 * M66 — the `vexel-companion` entry point (the single-binary source for
 * the Bun compile; `scripts/adr/` ADR 0066 records the runtime decision).
 *
 *   vexel-companion daemon            # start the long-lived daemon
 *   vexel-companion host [--socket P] # the Native-Messaging stdio host
 *   vexel-companion status            # lockfile + socket + registration probe
 *   vexel-companion stop              # SIGTERM the daemon from its lockfile
 *   vexel-companion install           # register the native host (M67)
 *   vexel-companion repair            # rewrite missing/drifted registrations
 *   vexel-companion uninstall         # remove every registration and verify
 *   vexel-companion skills lint <dir>       # validate every skill dir (M88)
 *   vexel-companion skills migrate <dir> [--apply]  # legacy layouts (M88)
 *   vexel-companion skills save <dir> <skill.md> [--force]  # editor save (M89)
 *   vexel-companion attach <files...>          # automation: attach files (M146)
 *   vexel-companion insert (--text S | --file P)  # automation: insert, never send (M146)
 *   vexel-companion open (--thread ID | --url U)  # automation: open a thread (M146)
 *   vexel-companion pack <dir> [--json]        # automation: pack + attach a dir (M146)
 *   vexel-companion callers [authorize ID | revoke ID | list]  # consent (M146)
 *   vexel-companion dist --artifacts D --out D --version V [--mode M]  # release tree (M68)
 *   vexel-companion license status | activate <f> | deactivate  # offline license (M150)
 *
 * Workspaces register exactly as on the HTTP bridge (M16): the
 * `~/.config/vexel/workspaces.json` registry. `--root <dir>` provides the
 * single-root dev shortcut; SEC-06 keeps "$HOME is never assumed".
 */
import { spawn } from 'node:child_process'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HOME_DIR } from '@vexel/bridge/src/engine.ts'
import { liveCompanionDirs, type CompanionDirs } from './config.ts'
import { daemonStatus, startCompanionDaemon } from './daemon.ts'
import { runStdioHost } from './stdio-host.ts'
import { readLockRecord } from './lock.ts'
import {
  installAll,
  registrationStatus,
  repairAll,
  uninstallAll,
  type InstallPorts,
} from './install/installer.ts'
import type { WorkspaceRecord } from '@vexel/core'

/** M73: the live doctor ports over the real filesystem and runtime. */
async function liveDoctorPorts(
  dirs: CompanionDirs
): Promise<import('./doctor.ts').CompanionDoctorPorts> {
  const { daemonStatus } = await import('./daemon.ts')
  const { registrationStatus } = await import('./install/installer.ts')
  const { createTrustStore } = await import('./trust.ts')
  const status = await daemonStatus(dirs)
  const reg = await registrationStatus(liveInstallPorts({}))
  const manifestDir = dirs.stateDir
  let diskFree = Number.POSITIVE_INFINITY
  try {
    const st = await fsSync.promises.statfs(dirs.stateDir)
    diskFree = Number(st.bsize) * Number(st.bavail)
  } catch {
    diskFree = Number.POSITIVE_INFINITY
  }
  const gitVersion = await new Promise<boolean>((resolve) => {
    const child = spawn('git', ['--version'], { stdio: 'ignore' })
    child.on('exit', (code) => resolve(code === 0))
    child.on('error', () => resolve(false))
  })
  const fmtVersion = await new Promise<boolean>((resolve) => {
    const child = spawn('oxfmt', ['--version'], { stdio: 'ignore' })
    child.on('exit', (code) => resolve(code === 0))
    child.on('error', () => resolve(false))
  })
  const trust = createTrustStore(path.join(dirs.stateDir, 'trust.json'))
  return {
    dirs,
    lockRecord: () => readLockRecord(dirs.lockPath),
    socketAlive: async () => status.running,
    registration: async () => ({
      manifestWritten: reg.some((r) => r.state === 'ok'),
      manifestDirWritable: (() => {
        try {
          fsSync.accessSync(manifestDir, fsSync.constants.W_OK)
          return true
        } catch {
          return false
        }
      })(),
      binaryExists: reg.some((r) => r.state !== 'missing' && r.state !== 'skipped-platform'),
      binaryExecutable: reg.some((r) => r.state === 'ok'),
      registeredBrowsers: reg.filter((r) => r.state === 'ok').length,
      skippedPlatform: reg.some((r) => r.state === 'skipped-platform'),
    }),
    diskFreeBytes: async () => diskFree,
    gitAvailable: async () => gitVersion,
    formatterAvailable: async () => fmtVersion,
    trustCorrupt: () => trust.corrupt,
    workspaceIds: () => loadWorkspaces({}).map((w) => w.id),
  }
}

function parseArgs(argv: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg?.startsWith('--')) {
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        out[arg.slice(2)] = next
        i++
      } else {
        out[arg.slice(2)] = 'true'
      }
    }
  }
  return out
}

/** M16 registry — the same file the `vexel-bridge add` CLI maintains. */
/** M67: the live install ports — real fs, real reg.exe on Windows. */
function liveInstallPorts(args: Record<string, string>): InstallPorts {
  const platform = process.platform as 'linux' | 'darwin' | 'win32'
  const binaryPath =
    args['binary'] ||
    (platform === 'win32' ? process.execPath : path.resolve(process.argv[1] ?? process.execPath))
  return {
    platform,
    home: os.homedir(),
    env: { ...process.env } as Record<string, string>,
    binaryPath,
    fs: {
      exists: async (p) => fsSync.existsSync(p),
      read: async (p) => (fsSync.existsSync(p) ? fsSync.readFileSync(p, 'utf8') : null),
      write: async (p, data) => {
        fsSync.mkdirSync(path.dirname(p), { recursive: true })
        fsSync.writeFileSync(p, data, { mode: 0o644 })
      },
      rm: async (p) => {
        fsSync.rmSync(p, { force: true })
        return
      },
      mkdir: async (p) => {
        fsSync.mkdirSync(p, { recursive: true })
        return
      },
    },
    ...(platform === 'win32'
      ? {
          registryExecutor: async (argv: readonly string[]) => {
            const { execFileSync } = await import('node:child_process')
            execFileSync(argv[0]!, argv.slice(1), { stdio: 'ignore' })
            return
          },
          registryReadDefault: async (key: string): Promise<string | null> => {
            const { execFileSync } = await import('node:child_process')
            try {
              const out = execFileSync('reg', ['query', key, '/ve'], { encoding: 'utf8' })
              const match = /REG_SZ\s+(.*)/.exec(out)
              return match ? match[1]!.trim() : null
            } catch {
              return null
            }
          },
        }
      : {}),
  }
}

function loadWorkspaces(args: Record<string, string>): WorkspaceRecord[] {
  if (args['root']) {
    const root = path.resolve(args['root'])
    return [{ id: 'default', name: path.basename(root), path: fsSync.realpathSync(root) }]
  }
  const registryPath =
    args['workspaces'] ||
    process.env['VEXEL_WORKSPACES'] ||
    path.join(HOME_DIR, '.config', 'vexel', 'workspaces.json')
  const raw = JSON.parse(fsSync.readFileSync(registryPath, 'utf8')) as WorkspaceRecord[]
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      'No workspace registered (M0.1 SEC-06): run `vexel-bridge add <dir>` or pass --root <dir>.'
    )
  }
  return raw
}

/**
 * RFC-0002: the gate prompt — one blocking question on stdin. The answer
 * rides to the daemon verbatim; the drive loop treats anything that is
 * not a yes as the abort direction (fail-closed at the last human mile).
 */
function compositionPrompt(question: string): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(question)
    let buffered = ''
    const onData = (chunk: Buffer): void => {
      buffered += chunk.toString('utf8')
      const newline = buffered.indexOf('\n')
      if (newline === -1) return
      process.stdin.removeListener('data', onData)
      resolve(buffered.slice(0, newline).trim())
    }
    process.stdin.on('data', onData)
  })
}

async function main(argv: readonly string[]): Promise<number> {
  const command = argv[0] ?? 'daemon'
  const args = parseArgs(argv.slice(1))
  const dirs: CompanionDirs = {
    ...liveCompanionDirs(),
    ...(args['socket'] ? { socketPath: args['socket'] } : {}),
    ...(args['state-dir'] ? { stateDir: args['state-dir'] } : {}),
  }
  if (args['state-dir']) dirs.lockPath = path.join(args['state-dir'], 'daemon.lock')

  switch (command) {
    case 'daemon': {
      const daemon = await startCompanionDaemon({
        dirs,
        workspaces: loadWorkspaces(args),
        ...(args['skills-dir'] ? { skillsDir: args['skills-dir'] } : {}),
        secrets: { mode: (args['secrets'] as 'warn' | 'redact' | 'block') ?? 'warn' },
        log: (line) => console.log(line),
      })
      const bye = (): void => {
        void daemon.stop().then(() => process.exit(0))
      }
      process.on('SIGINT', bye)
      process.on('SIGTERM', bye)
      console.log(JSON.stringify({ ok: true, listening: daemon.socketPath, pid: process.pid }))
      return 0 // resolve: the listeners hold the event loop open
    }
    case 'host': {
      runStdioHost(argv.slice(1))
      return 0
    }
    case 'status': {
      const status = await daemonStatus(dirs)
      const lock = readLockRecord(dirs.lockPath)
      console.log(JSON.stringify({ ...status, startedAt: lock?.startedAt ?? null }))
      return status.running ? 0 : 3
    }
    case 'install':
    case 'repair': {
      const outcome =
        command === 'install'
          ? await installAll(liveInstallPorts(args))
          : await repairAll(liveInstallPorts(args))
      console.log(JSON.stringify({ ok: true, command, ...outcome }))
      return 0
    }
    case 'uninstall': {
      const removed = await uninstallAll(liveInstallPorts(args))
      console.log(JSON.stringify({ ok: true, command: 'uninstall', ...removed }))
      return removed.verified ? 0 : 1
    }
    case 'registration-status': {
      const rows = await registrationStatus(liveInstallPorts(args))
      console.log(JSON.stringify({ ok: true, rows }))
      return 0
    }
    case 'doctor': {
      const { runCompanionDoctor, doctorSummary } = await import('./doctor.ts')
      const { troubleshootingLinkForFinding } = await import('./troubleshooting.ts')
      const findings = await runCompanionDoctor(await liveDoctorPorts(dirs))
      const summary = doctorSummary(findings)
      if (args['json'] === 'true') {
        // M103: every non-ok finding carries its docs anchor (the
        // "Each Doctor failure links to a doc page" criterion).
        console.log(
          JSON.stringify({
            ok: summary.fail === 0,
            summary,
            findings: findings.map((f) => ({
              ...f,
              ...(troubleshootingLinkForFinding(f)
                ? { doc: troubleshootingLinkForFinding(f) }
                : {}),
            })),
          })
        )
      } else {
        for (const f of findings) {
          const doc = troubleshootingLinkForFinding(f)
          console.log(
            '[' +
              f.status.toUpperCase() +
              '] ' +
              f.id +
              ' - ' +
              f.reason +
              ' (fix: ' +
              f.fix +
              ')' +
              (doc ? '  docs: ' + doc : '')
          )
        }
        console.log('ok=' + summary.ok + ' warn=' + summary.warn + ' fail=' + summary.fail)
        console.log('troubleshooting: docs/companion/troubleshooting.md')
      }
      return summary.fail === 0 ? 0 : 1
    }
    case 'logs': {
      const { tailJournal } = await import('./logs.ts')
      let content = ''
      try {
        content = fsSync.readFileSync(path.join(dirs.logDir, 'crashes.jsonl'), 'utf8')
      } catch {
        content = ''
      }
      const records = tailJournal(content, {
        limit: Number(args['lines'] ?? 200) || 200,
        ...(typeof args['filter'] === 'string' ? { filter: args['filter'] } : {}),
        ...(typeof args['kind'] === 'string' ? { kind: args['kind'] } : {}),
      })
      console.log(JSON.stringify({ ok: true, count: records.length, records }))
      return 0
    }
    case 'workspaces':
    case 'permissions': {
      const { createTrustStore } = await import('./trust.ts')
      const trust = createTrustStore(path.join(dirs.stateDir, 'trust.json'))
      const workspaces = loadWorkspaces(args).map((ws) => ({
        id: ws.id,
        name: ws.name,
        path: ws.path,
        trust: trust.state(ws.id),
        readonly: ws.readonly === true,
      }))
      console.log(JSON.stringify({ ok: true, count: workspaces.length, workspaces }))
      return 0
    }
    case 'version': {
      const { bridgeVersion } = await import('@vexel/bridge/src/engine.ts')
      const { COMPANION_PROTO } = await import('@vexel/protocol')
      console.log(
        JSON.stringify({
          ok: true,
          bridgeVersion: bridgeVersion(),
          protocol: COMPANION_PROTO,
          runtime: typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined' ? 'bun' : 'node',
          node: process.version,
        })
      )
      return 0
    }
    case 'completions': {
      const { emitCompletions } = await import('./completions.ts')
      const shell = (args['shell'] ?? 'bash') as 'bash' | 'zsh' | 'fish'
      if (shell !== 'bash' && shell !== 'zsh' && shell !== 'fish') {
        console.error('usage: vexel-companion completions [--shell bash|zsh|fish]')
        return 2
      }
      process.stdout.write(emitCompletions(shell))
      return 0
    }
    case 'stop': {
      const lock = readLockRecord(dirs.lockPath)
      if (!lock) {
        console.log(JSON.stringify({ ok: false, reason: 'not running' }))
        return 3
      }
      process.kill(lock.pid, 'SIGTERM')
      console.log(JSON.stringify({ ok: true, pid: lock.pid }))
      return 0
    }
    case 'skills': {
      // M88: the spec validator and the layout migration
      // (`vexel-companion skills lint <dir>` / `skills migrate <dir> [--apply]`).
      const { runSkillsCommand } = await import('./skills-cli.ts')
      return runSkillsCommand(argv.slice(1))
    }
    case 'attach':
    case 'insert':
    case 'open':
    case 'pack':
    case 'callers': {
      // M146: the public automation surface — the verbs are planned by
      // core planAutomationCli and executed over the daemon socket with
      // the M65 client session; callers manages the consent store.
      const { runAutomationCommand } = await import('./automation-cli.ts')
      return runAutomationCommand([command, ...argv.slice(1)], {
        log: (line) => console.log(line),
        error: (line) => console.error(line),
        socketPath: () => dirs.socketPath,
        stateDir: () => dirs.stateDir,
      })
    }
    case 'composition': {
      // RFC-0002: the gated tool-composition drive — the signed manifest
      // on disk, the daemon's verified plan, one wire call per step, a
      // stdin prompt before every mutating call, the undo report printed.
      // `--dry-run` prints the plan and never sends a step.
      const { runCompositionCommand } = await import('./composition-cli.ts')
      return runCompositionCommand(argv.slice(1), {
        log: (line) => console.log(line),
        error: (line) => console.error(line),
        socketPath: () => dirs.socketPath,
        prompt: (question) => compositionPrompt(question),
      })
    }
    case 'sync': {
      // RFC-0003 slice 1: the sync-folder transport — pairing, push, pull
      // and the CRDT merge over a REAL folder, zero network, no daemon:
      // files in, files out, the merge code lives in @vexel/core.
      const { runSyncCommand } = await import('./sync-engine.ts')
      return runSyncCommand(argv.slice(1), {
        log: (line) => console.log(line),
        error: (line) => console.error(line),
      })
    }
    case 'dist': {
      // M68: the distribution release tree — plan + write the channels
      // (checksums, install script, cask, winget, scoop, deb/rpm, AUR,
      // npm shim, provenance, SBOM) from the artifacts directory.
      const { runDistCommand } = await import('./dist-cli.ts')
      return runDistCommand(argv.slice(1))
    }
    case 'license': {
      // M150: the offline license surface — status / activate /
      // deactivate over the state dir, Ed25519-verified, no network.
      const { runLicenseCommand } = await import('./license.ts')
      return runLicenseCommand(argv.slice(1), {
        stateDir: dirs.stateDir,
        log: (line) => console.log(line),
        error: (line) => console.error(line),
      })
    }
    case 'migrate-from-bridge': {
      // M104: the bridge→companion migration ("Migration tool from bridge
      // config and skills to companion"). Dry-run plan by default; --apply
      // executes the reversible journal (the rollback drill stays
      // available through the plan's step list).
      const { planBridgeMigration, applyBridgeMigration } = await import('./bridge-migration.ts')
      const fsPorts = {
        exists: (p: string) => fsSync.existsSync(p),
        read: (p: string) => (fsSync.existsSync(p) ? fsSync.readFileSync(p, 'utf8') : null),
        listDir: (p: string) => (fsSync.existsSync(p) ? fsSync.readdirSync(p) : []),
        write: (p: string, data: string) => {
          fsSync.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 })
          fsSync.writeFileSync(p, data, { mode: 0o600 })
        },
        move: (from: string, to: string) => {
          fsSync.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
          fsSync.renameSync(from, to)
          return true
        },
      }
      const configDir =
        args['config-dir'] ??
        process.env['VEXEL_CONFIG_DIR'] ??
        path.join(HOME_DIR, '.config', 'vexel')
      const stateDir =
        args['bridge-state-dir'] ??
        process.env['VEXEL_STATE_DIR'] ??
        path.join(HOME_DIR, '.local', 'state', 'vexel')
      const skillsDir =
        args['skills-dir'] ??
        process.env['VEXEL_SKILLS_DIR'] ??
        path.join(HOME_DIR, '.agents', 'skills')
      const plan = planBridgeMigration({
        configDir,
        stateDir,
        skillsDir,
        companionStateDir: dirs.stateDir,
        fs: fsPorts,
      })
      if (args['apply'] === 'true') {
        const applied = applyBridgeMigration(plan, fsPorts)
        console.log(JSON.stringify({ applied: true, ...applied, plan }))
        return applied.ok ? 0 : 1
      }
      console.log(JSON.stringify({ ok: true, applied: false, plan }))
      return 0
    }
    default:
      console.error(
        'usage: vexel-companion <daemon|host|status|stop|install|repair|uninstall|registration-status|doctor|logs|workspaces|permissions|skills|attach|insert|open|pack|callers|migrate-from-bridge|version|completions> [--socket P] [--root DIR] [--json]'
      )
      return 2
  }
}

// `import.meta.main` covers the Bun-compiled single binary (argv[1] is the
// executable path there, not bin.ts); the argv check covers node strip-mode.
const isMain =
  import.meta.main || (process.argv[1] !== undefined && process.argv[1].endsWith('bin.ts'))
if (isMain) {
  // The Native-Messaging host must never fall out of its dispatch: Bun
  // compiled executables close stdio and exit (0) once the entry's async
  // main() resolves, so the host path runs synchronously and lives until
  // the channel closes (runStdioHost only returns through its exit paths).
  if ((process.argv[2] ?? 'daemon') === 'host') {
    runStdioHost(process.argv.slice(3))
  } else {
    main(process.argv.slice(2)).then(
      (code) => {
        if (code !== 0) process.exitCode = code
      },
      (err: unknown) => {
        console.error(
          JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })
        )
        process.exit(1)
      }
    )
  }
}
