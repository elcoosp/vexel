/**
 * Fill the M31 accessibility translations (thread-rail skip link, palette
 * back-to-skills pill) into every non-source catalog (AGENTS.md §4: update
 * all locale .po files so i18n:check reports zero missing translations).
 * Idempotent: only `msgstr ""` entries are replaced, never existing
 * translations.
 *
 * Run: node scripts/fill-m31-translations.ts
 */
import fs from 'node:fs'
import path from 'node:path'

const LOCALES_DIR = new URL('../packages/extension/src/locales', import.meta.url).pathname

/** msgid -> { locale -> msgstr } */
const T: Record<string, Record<string, string>> = {
  'Skip turn navigation': {
    de: 'Turnenavigation überspringen',
    es: 'Omitir navegación de turnos',
    fr: 'Ignorer la navigation des tours',
    ja: 'ターン移動をスキップ',
    ko: '턴 탐색 건너뛰기',
    'pt-BR': 'Pular navegação de turnos',
    'zh-CN': '跳过回合导航',
    'zh-TW': '跳過回合導航',
  },
  'Back to skills': {
    de: 'Zurück zu Skills',
    es: 'Volver a Skills',
    fr: 'Retour aux skills',
    ja: 'スキルに戻る',
    ko: '스킬로 돌아가기',
    'pt-BR': 'Voltar para as skills',
    'zh-CN': '返回技能',
    'zh-TW': '返回技能',
  },
}

let filled = 0
for (const locale of fs.readdirSync(LOCALES_DIR)) {
  const poPath = path.join(LOCALES_DIR, locale, 'messages.po')
  if (!fs.existsSync(poPath)) continue
  if (locale === 'en') continue // source catalog keeps the msgid text
  let po = fs.readFileSync(poPath, 'utf8')
  for (const [msgid, translations] of Object.entries(T)) {
    const target = translations[locale]
    if (!target) continue
    const re = new RegExp(
      '(msgid "' + msgid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"\\nmsgstr )"([^"]*)"',
      'm'
    )
    const match = re.exec(po)
    if (!match) continue
    // Idempotent: never overwrite an existing non-empty translation.
    if (match[2] !== '') continue
    po = po.replace(re, '$1"' + target + '"')
    filled++
  }
  fs.writeFileSync(poPath, po)
}
console.log('M31 translations filled: ' + String(filled))
