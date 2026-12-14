/**
 * M34 (milestones/M34.md) — the palette effect runner.
 * "Effect handlers inject content via a single `Inserter` service
 *  (attachments vs inline text)."
 *
 * This module is the ONLY place that talks to the bridge, runs the M18
 * outbound gate and localizes toasts; stale answers drop via the epochs.
 */
import { rpc } from '@vexel/protocol'
import { t } from '@lingui/core/macro'
import type { NotifyFn, NotifyHandle } from '../notify.ts'
import { loadRecentFiles, saveRecentFiles, clearRecentFilesStorage } from '../palette-files.ts'
import { cachedSkillIndex, type CachedSkillMeta } from '../skill-cache.ts'
import { buildReviewModel } from '../skill-review.ts'
import { createAttachRunner } from './attach.ts'
import { createReviewRunner } from './review.ts'
import { bumpRecentEntry, orderRecentsByFrecency } from '../palette-files.ts'
import { guardOutboundDocument, type OutboundReport } from './outbound-guard.ts'
import { runKnowledgeAttach } from './knowledge-attach.ts'
import { BT1, BT3 } from '../palette-ui.ts'
import type { FuzzySearchService } from '../fuzzy-search.ts'
import type { PaletteEffect, PaletteMachine } from './machine.ts'
import type {
  ContentSource,
  FilesSource,
  GitDiffSource,
  PackSource,
  RemoteSkillsSource,
  SkillsSource,
} from './providers.ts'
import type { SearchSource } from './search-source.ts'
import { createSearchEffects } from './search-effects.ts'
import { mergeBridgeSkills } from './providers.ts'
import type { Inserter } from './inserter.ts'

export interface PaletteEffectsDeps {
  machine: PaletteMachine
  /** M35: successful attaches surface as composer chips (chips.ts ledger). */
  onAttach?: (chip: { kind: 'file' | 'skill' | 'pack'; label: string; relPath?: string }) => void
  sources: {
    skills: SkillsSource
    remote: RemoteSkillsSource
    files: FilesSource
    content: ContentSource
    gitDiff: GitDiffSource
    pack: PackSource
    search: SearchSource
  }
  inserter: Inserter
  notify: NotifyFn
  /** M36: the fuzzy search service — selections feed the frecency ledger. */
  fuzzy?: FuzzySearchService
}

export type PaletteEffects = ReturnType<typeof createPaletteEffects>

export function createPaletteEffects(deps: PaletteEffectsDeps) {
  const { machine, sources, inserter, notify } = deps
  const dispatch = machine.dispatch.bind(machine)
  const attachRunner = createAttachRunner({ ...deps, content: sources.content })
  const searchEffects = createSearchEffects({ ...deps, search: sources.search })
  const reviewRunner = createReviewRunner({ machine, notify })

  function toastFor(label: Extract<PaletteEffect, { kind: 'insertInline' }>['label']): string {
    return label.key === 'skill-added'
      ? t`Skill "${label.name}" added`
      : t`Reference "${label.relPath}" added`
  }

  function skillNameById(skillId: string): string {
    return machine.getState().skills.find((s) => s.id === skillId)?.name ?? skillId
  }

  function uninstall(skillId: string, dir: string): void {
    dispatch({ type: 'removeStarted', id: skillId })
    void rpc('skills.remove', { id: skillId, dir }).then((rpcRes) => {
      const ok = rpcRes.ok && rpcRes.value?.ok !== false
      dispatch({ type: 'removeSettled', id: skillId, ok })
      if (!ok) {
        const errMsg = rpcRes.ok
          ? rpcRes.value?.error || t`remove error`
          : rpcRes.error.message || t`remove error`
        notify({ title: t`Remove failed: ${errMsg}`, kind: 'error' })
        return
      }
      notify({ title: t`✓ Skill "${skillNameById(skillId)}" removed!`, kind: 'success' })
    })
  }

  function install(repo: string, name: string): void {
    // the verdict; M23: installs are born quarantined, review opens at once.
    const key = repo + '/' + name
    const installing: NotifyHandle = notify({
      title: t`Fetching ${name} (${repo})...`,
      kind: 'progress',
      key: 'skill-install',
    })
    void rpc('skills.install', { repo, name }).then((rpcRes) => {
      const ok = rpcRes.ok && rpcRes.value?.ok !== false
      dispatch({ type: 'installSettled', key, ok })
      if (!ok) {
        const errMsg = rpcRes.ok
          ? rpcRes.value?.error || t`install error`
          : rpcRes.error.message || t`install error`
        installing.fail(t`Install failed: ${errMsg}`)
        return
      }
      installing.complete({ title: t`Skill "${name}" installed` })
      notify({ title: t`Skill "${name}" installed — review it to enable`, kind: 'info' })
      const review = rpcRes.ok ? rpcRes.value?.review : undefined
      reviewRunner.openSkillReview(
        buildReviewModel({
          id: review?.id ?? name,
          name,
          repo: review?.repo ?? repo,
          commit: review?.commit,
          quarantined: review?.quarantined ?? true,
          files: review?.files ?? [],
          mainContent: review?.mainContent ?? '',
          warnings: review?.warnings ?? [],
        })
      )
    })
  }

  function run(effect: PaletteEffect): void {
    switch (effect.kind) {
      case 'loadSkills': {
        const cached = cachedSkillIndex() // M24 stale-while-revalidate paints first
        if (cached && cached.skills.length > 0) {
          dispatch({
            type: 'skillsLoaded',
            skills: mergeBridgeSkills(cached.skills as CachedSkillMeta[]),
          })
        }
        const req = sources.skills.load()
        void req.result.then((res) => {
          if (!sources.skills.isCurrent(res.epoch)) return
          if (res.result.ok) dispatch({ type: 'skillsLoaded', skills: res.result.skills })
          else dispatch({ type: 'skillsErrored', message: res.result.message })
        })
        break
      }
      case 'searchRemote': {
        const req = sources.remote.search(effect.query)
        void req.result.then((res) => {
          if (!sources.remote.isCurrent(res.epoch)) return
          if (res.result.ok) dispatch({ type: 'remoteResults', skills: res.result.skills })
          else dispatch({ type: 'remoteSettled' })
        })
        break
      }
      case 'browseDir': {
        const req = sources.files.browse(effect.dir, effect.query)
        void req.result.then((res) => {
          if (!sources.files.isCurrent(res.epoch)) return
          if (res.result.ok) {
            dispatch({
              type: 'browseLoaded',
              dir: res.result.dir,
              rootLabel: res.result.rootLabel,
              zeroServer: res.result.zeroServer,
              entries: res.result.entries,
            })
          } else {
            dispatch({ type: 'browseErrored', message: res.result.message })
          }
        })
        break
      }
      case 'insertInline': {
        const toast = toastFor(effect.label)
        inserter.insertInline(effect.content, effect.fileName, toast, effect.charsToStrip)
        break
      }
      case 'readSkill': {
        void rpc('skills.get', { id: effect.skillId }).then((rpcRes) => {
          const full = rpcRes.ok ? rpcRes.value?.skill : undefined
          if (!rpcRes.ok || !full) {
            notify({ title: t`Could not load skill content`, kind: 'error' })
            return
          }
          const payload = effect.full ? full.fullContent : full.smartContent
          if (!payload) {
            notify({ title: t`Could not load skill content`, kind: 'error' })
            return
          }
          const toast = t`Skill "${skillNameById(effect.skillId)}" added`
          inserter.insertInline(payload, effect.skillId + '.md', toast, effect.charsToStrip)
        })
        break
      }
      case 'readKnowledge':
        runKnowledgeAttach(effect, { inserter, notify })
        break // M128 — see ./knowledge-attach.ts
      case 'reviewSkill': {
        void rpc('skills.get', { id: effect.skillId }).then((rpcRes) => {
          const full = rpcRes.ok ? rpcRes.value?.skill : undefined
          if (!rpcRes.ok || !full) {
            notify({ title: t`Could not load skill content`, kind: 'error' })
            return
          }
          const skill = machine.getState().skills.find((s) => s.id === effect.skillId)
          reviewRunner.openSkillReview(
            buildReviewModel({
              id: effect.skillId,
              name: full.name ?? effect.skillId,
              repo: full.receipt?.repo ?? skill?.receipt?.repo,
              commit: full.receipt?.commit ?? skill?.receipt?.commit,
              quarantined: true,
              files:
                full.refs?.map((r) => r.relPath) ?? (skill?.refMeta ?? []).map((r) => r.relPath),
              mainContent: full.reviewMainContent ?? '',
              warnings: full.warnings ?? skill?.warnings ?? [],
            })
          )
        })
        break
      }
      case 'readRef': {
        void rpc('skills.ref', { id: effect.skillId, path: effect.refPath }).then((rpcRes) => {
          const ref = rpcRes.ok ? rpcRes.value?.ref : undefined
          if (!rpcRes.ok || !ref) {
            notify({ title: t`Could not load skill content`, kind: 'error' })
            return
          }
          const header = '## Reference (' + effect.skillName + ') : ' + ref.relPath + '\n\n'
          const toast = t`Reference "${ref.relPath}" added`
          inserter.insertInline(
            header + ref.content,
            ref.relPath.split('/').join('-'),
            toast,
            effect.charsToStrip
          )
        })
        break
      }
      case 'installSkill':
        install(effect.repo, effect.name)
        break
      case 'removeSkill':
        uninstall(effect.id, effect.dir)
        break
      case 'readFile': {
        // M18 gate runs before any attach (outbound-guard.ts).
        const req = sources.content.read(effect.entry.relPath)
        void req.result.then(async (res) => {
          if (!sources.content.isCurrent(res.epoch)) return
          const read = res.result
          if (!read.ok) {
            notify({ title: t`Unable to read ${effect.entry.relPath}`, kind: 'error' })
            return
          }
          const guarded = await guardOutboundDocument(notify, effect.entry.relPath, read.content, {
            fromBridge: read.fromBridge,
            report: read.report,
          })
          if (guarded === null) return
          const wrapped =
            '### File: ' +
            BT1 +
            effect.entry.relPath +
            BT1 +
            '\n\n' +
            BT3 +
            '\n' +
            guarded +
            '\n' +
            BT3
          inserter.attach(wrapped, effect.entry.name + '.txt', effect.charsToStrip)
        })
        break
      }
      case 'packFolder': {
        const dirName = effect.entry.name
        const packing: NotifyHandle = notify({
          title: t`Packing ${dirName}/...`,
          kind: 'progress',
          key: 'pack',
        })
        const req = sources.pack.pack(effect.entry.relPath)
        void req.result.then((res) => {
          if (!sources.pack.isCurrent(res.epoch)) return
          if (!res.result.ok) {
            packing.fail(res.result.message || t`Unable to pack folder`)
            return
          }
          const data = res.result
          packing.complete({
            title:
              t`Packed` +
              ' ' +
              data.folderName +
              ' (' +
              String(data.fileCount) +
              ' files, ~' +
              String(data.tokensEst) +
              ' tok)',
          })
          inserter.attach(
            data.content,
            data.folderName +
              '-pack.md (' +
              String(data.fileCount) +
              ' files, ~' +
              String(data.tokensEst) +
              ' tok)',
            effect.charsToStrip
          )
        })
        break
      }
      case 'packGitDiff': {
        const packing: NotifyHandle = notify({
          title: t`Packing Git diff...`,
          kind: 'progress',
          key: 'git-diff',
        })
        const req = sources.gitDiff.diff(effect.dir)
        void req.result.then(async (res) => {
          if (!sources.gitDiff.isCurrent(res.epoch)) return
          if (!res.result.ok) {
            packing.fail(t`No git repository found here`)
            return
          }
          packing.complete({
            title: t`Packed Git diff (~` + String(res.result.tokensEst) + ' tok)',
          })
          const guarded = await guardOutboundDocument(
            notify,
            'git diff' + (effect.dir ? ' (' + effect.dir + ')' : ''),
            res.result.content,
            { fromBridge: true, report: (res.result.secrets as OutboundReport) ?? null }
          )
          if (guarded === null) return
          inserter.attach(
            guarded,
            'git-diff.md (~' + String(res.result.tokensEst) + ' tok)',
            effect.charsToStrip
          )
        })
        break
      }
      case 'recordRecent': {
        // M35 frecency: hits/lastUsed counters + frecency-ordered save.
        const now = Date.now()
        const { entries } = bumpRecentEntry(loadRecentFiles(), effect.entry.relPath, now)
        saveRecentFiles(orderRecentsByFrecency(entries, now))
        // M36: the same selection feeds the fuzzy engine's ledger, so the
        // next query ranks this path up (exponential decay, worker-side).
        deps.fuzzy?.recordUse(effect.entry.relPath)
        break
      }
      case 'clearRecents':
        clearRecentFilesStorage()
        break
      case 'closePanel':
        break // the view animates the panel out from state
      case 'requestFolderPick':
        void pickFolderAndReload()
        break
      case 'previewFile':
        attachRunner.previewFile(effect.relPath)
        break
      case 'attachFiles':
        void attachRunner.attachFiles(effect.entries, effect.pack, effect.charsToStrip)
        break
      case 'requestBridgePairing':
        void import('../onboarding.ts').then((m) => m.openOnboardingModal(notify))
        break
      case 'searchCode':
        searchEffects.searchCode(effect.mode, effect.term, effect.dir)
        break
      case 'attachMatches':
        void searchEffects.attachMatches(
          effect.matches,
          effect.query,
          effect.truncated,
          effect.charsToStrip
        )
        break
    }
  }

  async function pickFolderAndReload(): Promise<void> {
    const { pickLocalFolder } = await import('../local-fs')
    const h = await pickLocalFolder()
    if (!h) return
    dispatch({ type: 'recentsChanged', recents: [] })
    clearRecentFilesStorage()
    notify({ title: t`Connected folder: ${h.name}`, kind: 'success' })
    run({ kind: 'browseDir', dir: '', query: '' })
  }

  return {
    run,
    uninstall,
    install,
    openSkillReview: reviewRunner.openSkillReview,
    guardOutboundDocument,
  }
}
