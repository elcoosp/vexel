#!/usr/bin/env node
/**
 * M103 — the guided-demo recorder.
 *
 *   pnpm demos:capture        (build the extension first: pnpm build)
 *
 * Records the core companion flows (packages/testkit/src/companion-demos/)
 * as Playwright screencasts over the REAL surfaces: the options-page Doctor
 * (mountDoctor over live ports) and the `vexel-companion` CLI, whose real
 * output is rendered into a local terminal-style page so the CLI flows are
 * captured too. Writes docs/companion/demos/manifest.json (the
 * vexel.companion-demos/v1 schema) plus one <flow-id>.webm per flow.
 * release.yml re-runs this on every tag — "Demos regenerate automatically
 * on release."
 */
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import {
  buildDemoManifest,
  DEMO_FLOWS,
} from '../packages/testkit/src/companion-demos/companion-demos.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const EXT_PATH = path.join(ROOT, 'packages', 'extension', 'dist')
const OUT_DIR = path.join(ROOT, 'docs', 'companion', 'demos')

assert.ok(
  fs.existsSync(path.join(EXT_PATH, 'manifest.json')),
  'Extension must be built before capture (run pnpm build)'
)

// Isolated daemon state: the demos never touch a real user's state dir.
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-demos-state-'))
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-demos-ws-'))
fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true })
fs.writeFileSync(
  path.join(workspaceDir, 'src', 'demo.ts'),
  'export const demo = (n: number) => n * 2;\n'
)

const socketPath = path.join(stateDir, 'demos.sock')

function runCli(args: readonly string[], label: string) {
  const result = spawnSync(
    process.execPath,
    ['packages/companion/src/bin.ts', ...args, '--state-dir', stateDir, '--socket', socketPath],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env },
    }
  )
  const text =
    '$ vexel-companion ' + args.join(' ') + '\n' + (result.stdout || '') + (result.stderr || '')
  return { label, text }
}

const cliRuns = {
  'install-verify': [
    runCli(['install', '--binary', process.execPath], 'register the native host'),
    runCli(['registration-status'], 'confirm every registration row'),
    runCli(['doctor'], 'the doctor verifies the live state'),
  ],
  'doctor-triage': [
    runCli(['doctor'], 'run the 12-check doctor'),
    runCli(['doctor'], 're-run and watch findings clear'),
  ],
  'trust-decision': [
    runCli(['workspaces', '--root', workspaceDir], 'registered workspaces + trust state'),
    runCli(['permissions', '--root', workspaceDir], 'the capability policy ledger view'),
  ],
  'log-tail': [
    runCli(['logs', '--lines', '50'], 'tail the crash journal'),
    runCli(['logs', '--lines', '50', '--kind', 'daemon'], 'filter the tail by kind'),
  ],
}

const TERMINAL_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { margin: 0; background: #101418; color: #d6e2f0; font: 15px/1.6 ui-monospace, monospace; }
  #term { padding: 24px; white-space: pre-wrap; }
  .prompt { color: #7fd18b; font-weight: bold; }
  h1 { color: #9ecbff; font: 600 18px ui-sans-serif, system-ui; padding: 18px 24px 0; }
</style></head>
<body><h1 id="title"></h1><div id="term"></div></body></html>`

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-demos-profile-'))
fs.mkdirSync(OUT_DIR, { recursive: true })

let context = null
try {
  context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: { width: 1280, height: 800 },
    recordVideo: { dir: OUT_DIR, size: { width: 1280, height: 800 } },
    args: [
      `--disable-extensions-except=${EXT_PATH}`,
      `--load-extension=${EXT_PATH}`,
      '--no-sandbox',
    ],
  })

  // The options page drives the real Doctor surface for the options: steps.
  let optionsUrl: string | null = null
  const sw = context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'))
  if (sw) {
    optionsUrl = 'chrome-extension://' + new URL(sw.url()).host + '/options.html'
  }

  for (const flow of DEMO_FLOWS) {
    const page = await context.newPage()
    await page.setContent(TERMINAL_HTML)
    await page.evaluate((title) => {
      const titleEl = document.getElementById('title')
      if (titleEl) titleEl.textContent = title
    }, flow.title)
    for (const run of cliRuns[flow.id] ?? []) {
      await page.evaluate((text) => {
        const term = document.getElementById('term')
        if (!term) return
        const div = document.createElement('div')
        div.textContent = text
        term.appendChild(div)
      }, run.text)
      await page.waitForTimeout(700)
    }
    if (optionsUrl && (flow.id === 'doctor-triage' || flow.id === 'trust-decision')) {
      const options = await context.newPage()
      await options.goto(optionsUrl, { waitUntil: 'domcontentloaded' })
      await options.waitForTimeout(1200)
      await options.close()
    }
    await page.waitForTimeout(400)
    await page.close()
    // Closing the page finalizes its video; rename to the manifest slot.
    const videos = fs
      .readdirSync(OUT_DIR)
      .filter((f) => f.endsWith('.webm') && f.startsWith('vexel-demos-profile') === false)
    const pending = videos.filter((f) => !DEMO_FLOWS.some((flow2) => flow2.id + '.webm' === f))
    if (pending.length > 0) {
      fs.renameSync(path.join(OUT_DIR, pending[0]), path.join(OUT_DIR, flow.id + '.webm'))
    }
    console.log('captured', flow.id)
  }

  const manifest = buildDemoManifest({ now: Date.now() })
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  console.log('wrote docs/companion/demos/manifest.json')
} finally {
  await context?.close()
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.rmSync(stateDir, { recursive: true, force: true })
  fs.rmSync(workspaceDir, { recursive: true, force: true })
}
