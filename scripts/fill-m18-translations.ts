/**
 * Fill the M18 secret-scan translations (attach findings dialog, paste and
 * export scan toasts) into every non-source catalog (AGENTS.md §4: update
 * all locale .po files so i18n:check reports zero missing translations).
 * Idempotent: only `msgstr ""` entries are replaced, never existing
 * translations.
 *
 * Run: node scripts/fill-m18-translations.ts
 */
import fs from 'node:fs'
import path from 'node:path'

const LOCALES_DIR = new URL('../packages/extension/src/locales', import.meta.url).pathname

/** msgid -> { locale -> msgstr } */
const T: Record<string, Record<string, string>> = {
  'Attach anyway': {
    de: 'Trotzdem anhängen',
    es: 'Adjuntar de todas formas',
    fr: 'Joindre quand même',
    ja: 'それでも添付',
    ko: '그래도 첨부',
    'pt-BR': 'Anexar mesmo assim',
    'zh-CN': '仍然附加',
    'zh-TW': '仍然附加',
  },
  'Attach redacted': {
    de: 'Redigiert anhängen',
    es: 'Adjuntar con censura',
    fr: 'Joindre la version expurgée',
    ja: 'マスクして添付',
    ko: '가려서 첨부',
    'pt-BR': 'Anexar com censura',
    'zh-CN': '脱敏后附加',
    'zh-TW': '遮蔽後附加',
  },
  'Never for this file': {
    de: 'Nie für diese Datei',
    es: 'Nunca para este archivo',
    fr: 'Jamais pour ce fichier',
    ja: 'このファイルでは今後しない',
    ko: '이 파일에서는 다시 묻지 않기',
    'pt-BR': 'Nunca para este arquivo',
    'zh-CN': '此文件不再提醒',
    'zh-TW': '此檔案不再提醒',
  },
  'Possible secrets detected': {
    de: 'Mögliche Geheimnisse erkannt',
    es: 'Posibles secretos detectados',
    fr: 'Secrets potentiels détectés',
    ja: '機密情報の可能性を検出',
    ko: '비밀 정보가 감지되었습니다',
    'pt-BR': 'Possíveis segredos detectados',
    'zh-CN': '检测到疑似机密信息',
    'zh-TW': '偵測到疑似機密資訊',
  },
  'Possible secrets detected: {0}': {
    de: 'Mögliche Geheimnisse erkannt: {0}',
    es: 'Posibles secretos detectados: {0}',
    fr: 'Secrets potentiels détectés : {0}',
    ja: '機密情報の可能性を検出: {0}',
    ko: '비밀 정보가 감지되었습니다: {0}',
    'pt-BR': 'Possíveis segredos detectados: {0}',
    'zh-CN': '检测到疑似机密信息：{0}',
    'zh-TW': '偵測到疑似機密資訊：{0}',
  },
  'Send blocked — possible secrets: {0}': {
    de: 'Senden blockiert — mögliche Geheimnisse: {0}',
    es: 'Envío bloqueado — posibles secretos: {0}',
    fr: 'Envoi bloqué — secrets potentiels : {0}',
    ja: '送信をブロック — 機密情報の可能性: {0}',
    ko: '전송 차단 — 비밀 정보 가능성: {0}',
    'pt-BR': 'Envio bloqueado — possíveis segredos: {0}',
    'zh-CN': '发送已阻止 — 疑似机密信息：{0}',
    'zh-TW': '傳送已封鎖 — 疑似機密資訊：{0}',
  },
  'Export blocked — possible secrets: {0}': {
    de: 'Export blockiert — mögliche Geheimnisse: {0}',
    es: 'Exportación bloqueada — posibles secretos: {0}',
    fr: 'Export bloqué — secrets potentiels : {0}',
    ja: 'エクスポートをブロック — 機密情報の可能性: {0}',
    ko: '내보내기 차단 — 비밀 정보 가능성: {0}',
    'pt-BR': 'Exportação bloqueada — possíveis segredos: {0}',
    'zh-CN': '导出已阻止 — 疑似机密信息：{0}',
    'zh-TW': '匯出已封鎖 — 疑似機密資訊：{0}',
  },
  'Export redacted: {0}': {
    de: 'Export redigiert: {0}',
    es: 'Exportación censurada: {0}',
    fr: 'Export expurgé : {0}',
    ja: 'マスクしてエクスポート: {0}',
    ko: '가려서 내보냄: {0}',
    'pt-BR': 'Exportação com censura: {0}',
    'zh-CN': '脱敏后导出：{0}',
    'zh-TW': '遮蔽後匯出：{0}',
  },
  'line {0}:{1}': {
    de: 'Zeile {0}:{1}',
    es: 'línea {0}:{1}',
    fr: 'ligne {0}:{1}',
    ja: '{0} 行 {1} 文字目',
    ko: '{0}행 {1}열',
    'pt-BR': 'linha {0}:{1}',
    'zh-CN': '第 {0} 行第 {1} 列',
    'zh-TW': '第 {0} 行第 {1} 列',
  },
}

let filled = 0
for (const localeDir of fs.readdirSync(LOCALES_DIR, { withFileTypes: true })) {
  if (!localeDir.isDirectory()) continue
  const locale = localeDir.name
  if (locale === 'en') continue
  const poPath = path.join(LOCALES_DIR, locale, 'messages.po')
  if (!fs.existsSync(poPath)) continue
  let po = fs.readFileSync(poPath, 'utf8')
  for (const [msgid, translations] of Object.entries(T)) {
    const msgstr = translations[locale]
    if (!msgstr) continue
    // Match the entry block for this exact msgid and fill an empty msgstr.
    const entryRe = new RegExp(
      '(msgid ' + JSON.stringify(msgid).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n)msgstr ""',
      'g'
    )
    if (entryRe.test(po)) {
      po = po.replace(entryRe, '$1msgstr ' + JSON.stringify(msgstr))
      filled++
    }
  }
  fs.writeFileSync(poPath, po, 'utf8')
}
console.log('[fill-m18] filled ' + filled + ' empty translations across locales')
