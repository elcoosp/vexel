#!/usr/bin/env python3
"""M170+M171 — fill the new DevTools-capture and error-capture strings in
every locale catalog (the M129/M130 fill-script pattern). Placeholders
({0}) are kept verbatim; en fills from the msgid itself."""

import re
import sys

LOCALES = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']

# msgid → {locale: translation}
T = {
    'Attach refused — no user gesture.': {
        'de': 'Anhängen verweigert — keine Nutzeraktion.',
        'es': 'Adjuntar rechazado: sin gesto del usuario.',
        'fr': 'Attachement refusé — aucun geste utilisateur.',
        'ja': '添付を拒否しました — ユーザー操作がありません。',
        'ko': '첨부 거부됨 — 사용자 제스처가 없습니다.',
        'pt-BR': 'Anexo recusado — sem gesto do usuário.',
        'zh-CN': '附加被拒绝 — 没有用户手势。',
        'zh-TW': '附加被拒絕 — 沒有使用者手勢。',
    },
    'Build report': {
        'de': 'Bericht erstellen', 'es': 'Generar informe', 'fr': 'Générer le rapport',
        'ja': 'レポートを生成', 'ko': '보고서 작성', 'pt-BR': 'Gerar relatório',
        'zh-CN': '生成报告', 'zh-TW': '產生報告',
    },
    'Clear log': {
        'de': 'Protokoll leeren', 'es': 'Vaciar registro', 'fr': 'Vider le journal',
        'ja': 'ログを消去', 'ko': '로그 지우기', 'pt-BR': 'Limpar registro',
        'zh-CN': '清空日志', 'zh-TW': '清空日誌',
    },
    'Clipboard unavailable — copy from the editor.': {
        'de': 'Zwischenablage nicht verfügbar — aus dem Editor kopieren.',
        'es': 'Portapapeles no disponible: copia desde el editor.',
        'fr': 'Presse-papiers indisponible — copiez depuis l’éditeur.',
        'ja': 'クリップボードを利用できません — エディターからコピーしてください。',
        'ko': '클립보드를 사용할 수 없습니다 — 편집기에서 복사하세요.',
        'pt-BR': 'Área de transferência indisponível — copie do editor.',
        'zh-CN': '剪贴板不可用 — 请从编辑器中复制。',
        'zh-TW': '剪貼簿不可用 — 請從編輯器中複製。',
    },
    'Clipboard unavailable — copy from the preview.': {
        'de': 'Zwischenablage nicht verfügbar — aus der Vorschau kopieren.',
        'es': 'Portapapeles no disponible: copia desde la vista previa.',
        'fr': 'Presse-papiers indisponible — copiez depuis l’aperçu.',
        'ja': 'クリップボードを利用できません — プレビューからコピーしてください。',
        'ko': '클립보드를 사용할 수 없습니다 — 미리보기에서 복사하세요.',
        'pt-BR': 'Área de transferência indisponível — copie da pré-visualização.',
        'zh-CN': '剪贴板不可用 — 请从预览中复制。',
        'zh-TW': '剪貼簿不可用 — 請從預覽中複製。',
    },
    'Close the error log': {
        'de': 'Fehlerprotokoll schließen', 'es': 'Cerrar el registro de errores',
        'fr': 'Fermer le journal des erreurs', 'ja': 'エラーログを閉じる',
        'ko': '오류 로그 닫기', 'pt-BR': 'Fechar o registro de erros',
        'zh-CN': '关闭错误日志', 'zh-TW': '關閉錯誤日誌',
    },
    'Collect': {
        'de': 'Sammeln', 'es': 'Recopilar', 'fr': 'Collecter',
        'ja': '収集', 'ko': '수집', 'pt-BR': 'Coletar',
        'zh-CN': '收集', 'zh-TW': '收集',
    },
    'Collect console, network and performance entries from this tab, review, then attach.': {
        'de': 'Konsole-, Netzwerk- und Performance-Einträge dieses Tabs sammeln, prüfen, dann anhängen.',
        'es': 'Recopila las entradas de consola, red y rendimiento de esta pestaña, revísalas y adjúntalas.',
        'fr': 'Collectez les entrées console, réseau et performance de cet onglet, vérifiez, puis joignez.',
        'ja': 'このタブのコンソール・ネットワーク・パフォーマンスのエントリを収集し、確認してから添付します。',
        'ko': '이 탭의 콘솔, 네트워크, 성능 항목을 수집하고 검토한 뒤 첨부하세요.',
        'pt-BR': 'Colete entradas de console, rede e desempenho desta aba, revise e anexe.',
        'zh-CN': '收集此标签页的控制台、网络和性能条目，检查后再附加。',
        'zh-TW': '收集此分頁的主控台、網路和效能項目，檢查後再附加。',
    },
    'Collect to preview the report here.': {
        'de': 'Sammeln, um den Bericht hier vorzubereiten.',
        'es': 'Recopila para previsualizar el informe aquí.',
        'fr': 'Collectez pour prévisualiser le rapport ici.',
        'ja': '収集するとレポートがここに表示されます。',
        'ko': '수집하면 여기에 보고서가 표시됩니다.',
        'pt-BR': 'Colete para pré-visualizar o relatório aqui.',
        'zh-CN': '收集后即可在此预览报告。',
        'zh-TW': '收集後即可在此預覽報告。',
    },
    'Collected {0} entries — review, then attach.': {
        'de': '{0} Einträge gesammelt — prüfen, dann anhängen.',
        'es': '{0} entradas recopiladas: revísalas y adjúntalas.',
        'fr': '{0} entrées collectées — vérifiez, puis joignez.',
        'ja': '{0} 件のエントリを収集しました — 確認してから添付してください。',
        'ko': '{0}개 항목을 수집했습니다 — 검토 후 첨부하세요.',
        'pt-BR': '{0} entradas coletadas — revise e anexe.',
        'zh-CN': '已收集 {0} 条条目 — 检查后再附加。',
        'zh-TW': '已收集 {0} 條項目 — 檢查後再附加。',
    },
    'Collecting failed — the inspected page refused the collector.': {
        'de': 'Sammeln fehlgeschlagen — die untersuchte Seite hat den Sammler abgelehnt.',
        'es': 'La recopilación falló: la página inspeccionada rechazó el recopilador.',
        'fr': 'Échec de la collecte — la page inspectée a refusé le collecteur.',
        'ja': '収集に失敗しました — 検査中のページがコレクターを拒否しました。',
        'ko': '수집 실패 — 검사 중인 페이지가 수집기를 거부했습니다.',
        'pt-BR': 'Falha na coleta — a página inspecionada recusou o coletor.',
        'zh-CN': '收集失败 — 被检查的页面拒绝了收集器。',
        'zh-TW': '收集失敗 — 被檢查的頁面拒絕了收集器。',
    },
    'Console': {
        'de': 'Konsole', 'es': 'Consola', 'fr': 'Console',
        'ja': 'コンソール', 'ko': '콘솔', 'pt-BR': 'Console',
        'zh-CN': '控制台', 'zh-TW': '主控台',
    },
    'Copy report': {
        'de': 'Bericht kopieren', 'es': 'Copiar informe', 'fr': 'Copier le rapport',
        'ja': 'レポートをコピー', 'ko': '보고서 복사', 'pt-BR': 'Copiar relatório',
        'zh-CN': '复制报告', 'zh-TW': '複製報告',
    },
    'Current tab': {
        'de': 'Aktueller Tab', 'es': 'Pestaña actual', 'fr': 'Onglet actuel',
        'ja': '現在のタブ', 'ko': '현재 탭', 'pt-BR': 'Aba atual',
        'zh-CN': '当前标签页', 'zh-TW': '目前分頁',
    },
    'DevTools report attached to the composer.': {
        'de': 'DevTools-Bericht in den Composer eingefügt.',
        'es': 'Informe de DevTools adjunto al compositor.',
        'fr': 'Rapport DevTools joint au composer.',
        'ja': 'DevTools レポートをコンポーザーに添付しました。',
        'ko': 'DevTools 보고서를 컴포저에 첨부했습니다.',
        'pt-BR': 'Relatório do DevTools anexado ao composer.',
        'zh-CN': 'DevTools 报告已附加到输入框。',
        'zh-TW': 'DevTools 報告已附加到輸入框。',
    },
    'DevTools report copied — no composer found on this tab.': {
        'de': 'DevTools-Bericht kopiert — kein Composer auf diesem Tab gefunden.',
        'es': 'Informe de DevTools copiado: no se encontró compositor en esta pestaña.',
        'fr': 'Rapport DevTools copié — aucun composer trouvé sur cet onglet.',
        'ja': 'DevTools レポートをコピーしました — このタブにコンポーザーがありません。',
        'ko': 'DevTools 보고서를 복사했습니다 — 이 탭에서 컴포저를 찾지 못했습니다.',
        'pt-BR': 'Relatório do DevTools copiado — nenhum composer nesta aba.',
        'zh-CN': 'DevTools 报告已复制 — 此标签页未找到输入框。',
        'zh-TW': 'DevTools 報告已複製 — 此分頁未找到輸入框。',
    },
    'DevTools report — edit before attaching': {
        'de': 'DevTools-Bericht — vor dem Anhängen bearbeiten',
        'es': 'Informe de DevTools: edita antes de adjuntar',
        'fr': 'Rapport DevTools — modifiez avant de joindre',
        'ja': 'DevTools レポート — 添付前に編集',
        'ko': 'DevTools 보고서 — 첨부 전 편집',
        'pt-BR': 'Relatório do DevTools — edite antes de anexar',
        'zh-CN': 'DevTools 报告 — 附加前先编辑',
        'zh-TW': 'DevTools 報告 — 附加前先編輯',
    },
    'Diagnostics': {
        'de': 'Diagnose', 'es': 'Diagnóstico', 'fr': 'Diagnostics',
        'ja': '診断', 'ko': '진단', 'pt-BR': 'Diagnósticos',
        'zh-CN': '诊断', 'zh-TW': '診斷',
    },
    'Download report': {
        'de': 'Bericht herunterladen', 'es': 'Descargar informe', 'fr': 'Télécharger le rapport',
        'ja': 'レポートをダウンロード', 'ko': '보고서 다운로드', 'pt-BR': 'Baixar relatório',
        'zh-CN': '下载报告', 'zh-TW': '下載報告',
    },
    'Error log cleared.': {
        'de': 'Fehlerprotokoll geleert.', 'es': 'Registro de errores vaciado.',
        'fr': 'Journal des erreurs vidé.', 'ja': 'エラーログを消去しました。',
        'ko': '오류 로그를 지웠습니다.', 'pt-BR': 'Registro de erros limpo.',
        'zh-CN': '错误日志已清空。', 'zh-TW': '錯誤日誌已清空。',
    },
    'Error log': {
        'de': 'Fehlerprotokoll', 'es': 'Registro de errores', 'fr': 'Journal des erreurs',
        'ja': 'エラーログ', 'ko': '오류 로그', 'pt-BR': 'Registro de erros',
        'zh-CN': '错误日志', 'zh-TW': '錯誤日誌',
    },
    'Errors and warnings': {
        'de': 'Fehler und Warnungen', 'es': 'Errores y advertencias', 'fr': 'Erreurs et avertissements',
        'ja': 'エラーと警告', 'ko': '오류 및 경고', 'pt-BR': 'Erros e avisos',
        'zh-CN': '错误和警告', 'zh-TW': '錯誤和警告',
    },
    'Errors captured on this device — sanitized (paths scrubbed, content fields dropped), grouped by signature. Nothing leaves this device unless you export and submit a report yourself.': {
        'de': 'Auf diesem Gerät erfasste Fehler — bereinigt (Pfade entfernt, Inhaltsfelder weggelassen), nach Signatur gruppiert. Nichts verlässt dieses Gerät, außer Sie exportieren und senden selbst einen Bericht.',
        'es': 'Errores capturados en este dispositivo: saneados (rutas eliminadas, campos de contenido omitidos), agrupados por firma. Nada sale de este dispositivo a menos que exportes y envíes un informe tú mismo.',
        'fr': 'Erreurs capturées sur cet appareil — assainies (chemins supprimés, champs de contenu écartés), groupées par signature. Rien ne quitte cet appareil sauf si vous exportez et soumettez vous-même un rapport.',
        'ja': 'このデバイスで捕捉したエラー — 消毒済み（パスは伏せ字、内容フィールドは除外）、シグネチャでグループ化。あなた自身がレポートを書き出して送信しない限り、何もこのデバイスから出ていきません。',
        'ko': '이 기기에서 캡처한 오류 — 삭제 처리(경로 제거, 내용 필드 제외), 시그니처별 그룹화. 직접 보고서를 내보내 제출하지 않는 한 아무 것도 이 기기를 떠나지 않습니다.',
        'pt-BR': 'Erros capturados neste dispositivo — sanitizados (caminhos removidos, campos de conteúdo descartados), agrupados por assinatura. Nada sai deste dispositivo a menos que você mesmo exporte e envie um relatório.',
        'zh-CN': '在此设备上捕获的错误 — 已消毒（路径已抹除、内容字段已丢弃），按签名分组。除非您亲自导出并提交报告，否则任何内容都不会离开此设备。',
        'zh-TW': '在此裝置上擷取的錯誤 — 已消毒（路徑已抹除、內容欄位已捨棄），依簽名分組。除非您親自匯出並提交報告，否則任何內容都不會離開此裝置。',
    },
    'Errors captured on this device, grouped and sanitized. Reports are built locally and you submit them yourself — nothing is sent automatically.': {
        'de': 'Auf diesem Gerät erfasste, gruppierte und bereinigte Fehler. Berichte werden lokal erstellt und von Ihnen selbst gesendet — nichts wird automatisch übertragen.',
        'es': 'Errores capturados en este dispositivo, agrupados y saneados. Los informes se generan localmente y los envías tú: nada se envía automáticamente.',
        'fr': 'Erreurs capturées sur cet appareil, groupées et assainies. Les rapports sont générés localement et vous les soumettez vous-même — rien n’est envoyé automatiquement.',
        'ja': 'このデバイスで捕捉し、グループ化して消毒したエラー。レポートはローカルで生成され、あなたが自分で送信します — 自動送信は一切ありません。',
        'ko': '이 기기에서 캡처되어 그룹화·삭제 처리된 오류입니다. 보고서는 로컬에서 작성되며 직접 제출합니다 — 자동 전송은 없습니다.',
        'pt-BR': 'Erros capturados neste dispositivo, agrupados e sanitizados. Os relatórios são gerados localmente e você mesmo os envia — nada é enviado automaticamente.',
        'zh-CN': '在此设备上捕获、分组并消毒的错误。报告在本地生成并由您亲自提交 — 不会自动发送任何内容。',
        'zh-TW': '在此裝置上擷取、分組並消毒的錯誤。報告在本地產生並由您親自提交 — 不會自動傳送任何內容。',
    },
    'Everything': {
        'de': 'Alles', 'es': 'Todo', 'fr': 'Tout',
        'ja': 'すべて', 'ko': '모두', 'pt-BR': 'Tudo',
        'zh-CN': '全部', 'zh-TW': '全部',
    },
    'Failed requests': {
        'de': 'Fehlgeschlagene Anfragen', 'es': 'Solicitudes fallidas', 'fr': 'Requêtes échouées',
        'ja': '失敗したリクエスト', 'ko': '실패한 요청', 'pt-BR': 'Solicitudes com falha',
        'zh-CN': '失败的请求', 'zh-TW': '失敗的請求',
    },
    'Include a bounded DOM snapshot': {
        'de': 'Begrenzten DOM-Schnappschuss einbeziehen',
        'es': 'Incluir una instantánea delimitada del DOM',
        'fr': 'Inclure un instantané borné du DOM',
        'ja': '上限付きの DOM スナップショットを含める',
        'ko': '크기가 제한된 DOM 스냅샷 포함',
        'pt-BR': 'Incluir um instantâneo limitado do DOM',
        'zh-CN': '包含有上限的 DOM 快照',
        'zh-TW': '包含有上限的 DOM 快照',
    },
    'Long tasks': {
        'de': 'Lange Aufgaben', 'es': 'Tareas largas', 'fr': 'Tâches longues',
        'ja': '長いタスク', 'ko': '긴 작업', 'pt-BR': 'Tarefas longas',
        'zh-CN': '长任务', 'zh-TW': '長任務',
    },
    'Network': {
        'de': 'Netzwerk', 'es': 'Red', 'fr': 'Réseau',
        'ja': 'ネットワーク', 'ko': '네트워크', 'pt-BR': 'Rede',
        'zh-CN': '网络', 'zh-TW': '網路',
    },
    'No errors captured.': {
        'de': 'Keine Fehler erfasst.', 'es': 'No se capturaron errores.',
        'fr': 'Aucune erreur capturée.', 'ja': '捕捉されたエラーはありません。',
        'ko': '캡처된 오류가 없습니다.', 'pt-BR': 'Nenhum erro capturado.',
        'zh-CN': '未捕获到错误。', 'zh-TW': '未擷取到錯誤。',
    },
    'Nothing to attach — collect first.': {
        'de': 'Nichts anzuhängen — zuerst sammeln.',
        'es': 'Nada que adjuntar: recopila primero.',
        'fr': 'Rien à joindre — collectez d’abord.',
        'ja': '添付するものがありません — まず収集してください。',
        'ko': '첨부할 것이 없습니다 — 먼저 수집하세요.',
        'pt-BR': 'Nada para anexar — colete primeiro.',
        'zh-CN': '没有可附加的内容 — 请先收集。',
        'zh-TW': '沒有可附加的內容 — 請先收集。',
    },
    'Open the error log': {
        'de': 'Fehlerprotokoll öffnen', 'es': 'Abrir el registro de errores',
        'fr': 'Ouvrir le journal des erreurs', 'ja': 'エラーログを開く',
        'ko': '오류 로그 열기', 'pt-BR': 'Abrir o registro de erros',
        'zh-CN': '打开错误日志', 'zh-TW': '開啟錯誤日誌',
    },
    'Performance': {
        'de': 'Leistung', 'es': 'Rendimiento', 'fr': 'Performance',
        'ja': 'パフォーマンス', 'ko': '성능', 'pt-BR': 'Desempenho',
        'zh-CN': '性能', 'zh-TW': '效能',
    },
    'Really clear?': {
        'de': 'Wirklich leeren?', 'es': '¿Vaciar de verdad?', 'fr': 'Vider vraiment ?',
        'ja': '本当に消去しますか？', 'ko': '정말 지울까요?', 'pt-BR': 'Limpar mesmo?',
        'zh-CN': '确定要清空吗？', 'zh-TW': '確定要清空嗎？',
    },
    'Refresh': {
        'de': 'Aktualisieren', 'es': 'Actualizar', 'fr': 'Rafraîchir',
        'ja': '更新', 'ko': '새로 고침', 'pt-BR': 'Atualizar',
        'zh-CN': '刷新', 'zh-TW': '重新整理',
    },
    'Report attached to the composer.': {
        'de': 'Bericht in den Composer eingefügt.',
        'es': 'Informe adjunto al compositor.',
        'fr': 'Rapport joint au composer.',
        'ja': 'レポートをコンポーザーに添付しました。',
        'ko': '보고서를 컴포저에 첨부했습니다.',
        'pt-BR': 'Relatório anexado ao composer.',
        'zh-CN': '报告已附加到输入框。',
        'zh-TW': '報告已附加到輸入框。',
    },
    'Report attached with redactions.': {
        'de': 'Bericht mit Schwärzungen angehängt.',
        'es': 'Informe adjunto con censuras.',
        'fr': 'Rapport joint avec des caviardages.',
        'ja': 'レポートをマスキング付きで添付しました。',
        'ko': '보고서가 삭제 처리되어 첨부되었습니다.',
        'pt-BR': 'Relatório anexado com edições.',
        'zh-CN': '报告已带遮蔽附加。',
        'zh-TW': '報告已帶遮蔽附加。',
    },
    'Report copied — submit it yourself.': {
        'de': 'Bericht kopiert — Sie senden ihn selbst.',
        'es': 'Informe copiado: lo envías tú.',
        'fr': 'Rapport copié — vous le soumettez vous-même.',
        'ja': 'レポートをコピーしました — 自分で送信してください。',
        'ko': '보고서를 복사했습니다 — 직접 제출하세요.',
        'pt-BR': 'Relatório copiado — envie você mesmo.',
        'zh-CN': '报告已复制 — 请自行提交。',
        'zh-TW': '報告已複製 — 請自行提交。',
    },
    'Report copied.': {
        'de': 'Bericht kopiert.', 'es': 'Informe copiado.', 'fr': 'Rapport copié.',
        'ja': 'レポートをコピーしました。', 'ko': '보고서를 복사했습니다.', 'pt-BR': 'Relatório copiado.',
        'zh-CN': '报告已复制。', 'zh-TW': '報告已複製。',
    },
    'Report downloaded — submit it yourself.': {
        'de': 'Bericht heruntergeladen — Sie senden ihn selbst.',
        'es': 'Informe descargado: lo envías tú.',
        'fr': 'Rapport téléchargé — vous le soumettez vous-même.',
        'ja': 'レポートをダウンロードしました — 自分で送信してください。',
        'ko': '보고서를 다운로드했습니다 — 직접 제출하세요.',
        'pt-BR': 'Relatório baixado — envie você mesmo.',
        'zh-CN': '报告已下载 — 请自行提交。',
        'zh-TW': '報告已下載 — 請自行提交。',
    },
    'Report preview — review before submitting': {
        'de': 'Berichtvorschau — vor dem Senden prüfen',
        'es': 'Vista previa del informe: revisa antes de enviar',
        'fr': 'Aperçu du rapport — vérifiez avant de soumettre',
        'ja': 'レポートのプレビュー — 送信前に確認',
        'ko': '보고서 미리보기 — 제출 전 검토',
        'pt-BR': 'Pré-visualização do relatório — revise antes de enviar',
        'zh-CN': '报告预览 — 提交前请检查',
        'zh-TW': '報告預覽 — 提交前請檢查',
    },
    'Review the report, then copy or download it — you submit it yourself.': {
        'de': 'Bericht prüfen, dann kopieren oder herunterladen — Sie senden ihn selbst.',
        'es': 'Revisa el informe, luego cópialo o descárgalo: lo envías tú.',
        'fr': 'Vérifiez le rapport, puis copiez-le ou téléchargez-le — vous le soumettez vous-même.',
        'ja': 'レポートを確認してからコピーまたはダウンロード — 送信はあなた自身が行います。',
        'ko': '보고서를 검토한 뒤 복사하거나 다운로드하세요 — 제출은 직접 합니다.',
        'pt-BR': 'Revise o relatório, depois copie ou baixe — você mesmo o envia.',
        'zh-CN': '检查报告，然后复制或下载 — 由您自行提交。',
        'zh-TW': '檢查報告，然後複製或下載 — 由您自行提交。',
    },
    'The DevTools capture is disabled in Vexel settings — re-enable it to attach reports.': {
        'de': 'Die DevTools-Erfassung ist in den Vexel-Einstellungen deaktiviert — aktivieren Sie sie wieder, um Berichte anzuhängen.',
        'es': 'La captura de DevTools está desactivada en los ajustes de Vexel: reactívala para adjuntar informes.',
        'fr': 'La capture DevTools est désactivée dans les réglages Vexel — réactivez-la pour joindre des rapports.',
        'ja': 'DevTools 収集は Vexel の設定で無効です — レポートを添付するには再度有効にしてください。',
        'ko': 'DevTools 수집이 Vexel 설정에서 비활성화되었습니다 — 보고서를 첨부하려면 다시 활성화하세요.',
        'pt-BR': 'A captura do DevTools está desativada nas configurações do Vexel — reative-a para anexar relatórios.',
        'zh-CN': 'DevTools 收集已在 Vexel 设置中禁用 — 请重新启用以附加报告。',
        'zh-TW': 'DevTools 收集已在 Vexel 設定中停用 — 請重新啟用以附加報告。',
    },
    'The error log refused the clear.': {
        'de': 'Das Fehlerprotokoll hat das Leeren verweigert.',
        'es': 'El registro de errores rechazó el vaciado.',
        'fr': 'Le journal des erreurs a refusé la suppression.',
        'ja': 'エラーログが消去を拒否しました。',
        'ko': '오류 로그가 지우기를 거부했습니다.',
        'pt-BR': 'O registro de erros recusou a limpeza.',
        'zh-CN': '错误日志拒绝了清空。',
        'zh-TW': '錯誤日誌拒絕了清空。',
    },
    'The error log refused the read — is the extension context valid?': {
        'de': 'Das Fehlerprotokoll hat den Lesezugriff verweigert — ist die Erweiterungskontext gültig?',
        'es': 'El registro de errores rechazó la lectura: ¿es válido el contexto de la extensión?',
        'fr': 'Le journal des erreurs a refusé la lecture — le contexte de l’extension est-il valide ?',
        'ja': 'エラーログが読み取りを拒否しました — 拡張機能のコンテキストは有効ですか？',
        'ko': '오류 로그가 읽기를 거부했습니다 — 확장 프로그램 컨텍스트가 유효한가요?',
        'pt-BR': 'O registro de erros recusou a leitura — o contexto da extensão é válido?',
        'zh-CN': '错误日志拒绝了读取 — 扩展上下文是否有效？',
        'zh-TW': '錯誤日誌拒絕了讀取 — 擴充功能上下文是否有效？',
    },
    'The log is empty.': {
        'de': 'Das Protokoll ist leer.', 'es': 'El registro está vacío.', 'fr': 'Le journal est vide.',
        'ja': 'ログは空です。', 'ko': '로그가 비어 있습니다.', 'pt-BR': 'O registro está vazio.',
        'zh-CN': '日志为空。', 'zh-TW': '日誌為空。',
    },
    'The relay refused the attach — is Vexel enabled on the tab?': {
        'de': 'Die Relais hat das Anhängen verweigert — ist Vexel auf dem Tab aktiviert?',
        'es': 'El relé rechazó el adjuntado: ¿está Vexel activado en la pestaña?',
        'fr': 'Le relais a refusé l’attachement — Vexel est-il activé sur cet onglet ?',
        'ja': 'リレーが添付を拒否しました — このタブで Vexel は有効ですか？',
        'ko': '릴레이가 첨부를 거부했습니다 — 이 탭에서 Vexel이 활성화되어 있나요?',
        'pt-BR': 'O relay recusou o anexo — o Vexel está ativo nesta aba?',
        'zh-CN': '中继拒绝了附加 — 此标签页上的 Vexel 是否已启用？',
        'zh-TW': '中繼拒絕了附加 — 此分頁上的 Vexel 是否已啟用？',
    },
    'The report is over the attach cap — trim the selection.': {
        'de': 'Der Bericht überschreitet das Anhänge-Limit — Auswahl verkleinern.',
        'es': 'El informe supera el límite de adjuntado: recorta la selección.',
        'fr': 'Le rapport dépasse la limite de jointure — réduisez la sélection.',
        'ja': 'レポートが添付上限を超えています — 選択を絞ってください。',
        'ko': '보고서가 첨부 한도를 초과했습니다 — 선택을 줄이세요.',
        'pt-BR': 'O relatório excede o limite de anexo — reduza a seleção.',
        'zh-CN': '报告超过附加上限 — 请缩减所选内容。',
        'zh-TW': '報告超過附加上限 — 請縮減所選內容。',
    },
    'This DevTools does not expose the inspected-window APIs Vexel collects through.': {
        'de': 'Dieses DevTools stellt die inspected-window-APIs nicht bereit, über die Vexel sammelt.',
        'es': 'Este DevTools no expone las APIs de la ventana inspeccionada que Vexel usa para recopilar.',
        'fr': 'Ce DevTools n’expose pas les API de fenêtre inspectée que Vexel utilise pour collecter.',
        'ja': 'この DevTools は Vexel が収集に使う検査ウィンドウ API を公開していません。',
        'ko': '이 DevTools는 Vexel이 수집에 사용하는 검사 창 API를 노출하지 않습니다.',
        'pt-BR': 'Este DevTools não expõe as APIs da janela inspecionada que o Vexel usa para coletar.',
        'zh-CN': '此 DevTools 未暴露 Vexel 收集所依赖的被检查窗口 API。',
        'zh-TW': '此 DevTools 未公開 Vexel 收集所依賴的被檢查視窗 API。',
    },
    'Vexel DevTools capture': {
        'de': 'Vexel DevTools-Erfassung', 'es': 'Captura de Vexel DevTools',
        'fr': 'Capture Vexel DevTools', 'ja': 'Vexel DevTools 収集',
        'ko': 'Vexel DevTools 수집', 'pt-BR': 'Captura do Vexel DevTools',
        'zh-CN': 'Vexel DevTools 收集', 'zh-TW': 'Vexel DevTools 收集',
    },
    '{0} groups — expand a row for the sanitized sample.': {
        'de': '{0} Gruppen — Zeile aufklappen für das bereinigte Beispiel.',
        'es': '{0} grupos: expande una fila para la muestra saneada.',
        'fr': '{0} groupes — dépliez une ligne pour l’échantillon assaini.',
        'ja': '{0} グループ — 行を展開すると消毒済みのサンプルが表示されます。',
        'ko': '{0}개 그룹 — 행을 펼치면 삭제 처리된 샘플이 표시됩니다.',
        'pt-BR': '{0} grupos — expanda uma linha para a amostra sanitizada.',
        'zh-CN': '{0} 个分组 — 展开某行查看消毒后的样本。',
        'zh-TW': '{0} 個分組 — 展開某行查看消毒後的樣本。',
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
