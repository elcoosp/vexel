#!/usr/bin/env python3
"""Fill the M62/M63 strings into all non-en locale catalogs.

Covers every msgid the M62 copy actions (copy menu, clipboard notices,
aria labels) and the M63 settings work (profiles, per-site overrides,
reset undo, deep links, search) added, plus the M61 export-dialog strings
that the catalogs had been missing (surfaced by the same `lingui extract`
run — i18n:check was failing on those before this milestone).

Parses .po entries as blank-line-separated blocks (robust to multi-line
msgids) and replaces empty msgstr blocks for known msgids. Exits 1 unless
every locale got exactly 51 translations (the table size minus none).
"""
import sys

T = {
'(answer only)': {
 'de': '(nur Antwort)', 'es': '(solo respuesta)', 'fr': '(réponse uniquement)',
 'ja': '（回答のみ）', 'ko': '(답변만)', 'pt-BR': '(somente resposta)',
 'zh-CN': '（仅回答）', 'zh-TW': '（僅回答）'},
'(detached — text from the index)': {
 'de': '(abgekoppelt — Text aus dem Index)', 'es': '(separado — texto del índice)',
 'fr': '(détaché — texte de l’index)', 'ja': '（分離 — インデックスのテキスト）',
 'ko': '(분리됨 — 인덱스의 텍스트)', 'pt-BR': '(destacado — texto do índice)',
 'zh-CN': '（已分离 — 来自索引的文本）', 'zh-TW': '（已分離 — 來自索引的文字）'},
'{0} of {1} turns selected': {
 'de': '{0} von {1} Unterhaltungsabschnitten ausgewählt',
 'es': '{0} de {1} turnos seleccionados',
 'fr': '{0} sur {1} tours sélectionnés',
 'ja': '{1} 件中 {0} 件のターンを選択中',
 'ko': '{1}개 턴 중 {0}개 선택됨',
 'pt-BR': '{0} de {1} turnos selecionados',
 'zh-CN': '已选 {1} 轮中的 {0} 轮',
 'zh-TW': '已選 {1} 輪中的 {0} 輪'},
'Active profile': {
 'de': 'Aktives Profil', 'es': 'Perfil activo', 'fr': 'Profil actif',
 'ja': '現在のプロファイル', 'ko': '활성 프로필', 'pt-BR': 'Perfil ativo',
 'zh-CN': '当前配置档案', 'zh-TW': '目前設定檔'},
'Choose turns, format and what to include — the file stays on this device.': {
 'de': 'Wähle Abschnitte, Format und Umfang — die Datei bleibt auf diesem Gerät.',
 'es': 'Elige turnos, formato y qué incluir: el archivo se queda en este dispositivo.',
 'fr': 'Choisissez les tours, le format et le contenu — le fichier reste sur cet appareil.',
 'ja': 'ターン・形式・内容を選択してください。ファイルはこの端末から出ません。',
 'ko': '턴, 형식, 포함 항목을 선택하세요 — 파일은 이 기기에만 저장됩니다.',
 'pt-BR': 'Escolha turnos, formato e o que incluir — o arquivo fica neste dispositivo.',
 'zh-CN': '选择轮次、格式与包含内容 — 文件只保存在本机。',
 'zh-TW': '選擇輪次、格式與包含內容 — 檔案只保留在本機。'},
'Citations': {
 'de': 'Quellenangaben', 'es': 'Citas', 'fr': 'Citations',
 'ja': '引用', 'ko': '인용', 'pt-BR': 'Citações',
 'zh-CN': '引用来源', 'zh-TW': '引用來源'},
'Code blocks': {
 'de': 'Codeblöcke', 'es': 'Bloques de código', 'fr': 'Blocs de code',
 'ja': 'コードブロック', 'ko': '코드 블록', 'pt-BR': 'Blocos de código',
 'zh-CN': '代码块', 'zh-TW': '程式碼區塊'},
'Copied {kb} KB — a large copy': {
 'de': '{kb} KB kopiert — eine große Kopie',
 'es': 'Se copiaron {kb} KB — una copia grande',
 'fr': '{kb} Ko copiés — une copie volumineuse',
 'ja': '{kb} KB をコピーしました — 大きなコピーです',
 'ko': '{kb} KB 복사됨 — 큰 복사입니다',
 'pt-BR': '{kb} KB copiados — uma cópia grande',
 'zh-CN': '已复制 {kb} KB — 内容较大',
 'zh-TW': '已複製 {kb} KB — 內容較大'},
'Copied to clipboard ({kb} KB)': {
 'de': 'In die Zwischenablage kopiert ({kb} KB)',
 'es': 'Copiado al portapapeles ({kb} KB)',
 'fr': 'Copié dans le presse-papiers ({kb} Ko)',
 'ja': 'クリップボードにコピーしました（{kb} KB）',
 'ko': '클립보드에 복사되었습니다({kb} KB)',
 'pt-BR': 'Copiado para a área de transferência ({kb} KB)',
 'zh-CN': '已复制到剪贴板（{kb} KB）',
 'zh-TW': '已複製到剪貼簿（{kb} KB）'},
'Copy actions': {
 'de': 'Kopieraktionen', 'es': 'Acciones de copia', 'fr': 'Actions de copie',
 'ja': 'コピー操作', 'ko': '복사 작업', 'pt-BR': 'Ações de cópia',
 'zh-CN': '复制操作', 'zh-TW': '複製操作'},
'Copy actions for this code block': {
 'de': 'Kopieraktionen für diesen Codeblock',
 'es': 'Acciones de copia para este bloque de código',
 'fr': 'Actions de copie pour ce bloc de code',
 'ja': 'このコードブロックのコピー操作',
 'ko': '이 코드 블록의 복사 작업',
 'pt-BR': 'Ações de cópia para este bloco de código',
 'zh-CN': '此代码块的复制操作',
 'zh-TW': '此程式碼區塊的複製操作'},
'Copy actions for this turn': {
 'de': 'Kopieraktionen für diesen Abschnitt',
 'es': 'Acciones de copia para este turno',
 'fr': 'Actions de copie pour ce tour',
 'ja': 'このターンのコピー操作',
 'ko': '이 턴의 복사 작업',
 'pt-BR': 'Ações de cópia para este turno',
 'zh-CN': '此轮的复制操作',
 'zh-TW': '此輪的複製操作'},
'Copy answer': {
 'de': 'Antwort kopieren', 'es': 'Copiar respuesta', 'fr': 'Copier la réponse',
 'ja': '回答をコピー', 'ko': '답변 복사', 'pt-BR': 'Copiar resposta',
 'zh-CN': '复制回答', 'zh-TW': '複製回答'},
'Copy as context': {
 'de': 'Als Kontext kopieren', 'es': 'Copiar como contexto', 'fr': 'Copier comme contexte',
 'ja': 'コンテキストとしてコピー', 'ko': '컨텍스트로 복사', 'pt-BR': 'Copiar como contexto',
 'zh-CN': '复制为上下文', 'zh-TW': '複製為上下文'},
'Copy code': {
 'de': 'Code kopieren', 'es': 'Copiar código', 'fr': 'Copier le code',
 'ja': 'コードをコピー', 'ko': '코드 복사', 'pt-BR': 'Copiar código',
 'zh-CN': '复制代码', 'zh-TW': '複製程式碼'},
'Copy prompt': {
 'de': 'Eingabe kopieren', 'es': 'Copiar prompt', 'fr': 'Copier la requête',
 'ja': 'プロンプトをコピー', 'ko': '프롬프트 복사', 'pt-BR': 'Copiar prompt',
 'zh-CN': '复制提示词', 'zh-TW': '複製提示詞'},
'Copy turn': {
 'de': 'Abschnitt kopieren', 'es': 'Copiar turno', 'fr': 'Copier le tour',
 'ja': 'ターンをコピー', 'ko': '턴 복사', 'pt-BR': 'Copiar turno',
 'zh-CN': '复制整轮', 'zh-TW': '複製整輪'},
'Create from current settings': {
 'de': 'Aus den aktuellen Einstellungen erstellen',
 'es': 'Crear desde los ajustes actuales',
 'fr': 'Créer à partir des réglages actuels',
 'ja': '現在の設定から作成',
 'ko': '현재 설정으로 만들기',
 'pt-BR': 'Criar a partir das configurações atuais',
 'zh-CN': '从当前设置创建',
 'zh-TW': '從目前設定建立'},
'Delete active profile': {
 'de': 'Aktives Profil löschen', 'es': 'Eliminar el perfil activo',
 'fr': 'Supprimer le profil actif', 'ja': '現在のプロファイルを削除',
 'ko': '활성 프로필 삭제', 'pt-BR': 'Excluir perfil ativo',
 'zh-CN': '删除当前配置档案', 'zh-TW': '刪除目前設定檔'},
'Exported with possible secrets: {0}': {
 'de': 'Exportiert mit möglichen Geheimnissen: {0}',
 'es': 'Exportado con posibles secretos: {0}',
 'fr': 'Exporté avec d’éventuels secrets : {0}',
 'ja': '機密情報の可能性があるまま書き出しました: {0}',
 'ko': '가능한 시크릿과 함께 내보냈습니다: {0}',
 'pt-BR': 'Exportado com possíveis segredos: {0}',
 'zh-CN': '已导出，可能包含机密信息：{0}',
 'zh-TW': '已匯出，可能包含機密資訊：{0}'},
'Include': {
 'de': 'Einschließen', 'es': 'Incluir', 'fr': 'Inclure',
 'ja': '含める', 'ko': '포함', 'pt-BR': 'Incluir',
 'zh-CN': '包含', 'zh-TW': '包含'},
'Jump to the next code block': {
 'de': 'Zum nächsten Codeblock springen', 'es': 'Saltar al siguiente bloque de código',
 'fr': 'Aller au prochain bloc de code', 'ja': '次のコードブロックへ移動',
 'ko': '다음 코드 블록으로 이동', 'pt-BR': 'Ir para o próximo bloco de código',
 'zh-CN': '跳到下一个代码块', 'zh-TW': '跳到下一個程式碼區塊'},
'Jump to the next prompt': {
 'de': 'Zur nächsten Eingabe springen', 'es': 'Saltar al siguiente prompt',
 'fr': 'Aller à la prochaine requête', 'ja': '次のプロンプトへ移動',
 'ko': '다음 프롬프트로 이동', 'pt-BR': 'Ir para o próximo prompt',
 'zh-CN': '跳到下一个提示词', 'zh-TW': '跳到下一個提示詞'},
'Jump to the previous code block': {
 'de': 'Zum vorherigen Codeblock springen', 'es': 'Saltar al bloque de código anterior',
 'fr': 'Aller au bloc de code précédent', 'ja': '前のコードブロックへ移動',
 'ko': '이전 코드 블록으로 이동', 'pt-BR': 'Ir para o bloco de código anterior',
 'zh-CN': '跳到上一个代码块', 'zh-TW': '跳到上一個程式碼區塊'},
'Jump to the previous prompt': {
 'de': 'Zur vorherigen Eingabe springen', 'es': 'Saltar al prompt anterior',
 'fr': 'Aller à la requête précédente', 'ja': '前のプロンプトへ移動',
 'ko': '이전 프롬프트로 이동', 'pt-BR': 'Ir para o prompt anterior',
 'zh-CN': '跳到上一个提示词', 'zh-TW': '跳到上一個提示詞'},
'Name the profile first': {
 'de': 'Benenne zuerst das Profil', 'es': 'Ponle nombre al perfil primero',
 'fr': 'Nommez d’abord le profil', 'ja': '先にプロファイル名を入力してください',
 'ko': '먼저 프로필 이름을 입력하세요', 'pt-BR': 'Dê um nome ao perfil primeiro',
 'zh-CN': '请先为配置档案命名', 'zh-TW': '請先為設定檔命名'},
'New profile name': {
 'de': 'Neuer Profilname', 'es': 'Nombre del nuevo perfil', 'fr': 'Nom du nouveau profil',
 'ja': '新しいプロファイル名', 'ko': '새 프로필 이름', 'pt-BR': 'Nome do novo perfil',
 'zh-CN': '新配置档案名称', 'zh-TW': '新設定檔名稱'},
'Next code block': {
 'de': 'Nächster Codeblock', 'es': 'Siguiente bloque de código',
 'fr': 'Prochain bloc de code', 'ja': '次のコードブロック',
 'ko': '다음 코드 블록', 'pt-BR': 'Próximo bloco de código',
 'zh-CN': '下一个代码块', 'zh-TW': '下一個程式碼區塊'},
'Next prompt': {
 'de': 'Nächste Eingabe', 'es': 'Siguiente prompt', 'fr': 'Prochaine requête',
 'ja': '次のプロンプト', 'ko': '다음 프롬프트', 'pt-BR': 'Próximo prompt',
 'zh-CN': '下一个提示词', 'zh-TW': '下一個提示詞'},
'No per-site overrides yet — pin a profile to a site below.': {
 'de': 'Noch keine Seiten-Overrides — pinne unten ein Profil an eine Seite.',
 'es': 'Aún no hay overrides por sitio — fija un perfil a un sitio abajo.',
 'fr': 'Aucune dérogation par site — épinglez un profil à un site ci-dessous.',
 'ja': 'サイト別のオーバーライドはまだありません — 下でプロファイルをサイトに固定してください。',
 'ko': '아직 사이트별 재정의가 없습니다 — 아래에서 사이트에 프로필을 고정하세요.',
 'pt-BR': 'Ainda sem sobreposições por site — fixe um perfil a um site abaixo.',
 'zh-CN': '还没有按站点的覆盖 — 在下方把配置档案固定到某个站点。',
 'zh-TW': '還沒有按網站的覆寫 — 在下方把設定檔固定到某個網站。'},
'No profile': {
 'de': 'Kein Profil', 'es': 'Sin perfil', 'fr': 'Aucun profil',
 'ja': 'プロファイルなし', 'ko': '프로필 없음', 'pt-BR': 'Sem perfil',
 'zh-CN': '无配置档案', 'zh-TW': '無設定檔'},
'Override saved': {
 'de': 'Override gespeichert', 'es': 'Override guardado', 'fr': 'Dérogation enregistrée',
 'ja': 'オーバーライドを保存しました', 'ko': '재정의가 저장되었습니다',
 'pt-BR': 'Sobreposição salva', 'zh-CN': '覆盖已保存', 'zh-TW': '覆寫已保存'},
'Pin override': {
 'de': 'Override pinnen', 'es': 'Fijar override', 'fr': 'Épingler la dérogation',
 'ja': 'オーバーライドを固定', 'ko': '재정의 고정', 'pt-BR': 'Fixar sobreposição',
 'zh-CN': '固定覆盖', 'zh-TW': '固定覆寫'},
'Previous code block': {
 'de': 'Vorheriger Codeblock', 'es': 'Bloque de código anterior',
 'fr': 'Bloc de code précédent', 'ja': '前のコードブロック',
 'ko': '이전 코드 블록', 'pt-BR': 'Bloco de código anterior',
 'zh-CN': '上一个代码块', 'zh-TW': '上一個程式碼區塊'},
'Previous prompt': {
 'de': 'Vorherige Eingabe', 'es': 'Prompt anterior', 'fr': 'Requête précédente',
 'ja': '前のプロンプト', 'ko': '이전 프롬프트', 'pt-BR': 'Prompt anterior',
 'zh-CN': '上一个提示词', 'zh-TW': '上一個提示詞'},
'Profile': {
 'de': 'Profil', 'es': 'Perfil', 'fr': 'Profil',
 'ja': 'プロファイル', 'ko': '프로필', 'pt-BR': 'Perfil',
 'zh-CN': '配置档案', 'zh-TW': '設定檔'},
'Profile applied': {
 'de': 'Profil angewendet', 'es': 'Perfil aplicado', 'fr': 'Profil appliqué',
 'ja': 'プロファイルを適用しました', 'ko': '프로필이 적용되었습니다',
 'pt-BR': 'Perfil aplicado', 'zh-CN': '配置档案已应用', 'zh-TW': '設定檔已套用'},
'Profile created from current settings': {
 'de': 'Profil aus den aktuellen Einstellungen erstellt',
 'es': 'Perfil creado a partir de los ajustes actuales',
 'fr': 'Profil créé à partir des réglages actuels',
 'ja': '現在の設定からプロファイルを作成しました',
 'ko': '현재 설정으로 프로필을 만들었습니다',
 'pt-BR': 'Perfil criado a partir das configurações atuais',
 'zh-CN': '已从当前设置创建配置档案',
 'zh-TW': '已從目前設定建立設定檔'},
'Profile deleted': {
 'de': 'Profil gelöscht', 'es': 'Perfil eliminado', 'fr': 'Profil supprimé',
 'ja': 'プロファイルを削除しました', 'ko': '프로필이 삭제되었습니다',
 'pt-BR': 'Perfil excluído', 'zh-CN': '配置档案已删除', 'zh-TW': '設定檔已刪除'},
'Profiles & per-site settings': {
 'de': 'Profile & seitenbezogene Einstellungen',
 'es': 'Perfiles y ajustes por sitio',
 'fr': 'Profils et réglages par site',
 'ja': 'プロファイルとサイト別設定',
 'ko': '프로필 및 사이트별 설정',
 'pt-BR': 'Perfis e configurações por site',
 'zh-CN': '配置档案与按站点设置',
 'zh-TW': '設定檔與按網站設定'},
'Redact possible secrets (M18 scan)': {
 'de': 'Mögliche Geheimnisse schwärzen (M18-Scan)',
 'es': 'Redactar posibles secretos (escaneo M18)',
 'fr': 'Caviarder d’éventuels secrets (analyse M18)',
 'ja': '機密情報の可能性をマスキング（M18 スキャン）',
 'ko': '가능한 시크릿 가리기 (M18 검사)',
 'pt-BR': 'Redigir possíveis segredos (varredura M18)',
 'zh-CN': '遮蔽可能的机密信息（M18 扫描）',
 'zh-TW': '遮蔽可能的機密資訊（M18 掃描）'},
'Remove the override for {0}': {
 'de': 'Den Override für {0} entfernen',
 'es': 'Quitar el override de {0}',
 'fr': 'Retirer la dérogation pour {0}',
 'ja': '{0} のオーバーライドを削除',
 'ko': '{0}에 대한 재정의 제거',
 'pt-BR': 'Remover a sobreposição de {0}',
 'zh-CN': '移除 {0} 的覆盖',
 'zh-TW': '移除 {0} 的覆寫'},
'Reset undone': {
 'de': 'Zurücksetzung rückgängig gemacht', 'es': 'Restablecimiento deshecho',
 'fr': 'Réinitialisation annulée', 'ja': 'リセットを元に戻しました',
 'ko': '초기화가 되돌려졌습니다', 'pt-BR': 'Redefinição desfeita',
 'zh-CN': '已撤销重置', 'zh-TW': '已復原重設'},
'Restore the settings from before the reset': {
 'de': 'Die Einstellungen von vor der Zurücksetzung wiederherstellen',
 'es': 'Restaurar los ajustes de antes del restablecimiento',
 'fr': 'Restaurer les réglages d’avant la réinitialisation',
 'ja': 'リセット前の設定を復元',
 'ko': '초기화 이전 설정 복원',
 'pt-BR': 'Restaurar as configurações de antes da redefinição',
 'zh-CN': '恢复重置之前的设置',
 'zh-TW': '復原重設之前的設定'},
'Save the current settings as a named profile, switch profiles, and pin one to a site.': {
 'de': 'Speichere die aktuellen Einstellungen als benanntes Profil, wechsle Profile und pinne eines an eine Seite.',
 'es': 'Guarda los ajustes actuales como un perfil con nombre, cambia de perfil y fija uno a un sitio.',
 'fr': 'Enregistrez les réglages actuels comme profil nommé, changez de profil et épinglez-en un à un site.',
 'ja': '現在の設定に名前を付けて保存し、プロファイルを切り替え、サイトに固定できます。',
 'ko': '현재 설정을 이름 있는 프로필로 저장하고, 프로필을 전환하고, 사이트에 고정하세요.',
 'pt-BR': 'Salve as configurações atuais como um perfil nomeado, troque perfis e fixe um a um site.',
 'zh-CN': '把当前设置保存为命名配置档案，切换配置档案，并固定到某个站点。',
 'zh-TW': '把目前設定保存為命名設定檔，切換設定檔，並固定到某個網站。'},
'Select all': {
 'de': 'Alle auswählen', 'es': 'Seleccionar todo', 'fr': 'Tout sélectionner',
 'ja': 'すべて選択', 'ko': '모두 선택', 'pt-BR': 'Selecionar tudo',
 'zh-CN': '全选', 'zh-TW': '全選'},
'Select none': {
 'de': 'Keine auswählen', 'es': 'No seleccionar nada', 'fr': 'Tout désélectionner',
 'ja': '何も選択しない', 'ko': '모두 해제', 'pt-BR': 'Não selecionar nada',
 'zh-CN': '全不选', 'zh-TW': '全不選'},
'Settings reset — defaults restored': {
 'de': 'Einstellungen zurückgesetzt — Standards wiederhergestellt',
 'es': 'Ajustes restablecidos — valores por defecto restaurados',
 'fr': 'Réglages réinitialisés — valeurs par défaut restaurées',
 'ja': '設定をリセットしました — 既定値に戻りました',
 'ko': '설정이 초기화되었습니다 — 기본값이 복원되었습니다',
 'pt-BR': 'Configurações redefinidas — padrões restaurados',
 'zh-CN': '设置已重置 — 已恢复默认值',
 'zh-TW': '設定已重設 — 已恢復預設值'},
'Site (host or *.suffix)': {
 'de': 'Seite (Host oder *.suffix)', 'es': 'Sitio (host o *.sufijo)',
 'fr': 'Site (hôte ou *.suffixe)', 'ja': 'サイト（ホストまたは *.サフィックス）',
 'ko': '사이트(호스트 또는 *.접미사)', 'pt-BR': 'Site (host ou *.sufixo)',
 'zh-CN': '站点（主机名或 *.后缀）',
 'zh-TW': '網站（主機名稱或 *.後綴）'},
'Turn {0}': {
 'de': 'Abschnitt {0}', 'es': 'Turno {0}', 'fr': 'Tour {0}',
 'ja': 'ターン {0}', 'ko': '턴 {0}', 'pt-BR': 'Turno {0}',
 'zh-CN': '第 {0} 轮', 'zh-TW': '第 {0} 輪'},
'Undo reset': {
 'de': 'Zurücksetzung rückgängig machen', 'es': 'Deshacer restablecimiento',
 'fr': 'Annuler la réinitialisation', 'ja': 'リセットを元に戻す',
 'ko': '초기화 되돌리기', 'pt-BR': 'Desfazer redefinição',
 'zh-CN': '撤销重置', 'zh-TW': '復原重設'},
}


def unquote(s):
    out = []
    i = 0
    while i < len(s):
        c = s[i]
        if c == '\\' and i + 1 < len(s):
            n = s[i + 1]
            if n == 'n': out.append('\n')
            elif n == 't': out.append('\t')
            elif n == '"': out.append('"')
            elif n == '\\': out.append('\\')
            else: out.append(n)
            i += 2
        else:
            out.append(c)
            i += 1
    return ''.join(out)


def po_quote(s):
    return s.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n')


def fill(path, locale):
    src = open(path, encoding='utf-8').read()
    blocks = src.split('\n\n')
    filled = 0
    for idx, block in enumerate(blocks):
        m = None
        for line in block.split('\n'):
            if line.startswith('msgid '):
                m = line
                break
        if m is None:
            continue
        msgid_raw = m[len('msgid '):].strip()
        if msgid_raw == '""':
            continue  # the PO header
        if msgid_raw.startswith('"') and msgid_raw.endswith('"'):
            msgid_raw = msgid_raw[1:-1]
        msgid = unquote(msgid_raw)
        if msgid not in T:
            continue
        translation = T[msgid][locale]
        lines = block.split('\n')
        out_lines = []
        replaced = False
        in_msgstr = False
        for line in lines:
            if line.startswith('msgstr'):
                out_lines.append('msgstr "' + po_quote(translation) + '"')
                replaced = True
                in_msgstr = True
            elif in_msgstr and line.startswith('"'):
                continue  # drop continued msgstr lines
            else:
                out_lines.append(line)
        if replaced:
            blocks[idx] = '\n'.join(out_lines)
            filled += 1
    open(path, 'w', encoding='utf-8').write('\n\n'.join(blocks))
    return filled


def main():
    locales = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']
    failures = []
    for loc in locales:
        path = 'packages/extension/src/locales/' + loc + '/messages.po'
        filled = fill(path, loc)
        expected = len(T)
        print(loc + ': filled ' + str(filled) + '/' + str(expected))
        if filled != expected:
            failures.append((loc, filled, expected))
    if failures:
        for loc, filled, expected in failures:
            print('FAIL ' + loc + ': ' + str(filled) + ' of ' + str(expected), file=sys.stderr)
        sys.exit(1)
    print('all locales complete')


main()
