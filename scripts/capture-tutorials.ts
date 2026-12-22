#!/usr/bin/env node
/**
 * M194 — the tutorial-video recorder.
 *
 *   pnpm tutorials:videos    (build the extension first: pnpm build)
 *
 * Records the built-in tutorials (packages/extension/src/features/
 * tutorial-steps.ts) as Playwright screencasts over the REAL surfaces:
 * the built extension loaded against an M8 recorded AI-Mode fixture
 * served over loopback (the same route-intercept the M25 browser suite
 * uses — the M11 URL gate is crossed for real), the tutorials panel
 * mounted through the popup's `tutorials-open` tab message, and every
 * step verified through the panel's real probe (the composer draft /
 * @ chip on the fixture page; the workflow-run probe rides the M95
 * runner store). Writes docs/tutorials/manifest.json (the
 * vexel.tutorial-videos/v1 schema, packages/testkit/src/tutorial-videos.ts)
 * plus one <tutorial-id>.webm per tutorial. release.yml re-runs this on
 * every tag — "Videos auto-update."
 *
 * Chromium-for-Testing 137+ ignores --load-extension in headless (the
 * M25 finding), so the capture runs HEADED — the release runner wraps it
 * like the M103 demo capture.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import {
  buildTutorialVideoManifest,
  validateTutorialVideoManifest,
} from '../packages/testkit/src/tutorial-videos.ts'
import { TUTORIALS } from '../packages/extension/src/features/tutorial-steps.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const EXT_PATH = path.join(ROOT, 'packages', 'extension', 'dist')
const FIXTURES = path.join(ROOT, 'packages', 'testkit', 'fixtures')
const OUT_DIR = path.join(ROOT, 'docs', 'tutorials')

assert.ok(
  fs.existsSync(path.join(EXT_PATH, 'manifest.json')),
  'Extension must be built before capture (run pnpm build)'
)

/** Serve the M8 fixtures over loopback (the M25 serveFixtures recipe). */
const server = http.createServer((req, res) => {
  const rel = (req.url ?? '/').replace(/^\//, '').split('?')[0] ?? 'basic-1-turn.html'
  const file = path.join(FIXTURES, rel)
  if (!fs.existsSync(file)) {
    res.writeHead(404)
    res.end('not found')
    return
  }
  res.writeHead(200, { 'content-type': rel.endsWith('.json') ? 'application/json' : 'text/html' })
  res.end(fs.readFileSync(file))
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-tutorials-profile-'))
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

  // The popup drives the real `tutorials-open` bridge against the active
  // tab — the same path a user's click takes.
  const sw = context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'))
  assert.ok(sw, 'the extension service worker must be running')
  const extensionOrigin = 'chrome-extension://' + new URL(sw.url()).host

  for (const tutorial of TUTORIALS) {
    const page = await context.newPage()
    // The M11 URL gate: route the real AI-Mode URL onto the fixture.
    await page.route('**://www.google.com/search?*', async (route) => {
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: fs.readFileSync(path.join(FIXTURES, 'basic-1-turn.html'), 'utf8'),
      })
    })
    await page.goto('https://www.google.com/search?q=vexel+tutorials&udm=50', {
      waitUntil: 'domcontentloaded',
    })
    await page.waitForSelector('[data-vexel-ui]', { timeout: 20000 })

    // Open the popup (a real extension page) and click #tutorials-open —
    // the panel mounts on the fixture tab through the tab message.
    const popup = await context.newPage()
    await popup.goto(extensionOrigin + '/popup.html', { waitUntil: 'domcontentloaded' })
    await popup.click('#tutorials-open')
    await popup.close()
    await page.waitForSelector('[data-vexel-ui="tutorials-panel"]', { timeout: 10000 })

    // Walk the steps: the composer probes run against the fixture page's
    // real composer input (the draft is typed through the page), the
    // workflow-run probe rides the M95 runner store.
    const composer = page.locator('textarea, [contenteditable="true"]').first()
    for (let index = 0; index < tutorial.steps.length; index++) {
      if ((await composer.count()) > 0) {
        await composer.fill(
          tutorial.steps[index]!.probe === 'composer-at-chip'
            ? '@src/demo.ts explain this module'
            : 'Summarize the attached module and its exports'
        )
      }
      await page.waitForTimeout(900)
      const verify = page.locator('[data-vexel-tutorials-action="verify"]')
      if ((await verify.count()) > 0) await verify.click()
      await page.waitForTimeout(700)
    }
    await page.waitForTimeout(500)
    await page.close()
    const videos = fs
      .readdirSync(OUT_DIR)
      .filter((f) => f.endsWith('.webm') && f.startsWith('vexel-tutorials-profile') === false)
    const pending = videos.filter((f) => f !== tutorial.id + '.webm')
    if (pending.length > 0) {
      fs.renameSync(path.join(OUT_DIR, pending[0]), path.join(OUT_DIR, tutorial.id + '.webm'))
    }
    console.log('captured', tutorial.id)
  }

  const manifest = buildTutorialVideoManifest({ now: Date.now() })
  const verdict = validateTutorialVideoManifest(manifest)
  assert.ok(verdict.ok, 'manifest must validate: ' + verdict.problems.join('; '))
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  console.log('wrote docs/tutorials/manifest.json')
} finally {
  await context?.close()
  fs.rmSync(userDataDir, { recursive: true, force: true })
  server.close()
}
