/**
 * Fill the M23 skills-trust translations (review dialog, quarantine badges,
 * pinned install flow) into every non-source catalog (AGENTS.md §4: update
 * all locale .po files so i18n:check reports zero missing translations).
 * Idempotent: only `msgstr ""` entries are replaced, never existing
 * translations.
 *
 * Run: node scripts/fill-m23-translations.ts
 */
import fs from 'node:fs'
import path from 'node:path'

const LOCALES_DIR = new URL('../packages/extension/src/locales', import.meta.url).pathname

/** msgid -> { locale -> msgstr } — placeholders stay verbatim. */
const T: Record<string, Record<string, string>> = {
  '✓ Skill "{0}" trusted and enabled': {
    de: '✓ Skill "{0}" vertraut und aktiviert',
    es: '✓ Skill "{0}" confiado y habilitado',
    fr: '✓ Skill « {0} » approuvé et activé',
    ja: '✓ スキル「{0}」を信頼して有効化しました',
    ko: '✓ 스킬 "{0}" 신뢰 및 활성화됨',
    'pt-BR': '✓ Skill "{0}" confiada e habilitada',
    'zh-CN': '✓ 技能"{0}"已信任并启用',
    'zh-TW': '✓ 技能「{0}」已信任並啟用',
  },
  'Already up to date.': {
    de: 'Bereits auf dem neuesten Stand.',
    es: 'Ya está actualizado.',
    fr: 'Déjà à jour.',
    ja: 'すでに最新です。',
    ko: '이미 최신 상태입니다.',
    'pt-BR': 'Já está atualizado.',
    'zh-CN': '已是最新版本。',
    'zh-TW': '已是最新版本。',
  },
  'Apply update': {
    de: 'Update anwenden',
    es: 'Aplicar actualización',
    fr: 'Appliquer la mise à jour',
    ja: '更新を適用',
    ko: '업데이트 적용',
    'pt-BR': 'Aplicar atualização',
    'zh-CN': '应用更新',
    'zh-TW': '套用更新',
  },
  'Check for updates': {
    de: 'Nach Updates suchen',
    es: 'Buscar actualizaciones',
    fr: 'Rechercher des mises à jour',
    ja: '更新を確認',
    ko: '업데이트 확인',
    'pt-BR': 'Verificar atualizações',
    'zh-CN': '检查更新',
    'zh-TW': '檢查更新',
  },
  quarantine: {
    de: 'Quarantäne',
    es: 'cuarentena',
    fr: 'quarantaine',
    ja: '隔離中',
    ko: '검역',
    'pt-BR': 'quarantena',
    'zh-CN': '隔离',
    'zh-TW': '隔離',
  },
  Close: {
    de: 'Schließen',
    es: 'Cerrar',
    fr: 'Fermer',
    ja: '閉じる',
    ko: '닫기',
    'pt-BR': 'Fechar',
    'zh-CN': '关闭',
    'zh-TW': '關閉',
  },
  'Fetching {instName} ({instRepo})...': {
    de: '{instName} ({instRepo}) wird geladen…',
    es: 'Obteniendo {instName} ({instRepo})…',
    fr: 'Récupération de {instName} ({instRepo})…',
    ja: '{instName}（{instRepo}）を取得中…',
    ko: '{instName}({instRepo}) 가져오는 중…',
    'pt-BR': 'Obtendo {instName} ({instRepo})…',
    'zh-CN': '正在获取 {instName}（{instRepo}）…',
    'zh-TW': '正在取得 {instName}（{instRepo}）…',
  },
  'Fetching {instName} (pinned commit)...': {
    de: '{instName} (fester Commit) wird geladen…',
    es: 'Obteniendo {instName} (commit fijado)…',
    fr: 'Récupération de {instName} (commit épinglé)…',
    ja: '{instName}（ピン留めされたコミット）を取得中…',
    ko: '{instName}(고정된 커밋) 가져오는 중…',
    'pt-BR': 'Obtendo {instName} (commit fixado)…',
    'zh-CN': '正在获取 {instName}（已固定提交）…',
    'zh-TW': '正在取得 {instName}（已固定提交）…',
  },
  'Files ({0})': {
    de: 'Dateien ({0})',
    es: 'Archivos ({0})',
    fr: 'Fichiers ({0})',
    ja: 'ファイル（{0}）',
    ko: '파일({0})',
    'pt-BR': 'Arquivos ({0})',
    'zh-CN': '文件（{0}）',
    'zh-TW': '檔案（{0}）',
  },
  'install error': {
    de: 'Installationsfehler',
    es: 'error de instalación',
    fr: 'erreur d’installation',
    ja: 'インストールエラー',
    ko: '설치 오류',
    'pt-BR': 'erro de instalação',
    'zh-CN': '安装错误',
    'zh-TW': '安裝錯誤',
  },
  'Quarantined — select to review': {
    de: 'In Quarantäne — zur Prüfung auswählen',
    es: 'En cuarentena — selecciona para revisar',
    fr: 'En quarantaine — sélectionner pour examiner',
    ja: '隔離中 — 選択してレビュー',
    ko: '검역 중 — 선택하여 검토',
    'pt-BR': 'Em quarentena — selecione para revisar',
    'zh-CN': '已隔离 — 选中以审查',
    'zh-TW': '已隔離 — 選取以審查',
  },
  'Quarantined — this skill cannot be injected into prompts until you review it.': {
    de: 'In Quarantäne — dieser Skill kann nicht in Prompts injiziert werden, bis du ihn prüfst.',
    es: 'En cuarentena — este skill no puede inyectarse en los prompts hasta que lo revises.',
    fr: 'En quarantaine — ce skill ne peut pas être injecté dans les prompts tant que vous ne l’avez pas examiné.',
    ja: '隔離中 — レビューするまでこのスキルはプロンプトに注入されません。',
    ko: '검역 중 — 검토할 때까지 이 스킬은 프롬프트에 삽입되지 않습니다.',
    'pt-BR': 'Em quarentena — esta skill não pode ser injetada em prompts até você revisá-la.',
    'zh-CN': '已隔离 — 在你审查之前，此技能不会注入到提示词中。',
    'zh-TW': '已隔離 — 在你審查之前，此技能不會注入到提示詞中。',
  },
  'Reject & remove': {
    de: 'Ablehnen & entfernen',
    es: 'Rechazar y eliminar',
    fr: 'Rejeter et supprimer',
    ja: '却下して削除',
    ko: '거부 및 제거',
    'pt-BR': 'Rejeitar e remover',
    'zh-CN': '拒绝并移除',
    'zh-TW': '拒絕並移除',
  },
  'Review failed': {
    de: 'Prüfung fehlgeschlagen',
    es: 'La revisión falló',
    fr: 'Échec de l’examen',
    ja: 'レビューに失敗しました',
    ko: '검토 실패',
    'pt-BR': 'Falha na revisão',
    'zh-CN': '审查失败',
    'zh-TW': '審查失敗',
  },
  'Review skill "{0}"': {
    de: 'Skill "{0}" prüfen',
    es: 'Revisar el skill "{0}"',
    fr: 'Examiner le skill « {0} »',
    ja: 'スキル「{0}」をレビュー',
    ko: '스킬 "{0}" 검토',
    'pt-BR': 'Revisar a skill "{0}"',
    'zh-CN': '审查技能"{0}"',
    'zh-TW': '審查技能「{0}」',
  },
  'Skill "{0}" rejected and moved to trash': {
    de: 'Skill "{0}" abgelehnt und in den Papierkorb verschoben',
    es: 'Skill "{0}" rechazado y movido a la papelera',
    fr: 'Skill « {0} » rejeté et déplacé à la corbeille',
    ja: 'スキル「{0}」を却下してゴミ箱へ移動しました',
    ko: '스킬 "{0}" 거부 및 휴지통 이동됨',
    'pt-BR': 'Skill "{0}" rejeitada e movida para a lixeira',
    'zh-CN': '技能"{0}"已拒绝并移入回收站',
    'zh-TW': '技能「{0}」已拒絕並移入回收桶',
  },
  'Skill "{doneName}" installed — review it to enable': {
    de: 'Skill "{doneName}" installiert — zum Aktivieren prüfen',
    es: 'Skill "{doneName}" instalado — revísalo para habilitarlo',
    fr: 'Skill « {doneName} » installé — examinez-le pour l’activer',
    ja: 'スキル「{doneName}」をインストールしました — レビューして有効化してください',
    ko: '스킬 "{doneName}" 설치됨 — 활성화하려면 검토하세요',
    'pt-BR': 'Skill "{doneName}" instalada — revise-a para habilitar',
    'zh-CN': '技能"{doneName}"已安装 — 审查后启用',
    'zh-TW': '技能「{doneName}」已安裝 — 審查後啟用',
  },
  'Skill updated — quarantined until re-review': {
    de: 'Skill aktualisiert — bis zur erneuten Prüfung in Quarantäne',
    es: 'Skill actualizado — en cuarentena hasta la nueva revisión',
    fr: 'Skill mis à jour — en quarantaine jusqu’au nouvel examen',
    ja: 'スキルを更新しました — 再レビューまで隔離されます',
    ko: '스킬 업데이트됨 — 재검토까지 검역 상태',
    'pt-BR': 'Skill atualizada — em quarentena até a nova revisão',
    'zh-CN': '技能已更新 — 重新审查前保持隔离',
    'zh-TW': '技能已更新 — 重新審查前保持隔離',
  },
  'Trust & enable': {
    de: 'Vertrauen & aktivieren',
    es: 'Confiar y habilitar',
    fr: 'Approuver et activer',
    ja: '信頼して有効化',
    ko: '신뢰 및 활성화',
    'pt-BR': 'Confiar e habilitar',
    'zh-CN': '信任并启用',
    'zh-TW': '信任並啟用',
  },
  'Trusted — reviewed by you on this device.': {
    de: 'Vertraut — von dir auf diesem Gerät geprüft.',
    es: 'Confiado — revisado por ti en este dispositivo.',
    fr: 'Approuvé — examiné par vous sur cet appareil.',
    ja: '信頼済み — このデバイスであなたがレビューしました。',
    ko: '신뢰됨 — 이 기기에서 직접 검토했습니다.',
    'pt-BR': 'Confiada — revisada por você neste dispositivo.',
    'zh-CN': '已信任 — 已由你在此设备上审查。',
    'zh-TW': '已信任 — 已由你在此裝置上審查。',
  },
  'Update diff (pinned → latest)': {
    de: 'Update-Diff (festgelegt → aktuell)',
    es: 'Diff de actualización (fijado → último)',
    fr: 'Diff de mise à jour (épinglé → dernier)',
    ja: '更新差分（ピン留め → 最新）',
    ko: '업데이트 diff(고정 → 최신)',
    'pt-BR': 'Diff da atualização (fixado → mais recente)',
    'zh-CN': '更新差异（固定 → 最新）',
    'zh-TW': '更新差異（固定 → 最新）',
  },
  'Warnings ({0}, {criticals} critical)': {
    de: 'Warnungen ({0}, {criticals} kritisch)',
    es: 'Advertencias ({0}, {criticals} críticas)',
    fr: 'Avertissements ({0}, {criticals} critiques)',
    ja: '警告（{0}、うち {criticals} 件が重大）',
    ko: '경고({0}, 심각 {criticals}건)',
    'pt-BR': 'Avisos ({0}, {criticals} críticos)',
    'zh-CN': '警告（{0} 条，其中 {criticals} 条严重）',
    'zh-TW': '警告（{0} 條，其中 {criticals} 條嚴重）',
  },
  'Warnings ({0})': {
    de: 'Warnungen ({0})',
    es: 'Advertencias ({0})',
    fr: 'Avertissements ({0})',
    ja: '警告（{0}）',
    ko: '경고({0})',
    'pt-BR': 'Avisos ({0})',
    'zh-CN': '警告（{0}）',
    'zh-TW': '警告（{0}）',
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
console.log('[fill-m23] filled ' + filled + ' empty translations across locales')
