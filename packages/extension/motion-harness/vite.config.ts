import { defineConfig } from 'vite'
import { resolve } from 'path'

/**
 * M181 motion-capture harness build (packages/extension/motion-harness/):
 * one ESM bundle exposing the shipped `animate()` + the spring solver to
 * the capture page. No Lingui (the harness imports no macros), no manifest
 * — this bundle never ships to users; dist-harness/ is gitignored.
 */
export default defineConfig({
  build: {
    outDir: resolve(import.meta.dirname, 'dist-harness'),
    emptyOutDir: true,
    lib: {
      entry: resolve(import.meta.dirname, 'entry.ts'),
      formats: ['es'],
      fileName: () => 'motion-harness.mjs',
    },
    rollupOptions: {
      output: {
        entryFileNames: 'motion-harness.mjs',
      },
    },
  },
})
