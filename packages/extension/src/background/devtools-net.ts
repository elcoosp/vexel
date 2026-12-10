/**
 * devtools-net — the M170 background-side attach relay.
 *
 *   M170 (milestones/M170.md): "Add a DevTools panel to attach console
 *   errors, failed requests, HAR excerpts and DOM snapshots with
 *   redaction." — the panel composes and gates the report through the pure
 *   `features/devtools-capture.ts` seam; THIS module is the transport only:
 *   the panel's attach hands the report to the background (runtime
 *   message), the M6 kill switch (`features.devtools`) gates it fail
 *   closed, and the background broadcasts it to every scriptable tab
 *   (tabs.sendMessage, the clipper-net pattern) where the registered
 *   content feature inserts it into the composer.
 *
 * The background is the ONLY relay producer (the clipper-net discipline):
 * the panel never addresses tabs directly, so the wire shape stays
 * testable over ports and the kill switch is enforced on the wire, not
 * only in the panel UI.
 */
import type { DevtoolsAttachPlan } from '../features/devtools-capture'

/** The message type the registered content feature listens for. */
export const DEVTOOLS_ATTACH_MESSAGE_TYPE = 'devtools-attach'

/** The relay message (the report is already gated and scanned upstream). */
export interface DevtoolsAttachMessage {
  type: typeof DEVTOOLS_ATTACH_MESSAGE_TYPE
  markdown: string
  /** The verdicts the panel already applied (for the content-side notice). */
  redacted: boolean
}

/** The wire truth of an attach plan (the panel serializes its verdict). */
export function toAttachMessage(
  markdown: string,
  plan: Extract<DevtoolsAttachPlan, { ok: true }>
): DevtoolsAttachMessage {
  return { type: DEVTOOLS_ATTACH_MESSAGE_TYPE, markdown, redacted: plan.redacted }
}

/** Only http(s) pages are scriptable — chrome:// and friends are refused. */
function isRelayableUrl(rawUrl: string): boolean {
  return /^https?:\/\//i.test(rawUrl)
}

/** The injected production ports (tests pass fakes; production is chrome). */
export interface DevtoolsRelayPorts {
  /** The settings gate (`features.devtools`) — fail closed. */
  enabled: () => Promise<boolean>
  tabsQuery: (query: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>
  sendToTab: (tabId: number, message: DevtoolsAttachMessage) => Promise<unknown>
}

/**
 * The relay handler (pure over the ports): kill switch → broadcast. The
 * report content is NOT re-decided here — the pure gate ran in the panel;
 * this is the wire hop only.
 */
export async function handleDevtoolsAttachRelay(
  ports: DevtoolsRelayPorts,
  message: DevtoolsAttachMessage
): Promise<{ ok: boolean; reason?: 'disabled' | 'no-target' }> {
  if (!(await ports.enabled())) return { ok: false, reason: 'disabled' }
  if (message.type !== DEVTOOLS_ATTACH_MESSAGE_TYPE) return { ok: false, reason: 'no-target' }
  if (typeof message.markdown !== 'string' || message.markdown.trim() === '') {
    return { ok: false, reason: 'no-target' }
  }
  const targets = await ports.tabsQuery({})
  let delivered = 0
  for (const target of targets) {
    if (target.id === undefined || !isRelayableUrl(target.url ?? '')) continue
    try {
      await ports.sendToTab(target.id, message)
      delivered += 1
    } catch {
      // No content script on that tab (or the tab closed mid-flight) —
      // the AI-Mode tabs received the report; the rest stay untouched.
    }
  }
  if (delivered === 0) return { ok: false, reason: 'no-target' }
  return { ok: true }
}

/** The production ports (the background handler's chrome.* bindings). */
export function productionRelayPorts(): DevtoolsRelayPorts {
  return {
    // The background settings controller (the snippetsEnabled discipline);
    // imported lazily to keep the background entry's module tree stable.
    enabled: () =>
      import('../settings/store')
        .then(async (mod) => {
          const controller = mod.getSettingsController()
          await controller.ready()
          const effective = await controller.getEffective()
          return effective.features.devtools === true
        })
        .catch(() => false),
    tabsQuery: (query) => {
      const api = (
        globalThis as unknown as {
          chrome?: {
            tabs?: {
              query?: (q: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>
            }
          }
        }
      ).chrome?.tabs
      return api?.query?.(query) ?? Promise.resolve([])
    },
    sendToTab: (tabId, message) => {
      // The literal chrome.tabs.sendMessage( call shape is the
      // M37-carved-out push wire (protocol/test/lint-boundary.test.ts).
      void chrome.tabs.sendMessage(tabId, message).catch(() => {})
      return Promise.resolve()
    },
  }
}
