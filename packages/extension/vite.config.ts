import { defineConfig } from 'vite'
import { resolve } from 'path'
import { lingui } from '@lingui/vite-plugin'

const isContentOnly = process.env.VITE_ENTRY === 'content'

export default defineConfig({
  plugins: [lingui({ macroTransform: true })],
  build: {
    outDir: 'dist',
    emptyOutDir: !isContentOnly,
    rollupOptions: {
      input: isContentOnly
        ? {
            // M11 (milestones/M11.md): content.js is the tiny classic-script
            // loader; boot.js is the ESM chunk it dynamically imports from
            // chrome.runtime.getURL (exposed via web_accessible_resources).
            // Feature/locale/heavy-dep chunks derive from the dynamic
            // import() edges in features/registry.ts and i18n.ts.
            content: resolve(import.meta.dirname, 'src/content.ts'),
            boot: resolve(import.meta.dirname, 'src/boot.ts'),
          }
        : {
            background: resolve(import.meta.dirname, 'src/background.ts'),
            popup: resolve(import.meta.dirname, 'src/popup.ts'),
            // M4 (milestones/M4.md): the extension options page.
            options: resolve(import.meta.dirname, 'src/options.ts'),
          },
      output: {
        entryFileNames: '[name].js',
      },
    },
  },
})
