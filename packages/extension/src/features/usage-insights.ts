/**
 * usage-insights — the M126 local usage insights surface.
 *
 *   M126 (milestones/M126.md): "Provide a local-only dashboard of feature
 *    usage and suggest improvements (unused skills, large attachments,
 *    repeated manual steps)."
 *
 * The engine lives in @vexel/core (the day-bucketed counters, the
 * 90-day retention sweep, the wipes, the three insight card kinds, the
 * versioned self-export). This module is the extension half:
 *
 * - The counters store (`vexel:usage-insights:v1`) holds the at-rest
 *   document; the core `isUsageCounters` validator guards the boundary.
 * - Recording rides the REAL seams: the palette's apply action
 *   (`apply.run`), the export panel (`export.run`) and this dashboard's
 *   own opens (`insights.open`). Recording is OPT-IN — the
 *   `features.usageInsights` flag (default OFF, the plan's
 *   "Opt-in toggle." and its surveillance-risk mitigation) gates every
 *   write, and a failed write never breaks the action that fed it.
 * - The dashboard renders the derived cards with the evidence lines and
 *   routes every action to an existing surface: a repeated manual step
 *   opens the skill editor (record it once, run it many times), an
 *   unused skill opens the skill editor's management view, a large
 *   attachment opens the M41 manager. "Insights actionable." — every
 *   card carries an action and the panel routes it.
 * - "Counters can be wiped." — one button wipes everything (the core
 *   full wipe), with a confirmation.
 * - "Export own stats." — the versioned self-export lands on the
 *   clipboard as JSON (the same degrade path the carry-over panel uses;
 *   a failed clipboard answers a warning, never a throw).
 *
 * Privacy posture: the counters are vocabulary-only (`feature.action`
 * pairs + counts + local day buckets — never prompts, answers, paths or
 * content); the engine is pure string/number work with no I/O seam at
 * all (the core egress tests pin this); the store lives in
 * chrome.storage.local (extension origin) and is inventoried in
 * docs/privacy/inventory.yml.
 *
 * Trigger discipline: the M60 rail header's Insights button dispatches
 * `vexel-usage-insights-open` and this feature listens; the M6 kill
 * switch `features.usageInsights` (default OFF) is read live at every
 * open and every record.
 */
import { t } from '@lingui/core/macro'
import { defineVxElement, saveFocus, announce, VxButtonElement } from '@vexel/ui'
import {
  USAGE_INSIGHTS_VERSION,
  deriveUsageInsights,
  exportUsageStats,
  isUsageCounters,
  newUsageCounters,
  recordUsage,
  totalUses,
  wipeUsageCounters,
  type AttachmentUsageRow,
  type SkillUsageRow,
  type UsageCountersV1,
  type UsageInsightCard,
} from '@vexel/core'
import type { SiteAdapter, AdapterAttachment } from '../adapters/types'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify'
import { getVexelStores } from '../storage/namespaces'
import { cachedSkillIndex } from './skill-cache'
import { openAttachmentPanel } from './attachment-panel'

// Register the primitives this module creates by tag name
// (@vexel/ui is sideEffects:false).
defineVxElement('vx-button', VxButtonElement)

/** The document event that opens the panel (the rail header button). */
export const USAGE_OPEN_EVENT = 'vexel-usage-insights-open'

/** The action keys this milestone records (the vocabulary the plan feeds). */
export const USAGE_KEY_APPLY = 'apply.run'
export const USAGE_KEY_EXPORT = 'export.run'
export const USAGE_KEY_INSIGHTS = 'insights.open'

/** The counters port (the persistence seam — tests inject a double). */
export interface UsageCountersPort {
  load(): Promise<UsageCountersV1>
  save(next: UsageCountersV1): Promise<void>
}

/** The store-backed port (production). */
export function storeBackedCountersPort(): UsageCountersPort {
  const store = getVexelStores().usageInsights.counters
  return {
    load: async () => {
      const result = await store.get()
      return result.ok ? result.value : newUsageCounters()
    },
    save: async (next) => {
      await store.set(next)
    },
  }
}

/** Map the adapter's pending attachments into the engine's row shape. */
export function attachmentUsageRows(
  adapter: SiteAdapter | undefined,
  collect?: (() => readonly AdapterAttachment[]) | undefined
): AttachmentUsageRow[] {
  const rows: AttachmentUsageRow[] = []
  const seen = new Set<string>()
  const source = collect ?? (() => adapter?.attachments?.() ?? [])
  for (const att of source()) {
    const name = att.file?.name ?? att.name
    const bytes = att.file?.size ?? 0
    if (!name || seen.has(name)) continue
    seen.add(name)
    rows.push({ name, bytes })
  }
  return rows
}

/**
 * Merge the cached skill index (names) with the M91 suggester's usage
 * ledger (counts + lastUsedAt per skill id) into the engine's row shape.
 * A skill with no usage entry answers `lastUsedAt: null` — freshness is
 * never invented.
 */
export function skillUsageRows(
  skills: readonly { id: string; name: string }[],
  usage: readonly { skillId: string; lastUsedAt: number }[]
): SkillUsageRow[] {
  const lastUsed = new Map<string, number>()
  for (const entry of usage) {
    const existing = lastUsed.get(entry.skillId)
    if (existing === undefined || entry.lastUsedAt > existing) {
      lastUsed.set(entry.skillId, entry.lastUsedAt)
    }
  }
  return skills.map((skill) => ({ name: skill.name, lastUsedAt: lastUsed.get(skill.id) ?? null }))
}

/**
 * Record one action use (OPT-IN: the `features.usageInsights` flag gates
 * the write — "Opt-in toggle."). Fail-silent by contract: a counter
 * write that fails must never break the apply/export action that fed
 * it — the counters are a nice-to-have, the user action is the point.
 */
export async function recordActionUsage(
  actionKey: string,
  ports: { counters?: UsageCountersPort; enabled?: () => boolean; now?: () => number } = {}
): Promise<void> {
  const enabled = ports.enabled ?? (() => true)
  if (!enabled()) return
  const counters = ports.counters ?? storeBackedCountersPort()
  const now = ports.now ?? (() => Date.now())
  try {
    const current = await counters.load()
    const valid: UsageCountersV1 = isUsageCounters(current) ? current : newUsageCounters()
    await counters.save(recordUsage(valid, actionKey, now()))
  } catch {
    // The dashboard loses one tick; the user's action is unaffected.
  }
}

const CARD_CSS = `
:host { all: initial; }
.card { position: fixed; top: 14vh; right: 18px; width: min(420px, 92vw); max-height: 74vh;
  overflow-y: auto; background: #fff; color: #202124; border: 1px solid #dadce0; border-radius: 12px;
  padding: 14px 16px; font: 13px/1.45 system-ui, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.22); z-index: 2147483646; }
h2 { font-size: 15px; margin: 0 0 4px; }
.note { color: #5f6368; font-size: 11.5px; margin-bottom: 10px; }
.kind { font-weight: 600; margin-top: 10px; }
.carditem { border-top: 1px solid #ececec; padding: 8px 0; }
.carditem:first-of-type { border-top: 0; }
.ev { color: #5f6368; font-size: 11.5px; white-space: pre-wrap; }
.btns { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
.act { color: #1a73e8; cursor: pointer; text-decoration: none; font-size: 12.5px; display: inline-block; margin-top: 4px; }
.empty { color: #5f6368; margin-top: 8px; }
.foot { display: flex; gap: 8px; margin-top: 12px; border-top: 1px solid #ececec; padding-top: 10px; }
`

/** One card's action routing (the plan's "Insights actionable."). */
function actionLabel(card: UsageInsightCard): string {
  if (card.action === 'record-skill') return t`Record it as a skill`
  if (card.action === 'skill-manager') return t`Manage skills`
  return t`Review attachments`
}

export interface UsageInsightsHandle {
  close: () => void
}

let openPanelHandle: UsageInsightsHandle | null = null

export function closeUsageInsightsPanel(): void {
  openPanelHandle?.close()
}

export interface UsageInsightsPanelDeps {
  adapter?: SiteAdapter
  notify: NotifyFn
  counters?: UsageCountersPort
  skills?: readonly { id: string; name: string }[]
  skillUsage?: readonly { skillId: string; lastUsedAt: number }[]
  attachments?: () => readonly AdapterAttachment[]
  /** The M41 manager opener (the attachment action's seam, as budget-panel). */
  openAttachments?: () => void
  clipboard?: { writeText(text: string): Promise<void> }
  now?: () => number
}

/**
 * Render the dashboard card (singleton — a second open replaces the
 * first): the derived cards with their evidence and action, the wipe
 * button and the export button.
 */
export function openUsageInsightsPanel(deps: UsageInsightsPanelDeps): UsageInsightsHandle {
  closeUsageInsightsPanel()
  const restore = saveFocus(document)
  const counters = deps.counters ?? storeBackedCountersPort()
  const clipboard = deps.clipboard ?? navigator.clipboard
  const now = deps.now ?? (() => Date.now())

  const host = document.createElement('vexel-usage-insights')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Usage insights`)
  const head = document.createElement('h2')
  head.textContent = t`Usage insights`
  const note = document.createElement('div')
  note.className = 'note'
  note.textContent = t`Local-only usage of Vexel features on this device — nothing leaves it.`
  card.append(head)
  card.append(note)

  const listHost = document.createElement('div')
  card.append(listHost)
  const foot = document.createElement('div')
  foot.className = 'foot'
  const btnRow = document.createElement('div')
  btnRow.className = 'btns'

  const renderCards = (cards: readonly UsageInsightCard[]): void => {
    listHost.textContent = ''
    if (cards.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`No insights yet — the cards appear as you use Vexel's features.`
      listHost.append(empty)
      return
    }
    const kindLabels: Record<string, string> = {
      'repeated-step': t`Repeated step`,
      'unused-skill': t`Unused skill`,
      'large-attachment': t`Large attachment`,
    }
    for (const insight of cards) {
      const item = document.createElement('div')
      item.className = 'carditem'
      const kind = document.createElement('div')
      kind.className = 'kind'
      kind.textContent = kindLabels[insight.kind] ?? insight.kind
      const ev = document.createElement('div')
      ev.className = 'ev'
      ev.textContent = insight.evidence.join('\n')
      const act = document.createElement('a')
      act.className = 'act'
      act.href = '#'
      act.setAttribute('role', 'button')
      act.setAttribute('aria-label', actionLabel(insight))
      act.textContent = actionLabel(insight)
      act.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (insight.action === 'record-skill' || insight.action === 'skill-manager') {
          document.dispatchEvent(new CustomEvent('vexel-skill-editor-open'))
          close()
        } else if (insight.action === 'attachment-manager') {
          if (deps.openAttachments === undefined) {
            deps.notify({
              kind: 'info',
              title: t`No composer found — nothing is attached.`,
            })
            return
          }
          deps.openAttachments()
          close()
        }
      })
      item.append(kind)
      item.append(ev)
      item.append(act)
      listHost.append(item)
    }
  }

  const refresh = (): void => {
    void (async () => {
      let loaded: UsageCountersV1 = newUsageCounters()
      try {
        const current = await counters.load()
        loaded = isUsageCounters(current) ? current : loaded
      } catch {
        // Degrade to the empty document — the dashboard still opens.
      }
      const skills = deps.skills ?? cachedSkillIndex()?.skills ?? []
      const usage = deps.skillUsage ?? []
      const attachments = attachmentUsageRows(deps.adapter, deps.attachments)
      const derived = deriveUsageInsights(
        loaded,
        { skills: skillUsageRows(skills, usage), attachments },
        now()
      )
      renderCards(derived.cards)
    })()
  }

  const wipeBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  wipeBtn.setAttribute('variant', 'secondary')
  wipeBtn.setAttribute('size', 'sm')
  wipeBtn.textContent = t`Reset all counters`
  wipeBtn.setAttribute('aria-label', t`Wipe all usage counters on this device`)
  wipeBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    void (async () => {
      try {
        const loaded = await counters.load()
        await counters.save(
          wipeUsageCounters(isUsageCounters(loaded) ? loaded : newUsageCounters())
        )
        deps.notify({ kind: 'success', title: t`Counters wiped.` })
        refresh()
      } catch {
        deps.notify({ kind: 'warning', title: t`Could not wipe the counters.` })
      }
    })()
  })

  const exportBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  exportBtn.setAttribute('variant', 'secondary')
  exportBtn.setAttribute('size', 'sm')
  exportBtn.textContent = t`Export stats`
  exportBtn.setAttribute('aria-label', t`Copy your usage stats as JSON to the clipboard`)
  exportBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    void (async () => {
      let loaded: UsageCountersV1 = newUsageCounters()
      try {
        const current = await counters.load()
        loaded = isUsageCounters(current) ? current : loaded
      } catch {
        // Export what is in memory.
      }
      const skills = deps.skills ?? cachedSkillIndex()?.skills ?? []
      const derived = deriveUsageInsights(
        loaded,
        { skills: skillUsageRows(skills, deps.skillUsage ?? []), attachments: [] },
        now()
      )
      const doc = exportUsageStats(loaded, derived.cards, now())
      void clipboard
        .writeText(JSON.stringify(doc, null, 2))
        .then(() => {
          deps.notify({ kind: 'success', title: t`Stats copied to the clipboard as JSON.` })
        })
        .catch(() => {
          deps.notify({ kind: 'warning', title: t`Clipboard unavailable.` })
        })
    })()
  })

  const cancelBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  cancelBtn.setAttribute('variant', 'primary')
  cancelBtn.setAttribute('size', 'sm')
  cancelBtn.textContent = t`Close`
  cancelBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    close()
  })

  btnRow.append(wipeBtn)
  btnRow.append(exportBtn)
  btnRow.append(cancelBtn)
  foot.append(btnRow)
  card.append(foot)

  shadow.append(style)
  shadow.append(card)
  document.body.append(host)
  announce(t`Usage insights panel opened`)

  const close = (): void => {
    if (openPanelHandle !== null) {
      host.remove()
      restore()
    }
    openPanelHandle = null
  }
  host.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  })
  const handle: UsageInsightsHandle = { close }
  openPanelHandle = handle
  refresh()
  return handle
}

/**
 * Register the M126 surface: the open event (the rail header's Insights
 * button dispatches it) plus this open's own counter. The kill switch is
 * read live at every open — a disabled feature answers the event with
 * nothing and records nothing.
 */
export function initUsageInsights(
  ctx: FeatureContext,
  ports: {
    counters?: UsageCountersPort
    enabled?: () => boolean
    attachments?: () => readonly AdapterAttachment[]
    now?: () => number
  } = {}
): () => void {
  const enabled = ports.enabled ?? (() => ctx.settings.snapshot().features.usageInsights === true)
  const counters = ports.counters ?? storeBackedCountersPort()
  const onOpen = (): void => {
    if (!enabled()) return
    void recordActionUsage(USAGE_KEY_INSIGHTS, { counters, enabled, now: ports.now })
    void (async () => {
      // The M91 suggester's usage ledger (skill ids + lastUsedAt) feeds
      // the unused-skill cards; a failed read degrades to no rows.
      let skillUsage: { skillId: string; lastUsedAt: number }[] = []
      try {
        const suggest = await getVexelStores().skills.suggestState.get()
        if (suggest.ok && Array.isArray(suggest.value.usage)) skillUsage = suggest.value.usage
      } catch {
        skillUsage = []
      }
      openUsageInsightsPanel({
        adapter: ctx.adapter,
        notify: ctx.ui.notify,
        counters,
        skills: cachedSkillIndex()?.skills ?? [],
        skillUsage,
        attachments: ports.attachments,
        openAttachments: () => {
          // The M41 manager owns the ledger and the removal/undo path —
          // the same deps the budget panel's trim action assembles.
          const composer = ctx.adapter?.composer().value
          if (!composer) {
            ctx.ui.notify({ kind: 'info', title: t`No composer found — nothing is attached.` })
            return
          }
          const snapshot = ctx.settings.snapshot()
          openAttachmentPanel({
            composer,
            adapter: ctx.adapter,
            notify: ctx.ui.notify,
            tokenBudget: snapshot.context.tokenBudget,
            scanMode: snapshot.secrets.scanMode,
            warnRatio: snapshot.context.warnPercent / 100,
            calibrationFactor: snapshot.context.calibrationPercent / 100,
          })
        },
        now: ports.now,
      })
    })()
  }
  document.addEventListener(USAGE_OPEN_EVENT, onOpen)
  return () => {
    document.removeEventListener(USAGE_OPEN_EVENT, onOpen)
    closeUsageInsightsPanel()
  }
}

// The version export keeps the schema vocabulary visible from the surface.
export { USAGE_INSIGHTS_VERSION as USAGE_INSIGHTS_SCHEMA, totalUses }
