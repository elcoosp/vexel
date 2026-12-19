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
            // M131 (milestones/M131.md): the page-world dictation relay —
            // Chrome keeps SpeechRecognition in the main world only, so the
            // panel injects this standalone script (web_accessible_resources)
            // inside the dictation gesture; it speaks only through the two
            // relay CustomEvents the pure layer owns.
            'voice-relay': resolve(import.meta.dirname, 'src/voice-relay.ts'),
          }
        : {
            background: resolve(import.meta.dirname, 'src/background.ts'),
            popup: resolve(import.meta.dirname, 'src/popup.ts'),
            // M4 (milestones/M4.md): the extension options page.
            options: resolve(import.meta.dirname, 'src/options.ts'),
            // M184 (milestones/M184.md): the side-panel workspace — the
            // manifest side_panel.default_path page AND the fallback tab
            // (one document for both placements).
            'side-panel': resolve(import.meta.dirname, 'src/side-panel/main.ts'),
            // M20 (milestones/M20.md): the offscreen privacy vault document
            // that owns the non-extractable AES-GCM answer-cache key.
            vault: resolve(import.meta.dirname, 'src/vault/main.ts'),
            // M21 (milestones/M21.md): the extension-origin filesystem host
            // (offscreen ops + visible pick window owning the handle).
            'fs-host': resolve(import.meta.dirname, 'src/fs-host/main.ts'),
            // M170 (milestones/M170.md): the DevTools page (creates the
            // panel) and the panel UI page (the capture report surface).
            devtools: resolve(import.meta.dirname, 'src/devtools/main.ts'),
            'devtools-panel': resolve(import.meta.dirname, 'src/devtools/panel.ts'),
            // M147 (milestones/M147.md): the web+vexel:// deep-link review
            // page — the Firefox protocol_handlers landing surface (ADR
            // 0110); the card rides the shared deep-links feature module.
            'deep-link': resolve(import.meta.dirname, 'src/deep-link/main.ts'),
          },
      output: {
        entryFileNames: '[name].js',
      },
    },
  },
})
