/**
 * M184 (milestones/M184.md) — the side-panel workspace page bootstrap.
 *
 *   "Side panel UI using the component library."
 *   "Cross-tab state sync."
 *
 * The page is ONE document for both placements: the MV3 side panel
 * (manifest `side_panel.default_path` + the `sidePanel` permission) and
 * the M184 fallback tab (`resolveWorkspaceOpen` opens the SAME page where
 * the API is missing). The real seams live here and nowhere else:
 *   - the sync port binds `chrome.storage.session` (shared across
 *     extension contexts — the cross-tab channel) through the M3 areas
 *     facade; without it the controller degrades to echo-only mode;
 *   - the storage views read the M3 versioned stores (recents, packs,
 *     library envelope state);
 *   - the wire views (tasks over `fs.read`, checkpoints, audit) ride the
 *     real Native-Messaging companion session; without the companion they
 *     answer honestly through the surface's `data-unavailable` state.
 */
import '../i18n'
import {
  companionAuditPort,
  companionCheckpointPort,
  companionWorkspaceTasksFile,
} from '../policy/companion-port.ts'
import { getVexelStores } from '../storage/namespaces.ts'
import { parseTaskFile } from '@vexel/core'
import {
  mountWorkspacePanel,
  type WorkspaceLibrarySummary,
  type WorkspacePackRow,
  type WorkspaceTaskRow,
} from './panel-surface.ts'
import type { AuditPort } from '../audit/audit-surface.ts'
import type { CheckpointTimelineOptions } from '../features/checkpoint-timeline-surface.ts'
import {
  createWorkspaceSyncController,
  WORKSPACE_SYNC_KEY,
  type WorkspaceSyncEnvelope,
  type WorkspaceSyncPort,
} from './sync.ts'

interface ChromeGlobal {
  chrome?: {
    storage?: {
      session?: unknown
      local?: unknown
    }
    runtime?: {
      connectNative?: (name: string) => unknown
      lastError?: { message?: string } | null
    }
  }
}

interface SessionAreaLike {
  get(keys: string, cb: (items: Record<string, unknown>) => void): void
  set(items: Record<string, unknown>, cb?: () => void): void
  onChanged?: {
    addListener(cb: (changes: Record<string, unknown>, area: string) => void): void
    removeListener(cb: (changes: Record<string, unknown>, area: string) => void): void
  }
}

/** Bind the M184 sync port to the real `chrome.storage.session` area. */
function workspaceSyncPort(): WorkspaceSyncPort | null {
  const g = globalThis as unknown as ChromeGlobal
  const session = g.chrome?.storage?.session
  if (!session || typeof session !== 'object') return null
  const area = session as SessionAreaLike
  if (typeof area.get !== 'function' || typeof area.set !== 'function') return null
  const read = (): Promise<WorkspaceSyncEnvelope | null> =>
    new Promise((resolve) => {
      try {
        area.get(WORKSPACE_SYNC_KEY, (items) =>
          resolve((items?.[WORKSPACE_SYNC_KEY] ?? null) as WorkspaceSyncEnvelope | null)
        )
      } catch {
        resolve(null)
      }
    })
  return {
    async get() {
      return read()
    },
    async set(envelope) {
      return new Promise((resolve) => {
        try {
          area.set({ [WORKSPACE_SYNC_KEY]: envelope }, () => resolve())
        } catch {
          resolve()
        }
      })
    },
    onChange(cb) {
      if (typeof area.onChanged?.addListener !== 'function') return () => undefined
      const listener = (changes: Record<string, unknown>, areaName: string): void => {
        if (areaName !== 'session') return
        if (WORKSPACE_SYNC_KEY in changes) void read().then((envelope) => cb(envelope))
      }
      area.onChanged.addListener(listener)
      return () => area.onChanged?.removeListener(listener)
    },
  }
}

function hasCompanion(): boolean {
  const g = globalThis as unknown as ChromeGlobal
  return typeof g.chrome?.runtime?.connectNative === 'function'
}

/** The tasks rows from the workspace TODO.md through the real fs.read. */
async function loadTasks(): Promise<WorkspaceTaskRow[]> {
  const markdown = await companionWorkspaceTasksFile()
  if (markdown === null) return []
  return parseTaskFile(markdown).items.map((row) => ({
    text: row.text,
    checked: row.done,
  }))
}

function auditPortOrNull(): AuditPort | null {
  return hasCompanion() ? companionAuditPort() : null
}

function checkpointPortOrNull(): CheckpointTimelineOptions | null {
  return hasCompanion() ? companionCheckpointPort() : null
}

async function mount(): Promise<void> {
  const stores = getVexelStores()
  const root = document.getElementById('workspace-root')
  if (!root) return

  const sync = createWorkspaceSyncController(
    workspaceSyncPort(),
    'workspace-page:' + crypto.randomUUID()
  )

  await mountWorkspacePanel(root, {
    sync,
    loadFiles: async () => {
      const result = await stores.recents.recentFiles.get()
      return result.ok ? result.value : []
    },
    loadPacks: async () => {
      const result = await stores.deepLinks.packs.get()
      if (!result.ok) return []
      return result.value.map((pack): WorkspacePackRow => ({
        pack: { id: pack.id, name: pack.name, selections: pack.selections },
        sourceCount: pack.selections.length,
      }))
    },
    loadLibrary: async (): Promise<WorkspaceLibrarySummary> => {
      const result = await stores.library.threads.get()
      if (!result.ok) return { state: 'empty', threads: 0, updatedAt: 0 }
      return { state: 'sealed', threads: 0, updatedAt: result.value.updatedAt }
    },
    loadTasks,
    checkpointPort: checkpointPortOrNull(),
    auditPort: auditPortOrNull(),
  })
}

void mount()
