/**
 * M34 (milestones/M34.md) — the palette's async sources with cancellation.
 *
 * "Providers: skills, files (bridge), files (FS host), remote skills,
 *  git diff, pack folder."
 *
 * Every source is an epoch-tagged provider: each call increments the epoch
 * and the answer carries the epoch it belongs to, so a slow stale answer
 * (bridge retry, debounce race) can never repaint newer state — the
 * cancellation seam the closure faked with detached `then()` chains. The
 * stale-while-revalidate skill path (M24 cache) rides `skills.list` here.
 */
import { rpc } from '@vexel/protocol'
import { BUILTIN_SKILLS } from '../builtin-skills.ts'
import { saveSkillIndexCache, type CachedSkillMeta } from '../skill-cache.ts'
import { browseLocalFs, packLocalFsFolder, readLocalFsFile } from '../local-fs.ts'
import { hitToBrowseEntry, type FuzzySearchService } from '../fuzzy-search.ts'
import { fetchSnippetRows } from './snippets-source.ts'
import { fetchKnowledgeRows } from './knowledge-source.ts'
import type { BrowseEntry, RemoteSkill, SkillItem } from '../palette-ui.ts'

/** Merge bridge metadata over the builtins — parity with the closure's M24 merge. */
export function mergeBridgeSkills(list: CachedSkillMeta[]): SkillItem[] {
  return [
    ...BUILTIN_SKILLS,
    ...list.map((meta) => ({
      id: meta.id,
      name: meta.name,
      description: meta.description,
      smartLength: meta.smartLength,
      fullLength: meta.fullLength,
      refCount: meta.refCount,
      refMeta: meta.refMeta,
      quarantined: meta.quarantined,
      warnings: meta.warnings,
      receipt: meta.receipt,
      sourceRepo: meta.sourceRepo,
      installs: meta.installs,
    })),
  ]
}

export interface EpochResult<T> {
  epoch: number
  result: T
}

/** What a provider call returns synchronously: the answer arrives on `result`. */
export type PendingResult<T> = {
  epoch: number
  result: Promise<EpochResult<T>>
}

export type SkillsLoadResult = { ok: true; skills: SkillItem[] } | { ok: false; message: string }

export interface SkillsSource {
  load(): PendingResult<SkillsLoadResult>
  isCurrent(epoch: number): boolean
}

export function createSkillsSource(): SkillsSource {
  let epoch = 0
  return {
    load() {
      const mine = ++epoch
      // M127: the /snippet rows ride the same list (see ./snippets-source.ts).
      // M128: the knowledge rows ride it too (see ./knowledge-source.ts) —
      // their rpc refuses independently and degrades to zero rows.
      return {
        epoch: mine,
        result: Promise.all([
          rpc('skills.list', {}),
          fetchSnippetRows(),
          fetchKnowledgeRows(),
        ]).then(([skillsRes, snippetRows, knowledgeRows]) => {
          if (!skillsRes.ok) {
            return {
              epoch: mine,
              result: { ok: false, message: skillsRes.error.message } as SkillsLoadResult,
            }
          }
          const list = (skillsRes.value?.skills as CachedSkillMeta[] | undefined) || []
          saveSkillIndexCache(list)
          return {
            epoch: mine,
            result: {
              ok: true,
              skills: [...mergeBridgeSkills(list), ...snippetRows, ...knowledgeRows],
            },
          }
        }),
      }
    },
    isCurrent: (e) => e === epoch,
  }
}

export type RemoteSearchResult = { ok: boolean; skills: RemoteSkill[] }

export interface RemoteSkillsSource {
  search(query: string): PendingResult<RemoteSearchResult>
  isCurrent(epoch: number): boolean
}

export function createRemoteSkillsSource(): RemoteSkillsSource {
  let epoch = 0
  return {
    search(query: string) {
      const mine = ++epoch
      return {
        epoch: mine,
        result: rpc('skills.search', { query }).then((res) => {
          const skills =
            res.ok && Array.isArray(res.value?.skills) ? (res.value.skills as RemoteSkill[]) : []
          return { epoch: mine, result: { ok: res.ok, skills } }
        }),
      }
    },
    isCurrent: (e) => e === epoch,
  }
}

export type BrowseResult =
  | { ok: true; dir: string; rootLabel: string; zeroServer: boolean; entries: BrowseEntry[] }
  | { ok: false; message: string; needsPicker: boolean }

export interface FilesSource {
  browse(dir: string, query: string): PendingResult<BrowseResult>
  isCurrent(epoch: number): boolean
}

export function createFilesSource(): FilesSource {
  let epoch = 0
  return {
    browse(dir: string, query: string) {
      const mine = ++epoch
      return {
        epoch: mine,
        result: rpc('fs.browse', { dir, query }).then(async (res) => {
          if (!res.ok) {
            // Zero-server fallback: the FS-Access seam answers without a bridge.
            const local = await browseLocalFs(dir, query, false)
            if (!local.ok) {
              return {
                epoch: mine,
                result: {
                  ok: false,
                  message: 'no-folder',
                  needsPicker: local.needsPicker === true,
                } as BrowseResult,
              }
            }
            return {
              epoch: mine,
              result: {
                ok: true,
                dir: local.dir || '',
                rootLabel: local.rootLabel || '',
                zeroServer: true,
                entries: local.entries || [],
              } as BrowseResult,
            }
          }
          return {
            epoch: mine,
            result: {
              ok: true,
              dir: res.value?.dir || '',
              rootLabel: res.value?.rootLabel || '~',
              zeroServer: false,
              entries: res.value?.entries || [],
            } as BrowseResult,
          }
        }),
      }
    },
    isCurrent: (e) => e === epoch,
  }
}

/**
 * M36 (milestones/M36.md): rank file queries through the fuzzy worker when
 * the index is warm, falling back to the authoritative walk when the index
 * is cold or too thin. Index-backed answers carry highlight ranges; every
 * authoritative answer feeds the index (incremental updates) and records
 * the workspace label so index-backed answers keep a coherent header.
 */
export function createFuzzyFilesSource(
  inner: FilesSource,
  service: FuzzySearchService,
  opts: { minResults?: number } = {}
): FilesSource {
  const minResults = opts.minResults ?? 8
  let epoch = 0
  return {
    browse(dir: string, query: string): PendingResult<BrowseResult> {
      const mine = ++epoch
      if (query && service.ready()) {
        const req = service.search(query)
        return {
          epoch: mine,
          result: req.result.then(async (hits) => {
            if (hits.length >= minResults) {
              return {
                epoch: mine,
                result: {
                  ok: true,
                  dir,
                  rootLabel: service.rootLabel(),
                  zeroServer: false,
                  entries: hits.map(hitToBrowseEntry),
                } as BrowseResult,
              }
            }
            // Cold/thin index: the authoritative walk answers and feeds us.
            const upstream = await inner.browse(dir, query).result
            if (upstream.result.ok) {
              service.seed(upstream.result.entries)
              service.noteRootLabel(upstream.result.rootLabel)
            }
            return { epoch: mine, result: upstream.result }
          }),
        }
      }
      const upstream = inner.browse(dir, query)
      return {
        epoch: mine,
        result: upstream.result.then((res) => {
          if (res.result.ok) {
            service.seed(res.result.entries)
            service.noteRootLabel(res.result.rootLabel)
          }
          return { epoch: mine, result: res.result }
        }),
      }
    },
    isCurrent: (e) => e === epoch,
  }
}

export type ContentReadResult =
  | {
      ok: true
      content: string
      fromBridge: boolean
      /** M18: the bridge's masked secret-scan report (absent when clean). */
      report: {
        findings?: ReadonlyArray<{
          ruleId: string
          line: number
          col: number
          preview: string
          length: number
        }>
      } | null
    }
  | { ok: false; message: string }

export interface ContentSource {
  read(relPath: string): PendingResult<ContentReadResult>
  isCurrent(epoch: number): boolean
}

export function createContentSource(): ContentSource {
  let epoch = 0
  return {
    read(relPath: string) {
      const mine = ++epoch
      return {
        epoch: mine,
        result: (async () => {
          const res = await rpc('fs.read', { relPath })
          if (res.ok && res.value) {
            return {
              epoch: mine,
              result: {
                ok: true,
                content: res.value.content,
                fromBridge: true,
                report: res.value.secrets ?? null,
              } as ContentReadResult,
            }
          }
          const local = await readLocalFsFile(relPath)
          if (local.ok && typeof local.content === 'string') {
            return {
              epoch: mine,
              result: {
                ok: true,
                content: local.content,
                fromBridge: false,
                report: null,
              } as ContentReadResult,
            }
          }
          return {
            epoch: mine,
            result: { ok: false, message: local.code ?? 'unreadable' } as ContentReadResult,
          }
        })(),
      }
    },
    isCurrent: (e) => e === epoch,
  }
}

export type GitDiffResult =
  | { ok: true; content: string; tokensEst: number; secrets: unknown | null }
  | { ok: false; message: string }

export interface GitDiffSource {
  diff(dir: string): PendingResult<GitDiffResult>
  isCurrent(epoch: number): boolean
}

export function createGitDiffSource(): GitDiffSource {
  let epoch = 0
  return {
    diff(dir: string) {
      const mine = ++epoch
      return {
        epoch: mine,
        result: rpc('git.diff', { dir }).then((res) => {
          if (!res.ok || !res.value?.ok) {
            return {
              epoch: mine,
              result: { ok: false, message: res.ok ? '' : res.error.message } as GitDiffResult,
            }
          }
          return {
            epoch: mine,
            result: {
              ok: true,
              content: res.value.content ?? '',
              tokensEst: res.value.tokensEst ?? 0,
              secrets: res.value.secrets ?? null,
            } as GitDiffResult,
          }
        }),
      }
    },
    isCurrent: (e) => e === epoch,
  }
}

export type PackResult =
  | {
      ok: true
      folderName: string
      fileCount: number
      tokensEst: number
      content: string
    }
  | { ok: false; message: string }

export interface PackSource {
  pack(relPath: string): PendingResult<PackResult>
  isCurrent(epoch: number): boolean
}

export function createPackSource(): PackSource {
  let epoch = 0
  return {
    pack(relPath: string) {
      const mine = ++epoch
      return {
        epoch: mine,
        result: (async () => {
          const res = await rpc('fs.pack', { relPath })
          if (res.ok && res.value?.ok) {
            return {
              epoch: mine,
              result: {
                ok: true,
                folderName: res.value.folderName ?? relPath,
                fileCount: res.value.fileCount ?? 0,
                tokensEst: res.value.tokensEst ?? 0,
                content: res.value.content ?? '',
              } as PackResult,
            }
          }
          const local = await packLocalFsFolder(relPath)
          if (!local.ok) {
            return {
              epoch: mine,
              result: {
                ok: false,
                message: localPackMessage(local, res),
              } as PackResult,
            }
          }
          return { epoch: mine, result: local as PackResult }
        })(),
      }
    },
    isCurrent: (e) => e === epoch,
  }
}

function localPackMessage(
  local: { error?: string },
  res: { ok: boolean; error?: { message?: string } }
): string {
  return local.error || (res.ok ? undefined : res.error?.message) || 'pack failed'
}
