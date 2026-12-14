/**
 * Reference plugin 3/5 (M142) — a code-block action that sorts the
 * block's lines and reports one summary line (capability `code.read`
 * gates the invocation host-side).
 */
import { definePlugin } from '../src/index.ts'

export const codeActionPlugin = definePlugin({
  activate(api) {
    api.blockActions.register({
      id: 'sort-lines',
      title: 'Sort lines',
      handler: (block) => {
        const lines = block.content.split('\n')
        const sorted = [...lines].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        return {
          summary: 'sorted ' + String(lines.length) + ' lines',
          data: { sorted: sorted.join('\n') },
        }
      },
    })
  },
})
