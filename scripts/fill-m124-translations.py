#!/usr/bin/env python3
"""M124 — fill the new context-budget strings in every locale catalog (the
M110/M122 fill-script pattern). Placeholders ({0}, {1}, {2}) are kept
verbatim; en fills from the msgid itself."""

import re
import sys

LOCALES = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']

# msgid → {locale: translation}
T = {
    '+{0} pending attachments': {
        'de': '+{0} ausstehende Anhänge', 'es': '+{0} adjuntos pendientes',
        'fr': '+{0} pièces jointes en attente', 'ja': '+{0} 件の未送信添付',
        'ko': '+{0}개 대기 중 첨부 파일', 'pt-BR': '+{0} anexos pendentes',
        'zh-CN': '+{0} 个待发送附件', 'zh-TW': '+{0} 個待傳送附件',
    },
    '~ {0} tokens': {
        'de': '≈ {0} Token', 'es': '~ {0} tokens', 'fr': '~ {0} tokens',
        'ja': '≈ {0} トークン', 'ko': '≈ {0} 토큰', 'pt-BR': '~ {0} tokens',
        'zh-CN': '≈ {0} 个 token', 'zh-TW': '≈ {0} 個 token',
    },
    '~ {0} tokens of {1} ({2}%)': {
        'de': '≈ {0} von {1} Token ({2}%)', 'es': '≈ {0} de {1} tokens ({2}%)',
        'fr': '≈ {0} tokens sur {1} ({2}%)', 'ja': '≈ {0} / {1} トークン ({2}%)',
        'ko': '≈ {0} / {1} 토큰 ({2}%)', 'pt-BR': '≈ {0} de {1} tokens ({2}%)',
        'zh-CN': '≈ {0} / {1} 个 token（{2}%）', 'zh-TW': '≈ {0} / {1} 個 token（{2}%）',
    },
    'Budget': {
        'de': 'Budget', 'es': 'Presupuesto', 'fr': 'Budget', 'ja': '予算',
        'ko': '예산', 'pt-BR': 'Orçamento', 'zh-CN': '预算', 'zh-TW': '預算',
    },
    'Carry-over copied — paste it in the new thread.': {
        'de': 'Übernahme kopiert — im neuen Gespräch einfügen.',
        'es': 'Continuación copiada — pégala en el nuevo hilo.',
        'fr': 'Reprise copiée — collez-la dans le nouveau fil.',
        'ja': '引き継ぎをコピーしました — 新しいスレッドに貼り付けてください。',
        'ko': '인계 내용을 복사했습니다 — 새 대화에 붙여넣으세요.',
        'pt-BR': 'Continuação copiada — cole no novo tópico.',
        'zh-CN': '已复制衔接内容 — 请粘贴到新会话中。',
        'zh-TW': '已複製銜接內容 — 請貼上新會話。',
    },
    'Close context budget panel': {
        'de': 'Kontextbudget-Panel schließen', 'es': 'Cerrar el panel de presupuesto de contexto',
        'fr': 'Fermer le panneau de budget de contexte',
        'ja': 'コンテキスト予算パネルを閉じる', 'ko': '컨텍스트 예산 패널 닫기',
        'pt-BR': 'Fechar o painel de orçamento de contexto',
        'zh-CN': '关闭上下文预算面板', 'zh-TW': '關閉上下文預算面板',
    },
    'Context budget': {
        'de': 'Kontextbudget', 'es': 'Presupuesto de contexto', 'fr': 'Budget de contexte',
        'ja': 'コンテキスト予算', 'ko': '컨텍스트 예산', 'pt-BR': 'Orçamento de contexto',
        'zh-CN': '上下文预算', 'zh-TW': '上下文預算',
    },
    'Context budget opened': {
        'de': 'Kontextbudget-Panel geöffnet', 'es': 'Panel de presupuesto de contexto abierto',
        'fr': 'Panneau de budget de contexte ouvert',
        'ja': 'コンテキスト予算パネルを開きました', 'ko': '컨텍스트 예산 패널이 열렸습니다',
        'pt-BR': 'Painel de orçamento de contexto aberto',
        'zh-CN': '已打开上下文预算面板', 'zh-TW': '已開啟上下文預算面板',
    },
    'Context window nearly full': {
        'de': 'Kontextfenster fast voll', 'es': 'La ventana de contexto está casi llena',
        'fr': 'Fenêtre de contexte presque pleine',
        'ja': 'コンテキストウィンドウがほぼ満杯です', 'ko': '컨텍스트 창이 거의 찼습니다',
        'pt-BR': 'Janela de contexto quase cheia',
        'zh-CN': '上下文窗口即将用满', 'zh-TW': '上下文視窗即將用滿',
    },
    'Dismiss': {
        'de': 'Ausblenden', 'es': 'Descartar', 'fr': 'Fermer', 'ja': '閉じる',
        'ko': '닫기', 'pt-BR': 'Dispensar', 'zh-CN': '忽略', 'zh-TW': '忽略',
    },
    'estimated, never measured': {
        'de': 'geschätzt, nie gemessen', 'es': 'estimado, nunca medido',
        'fr': 'estimé, jamais mesuré', 'ja': '推定値であり実測ではありません',
        'ko': '추정치이며 실측이 아님', 'pt-BR': 'estimado, nunca medido',
        'zh-CN': '仅为估算，并非实测', 'zh-TW': '僅為估算，並非實測',
    },
    'Estimates ride the on-device M42 token counter (+/-20% p95 calibration). Nothing leaves the device.': {
        'de': 'Schätzungen basieren auf dem geräteinternen M42-Token-Zähler (±20 % p95-Kalibrierung). Nichts verlässt das Gerät.',
        'es': 'Las estimaciones usan el contador de tokens local M42 (calibración p95 ±20%). Nada sale del dispositivo.',
        'fr': "Les estimations s'appuient sur le compteur de tokens local M42 (calibration p95 ±20 %). Rien ne quitte l'appareil.",
        'ja': '推定はデバイス内 M42 トークンカウンタに基づきます（p95 誤差 ±20%）。データは端末の外に出ません。',
        'ko': '추정치는 온디바이스 M42 토큰 카운터를 사용합니다(p95 보정 ±20%). 어떤 데이터도 기기를 벗어나지 않습니다.',
        'pt-BR': 'As estimativas usam o contador de tokens local M42 (calibração p95 de ±20%). Nada sai do dispositivo.',
        'zh-CN': '估算基于设备端的 M42 token 计数器（p95 校准误差 ±20%）。任何数据都不会离开设备。',
        'zh-TW': '估算基於裝置端的 M42 token 計數器（p95 校準誤差 ±20%）。任何資料都不會離開裝置。',
    },
    'Half the assumed context window used': {
        'de': 'Halbes angenommenes Kontextfenster verbraucht',
        'es': 'La mitad de la ventana de contexto asumida en uso',
        'fr': 'La moitié de la fenêtre de contexte supposée est utilisée',
        'ja': '想定コンテキストウィンドウの半分を使用しました',
        'ko': '가정한 컨텍스트 창의 절반을 사용했습니다',
        'pt-BR': 'Metade da janela de contexto assumida em uso',
        'zh-CN': '已用假定上下文窗口的一半', 'zh-TW': '已用假定上下文視窗的一半',
    },
    'Long thread — the model may drop earlier details': {
        'de': 'Langes Gespräch — das Modell könnte frühere Details verlieren',
        'es': 'Hilo largo — el modelo puede perder detalles anteriores',
        'fr': 'Fil long — le modèle peut perdre les détails antérieurs',
        'ja': 'スレッドが長いです — モデルは前の詳細を落とす可能性があります',
        'ko': '긴 대화 — 모델이 이전 세부 정보를 놓칠 수 있습니다',
        'pt-BR': 'Tópico longo — o modelo pode perder detalhes anteriores',
        'zh-CN': '会话较长 — 模型可能丢失较早的细节',
        'zh-TW': '會話較長 — 模型可能遺失較早的細節',
    },
    'New thread with carry-over': {
        'de': 'Neues Gespräch mit Übernahme', 'es': 'Nuevo hilo con continuación',
        'fr': 'Nouveau fil avec reprise', 'ja': '引き継ぎ付きの新規スレッド',
        'ko': '인계와 함께 새 대화 시작', 'pt-BR': 'Novo tópico com continuação',
        'zh-CN': '带衔接内容的新会话', 'zh-TW': '帶銜接內容的新會話',
    },
    'No composer found — nothing is attached.': {
        'de': 'Kein Eingabefeld gefunden — nichts angehängt.',
        'es': 'No se encontró el compositor — no hay nada adjunto.',
        'fr': 'Aucun composer trouvé — rien nest joint.',
        'ja': 'コンポーザーが見つかりません — 何も添付されていません。',
        'ko': '컴포저를 찾을 수 없습니다 — 첨부된 것이 없습니다.',
        'pt-BR': 'Composer não encontrado — nada anexado.',
        'zh-CN': '未找到输入框 — 没有附件。', 'zh-TW': '找不到輸入框 — 沒有附件。',
    },
    'No conversation turns yet — the meter fills as the thread grows.': {
        'de': 'Noch keine Gesprächsrunden — die Anzeige füllt sich mit dem Gespräch.',
        'es': 'Aún no hay turnos — el medidor se llena a medida que crece el hilo.',
        'fr': 'Pas encore de tours — le compteur se remplit à mesure que le fil grandit.',
        'ja': 'まだターンがありません — スレッドが伸びると計器が埋まります。',
        'ko': '아직 턴이 없습니다 — 대화가 길어지면 계량기가 채워집니다.',
        'pt-BR': 'Ainda sem turnos — o medidor enche conforme o tópico cresce.',
        'zh-CN': '还没有会话轮次 — 计量器会随会话增长而填充。',
        'zh-TW': '還沒有會話輪次 — 計量器會隨會話增長而填充。',
    },
    'Nothing to summarize yet — the thread is empty.': {
        'de': 'Noch nichts zusammenzufassen — das Gespräch ist leer.',
        'es': 'Nada que resumir todavía — el hilo está vacío.',
        'fr': "Rien à résumer pour l'instant — le fil est vide.",
        'ja': 'まだ要約するものがありません — スレッドは空です。',
        'ko': '아직 요약할 것이 없습니다 — 대화가 비어 있습니다.',
        'pt-BR': 'Nada para resumir ainda — o tópico está vazio.',
        'zh-CN': '还没有可总结的内容 — 会话为空。',
        'zh-TW': '還沒有可摘要的內容 — 會話為空。',
    },
    'Open the attachment manager to remove large attachments.': {
        'de': 'Öffne den Anhang-Manager, um große Anhänge zu entfernen.',
        'es': 'Abre el gestor de adjuntos para quitar los adjuntos grandes.',
        'fr': 'Ouvrez le gestionnaire de pièces jointes pour retirer les plus grosses.',
        'ja': '添付マネージャーを開いて大きな添付を取り除いてください。',
        'ko': '첨부 관리자를 열어 큰 첨부 파일을 제거하세요.',
        'pt-BR': 'Abra o gerenciador de anexos para remover os grandes.',
        'zh-CN': '请打开附件管理器以移除大附件。',
        'zh-TW': '請開啟附件管理員以移除大附件。',
    },
    'Per-turn cost': {
        'de': 'Kosten pro Runde', 'es': 'Coste por turno', 'fr': 'Coût par tour',
        'ja': 'ターンごとのコスト', 'ko': '턴별 비용', 'pt-BR': 'Custo por turno',
        'zh-CN': '每轮成本', 'zh-TW': '每輪成本',
    },
    'range {0}–{1}': {
        'de': 'Bereich {0}–{1}', 'es': 'rango {0}–{1}', 'fr': 'plage {0}–{1}',
        'ja': '範囲 {0}–{1}', 'ko': '범위 {0}–{1}', 'pt-BR': 'faixa {0}–{1}',
        'zh-CN': '范围 {0}–{1}', 'zh-TW': '範圍 {0}–{1}',
    },
    'range {0}–{1} tokens (assumed window)': {
        'de': 'Bereich {0}–{1} Token (angenommenes Fenster)',
        'es': 'rango {0}–{1} tokens (ventana asumida)',
        'fr': 'plage {0}–{1} tokens (fenêtre supposée)',
        'ja': '範囲 {0}–{1} トークン（想定ウィンドウ）',
        'ko': '범위 {0}–{1} 토큰(가정한 창)',
        'pt-BR': 'faixa {0}–{1} tokens (janela assumida)',
        'zh-CN': '范围 {0}–{1} 个 token（假定窗口）',
        'zh-TW': '範圍 {0}–{1} 個 token（假定視窗）',
    },
    'Remove large attachments': {
        'de': 'Große Anhänge entfernen', 'es': 'Quitar adjuntos grandes',
        'fr': 'Retirer les pièces jointes volumineuses', 'ja': '大きな添付を取り除く',
        'ko': '큰 첨부 파일 제거', 'pt-BR': 'Remover anexos grandes',
        'zh-CN': '移除大附件', 'zh-TW': '移除大附件',
    },
    'Summarize': {
        'de': 'Zusammenfassen', 'es': 'Resumir', 'fr': 'Résumer', 'ja': '要約',
        'ko': '요약', 'pt-BR': 'Resumir', 'zh-CN': '总结', 'zh-TW': '摘要',
    },
    'Turn {0}: ~ {1} tokens': {
        'de': 'Runde {0}: ≈ {1} Token', 'es': 'Turno {0}: ≈ {1} tokens',
        'fr': 'Tour {0} : ≈ {1} tokens', 'ja': 'ターン {0}: ≈ {1} トークン',
        'ko': '턴 {0}: ≈ {1} 토큰', 'pt-BR': 'Turno {0}: ≈ {1} tokens',
        'zh-CN': '第 {0} 轮：≈ {1} 个 token', 'zh-TW': '第 {0} 輪：≈ {1} 個 token',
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
