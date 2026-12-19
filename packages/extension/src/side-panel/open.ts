/**
 * M184 (milestones/M184.md) — the workspace open decision.
 *
 *   "Fallback for browsers without side panel (popup/tab)."
 *   "Graceful fallback where unsupported."
 *
 * PURE decision table: the popup and the page bootstrap both route
 * through `resolveWorkspaceOpen` so the real `chrome.sidePanel.open`
 * seam is used where the API exists (the MV3 `sidePanel` permission +
 * the `side_panel` manifest entry) and the SAME workspace page opens in
 * a regular tab where it does not (Firefox pre-sidePanel, older Chromium).
 * A missing gesture or tab id also falls back — `sidePanel.open` requires
 * a user gesture and a tab to anchor the panel to.
 */

/** Where the workspace opens and what the caller must execute. */
export type WorkspaceOpenDecision =
  | { kind: 'side-panel'; tabId: number }
  | { kind: 'tab'; url: 'side-panel.html' }

export interface WorkspaceOpenInput {
  /** `typeof chrome.sidePanel?.open === 'function'` at the call site. */
  sidePanelAvailable: boolean
  /** The tab the panel anchors to (null in non-tab contexts). */
  tabId: number | null
}

/**
 * The fallback decision. `side-panel` = the caller invokes
 * `chrome.sidePanel.open({ tabId })` inside the gesture; `tab` = the
 * caller opens the workspace page as a regular tab (`tabs.create`).
 */
export function resolveWorkspaceOpen(input: WorkspaceOpenInput): WorkspaceOpenDecision {
  if (input.sidePanelAvailable && input.tabId !== null) {
    return { kind: 'side-panel', tabId: input.tabId }
  }
  return { kind: 'tab', url: 'side-panel.html' }
}
