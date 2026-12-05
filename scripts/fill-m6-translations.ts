/**
 * Fill the M6 kill-switch translations (options page + popup feature
 * toggles) into every non-source catalog (AGENTS.md §4: update all locale
 * .po files so i18n:check reports zero missing translations). Idempotent:
 * only `msgstr ""` entries are replaced, never existing translations.
 *
 * Run: node scripts/fill-m6-translations.ts
 */
import fs from 'node:fs'
import path from 'node:path'

const LOCALES_DIR = new URL('../packages/extension/src/locales', import.meta.url).pathname

/** msgid -> { locale -> msgstr } */
const T: Record<string, Record<string, string>> = {
  Features: {
    de: 'Funktionen',
    es: 'Funciones',
    fr: 'Fonctionnalités',
    ja: '機能',
    ko: '기능',
    'pt-BR': 'Recursos',
    'zh-CN': '功能',
    'zh-TW': '功能',
  },
  'Paste interception': {
    de: 'Einfügen abfangen',
    es: 'Intercepción de pegados',
    fr: 'Interception des collages',
    ja: 'ペーストの取り込み',
    ko: '붙여넣기 가로채기',
    'pt-BR': 'Interceptação de colagem',
    'zh-CN': '粘贴拦截',
    'zh-TW': '貼上攔截',
  },
  'Command palette': {
    de: 'Befehlspalette',
    es: 'Paleta de comandos',
    fr: 'Palette de commandes',
    ja: 'コマンドパレット',
    ko: '명령 팔레트',
    'pt-BR': 'Paleta de comandos',
    'zh-CN': '命令面板',
    'zh-TW': '命令面板',
  },
  'Save code to file': {
    de: 'Code in Datei speichern',
    es: 'Guardar código en archivo',
    fr: 'Enregistrer le code dans un fichier',
    ja: 'コードをファイルに保存',
    ko: '코드를 파일로 저장',
    'pt-BR': 'Salvar código em arquivo',
    'zh-CN': '代码保存为文件',
    'zh-TW': '程式碼儲存為檔案',
  },
  'Thread export & TOC': {
    de: 'Thread-Export & Inhaltsverzeichnis',
    es: 'Exportación de hilos y índice',
    fr: 'Export de fil et sommaire',
    ja: 'スレッド書き出しと目次',
    ko: '스레드 내보내기 및 목차',
    'pt-BR': 'Exportação de conversas e sumário',
    'zh-CN': '会话导出与目录',
    'zh-TW': '會話匯出與目錄',
  },
  'Instant preview cache': {
    de: 'Sofortige Vorschau (Cache)',
    es: 'Caché de vista previa instantánea',
    fr: 'Cache de l’aperçu instantané',
    ja: 'インスタントプレビューのキャッシュ',
    ko: '인스턴트 미리보기 캐시',
    'pt-BR': 'Cache de pré-visualização instantânea',
    'zh-CN': '即时预览缓存',
    'zh-TW': '即時預覽快取',
  },
  'First-run onboarding': {
    de: 'Erstes-Onboarding',
    es: 'Guía de primera ejecución',
    fr: 'Tutoriel de première utilisation',
    ja: '初回オンボーディング',
    ko: '첫 실행 안내',
    'pt-BR': 'Onboarding da primeira execução',
    'zh-CN': '首次使用引导',
    'zh-TW': '首次使用引導',
  },
  'Recent files cache': {
    de: 'Cache der zuletzt verwendeten Dateien',
    es: 'Caché de archivos recientes',
    fr: 'Cache des fichiers récents',
    ja: '最近のファイルのキャッシュ',
    ko: '최근 파일 캐시',
    'pt-BR': 'Cache de arquivos recentes',
    'zh-CN': '最近文件缓存',
    'zh-TW': '最近檔案快取',
  },
}

const locales = fs
  .readdirSync(LOCALES_DIR)
  .filter((d) => fs.statSync(path.join(LOCALES_DIR, d)).isDirectory())

for (const locale of locales) {
  const file = path.join(LOCALES_DIR, locale, 'messages.po')
  if (!fs.existsSync(file)) continue
  let text = fs.readFileSync(file, 'utf8')
  let filled = 0
  for (const [msgid, translations] of Object.entries(T)) {
    const translation = translations[locale]
    if (!translation) continue
    const needle = 'msgid "' + msgid + '"\nmsgstr ""'
    const replacement = 'msgid "' + msgid + '"\nmsgstr "' + translation + '"'
    if (text.includes(needle)) {
      text = text.replace(needle, replacement)
      filled++
    }
  }
  fs.writeFileSync(file, text)
  console.log(locale.padEnd(6), 'filled', filled, 'translations')
}
console.log('done')
