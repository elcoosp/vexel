/**
 * M53 example — Code block toolbar: copy variants, per-language prefs
 * and the shadow-root attach.
 *
 *   "Copy variants: raw, formatted (if available), as Markdown fence,
 *    with filename header."
 *   "Wrap/collapse/line numbers persisted per language."
 *   "All actions keyboard accessible."
 *   "Copy output byte-exact per mode." (acceptance criterion)
 *   "No duplicate toolbars after repair re-render." (acceptance
 *    criterion)
 *
 * Walks the pure seams in plain node — NO extension runtime, NO real
 * clipboard (the write seam is injected) — and a linkedom attach for
 * the shadow-root structure:
 * 1. the copy variants — byte-exactness per mode, the collision-safe
 *    fence, the registry-driven path header,
 * 2. the per-language prefs — isolation, bounded map,
 * 3. the attach — one guarded shadow host per card, re-attach is a
 *    no-op, the keyboard surface is real buttons in DOM order.
 *
 * Run: node examples/code-toolbar.mts
 */
import { parseHTML } from 'linkedom'
import { buildCopyVariants } from '../packages/extension/src/features/code-toolbar/variants.ts'
import {
  patchPrefs,
  prefsForLanguage,
  LANGUAGE_CAP,
  type ToolbarPrefsMap,
} from '../packages/extension/src/features/code-toolbar/prefs.ts'
import { attachCodeToolbarCore } from '../packages/extension/src/features/code-toolbar/toolbar-core.ts'

const nl = '\n'
const SOURCE = ['def run(items):', '    return [format(i) for i in items]'].join(nl)

console.log('1. the copy variants — byte-exact per mode')
{
  const variants = buildCopyVariants({
    source: SOURCE,
    lang: 'python',
    path: 'repair/app.py',
    formatted: undefined,
  })
  for (const v of variants) {
    const exact = v.id === 'raw' ? v.text === SOURCE : v.text.includes(SOURCE.slice(0, 20))
    console.log(
      '   ' + v.id.padEnd(12) + ' ' + String(v.text.length) + ' chars, exact seam=' + String(exact)
    )
  }
  const fenced = buildCopyVariants({ source: SOURCE, lang: 'python' }).find(
    (v) => v.id === 'fence'
  )!
  console.log('   fence: ' + JSON.stringify(fenced.text))
  const withPath = buildCopyVariants({
    source: SOURCE,
    lang: 'python',
    path: 'repair/app.py',
  }).find((v) => v.id === 'path-header')!
  console.log('   path-header first line: ' + JSON.stringify(withPath.text.split(nl)[0]))
  // A language without any comment syntax gets no path-header variant.
  const jsonVariants = buildCopyVariants({ source: '{}', lang: 'json', path: 'a.json' })
  console.log('   json variants: ' + jsonVariants.map((v) => v.id).join(', '))
}

console.log('2. the per-language prefs — isolated, bounded')
{
  let map: ToolbarPrefsMap = patchPrefs({}, 'python', { wrap: true })
  map = patchPrefs(map, 'go', { lineNumbers: true })
  console.log('   python: ' + JSON.stringify(prefsForLanguage(map, 'python')))
  console.log('   go:     ' + JSON.stringify(prefsForLanguage(map, 'go')))
  console.log('   rust:   ' + JSON.stringify(prefsForLanguage(map, 'rust')) + ' (defaults)')
  console.log('   language cap: ' + String(LANGUAGE_CAP))
}

console.log('3. the attach — one guarded shadow host, no duplicates')
{
  const { document } = parseHTML('<!doctype html><html><head></head><body></body></html>')
  const card = document.createElement('div')
  const pre = document.createElement('pre')
  const code = document.createElement('code')
  code.textContent = SOURCE
  pre.appendChild(code)
  card.appendChild(pre)
  document.body.appendChild(card)

  const saved: ToolbarPrefsMap[] = []
  attachCodeToolbarCore(card, {
    lang: 'python',
    path: 'repair/app.py',
    getSource: () => SOURCE,
    writeText: () => undefined,
    loadPrefs: () => ({}),
    savePrefs: (map) => {
      saved.push(map)
    },
    labels: {
      actions: 'Code block actions',
      copyRaw: 'Copy',
      copyFence: 'Copy as Markdown',
      copyPath: 'Copy with path',
      wrap: 'Wrap lines',
      collapse: 'Collapse',
      lineNumbers: 'Line numbers',
      saveSnippet: 'Save snippet',
    },
  })
  attachCodeToolbarCore(card, {
    lang: 'python',
    getSource: () => SOURCE,
    labels: {
      actions: 'x',
      copyRaw: 'x',
      copyFence: 'x',
      copyPath: 'x',
      wrap: 'x',
      collapse: 'x',
      lineNumbers: 'x',
      saveSnippet: 'x',
    },
  })
  const hosts = card.querySelectorAll('[data-vexel-code-toolbar="1"]')
  console.log(
    '   hosts after attach + re-attach: ' + String(hosts.length) + ' (the M53 no-duplicate AC)'
  )
  const root = hosts[0].shadowRoot!
  const actions = Array.from(root.querySelectorAll('[role="toolbar"] button')).map((b) =>
    b.getAttribute('data-act')
  )
  console.log('   toolbar actions: ' + actions.join(', '))
  root.querySelector<HTMLButtonElement>('[data-act="wrap"]')!.click()
  console.log(
    '   after wrap click: pre.whiteSpace=' +
      JSON.stringify(pre.style.whiteSpace) +
      ', saved=' +
      JSON.stringify(saved[0]?.python)
  )
  root.querySelector<HTMLButtonElement>('[data-act="line-numbers"]')!.click()
  const gutter = root.querySelector('[data-vx-gutter]')
  console.log('   gutter cells: ' + String(gutter?.textContent?.trim().split(nl).length))
}
