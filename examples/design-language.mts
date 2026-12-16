/**
 * M182 example — the design language v2 seams (icons, states, microcopy).
 *
 * Walks what M182 consolidates, dependency-free (linkedom supplies the
 * DOM realm the builders construct against): the icon catalog as the
 * single source (the 17 inventoried Lucide glyphs moved verbatim from
 * the extension), the ONE sprite document with a symbol per icon and the
 * <use> render path (features stop inlining shapes), the consistency
 * audit ("Consistent iconography across surfaces." as code), the
 * empty/error/success state illustrations drawn from the same vocabulary
 * (stroke = currentColor, caller-localized labels), and the microcopy
 * lint over a multilingual copy sweep (script-aware rules, brand-voice
 * swaps, per-kind budgets).
 *
 * Run: node examples/design-language.mts
 */
import { parseHTML } from 'linkedom'

const dom = parseHTML('<html><head></head><body><main></main></body></html>')
;(globalThis as Record<string, unknown>).document = dom.document

const {
  ICON_NAMES,
  auditIconSprite,
  createIcon,
  createStateIllustration,
  iconSymbolId,
  iconUse,
  mountIconSprite,
  lintMicrocopy,
  MICROCOPY_KIND_BUDGETS,
} = await import('../packages/ui/src/index.ts')

// 1. The single catalog — every glyph the five extension consumers use.
console.log('Icon catalog (' + ICON_NAMES.length + ' glyphs): ' + ICON_NAMES.join(', '))

// 2. The one sprite: one symbol per icon, mounted idempotently.
const sprite = mountIconSprite(dom.document.body)
console.log(
  'Sprite mounted: ' +
    sprite.querySelectorAll('symbol').length +
    ' symbols, first id ' +
    iconSymbolId(ICON_NAMES[0])
)
const again = mountIconSprite(dom.document.body)
console.log('Second mount is idempotent: ' + (again === sprite))

// 3. The tree-shaken render: a <use> reference, no shapes in the chunk.
const use = iconUse('check', 14)
console.log('iconUse(check) → ' + use.querySelector('use')?.getAttribute('href'))

// 4. The consistency audit — the acceptance criterion as code.
const audit = auditIconSprite()
console.log(
  'Sprite audit: icons ' + audit.icons + ', symbols ' + audit.symbols + ', ok ' + audit.ok
)

// 5. The per-icon builder keeps its contract (same shapes, shared source).
const icon = createIcon('copy', 13)
console.log(
  'createIcon(copy): viewBox ' +
    icon.getAttribute('viewBox') +
    ', stroke ' +
    icon.getAttribute('stroke')
)

// 6. The state illustrations: same vocabulary, caller-localized labels.
for (const id of ['empty', 'error', 'success']) {
  const illo = createStateIllustration(id, {
    label: id === 'empty' ? 'No saved threads yet' : undefined,
  })
  console.log(
    'illustration ' +
      id.padEnd(7) +
      ' → ' +
      (illo.getAttribute('role') === 'img'
        ? 'role=img "' + illo.getAttribute('aria-label') + '"'
        : 'decorative (aria-hidden)') +
      ', stroke ' +
      illo.getAttribute('stroke')
  )
}

// 7. The microcopy lint over a multilingual sweep.
const entries = [
  { id: 'btn.save', text: 'Save to workspace', kind: 'button', locale: 'en' },
  { id: 'btn.legacy', text: 'Utilize this feature.', kind: 'button', locale: 'en' },
  { id: 'helper.intro', text: 'Duplicate threads merge by hash.', kind: 'helper', locale: 'en' },
  { id: 'btn.save.ja', text: '保存する', kind: 'button', locale: 'ja' },
  { id: 'btn.save.ar', text: 'حفظ إلى مساحة العمل', kind: 'button', locale: 'ar' },
  { id: 'helper.gap.ar', text: 'لا توجد نتائج', kind: 'helper', locale: 'ar' },
]
console.log('Microcopy lint (budgets ' + JSON.stringify(MICROCOPY_KIND_BUDGETS) + '):')
for (const v of lintMicrocopy(entries)) {
  console.log('  [' + v.rule + '] ' + v.id + ' (' + v.locale + '): ' + v.detail)
}
