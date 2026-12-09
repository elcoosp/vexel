#!/usr/bin/env python3
"""Fill the M113 strings into all non-en locale catalogs.

Covers the msgids the M113 rewrite-assist work added: the card's title and
close action, the three rationale lines (missing goal / constraints /
expected output), the Accept/Reject actions, the applied/rejected
notifications, the honest empty states, and the accessibility labels.
Parses .po entries as blank-line-separated blocks and replaces empty msgstr
blocks for known msgids.

Exits 1 unless every locale got translations for the full table
(19 entries x 8 locales = 152 fills).
"""
import sys
import re
from pathlib import Path

LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

T = {
'"Accept"': {
 'de': 'Übernehmen', 'es': 'Aceptar', 'fr': 'Accepter',
 'ja': '受け入れる', 'ko': '수락', 'pt-BR': 'Aceitar',
 'zh-CN': '接受', 'zh-TW': '接受'},
'"Reject"': {
 'de': 'Verwerfen', 'es': 'Rechazar', 'fr': 'Rejecter',
 'ja': '拒否', 'ko': '거부', 'pt-BR': 'Rejeitar',
 'zh-CN': '拒绝', 'zh-TW': '拒絕'},
'"Rewrite assist"': {
 'de': 'Umschreib-Assistent', 'es': 'Asistente de reescritura', 'fr': 'Assistant de réécriture',
 'ja': 'リライトアシスト', 'ko': '재작성 도우미', 'pt-BR': 'Assistente de reescrita',
 'zh-CN': '改写助手', 'zh-TW': '改寫助理'},
'"Close rewrite assist"': {
 'de': 'Umschreib-Assistenten schließen', 'es': 'Cerrar el asistente de reescritura', 'fr': 'Fermer l\'assistant de réécriture',
 'ja': 'リライトアシストを閉じる', 'ko': '재작성 도우미 닫기', 'pt-BR': 'Fechar o assistente de reescrita',
 'zh-CN': '关闭改写助手', 'zh-TW': '關閉改寫助理'},
'"Suggested rewrite diff"': {
 'de': 'Vorgeschlagener Umschreibungs-Diff', 'es': 'Diff de la reescritura sugerida', 'fr': 'Diff de la réécriture suggérée',
 'ja': '提案されたリライトの差分', 'ko': '제안된 재작성 차이', 'pt-BR': 'Diff da reescrita sugerida',
 'zh-CN': '建议改写的差异', 'zh-TW': '建議改寫的差異'},
'"The draft has no explicit ask — state what you want done."': {
 'de': 'Der Entwurf enthält keine klare Frage — sagen Sie, was getan werden soll.',
 'es': 'El borrador no tiene una petición explícita: indique qué quiere que se haga.',
 'fr': 'Le brouillon n\'a pas de demande explicite — dites ce que vous voulez obtenir.',
 'ja': '下書きに明確な依頼がありません。何をさせたいかを書いてください。',
 'ko': '초안에 명시적인 요청이 없습니다. 원하는 작업을 적어 주세요.',
 'pt-BR': 'O rascunho não tem um pedido explícito — diga o que você quer que seja feito.',
 'zh-CN': '草稿没有明确的请求——请说明你想做什么。',
 'zh-TW': '草稿沒有明確的請求——請說明你想做什麼。'},
'"No constraints found — add the language, versions, or what must not change."': {
 'de': 'Keine Einschränkungen gefunden — ergänzen Sie Sprache, Versionen oder Unveränderliches.',
 'es': 'Sin restricciones: añade el lenguaje, las versiones o lo que no debe cambiar.',
 'fr': 'Aucune contrainte trouvée — ajoutez le langage, les versions ou ce qui ne doit pas changer.',
 'ja': '制約が見つかりません。言語、バージョン、変更してはならないことを追記してください。',
 'ko': '제약 조건이 없습니다. 언어, 버전 또는 변경하면 안 되는 것을 추가하세요.',
 'pt-BR': 'Nenhuma restrição encontrada — adicione a linguagem, as versões ou o que não deve mudar.',
 'zh-CN': '未找到约束——请补充语言、版本或不可更改的内容。',
 'zh-TW': '未找到約束——請補充語言、版本或不可更改的內容。'},
'"No expected output found — describe the shape of the answer you want."': {
 'de': 'Keine erwartete Ausgabe gefunden — beschreiben Sie die Form der Antwort.',
 'es': 'Sin salida esperada: describe la forma de la respuesta que quieres.',
 'fr': 'Aucune sortie attendue — décrivez la forme de la réponse souhaitée.',
 'ja': '期待する出力が見つかりません。欲しい回答の形を書いてください。',
 'ko': '기대하는 출력이 없습니다. 원하는 답변의 형태를 적어 주세요.',
 'pt-BR': 'Nenhuma saída esperada — descreva a forma da resposta que você quer.',
 'zh-CN': '未找到预期输出——请描述你想要的答案形式。',
 'zh-TW': '未找到預期輸出——請描述你想要的答案形式。'},
'"Rewrite applied to your draft."': {
 'de': 'Umschreibung auf Ihren Entwurf angewendet.',
 'es': 'Reescritura aplicada a tu borrador.',
 'fr': 'Réécriture appliquée à votre brouillon.',
 'ja': 'リライトを下書きに適用しました。',
 'ko': '초안에 재작성을 적용했습니다.',
 'pt-BR': 'Reescrita aplicada ao seu rascunho.',
 'zh-CN': '改写已应用到你的草稿。',
 'zh-TW': '改寫已套用到你的草稿。'},
'"Rewrite applied"': {
 'de': 'Umschreibung angewendet', 'es': 'Reescritura aplicada', 'fr': 'Réécriture appliquée',
 'ja': 'リライトを適用しました', 'ko': '재작성 적용됨', 'pt-BR': 'Reescrita aplicada',
 'zh-CN': '改写已应用', 'zh-TW': '改寫已套用'},
'"Rewrite rejected — your draft is unchanged."': {
 'de': 'Umschreibung verworfen — Ihr Entwurf ist unverändert.',
 'es': 'Reescritura rechazada: tu borrador no ha cambiado.',
 'fr': 'Réécriture rejetée — votre brouillon est inchangé.',
 'ja': 'リライトを拒否しました。下書きは変更されていません。',
 'ko': '재작성이 거부되었습니다. 초안은 변경되지 않았습니다.',
 'pt-BR': 'Reescrita rejeitada — seu rascunho permanece igual.',
 'zh-CN': '改写已拒绝——你的草稿保持不变。',
 'zh-TW': '改寫已拒絕——你的草稿保持不變。'},
'"Rewrite rejected"': {
 'de': 'Umschreibung verworfen', 'es': 'Reescritura rechazada', 'fr': 'Réécriture rejetée',
 'ja': 'リライトを拒否しました', 'ko': '재작성 거부됨', 'pt-BR': 'Reescrita rejeitada',
 'zh-CN': '改写已拒绝', 'zh-TW': '改寫已拒絕'},
'"Your composer draft is empty — write a prompt first."': {
 'de': 'Ihr Verfassen-Entwurf ist leer — schreiben Sie zuerst eine Eingabe.',
 'es': 'Tu borrador del compositor está vacío — escribe primero un prompt.',
 'fr': 'Votre brouillon est vide — écrivez d\'abord une invite.',
 'ja': '入力欄の下書きが空です。先にプロンプトを書いてください。',
 'ko': '작성란 초안이 비어 있습니다. 먼저 프롬프트를 작성하세요.',
 'pt-BR': 'Seu rascunho no compositor está vazio — escreva um prompt primeiro.',
 'zh-CN': '输入框草稿为空——请先写一条提示词。',
 'zh-TW': '輸入框草稿為空——請先寫一條提示詞。'},
'"No clarity issues found — nothing to rewrite."': {
 'de': 'Keine Klarheitsprobleme gefunden — nichts umzuschreiben.',
 'es': 'No se encontraron problemas de claridad: nada que reescribir.',
 'fr': 'Aucun problème de clarté trouvé — rien à réécrire.',
 'ja': '明確さの問題は見つかりませんでした。リライトの必要はありません。',
 'ko': '명확성 문제가 없습니다. 재작성할 것이 없습니다.',
 'pt-BR': 'Nenhum problema de clareza encontrado — nada a reescrever.',
 'zh-CN': '未发现清晰度问题——无需改写。',
 'zh-TW': '未發現清晰度問題——無需改寫。'},
'"Rewrite assist is off — enable it in settings first."': {
 'de': 'Der Umschreib-Assistent ist aus — aktivieren Sie ihn zuerst in den Einstellungen.',
 'es': 'El asistente de reescritura está desactivado: actívalo primero en los ajustes.',
 'fr': 'L\'assistant de réécriture est désactivé — activez-le d\'abord dans les réglages.',
 'ja': 'リライトアシストはオフです。先に設定で有効にしてください。',
 'ko': '재작성 도우미가 꺼져 있습니다. 먼저 설정에서 사용하세요.',
 'pt-BR': 'O assistente de reescrita está desligado — ative-o primeiro nas configurações.',
 'zh-CN': '改写助手已关闭——请先在设置中开启。',
 'zh-TW': '改寫助理已關閉——請先在設定中開啟。'},
'"Rewrite assist is unavailable"': {
 'de': 'Der Umschreib-Assistent ist nicht verfügbar', 'es': 'El asistente de reescritura no está disponible', 'fr': 'L\'assistant de réécriture est indisponible',
 'ja': 'リライトアシストを利用できません', 'ko': '재작성 도우미를 사용할 수 없습니다', 'pt-BR': 'O assistente de reescrita não está disponível',
 'zh-CN': '改写助手不可用', 'zh-TW': '改寫助理無法使用'},
'"Rewrite assist found nothing to improve"': {
 'de': 'Der Umschreib-Assistent fand nichts zu verbessern', 'es': 'El asistente no encontró nada que mejorar', 'fr': 'L\'assistant n\'a rien trouvé à améliorer',
 'ja': 'リライトアシストは改善点を見つけませんでした', 'ko': '재작성 도우미가 개선점을 찾지 못했습니다', 'pt-BR': 'O assistente não encontrou nada para melhorar',
 'zh-CN': '改写助手未发现可改进之处', 'zh-TW': '改寫助理未發現可改進之處'},
'"Rewrite assist opened with an empty draft"': {
 'de': 'Umschreib-Assistent mit leerem Entwurf geöffnet', 'es': 'Asistente de reescritura abierto con un borrador vacío', 'fr': 'Assistant de réécriture ouvert avec un brouillon vide',
 'ja': '空の下書きでリライトアシストを開きました', 'ko': '빈 초안으로 재작성 도우미를 열었습니다', 'pt-BR': 'Assistente de reescrita aberto com um rascunho vazio',
 'zh-CN': '已在空草稿上打开改写助手', 'zh-TW': '已在空草稿上開啟改寫助理'},
'"Rewrite assist suggestion ready"': {
 'de': 'Umschreibungs-Vorschlag bereit', 'es': 'Sugerencia de reescritura lista', 'fr': 'Suggestion de réécriture prête',
 'ja': 'リライトの提案の準備ができました', 'ko': '재작성 제안이 준비되었습니다', 'pt-BR': 'Sugestão de reescrita pronta',
 'zh-CN': '改写建议已就绪', 'zh-TW': '改寫建議已就緒'},
}


def unquote(block: str) -> str:
    return ''.join(re.findall(r'"([^"]*)"', block))


def fill(path: Path, table: dict) -> int:
    text = path.read_text()
    blocks = text.split('\n\n')
    filled = 0
    for i, block in enumerate(blocks):
        m = re.search(r'^msgid ((?:"[^"\n]*"\n?)+)', block, re.M)
        s = re.search(r'^msgstr ((?:"[^"\n]*"\n?)+)', block, re.M)
        if not m or not s:
            continue
        msgid = unquote(m.group(1))
        msgstr = unquote(s.group(1))
        if msgstr != '':
            continue
        key = '"' + msgid + '"'
        value = table.get(key, {}).get(path.parent.name)
        if not value:
            continue
        blocks[i] = block.replace(s.group(1), '"' + value.replace('\\', '\\\\').replace('"', '\\"') + '"', 1)
        filled += 1
    path.write_text('\n\n'.join(blocks))
    return filled


def main() -> int:
    expected = len(LOCALES) * len(T)
    total = 0
    for locale in LOCALES:
        po = BASE / locale / 'messages.po'
        if not po.exists():
            print(f'missing catalog: {po}')
            return 1
        total += fill(po, T)
    print(f'filled {total}/{expected} entries')
    return 0 if total == expected else 1


if __name__ == '__main__':
    sys.exit(main())
