/**
 * Reference plugin 4/5 (M142) — a side panel whose content is a typed
 * data model the host renders (plugins never touch the DOM — the M141
 * acceptance criterion).
 */
import { definePlugin } from '../src/index.ts'

export const statusPanelPlugin = definePlugin({
  activate(api) {
    api.panels.register({
      id: 'status',
      title: 'Plugin status',
      render: () => ({
        sections: [
          {
            heading: 'Runtime',
            rows: [
              { label: 'API version', value: '1.0.0' },
              { label: 'State', value: 'active', actionId: 'refresh-status' },
            ],
          },
        ],
      }),
    })
  },
})
