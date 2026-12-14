/**
 * Reference plugin 1/5 (M142 acceptance: "Reference plugins (5) built
 * using only the public API.") — a palette command that inserts a
 * greeting through the granted `composer.insert` capability.
 */
import { definePlugin } from '../src/index.ts'

export const helloCommandPlugin = definePlugin({
  activate(api) {
    api.commands.register({
      id: 'hello',
      title: 'Say hello',
      handler: async () => {
        await api.composer.insertText('Hello from a Vexel plugin!')
      },
    })
  },
})
