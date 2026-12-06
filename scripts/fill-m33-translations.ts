/**
 * Fill the M33 notification-centre translations (Undo/Retry actions, the
 * history drawer, the pack progress lifecycle) into every non-source
 * catalog (AGENTS.md §4: update all locale .po files so i18n:check reports
 * zero missing translations). Idempotent: only `msgstr ""` entries are
 * replaced, never existing translations.
 *
 * Run: node scripts/fill-m33-translations.ts
 */
import fs from 'node:fs'
import path from 'node:path'

const LOCALES_DIR = new URL('../packages/extension/src/locales', import.meta.url).pathname

/** msgid -> { locale -> msgstr } */
const T: Record<string, Record<string, string>> = {
  Undo: {
    de: 'Rückgängig',
    es: 'Deshacer',
    fr: 'Annuler',
    ja: '元に戻す',
    ko: '실행 취소',
    'pt-BR': 'Desfazer',
    'zh-CN': '撤销',
    'zh-TW': '復原',
  },
  Retry: {
    de: 'Wiederholen',
    es: 'Reintentar',
    fr: 'Réessayer',
    ja: '再試行',
    ko: '다시 시도',
    'pt-BR': 'Tentar novamente',
    'zh-CN': '重试',
    'zh-TW': '重試',
  },
  Notifications: {
    de: 'Benachrichtigungen',
    es: 'Notificaciones',
    fr: 'Notifications',
    ja: '通知',
    ko: '알림',
    'pt-BR': 'Notificações',
    'zh-CN': '通知',
    'zh-TW': '通知',
  },
  'No notifications yet': {
    de: 'Noch keine Benachrichtigungen',
    es: 'Aún no hay notificaciones',
    fr: 'Aucune notification pour le moment',
    ja: 'まだ通知はありません',
    ko: '아직 알림이 없습니다',
    'pt-BR': 'Nenhuma notificação ainda',
    'zh-CN': '暂无通知',
    'zh-TW': '尚無通知',
  },
  Packed: {
    de: 'Gepackt',
    es: 'Empaquetado',
    fr: 'Empaqueté',
    ja: 'パック完了',
    ko: '팩 완료',
    'pt-BR': 'Empacotado',
    'zh-CN': '已打包',
    'zh-TW': '已打包',
  },
  'Packed Git diff (~': {
    de: 'Git-Diff gepackt (~',
    es: 'Diff de Git empaquetado (~',
    fr: 'Diff Git empaqueté (~',
    ja: 'Git差分をパック (~',
    ko: 'Git diff 팩 완료 (~',
    'pt-BR': 'Diff do Git empacotado (~',
    'zh-CN': '已打包 Git diff（~',
    'zh-TW': '已打包 Git diff（~',
  },
  'Reverted {relPath}': {
    de: '{relPath} zurückgesetzt',
    es: '{relPath} revertido',
    fr: '{relPath} restauré',
    ja: '{relPath} を元に戻しました',
    ko: '{relPath} 되돌림',
    'pt-BR': '{relPath} revertido',
    'zh-CN': '已回退 {relPath}',
    'zh-TW': '已還原 {relPath}',
  },
  'Undo failed': {
    de: 'Rückgängig machen fehlgeschlagen',
    es: 'No se pudo deshacer',
    fr: "Échec de l'annulation",
    ja: '元に戻せませんでした',
    ko: '되돌리기 실패',
    'pt-BR': 'Falha ao desfazer',
    'zh-CN': '撤销失败',
    'zh-TW': '還原失敗',
  },
  'Skill \\"{0}\\" installed': {
    de: 'Skill "{0}" installiert',
    es: 'Skill "{0}" instalada',
    fr: 'Skill "{0}" installé',
    ja: 'スキル "{0}" をインストールしました',
    ko: '스킬 "{0}" 설치됨',
    'pt-BR': 'Skill "{0}" instalada',
    'zh-CN': '技能 "{0}" 已安装',
    'zh-TW': '技能 "{0}" 已安裝',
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
console.log('filled ' + String(filled) + ' M33 translations')
