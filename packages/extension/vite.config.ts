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
        ? { content: resolve(import.meta.dirname, 'src/content.ts') }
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
