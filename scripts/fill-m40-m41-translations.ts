/**
 * M40/M41 — fill the new smart-paste + attachment-manager strings in every
 * locale catalog (the same seam the M15/M18/M23/M33/M37 fill scripts use:
 * the source locale `en` is auto-filled by the extract, the 8 others get
 * real translations here so `pnpm i18n:check` reports zero missing).
 *
 * Placeholders ({0}, {1}, {pct}, …) are kept verbatim in every language —
 * Lingui validates placeholder identity on `i18n:check`; reordering them
 * for natural word order (ja/zh/ko) is allowed and used.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const localesDir = path.resolve(here, '../packages/extension/src/locales')

/** msgid → translations per locale (en is the source locale, auto-filled). */
const TRANSLATIONS: Record<string, Record<string, string>> = {
  '{0} attachments, {1} tokens': {
    fr: '{0} pièces jointes, {1} jetons',
    es: '{0} adjuntos, {1} tokens',
    de: '{0} Anhänge, {1} Token',
    'pt-BR': '{0} anexos, {1} tokens',
    ja: '添付 {0} 件、{1} トークン',
    'zh-CN': '{0} 个附件，{1} 个 token',
    'zh-TW': '{0} 個附件，{1} 個 token',
    ko: '첨부 {0}개, 토큰 {1}개',
  },
  '{0} of {1} tokens — near budget': {
    fr: '{0} sur {1} jetons — proche de la limite',
    es: '{0} de {1} tokens — cerca del límite',
    de: '{0} von {1} Token — nahe am Budget',
    'pt-BR': '{0} de {1} tokens — perto do limite',
    ja: '{1} トークンのうち {0} — まもなく上限',
    'zh-CN': '{1} 个 token 中已用 {0} — 接近预算',
    'zh-TW': '{1} 個 token 中已用 {0} — 接近預算',
    ko: '토큰 {1} 중 {0} — 예산 임박',
  },
  '{0} of {1} tokens — over budget': {
    fr: '{0} sur {1} jetons — budget dépassé',
    es: '{0} de {1} tokens — presupuesto superado',
    de: '{0} von {1} Token — Budget überschritten',
    'pt-BR': '{0} de {1} tokens — acima do limite',
    ja: '{1} トークンのうち {0} — 上限超過',
    'zh-CN': '{1} 个 token 中已用 {0} — 超出预算',
    'zh-TW': '{1} 個 token 中已用 {0} — 超出預算',
    ko: '토큰 {1} 중 {0} — 예산 초과',
  },
  '{0} of {1} tokens · {2}': {
    fr: '{0} sur {1} jetons · {2}',
    es: '{0} de {1} tokens · {2}',
    de: '{0} von {1} Token · {2}',
    'pt-BR': '{0} de {1} tokens · {2}',
    ja: '{1} トークンのうち {0} · {2}',
    'zh-CN': '{1} 个 token 中已用 {0} · {2}',
    'zh-TW': '{1} 個 token 中已用 {0} · {2}',
    ko: '토큰 {1} 중 {0} · {2}',
  },
  '{pct}% match': {
    fr: '{pct} % de correspondance',
    es: '{pct} % de coincidencia',
    de: '{pct} % Übereinstimmung',
    'pt-BR': '{pct}% de correspondência',
    ja: '一致度 {pct}%',
    'zh-CN': '{pct}% 匹配',
    'zh-TW': '{pct}% 符合',
    ko: '{pct}% 일치',
  },
  '~{tokens} tokens': {
    fr: '≈{tokens} jetons',
    es: '≈{tokens} tokens',
    de: '≈{tokens} Token',
    'pt-BR': '≈{tokens} tokens',
    ja: '約 {tokens} トークン',
    'zh-CN': '约 {tokens} 个 token',
    'zh-TW': '約 {tokens} 個 token',
    ko: '약 {tokens} 토큰',
  },
  '⚠ secrets: {0}': {
    fr: '⚠ secrets : {0}',
    es: '⚠ secretos: {0}',
    de: '⚠ Geheimnisse: {0}',
    'pt-BR': '⚠ segredos: {0}',
    ja: '⚠ 秘密情報: {0}',
    'zh-CN': '⚠ 疑似密钥：{0}',
    'zh-TW': '⚠ 疑似金鑰：{0}',
    ko: '⚠ 시크릿: {0}',
  },
  'Attachment could not be removed': {
    fr: 'Impossible de supprimer la pièce jointe',
    es: 'No se pudo quitar el adjunto',
    de: 'Anhang konnte nicht entfernt werden',
    'pt-BR': 'Não foi possível remover o anexo',
    ja: '添付を削除できませんでした',
    'zh-CN': '无法移除附件',
    'zh-TW': '無法移除附件',
    ko: '첨부를 제거할 수 없습니다',
  },
  'Attachment manager panel': {
    fr: 'Panneau de gestion des pièces jointes',
    es: 'Panel de gestión de adjuntos',
    de: 'Anhangverwaltungs-Panel',
    'pt-BR': 'Painel de gerenciamento de anexos',
    ja: '添付マネージャーパネル',
    'zh-CN': '附件管理面板',
    'zh-TW': '附件管理面板',
    ko: '첨부 파일 관리 패널',
  },
  'Attachment name': {
    fr: 'Nom de la pièce jointe',
    es: 'Nombre del adjunto',
    de: 'Anhangname',
    'pt-BR': 'Nome do anexo',
    ja: '添付名',
    'zh-CN': '附件名称',
    'zh-TW': '附件名稱',
    ko: '첨부 이름',
  },
  'Attachment not removed — the host owns this chip': {
    fr: 'Pièce jointe non supprimée — le site gère ce bloc',
    es: 'Adjunto no quitado — el sitio gestiona esta tarjeta',
    de: 'Anhang nicht entfernt — die Seite verwaltet diese Karte',
    'pt-BR': 'Anexo não removido — o site controla este cartão',
    ja: '添付を削除できませんでした — このチップはサイト管理です',
    'zh-CN': '附件未移除 — 该卡片由页面管理',
    'zh-TW': '附件未移除 — 該卡片由頁面管理',
    ko: '첨부가 제거되지 않았습니다 — 이 칩은 사이트가 관리합니다',
  },
  'Attachment removed': {
    fr: 'Pièce jointe supprimée',
    es: 'Adjunto quitado',
    de: 'Anhang entfernt',
    'pt-BR': 'Anexo removido',
    ja: '添付を削除しました',
    'zh-CN': '附件已移除',
    'zh-TW': '附件已移除',
    ko: '첨부가 제거되었습니다',
  },
  'Attachment renamed to {next}': {
    fr: 'Pièce jointe renommée en {next}',
    es: 'Adjunto renombrado a {next}',
    de: 'Anhang umbenannt in {next}',
    'pt-BR': 'Anexo renomeado para {next}',
    ja: '添付を {next} に変更しました',
    'zh-CN': '附件已重命名为 {next}',
    'zh-TW': '附件已重新命名為 {next}',
    ko: '첨부 이름이 {next}(으)로 변경되었습니다',
  },
  Attachments: {
    fr: 'Pièces jointes',
    es: 'Adjuntos',
    de: 'Anhänge',
    'pt-BR': 'Anexos',
    ja: '添付ファイル',
    'zh-CN': '附件',
    'zh-TW': '附件',
    ko: '첨부 파일',
  },
  chip: {
    fr: 'site',
    es: 'sitio',
    de: 'Seite',
    'pt-BR': 'site',
    ja: 'サイト',
    'zh-CN': '页面',
    'zh-TW': '頁面',
    ko: '사이트',
  },
  'Close attachments panel': {
    fr: 'Fermer le panneau des pièces jointes',
    es: 'Cerrar el panel de adjuntos',
    de: 'Anhang-Panel schließen',
    'pt-BR': 'Fechar o painel de anexos',
    ja: '添付パネルを閉じる',
    'zh-CN': '关闭附件面板',
    'zh-TW': '關閉附件面板',
    ko: '첨부 패널 닫기',
  },
  file: {
    fr: 'fichier',
    es: 'archivo',
    de: 'Datei',
    'pt-BR': 'arquivo',
    ja: 'ファイル',
    'zh-CN': '文件',
    'zh-TW': '檔案',
    ko: '파일',
  },
  'Move {0} down': {
    fr: 'Descendre {0}',
    es: 'Bajar {0}',
    de: '{0} nach unten',
    'pt-BR': 'Mover {0} para baixo',
    ja: '{0} を下へ',
    'zh-CN': '下移 {0}',
    'zh-TW': '下移 {0}',
    ko: '{0} 아래로 이동',
  },
  'Move {0} up': {
    fr: 'Monter {0}',
    es: 'Subir {0}',
    de: '{0} nach oben',
    'pt-BR': 'Mover {0} para cima',
    ja: '{0} を上へ',
    'zh-CN': '上移 {0}',
    'zh-TW': '上移 {0}',
    ko: '{0} 위로 이동',
  },
  'Nothing attached yet.': {
    fr: "Rien n'est attaché pour l'instant.",
    es: 'Todavía no hay adjuntos.',
    de: 'Noch nichts angehängt.',
    'pt-BR': 'Nada anexado ainda.',
    ja: '添付はまだありません。',
    'zh-CN': '还没有附加任何内容。',
    'zh-TW': '還沒有附加任何內容。',
    ko: '아직 첨부된 것이 없습니다.',
  },
  'Paste inline': {
    fr: 'Coller en ligne',
    es: 'Pegar en línea',
    de: 'Inline einfügen',
    'pt-BR': 'Colar inline',
    ja: 'インラインで貼り付け',
    'zh-CN': '改为内联粘贴',
    'zh-TW': '改為內聯貼上',
    ko: '인라인으로 붙여넣기',
  },
  'Paste restored to the composer': {
    fr: 'Texte restauré dans le composeur',
    es: 'Texto restaurado en el compositor',
    de: 'Text in den Composer zurückgesetzt',
    'pt-BR': 'Texto restaurado no composer',
    ja: 'テキストをコンポーザーに復元しました',
    'zh-CN': '文本已恢复到输入框',
    'zh-TW': '文字已恢復到輸入框',
    ko: '텍스트를 작성창으로 복원했습니다',
  },
  'Pasted inline — attachment removed': {
    fr: 'Collé en ligne — pièce jointe supprimée',
    es: 'Pegado en línea — adjunto quitado',
    de: 'Inline eingefügt — Anhang entfernt',
    'pt-BR': 'Colado inline — anexo removido',
    ja: 'インラインで貼り付けました — 添付は削除されました',
    'zh-CN': '已内联粘贴 — 附件已移除',
    'zh-TW': '已內聯貼上 — 附件已移除',
    ko: '인라인으로 붙여넣었습니다 — 첨부는 제거되었습니다',
  },
  'Possible secrets: {0}': {
    fr: 'Secrets possibles : {0}',
    es: 'Posibles secretos: {0}',
    de: 'Mögliche Geheimnisse: {0}',
    'pt-BR': 'Possíveis segredos: {0}',
    ja: '秘密情報の可能性: {0}',
    'zh-CN': '疑似密钥：{0}',
    'zh-TW': '疑似金鑰：{0}',
    ko: '시크릿 가능성: {0}',
  },
  Remove: {
    fr: 'Supprimer',
    es: 'Quitar',
    de: 'Entfernen',
    'pt-BR': 'Remover',
    ja: '削除',
    'zh-CN': '移除',
    'zh-TW': '移除',
    ko: '제거',
  },
  'Remove {0}': {
    fr: 'Supprimer {0}',
    es: 'Quitar {0}',
    de: '{0} entfernen',
    'pt-BR': 'Remover {0}',
    ja: '{0} を削除',
    'zh-CN': '移除 {0}',
    'zh-TW': '移除 {0}',
    ko: '{0} 제거',
  },
  Rename: {
    fr: 'Renommer',
    es: 'Renombrar',
    de: 'Umbenennen',
    'pt-BR': 'Renomear',
    ja: '名前を変更',
    'zh-CN': '重命名',
    'zh-TW': '重新命名',
    ko: '이름 변경',
  },
  'secrets: none': {
    fr: 'secrets : aucun',
    es: 'secretos: ninguno',
    de: 'Geheimnisse: keine',
    'pt-BR': 'segredos: nenhum',
    ja: '秘密情報: なし',
    'zh-CN': '密钥：无',
    'zh-TW': '金鑰：無',
    ko: '시크릿: 없음',
  },
  'secrets: unknown': {
    fr: 'secrets : inconnu',
    es: 'secretos: desconocido',
    de: 'Geheimnisse: unbekannt',
    'pt-BR': 'segredos: desconhecido',
    ja: '秘密情報: 不明',
    'zh-CN': '密钥：未知',
    'zh-TW': '金鑰：未知',
    ko: '시크릿: 알 수 없음',
  },
  'Smart paste attachment': {
    fr: 'Pièce jointe du collage intelligent',
    es: 'Adjunto del pegado inteligente',
    de: 'Smart-Paste-Anhang',
    'pt-BR': 'Anexo do colar inteligente',
    ja: 'スマート貼り付けの添付',
    'zh-CN': '智能粘贴附件',
    'zh-TW': '智慧貼上附件',
    ko: '스마트 붙여넣기 첨부',
  },
  'Smart paste confidence (%)': {
    fr: 'Confiance du collage intelligent (%)',
    es: 'Confianza del pegado inteligente (%)',
    de: 'Smart-Paste-Konfidenz (%)',
    'pt-BR': 'Confiança do colar inteligente (%)',
    ja: 'スマート貼り付けの信頼度 (%)',
    'zh-CN': '智能粘贴置信度（%）',
    'zh-TW': '智慧貼上信心度（%）',
    ko: '스마트 붙여넣기 신뢰도 (%)',
  },
}

const LOCALES = ['fr', 'es', 'de', 'pt-BR', 'ja', 'zh-CN', 'zh-TW', 'ko'] as const

function fillCatalog(locale: string, content: string): { content: string; filled: number } {
  const lines = content.split('\n')
  let filled = 0
  for (let i = 0; i < lines.length; i++) {
    const match = /^msgid "((?:[^"\\]|\\.)*)"$/.exec(lines[i] ?? '')
    if (!match) continue
    const msgid = match[1] ?? ''
    const translation = TRANSLATIONS[msgid]?.[locale]
    if (translation === undefined) continue
    // The msgstr line follows the msgid (single-line msgids only in this
    // catalog) and must still be empty to fill.
    let at = i + 1
    while (at < lines.length && (lines[at] ?? '').startsWith('#')) at++
    if ((lines[at] ?? '') !== 'msgstr ""') continue
    lines[at] = 'msgstr ' + JSON.stringify(translation)
    filled++
    i = at
  }
  return { content: lines.join('\n'), filled }
}

let totalFilled = 0
let remaining = 0
for (const locale of LOCALES) {
  const file = path.join(localesDir, locale, 'messages.po')
  const original = readFileSync(file, 'utf8')
  const { content, filled } = fillCatalog(locale, original)
  writeFileSync(file, content)
  totalFilled += filled
  const empty = content.split('\n').filter((line, index, all) => {
    if (!/^msgstr ""$/.test(line)) return false
    const prev = all[index - 1] ?? ''
    // The PO header block (msgid "" / msgstr "") stays empty.
    return prev !== 'msgid ""'
  }).length
  remaining += empty
  console.log(locale.padEnd(6) + ' filled ' + filled + ' · empty left ' + empty)
}
console.log('total filled: ' + totalFilled + ' · total empty left: ' + remaining)
if (remaining > 0) process.exitCode = 1
