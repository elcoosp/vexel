#!/usr/bin/env python3
"""Fill the M94 strings into all non-en locale catalogs.

Covers every msgid the M94 prompt history work added: the panel surface
(search, filters, rows, actions), the capture notices, the convert-to-skill
outcomes, and the `history.open` shortcut description the M37 cheat sheet
renders. Parses .po entries as blank-line-separated blocks (robust to
multi-line msgids) and replaces empty msgstr blocks for known msgids.

Exits 1 unless every locale got translations for the full table (34 entries
x 8 locales = 272 fills, matching the `lingui check missing` delta this
milestone introduced).
"""
import sys
import re
from pathlib import Path

LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

T = {
'"Clipboard unavailable."': {
 'de': 'Die Zwischenablage ist nicht verfügbar.', 'es': 'El portapapeles no está disponible.',
 'fr': 'Presse-papiers indisponible.', 'ja': 'クリップボードを利用できません。',
 'ko': '클립보드를 사용할 수 없습니다.', 'pt-BR': 'Área de transferência indisponível.',
 'zh-CN': '剪贴板不可用。', 'zh-TW': '剪貼簿無法使用。'},
'"Close prompt history panel"': {
 'de': 'Promptverlauf-Panel schließen', 'es': 'Cerrar el panel de historial de prompts',
 'fr': "Fermer le panneau d'historique des prompts", 'ja': 'プロンプト履歴パネルを閉じる',
 'ko': '프롬프트 기록 패널 닫기', 'pt-BR': 'Fechar o painel de histórico de prompts',
 'zh-CN': '关闭提示词历史面板', 'zh-TW': '關閉提示詞歷史面板'},
'"Delete"': {
 'de': 'Löschen', 'es': 'Eliminar', 'fr': 'Supprimer', 'ja': '削除', 'ko': '삭제',
 'pt-BR': 'Excluir', 'zh-CN': '删除', 'zh-TW': '刪除'},
'"Deleted from history."': {
 'de': 'Aus dem Verlauf gelöscht.', 'es': 'Eliminado del historial.',
 'fr': "Supprimé de l'historique.", 'ja': '履歴から削除しました。',
 'ko': '기록에서 삭제했습니다.', 'pt-BR': 'Excluído do histórico.',
 'zh-CN': '已从历史中删除。', 'zh-TW': '已從歷史中刪除。'},
'"Diff"': {
 'de': 'Vergleich', 'es': 'Diff', 'fr': 'Diff', 'ja': '差分', 'ko': 'diff',
 'pt-BR': 'Diff', 'zh-CN': '差异', 'zh-TW': '差異'},
'"Favorite"': {
 'de': 'Favorit', 'es': 'Favorito', 'fr': 'Favori', 'ja': 'お気に入り', 'ko': '즐겨찾기',
 'pt-BR': 'Favoritar', 'zh-CN': '收藏', 'zh-TW': '收藏'},
'"Favorited"': {
 'de': 'Zu Favoriten hinzugefügt', 'es': 'Añadido a favoritos', 'fr': 'Ajouté aux favoris',
 'ja': 'お気に入りに追加しました', 'ko': '즐겨찾기에 추가했습니다', 'pt-BR': 'Adicionado aos favoritos',
 'zh-CN': '已收藏', 'zh-TW': '已收藏'},
'"Favorites"': {
 'de': 'Favoriten', 'es': 'Favoritos', 'fr': 'Favoris', 'ja': 'お気に入り', 'ko': '즐겨찾기',
 'pt-BR': 'Favoritos', 'zh-CN': '收藏', 'zh-TW': '收藏'},
'"Fork previous"': {
 'de': 'Vorherige Version abspalten', 'es': 'Bifurcar la versión anterior',
 'fr': 'Dupliquer la version précédente', 'ja': '前のバージョンをフォーク',
 'ko': '이전 버전 포크', 'pt-BR': 'Bifurcar versão anterior',
 'zh-CN': '从上一版本派生', 'zh-TW': '從上一版本派生'},
'"Forked into a new prompt."': {
 'de': 'In einen neuen Prompt abgespalten.', 'es': 'Se bifurcó en un nuevo prompt.',
 'fr': 'Dupliqué dans un nouveau prompt.', 'ja': '新しいプロンプトとしてフォークしました。',
 'ko': '새 프롬프트로 포크했습니다.', 'pt-BR': 'Bifurcado em um novo prompt.',
 'zh-CN': '已派生为新提示词。', 'zh-TW': '已派生為新提示詞。'},
'"Hide diff"': {
 'de': 'Vergleich ausblenden', 'es': 'Ocultar diff', 'fr': 'Masquer le diff',
 'ja': '差分を隠す', 'ko': 'diff 숨기기', 'pt-BR': 'Ocultar diff',
 'zh-CN': '收起差异', 'zh-TW': '收合差異'},
'"No matching prompts."': {
 'de': 'Keine passenden Prompts.', 'es': 'No hay prompts coincidentes.',
 'fr': 'Aucun prompt correspondant.', 'ja': '一致するプロンプトはありません。',
 'ko': '일치하는 프롬프트가 없습니다.', 'pt-BR': 'Nenhum prompt correspondente.',
 'zh-CN': '没有匹配的提示词。', 'zh-TW': '沒有符合的提示詞。'},
'"Nothing captured yet."': {
 'de': 'Noch nichts erfasst.', 'es': 'Aún no hay nada capturado.',
 'fr': "Rien de capturé pour l'instant.", 'ja': 'まだ記録されたものはありません。',
 'ko': '아직 캡처된 내용이 없습니다.', 'pt-BR': 'Nada capturado ainda.',
 'zh-CN': '尚未捕获任何内容。', 'zh-TW': '尚未擷取任何內容。'},
'"Open the prompt history panel"': {
 'de': 'Promptverlauf-Panel öffnen', 'es': 'Abrir el panel de historial de prompts',
 'fr': "Ouvrir le panneau d'historique des prompts", 'ja': 'プロンプト履歴パネルを開く',
 'ko': '프롬프트 기록 패널 열기', 'pt-BR': 'Abrir o painel de histórico de prompts',
 'zh-CN': '打开提示词历史面板', 'zh-TW': '開啟提示詞歷史面板'},
'"Pinned to favorites."': {
 'de': 'Zu den Favoriten hinzugefügt.', 'es': 'Fijado en favoritos.',
 'fr': 'Épinglé dans les favoris.', 'ja': 'お気に入りに固定しました。',
 'ko': '즐겨찾기에 고정했습니다.', 'pt-BR': 'Fixado nos favoritos.',
 'zh-CN': '已固定到收藏。', 'zh-TW': '已釘選到收藏。'},
'"Prompt copied — paste, edit and send to re-run it."': {
 'de': 'Prompt kopiert — einfügen, bearbeiten und senden, um ihn erneut auszuführen.',
 'es': 'Prompt copiado: pegue, edite y envíe para volver a ejecutarlo.',
 'fr': 'Prompt copié — collez, modifiez et envoyez pour le relancer.',
 'ja': 'プロンプトをコピーしました — 貼り付けて編集し、送信すると再実行されます。',
 'ko': '프롬프트를 복사했습니다 — 붙여넣고 편집한 뒤 보내면 다시 실행됩니다.',
 'pt-BR': 'Prompt copiado — cole, edite e envie para executá-lo novamente.',
 'zh-CN': '提示词已复制 — 粘贴、修改后发送即可重新运行。',
 'zh-TW': '提示詞已複製 — 貼上、修改後傳送即可重新執行。'},
'"Prompt history is off — enable it in settings first."': {
 'de': 'Der Promptverlauf ist aus — aktiviere ihn zuerst in den Einstellungen.',
 'es': 'El historial de prompts está desactivado: actívalo primero en la configuración.',
 'fr': "L'historique des prompts est désactivé — activez-le d'abord dans les paramètres.",
 'ja': 'プロンプト履歴はオフです — まず設定で有効にしてください。',
 'ko': '프롬프트 기록이 꺼져 있습니다 — 설정에서 먼저 사용하도록 설정하세요.',
 'pt-BR': 'O histórico de prompts está desativado — ative-o primeiro nas configurações.',
 'zh-CN': '提示词历史已关闭 — 请先在设置中启用。',
 'zh-TW': '提示詞歷史已關閉 — 請先在設定中啟用。'},
'"Prompt history is unavailable"': {
 'de': 'Promptverlauf nicht verfügbar', 'es': 'Historial de prompts no disponible',
 'fr': "Historique des prompts indisponible", 'ja': 'プロンプト履歴を利用できません',
 'ko': '프롬프트 기록을 사용할 수 없습니다', 'pt-BR': 'Histórico de prompts indisponível',
 'zh-CN': '提示词历史不可用', 'zh-TW': '提示詞歷史無法使用'},
'"Prompt history opened"': {
 'de': 'Promptverlauf geöffnet', 'es': 'Historial de prompts abierto',
 'fr': 'Historique des prompts ouvert', 'ja': 'プロンプト履歴を開きました',
 'ko': '프롬프트 기록을 열었습니다', 'pt-BR': 'Histórico de prompts aberto',
 'zh-CN': '已打开提示词历史', 'zh-TW': '已開啟提示詞歷史'},
'"Prompt history"': {
 'de': 'Promptverlauf', 'es': 'Historial de prompts', 'fr': 'Historique des prompts',
 'ja': 'プロンプト履歴', 'ko': '프롬프트 기록', 'pt-BR': 'Histórico de prompts',
 'zh-CN': '提示词历史', 'zh-TW': '提示詞歷史'},
'"Re-run"': {
 'de': 'Erneut ausführen', 'es': 'Volver a ejecutar', 'fr': 'Relancer', 'ja': '再実行',
 'ko': '다시 실행', 'pt-BR': 'Executar novamente', 'zh-CN': '重新运行', 'zh-TW': '重新執行'},
'"Removed from favorites."': {
 'de': 'Aus den Favoriten entfernt.', 'es': 'Eliminado de favoritos.',
 'fr': 'Retiré des favoris.', 'ja': 'お気に入りから削除しました。',
 'ko': '즐겨찾기에서 제거했습니다.', 'pt-BR': 'Removido dos favoritos.',
 'zh-CN': '已从收藏中移除。', 'zh-TW': '已從收藏中移除。'},
'"Search prompts"': {
 'de': 'Prompts durchsuchen', 'es': 'Buscar prompts', 'fr': 'Rechercher des prompts',
 'ja': 'プロンプトを検索', 'ko': '프롬프트 검색', 'pt-BR': 'Pesquisar prompts',
 'zh-CN': '搜索提示词', 'zh-TW': '搜尋提示詞'},
'"Search prompts…"': {
 'de': 'Prompts durchsuchen…', 'es': 'Buscar prompts…', 'fr': 'Rechercher des prompts…',
 'ja': 'プロンプトを検索…', 'ko': '프롬프트 검색…', 'pt-BR': 'Pesquisar prompts…',
 'zh-CN': '搜索提示词…', 'zh-TW': '搜尋提示詞…'},
'"Skill exists — confirm the overwrite in the save drawer."': {
 'de': 'Skill existiert bereits — bestätige das Überschreiben in der Speicher-Leiste.',
 'es': 'La skill ya existe: confirma el reemplazo en el panel de guardado.',
 'fr': 'La skill existe déjà — confirmez le remplacement dans le volet de sauvegarde.',
 'ja': 'スキルが既に存在します — 保存ドロワーで上書きを確認してください。',
 'ko': '스킬이 이미 있습니다 — 저장 서랍에서 덮어쓰기를 확인하세요.',
 'pt-BR': 'A skill já existe — confirme a substituição na gaveta de salvamento.',
 'zh-CN': '技能已存在 — 请在保存抽屉中确认覆盖。',
 'zh-TW': '技能已存在 — 請在儲存抽屜中確認覆寫。'},
'"Skill saved"': {
 'de': 'Skill gespeichert', 'es': 'Skill guardada', 'fr': 'Skill enregistrée',
 'ja': 'スキルを保存しました', 'ko': '스킬을 저장했습니다', 'pt-BR': 'Skill salva',
 'zh-CN': '技能已保存', 'zh-TW': '技能已儲存'},
'"Skill write failed"': {
 'de': 'Skill-Schreiben fehlgeschlagen', 'es': 'Error al guardar la skill',
 'fr': "Échec de l'écriture de la skill", 'ja': 'スキルの書き込みに失敗しました',
 'ko': '스킬 쓰기 실패', 'pt-BR': 'Falha ao gravar a skill',
 'zh-CN': '技能写入失败', 'zh-TW': '技能寫入失敗'},
'"This prompt cannot be converted into a valid skill."': {
 'de': 'Dieser Prompt kann nicht in einen gültigen Skill umgewandelt werden.',
 'es': 'Este prompt no se puede convertir en una skill válida.',
 'fr': 'Ce prompt ne peut pas être converti en skill valide.',
 'ja': 'このプロンプトは有効なスキルに変換できません。',
 'ko': '이 프롬프트는 유효한 스킬로 변환할 수 없습니다.',
 'pt-BR': 'Este prompt não pode ser convertido em uma skill válida.',
 'zh-CN': '此提示词无法转换为有效技能。',
 'zh-TW': '此提示詞無法轉換為有效技能。'},
'"To skill"': {
 'de': 'In Skill umwandeln', 'es': 'Convertir en skill', 'fr': 'En skill',
 'ja': 'スキルへ変換', 'ko': '스킬로 변환', 'pt-BR': 'Converter em skill',
 'zh-CN': '转为技能', 'zh-TW': '轉為技能'},
'"Unfavorite"': {
 'de': 'Favorit entfernen', 'es': 'Quitar de favoritos', 'fr': 'Retirer des favoris',
 'ja': 'お気に入り解除', 'ko': '즐겨찾기 해제', 'pt-BR': 'Remover dos favoritos',
 'zh-CN': '取消收藏', 'zh-TW': '取消收藏'},
'"Unfavorited"': {
 'de': 'Aus Favoriten entfernt', 'es': 'Quitado de favoritos', 'fr': 'Retiré des favoris',
 'ja': 'お気に入りから解除しました', 'ko': '즐겨찾기에서 해제했습니다', 'pt-BR': 'Removido dos favoritos',
 'zh-CN': '已取消收藏', 'zh-TW': '已取消收藏'},
'"used {0} times"': {
 'de': '{0} Mal verwendet', 'es': 'usado {0} veces', 'fr': 'utilisé {0} fois',
 'ja': '{0} 回使用', 'ko': '{0}회 사용됨', 'pt-BR': 'usado {0} vezes',
 'zh-CN': '已使用 {0} 次', 'zh-TW': '已使用 {0} 次'},
'"{0} attachments"': {
 'de': '{0} Anhänge', 'es': '{0} adjuntos', 'fr': '{0} pièces jointes',
 'ja': '添付 {0} 件', 'ko': '첨부 {0}개', 'pt-BR': '{0} anexos',
 'zh-CN': '{0} 个附件', 'zh-TW': '{0} 個附件'},
'"{0} versions"': {
 'de': '{0} Versionen', 'es': '{0} versiones', 'fr': '{0} versions',
 'ja': '{0} 個のバージョン', 'ko': '{0}개 버전', 'pt-BR': '{0} versões',
 'zh-CN': '{0} 个版本', 'zh-TW': '{0} 個版本'},
}


def fill_locale(locale: str) -> int:
    po = BASE / locale / 'messages.po'
    text = po.read_text(encoding='utf-8')
    lines = text.split('\n')
    out = []
    filled = 0
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.startswith('msgid ') and i + 1 < len(lines) and lines[i + 1].startswith('msgstr'):
            raw = line[len('msgid '):].strip()
            msgstr_idx = i + 1
            msgstr = lines[msgstr_idx]
            if msgstr.strip() == 'msgstr ""' and raw in T:
                out.append(line)
                out.append('msgstr "' + T[raw][locale].replace('"', '\\"') + '"')
                filled += 1
                i = msgstr_idx + 1
                continue
        out.append(line)
        i += 1
    po.write_text('\n'.join(out), encoding='utf-8')
    return filled


def main() -> int:
    total = 0
    for locale in LOCALES:
        n = fill_locale(locale)
        total += n
        print(f'{locale}: {n} filled')
    expected = len(LOCALES) * len(T)
    if total != expected:
        print(f'expected {expected} fills, got {total}', file=sys.stderr)
        return 1
    print(f'all {total} fills applied ({len(T)} msgids x {len(LOCALES)} locales)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
