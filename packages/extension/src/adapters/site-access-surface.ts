/**
 * site-access-surface — the M160 options-page permission surface.
 *
 *   M160 (milestones/M160.md): "User-facing opt-in per site and
 *   permission prompts for new origins."
 *
 * The extension-page flow over the real chrome ports (the options page is
 * an extension context, so `chrome.permissions.request` carries the
 * per-origin prompt from here — a content script cannot): the user types
 * or pastes an origin, the Enable button requests the optional host
 * permission for EXACTLY that origin, a grant persists the ledger + the
 * flat hosts index and dynamically registers the M11 content loader for
 * the origin, and a denial answers the honest reason without writing
 * anything (the fail-closed direction). Revoke unwinds the registration,
 * the ledger entry and the browser permission.
 *
 * Port note: the surface builds the real chrome ports from the global
 * with guards (tests inject their own globalThis.chrome or call the
 * mount with ports) — the flow logic itself lives in site-access.ts and
 * is pinned there end to end; this module is the thin UI binding (the
 * doctor/surface discipline).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { createSiteAccess, type SiteAccessPorts } from './site-access.ts'
import type { OriginGrantV1 } from './origin-permissions.ts'

const SURFACE_CSS = `
  :host { display: block; font-family: inherit; color: inherit; }
  .grant-row { display: flex; gap: 8px; margin: 8px 0; align-items: center; }
  .grant-input { flex: 1; font: inherit; font-size: 12.5px; padding: 7px 10px;
    border: 1px solid var(--vx-border, #dadce0); border-radius: 8px; }
  .list { margin: 8px 0 0; }
  .grant { display: flex; justify-content: space-between; align-items: center;
    padding: 6px 0; border-bottom: 1px solid var(--vx-border, #eceff3); }
  .host { font-family: ui-monospace, monospace; font-size: 12px; }
  .status { margin-top: 8px; font-size: 11.5px; color: var(--vx-on-surface-muted, #80868b); }
  .status.error { color: #c5221f; }
  button { appearance: none; border: 1px solid var(--vx-border, #dadce0); background: transparent;
    color: var(--vx-accent, #1a73e8); font: inherit; font-size: 11.5px; font-weight: 600;
    padding: 4px 10px; border-radius: 999px; cursor: pointer; }
`

/**
 * The real chrome ports (guarded — the unit/DOM environments without
 * chrome answer not-granted everywhere; the mount still renders).
 */
function chromeSiteAccessPorts(): SiteAccessPorts {
  const g = globalThis as unknown as {
    chrome?: {
      storage?: { local?: SiteAccessPorts['storage'] }
      permissions?: SiteAccessPorts['permissions']
      scripting?: SiteAccessPorts['contentScripts']
    }
  }
  if (!g.chrome?.storage?.local || !g.chrome.permissions || !g.chrome.scripting) {
    throw new Error('site access requires the chrome extension context')
  }
  return {
    storage: g.chrome.storage.local,
    permissions: g.chrome.permissions,
    contentScripts: g.chrome.scripting,
  }
}

/**
 * Mount the surface into `root` (the options-page container). Ports may
 * be injected (tests); the default wires the real chrome objects.
 */
export function mountSiteAccess(root: HTMLElement, ports?: SiteAccessPorts): void {
  const resolved = ports ?? chromeSiteAccessPorts()
  const access = createSiteAccess(resolved)

  const host = document.createElement('vexel-site-access')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = SURFACE_CSS

  const grantRow = document.createElement('div')
  grantRow.className = 'grant-row'
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'grant-input'
  input.placeholder = 'https://chat.example.com'
  input.setAttribute('aria-label', t`Site origin to enable`)
  const enableBtn = document.createElement('button')
  enableBtn.type = 'button'
  enableBtn.textContent = t`Enable on this site`
  grantRow.append(input, enableBtn)

  const listTitle = document.createElement('p')
  listTitle.textContent = t`Granted sites`
  listTitle.className = 'status'
  const list = document.createElement('div')
  list.className = 'list'

  const status = document.createElement('p')
  status.className = 'status'
  status.setAttribute('role', 'status')

  async function refresh(): Promise<void> {
    let grants: OriginGrantV1[] = []
    try {
      grants = await access.listAccess()
    } catch {
      grants = []
    }
    list.textContent = ''
    if (grants.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'status'
      empty.textContent = t`No sites granted yet — Vexel stays dormant on unknown origins.`
      list.append(empty)
      return
    }
    for (const grant of grants) {
      const row = document.createElement('div')
      row.className = 'grant'
      const name = document.createElement('span')
      name.className = 'host'
      name.textContent = grant.host
      const revoke = document.createElement('button')
      revoke.type = 'button'
      revoke.textContent = t`Revoke`
      revoke.setAttribute('aria-label', t`Revoke access for ${grant.host}`)
      revoke.addEventListener('click', () => {
        void (async () => {
          await access.revokeAccess('https://' + grant.host + '/')
          await refresh()
        })()
      })
      row.append(name, revoke)
      list.append(row)
    }
  }

  enableBtn.addEventListener('click', () => {
    void (async () => {
      const origin = input.value.trim()
      const outcome = await access.requestAccess(origin, 'options')
      if (outcome.granted) {
        input.value = ''
        status.className = 'status'
        status.textContent = t`Enabled — reload the site once to boot Vexel there.`
      } else {
        status.className = 'status error'
        status.textContent =
          outcome.reason === 'permission-denied'
            ? t`Permission denied — nothing was changed.`
            : outcome.reason === 'invalid-origin'
              ? t`That does not look like a site origin.`
              : t`The browser refused the request — nothing was changed.`
      }
      await refresh()
    })()
  })

  shadow.append(style, grantRow, listTitle, list, status)
  root.replaceChildren(host)
  void refresh()
}
