/**
 * Reference plugin 5/5 (M142) — declared settings, plugin-scoped storage
 * (capability `storage.own`) and a `/skill` that reads its own notes.
 */
import { definePlugin } from '../src/index.ts'

export const notesSettingsPlugin = definePlugin({
  activate: async (api) => {
    api.settings.declare({
      id: 'vault-key',
      title: 'Vault key',
      type: 'string',
      default: 'default',
    })
    api.skills.register({
      id: 'summarize-notes',
      title: 'Summarize notes',
      run: async (input) => {
        const notes = await api.storage.get('notes:' + input.trim())
        return notes === undefined || notes === null
          ? 'No notes stored for "' + input.trim() + '".'
          : 'Notes: ' + String(notes)
      },
    })
    await api.storage.set('notes:alpha', 'alpha notes body')
  },
})
