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
 *
 * Workspaces register exactly as on the HTTP bridge (M16): the
 * `~/.config/vexel/workspaces.json` registry. `--root <dir>` provides the
 * single-root dev shortcut; SEC-06 keeps "$HOME is never assumed".
 */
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
    default:
      console.error(
        'usage: vexel-companion <daemon|host|status|stop|install|repair|uninstall|registration-status> [--socket P] [--root DIR]'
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
