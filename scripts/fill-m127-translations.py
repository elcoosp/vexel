#!/usr/bin/env python3
"""M127 — fill the new snippet-library strings in every locale catalog (the
M110/M124 fill-script pattern). Placeholders ({0}) are kept verbatim; en
fills from the msgid itself."""

import re
import sys

LOCALES = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']

# msgid → {locale: translation}
T = {
    '{0} duplicate(s) flagged': {
        'de': '{0} Dublette(n) markiert', 'es': '{0} duplicado(s) marcado(s)',
        'fr': '{0} doublon(s) signalé(s)', 'ja': '{0} 件の重複を検出',
        'ko': '{0}개 중복 표시됨', 'pt-BR': '{0} duplicado(s) sinalizado(s)',
        'zh-CN': '标记了 {0} 个重复', 'zh-TW': '標記了 {0} 個重複',
    },
    'Add': {
        'de': 'Hinzufügen', 'es': 'Añadir', 'fr': 'Ajouter', 'ja': '追加',
        'ko': '추가', 'pt-BR': 'Adicionar', 'zh-CN': '添加', 'zh-TW': '新增',
    },
    'All kinds': {
        'de': 'Alle Arten', 'es': 'Todos los tipos', 'fr': 'Tous les types',
        'ja': 'すべての種類', 'ko': '모든 유형', 'pt-BR': 'Todos os tipos',
        'zh-CN': '全部类型', 'zh-TW': '全部類型',
    },
    'Cancel': {
        'de': 'Abbrechen', 'es': 'Cancelar', 'fr': 'Annuler', 'ja': 'キャンセル',
        'ko': '취소', 'pt-BR': 'Cancelar', 'zh-CN': '取消', 'zh-TW': '取消',
    },
    'Close snippet panel': {
        'de': 'Snippet-Panel schließen', 'es': 'Cerrar el panel de snippets',
        'fr': 'Fermer le panneau de snippets', 'ja': 'スニペットパネルを閉じる',
        'ko': '스니펫 패널 닫기', 'pt-BR': 'Fechar o painel de snippets',
        'zh-CN': '关闭代码片段面板', 'zh-TW': '關閉程式碼片段面板',
    },
    'Code': {
        'de': 'Code', 'es': 'Código', 'fr': 'Code', 'ja': 'コード',
        'ko': '코드', 'pt-BR': 'Código', 'zh-CN': '代码', 'zh-TW': '程式碼',
    },
    'Duplicate snippet — already stored': {
        'de': 'Snippet-Dublette — bereits gespeichert',
        'es': 'Snippet duplicado — ya almacenado',
        'fr': 'Snippet en doublon — déjà enregistré',
        'ja': 'スニペットの重複 — すでに保存されています',
        'ko': '중복 스니펫 — 이미 저장되어 있습니다',
        'pt-BR': 'Snippet duplicado — já armazenado',
        'zh-CN': '重复代码片段 — 已存在',
        'zh-TW': '重複程式碼片段 — 已存在',
    },
    'Duplicate snippet — already stored ({0})': {
        'de': 'Snippet-Dublette — bereits gespeichert ({0})',
        'es': 'Snippet duplicado — ya almacenado ({0})',
        'fr': 'Snippet en doublon — déjà enregistré ({0})',
        'ja': 'スニペットの重複 — すでに保存されています（{0}）',
        'ko': '중복 스니펫 — 이미 저장되어 있습니다({0})',
        'pt-BR': 'Snippet duplicado — já armazenado ({0})',
        'zh-CN': '重复代码片段 — 已存在（{0}）',
        'zh-TW': '重複程式碼片段 — 已存在（{0}）',
    },
    'expansion is all-or-nothing.': {
        'de': 'die Ersetzung ist alles-oder-nichts.',
        'es': 'la expansión es todo-o-nada.',
        'fr': "l'expansion est tout-ou-rien.",
        'ja': '展開は全か無かです。',
        'ko': '확장은 전부 아니면 전무입니다.',
        'pt-BR': 'a expansão é tudo-ou-nada.',
        'zh-CN': '展开是全有或全无。',
        'zh-TW': '展開是全有或全無。',
    },
    'Import JSON': {
        'de': 'JSON importieren', 'es': 'Importar JSON', 'fr': 'Importer JSON',
        'ja': 'JSON を取り込む', 'ko': 'JSON 가져오기', 'pt-BR': 'Importar JSON',
        'zh-CN': '导入 JSON', 'zh-TW': '匯入 JSON',
    },
    'Import refused — unknown or corrupt bundle.': {
        'de': 'Import abgelehnt — unbekanntes oder beschädigtes Bundle.',
        'es': 'Importación rechazada — paquete desconocido o corrupto.',
        'fr': 'Importation refusée — paquet inconnu ou corrompu.',
        'ja': '取り込みを拒否しました — 不明または破損したバンドルです。',
        'ko': '가져오기 거부됨 — 알 수 없거나 손상된 번들입니다.',
        'pt-BR': 'Importação recusada — pacote desconhecido ou corrompido.',
        'zh-CN': '导入被拒绝 — 未知或损坏的包。',
        'zh-TW': '匯入被拒絕 — 未知或損壞的套件。',
    },
    'Imported {0} snippet(s)': {
        'de': '{0} Snippet(s) importiert', 'es': '{0} snippet(s) importado(s)',
        'fr': '{0} snippet(s) importé(s)', 'ja': '{0} 件のスニペットを取り込みました',
        'ko': '스니펫 {0}개 가져옴', 'pt-BR': '{0} snippet(s) importado(s)',
        'zh-CN': '已导入 {0} 个代码片段',
        'zh-TW': '已匯入 {0} 個程式碼片段',
    },
    'Insert': {
        'de': 'Einfügen', 'es': 'Insertar', 'fr': 'Insérer', 'ja': '挿入',
        'ko': '삽입', 'pt-BR': 'Inserir', 'zh-CN': '插入', 'zh-TW': '插入',
    },
    'Insert expanded': {
        'de': 'Erweitert einfügen', 'es': 'Insertar expandido',
        'fr': 'Insérer la version développée', 'ja': '展開して挿入',
        'ko': '확장하여 삽입', 'pt-BR': 'Inserir expandido',
        'zh-CN': '插入展开版', 'zh-TW': '插入展開版',
    },
    'Missing variables: {0}': {
        'de': 'Fehlende Variablen: {0}', 'es': 'Variables que faltan: {0}',
        'fr': 'Variables manquantes : {0}', 'ja': '未入力の変数: {0}',
        'ko': '누락된 변수: {0}', 'pt-BR': 'Variáveis ausentes: {0}',
        'zh-CN': '缺少变量：{0}', 'zh-TW': '缺少變數：{0}',
    },
    'New tag for {0}': {
        'de': 'Neues Tag für {0}', 'es': 'Nueva etiqueta para {0}',
        'fr': 'Nouvelle étiquette pour {0}', 'ja': '{0} の新しいタグ',
        'ko': '{0}의 새 태그', 'pt-BR': 'Nova etiqueta para {0}',
        'zh-CN': '为 {0} 添加新标签', 'zh-TW': '為 {0} 新增標籤',
    },
    'No snippet matches this search.': {
        'de': 'Kein Snippet passt zu dieser Suche.',
        'es': 'Ningún snippet coincide con esta búsqueda.',
        'fr': 'Aucun snippet ne correspond à cette recherche.',
        'ja': 'この検索に一致するスニペットはありません。',
        'ko': '이 검색과 일치하는 스니펫이 없습니다.',
        'pt-BR': 'Nenhum snippet corresponde a esta busca.',
        'zh-CN': '没有匹配此搜索的代码片段。',
        'zh-TW': '沒有符合此搜尋的程式碼片段。',
    },
    'No snippets yet — save one from the code toolbar or below.': {
        'de': 'Noch keine Snippets — speichere eines über die Code-Symbolleiste oder unten.',
        'es': 'Aún no hay snippets — guarda uno desde la barra de código o abajo.',
        'fr': 'Pas encore de snippets — enregistrez-en un depuis la barre de code ou ci-dessous.',
        'ja': 'まだスニペットがありません — コードツールバーまたは下から保存してください。',
        'ko': '아직 스니펫이 없습니다 — 코드 툴바 또는 아래에서 저장하세요.',
        'pt-BR': 'Ainda sem snippets — salve um pela barra de código ou abaixo.',
        'zh-CN': '还没有代码片段 — 请从代码工具栏或下方保存。',
        'zh-TW': '還沒有程式碼片段 — 請從程式碼工具列或下方儲存。',
    },
    'prompt': {
        'de': 'Prompt', 'es': 'prompt', 'fr': 'prompt', 'ja': 'プロンプト',
        'ko': '프롬프트', 'pt-BR': 'prompt', 'zh-CN': '提示', 'zh-TW': '提示',
    },
    'Prompts': {
        'de': 'Prompts', 'es': 'Prompts', 'fr': 'Prompts', 'ja': 'プロンプト',
        'ko': '프롬프트', 'pt-BR': 'Prompts', 'zh-CN': '提示', 'zh-TW': '提示',
    },
    'Save snippet': {
        'de': 'Snippet speichern', 'es': 'Guardar snippet', 'fr': 'Enregistrer le snippet',
        'ja': 'スニペットを保存', 'ko': '스니펫 저장', 'pt-BR': 'Salvar snippet',
        'zh-CN': '保存代码片段', 'zh-TW': '儲存程式碼片段',
    },
    "Save this thread's code blocks": {
        'de': 'Die Code-Blöcke dieses Gesprächs speichern',
        'es': "Guardar los bloques de código de este hilo",
        'fr': "Enregistrer les blocs de code de ce fil",
        'ja': 'このスレッドのコードブロックを保存',
        'ko': '이 대화의 코드 블록 저장',
        'pt-BR': 'Salvar os blocos de código deste tópico',
        'zh-CN': "保存本会话的代码块",
        'zh-TW': "儲存本會話的程式碼塊",
    },
    'Search snippets': {
        'de': 'Snippets durchsuchen', 'es': 'Buscar snippets', 'fr': 'Rechercher des snippets',
        'ja': 'スニペットを検索', 'ko': '스니펫 검색', 'pt-BR': 'Buscar snippets',
        'zh-CN': '搜索代码片段', 'zh-TW': '搜尋程式碼片段',
    },
    'Snippet copied — no composer found.': {
        'de': 'Snippet kopiert — kein Eingabefeld gefunden.',
        'es': 'Snippet copiado — no se encontró el compositor.',
        'fr': 'Snippet copié — aucun composer trouvé.',
        'ja': 'スニペットをコピーしました — コンポーザーが見つかりません。',
        'ko': '스니펫 복사됨 — 컴포저를 찾을 수 없습니다.',
        'pt-BR': 'Snippet copiado — composer não encontrado.',
        'zh-CN': '已复制代码片段 — 未找到输入框。',
        'zh-TW': '已複製程式碼片段 — 找不到輸入框。',
    },
    'Snippet copied verbatim.': {
        'de': 'Snippet wortwörtlich kopiert.',
        'es': 'Snippet copiado textualmente.',
        'fr': 'Snippet copié textuellement.',
        'ja': 'スニペットをそのままコピーしました。',
        'ko': '스니펫을 그대로 복사했습니다.',
        'pt-BR': 'Snippet copiado textualmente.',
        'zh-CN': '已按原样复制代码片段。',
        'zh-TW': '已按原樣複製程式碼片段。',
    },
    'Snippet kind filter': {
        'de': 'Snippet-Artenfilter', 'es': 'Filtro de tipo de snippet',
        'fr': 'Filtre de type de snippet', 'ja': 'スニペット種別フィルター',
        'ko': '스니펫 유형 필터', 'pt-BR': 'Filtro de tipo de snippet',
        'zh-CN': '代码片段类型筛选', 'zh-TW': '程式碼片段類型篩選',
    },
    'Snippet library': {
        'de': 'Snippet-Bibliothek', 'es': 'Biblioteca de snippets',
        'fr': 'Bibliothèque de snippets', 'ja': 'スニペットライブラリ',
        'ko': '스니펫 라이브러리', 'pt-BR': 'Biblioteca de snippets',
        'zh-CN': '代码片段库', 'zh-TW': '程式碼片段庫',
    },
    'Snippet library opened': {
        'de': 'Snippet-Bibliothek geöffnet', 'es': 'Biblioteca de snippets abierta',
        'fr': 'Bibliothèque de snippets ouverte', 'ja': 'スニペットライブラリを開きました',
        'ko': '스니펫 라이브러리가 열렸습니다', 'pt-BR': 'Biblioteca de snippets aberta',
        'zh-CN': '已打开代码片段库', 'zh-TW': '已開啟程式碼片段庫',
    },
    'Snippet save failed': {
        'de': 'Speichern des Snippets fehlgeschlagen',
        'es': 'Error al guardar el snippet',
        'fr': "Échec de l'enregistrement du snippet",
        'ja': 'スニペットの保存に失敗しました',
        'ko': '스니펫 저장 실패',
        'pt-BR': 'Falha ao salvar o snippet',
        'zh-CN': '代码片段保存失败',
        'zh-TW': '程式碼片段儲存失敗',
    },
    'Snippet save refused — check the size caps.': {
        'de': 'Speichern abgelehnt — prüfe die Größenlimits.',
        'es': 'Guardado rechazado — revisa los límites de tamaño.',
        'fr': 'Enregistrement refusé — vérifiez les limites de taille.',
        'ja': '保存を拒否しました — サイズ上限を確認してください。',
        'ko': '저장 거부됨 — 크기 제한을 확인하세요.',
        'pt-BR': 'Salvamento recusado — verifique os limites de tamanho.',
        'zh-CN': '保存被拒绝 — 请检查大小上限。',
        'zh-TW': '儲存被拒絕 — 請檢查大小上限。',
    },
    'Snippet saved to the library': {
        'de': 'Snippet in der Bibliothek gespeichert',
        'es': 'Snippet guardado en la biblioteca',
        'fr': 'Snippet enregistré dans la bibliothèque',
        'ja': 'スニペットをライブラリに保存しました',
        'ko': '스니펫을 라이브러리에 저장했습니다',
        'pt-BR': 'Snippet salvo na biblioteca',
        'zh-CN': '代码片段已保存到库中',
        'zh-TW': '程式碼片段已儲存到庫中',
    },
    'Snippet saved to the library.': {
        'de': 'Snippet in der Bibliothek gespeichert.',
        'es': 'Snippet guardado en la biblioteca.',
        'fr': 'Snippet enregistré dans la bibliothèque.',
        'ja': 'スニペットをライブラリに保存しました。',
        'ko': '스니펫을 라이브러리에 저장했습니다.',
        'pt-BR': 'Snippet salvo na biblioteca.',
        'zh-CN': '代码片段已保存到库中。',
        'zh-TW': '程式碼片段已儲存到庫中。',
    },
    'Snippets': {
        'de': 'Snippets', 'es': 'Snippets', 'fr': 'Snippets', 'ja': 'スニペット',
        'ko': '스니펫', 'pt-BR': 'Snippets', 'zh-CN': '片段', 'zh-TW': '片段',
    },
    'Stored sealed on this device only.': {
        'de': 'Verschlüsselt nur auf diesem Gerät gespeichert.',
        'es': 'Almacenado cifrado solo en este dispositivo.',
        'fr': 'Stocké chiffré sur cet appareil uniquement.',
        'ja': 'この端末にのみ暗号化して保存します。',
        'ko': '이 기기에만 암호화되어 저장됩니다.',
        'pt-BR': 'Armazenado cifrado somente neste dispositivo.',
        'zh-CN': '仅在本地加密存储。',
        'zh-TW': '僅在本機加密儲存。',
    },
    'tag name': {
        'de': 'Tag-Name', 'es': 'nombre de etiqueta', 'fr': "nom de l'étiquette",
        'ja': 'タグ名', 'ko': '태그 이름', 'pt-BR': 'nome da etiqueta',
        'zh-CN': '标签名', 'zh-TW': '標籤名',
    },
    'Tag…': {
        'de': 'Taggen…', 'es': 'Etiquetar…', 'fr': 'Étiqueter…', 'ja': 'タグ…',
        'ko': '태그…', 'pt-BR': 'Etiquetar…', 'zh-CN': '标签…', 'zh-TW': '標籤…',
    },
    'Value for {0}': {
        'de': 'Wert für {0}', 'es': 'Valor para {0}', 'fr': 'Valeur pour {0}',
        'ja': '{0} の値', 'ko': '{0} 값', 'pt-BR': 'Valor para {0}',
        'zh-CN': '{0} 的值', 'zh-TW': '{0} 的值',
    },
    'Variables:': {
        'de': 'Variablen:', 'es': 'Variables:', 'fr': 'Variables :', 'ja': '変数:',
        'ko': '변수:', 'pt-BR': 'Variáveis:', 'zh-CN': '变量：', 'zh-TW': '變數：',
    },
}

ENTRY = re.compile(r'(msgid "((?:[^"\\]|\\.)*)"\n)msgstr ""\n')


def po_escape(text: str) -> str:
    return text.replace('\\', '\\\\').replace('"', '\\"')


def main() -> int:
    base = 'packages/extension/src/locales'
    total_filled = 0
    problems: list[str] = []
    for locale in LOCALES:
        path = f'{base}/{locale}/messages.po'
        raw = open(path, encoding='utf-8').read()

        def repl(match: re.Match[str]) -> str:
            nonlocal total_filled
            msgid = match.group(2)
            if msgid == '':
                return match.group(0)  # the PO header
            if locale == 'en':
                translation = msgid
            else:
                table = T.get(msgid)
                if table is None:
                    problems.append(f'{locale}: no translation for {msgid!r}')
                    return match.group(0)
                translation = table.get(locale)
                if translation is None:
                    problems.append(f'{locale}: no entry for {msgid!r}')
                    return match.group(0)
            total_filled += 1
            return match.group(1) + 'msgstr "' + po_escape(translation) + '"\n'

        raw = ENTRY.sub(repl, raw)
        open(path, 'w', encoding='utf-8').write(raw)
    print(f'filled {total_filled} msgstr entries')
    for problem in problems:
        print('PROBLEM:', problem)
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
