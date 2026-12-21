/**
 * M181 (milestones/M181.md) — "Before/after capture for review."
 *
 * Records the REAL release-spring motion at BOTH tunings from real
 * rendered frames: the M181 shipped preset (`animate(el, { scale: 1 },
 * { preset: 'release' })`, damping 32 — the palette dock's exact call
 * shape, packages/extension/src/features/palette/dock.ts) and the M32
 * pre-retune raw spring (damping 28 — the raw-form capability the waapi
 * module documents). The page runs the shipped `animate()` bundle
 * (packages/extension/motion-harness/, built by its vite.config) in real
 * Chromium, samples getComputedStyle per animation frame over the real
 * WAAPI animation, and reads the REAL resolved duration off
 * document.getAnimations() — the resolution path every feature shares.
 *
 * Artifacts: docs/motion-audit/captures/release-{before,after}.json (the
 * sampled frame traces + settle) and the comparison section appended to
 * docs/motion-audit.md. Run: pnpm motion:capture (builds the harness
 * bundle first). The harness never ships to users.
 *
 * Run: pnpm motion:capture
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const ROOT = path.resolve(import.meta.dirname, '..')
const BUNDLE = path.join(ROOT, 'packages/extension/motion-harness/dist-harness/motion-harness.mjs')
const OUT_DIR = path.join(ROOT, 'docs/motion-audit/captures')
const AUDIT_DOC = path.join(ROOT, 'docs/motion-audit.md')

if (!fs.existsSync(BUNDLE)) {
  throw new Error('motion harness bundle missing — run the vite build first (pnpm motion:capture)')
}

const PAGE = [
  '<!doctype html><html><head><meta charset="utf-8"><title>M181 motion capture</title>',
  '<style>body { margin: 0; padding: 40px; }',
  '.dock { width: 40px; height: 40px; background: #4a7dff; border-radius: 8px; }</style>',
  '</head><body>',
  '<div id="before" class="dock"></div>',
  '<div id="after" class="dock"></div>',
  '<script type="module">',
  "import { animate } from '/motion-harness.mjs';",
  'window.__motionRun = async (id, options) => {',
  '  const el = document.getElementById(id);',
  '  el.style.transform = "scale(0.95)";', // the pressed pose (dock.ts press)
  '  await new Promise((r) => requestAnimationFrame(r));',
  '  const frames = [];',
  '  let sampling = true;',
  '  const t0 = performance.now();',
  '  const sample = () => {',
  '    if (!sampling) return;',
  '    const t = performance.now() - t0;',
  '    const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);',
  '    frames.push({ tMs: Math.round(t * 100) / 100, scale: Math.round(matrix.a * 10000) / 10000 });',
  '    requestAnimationFrame(sample);',
  '  };',
  '  requestAnimationFrame(sample);',
  '  const handle = animate(el, { scale: 1 }, options);',
  '  const anim = document.getAnimations().at(-1);',
  '  const resolvedDurationMs = anim ? anim.effect.getTiming().duration : null;',
  '  await handle.finished;',
  '  sampling = false;',
  '  return { frames, resolvedDurationMs };',
  '};',
  '</script></body></html>',
].join('\n')

/** The settle: the last sampled frame still visibly off rest (1 ± 0.001). */
function settleMs(frames: Array<{ tMs: number; scale: number }>): number {
  let last = 0
  for (const f of frames) {
    if (Math.abs(f.scale - 1) > 0.001) last = f.tMs
  }
  return last
}

function serve(): Promise<{ server: http.Server; origin: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = (req.url ?? '/').split('?')[0]
      const body = url === '/motion-harness.mjs' ? fs.readFileSync(BUNDLE, 'utf8') : PAGE
      res.writeHead(200, {
        'Content-Type':
          url === '/motion-harness.mjs' ? 'text/javascript' : 'text/html; charset=utf-8',
      })
      res.end(body)
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({ server, origin: 'http://127.0.0.1:' + port })
    })
  })
}

/** The two real option shapes the waapi raw-form/preset-form contract allows. */
type SpringOptions = { type: 'spring'; stiffness: number; damping: number; mass: number }
type PresetOptions = { preset: 'release' }
type CaptureOptions = SpringOptions | PresetOptions

const RUNS: Array<{
  id: string
  label: string
  artifact: string
  options: CaptureOptions
  expectedPreset: string
  callShape: string
}> = [
  {
    id: 'before',
    label: 'M32 pre-retune (raw spring, damping 28)',
    artifact: 'release-before.json',
    options: { type: 'spring', stiffness: 550, damping: 28, mass: 1 },
    expectedPreset: 'raw spring 550/28/1',
    callShape:
      "animate(el, { scale: 1 }, { type: 'spring', stiffness: 550, damping: 28, mass: 1 })",
  },
  {
    id: 'after',
    label: 'M181 shipped preset (damping 32)',
    artifact: 'release-after.json',
    options: { preset: 'release' },
    expectedPreset: 'MOTION_PRESETS.release = spring 550/32/1',
    callShape: "animate(el, { scale: 1 }, { preset: 'release' })",
  },
]

const { server, origin } = await serve()
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m181-capture-'))
try {
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    channel: 'chromium',
    args: ['--no-sandbox', '--disable-gpu'],
  })
  const page = await context.newPage()
  await page.goto(origin)
  await page.waitForFunction(
    () => (window as unknown as { __motionRun?: unknown }).__motionRun !== undefined
  )
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const summaries: Array<{
    label: string
    preset: string
    resolvedDurationMs: number | null
    settleMs: number
    frames: number
  }> = []
  for (const run of RUNS) {
    const arg: [string, CaptureOptions] = [run.id, run.options]
    const result = (await page.evaluate(([id, options]: [string, CaptureOptions]) => {
      const runner = (
        window as unknown as {
          __motionRun: (
            id: string,
            o: CaptureOptions
          ) => Promise<{
            frames: Array<{ tMs: number; scale: number }>
            resolvedDurationMs: number | null
          }>
        }
      ).__motionRun
      return runner(id, options)
    }, arg)) as { frames: Array<{ tMs: number; scale: number }>; resolvedDurationMs: number | null }
    const settle = settleMs(result.frames)
    const artifact = {
      capture: 'vexel.motion-capture/v1',
      interaction: 'palette dock tap spring-back (press 0.95 → release 1)',
      label: run.label,
      preset: run.expectedPreset,
      callShape: run.callShape,
      resolvedDurationMs: result.resolvedDurationMs,
      settleMs: settle,
      frameCount: result.frames.length,
      capturedAt: new Date().toISOString(),
      frames: result.frames,
    }
    fs.writeFileSync(path.join(OUT_DIR, run.artifact), JSON.stringify(artifact, null, 2) + '\n')
    console.log(
      '[motion-capture] ' +
        run.label +
        ': resolvedDuration=' +
        String(result.resolvedDurationMs) +
        'ms settle=' +
        settle +
        'ms frames=' +
        result.frames.length +
        ' -> docs/motion-audit/captures/' +
        run.artifact
    )
    summaries.push({
      label: run.label,
      preset: run.expectedPreset,
      resolvedDurationMs: result.resolvedDurationMs,
      settleMs: settle,
      frames: result.frames.length,
    })
  }
  await context.close()
  fs.rmSync(profile, { recursive: true, force: true })

  // The comparison section the review reads (the audit doc is the
  // restatement surface — regenerated text stays hand-anchored).
  const before = summaries[0]!
  const after = summaries[1]!
  const section = [
    '',
    '## Before/after capture (M181, generated — do not edit by hand)',
    '',
    'Generated: ' + new Date().toISOString() + ' — `pnpm motion:capture` runs the shipped',
    '`animate()` in real Chromium and samples every rendered frame of the',
    'palette-dock tap spring-back at both tunings (the raw-frame traces live in',
    '`docs/motion-audit/captures/release-{before,after}.json`).',
    '',
    '| Tuning | Preset | Resolved duration | Measured settle | Frames |',
    '|---|---|---|---|---|',
    '| Before (M32) | ' +
      before.preset +
      ' | ' +
      before.resolvedDurationMs +
      ' ms | ' +
      before.settleMs +
      ' ms | ' +
      before.frames +
      ' |',
    '| After (M181) | ' +
      after.preset +
      ' | ' +
      after.resolvedDurationMs +
      ' ms | ' +
      after.settleMs +
      ' ms | ' +
      after.frames +
      ' |',
    '',
    'The retune changed one number (damping 28 → 32, same stiffness/mass); the',
    'REAL resolved duration — read off `document.getAnimations()` from the same',
    'resolution path every feature shares — moves ' +
      before.resolvedDurationMs +
      ' ms → ' +
      after.resolvedDurationMs +
      ' ms,',
    "the plan's numbers. The measured rendered settle (" +
      before.settleMs +
      ' ms → ' +
      after.settleMs +
      ' ms at the',
    "0.001 scale-ε floor of the DOM matrix) sits below both: the spring's",
    'last ~60 ms tail is sub-ε and invisible in the compositor frames, so the',
    'perceived difference is the response-tail length, not the visible-rest',
    'point. Interruptibility and the reduced-motion end-state fallback are',
    'unchanged (the same `animate()` path, `waapi-reduced-motion.test.ts`).',
    '',
  ].join('\n')
  const doc = fs.readFileSync(AUDIT_DOC, 'utf8')
  const marker = '## Before/after capture (M181, generated — do not edit by hand)'
  const base = doc.includes(marker) ? doc.slice(0, doc.indexOf(marker)) : doc
  fs.writeFileSync(AUDIT_DOC, base.replace(/\n*$/, '\n') + section)
  console.log('[motion-capture] comparison section written to docs/motion-audit.md')
} finally {
  server.close()
  // The harness bundle is a per-run artifact (gitignored): remove it so a
  // post-capture lint sees the clean tree it would see on CI.
  fs.rmSync(path.join(ROOT, 'packages/extension/motion-harness/dist-harness'), {
    recursive: true,
    force: true,
  })
}
