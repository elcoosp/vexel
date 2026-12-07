#!/usr/bin/env python3
"""Fill the M37 shortcut strings into all locale catalogs (one-shot)."""
import re
from pathlib import Path

LOCALES_DIR = Path('/home/z/my-project/vexel/packages/extension/src/locales')

T = {
  'Attach the selected entry': {
    'de': 'Ausgewählten Eintrag anhängen',
    'es': 'Adjuntar la entrada seleccionada',
    'fr': "Joindre l'entrée sélectionnée",
    'ja': '選択した項目を添付',
    'ko': '선택한 항목 첨부',
    'pt-BR': 'Anexar a entrada selecionada',
    'zh-CN': '附加所选条目',
    'zh-TW': '附加所選項目',
  },
  'Change': {
    'de': 'Ändern', 'es': 'Cambiar', 'fr': 'Modifier', 'ja': '変更',
    'ko': '변경', 'pt-BR': 'Alterar', 'zh-CN': '更改', 'zh-TW': '變更',
  },
  'Close the palette': {
    'de': 'Palette schließen', 'es': 'Cerrar la paleta', 'fr': 'Fermer la palette',
    'ja': 'パレットを閉じる', 'ko': '팔레트 닫기', 'pt-BR': 'Fechar a paleta',
    'zh-CN': '关闭面板', 'zh-TW': '關閉面板',
  },
  'Go to the parent folder': {
    'de': 'Zum übergeordneten Ordner wechseln', 'es': 'Ir a la carpeta superior',
    'fr': 'Aller au dossier parent', 'ja': '親フォルダへ移動',
    'ko': '상위 폴더로 이동', 'pt-BR': 'Ir para a pasta superior',
    'zh-CN': '转到上级文件夹', 'zh-TW': '返回上層資料夾',
  },
  'Keyboard shortcuts': {
    'de': 'Tastenkürzel', 'es': 'Atajos de teclado', 'fr': 'Raccourcis clavier',
    'ja': 'キーボードショートカット', 'ko': '키보드 단축키', 'pt-BR': 'Atalhos de teclado',
    'zh-CN': '键盘快捷键', 'zh-TW': '鍵盤快速鍵',
  },
  'Move the selection down': {
    'de': 'Auswahl nach unten bewegen', 'es': 'Mover la selección abajo',
    'fr': 'Déplacer la sélection vers le bas', 'ja': '選択を下へ移動',
    'ko': '선택 항목 아래로 이동', 'pt-BR': 'Mover a seleção para baixo',
    'zh-CN': '下移选择', 'zh-TW': '下移選取',
  },
  'Move the selection up': {
    'de': 'Auswahl nach oben bewegen', 'es': 'Mover la selección arriba',
    'fr': 'Déplacer la sélection vers le haut', 'ja': '選択を上へ移動',
    'ko': '선택 항목 위로 이동', 'pt-BR': 'Mover a seleção para cima',
    'zh-CN': '上移选择', 'zh-TW': '上移選取',
  },
  'Notification history': {
    'de': 'Benachrichtigungsverlauf', 'es': 'Historial de notificaciones',
    'fr': 'Historique des notifications', 'ja': '通知履歴',
    'ko': '알림 기록', 'pt-BR': 'Histórico de notificações',
    'zh-CN': '通知历史', 'zh-TW': '通知記錄',
  },
  'On the page (never while typing)': {
    'de': 'Auf der Seite (nie während der Eingabe)',
    'es': 'En la página (nunca mientras se escribe)',
    'fr': 'Sur la page (jamais pendant la saisie)',
    'ja': 'ページ上（入力中は無効）',
    'ko': '페이지에서(입력 중에는 없음)',
    'pt-BR': 'Na página (nunca ao digitar)',
    'zh-CN': '在页面上（输入时永不触发）',
    'zh-TW': '在頁面上（輸入時永不觸發）',
  },
  'Open the notification history drawer': {
    'de': 'Benachrichtigungsverlauf öffnen',
    'es': 'Abrir el historial de notificaciones',
    'fr': "Ouvrir l'historique des notifications",
    'ja': '通知履歴ドロワーを開く',
    'ko': '알림 기록 서랍 열기',
    'pt-BR': 'Abrir o histórico de notificações',
    'zh-CN': '打开通知历史抽屉',
    'zh-TW': '開啟通知記錄抽屜',
  },
  'Press keys…': {
    'de': 'Tasten drücken…', 'es': 'Pulse las teclas…', 'fr': 'Appuyez sur les touches…',
    'ja': 'キーを押してください…', 'ko': '키를 누르세요…', 'pt-BR': 'Pressione as teclas…',
    'zh-CN': '请按键…', 'zh-TW': '請按鍵…',
  },
  'Preview the selected file': {
    'de': 'Ausgewählte Datei ansehen', 'es': 'Previsualizar el archivo seleccionado',
    'fr': 'Aperçu du fichier sélectionné', 'ja': '選択したファイルをプレビュー',
    'ko': '선택한 파일 미리 보기', 'pt-BR': 'Pré-visualizar o arquivo selecionado',
    'zh-CN': '预览所选文件', 'zh-TW': '預覽所選檔案',
  },
  'Remap the page shortcuts in the options page; the browser-level shortcut is managed on the extensions page.': {
    'de': 'Seitenkürzel auf der Einstellungsseite ändern; das Tastenkürzel des Browsers verwalten Sie auf der Erweiterungsseite.',
    'es': 'Cambia los atajos de la página en la página de opciones; el atajo del navegador se gestiona en la página de extensiones.',
    'fr': "Modifiez les raccourcis de la page dans la page d'options ; le raccourci du navigateur se gère sur la page des extensions.",
    'ja': 'ページのショートカットはオプションページで変更し、ブラウザー側のショートカットは拡張機能のページで管理します。',
    'ko': '페이지 단축키는 옵션 페이지에서 변경하고, 브라우저 단축키는 확장 프로그램 페이지에서 관리합니다.',
    'pt-BR': 'Remapeie os atalhos da página na página de opções; o atalho do navegador é gerenciado na página de extensões.',
    'zh-CN': '在选项页中重新映射页面快捷键；浏览器级快捷键在扩展程序页管理。',
    'zh-TW': '在選項頁中重新映射頁面快捷鍵；瀏覽器層級快捷鍵在擴充功能頁管理。',
  },
  'Scroll to last prompt': {
    'de': 'Zum letzten Prompt springen', 'es': 'Ir al último prompt',
    'fr': 'Aller au dernier prompt', 'ja': '最後のプロンプトへスクロール',
    'ko': '마지막 프롬프트로 이동', 'pt-BR': 'Rolar até o último prompt',
    'zh-CN': '滚动到最后一条提问', 'zh-TW': '捲動到最後一條提問',
  },
  'Scroll to your last prompt': {
    'de': 'Zu deinem letzten Prompt springen', 'es': 'Ir a tu último prompt',
    'fr': 'Aller à votre dernier prompt', 'ja': '直近のプロンプトへスクロール',
    'ko': '최근 프롬프트로 이동', 'pt-BR': 'Rolar até o seu último prompt',
    'zh-CN': '滚动到你最后一条提问', 'zh-TW': '捲動到你最後一條提問',
  },
  'Shortcut cheat sheet': {
    'de': 'Tastenkürzel-Übersicht', 'es': 'Guía de atajos',
    'fr': 'Aide-mémoire des raccourcis', 'ja': 'ショートカット一覧',
    'ko': '단축키 안내', 'pt-BR': 'Guia de atalhos',
    'zh-CN': '快捷键速查表', 'zh-TW': '快速鍵速查表',
  },
  'Shortcuts': {
    'de': 'Tastenkürzel', 'es': 'Atajos', 'fr': 'Raccourcis', 'ja': 'ショートカット',
    'ko': '단축키', 'pt-BR': 'Atalhos', 'zh-CN': '快捷键', 'zh-TW': '快速鍵',
  },
  'Show this cheat sheet': {
    'de': 'Diese Übersicht anzeigen', 'es': 'Mostrar esta guía',
    'fr': 'Afficher cet aide-mémoire', 'ja': 'この一覧を表示',
    'ko': '이 안내 표시', 'pt-BR': 'Mostrar este guia',
    'zh-CN': '显示此速查表', 'zh-TW': '顯示此速查表',
  },
  'Toggle multi-select on the selected rows': {
    'de': 'Mehrauswahl der gewählten Zeilen umschalten',
    'es': 'Alternar la multiselección de las filas seleccionadas',
    'fr': 'Basculer la multi-sélection des lignes choisies',
    'ja': '選択行の複数選択を切り替え',
    'ko': '선택 행의 다중 선택 전환',
    'pt-BR': 'Alternar a multisseleção das linhas selecionadas',
    'zh-CN': '切换所选行的多选',
    'zh-TW': '切換所選行的多選',
  },
  'While the palette is open': {
    'de': 'Bei geöffneter Palette', 'es': 'Con la paleta abierta',
    'fr': 'Quand la palette est ouverte', 'ja': 'パレットを開いている間',
    'ko': '팔레트가 열려 있는 동안', 'pt-BR': 'Com a paleta aberta',
    'zh-CN': '面板打开时', 'zh-TW': '面板開啟時',
  },
}

LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']

def escape_po(s: str) -> str:
    return s.replace('\\', '\\\\').replace('"', '\\"')

def unescape_po(s: str) -> str:
    return s.replace('\\"', '"').replace('\\\\', '\\')

for locale in LOCALES:
    po = LOCALES_DIR / locale / 'messages.po'
    text = po.read_text()
    filled = 0
    for msgid, table in T.items():
        translation = table.get(locale)
        if not translation:
            continue
        esc = escape_po(msgid)
        pattern = f'msgid "{esc}"\nmsgstr ""'
        if pattern in text:
            text = text.replace(pattern, f'msgid "{esc}"\nmsgstr "{escape_po(translation)}"')
            filled += 1
    po.write_text(text)
    print(f'{locale}: filled {filled}')
