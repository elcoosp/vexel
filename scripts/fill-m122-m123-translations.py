#!/usr/bin/env python3
"""M122/M123 — fill the new compare-answers + branch-tree strings in every
locale catalog (the M110/M116 fill-script pattern). Placeholders ({0}, {1})
are kept verbatim; en fills from the msgid itself."""

import re
import sys

LOCALES = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']

# msgid → {locale: translation}
T = {
    '{0} branches': {
        'de': '{0} Verzweigungen', 'es': '{0} ramas', 'fr': '{0} branches',
        'ja': 'ブランチ {0} 件', 'ko': '분기 {0}개', 'pt-BR': '{0} ramificações',
        'zh-CN': '{0} 个分支', 'zh-TW': '{0} 個分支',
    },
    '↑/↓ nodes · →/← into/out · Enter jump · F favorite · X prune': {
        'de': '↑/↓ Knoten · →/← hinein/hinaus · Enter springen · F Favorit · X löschen',
        'es': '↑/↓ nodos · →/← entrar/salir · Enter saltar · F favorito · X podar',
        'fr': '↑/↓ nœuds · →/← entrer/sortir · Entrée sauter · F favori · X élaguer',
        'ja': '↑/↓ ノード · →/← 移動/退出 · Enter ジャンプ · F お気に入り · X 削除',
        'ko': '↑/↓ 노드 · →/← 진입/나오기 · Enter 이동 · F 즐겨찾기 · X 가지치기',
        'pt-BR': '↑/↓ nós · →/← entrar/sair · Enter saltar · F favorito · X podar',
        'zh-CN': '↑/↓ 节点 · →/← 进入/退出 · Enter 跳转 · F 收藏 · X 剪枝',
        'zh-TW': '↑/↓ 節點 · →/← 進入/退出 · Enter 跳轉 · F 收藏 · X 剪枝',
    },
    '↑/↓ rows · n/p changed · c code diffs · e copy · Esc closes': {
        'de': '↑/↓ Zeilen · n/p Änderungen · c Code-Diffs · e kopieren · Esc schließt',
        'es': '↑/↓ filas · n/p cambios · c diffs de código · e copiar · Esc cierra',
        'fr': '↑/↓ lignes · n/p modifiés · c diffs de code · e copier · Échap ferme',
        'ja': '↑/↓ 行 · n/p 変更行 · c コード差分 · e コピー · Esc で閉じる',
        'ko': '↑/↓ 행 · n/p 변경 · c 코드 diff · e 복사 · Esc 닫기',
        'pt-BR': '↑/↓ linhas · n/p alterações · c diffs de código · e copiar · Esc fecha',
        'zh-CN': '↑/↓ 行 · n/p 改动 · c 代码差异 · e 复制 · Esc 关闭',
        'zh-TW': '↑/↓ 列 · n/p 變更 · c 程式碼差異 · e 複製 · Esc 關閉',
    },
    'A{0} vs B{1}': {l: 'A{0} vs B{1}' for l in LOCALES if l != 'en'},
    'Annotate': {
        'de': 'Kommentieren', 'es': 'Anotar', 'fr': 'Annoter', 'ja': '注釈',
        'ko': '주석', 'pt-BR': 'Anotar', 'zh-CN': '批注', 'zh-TW': '註記',
    },
    'Annotate the selected branch': {
        'de': 'Die ausgewählte Verzweigung benennen', 'es': 'Renombrar la rama seleccionada',
        'fr': 'Renommer la branche sélectionnée', 'ja': '選択したブランチの名前を変更',
        'ko': '선택한 분기 이름 바꾸기', 'pt-BR': 'Renomear a ramificação selecionada',
        'zh-CN': '重命名选中的分支', 'zh-TW': '重新命名選取的分支',
    },
    'Annotate the selected branch…': {
        'de': 'Die ausgewählte Verzweigung benennen…', 'es': 'Renombrar la rama seleccionada…',
        'fr': 'Renommer la branche sélectionnée…', 'ja': '選択したブランチの名前を変更…',
        'ko': '선택한 분기 이름 바꾸기…', 'pt-BR': 'Renomear a ramificação selecionada…',
        'zh-CN': '重命名选中的分支…', 'zh-TW': '重新命名選取的分支…',
    },
    'Answer {0}': {
        'de': 'Antwort {0}', 'es': 'Respuesta {0}', 'fr': 'Réponse {0}',
        'ja': '回答 {0}', 'ko': '답변 {0}', 'pt-BR': 'Resposta {0}',
        'zh-CN': '回答 {0}', 'zh-TW': '回答 {0}',
    },
    'branch': {
        'de': 'Verzweigung', 'es': 'rama', 'fr': 'branche', 'ja': 'ブランチ',
        'ko': '분기', 'pt-BR': 'ramificação', 'zh-CN': '分支', 'zh-TW': '分支',
    },
    'Branch point': {
        'de': 'Verzweigungspunkt', 'es': 'Punto de ramificación', 'fr': 'Point de branchement',
        'ja': '分岐点', 'ko': '분기 지점', 'pt-BR': 'Ponto de ramificação',
        'zh-CN': '分支点', 'zh-TW': '分支點',
    },
    'Branches': {
        'de': 'Verzweigungen', 'es': 'Ramas', 'fr': 'Branches', 'ja': 'ブランチ',
        'ko': '분기', 'pt-BR': 'Ramificações', 'zh-CN': '分支', 'zh-TW': '分支',
    },
    'changed': {
        'de': 'geändert', 'es': 'modificado', 'fr': 'modifié', 'ja': '変更',
        'ko': '변경', 'pt-BR': 'alterado', 'zh-CN': '已更改', 'zh-TW': '已變更',
    },
    'Close branch panel': {
        'de': 'Verzweigungs-Panel schließen', 'es': 'Cerrar el panel de ramas',
        'fr': 'Fermer le panneau des branches', 'ja': 'ブランチパネルを閉じる',
        'ko': '분기 패널 닫기', 'pt-BR': 'Fechar o painel de ramificações',
        'zh-CN': '关闭分支面板', 'zh-TW': '關閉分支面板',
    },
    'Close compare panel': {
        'de': 'Vergleichs-Panel schließen', 'es': 'Cerrar el panel de comparación',
        'fr': 'Fermer le panneau de comparaison', 'ja': '比較パネルを閉じる',
        'ko': '비교 패널 닫기', 'pt-BR': 'Fechar o painel de comparação',
        'zh-CN': '关闭比较面板', 'zh-TW': '關閉比較面板',
    },
    'code': {
        'de': 'Code', 'es': 'código', 'fr': 'code', 'ja': 'コード',
        'ko': '코드', 'pt-BR': 'código', 'zh-CN': '代码', 'zh-TW': '程式碼',
    },
    'Code diff {0}': {
        'de': 'Code-Diff {0}', 'es': 'Diff de código {0}', 'fr': 'Diff de code {0}',
        'ja': 'コード差分 {0}', 'ko': '코드 diff {0}', 'pt-BR': 'Diff de código {0}',
        'zh-CN': '代码差异 {0}', 'zh-TW': '程式碼差異 {0}',
    },
    'Compare': {
        'de': 'Vergleichen', 'es': 'Comparar', 'fr': 'Comparer', 'ja': '比較',
        'ko': '비교', 'pt-BR': 'Comparar', 'zh-CN': '比较', 'zh-TW': '比較',
    },
    'Compare answers': {
        'de': 'Antworten vergleichen', 'es': 'Comparar respuestas', 'fr': 'Comparer les réponses',
        'ja': '回答を比較', 'ko': '답변 비교', 'pt-BR': 'Comparar respostas',
        'zh-CN': '比较回答', 'zh-TW': '比較回答',
    },
    'Compare answers opened': {
        'de': 'Vergleichs-Panel geöffnet', 'es': 'Panel de comparación abierto',
        'fr': 'Panneau de comparaison ouvert', 'ja': '比較パネルを開きました',
        'ko': '비교 패널이 열렸습니다', 'pt-BR': 'Painel de comparação aberto',
        'zh-CN': '已打开比较面板', 'zh-TW': '已開啟比較面板',
    },
    'Comparison copied as Markdown.': {
        'de': 'Vergleich als Markdown kopiert.', 'es': 'Comparación copiada como Markdown.',
        'fr': 'Comparaison copiée en Markdown.', 'ja': '比較を Markdown としてコピーしました。',
        'ko': '비교를 Markdown으로 복사했습니다.', 'pt-BR': 'Comparação copiada como Markdown.',
        'zh-CN': '已将比较复制为 Markdown。', 'zh-TW': '已將比較複製為 Markdown。',
    },
    'Comparison rows': {
        'de': 'Vergleichszeilen', 'es': 'Filas de comparación', 'fr': 'Lignes de comparaison',
        'ja': '比較行', 'ko': '비교 행', 'pt-BR': 'Linhas de comparação',
        'zh-CN': '比较行', 'zh-TW': '比較列',
    },
    'Comparison source': {
        'de': 'Vergleichsquelle', 'es': 'Origen de la comparación', 'fr': 'Source de la comparaison',
        'ja': '比較ソース', 'ko': '비교 원본', 'pt-BR': 'Origem da comparação',
        'zh-CN': '比较来源', 'zh-TW': '比較來源',
    },
    'Conversation branch tree': {
        'de': 'Gesprächs-Verzweigungsbaum', 'es': 'Árbol de ramas de la conversación',
        'fr': 'Arbre des branches de conversation', 'ja': '会話ブランチツリー',
        'ko': '대화 분기 트리', 'pt-BR': 'Árvore de ramificações da conversa',
        'zh-CN': '会话分支树', 'zh-TW': '會話分支樹',
    },
    'Conversation branches': {
        'de': 'Gesprächsverzweigungen', 'es': 'Ramas de la conversación',
        'fr': 'Branches de conversation', 'ja': '会話ブランチ',
        'ko': '대화 분기', 'pt-BR': 'Ramificações da conversa',
        'zh-CN': '会话分支', 'zh-TW': '會話分支',
    },
    'Conversation branches opened': {
        'de': 'Verzweigungs-Panel geöffnet', 'es': 'Panel de ramas abierto',
        'fr': 'Panneau des branches ouvert', 'ja': '会話ブランチパネルを開きました',
        'ko': '대화 분기 패널이 열렸습니다', 'pt-BR': 'Painel de ramificações aberto',
        'zh-CN': '已打开会话分支面板', 'zh-TW': '已開啟會話分支面板',
    },
    'Copy comparison as Markdown': {
        'de': 'Vergleich als Markdown kopieren', 'es': 'Copiar comparación como Markdown',
        'fr': 'Copier la comparaison en Markdown', 'ja': '比較を Markdown としてコピー',
        'ko': '비교를 Markdown으로 복사', 'pt-BR': 'Copiar comparação como Markdown',
        'zh-CN': '将比较复制为 Markdown', 'zh-TW': '將比較複製為 Markdown',
    },
    'family': {
        'de': 'Gruppe', 'es': 'grupo', 'fr': 'groupe', 'ja': 'グループ',
        'ko': '그룹', 'pt-BR': 'grupo', 'zh-CN': '会话组', 'zh-TW': '會話組',
    },
    'Favorites apply to a branch leaf.': {
        'de': 'Favoriten gelten nur für Blattverzweigungen.',
        'es': 'Los favoritos se aplican a las hojas de las ramas.',
        'fr': "Les favoris s'appliquent aux feuilles des branches.",
        'ja': 'お気に入りはリーフ ブランチにのみ適用されます。',
        'ko': '즐겨찾기는 리프 분기에만 적용됩니다.',
        'pt-BR': 'Favoritos se aplicam a folhas das ramificações.',
        'zh-CN': '收藏仅适用于叶子分支。', 'zh-TW': '收藏僅適用於葉子分支。',
    },
    'fork': {
        'de': 'Gabelung', 'es': 'bifurcación', 'fr': 'divergence', 'ja': '分岐',
        'ko': '분기점', 'pt-BR': 'bifurcação', 'zh-CN': '分叉', 'zh-TW': '分叉',
    },
    'identical': {
        'de': 'identisch', 'es': 'idéntico', 'fr': 'identique', 'ja': '同一',
        'ko': '동일', 'pt-BR': 'idêntico', 'zh-CN': '相同', 'zh-TW': '相同',
    },
    'Jump': {
        'de': 'Springen', 'es': 'Saltar', 'fr': 'Ouvrir', 'ja': 'ジャンプ',
        'ko': '이동', 'pt-BR': 'Saltar', 'zh-CN': '跳转', 'zh-TW': '跳轉',
    },
    'Library': {
        'de': 'Bibliothek', 'es': 'Biblioteca', 'fr': 'Bibliothèque', 'ja': 'ライブラリ',
        'ko': '라이브러리', 'pt-BR': 'Biblioteca', 'zh-CN': '资料库', 'zh-TW': '資料庫',
    },
    'Nothing captured yet — captured threads and their forks appear here.': {
        'de': 'Noch nichts erfasst — erfasste Gespräche und ihre Verzweigungen erscheinen hier.',
        'es': 'Nada capturado todavía — los hilos capturados y sus ramas aparecen aquí.',
        'fr': "Rien de capturé pour l'instant — les conversations capturées et leurs branches apparaissent ici.",
        'ja': 'まだキャプチャがありません — キャプチャした会話とその分岐がここに表示されます。',
        'ko': '아직 캡처가 없습니다 — 캡처한 대화와 그 분기가 여기에 표시됩니다.',
        'pt-BR': 'Nada capturado ainda — conversas capturadas e suas ramificações aparecem aqui.',
        'zh-CN': '还没有捕获内容 — 捕获的会话及其分支会显示在这里。',
        'zh-TW': '還沒有擷取內容 — 擷取的會話與其分支會顯示在這裡。',
    },
    'Nothing to compare — both sides are empty.': {
        'de': 'Nichts zu vergleichen — beide Seiten sind leer.',
        'es': 'Nada que comparar — ambos lados están vacíos.',
        'fr': 'Rien à comparer — les deux côtés sont vides.',
        'ja': '比較するものがありません — 両側が空です。',
        'ko': '비교할 것이 없습니다 — 양쪽 모두 비어 있습니다.',
        'pt-BR': 'Nada para comparar — ambos os lados estão vazios.',
        'zh-CN': '没有可比较的内容 — 两侧均为空。', 'zh-TW': '沒有可比較的內容 — 兩側均為空。',
    },
    'Nothing to compare yet — pick two answers or threads.': {
        'de': 'Noch nichts zu vergleichen — wähle zwei Antworten oder Gespräche.',
        'es': 'Nada que comparar todavía — elige dos respuestas o hilos.',
        'fr': "Rien à comparer pour l'instant — choisissez deux réponses ou conversations.",
        'ja': 'まだ比較するものがありません — 2 つの回答またはスレッドを選んでください。',
        'ko': '아직 비교할 것이 없습니다 — 두 개의 답변이나 대화를 선택하세요.',
        'pt-BR': 'Nada para comparar ainda — escolha duas respostas ou conversas.',
        'zh-CN': '还没有可比较的内容 — 请选择两个回答或会话。',
        'zh-TW': '還沒有可比較的內容 — 請選取兩個回答或會話。',
    },
    'Nothing to compare yet.': {
        'de': 'Noch nichts zu vergleichen.', 'es': 'Nada que comparar todavía.',
        'fr': "Rien à comparer pour l'instant.", 'ja': 'まだ比較するものがありません。',
        'ko': '아직 비교할 것이 없습니다.', 'pt-BR': 'Nada para comparar ainda.',
        'zh-CN': '还没有可比较的内容。', 'zh-TW': '還沒有可比較的內容。',
    },
    'only in A': {
        'de': 'nur in A', 'es': 'solo en A', 'fr': 'seulement dans A', 'ja': 'A のみ',
        'ko': 'A에만 있음', 'pt-BR': 'somente em A', 'zh-CN': '仅 A 有', 'zh-TW': '僅 A 有',
    },
    'only in A{0}': {
        'de': 'nur in A{0}', 'es': 'solo en A{0}', 'fr': 'seulement dans A{0}',
        'ja': 'A{0} のみ', 'ko': 'A{0}에만 있음', 'pt-BR': 'somente em A{0}',
        'zh-CN': '仅 A{0} 有', 'zh-TW': '僅 A{0} 有',
    },
    'only in B': {
        'de': 'nur in B', 'es': 'solo en B', 'fr': 'seulement dans B', 'ja': 'B のみ',
        'ko': 'B에만 있음', 'pt-BR': 'somente em B', 'zh-CN': '仅 B 有', 'zh-TW': '僅 B 有',
    },
    'only in B{0}': {
        'de': 'nur in B{0}', 'es': 'solo en B{0}', 'fr': 'seulement dans B{0}',
        'ja': 'B{0} のみ', 'ko': 'B{0}에만 있음', 'pt-BR': 'somente em B{0}',
        'zh-CN': '仅 B{0} 有', 'zh-TW': '僅 B{0} 有',
    },
    'Press Prune again to delete this branch.': {
        'de': 'Drücke erneut Löschen, um diese Verzweigung zu entfernen.',
        'es': 'Pulsa Podar de nuevo para eliminar esta rama.',
        'fr': 'Appuyez à nouveau sur Élaguer pour supprimer cette branche.',
        'ja': 'このブランチを削除するにはもう一度「削除」を押してください。',
        'ko': '이 분기를 삭제하려면 가지치기를 다시 누르세요.',
        'pt-BR': 'Pressione Podar novamente para excluir esta ramificação.',
        'zh-CN': '再次点击「剪枝」以删除此分支。', 'zh-TW': '再次點擊「剪枝」以刪除此分支。',
    },
    'Prune': {
        'de': 'Löschen', 'es': 'Podar', 'fr': 'Élaguer', 'ja': '削除',
        'ko': '가지치기', 'pt-BR': 'Podar', 'zh-CN': '剪枝', 'zh-TW': '剪枝',
    },
    'Pruning applies to a branch leaf.': {
        'de': 'Löschen gilt nur für Blattverzweigungen.',
        'es': 'La poda se aplica a las hojas de las ramas.',
        'fr': "L'élagage s'applique aux feuilles des branches.",
        'ja': '削除はリーフ ブランチにのみ適用されます。',
        'ko': '가지치기는 리프 분기에만 적용됩니다.',
        'pt-BR': 'A poda se aplica a folhas das ramificações.',
        'zh-CN': '剪枝仅适用于叶子分支。', 'zh-TW': '剪枝僅適用於葉子分支。',
    },
    'Refresh': {
        'de': 'Aktualisieren', 'es': 'Actualizar', 'fr': 'Actualiser', 'ja': '更新',
        'ko': '새로 고침', 'pt-BR': 'Atualizar', 'zh-CN': '刷新', 'zh-TW': '重新整理',
    },
    'same': {
        'de': 'identisch', 'es': 'igual', 'fr': 'identique', 'ja': '同一',
        'ko': '동일', 'pt-BR': 'igual', 'zh-CN': '相同', 'zh-TW': '相同',
    },
    'Select a branch leaf to annotate first.': {
        'de': 'Wähle zuerst ein Blatt zum Kommentieren.',
        'es': 'Selecciona primero una hoja para anotar.',
        'fr': "Sélectionnez d'abord une feuille à annoter.",
        'ja': 'まず注釈を付けるリーフを選択してください。',
        'ko': '먼저 주석을 달 리프를 선택하세요.',
        'pt-BR': 'Selecione primeiro uma folha para anotar.',
        'zh-CN': '请先选择要批注的叶子分支。', 'zh-TW': '請先選取要註記的葉子分支。',
    },
    'Side A': {
        'de': 'Seite A', 'es': 'Lado A', 'fr': 'Côté A', 'ja': 'サイド A',
        'ko': 'A 측', 'pt-BR': 'Lado A', 'zh-CN': 'A 侧', 'zh-TW': 'A 側',
    },
    'Side A answer': {
        'de': 'Antwort Seite A', 'es': 'Respuesta del lado A', 'fr': 'Réponse côté A',
        'ja': 'サイド A の回答', 'ko': 'A 측 답변', 'pt-BR': 'Resposta do lado A',
        'zh-CN': 'A 侧回答', 'zh-TW': 'A 側回答',
    },
    'Side B': {
        'de': 'Seite B', 'es': 'Lado B', 'fr': 'Côté B', 'ja': 'サイド B',
        'ko': 'B 측', 'pt-BR': 'Lado B', 'zh-CN': 'B 侧', 'zh-TW': 'B 側',
    },
    'Side B answer': {
        'de': 'Antwort Seite B', 'es': 'Respuesta del lado B', 'fr': 'Réponse côté B',
        'ja': 'サイド B の回答', 'ko': 'B 측 답변', 'pt-BR': 'Resposta do lado B',
        'zh-CN': 'B 侧回答', 'zh-TW': 'B 側回答',
    },
    'The branch tree needs the thread library — enable it in settings first.': {
        'de': 'Der Verzweigungsbaum benötigt die Gesprächsbibliothek — aktiviere sie zuerst in den Einstellungen.',
        'es': 'El árbol de ramas necesita la biblioteca de hilos — actívala primero en la configuración.',
        'fr': "L'arbre des branches nécessite la bibliothèque de conversations — activez-la d'abord dans les réglages.",
        'ja': 'ブランチツリーにはスレッド ライブラリが必要です — まず設定で有効にしてください。',
        'ko': '분기 트리에는 스레드 라이브러리가 필요합니다 — 설정에서 먼저 사용 설정하세요.',
        'pt-BR': 'A árvore de ramificações precisa da biblioteca de conversas — ative-a primeiro nas configurações.',
        'zh-CN': '分支树需要会话资料库 — 请先在设置中启用。',
        'zh-TW': '分支樹需要會話資料庫 — 請先在設定中啟用。',
    },
    'This thread': {
        'de': 'Dieses Gespräch', 'es': 'Este hilo', 'fr': 'Cette conversation',
        'ja': 'このスレッド', 'ko': '이 대화', 'pt-BR': 'Esta conversa',
        'zh-CN': '当前会话', 'zh-TW': '目前會話',
    },
    'Type an annotation first.': {
        'de': 'Tippe zuerst eine Anmerkung.', 'es': 'Escribe primero una anotación.',
        'fr': "Tapez d'abord une annotation.", 'ja': 'まず注釈を入力してください。',
        'ko': '먼저 주석을 입력하세요.', 'pt-BR': 'Digite primeiro uma anotação.',
        'zh-CN': '请先输入批注。', 'zh-TW': '請先輸入註記。',
    },
    'unique: {0} in A, {1} in B': {
        'de': 'eindeutig: {0} in A, {1} in B', 'es': 'únicos: {0} en A, {1} en B',
        'fr': 'uniques : {0} dans A, {1} dans B', 'ja': '固有: A に {0} 件、B に {1} 件',
        'ko': '고유: A에 {0}개, B에 {1}개', 'pt-BR': 'exclusivos: {0} em A, {1} em B',
        'zh-CN': '独有：A {0} 处，B {1} 处', 'zh-TW': '獨有：A {0} 處，B {1} 處',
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
