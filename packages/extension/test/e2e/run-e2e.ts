import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type BrowserContext, chromium } from 'playwright'

const extPath = path.resolve('packages/extension/dist')
assert.ok(fs.existsSync(path.join(extPath, 'manifest.json')), 'Extension must be built before E2E')

// M0.1: the bridge refuses unauthenticated requests, so the e2e generates a
// one-off credential, hands it to the bridge via VEXEL_BRIDGE_TOKEN and pairs
// the extension through the real popup UI (Stage 0 below).
const BRIDGE_TOKEN = randomBytes(32).toString('base64url')

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-e2e-profile-'))
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-e2e-ws-'))
fs.mkdirSync(path.join(workspaceDir, 'src', 'math'), { recursive: true })
// M23/M24: the palette's skills list comes from the REAL bridge skill
// inventory (listLocalSkills over the skills dir) — seed one fixture skill
// so the '/' insert flow exercises the real scan seam end to end.
const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-e2e-skills-'))
fs.mkdirSync(path.join(skillsDir, 'sum-helper'), { recursive: true })
fs.writeFileSync(
  path.join(skillsDir, 'sum-helper', 'SKILL.md'),
  [
    '---',
    'name: sum-helper',
    'description: Write a clean TypeScript sum helper for the current buffer.',
    '---',
    '',
    'Insert a typed sum helper with a JSDoc example.',
    '',
  ].join('\n')
)

fs.writeFileSync(
  path.join(workspaceDir, 'src', 'math', 'add.ts'),
  'export const add = (a: number, b: number) => a + b;\n'
)

let bridgeProc: ChildProcess | null = null
let context: BrowserContext | undefined
// M15 Stage 0: the one-time pairing code printed by the unpaired bridge.
let bridgeStdout = ''

try {
  {
    let stderrBuf = ''
    // M15: the state dir (pidfile + paired-key store) is isolated per e2e
    // run so a previously paired machine can never skip the pairing stage.
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-e2e-state-'))
    bridgeProc = spawn(process.execPath, ['packages/bridge/src/server.ts'], {
      env: {
        ...process.env,
        VEXEL_PORT: '49152',
        VEXEL_ROOT_DIR: workspaceDir,
        VEXEL_BRIDGE_TOKEN: BRIDGE_TOKEN,
        VEXEL_STATE_DIR: stateDir,
        VEXEL_SKILLS_DIR: skillsDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    bridgeProc.stderr?.on('data', (c: Buffer) => {
      stderrBuf += c.toString()
    })
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(
        () => reject(new Error(`Bridge startup timeout on :49152: ${stderrBuf.trim()}`)),
        8000
      )
      let out = ''
      bridgeProc?.stdout?.on('data', (c: Buffer) => {
        out += c.toString()
        bridgeStdout += c.toString()
        if (out.includes('Pairing code:')) {
          // Ready line + M15 pairing code are both out.
          clearTimeout(t)
          resolve()
        }
      })
    })
  }

  // M28 (milestones/M28.md): the CI matrix drives the browser channel via
  // VEXEL_E2E_CHANNEL ('msedge' for the Windows Edge leg); unset keeps the
  // bundled Chromium.
  const e2eChannel = process.env.VEXEL_E2E_CHANNEL
  context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    ...(e2eChannel ? { channel: e2eChannel } : {}),
    args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`, '--no-sandbox'],
  })
  const t0 = Date.now()
  const logStep = (msg: string) => console.log(`[e2e +${Date.now() - t0}ms] ${msg}`)

  {
    // Stage 0 (M15): pair the extension with the bridge through the real
    // popup UI — the one-time code from the bridge console, the
    // /v1/pair/confirm exchange, signing-key storage and the unauthenticated
    // /v1/health probe are all exercised here.
    const codeMatch = bridgeStdout.match(/Pairing code: ([A-Z2-9]{4}-[A-Z2-9]{4})/)
    assert.ok(codeMatch, 'Bridge must print a pairing code when unpaired')
    const pairingCode = codeMatch[1]
    let sw = context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'))
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 8000 })
    const extId = new URL(sw.url()).host
    logStep(`Extension service worker ready (${extId})`)
    const popupPage = await context.newPage()
    await popupPage.goto(`chrome-extension://${extId}/popup.html`, {
      waitUntil: 'domcontentloaded',
    })
    await popupPage.locator('#pair-row.visible').waitFor({ timeout: 5000 })
    await popupPage.locator('#pair-input').fill(pairingCode)
    await popupPage.locator('#pair-btn').click()
    await popupPage
      .locator('#bridge-title')
      .filter({ hasText: /Local Bridge Connected/ })
      .waitFor({ timeout: 5000 })
    logStep('Bridge paired via popup pairing code (health probe green)')
    await popupPage.close()
  }

  const HOME_HTML = [
    '<!doctype html>',
    '<html><head><title>Google</title></head><body>',
    '  <main>',
    '    <form role="search">',
    '      <textarea name="q" rows="1" placeholder="Search Google"></textarea>',
    '      <input id="home-file" type="file" multiple hidden />',
    '    </form>',
    '  </main>',
    '</body></html>',
  ].join('\n')

  const AIM_HTML = [
    '<!doctype html>',
    '<html><head><title>Google AI Mode E2E</title></head><body>',
    '  <main>',
    '    <div class="CKgc1d" data-scope-id="turn" data-hveid="turn-1">',
    '      <div class="V3FYCf" jsname="eFVkfb">Write a quick TypeScript sum helper</div>',
    '      <div class="pWvJNd" data-subtree="aimc">',
    '        <div class="Fzsovc">Sum Helper</div>',
    '        <p>Here is a clean implementation:</p>',
    '        <div data-hveid="code-card-1"><pre><code class="language-ts">// src/math/sum.ts\nexport const sum = (a: number, b: number) => a + b;</code></pre></div>',
    '      </div>',
    '    </div>',
    '    <form role="search">',
    '      <div class="o8Wipc">',
    '        <textarea id="aim-prompt" rows="2" placeholder="Ask AI Mode..."></textarea>',
    '        <input id="aim-file" type="file" multiple hidden />',
    '      </div>',
    '    </form>',
    '  </main>',
    '</body></html>',
  ].join('\n')

  const googleHomeUrl = ['https', ':', '//', 'www', '.google.com', '/'].join('')
  const aiModeUrl = ['https', ':', '//', 'www', '.google.com', '/search', '?udm=50'].join('')

  const page = await context.newPage()
  page.on('pageerror', (err) => console.error(`[e2e pageerror] ${err.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(`[e2e console.error] ${m.text()}`)
  })
  logStep('Browser context & page ready')
  await page.route('**/*', (r) => {
    const u = r.request().url()
    if (
      u.startsWith('chrome-extension://') ||
      u.startsWith('http://127.0.0.1:') ||
      u.startsWith('data:') ||
      u.startsWith('blob:')
    ) {
      return r.continue()
    }
    const isAim = u.includes('udm=50') || u.includes('/search')
    logStep(`Route intercepted (${isAim ? 'AIM_HTML' : 'HOME_HTML'}): ${u}`)
    return r.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: isAim ? AIM_HTML : HOME_HTML,
    })
  })

  logStep('Stage 1: goto Google Home')
  // 1. Google Home — M11 (milestones/M11.md) acceptance criterion, quoted
  // verbatim: "On a non-AI-Mode Google search page the extension injects
  // ≤ 3 kB, creates 0 DOM nodes and 0 listeners." The loader gate keeps the
  // page dormant: no Vexel UI hosts mount at all. Give the page a beat so a
  // wrongly-eager boot would have time to violate the assertion.
  await page.goto(googleHomeUrl, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(700)
  const dormantNodes = await page.evaluate(
    () => document.querySelectorAll('[data-vexel-ui="true"]').length
  )
  assert.equal(dormantNodes, 0, 'loader must stay dormant on non-AI-Mode pages (0 DOM nodes)')

  logStep('Stage 2: goto AI Mode')
  await page.goto(aiModeUrl, { waitUntil: 'domcontentloaded' })
  const boosterCss = await page.locator('#vexel-fast-load-css').textContent()
  assert.ok(boosterCss?.includes('content-visibility: auto'))

  // The onboarding tour mounts on the AI Mode page now (M11 loader gate:
  // nothing mounts on non-AI-Mode pages). Dismiss it so the later stages see
  // a clean composer.
  const ob = page.locator('#vexel-onboarding-host')
  await ob.waitFor({ state: 'attached', timeout: 8000 })
  // M25 characterization over the M30/M38 tour rebuild: the chips are vx-chip
  // primitives (the click listener lives on the shadow `button.chip`, a host
  // click never reaches it), and skip is the `vx-button.skip` host — its
  // click listener sits on the host element, so a host click fires it.
  await ob.evaluate((el) => {
    const chip = el.shadowRoot?.querySelectorAll<HTMLElement>('vx-chip')[1]
    chip?.shadowRoot?.querySelector<HTMLButtonElement>('button.chip')?.click()
  })
  await ob.evaluate((el) => el.shadowRoot?.querySelector<HTMLElement>('vx-button.skip')?.click())
  await ob.waitFor({ state: 'hidden', timeout: 10000 })

  logStep('Stage 3: Large paste -> .txt file')
  // 3. Large paste (>8,000 chars) auto-attaches as .txt file
  const prompt = page.locator('#aim-prompt')
  await prompt.focus()
  await prompt.evaluate((el) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', 'ERROR: stack trace\n'.repeat(650))
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })
    )
  })
  const attachedCount = await page
    .locator('#aim-file')
    .evaluate((el: HTMLInputElement) => el.files?.length || 0)
  assert.equal(attachedCount, 1, 'Large paste must attach as .txt file')

  logStep('Stage 4: / Skills, @ Bridge Files, Export .md & Save to disk')
  // 4. "/" Skills & "@" Bridge Files + Copy + Export .md
  await prompt.focus()
  await prompt.type('/')
  const pal = page.locator('#vexel-inline-menu-host')
  await pal.waitFor({ state: 'attached', timeout: 3000 })
  // The palette open + skill rows render asynchronously (dock mount, rAF
  // render): attached ≠ open, so wait for the open popover with rows before
  // selecting — the same shadow view the M25 characterization asserts.
  await page.waitForFunction(
    () => {
      const sr = document.querySelector('#vexel-inline-menu-host')?.shadowRoot
      return (
        sr?.querySelector('.popover.open') != null &&
        (sr?.querySelectorAll('.item').length ?? 0) >= 1
      )
    },
    undefined,
    { timeout: 8000 }
  )
  await page.keyboard.press('Enter')
  assert.ok((await prompt.inputValue()).length > 30)

  await prompt.fill('')
  await prompt.click()
  await prompt.type('@')
  // '@' re-opens the files mode (trigger rule: after whitespace or input
  // start); with a paired bridge and no registered workspace the listing is
  // empty, so the files-mode proof is the open popover + the visible
  // breadcrumbs, not row content.
  await page.waitForFunction(
    () => {
      const sr = document.querySelector('#vexel-inline-menu-host')?.shadowRoot
      return (
        sr?.querySelector('.popover.open') != null &&
        sr?.querySelector('.breadcrumbs.visible') != null
      )
    },
    undefined,
    { timeout: 8000 }
  )
  const dlPromise = page.waitForEvent('download')
  await pal.evaluate((el) =>
    Array.from(el.shadowRoot?.querySelectorAll('button') || [])
      .find((b) => /Export|Exporter/u.test(b.textContent || ''))
      ?.click()
  )
  const dl = await dlPromise
  assert.ok(dl.suggestedFilename().endsWith('.md'))
  await page.keyboard.press('Escape')

  // 5. Real disk write via Save to file -> Enter
  await page.locator('pre code').hover()
  const saveBtn = page.locator('button[data-vexel-ui="true"]', {
    hasText: /Save to file|Enregistrer/u,
  })
  await saveBtn.click()
  const pathInput = page.locator(
    'input[placeholder="folder/filename.ext"], input[placeholder="dossier/nom-fichier.ext"]'
  )
  assert.equal(await pathInput.inputValue(), 'src/math/sum.ts')
  await pathInput.press('Enter')
  const targetSumPath = path.join(workspaceDir, 'src/math/sum.ts')
  const deadline = Date.now() + 3000
  while (!fs.existsSync(targetSumPath) && Date.now() < deadline) {
    await page.waitForTimeout(100)
  }
  if (!fs.existsSync(targetSumPath)) {
    const uiTexts = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-vexel-ui="true"]')).map((el) =>
        el.textContent?.trim()
      )
    )
    const cfgPath = path.join(os.homedir(), '.vexel', 'bridge.json')
    const cfg = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : 'MISSING_BRIDGE_JSON'
    throw new Error(
      `sum.ts not written in ${workspaceDir}. uiTexts=${JSON.stringify(uiTexts)} bridge.json=${cfg}`
    )
  }
  assert.ok(fs.readFileSync(targetSumPath, 'utf8').includes('export const sum'))

  logStep(
    'Stage 5: Mocked Google AI Mode multi-language truncated repair & native formatter matrix'
  )
  const strictFormatters = process.env.VEXEL_E2E_STRICT_FORMATTERS === '1'
  const NL = String.fromCharCode(10)
  const formatterCases = [
    {
      lang: 'typescript',
      expectedEngines: ['oxfmt', 'biome'],
      head: [
        'export function computeInvoiceTotal(items: Array<{ price: number; qty: number }>) {',
        '  const subtotal = items.reduce((acc, item) => acc + item.price * item.qty, 0)',
      ].join(NL),
      spill: ['return Math.round(subtotal * 100) / 100', '}'].join(NL),
      assertShape: (txt: string) =>
        txt.includes('export function computeInvoiceTotal(') &&
        txt.includes('return Math.round(subtotal * 100) / 100') &&
        txt.trim().endsWith('}'),
    },
    {
      lang: 'python',
      expectedEngines: ['ruff'],
      head: ['def audit_ledger(rows: list[dict[str, float]]) -> float:', '    if not rows:'].join(
        NL
      ),
      spill: [
        '        return 0.0',
        '    total = sum(r["amount"] for r in rows)',
        '    assert total >= 0',
        '    return total',
      ].join(NL),
      assertShape: (txt: string) =>
        txt.includes('def audit_ledger(') &&
        txt.includes('assert total >= 0') &&
        txt.trim().endsWith('return total'),
    },
    {
      lang: 'rust',
      expectedEngines: ['rustfmt'],
      head: [
        'pub fn normalize_code(input: &str) -> String {',
        '    let trimmed = input.trim();',
      ].join(NL),
      spill: ['    trimmed.to_uppercase()', '}'].join(NL),
      assertShape: (txt: string) =>
        txt.includes('pub fn normalize_code(input: &str) -> String {') &&
        txt.includes('trimmed.to_uppercase()') &&
        txt.trim().endsWith('}'),
    },
    {
      lang: 'go',
      expectedEngines: ['gofmt'],
      head: ['package main', 'func sumSlice(nums []int) int {', '\ttotal := 0'].join(NL),
      spill: ['\tfor _, n := range nums { total += n }', '\treturn total', '}'].join(NL),
      assertShape: (txt: string) =>
        txt.includes('package main') &&
        txt.includes('func sumSlice(nums []int) int {') &&
        txt.trim().endsWith('}'),
    },
    {
      lang: 'bash',
      expectedEngines: ['shfmt'],
      head: ['#!/usr/bin/env bash', 'deploy() {', '  set -euo pipefail'].join(NL),
      spill: ['  echo "target-ready"', '}'].join(NL),
      assertShape: (txt: string) =>
        txt.includes('#!/usr/bin/env bash') &&
        txt.includes('echo "target-ready"') &&
        txt.trim().endsWith('}'),
    },
    {
      lang: 'sql',
      expectedEngines: ['sleek', 'pg_format'],
      head: ['BEGIN;', 'SELECT company_name, total_eur FROM invoices WHERE meta = {'].join(NL),
      spill: ['  "paid": true', '}', 'ORDER BY total_eur DESC;', 'COMMIT;'].join(NL),
      assertShape: (txt: string) =>
        /SELECT/i.test(txt) && /ORDER BY/i.test(txt) && txt.trim().endsWith('COMMIT;'),
    },
    {
      lang: 'toml',
      expectedEngines: ['taplo'],
      head: [
        '[package]',
        'name = "vexel-demo"',
        '[dependencies.serde]',
        'version = "1.0"',
        'features = [',
        '  "serde",',
      ].join(NL),
      spill: ['  "tokio",', ']'].join(NL),
      assertShape: (txt: string) =>
        txt.includes('[package]') &&
        txt.includes('[dependencies.serde]') &&
        txt.includes('"tokio"') &&
        txt.trim().endsWith(']'),
    },
    {
      lang: 'cpp',
      expectedEngines: ['clang-format'],
      head: [
        '#include <vector>',
        'int accumulate_vec(const std::vector<int>& v) {',
        '  int s = 0;',
      ].join(NL),
      spill: ['  for (int x : v) s += x;', '  return s;', '}'].join(NL),
      assertShape: (txt: string) =>
        txt.includes('int accumulate_vec(') &&
        txt.includes('return s;') &&
        txt.trim().endsWith('}'),
    },
    {
      lang: 'terraform',
      expectedEngines: ['tofu', 'terraform'],
      head: ['resource "aws_s3_bucket" "audit" {', '  bucket = "vexel-audit-logs"'].join(NL),
      spill: ['  force_destroy = false', '}'].join(NL),
      assertShape: (txt: string) =>
        txt.includes('resource "aws_s3_bucket" "audit"') &&
        txt.includes('force_destroy = false') &&
        txt.trim().endsWith('}'),
    },
    {
      lang: 'lua',
      expectedEngines: ['stylua'],
      head: ['local cfg = {', '  enabled = true,'].join(NL),
      spill: ['  retries = 3,', '}'].join(NL),
      assertShape: (txt: string) =>
        txt.includes('local cfg = {') && txt.includes('retries = 3') && txt.trim().endsWith('}'),
    },
    {
      lang: 'zig',
      expectedEngines: ['zig'],
      head: ['pub fn add(a: i32, b: i32) i32 {', '    const res = a + b;'].join(NL),
      spill: ['    return res;', '}'].join(NL),
      assertShape: (txt: string) =>
        txt.includes('pub fn add(a: i32, b: i32) i32 {') && txt.trim().endsWith('}'),
    },
    {
      lang: 'nix',
      expectedEngines: ['alejandra', 'nixfmt'],
      head: ['{ pkgs ? import <nixpkgs> {} }:', 'pkgs.mkShell {', '  packages = ['].join(NL),
      spill: ['    pkgs.nodejs_22', '  ];', '}'].join(NL),
      assertShape: (txt: string) => txt.includes('pkgs.mkShell') && txt.trim().endsWith('}'),
    },
    {
      lang: 'ruby',
      expectedEngines: ['rubyfmt', 'standardrb', 'rubocop'],
      head: ['def format_price(cents)', '  opts = {'].join(NL),
      spill: [
        '    currency: "EUR",',
        '    amount: cents / 100.0',
        '  }',
        '  format("$%.2f", opts[:amount])',
        'end',
      ].join(NL),
      assertShape: (txt: string) =>
        txt.includes('def format_price(cents)') && txt.trim().endsWith('end'),
    },
  ]

  for (const tc of formatterCases) {
    const turnId = `turn-fmt-${tc.lang}`
    await page.evaluate(
      ({ turnId, lang, head, spill }) => {
        const main = document.querySelector('main')!
        const turn = document.createElement('div')
        turn.className = 'CKgc1d'
        turn.setAttribute('data-scope-id', 'turn')
        turn.setAttribute('data-hveid', turnId)
        turn.setAttribute('data-complete', 'true')

        const aimc = document.createElement('div')
        aimc.className = 'pWvJNd'
        aimc.setAttribute('data-subtree', 'aimc')

        const card = document.createElement('div')
        card.className = 'BpxUDf aiModeUiCodeBlock__Container'
        card.setAttribute('data-hveid', `card-${turnId}`)
        const header = document.createElement('div')
        header.className = 'GlO4G'
        header.textContent = lang
        const pre = document.createElement('pre')
        const code = document.createElement('code')
        code.textContent = head
        pre.appendChild(code)
        const footer = document.createElement('div')
        const btnWrap = document.createElement('div')
        const copyBtn = document.createElement('button')
        copyBtn.type = 'button'
        copyBtn.setAttribute('aria-label', 'Copy code')
        btnWrap.appendChild(copyBtn)
        footer.appendChild(btnWrap)
        card.append(header, pre, footer)

        const sib = document.createElement('div')
        sib.className = 'n6owBd awi2gc spilled-e2e'
        sib.setAttribute('data-sfc-cp', '')
        sib.innerHTML = spill.split(String.fromCharCode(10)).join('<br>')

        aimc.append(card, sib)
        turn.appendChild(aimc)
        main.appendChild(turn)
      },
      { turnId, lang: tc.lang, head: tc.head, spill: tc.spill }
    )

    const turnLoc = page.locator(`[data-hveid="${turnId}"]`)
    await turnLoc.locator('.spilled-e2e').waitFor({ state: 'hidden', timeout: 6000 })
    const badge = turnLoc.locator('[data-vexel-format-badge="true"]')
    await badge.waitFor({ state: 'attached', timeout: 6000 })
    if (strictFormatters) {
      await page
        .waitForFunction(
          (id) => {
            const el = document.querySelector(
              `[data-hveid="${id}"] [data-vexel-format-badge="true"]`
            )
            const txt =
              el?.shadowRoot?.querySelector('[data-vexel-pill-label="true"]')?.textContent ||
              el?.textContent ||
              ''
            return txt.length > 0 && !txt.includes(' · local · ')
          },
          turnId,
          { timeout: 15000 }
        )
        .catch(async (err) => {
          const cur = await badge
            .evaluate((el) => el.shadowRoot?.textContent || el.textContent || '')
            .catch(() => '<none>')
          console.error(`[e2e-fail] [${tc.lang}] badge="${cur}"`)
          throw err
        })
    } else {
      await page.waitForTimeout(350)
    }
    const badgeText = await badge.evaluate(
      (el) =>
        el.shadowRoot?.querySelector('[data-vexel-pill-label="true"]')?.textContent ||
        el.textContent ||
        ''
    )
    const codeText = (await turnLoc.locator('pre code').textContent()) || ''

    assert.ok(
      tc.assertShape(codeText),
      `[${tc.lang}] Formatted output failed shape assertion. Badge="${badgeText}" Code:` +
        NL +
        codeText
    )
    if (strictFormatters) {
      assert.ok(
        tc.expectedEngines.some((eng) => badgeText.includes(eng)),
        `[${tc.lang}] Expected one of native engines ${JSON.stringify(tc.expectedEngines)} in CI badge, got: "${badgeText}"`
      )
    }
    logStep(`  ✓ [${tc.lang}] badge="${badgeText.trim()}"`)
  }

  // Verify 3-state confidence badge + diagnostic popover + pinpoint line highlight on broken Rust syntax
  if (strictFormatters) {
    const brokenTurnId = 'turn-repair-syntax-err-e2e'
    await page.evaluate(
      ({ turnId }) => {
        const main = document.querySelector('main')
        if (!main) return
        const nl = String.fromCharCode(10)
        const turn = document.createElement('div')
        turn.className = 'CKgc1d'
        turn.setAttribute('data-scope-id', 'turn')
        turn.setAttribute('data-complete', 'true')
        turn.setAttribute('data-hveid', turnId)

        const aimc = document.createElement('div')
        aimc.className = 'pWvJNd'
        aimc.setAttribute('data-subtree', 'aimc')

        const card = document.createElement('div')
        card.setAttribute('data-hveid', turnId + '-card')
        const header = document.createElement('div')
        header.className = 'a2TNg'
        header.textContent = 'rust'
        const pre = document.createElement('pre')
        const code = document.createElement('code')
        code.className = 'language-rust'
        code.textContent = ['fn broken_demo() {', '    let ok_val = 42;'].join(nl)
        pre.appendChild(code)

        const footer = document.createElement('div')
        const btnWrap = document.createElement('div')
        const copyBtn = document.createElement('button')
        copyBtn.type = 'button'
        copyBtn.setAttribute('aria-label', 'Copy code')
        btnWrap.appendChild(copyBtn)
        footer.appendChild(btnWrap)
        card.append(header, pre, footer)

        const sib = document.createElement('div')
        sib.className = 'n6owBd awi2gc spilled-e2e'
        sib.setAttribute('data-sfc-cp', '')
        sib.innerHTML = ['let bad_expr = ;', '}'].join('<br>')

        aimc.append(card, sib)
        turn.appendChild(aimc)
        main.appendChild(turn)
      },
      { turnId: brokenTurnId }
    )

    const brokenTurnLoc = page.locator(`[data-hveid="${brokenTurnId}"]`)
    await brokenTurnLoc.locator('.spilled-e2e').waitFor({ state: 'hidden', timeout: 6000 })
    const errBadge = brokenTurnLoc.locator('[data-vexel-format-badge="true"]')
    await errBadge.waitFor({ state: 'attached', timeout: 6000 })
    await page.waitForFunction(
      (id) => {
        const el = document.querySelector(`[data-hveid="${id}"] [data-vexel-format-badge="true"]`)
        const txt =
          el?.shadowRoot?.querySelector('[data-vexel-pill-label="true"]')?.textContent || ''
        return /Check syntax|Vérifier la syntaxe/.test(txt) && /L\d+/.test(txt)
      },
      brokenTurnId,
      { timeout: 12000 }
    )

    const markerLine = await brokenTurnLoc
      .locator('[data-vexel-error-line-marker="true"]')
      .getAttribute('data-line')
    assert.ok(
      markerLine && Number(markerLine) >= 1,
      'Pinpoint amber error line marker must be mounted'
    )

    const popoverOpened = await errBadge.evaluate((el) => {
      const sr = el.shadowRoot
      const pill = sr?.querySelector<HTMLButtonElement>('button')
      pill?.click()
      const portalId = el.getAttribute('data-vexel-popover-id')
      const portal = portalId
        ? document.getElementById(portalId)
        : document.querySelector('[data-vexel-diag-portal="true"]')
      const pop = portal?.shadowRoot?.querySelector<HTMLElement>('[data-vexel-diag-popover="true"]')
      return Boolean(
        pop && pop.style.display === 'flex' && (pop.textContent || '').includes('rustfmt')
      )
    })
    assert.equal(
      popoverOpened,
      true,
      'Clicking amber Check syntax pill must open rustfmt diagnostic popover'
    )
    logStep(
      `  ✓ [rust:syntax_error] pinpoint marker at line ${markerLine} & diagnostic popover verified`
    )
  }

  logStep(
    'Stage 6: Zero MAIN-world fetch/XHR monkey-patching & passive PerformanceObserver repair trigger'
  )
  {
    const nativeGlobalsIntact = await page.evaluate(() => {
      const fetchSrc = Function.prototype.toString.call(window.fetch)
      const xhrSendSrc = Function.prototype.toString.call(XMLHttpRequest.prototype.send)
      return fetchSrc.includes('[native code]') && xhrSendSrc.includes('[native code]')
    })
    assert.equal(
      nativeGlobalsIntact,
      true,
      'window.fetch and XMLHttpRequest.prototype.send must remain untouched [native code] in MAIN world'
    )

    await page.route('**/async/vexel-hook-stream*', async (route) => {
      await new Promise((r) => setTimeout(r, 120))
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: '{"part":1}\n{"part":2}\n',
      })
    })

    const streamTurnId = 'e2e-stream-hook-turn'
    const streamReadDone = await page.evaluate(async (id) => {
      const r = await fetch('/async/vexel-hook-stream')
      const txt = await r.text()

      const main = document.querySelector('main')!
      const turn = document.createElement('div')
      turn.className = 'CKgc1d'
      turn.setAttribute('data-scope-id', 'turn')
      turn.setAttribute('data-hveid', id)
      turn.setAttribute('data-complete', 'true')

      const aimc = document.createElement('div')
      aimc.className = 'pWvJNd'
      aimc.setAttribute('data-subtree', 'aimc')

      const card = document.createElement('div')
      card.className = 'BpxUDf aiModeUiCodeBlock__Container'
      card.setAttribute('data-hveid', `card-${id}`)
      const header = document.createElement('div')
      header.className = 'GlO4G'
      header.textContent = 'typescript'
      const pre = document.createElement('pre')
      const code = document.createElement('code')
      const fillerLines = Array.from(
        { length: 95 },
        (_, idx) => `  // stream hook payload padding line ${idx + 1}: x = ${idx * 3}`
      )
      code.textContent = [
        'export function streamHookCalc(n: number): number {',
        ...fillerLines,
        '  const doubled = n * 2',
      ].join(String.fromCharCode(10))
      pre.appendChild(code)
      const footer = document.createElement('div')
      const btnWrap = document.createElement('div')
      const copyBtn = document.createElement('button')
      copyBtn.type = 'button'
      copyBtn.setAttribute('aria-label', 'Copy code')
      btnWrap.appendChild(copyBtn)
      footer.appendChild(btnWrap)
      card.append(header, pre, footer)

      const sib = document.createElement('div')
      sib.className = 'n6owBd awi2gc spilled-stream-e2e'
      sib.setAttribute('data-sfc-cp', '')
      sib.innerHTML = ['  return doubled + 1', '}'].join('<br>')

      aimc.append(card, sib)
      turn.appendChild(aimc)
      main.appendChild(turn)

      return txt.includes('"part":1') && txt.includes('"part":2')
    }, streamTurnId)
    assert.equal(streamReadDone, true, 'Native fetch stream must remain intact')

    const streamTurnLoc = page.locator(`[data-hveid="${streamTurnId}"]`)
    await streamTurnLoc.locator('.spilled-stream-e2e').waitFor({ state: 'hidden', timeout: 6000 })
    await streamTurnLoc.locator('[data-vexel-format-badge="true"]').waitFor({
      state: 'attached',
      timeout: 8000,
    })

    logStep(
      '  ✓ Native fetch/XHR verified intact & passive PerformanceObserver repair trigger succeeded'
    )
  }

  console.log(
    '✓ All full-pyramid Vexel E2E assertions (including real disk write, paste-to-file, .md export & passive resource observer) passed!'
  )
} finally {
  await context?.close().catch(() => {})
  bridgeProc?.kill('SIGTERM')
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.rmSync(workspaceDir, { recursive: true, force: true })
  fs.rmSync(skillsDir, { recursive: true, force: true })
}
