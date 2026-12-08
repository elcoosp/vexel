#!/usr/bin/env python3
"""Fill the 23 new M56 strings into all non-en locale catalogs.

Parses .po entries as blank-line-separated blocks (robust to multi-line
msgids) and replaces empty msgstr blocks for known msgids. Exits 1 unless
every locale got exactly 23 translations.
"""
import sys
import re

T = {
'{0} files': {'de': '{0} Dateien', 'es': '{0} archivos', 'fr': '{0} fichiers', 'ja': '{0} 件のファイル', 'ko': '파일 {0}개', 'pt-BR': '{0} arquivos', 'zh-CN': '{0} 个文件', 'zh-TW': '{0} 個檔案'},
'Applied {0} files': {'de': '{0} Dateien angewendet', 'es': 'Se aplicaron {0} archivos', 'fr': '{0} fichiers appliqués', 'ja': '{0} 件のファイルを適用しました', 'ko': '파일 {0}개를 적용했습니다', 'pt-BR': '{0} arquivos aplicados', 'zh-CN': '已应用 {0} 个文件', 'zh-TW': '已套用 {0} 個檔案'},
'Apply all': {'de': 'Alle anwenden', 'es': 'Aplicar todo', 'fr': 'Tout appliquer', 'ja': 'すべて適用', 'ko': '모두 적용', 'pt-BR': 'Aplicar tudo', 'zh-CN': '全部应用', 'zh-TW': '全部套用'},
'Apply all blocked by policy: {0}': {'de': 'Alle anwenden durch Richtlinie blockiert: {0}', 'es': 'Aplicar todo bloqueado por la política: {0}', 'fr': 'Tout appliquer bloqué par la politique : {0}', 'ja': 'すべて適用はポリシーでブロックされました: {0}', 'ko': '모두 적용이 정책에 의해 차단되었습니다: {0}', 'pt-BR': 'Aplicar tudo bloqueado pela política: {0}', 'zh-CN': '策略已阻止全部应用：{0}', 'zh-TW': '原則已封鎖全部套用：{0}'},
'Apply every file of this answer as one atomic batch': {'de': 'Alle Dateien dieser Antwort als einen atomaren Stapel anwenden', 'es': 'Aplica todos los archivos de esta respuesta como un lote atómico', 'fr': 'Applique tous les fichiers de cette réponse comme un lot atomique', 'ja': 'この回答のすべてのファイルを 1 つのアトミックなバッチとして適用', 'ko': '이 답변의 모든 파일을 하나의 원자적 배치로 적용', 'pt-BR': 'Aplica todos os arquivos desta resposta como um lote atômico', 'zh-CN': '将此回答的所有文件作为一个原子批次应用', 'zh-TW': '將此回答的所有檔案作為一個原子批次套用'},
'Applying {0} files…': {'de': 'Wende {0} Dateien an…', 'es': 'Aplicando {0} archivos…', 'fr': 'Application de {0} fichiers…', 'ja': '{0} 件のファイルを適用中…', 'ko': '파일 {0}개 적용 중…', 'pt-BR': 'Aplicando {0} arquivos…', 'zh-CN': '正在应用 {0} 个文件…', 'zh-TW': '正在套用 {0} 個檔案…'},
'Batch failed at {0} — rolled back {1} files': {'de': 'Stapel fehlgeschlagen bei {0} — {1} Dateien zurückgerollt', 'es': 'El lote falló en {0} — se revirtieron {1} archivos', 'fr': 'Échec du lot à {0} — {1} fichiers annulés', 'ja': 'バッチが {0} で失敗 — {1} 件のファイルをロールバックしました', 'ko': '배치가 {0}에서 실패 — 파일 {1}개를 롤백했습니다', 'pt-BR': 'O lote falhou em {0} — {1} arquivos revertidos', 'zh-CN': '批次在 {0} 处失败 — 已回滚 {1} 个文件', 'zh-TW': '批次在 {0} 處失敗 — 已復原 {1} 個檔案'},
'Batch undone': {'de': 'Stapel zurückgerollt', 'es': 'Lote revertido', 'fr': 'Lot annulé', 'ja': 'バッチを元に戻しました', 'ko': '배치를 되돌렸습니다', 'pt-BR': 'Lote revertido', 'zh-CN': '批次已撤销', 'zh-TW': '批次已復原'},
'Diff preview: {0}': {'de': 'Diff-Vorschau: {0}', 'es': 'Vista previa del diff: {0}', 'fr': 'Aperçu du diff : {0}', 'ja': '差分プレビュー: {0}', 'ko': 'diff 미리보기: {0}', 'pt-BR': 'Pré-visualização do diff: {0}', 'zh-CN': '差异预览：{0}', 'zh-TW': '差異預覽：{0}'},
'Download the files of this answer as one zip archive': {'de': 'Die Dateien dieser Antwort als ein Zip-Archiv herunterladen', 'es': 'Descarga los archivos de esta respuesta como un archivo zip', 'fr': 'Télécharge les fichiers de cette réponse dans une archive zip', 'ja': 'この回答のファイルを 1 つの zip アーカイブとしてダウンロード', 'ko': '이 답변의 파일을 하나의 zip 아카이브로 다운로드', 'pt-BR': 'Baixa os arquivos desta resposta como um arquivo zip', 'zh-CN': '将此回答的文件下载为一个 zip 压缩包', 'zh-TW': '將此回答的檔案下載為一個 zip 壓縮包'},
'Download zip': {'de': 'Zip herunterladen', 'es': 'Descargar zip', 'fr': 'Télécharger le zip', 'ja': 'zip をダウンロード', 'ko': 'zip 다운로드', 'pt-BR': 'Baixar zip', 'zh-CN': '下载 zip', 'zh-TW': '下載 zip'},
'Duplicate target': {'de': 'Doppeltes Ziel', 'es': 'Destino duplicado', 'fr': 'Cible dupliquée', 'ja': '重複するターゲット', 'ko': '중복 대상', 'pt-BR': 'Destino duplicado', 'zh-CN': '重复目标', 'zh-TW': '重複目標'},
'Multi-file answer': {'de': 'Mehrdatei-Antwort', 'es': 'Respuesta multiarchivo', 'fr': 'Réponse multi-fichiers', 'ja': '複数ファイルの回答', 'ko': '다중 파일 답변', 'pt-BR': 'Resposta multiarquivo', 'zh-CN': '多文件回答', 'zh-TW': '多檔案回答'},
'New': {'de': 'Neu', 'es': 'Nuevo', 'fr': 'Nouveau', 'ja': '新規', 'ko': '새 파일', 'pt-BR': 'Novo', 'zh-CN': '新建', 'zh-TW': '新建'},
'Nothing safe to archive — every path was refused': {'de': 'Nichts Sicheres zu archivieren — jeder Pfad wurde abgelehnt', 'es': 'Nada seguro que archivar — se rechazó cada ruta', 'fr': 'Rien de sûr à archiver — tous les chemins ont été refusés', 'ja': 'アーカイブできる安全なものがありません — すべてのパスが拒否されました', 'ko': '안전하게 보관할 것이 없습니다 — 모든 경로가 거부되었습니다', 'pt-BR': 'Nada seguro para arquivar — todos os caminhos foram recusados', 'zh-CN': '没有可安全归档的内容 — 所有路径均被拒绝', 'zh-TW': '沒有可安全封存的內容 — 所有路徑均被拒絕'},
'Policy refuses': {'de': 'Richtlinie lehnt ab', 'es': 'La política lo rechaza', 'fr': 'La politique refuse', 'ja': 'ポリシーが拒否', 'ko': '정책이 거부', 'pt-BR': 'A política recusa', 'zh-CN': '策略拒绝', 'zh-TW': '原則拒絕'},
'Reading disk state…': {'de': 'Festplattenzustand wird gelesen…', 'es': 'Leyendo el estado del disco…', 'fr': "Lecture de l'état du disque…", 'ja': 'ディスク状態を読み込み中…', 'ko': '디스크 상태를 읽는 중…', 'pt-BR': 'Lendo o estado do disco…', 'zh-CN': '正在读取磁盘状态…', 'zh-TW': '正在讀取磁碟狀態…'},
'Skipped {0} unsafe path(s): {1}': {'de': '{0} unsichere(n) Pfad/Pfade übersprungen: {1}', 'es': 'Se omitieron {0} ruta(s) insegura(s): {1}', 'fr': '{0} chemin(s) dangereux ignorés : {1}', 'ja': '安全でないパス {0} 件をスキップ: {1}', 'ko': '안전하지 않은 경로 {0}개를 건너뜀: {1}', 'pt-BR': '{0} caminho(s) inseguro(s) ignorado(s): {1}', 'zh-CN': '已跳过 {0} 个不安全路径：{1}', 'zh-TW': '已跳過 {0} 個不安全路徑：{1}'},
'Suspicious path': {'de': 'Verdächtiger Pfad', 'es': 'Ruta sospechosa', 'fr': 'Chemin suspect', 'ja': '疑わしいパス', 'ko': '의심스러운 경로', 'pt-BR': 'Caminho suspeito', 'zh-CN': '可疑路径', 'zh-TW': '可疑路徑'},
'Undo all': {'de': 'Alles zurücksetzen', 'es': 'Deshacer todo', 'fr': 'Tout annuler', 'ja': 'すべて元に戻す', 'ko': '모두 되돌리기', 'pt-BR': 'Desfazer tudo', 'zh-CN': '全部撤销', 'zh-TW': '全部復原'},
'Undo failed for some files': {'de': 'Das Zurücksetzen schlug für einige Dateien fehl', 'es': 'No se pudo deshacer para algunos archivos', 'fr': "L'annulation a échoué pour certains fichiers", 'ja': '一部のファイルを元に戻せませんでした', 'ko': '일부 파일을 되돌리지 못했습니다', 'pt-BR': 'Não foi possível desfazer alguns arquivos', 'zh-CN': '部分文件撤销失败', 'zh-TW': '部分檔案復原失敗'},
'Zip downloaded ({0} files)': {'de': 'Zip heruntergeladen ({0} Dateien)', 'es': 'Zip descargado ({0} archivos)', 'fr': 'Zip téléchargé ({0} fichiers)', 'ja': 'zip をダウンロードしました（{0} 件のファイル）', 'ko': 'zip을 다운로드했습니다(파일 {0}개)', 'pt-BR': 'Zip baixado ({0} arquivos)', 'zh-CN': 'zip 已下载（{0} 个文件）', 'zh-TW': 'zip 已下載（{0} 個檔案）'},
'Zip may contain secrets: {0}': {'de': 'Zip könnte Geheimnisse enthalten: {0}', 'es': 'El zip puede contener secretos: {0}', 'fr': 'Le zip peut contenir des secrets : {0}', 'ja': 'zip にシークレットが含まれている可能性があります: {0}', 'ko': 'zip에 시크릿이 포함되어 있을 수 있습니다: {0}', 'pt-BR': 'O zip pode conter segredos: {0}', 'zh-CN': 'zip 可能包含机密信息：{0}', 'zh-TW': 'zip 可能包含機密資訊：{0}'},
}

def unquote(s):
    # po string literal body -> value (handles \\, \", \n, \t)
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
    # Split into blocks on blank lines; keep the separators.
    blocks = re.split(r'(\n\n+)', src)
    filled = 0
    for bi, block in enumerate(blocks):
        if not block.strip() or '\n\n' in block:
            continue
        if 'msgid ' not in block:
            continue
        # Parse msgid lines and msgstr lines.
        lines = block.split('\n')
        id_lines = []
        str_lines = []
        mode = None
        for ln in lines:
            if ln.startswith('msgid '):
                mode = 'id'
                id_lines.append(ln[6:].strip())
            elif ln.startswith('msgstr '):
                mode = 'str'
                str_lines.append(ln[7:].strip())
            elif ln.startswith('#'):
                mode = None
            elif ln.startswith('"'):
                (id_lines if mode == 'id' else str_lines).append(ln.strip())
        if not id_lines:
            continue
        mid = unquote(''.join(x[1:-1] for x in id_lines))
        val = unquote(''.join(x[1:-1] for x in str_lines))
        if val == '' and mid in T:
            tr = T[mid][locale]
            blocks[bi] = block[:block.index('msgstr ')] + 'msgstr "' + po_quote(tr) + '"\n'
            filled += 1
    open(path, 'w', encoding='utf-8').write(''.join(blocks))
    return filled

LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']
total = 0
failed = []
for loc in LOCALES:
    p = f'packages/extension/src/locales/{loc}/messages.po'
    n = fill(p, loc)
    print(loc, 'filled', n)
    total += n
    if n != len(T):
        failed.append(loc)
print('total filled:', total)
sys.exit(0 if not failed else 1)
