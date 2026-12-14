/**
 * Reference plugin 2/5 (M142) — a context provider that yields bounded,
 * cancellation-aware items for the composer query (capability
 * `composer.read` gates the invocation host-side).
 */
import { definePlugin } from '../src/index.ts'

export const selectionProviderPlugin = definePlugin({
  activate(api) {
    api.contextProviders.register({
      id: 'selection-hints',
      title: 'Selection hints',
      provide: async function* (query, ctx) {
        const words = query.query.split(/\s+/).filter((w) => w.length > 2)
        for (const [index, word] of words.entries()) {
          if (ctx.signal.aborted) return
          yield {
            id: 'hint-' + String(index),
            title: 'Definition: ' + word,
            detail: 'From the workspace index for "' + word + '".',
            insertText: '@' + word,
          }
        }
      },
    })
  },
})
