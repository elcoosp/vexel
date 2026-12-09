#!/usr/bin/env python3
"""M129+M130 — fill the new web-clipper and image-intake strings in every
locale catalog (the M110/M122/M124 fill-script pattern). Placeholders ({0},
{pathLabel}, {targetPath}) are kept verbatim; en fills from the msgid
itself. Also fills the three code-save strings the catalogs had been
missing (the M63 discipline: zero missing translations)."""

import re
import sys

LOCALES = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']

# msgid → {locale: translation}
T = {
    'Attach blocked — secrets found and the scan mode blocks them.': {
        'de': 'Anhängen blockiert — Geheimnisse gefunden und der Scan-Modus blockiert sie.',
        'es': 'Adjuntar bloqueado: se encontraron secretos y el modo de escaneo los bloquea.',
        'fr': 'Attachement bloqué — des secrets ont été trouvés et le mode de scan les bloque.',
        'ja': '添付をブロックしました — シークレットが検出され、スキャンモードがブロックします。',
        'ko': '첨부가 차단되었습니다 — 시크릿이 발견되었고 스캔 모드가 이를 차단합니다.',
        'pt-BR': 'Anexo bloqueado — segredos encontrados e o modo de verificação os bloqueia.',
        'zh-CN': '已阻止附加 — 发现密钥，且扫描模式将其阻止。',
        'zh-TW': '已阻止附加 — 發現密鑰，且掃描模式將其阻止。',
    },
    'Attach both': {
        'de': 'Beides anhängen', 'es': 'Adjuntar ambos', 'fr': 'Joindre les deux',
        'ja': '両方を添付', 'ko': '둘 다 첨부', 'pt-BR': 'Anexar ambos',
        'zh-CN': '两者都附加', 'zh-TW': '兩者都附加',
    },
    'Attach image': {
        'de': 'Bild anhängen', 'es': 'Adjuntar imagen', 'fr': 'Joindre l’image',
        'ja': '画像を添付', 'ko': '이미지 첨부', 'pt-BR': 'Anexar imagem',
        'zh-CN': '附加图片', 'zh-TW': '附加圖片',
    },
    'Attach text': {
        'de': 'Text anhängen', 'es': 'Adjuntar texto', 'fr': 'Joindre le texte',
        'ja': 'テキストを添付', 'ko': '텍스트 첨부', 'pt-BR': 'Anexar texto',
        'zh-CN': '附加文本', 'zh-TW': '附加文字',
    },
    'Attach to composer': {
        'de': 'In den Composer einfügen', 'es': 'Adjuntar al compositor',
        'fr': 'Joindre au composer', 'ja': 'コンポーザーに添付',
        'ko': '컴포저에 첨부', 'pt-BR': 'Anexar ao composer',
        'zh-CN': '附加到输入框', 'zh-TW': '附加到輸入框',
    },
    'Clip anyway': {
        'de': 'Trotzdem clippen', 'es': 'Recortar de todos modos',
        'fr': 'Clipper quand même', 'ja': 'それでもクリップ',
        'ko': '그래도 클립', 'pt-BR': 'Clipar mesmo assim',
        'zh-CN': '仍然剪藏', 'zh-TW': '仍然剪藏',
    },
    'Clip attached to the composer.': {
        'de': 'Clip in den Composer eingefügt.',
        'es': 'Recorte adjunto al compositor.',
        'fr': 'Extrait attaché au composer.',
        'ja': 'クリップをコンポーザーに添付しました。',
        'ko': '클립을 컴포저에 첨부했습니다.',
        'pt-BR': 'Clipe anexado ao composer.',
        'zh-CN': '剪藏已附加到输入框。',
        'zh-TW': '剪藏已附加到輸入框。',
    },
    'Clip attached with redactions — copied instead.': {
        'de': 'Clip mit Schwärzungen angehängt — stattdessen kopiert.',
        'es': 'Recorte adjunto con redacciones — copiado en su lugar.',
        'fr': 'Extrait attaché avec des expurgations — copié à la place.',
        'ja': 'マスク付きでクリップを添付しました — 代わりにコピーしました。',
        'ko': '마스킹과 함께 클립을 첨부했습니다 — 대신 복사했습니다.',
        'pt-BR': 'Clipe anexado com remoções — copiado em vez disso.',
        'zh-CN': '已附带脱敏的剪藏 — 改为复制。',
        'zh-TW': '已附加遮蔽的剪藏 — 改為複製。',
    },
    'Clip attached with redactions.': {
        'de': 'Clip mit Schwärzungen angehängt.',
        'es': 'Recorte adjunto con redacciones.',
        'fr': 'Extrait attaché avec des expurgations.',
        'ja': 'マスク付きでクリップを添付しました。',
        'ko': '마스킹과 함께 클립을 첨부했습니다.',
        'pt-BR': 'Clipe anexado com remoções.',
        'zh-CN': '已附带脱敏的剪藏。',
        'zh-TW': '已附加遮蔽的剪藏。',
    },
    'Clip copied — no composer found.': {
        'de': 'Clip kopiert — kein Composer gefunden.',
        'es': 'Recorte copiado: no se encontró el compositor.',
        'fr': 'Extrait copié — aucun composer trouvé.',
        'ja': 'クリップをコピーしました — コンポーザーが見つかりません。',
        'ko': '클립을 복사했습니다 — 컴포저를 찾을 수 없습니다.',
        'pt-BR': 'Clipe copiado — nenhum composer encontrado.',
        'zh-CN': '剪藏已复制 — 未找到输入框。',
        'zh-TW': '剪藏已複製 — 未找到輸入框。',
    },
    'Clip copied.': {
        'de': 'Clip kopiert.', 'es': 'Recorte copiado.', 'fr': 'Extrait copié.',
        'ja': 'クリップをコピーしました。', 'ko': '클립을 복사했습니다.',
        'pt-BR': 'Clipe copiado.', 'zh-CN': '剪藏已复制。', 'zh-TW': '剪藏已複製。',
    },
    'Clip preview — edit before attaching': {
        'de': 'Clip-Vorschau — vor dem Anhängen bearbeiten',
        'es': 'Vista previa del recorte — editar antes de adjuntar',
        'fr': 'Aperçu de l’extrait — modifier avant de joindre',
        'ja': 'クリップのプレビュー — 添付前に編集',
        'ko': '클립 미리보기 — 첨부 전 편집',
        'pt-BR': 'Pré-visualização do clipe — edite antes de anexar',
        'zh-CN': '剪藏预览 — 附加前先编辑',
        'zh-TW': '剪藏預覽 — 附加前先編輯',
    },
    'Clip refused — no user gesture.': {
        'de': 'Clip abgelehnt — keine Nutzergeste.',
        'es': 'Recorte rechazado: sin gesto del usuario.',
        'fr': 'Extrait refusé — aucun geste de l’utilisateur.',
        'ja': 'クリップを拒否しました — ユーザー操作がありません。',
        'ko': '클립이 거부되었습니다 — 사용자 제스처가 없습니다.',
        'pt-BR': 'Clipe recusado — sem gesto do usuário.',
        'zh-CN': '剪藏被拒绝 — 没有用户操作。',
        'zh-TW': '剪藏被拒絕 — 沒有使用者操作。',
    },
    'Clipboard unavailable — copy from the card.': {
        'de': 'Zwischenablage nicht verfügbar — aus der Karte kopieren.',
        'es': 'Portapapeles no disponible: copie desde la tarjeta.',
        'fr': 'Presse-papiers indisponible — copiez depuis la carte.',
        'ja': 'クリップボードを利用できません — カードからコピーしてください。',
        'ko': '클립보드를 사용할 수 없습니다 — 카드에서 복사하세요.',
        'pt-BR': 'Área de transferência indisponível — copie do cartão.',
        'zh-CN': '剪贴板不可用 — 请从卡片中复制。',
        'zh-TW': '剪貼簿不可用 — 請從卡片中複製。',
    },
    'Close clip preview': {
        'de': 'Clip-Vorschau schließen', 'es': 'Cerrar la vista previa del recorte',
        'fr': 'Fermer l’aperçu de l’extrait', 'ja': 'クリップのプレビューを閉じる',
        'ko': '클립 미리보기 닫기', 'pt-BR': 'Fechar a pré-visualização do clipe',
        'zh-CN': '关闭剪藏预览', 'zh-TW': '關閉剪藏預覽',
    },
    'Close text recognition': {
        'de': 'Texterkennung schließen', 'es': 'Cerrar el reconocimiento de texto',
        'fr': 'Fermer la reconnaissance de texte',
        'ja': 'テキスト認識を閉じる', 'ko': '텍스트 인식 닫기',
        'pt-BR': 'Fechar o reconhecimento de texto',
        'zh-CN': '关闭文字识别', 'zh-TW': '關閉文字辨識',
    },
    'Confirm the sensitive-page warning first.': {
        'de': 'Bestätigen Sie zuerst die Warnung zur sensiblen Seite.',
        'es': 'Confirme primero la advertencia de página sensible.',
        'fr': 'Confirmez d’abord l’avertissement de page sensible.',
        'ja': '先に機密ページの警告を確認してください。',
        'ko': '먼저 민감한 페이지 경고를 확인하세요.',
        'pt-BR': 'Confirme primeiro o aviso de página sensível.',
        'zh-CN': '请先确认敏感页面警告。',
        'zh-TW': '請先確認敏感頁面警告。',
    },
    'Likely a diagram — labels recognized: {0}': {
        'de': 'Wahrscheinlich ein Diagramm — erkannte Beschriftungen: {0}',
        'es': 'Probablemente un diagrama: etiquetas reconocidas {0}',
        'fr': 'Probablement un diagramme — libellés reconnus : {0}',
        'ja': '図の可能性が高います — 認識されたラベル {0}',
        'ko': '다이어그램으로 보입니다 — 인식된 레이블 {0}',
        'pt-BR': 'Provavelmente um diagrama — rótulos reconhecidos {0}',
        'zh-CN': '可能是图表 — 已识别的标签 {0}',
        'zh-TW': '可能是圖表 — 已識別的標籤 {0}',
    },
    'No readable text found.': {
        'de': 'Kein lesbarer Text gefunden.', 'es': 'No se encontró texto legible.',
        'fr': 'Aucun texte lisible trouvé.', 'ja': '読み取れるテキストがありません。',
        'ko': '읽을 수 있는 텍스트가 없습니다.',
        'pt-BR': 'Nenhum texto legível encontrado.',
        'zh-CN': '未找到可读文本。', 'zh-TW': '未找到可讀文字。',
    },
    'no structure is invented.': {
        'de': 'keine Struktur wird erfunden.', 'es': 'no se inventa ninguna estructura.',
        'fr': 'aucune structure n’est inventée.',
        'ja': '構造は一切でっち上げません。', 'ko': '구조를 임의로 만들지 않습니다.',
        'pt-BR': 'nenhuma estrutura é inventada.',
        'zh-CN': '不会杜撰任何结构。', 'zh-TW': '不會杜撰任何結構。',
    },
    'Nothing is stored — the clip lives in this card only.': {
        'de': 'Nichts wird gespeichert — der Clip lebt nur in dieser Karte.',
        'es': 'No se guarda nada: el recorte vive solo en esta tarjeta.',
        'fr': 'Rien n’est stocké — l’extrait ne vit que dans cette carte.',
        'ja': '何も保存しません — クリップはこのカードの中だけに存在します。',
        'ko': '아무것도 저장하지 않습니다 — 클립은 이 카드 안에만 있습니다.',
        'pt-BR': 'Nada é armazenado — o clipe vive apenas neste cartão.',
        'zh-CN': '不保存任何内容 — 剪藏只存在于这张卡片中。',
        'zh-TW': '不儲存任何內容 — 剪藏只存在於這張卡片中。',
    },
    'Nothing readable outside the blurred regions.': {
        'de': 'Außerhalb der unkenntlich gemachten Bereiche nichts Lesbares.',
        'es': 'Nada legible fuera de las regiones difuminadas.',
        'fr': 'Rien de lisible hors des zones floutées.',
        'ja': 'ぼかし領域の外に読み取れるものはありません。',
        'ko': '흐림 처리한 영역 밖에 읽을 수 있는 것이 없습니다.',
        'pt-BR': 'Nada legível fora das regiões desfocadas.',
        'zh-CN': '模糊区域之外没有可读内容。',
        'zh-TW': '模糊區域之外沒有可讀內容。',
    },
    'Nothing to attach — the clip is empty.': {
        'de': 'Nichts anzuhängen — der Clip ist leer.',
        'es': 'Nada que adjuntar: el recorte está vacío.',
        'fr': 'Rien à joindre — l’extrait est vide.',
        'ja': '添付するものがありません — クリップは空です。',
        'ko': '첨부할 것이 없습니다 — 클립이 비어 있습니다.',
        'pt-BR': 'Nada a anexar — o clipe está vazio.',
        'zh-CN': '没有可附加的内容 — 剪藏为空。',
        'zh-TW': '沒有可附加的內容 — 剪藏為空。',
    },
    'Page clipped — review before attaching': {
        'de': 'Seite geclipt — vor dem Anhängen prüfen',
        'es': 'Página recortada — revise antes de adjuntar',
        'fr': 'Page clippée — vérifiez avant de joindre',
        'ja': 'ページをクリップしました — 添付前に確認してください',
        'ko': '페이지를 클립했습니다 — 첨부 전 확인하세요',
        'pt-BR': 'Página clipada — revise antes de anexar',
        'zh-CN': '已剪藏页面 — 附加前请检查',
        'zh-TW': '已剪藏頁面 — 附加前請檢查',
    },
    'Patch failed: {targetPath}': {
        'de': 'Patch fehlgeschlagen: {targetPath}',
        'es': 'El parche falló: {targetPath}',
        'fr': 'Échec du patch : {targetPath}',
        'ja': 'パッチを適用できませんでした: {targetPath}',
        'ko': '패치 실패: {targetPath}',
        'pt-BR': 'Falha ao aplicar o patch: {targetPath}',
        'zh-CN': '补丁应用失败：{targetPath}',
        'zh-TW': '補丁套用失敗：{targetPath}',
    },
    'Recognized on-device — edit before attaching.': {
        'de': 'Auf dem Gerät erkannt — vor dem Anhängen bearbeiten.',
        'es': 'Reconocido en el dispositivo: edite antes de adjuntar.',
        'fr': 'Reconnu sur l’appareil — modifiez avant de joindre.',
        'ja': 'デバイス上で認識しました — 添付前に編集してください。',
        'ko': '기기에서 인식했습니다 — 첨부 전에 편집하세요.',
        'pt-BR': 'Reconhecido no dispositivo — edite antes de anexar.',
        'zh-CN': '已在设备端识别 — 附加前请先编辑。',
        'zh-TW': '已在裝置端辨識 — 附加前請先編輯。',
    },
    'Recognized text': {
        'de': 'Erkannter Text', 'es': 'Texto reconocido', 'fr': 'Texte reconnu',
        'ja': '認識されたテキスト', 'ko': '인식된 텍스트', 'pt-BR': 'Texto reconhecido',
        'zh-CN': '识别的文本', 'zh-TW': '辨識的文字',
    },
    'Recognized text — edit before attaching': {
        'de': 'Erkannter Text — vor dem Anhängen bearbeiten',
        'es': 'Texto reconocido — editar antes de adjuntar',
        'fr': 'Texte reconnu — modifier avant de joindre',
        'ja': '認識されたテキスト — 添付前に編集',
        'ko': '인식된 텍스트 — 첨부 전 편집',
        'pt-BR': 'Texto reconhecido — edite antes de anexar',
        'zh-CN': '识别的文本 — 附加前先编辑',
        'zh-TW': '辨識的文字 — 附加前先編輯',
    },
    'Recognized text attached.': {
        'de': 'Erkannten Text angehängt.', 'es': 'Texto reconocido adjunto.',
        'fr': 'Texte reconnu attaché.', 'ja': '認識したテキストを添付しました。',
        'ko': '인식된 텍스트를 첨부했습니다.', 'pt-BR': 'Texto reconhecido anexado.',
        'zh-CN': '已附加识别的文本。', 'zh-TW': '已附加辨識的文字。',
    },
    'Recognized text copied — no composer found.': {
        'de': 'Erkannten Text kopiert — kein Composer gefunden.',
        'es': 'Texto reconocido copiado: no se encontró el compositor.',
        'fr': 'Texte reconnu copié — aucun composer trouvé.',
        'ja': '認識したテキストをコピーしました — コンポーザーが見つかりません。',
        'ko': '인식된 텍스트를 복사했습니다 — 컴포저를 찾을 수 없습니다.',
        'pt-BR': 'Texto reconhecido copiado — nenhum composer encontrado.',
        'zh-CN': '识别的文本已复制 — 未找到输入框。',
        'zh-TW': '辨識的文字已複製 — 未找到輸入框。',
    },
    'review the scan rules before sending.': {
        'de': 'prüfen Sie die Scan-Regeln vor dem Senden.',
        'es': 'revise las reglas de escaneo antes de enviar.',
        'fr': 'vérifiez les règles de scan avant l’envoi.',
        'ja': '送信前にスキャンルールを確認してください。',
        'ko': '보내기 전에 스캔 규칙을 검토하세요.',
        'pt-BR': 'revise as regras de verificação antes de enviar.',
        'zh-CN': '发送前请先检查扫描规则。',
        'zh-TW': '傳送前請先檢查掃描規則。',
    },
    'Saved {pathLabel} ({0} B)': {
        'de': '{pathLabel} gespeichert ({0} B)',
        'es': '{pathLabel} guardado ({0} B)',
        'fr': '{pathLabel} enregistré ({0} B)',
        'ja': '{pathLabel} を保存しました（{0} B）',
        'ko': '{pathLabel} 저장됨({0} B)',
        'pt-BR': '{pathLabel} salvo ({0} B)',
        'zh-CN': '已保存 {pathLabel}（{0} B）',
        'zh-TW': '已儲存 {pathLabel}（{0} B）',
    },
    'Saved locally: {pathLabel} ({0} B)': {
        'de': 'Lokal gespeichert: {pathLabel} ({0} B)',
        'es': 'Guardado localmente: {pathLabel} ({0} B)',
        'fr': 'Enregistré localement : {pathLabel} ({0} B)',
        'ja': 'ローカルに保存：{pathLabel}（{0} B）',
        'ko': '로컬 저장: {pathLabel}({0} B)',
        'pt-BR': 'Salvo localmente: {pathLabel} ({0} B)',
        'zh-CN': '已本地保存：{pathLabel}（{0} B）',
        'zh-TW': '已本機儲存：{pathLabel}（{0} B）',
    },
    'Screenshot text recognition': {
        'de': 'Texterkennung für Screenshots',
        'es': 'Reconocimiento de texto de capturas',
        'fr': 'Reconnaissance de texte de capture d’écran',
        'ja': 'スクリーンショットのテキスト認識',
        'ko': '스크린샷 텍스트 인식',
        'pt-BR': 'Reconhecimento de texto de captura de tela',
        'zh-CN': '截图文字识别',
        'zh-TW': '截圖文字辨識',
    },
    'Secret findings attached ({0})': {
        'de': 'Geheimnis-Treffe angehängt ({0})',
        'es': 'Secretos encontrados adjuntos ({0})',
        'fr': 'Secrets détectés attachés ({0})',
        'ja': 'シークレット検出を添付しました（{0}）',
        'ko': '시크릿 탐지 결과가 첨부되었습니다({0})',
        'pt-BR': 'Segredos encontrados anexados ({0})',
        'zh-CN': '已附加密钥检测结果（{0}）',
        'zh-TW': '已附加密鑰偵測結果（{0}）',
    },
    'Text recognition failed — attach the image only.': {
        'de': 'Texterkennung fehlgeschlagen — nur das Bild anhängen.',
        'es': 'El reconocimiento de texto falló: adjunte solo la imagen.',
        'fr': 'Échec de la reconnaissance de texte — joignez l’image seule.',
        'ja': 'テキスト認識に失敗しました — 画像だけを添付してください。',
        'ko': '텍스트 인식에 실패했습니다 — 이미지만 첨부하세요.',
        'pt-BR': 'O reconhecimento de texto falhou — anexe apenas a imagem.',
        'zh-CN': '文字识别失败 — 请仅附加图片。',
        'zh-TW': '文字辨識失敗 — 請僅附加圖片。',
    },
    'Text recognition is off — enable it in settings.': {
        'de': 'Texterkennung ist aus — in den Einstellungen aktivieren.',
        'es': 'El reconocimiento de texto está desactivado: actívelo en ajustes.',
        'fr': 'La reconnaissance de texte est désactivée — activez-la dans les réglages.',
        'ja': 'テキスト認識はオフです — 設定で有効にしてください。',
        'ko': '텍스트 인식이 꺼져 있습니다 — 설정에서 사용하세요.',
        'pt-BR': 'O reconhecimento de texto está desligado — ative-o nas configurações.',
        'zh-CN': '文字识别已关闭 — 请在设置中开启。',
        'zh-TW': '文字辨識已關閉 — 請在設定中開啟。',
    },
    'Text recognition opened': {
        'de': 'Texterkennung geöffnet', 'es': 'Reconocimiento de texto abierto',
        'fr': 'Reconnaissance de texte ouverte',
        'ja': 'テキスト認識を開きました', 'ko': '텍스트 인식을 열었습니다',
        'pt-BR': 'Reconhecimento de texto aberto',
        'zh-CN': '已打开文字识别', 'zh-TW': '已開啟文字辨識',
    },
    'Text recognition refused on this device.': {
        'de': 'Texterkennung auf diesem Gerät abgelehnt.',
        'es': 'El reconocimiento de texto fue rechazado en este dispositivo.',
        'fr': 'Reconnaissance de texte refusée sur cet appareil.',
        'ja': 'このデバイスではテキスト認識を利用できません。',
        'ko': '이 기기에서는 텍스트 인식이 거부되었습니다.',
        'pt-BR': 'O reconhecimento de texto foi recusado neste dispositivo.',
        'zh-CN': '此设备拒绝了文字识别。',
        'zh-TW': '此裝置拒絕了文字辨識。',
    },
    'The clip is over the size cap — trim it first.': {
        'de': 'Der Clip ist über der Größenbegrenzung — zuerst kürzen.',
        'es': 'El recorte supera el límite de tamaño: recórtelo primero.',
        'fr': 'L’extrait dépasse la limite de taille — raccourcissez-le d’abord.',
        'ja': 'クリップがサイズ上限を超えています — まず切り詰めてください。',
        'ko': '클립이 크기 상한을 초과했습니다 — 먼저 줄이세요.',
        'pt-BR': 'O clipe excede o limite de tamanho — apare-o primeiro.',
        'zh-CN': '剪藏超过大小上限 — 请先精简。',
        'zh-TW': '剪藏超過大小上限 — 請先精簡。',
    },
    'This device cannot decode the screenshot — attach the image only.': {
        'de': 'Dieses Gerät kann den Screenshot nicht dekodieren — nur das Bild anhängen.',
        'es': 'Este dispositivo no puede decodificar la captura: adjunte solo la imagen.',
        'fr': 'Cet appareil ne peut pas décoder la capture — joignez l’image seule.',
        'ja': 'このデバイスはスクリーンショットをデコードできません — 画像だけを添付してください。',
        'ko': '이 기기는 스크린샷을 디코딩할 수 없습니다 — 이미지만 첨부하세요.',
        'pt-BR': 'Este dispositivo não consegue decodificar a captura — anexe apenas a imagem.',
        'zh-CN': '此设备无法解码截图 — 请仅附加图片。',
        'zh-TW': '此裝置無法解碼截圖 — 請僅附加圖片。',
    },
    'This page looks like a banking or payments site.': {
        'de': 'Diese Seite sieht wie eine Bank- oder Zahlungsseite aus.',
        'es': 'Esta página parece un sitio bancario o de pagos.',
        'fr': 'Cette page ressemble à un site bancaire ou de paiement.',
        'ja': 'このページは銀行または決済サイトのようです。',
        'ko': '이 페이지는 은행 또는 결제 사이트로 보입니다.',
        'pt-BR': 'Esta página parece um site bancário ou de pagamentos.',
        'zh-CN': '此页面看起来像是银行或支付网站。',
        'zh-TW': '此頁面看起來像是銀行或支付網站。',
    },
    'This page looks like a health or medical portal.': {
        'de': 'Diese Seite sieht wie ein Gesundheits- oder Medizinportal aus.',
        'es': 'Esta página parece un portal de salud o médico.',
        'fr': 'Cette page ressemble à un portail de santé ou médical.',
        'ja': 'このページは健康・医療ポータルのようです。',
        'ko': '이 페이지는 건강 또는 의료 포털로 보입니다.',
        'pt-BR': 'Esta página parece um portal de saúde ou médico.',
        'zh-CN': '此页面看起来像是健康或医疗门户。',
        'zh-TW': '此頁面看起來像是健康或醫療入口網站。',
    },
    'This page looks like an email inbox.': {
        'de': 'Diese Seite sieht wie ein E-Mail-Posteingang aus.',
        'es': 'Esta página parece una bandeja de entrada de correo.',
        'fr': 'Cette page ressemble à une boîte de réception d’e-mails.',
        'ja': 'このページはメール受信トレイのようです。',
        'ko': '이 페이지는 이메일 수신함으로 보입니다.',
        'pt-BR': 'Esta página parece uma caixa de entrada de e-mail.',
        'zh-CN': '此页面看起来像是电子邮件收件箱。',
        'zh-TW': '此頁面看起來像是電子郵件收件匣。',
    },
    'Web clipper': {
        'de': 'Web-Clipper', 'es': 'Recortador web', 'fr': 'Coupe web',
        'ja': 'Web クリッパー', 'ko': '웹 클리퍼', 'pt-BR': 'Recortador da web',
        'zh-CN': '网页剪藏', 'zh-TW': '網頁剪藏',
    },
}


def po_escape(text: str) -> str:
    return text.replace('\\', '\\\\').replace('"', '\\"')


ENTRY = re.compile(r'(msgid "((?:[^"\\]|\\.)*)"\n)msgstr ""\n')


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
