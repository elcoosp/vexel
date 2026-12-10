/**
 * devtools/main — the M170 DevTools page (the panel creator).
 *
 *   M170 (milestones/M170.md): "DevTools page and panel UI."
 *
 * `manifest.json` wires this module as the extension's `devtools_page`;
 * its whole job is to create the "Vexel" panel pointing at
 * `devtools-panel.html` (the UI lives there, bundled from
 * `src/devtools/panel.ts`). Feature detection is honest: a runtime
 * without `chrome.devtools.panels` (or a unit-test realm) does nothing —
 * the browser simply shows no Vexel panel, never a broken one.
 */
import { initDevtoolsPanel } from './panel.ts'

interface PanelsApi {
  create?: (title: string, iconPath: string, pagePath: string) => unknown
}

function getPanelsApi(): PanelsApi | undefined {
  const chrome = (
    globalThis as unknown as {
      chrome?: { devtools?: { panels?: PanelsApi } }
    }
  ).chrome
  return chrome?.devtools?.panels
}

const panels = getPanelsApi()
if (panels && typeof panels.create === 'function') {
  panels.create('Vexel', '', 'devtools-panel.html')
} else {
  // No devtools API in this realm (tests, non-extension loads): the UI
  // module still exports cleanly for the dom suite.
  void initDevtoolsPanel
}
