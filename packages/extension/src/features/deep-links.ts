/**
 * deep-links — the M147 `web+vexel://` import surface (the DOM half).
 *
 *   M147 (milestones/M147.md): "Support `web+vexel://` deep links to
 *   import skills, packs and workflows with a review dialog." / "Review
 *   dialog showing exactly what will be installed." / "Link generator in
 *   UI." / "Abuse protections (no auto-install)."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Links never install without review." — the review card renders the
 *     exact rows (core `deepLinkReviewRows`) and the Install action calls
 *     `confirmDeepLinkInstall` with the reviewed fingerprint; a mismatched
 *     fingerprint (stale plan, swapped link) never routes an install.
 *   - "Malformed links rejected." — the card refuses a refused link with
 *     the named reason and offers no install path at all.
 *   - "Generated links round-trip." — the generator builds through the
 *     core `buildDeepLink` (validated before encoding) and hands the
 *     exact text to the clipboard seam.
 *
 * Surfaces:
 * - `deep-link.html` (the Firefox `protocol_handlers` landing page from
 *   the derived manifest, ADR 0110) mounts the card for `?link=<url>`.
 * - Install routes ride EXISTING trust paths: a skill import is the M89
 *   editor's `skills.save` rpc (the same `planSkillSave` gate — full
 *   content was reviewed in the dialog first); packs and workflows land
 *   in the M147 storage namespaces (`deepLinks.packs` / `deepLinks.workflows`,
 *   re-validated on every read), and the M95 runner panel lists the
 *   imported workflows beside the built-ins.
 *
 * Pure orchestration only where it matters: the core module owns the
 * parse/plan/confirm decisions; this module is the DOM + ports shell.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { rpc } from '@vexel/protocol'
import {
  buildDeepLink,
  confirmDeepLinkInstall,
  deepLinkReviewRows,
  parseDeepLink,
  planDeepLinkReview,
  type ContextPackV1,
  type ParsedDeepLink,
  type WorkflowV1,
} from '@vexel/core'
import { getVexelStores, type ImportedWorkflowV1 } from '../storage/namespaces'
import { announce, saveFocus } from '@vexel/ui'
import { UI_FONT_SANS, UI_RADII } from './ui-tokens'
import type { NotifyFn } from './notify-queue'

// ---------------------------------------------------------------------------
// The install ports — the seams tests inject
// ---------------------------------------------------------------------------

/** What an install action can answer (the ports the card routes into). */
export interface DeepLinkInstallPorts {
  /** The M89 editor save rpc (skill-install route). */
  saveSkill(raw: string): Promise<{ ok: boolean; error?: string }>
  /** The deepLinks.packs namespace append (pack-import route). */
  persistPack(pack: ContextPackV1): Promise<{ ok: boolean; error?: string }>
  /** The deepLinks.workflows namespace append (workflow-import route). */
  persistWorkflow(workflow: WorkflowV1): Promise<{ ok: boolean; error?: string }>
}

/** The production ports: the existing rpc + the versioned storage facade. */
export function createDeepLinkInstallPorts(): DeepLinkInstallPorts {
  return {
    saveSkill: async (raw) => {
      const res = await rpc('skills.save', { raw, force: false })
      if (!res.ok) return { ok: false, error: res.error.message }
      const value = res.value as { ok?: boolean; error?: string } | undefined
      if (value?.ok === false) return { ok: false, error: value.error }
      return { ok: true }
    },
    persistPack: async (pack) => {
      const res = await getVexelStores().deepLinks.packs.update((current) => [
        ...current.filter((entry) => entry.id !== pack.id),
        pack,
      ])
      return res.ok ? { ok: true } : { ok: false, error: res.code }
    },
    persistWorkflow: async (workflow) => {
      const entry: ImportedWorkflowV1 = {
        id: workflow.id,
        name: workflow.name,
        source: JSON.stringify(workflow),
        importedAt: new Date().toISOString(),
      }
      const res = await getVexelStores().deepLinks.workflows.update((current) => [
        ...current.filter((row) => row.id !== workflow.id),
        entry,
      ])
      return res.ok ? { ok: true } : { ok: false, error: res.code }
    },
  }
}

/** List the imported workflows (the M95 runner panel's "Imported" rows). */
export async function listImportedWorkflows(): Promise<ImportedWorkflowV1[]> {
  const res = await getVexelStores().deepLinks.workflows.get()
  return res.ok ? res.value : []
}

// ---------------------------------------------------------------------------
// The review card — "Review dialog showing exactly what will be installed."
// ---------------------------------------------------------------------------

const CARD_CSS = `
:host { all: initial; }
.card {
  position: fixed; top: 60px; right: 16px; z-index: 2147483645;
  width: min(470px, calc(100vw - 32px)); max-height: min(74vh, 600px);
  display: flex; flex-direction: column; overflow: auto;
  background: var(--vx-surface, #fff); color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0); border-radius: ${UI_RADII.card};
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: ${UI_FONT_SANS}; font-size: 12.5px;
}
.head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px 6px; font-weight: 600; }
.close { appearance: none; border: none; background: transparent; color: var(--vx-on-surface-muted, #5f6368); font-size: 15px; cursor: pointer; padding: 2px 6px; border-radius: 999px; }
.close:hover, .close:focus-visible { background: var(--vx-surface-hover, #f1f3f4); }
.close:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.refuse { margin: 0 12px 10px; padding: 8px 10px; border: 1px solid #f6c4c4; background: #fdeceb; border-radius: 10px; color: #8c2f24; font-size: 11.5px; }
.rows { margin: 0 12px 8px; padding: 0; }
.rows > div { display: flex; gap: 10px; padding: 3px 0; }
.rows .k { flex: 0 0 96px; color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.rows .v { flex: 1; overflow-wrap: anywhere; }
.warns { margin: 0 12px 8px; }
.warns div { padding: 6px 10px; margin-bottom: 6px; border: 1px solid #fdd663; background: #fef7e0; border-radius: 10px; color: #7a5c00; font-size: 11.5px; }
.actions { display: flex; gap: 6px; padding: 0 12px 12px; align-items: center; }
.actions button { appearance: none; border: 1px solid var(--vx-border, #dadce0); background: var(--vx-surface, #fff); color: var(--vx-accent, #1a73e8); font: inherit; font-size: 11.5px; font-weight: 600; padding: 5px 12px; border-radius: 999px; cursor: pointer; }
.actions button:hover, .actions button:focus-visible { background: var(--vx-surface-hover, #f1f3f4); }
.actions button:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.actions button.install { border-color: var(--vx-accent, #1a73e8); }
.actions .note { color: var(--vx-on-surface-muted, #80868b); font-size: 10px; }
`

export interface DeepLinkReviewHandle {
  close: () => void
  /** The parsed link (null — the card refused it). */
  link: ParsedDeepLink | null
  /** Tests: the install attempts, in order. */
  installs: Array<{ route: string; name: string }>
}

export interface DeepLinkCardDeps {
  /** The raw link text (the `?link=` param or a pasted link). */
  link: string
  notify: NotifyFn
  /** Install ports (tests inject memory seams). */
  ports: DeepLinkInstallPorts
  /** Clipboard seam (tests stub; production uses navigator). */
  clipboard?: { writeText(text: string): void | Promise<void> }
}

let openCardHandle: DeepLinkReviewHandle | null = null

/** The open review card, if any (the module-singleton discipline). */
export function getOpenDeepLinkCard(): DeepLinkReviewHandle | null {
  return openCardHandle
}

/** Close the open review card (a no-op when none is open). */
export function closeDeepLinkCard(): void {
  openCardHandle?.close()
  openCardHandle = null
}

/**
 * Open the review card for one link. A refused link renders the named
 * refusal and NO install path; a parsed link renders the exact rows and
 * routes Install through the fingerprint confirm — the only path from
 * review to install (M147: "Links never install without review.").
 */
export function openDeepLinkReviewCard(deps: DeepLinkCardDeps): DeepLinkReviewHandle {
  closeDeepLinkCard()
  const restore = saveFocus(document)
  const installs: DeepLinkReviewHandle['installs'] = []

  const host = document.createElement('vexel-deep-link')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Import from link`)
  shadow.append(style, card)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Import from link`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close import review`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)
  card.append(head)

  const handle: DeepLinkReviewHandle = {
    close: () => {
      host.remove()
      restore()
      if (openCardHandle === handle) openCardHandle = null
    },
    link: null,
    installs,
  }
  openCardHandle = handle
  closeBtn.addEventListener('click', () => handle.close())

  const finish = (): void => {
    document.body.appendChild(host)
    announce(t`Import review opened`)
  }

  void parseDeepLink(deps.link).then(async (verdict) => {
    if (!verdict.ok) {
      // "Malformed links rejected." — the refusal names the reason; there
      // is no rows block and no Install button at all.
      const refuse = document.createElement('div')
      refuse.className = 'refuse'
      refuse.setAttribute('role', 'alert')
      refuse.textContent = t`This link was refused: ${verdict.message}`
      card.append(refuse)
      finish()
      return
    }
    const link = verdict.link
    handle.link = link
    const plan = planDeepLinkReview(link)

    const rows = document.createElement('div')
    rows.className = 'rows'
    for (const row of deepLinkReviewRows(plan)) {
      const line = document.createElement('div')
      const k = document.createElement('span')
      k.className = 'k'
      k.textContent = row.label
      const v = document.createElement('span')
      v.className = 'v'
      v.textContent = row.value
      line.append(k, v)
      rows.append(line)
    }
    card.append(rows)

    if (plan.warnings.length > 0) {
      const warns = document.createElement('div')
      warns.className = 'warns'
      for (const warning of plan.warnings) {
        const line = document.createElement('div')
        line.setAttribute('role', 'note')
        line.textContent = warning
        warns.append(line)
      }
      card.append(warns)
    }

    const actions = document.createElement('div')
    actions.className = 'actions'
    const installBtn = document.createElement('button')
    installBtn.type = 'button'
    installBtn.className = 'install'
    installBtn.textContent = t`Import`
    const note = document.createElement('span')
    note.className = 'note'
    note.textContent = t`Nothing installs until you choose Import.`
    actions.append(installBtn, note)
    card.append(actions)

    installBtn.addEventListener('click', () => {
      // The ONLY install path: the confirm echoes the reviewed fingerprint
      // — a swapped link or a stale plan refuses right here.
      const confirm = confirmDeepLinkInstall(plan, link, {
        fingerprint: plan.fingerprint,
      })
      if (!confirm.ok) {
        deps.notify({ title: confirm.message, kind: 'warning' })
        return
      }
      const action = confirm.action
      installs.push({
        route: action.route,
        name:
          action.route === 'skill-install'
            ? action.name
            : action.route === 'pack-import'
              ? action.pack.id
              : action.workflow.id,
      })
      void (async () => {
        if (action.route === 'skill-install') {
          const res = await deps.ports.saveSkill(link.payloadText)
          if (!res.ok) {
            deps.notify({ title: res.error ?? t`Import failed`, kind: 'warning' })
            return
          }
          deps.notify({
            title: t`Skill "${action.name}" imported — review it to enable`,
            kind: 'success',
          })
        } else if (action.route === 'pack-import') {
          const res = await deps.ports.persistPack(action.pack)
          if (!res.ok) {
            deps.notify({ title: res.error ?? t`Import failed`, kind: 'warning' })
            return
          }
          deps.notify({ title: t`Pack "${action.pack.id}" imported`, kind: 'success' })
        } else {
          const res = await deps.ports.persistWorkflow(action.workflow)
          if (!res.ok) {
            deps.notify({ title: res.error ?? t`Import failed`, kind: 'warning' })
            return
          }
          deps.notify({ title: t`Workflow "${action.workflow.name}" imported`, kind: 'success' })
        }
        handle.close()
      })()
    })

    finish()
  })

  return handle
}

// ---------------------------------------------------------------------------
// The generator — "Link generator in UI." (the skill editor's share action)
// ---------------------------------------------------------------------------

/**
 * Build one shareable skill link from the editor's current text. The core
 * validates BEFORE encoding — an invalid skill refuses instead of
 * producing a link that would not parse. The caller writes the exact
 * string to the clipboard.
 */
export async function generateSkillShareLink(
  raw: string
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const built = await buildDeepLink({ kind: 'skill', payloadText: raw })
  if (!built.ok) return { ok: false, error: built.message }
  return { ok: true, url: built.url }
}
