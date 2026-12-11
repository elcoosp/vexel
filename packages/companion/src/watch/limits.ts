/**
 * M70 (milestones/M70.md) — watcher resource limits and guidance.
 *
 * "Resource limits for huge trees (inotify limits detection and guidance)."
 * A recursive watch on Linux costs one inotify watch per directory; a tree
 * that outgrows `fs.inotify.max_user_watches` makes the native watch fail —
 * this module detects the current sysctls and produces the actionable
 * guidance the companion reports (raise the limit, or rely on the watcher's
 * bounded polling fallback). Non-Linux platforms carry their own honest
 * note (FSEvents / ReadDirectoryChangesW need no per-watch tuning).
 */

import fsSync from 'node:fs'

export interface WatchLimits {
  platform: string
  /** fs.inotify.max_user_watches (Linux only, null elsewhere). */
  maxUserWatches: number | null
  /** fs.inotify.max_user_instances (Linux only, null elsewhere). */
  maxUserInstances: number | null
  /** Actionable lines the status surfaces verbatim. */
  guidance: string[]
}

export type LimitsReadFile = (path: string) => string | null

function defaultReadFile(p: string): string | null {
  try {
    return fsSync.readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

function parseSysctl(raw: string | null): number | null {
  if (raw === null) return null
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const n = Number(trimmed)
  return Number.isSafeInteger(n) ? n : null
}

const INOTIFY_WATCHES = '/proc/sys/fs/inotify/max_user_watches'
const INOTIFY_INSTANCES = '/proc/sys/fs/inotify/max_user_instances'

export function detectWatchLimits(
  platform: string,
  readFile: LimitsReadFile = defaultReadFile
): WatchLimits {
  if (platform === 'linux') {
    const watches = parseSysctl(readFile(INOTIFY_WATCHES))
    const instances = parseSysctl(readFile(INOTIFY_INSTANCES))
    const guidance: string[] = []
    if (watches !== null && watches < 65536) {
      guidance.push(
        'fs.inotify.max_user_watches is ' +
          String(watches) +
          ' — large trees may exhaust it; raise with `sysctl fs.inotify.max_user_watches=65536`'
      )
    }
    if (instances !== null && instances < 128) {
      guidance.push(
        'fs.inotify.max_user_instances is ' +
          String(instances) +
          ' — raise with `sysctl fs.inotify.max_user_instances=128`'
      )
    }
    guidance.push(
      'When native watches are exhausted the workspace watcher degrades to the bounded polling resync (slower, still correct).'
    )
    return { platform, maxUserWatches: watches, maxUserInstances: instances, guidance }
  }
  if (platform === 'darwin') {
    return {
      platform,
      maxUserWatches: null,
      maxUserInstances: null,
      guidance: ['macOS reports directory changes through FSEvents — no per-watch limit tuning.'],
    }
  }
  if (platform === 'win32') {
    return {
      platform,
      maxUserWatches: null,
      maxUserInstances: null,
      guidance: [
        'Windows watches directories through ReadDirectoryChangesW — no per-watch limit tuning.',
      ],
    }
  }
  return {
    platform,
    maxUserWatches: null,
    maxUserInstances: null,
    guidance: [
      'No watch-limit guidance for this platform; the watcher falls back to bounded polling.',
    ],
  }
}
