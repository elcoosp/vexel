/**
 * deep-link — the M147 `web+vexel://` import review landing document.
 *
 *   M147 (milestones/M147.md): "Protocol handler registration and
 *   parsing with strict schema." / "Review dialog showing exactly what
 *   will be installed."
 *
 * The derived Firefox manifest registers the scheme through
 * `protocol_handlers` (uriTemplate `/deep-link.html?link=%s` — ADR 0110);
 * the OS hands the encoded link to this page, the page mounts the SAME
 * review card the other surfaces use (features/deep-links.ts) and the
 * install routes ride the existing trust paths. A missing/garbage `link`
 * param renders the refusal — there is no install path without a
 * reviewed link, structurally.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { createDeepLinkInstallPorts, openDeepLinkReviewCard } from '../features/deep-links'
import type { NotifyFn } from '../features/notify-queue'

function linkFromQuery(): string | null {
  const params = new URLSearchParams(window.location.search)
  const raw = params.get('link')
  if (raw === null || raw.trim() === '') return null
  // The handler template hands the FULL percent-encoded link; decode it.
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function mount(): void {
  const raw = linkFromQuery()
  const refusal = document.getElementById('refusal')
  const refusalText = document.getElementById('refusal-text')
  if (raw === null) {
    if (refusal !== null && refusalText !== null) {
      refusalText.textContent = t`No import link was handed to this page — open a web+vexel:// link or paste it from the extension.`
      refusal.hidden = false
    }
    return
  }
  const notify: NotifyFn = (note) => {
    // The page has no page-level notifier; the card's actions report
    // through the refusal line (the honest minimal surface).
    if (refusalText !== null && refusal !== null) {
      refusalText.textContent = note.title
      refusal.hidden = false
    }
    // A page-local stub handle: nothing on this document is queued.
    return {
      id: 0,
      update: () => undefined,
      complete: () => undefined,
      fail: () => undefined,
      dismiss: () => undefined,
    }
  }
  openDeepLinkReviewCard({
    link: raw,
    notify,
    ports: createDeepLinkInstallPorts(),
  })
}

void mount()
