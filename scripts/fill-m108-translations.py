#!/usr/bin/env python3
"""Fill the M108 strings into all non-en locale catalogs.

Covers every msgid the M108 thread library work added: the library panel
(capture, view filters, rows, tags, import/export, clear-all), the capture
notices, and the `library.open` shortcut description the M37 cheat sheet
renders. Parses .po entries as blank-line-separated blocks (robust to
multi-line msgids) and replaces empty msgstr blocks for known msgids.

Exits 1 unless every locale got translations for the full table (36 entries
x 8 locales = 288 fills, matching the `lingui check missing` delta this
milestone introduced). Reuses the established translations for "turns"
(Antworten / réponses / ターン / 턴 / 轮 / respuestas / turnos).
"""
import sys
import re
from pathlib import Path

LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

T = {
'"Add tag to this thread"': {
 'de': 'Tag zu diesem Thread hinzufügen', 'es': 'Añadir etiqueta a este hilo',
 'fr': 'Ajouter une étiquette à ce fil', 'ja': 'このスレッドにタグを追加',
 'ko': '이 스레드에 태그 추가', 'pt-BR': 'Adicionar etiqueta a esta conversa',
 'zh-CN': '为此会话添加标签', 'zh-TW': '為此會話新增標籤'},
'"Add tag…"': {
 'de': 'Tag hinzufügen…', 'es': 'Añadir etiqueta…', 'fr': 'Ajouter une étiquette…',
 'ja': 'タグを追加…', 'ko': '태그 추가…', 'pt-BR': 'Adicionar etiqueta…',
 'zh-CN': '添加标签…', 'zh-TW': '新增標籤…'},
'"Already in the library — duplicate skipped."': {
 'de': 'Bereits in der Bibliothek — Dublette übersprungen.',
 'es': 'Ya está en la biblioteca — duplicado omitido.',
 'fr': 'Déjà dans la bibliothèque — doublon ignoré.',
 'ja': 'すでにライブラリにあります — 重複をスキップしました。',
 'ko': '이미 라이브러리에 있습니다 — 중복을 건너뛰었습니다.',
 'pt-BR': 'Já está na biblioteca — duplicado ignorado.',
 'zh-CN': '已在库中 — 跳过重复项。', 'zh-TW': '已在庫中 — 跳過重複項。'},
'"Archive"': {
 'de': 'Archivieren', 'es': 'Archivar', 'fr': 'Archiver', 'ja': 'アーカイブ',
 'ko': '보관', 'pt-BR': 'Arquivar', 'zh-CN': '归档', 'zh-TW': '封存'},
'"Archived"': {
 'de': 'Archiviert', 'es': 'Archivadas', 'fr': 'Archivés', 'ja': 'アーカイブ済み',
 'ko': '보관됨', 'pt-BR': 'Arquivadas', 'zh-CN': '已归档', 'zh-TW': '已封存'},
'"Capture failed"': {
 'de': 'Erfassung fehlgeschlagen', 'es': 'Error al capturar', 'fr': 'Échec de la capture',
 'ja': 'キャプチャに失敗しました', 'ko': '캡처 실패', 'pt-BR': 'Falha ao capturar',
 'zh-CN': '捕获失败', 'zh-TW': '擷取失敗'},
'"Capture this thread"': {
 'de': 'Diesen Thread erfassen', 'es': 'Capturar esta conversación', 'fr': 'Capturer ce fil',
 'ja': 'このスレッドをキャプチャ', 'ko': '이 스레드 캡처', 'pt-BR': 'Capturar esta conversa',
 'zh-CN': '捕获当前会话', 'zh-TW': '擷取目前會話'},
'"Clear all"': {
 'de': 'Alles löschen', 'es': 'Borrar todo', 'fr': 'Tout effacer', 'ja': 'すべて消去',
 'ko': '모두 지우기', 'pt-BR': 'Limpar tudo', 'zh-CN': '全部清除', 'zh-TW': '全部清除'},
'"Click again to clear everything"': {
 'de': 'Zum endgültigen Löschen erneut klicken',
 'es': 'Haga clic de nuevo para borrar todo',
 'fr': 'Cliquez à nouveau pour tout effacer',
 'ja': 'もう一度クリックするとすべて消去されます',
 'ko': '한 번 더 클릭하면 모두 지워집니다',
 'pt-BR': 'Clique novamente para limpar tudo',
 'zh-CN': '再次点击以全部清除', 'zh-TW': '再次點擊以全部清除'},
'"Close thread library panel"': {
 'de': 'Thread-Bibliothek schließen', 'es': 'Cerrar la biblioteca de conversaciones',
 'fr': 'Fermer la bibliothèque de fils', 'ja': 'スレッドライブラリを閉じる',
 'ko': '스레드 라이브러리 닫기', 'pt-BR': 'Fechar a biblioteca de conversas',
 'zh-CN': '关闭会话库面板', 'zh-TW': '關閉會話庫面板'},
'"Export JSON"': {
 'de': 'JSON exportieren', 'es': 'Exportar JSON', 'fr': 'Exporter en JSON',
 'ja': 'JSON をエクスポート', 'ko': 'JSON 내보내기', 'pt-BR': 'Exportar JSON',
 'zh-CN': '导出 JSON', 'zh-TW': '匯出 JSON'},
'"Export Markdown"': {
 'de': 'Markdown exportieren', 'es': 'Exportar Markdown', 'fr': 'Exporter en Markdown',
 'ja': 'Markdown をエクスポート', 'ko': 'Markdown 내보내기', 'pt-BR': 'Exportar Markdown',
 'zh-CN': '导出 Markdown', 'zh-TW': '匯出 Markdown'},
'"Import failed"': {
 'de': 'Import fehlgeschlagen', 'es': 'Error al importar',
 'fr': "Échec de l'importation", 'ja': 'インポートに失敗しました',
 'ko': '가져오기 실패', 'pt-BR': 'Falha ao importar',
 'zh-CN': '导入失败', 'zh-TW': '匯入失敗'},
'"Import refused"': {
 'de': 'Import abgelehnt', 'es': 'Importación rechazada', 'fr': 'Importation refusée',
 'ja': 'インポートが拒否されました', 'ko': '가져오기가 거부되었습니다',
 'pt-BR': 'Importação recusada', 'zh-CN': '导入被拒绝', 'zh-TW': '匯入被拒絕'},
'"Import"': {
 'de': 'Importieren', 'es': 'Importar', 'fr': 'Importer', 'ja': 'インポート',
 'ko': '가져오기', 'pt-BR': 'Importar', 'zh-CN': '导入', 'zh-TW': '匯入'},
'"Imported {0} thread(s)"': {
 'de': '{0} Thread(s) importiert', 'es': '{0} conversación(es) importada(s)',
 'fr': '{0} fil(s) importé(s)', 'ja': '{0} 件のスレッドをインポートしました',
 'ko': '스레드 {0}개를 가져왔습니다', 'pt-BR': '{0} conversa(s) importada(s)',
 'zh-CN': '已导入 {0} 个会话', 'zh-TW': '已匯入 {0} 個會話'},
'"Library cleared — everything removed."': {
 'de': 'Bibliothek geleert — alles entfernt.',
 'es': 'Biblioteca borrada — todo eliminado.',
 'fr': 'Bibliothèque vidée — tout supprimé.',
 'ja': 'ライブラリを消去しました — すべて削除されました。',
 'ko': '라이브러리를 비웠습니다 — 모두 제거되었습니다.',
 'pt-BR': 'Biblioteca limpa — tudo removido.',
 'zh-CN': '库已清空 — 一切已删除。', 'zh-TW': '庫已清空 — 一切已刪除。'},
'"Library cleared"': {
 'de': 'Bibliothek geleert', 'es': 'Biblioteca borrada', 'fr': 'Bibliothèque vidée',
 'ja': 'ライブラリを消去しました', 'ko': '라이브러리 비움', 'pt-BR': 'Biblioteca limpa',
 'zh-CN': '库已清空', 'zh-TW': '庫已清空'},
'"No matching threads."': {
 'de': 'Keine passenden Threads.', 'es': 'No hay conversaciones coincidentes.',
 'fr': 'Aucun fil correspondant.', 'ja': '一致するスレッドはありません。',
 'ko': '일치하는 스레드가 없습니다.', 'pt-BR': 'Nenhuma conversa correspondente.',
 'zh-CN': '没有匹配的会话。', 'zh-TW': '沒有符合的會話。'},
'"Open the thread library panel"': {
 'de': 'Thread-Bibliothek öffnen', 'es': 'Abrir la biblioteca de conversaciones',
 'fr': 'Ouvrir la bibliothèque de fils', 'ja': 'スレッドライブラリを開く',
 'ko': '스레드 라이브러리 열기', 'pt-BR': 'Abrir a biblioteca de conversas',
 'zh-CN': '打开会话库面板', 'zh-TW': '開啟會話庫面板'},
'"Pin"': {
 'de': 'Anpinnen', 'es': 'Fijar', 'fr': 'Épingler', 'ja': 'ピン留め',
 'ko': '고정', 'pt-BR': 'Fixar', 'zh-CN': '置顶', 'zh-TW': '置頂'},
'"Search threads"': {
 'de': 'Threads durchsuchen', 'es': 'Buscar conversaciones', 'fr': 'Rechercher des fils',
 'ja': 'スレッドを検索', 'ko': '스레드 검색', 'pt-BR': 'Pesquisar conversas',
 'zh-CN': '搜索会话', 'zh-TW': '搜尋會話'},
'"Search threads…"': {
 'de': 'Threads durchsuchen…', 'es': 'Buscar conversaciones…', 'fr': 'Rechercher des fils…',
 'ja': 'スレッドを検索…', 'ko': '스레드 검색…', 'pt-BR': 'Pesquisar conversas…',
 'zh-CN': '搜索会话…', 'zh-TW': '搜尋會話…'},
'"Tag"': {
 'de': 'Tag setzen', 'es': 'Etiquetar', 'fr': 'Étiqueter', 'ja': 'タグ付け',
 'ko': '태그', 'pt-BR': 'Marcar', 'zh-CN': '加标签', 'zh-TW': '加標籤'},
'"Thread captured"': {
 'de': 'Thread erfasst', 'es': 'Conversación capturada', 'fr': 'Fil capturé',
 'ja': 'スレッドをキャプチャしました', 'ko': '스레드가 캡처되었습니다',
 'pt-BR': 'Conversa capturada', 'zh-CN': '会话已捕获', 'zh-TW': '會話已擷取'},
'"Thread library is off — enable it in settings first."': {
 'de': 'Die Thread-Bibliothek ist aus — aktivieren Sie sie zuerst in den Einstellungen.',
 'es': 'La biblioteca de conversaciones está desactivada — actívela primero en la configuración.',
 'fr': "La bibliothèque de fils est désactivée — activez-la d'abord dans les paramètres.",
 'ja': 'スレッドライブラリはオフです — 先に設定で有効にしてください。',
 'ko': '스레드 라이브러리가 꺼져 있습니다 — 먼저 설정에서 활성화하세요.',
 'pt-BR': 'A biblioteca de conversas está desativada — ative-a nas configurações primeiro.',
 'zh-CN': '会话库已关闭 — 请先在设置中启用。',
 'zh-TW': '會話庫已關閉 — 請先在設定中啟用。'},
'"Thread library is unavailable"': {
 'de': 'Thread-Bibliothek ist nicht verfügbar',
 'es': 'La biblioteca de conversaciones no está disponible',
 'fr': "La bibliothèque de fils n'est pas disponible",
 'ja': 'スレッドライブラリを利用できません',
 'ko': '스레드 라이브러리를 사용할 수 없습니다',
 'pt-BR': 'A biblioteca de conversas não está disponível',
 'zh-CN': '会话库不可用', 'zh-TW': '會話庫無法使用'},
'"Thread library opened"': {
 'de': 'Thread-Bibliothek geöffnet', 'es': 'Biblioteca de conversaciones abierta',
 'fr': 'Bibliothèque de fils ouverte', 'ja': 'スレッドライブラリを開きました',
 'ko': '스레드 라이브러리가 열렸습니다', 'pt-BR': 'Biblioteca de conversas aberta',
 'zh-CN': '会话库已打开', 'zh-TW': '會話庫已開啟'},
'"Thread library"': {
 'de': 'Thread-Bibliothek', 'es': 'Biblioteca de conversaciones',
 'fr': 'Bibliothèque de fils', 'ja': 'スレッドライブラリ',
 'ko': '스레드 라이브러리', 'pt-BR': 'Biblioteca de conversas',
 'zh-CN': '会话库', 'zh-TW': '會話庫'},
'"Thread saved to the library"': {
 'de': 'Thread in der Bibliothek gespeichert',
 'es': 'Conversación guardada en la biblioteca',
 'fr': 'Fil enregistré dans la bibliothèque',
 'ja': 'スレッドをライブラリに保存しました',
 'ko': '스레드가 라이브러리에 저장되었습니다',
 'pt-BR': 'Conversa salva na biblioteca',
 'zh-CN': '会话已保存到库', 'zh-TW': '會話已儲存到庫'},
'"Unarchive"': {
 'de': 'Wiederherstellen', 'es': 'Desarchivar', 'fr': 'Désarchiver',
 'ja': 'アーカイブ解除', 'ko': '보관 해제', 'pt-BR': 'Desarquivar',
 'zh-CN': '取消归档', 'zh-TW': '取消封存'},
'"Unpin"': {
 'de': 'Lösen', 'es': 'Dejar de fijar', 'fr': 'Désépingler', 'ja': 'ピン解除',
 'ko': '고정 해제', 'pt-BR': 'Desafixar', 'zh-CN': '取消置顶', 'zh-TW': '取消置頂'},
'"Untitled thread"': {
 'de': 'Unbenannter Thread', 'es': 'Conversación sin título', 'fr': 'Fil sans titre',
 'ja': 'タイトルなしのスレッド', 'ko': '제목 없는 스레드', 'pt-BR': 'Conversa sem título',
 'zh-CN': '未命名会话', 'zh-TW': '未命名會話'},
'"archived"': {
 'de': 'archiviert', 'es': 'archivado', 'fr': 'archivé', 'ja': 'アーカイブ済み',
 'ko': '보관됨', 'pt-BR': 'arquivado', 'zh-CN': '已归档', 'zh-TW': '已封存'},
'"{0} duplicate(s) skipped"': {
 'de': '{0} Dublette(n) übersprungen', 'es': '{0} duplicado(s) omitido(s)',
 'fr': '{0} doublon(s) ignoré(s)', 'ja': '{0} 件の重複をスキップ',
 'ko': '중복 {0}개 건너뜀', 'pt-BR': '{0} duplicado(s) ignorado(s)',
 'zh-CN': '跳过 {0} 个重复项', 'zh-TW': '跳過 {0} 個重複項'},
'"{0} turns"': {
 'de': '{0} Antworten', 'es': '{0} respuestas', 'fr': '{0} réponses',
 'ja': '{0} ターン', 'ko': '턴 {0}개', 'pt-BR': '{0} turnos',
 'zh-CN': '{0} 轮', 'zh-TW': '{0} 輪'},
}


def _po_quote(text: str) -> str:
    return '"' + text.replace('\\', '\\\\').replace('"', '\\"') + '"'


def fill_locale(locale: str) -> int:
    po = BASE / locale / 'messages.po'
    text = po.read_text(encoding='utf-8')
    blocks = text.split('\n\n')
    filled = 0
    for i, block in enumerate(blocks):
        m = re.search(r'^msgid ("(?:[^"\\]|\\.)*")$', block, re.M)
        if not m or m.group(1) not in T:
            continue
        if not re.search(r'^msgstr ""$', block, re.M):
            continue
        translation = T[m.group(1)][locale]
        blocks[i] = re.sub(r'^msgstr ""$', 'msgstr ' + _po_quote(translation), block, flags=re.M)
        filled += 1
    po.write_text('\n\n'.join(blocks), encoding='utf-8')
    return filled


def main() -> int:
    total = 0
    failures = []
    for locale in LOCALES:
        n = fill_locale(locale)
        total += n
        if n != len(T):
            failures.append(locale + ': ' + str(n) + '/' + str(len(T)))
        print(locale, n)
    print('total fills:', total, '(expected', str(len(T) * len(LOCALES)) + ')')
    if failures:
        for f in failures:
            print('INCOMPLETE', f)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
