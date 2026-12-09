#!/usr/bin/env python3
"""Fill the M114/M115 translations (prompt lint + PII redaction) into the
9 catalogs, following the fill-m1xx-translations.py pattern. Idempotent:
only the listed msgids are touched."""
import re
from pathlib import Path

LOCALES_DIR = Path('/home/z/my-project/vexel/packages/extension/src/locales')

# msgid → {locale → translation}; en fills the identity.
T = {
    "A credential-shaped value is about to leave the machine.": {
        "de": "Ein wertähnliches Zugangsdatum verlässt gleich das Gerät.",
        "es": "Un valor con forma de credencial está a punto de salir de la máquina.",
        "fr": "Une valeur ressemblant à un identifiant est sur le point de quitter la machine.",
        "ja": "資格情報の形式を持つ値が端末から送信されようとしています。",
        "ko": "자격 증명 형태의 값이 곧 이 기기를 떠납니다.",
        "pt-BR": "Um valor com formato de credencial está prestes a sair da máquina.",
        "zh-CN": "一个疑似凭据的值即将离开本机。",
        "zh-TW": "一個疑似憑證的值即將離開本機。",
    },
    "Add structure": {
        "de": "Struktur ergänzen",
        "es": "Añadir estructura",
        "fr": "Ajouter la structure",
        "ja": "構成を追加",
        "ko": "구조 추가",
        "pt-BR": "Adicionar estrutura",
        "zh-CN": "补充结构",
        "zh-TW": "補充結構",
    },
    "Close prompt lint": {
        "de": "Prompt-Prüfung schließen",
        "es": "Cerrar la revisión del prompt",
        "fr": "Fermer l'analyse du prompt",
        "ja": "プロンプト検査を閉じる",
        "ko": "프롬프트 검사 닫기",
        "pt-BR": "Fechar a verificação do prompt",
        "zh-CN": "关闭提示词检查",
        "zh-TW": "關閉提示詞檢查",
    },
    "Fix applied": {
        "de": "Fix angewendet",
        "es": "Corrección aplicada",
        "fr": "Correction appliquée",
        "ja": "修正を適用しました",
        "ko": "수정을 적용했습니다",
        "pt-BR": "Correção aplicada",
        "zh-CN": "已应用修复",
        "zh-TW": "已套用修正",
    },
    "Fix undone": {
        "de": "Fix zurückgenommen",
        "es": "Corrección deshecha",
        "fr": "Correction annulée",
        "ja": "修正を元に戻しました",
        "ko": "수정을 되돌렸습니다",
        "pt-BR": "Correção desfeita",
        "zh-CN": "已撤销修复",
        "zh-TW": "已復原修正",
    },
    "Missing context": {
        "de": "Fehlender Kontext",
        "es": "Falta contexto",
        "fr": "Contexte manquant",
        "ja": "文脈の欠落",
        "ko": "컨텍스트 누락",
        "pt-BR": "Contexto ausente",
        "zh-CN": "缺少上下文",
        "zh-TW": "缺少上下文",
    },
    "No fix available for this finding.": {
        "de": "Für diesen Befund ist kein Fix verfügbar.",
        "es": "No hay corrección disponible para este hallazgo.",
        "fr": "Aucune correction disponible pour ce constat.",
        "ja": "この指摘に利用できる修正はありません。",
        "ko": "이 항목에 사용할 수 있는 수정이 없습니다.",
        "pt-BR": "Nenhuma correção disponível para esta ocorrência.",
        "zh-CN": "该发现没有可用的修复。",
        "zh-TW": "該發現沒有可用的修正。",
    },
    "Oversized": {
        "de": "Zu groß",
        "es": "Demasiado grande",
        "fr": "Trop volumineux",
        "ja": "サイズ超過",
        "ko": "크기 초과",
        "pt-BR": "Grande demais",
        "zh-CN": "内容过大",
        "zh-TW": "內容過大",
    },
    "Personal data": {
        "de": "Personendaten",
        "es": "Datos personales",
        "fr": "Données personnelles",
        "ja": "個人データ",
        "ko": "개인 데이터",
        "pt-BR": "Dados pessoais",
        "zh-CN": "个人数据",
        "zh-TW": "個人資料",
    },
    "Personal data detected — redact or review before sending.": {
        "de": "Personendaten erkannt — vor dem Senden schwärzen oder prüfen.",
        "es": "Se detectaron datos personales: censúrelos o revíselos antes de enviar.",
        "fr": "Données personnelles détectées — censurez ou vérifiez avant d'envoyer.",
        "ja": "個人データが検出されました。送信前にマスクするか確認してください。",
        "ko": "개인 데이터가 감지되었습니다. 보내기 전에 가리키거나 검토하세요.",
        "pt-BR": "Dados pessoais detectados — oculte ou revise antes de enviar.",
        "zh-CN": "检测到个人数据——发送前请先遮盖或检查。",
        "zh-TW": "偵測到個人資料——傳送前請先遮蓋或檢查。",
    },
    "Prompt lint": {
        "de": "Prompt-Prüfung",
        "es": "Revisión del prompt",
        "fr": "Analyse du prompt",
        "ja": "プロンプト検査",
        "ko": "프롬프트 검사",
        "pt-BR": "Verificação do prompt",
        "zh-CN": "提示词检查",
        "zh-TW": "提示詞檢查",
    },
    "Prompt lint — send prevented": {
        "de": "Prompt-Prüfung — Senden verhindert",
        "es": "Revisión del prompt: envío impedido",
        "fr": "Analyse du prompt — envoi bloqué",
        "ja": "プロンプト検査 — 送信を阻止しました",
        "ko": "프롬프트 검사 — 전송이 차단되었습니다",
        "pt-BR": "Verificação do prompt — envio impedido",
        "zh-CN": "提示词检查——已阻止发送",
        "zh-TW": "提示詞檢查——已阻止傳送",
    },
    "Prompt lint clean": {
        "de": "Prompt-Prüfung sauber",
        "es": "Revisión del prompt limpia",
        "fr": "Analyse du prompt : rien à signaler",
        "ja": "プロンプト検査は問題なし",
        "ko": "프롬프트 검사 이상 없음",
        "pt-BR": "Verificação do prompt sem problemas",
        "zh-CN": "提示词检查通过",
        "zh-TW": "提示詞檢查通過",
    },
    "Prompt lint clean — draft updated.": {
        "de": "Prompt-Prüfung sauber — Entwurf aktualisiert.",
        "es": "Revisión del prompt limpia: borrador actualizado.",
        "fr": "Analyse du prompt : rien à signaler — brouillon mis à jour.",
        "ja": "プロンプト検査は問題なし。下書きを更新しました。",
        "ko": "프롬프트 검사 이상 없음 — 초안을 업데이트했습니다.",
        "pt-BR": "Verificação do prompt sem problemas — rascunho atualizado.",
        "zh-CN": "提示词检查通过——草稿已更新。",
        "zh-TW": "提示詞檢查通過——草稿已更新。",
    },
    "Prompt lint: ": {
        "de": "Prompt-Prüfung: ",
        "es": "Revisión del prompt: ",
        "fr": "Analyse du prompt : ",
        "ja": "プロンプト検査: ",
        "ko": "프롬프트 검사: ",
        "pt-BR": "Verificação do prompt: ",
        "zh-CN": "提示词检查：",
        "zh-TW": "提示詞檢查：",
    },
    "Redact personal data": {
        "de": "Personendaten schwärzen",
        "es": "Censurar datos personales",
        "fr": "Censurer les données personnelles",
        "ja": "個人データをマスク",
        "ko": "개인 데이터 가리기",
        "pt-BR": "Ocultar dados pessoais",
        "zh-CN": "遮盖个人数据",
        "zh-TW": "遮蓋個人資料",
    },
    "Redact secrets": {
        "de": "Geheimnisse schwärzen",
        "es": "Censurar secretos",
        "fr": "Censurer les secrets",
        "ja": "シークレットをマスク",
        "ko": "시크릿 가리기",
        "pt-BR": "Ocultar segredos",
        "zh-CN": "遮盖密钥",
        "zh-TW": "遮蓋密鑰",
    },
    "Redact this finding": {
        "de": "Diesen Befund schwärzen",
        "es": "Censurar este hallazgo",
        "fr": "Censurer ce constat",
        "ja": "この指摘をマスク",
        "ko": "이 항목 가리기",
        "pt-BR": "Ocultar esta ocorrência",
        "zh-CN": "遮盖此项",
        "zh-TW": "遮蓋此項",
    },
    "Review": {
        "de": "Prüfen",
        "es": "Revisar",
        "fr": "Consulter",
        "ja": "確認",
        "ko": "검토",
        "pt-BR": "Revisar",
        "zh-CN": "查看",
        "zh-TW": "檢視",
    },
    "Secrets": {
        "de": "Geheimnisse",
        "es": "Secretos",
        "fr": "Secrets",
        "ja": "シークレット",
        "ko": "시크릿",
        "pt-BR": "Segredos",
        "zh-CN": "密钥",
        "zh-TW": "密鑰",
    },
    "Send allowed for this draft": {
        "de": "Senden für diesen Entwurf erlaubt",
        "es": "Envío permitido para este borrador",
        "fr": "Envoi autorisé pour ce brouillon",
        "ja": "この下書きの送信を許可しました",
        "ko": "이 초안의 전송이 허용되었습니다",
        "pt-BR": "Envio permitido para este rascunho",
        "zh-CN": "已允许发送此草稿",
        "zh-TW": "已允許傳送此草稿",
    },
    "Send anyway": {
        "de": "Trotzdem senden",
        "es": "Enviar de todos modos",
        "fr": "Envoyer quand même",
        "ja": "それでも送信",
        "ko": "그래도 보내기",
        "pt-BR": "Enviar mesmo assim",
        "zh-CN": "仍要发送",
        "zh-TW": "仍要傳送",
    },
    "The draft is missing structure — goal, constraints or expected output.": {
        "de": "Dem Entwurf fehlt Struktur — Ziel, Randbedingungen oder erwartete Ausgabe.",
        "es": "Al borrador le falta estructura: objetivo, restricciones o salida esperada.",
        "fr": "Le brouillon manque de structure — objectif, contraintes ou sortie attendue.",
        "ja": "下書きに構成が欠けています。目標・制約・期待する出力を追加してください。",
        "ko": "초안에 구조가 없습니다. 목표, 제약 조건 또는 기대 출력을 추가하세요.",
        "pt-BR": "O rascunho está sem estrutura — objetivo, restrições ou saída esperada.",
        "zh-CN": "草稿缺少结构——目标、约束或期望输出。",
        "zh-TW": "草稿缺少結構——目標、約束或期望輸出。",
    },
    "This content is over the size cap — attach it as a file instead.": {
        "de": "Dieser Inhalt ist über der Größen Grenze — stattdessen als Datei anhängen.",
        "es": "Este contenido supera el límite de tamaño: adjúntelo como archivo.",
        "fr": "Ce contenu dépasse la limite de taille — joignez-le plutôt comme fichier.",
        "ja": "この内容はサイズ上限を超えています。ファイルとして添付してください。",
        "ko": "이 콘텐츠는 크기 상한을 초과했습니다. 파일로 첨부하세요.",
        "pt-BR": "Este conteúdo passa do limite de tamanho — anexe como arquivo.",
        "zh-CN": "该内容超过大小上限——请改为以文件附件发送。",
        "zh-TW": "該內容超過大小上限——請改為以檔案附件傳送。",
    },
    "Undo fix": {
        "de": "Fix rückgängig",
        "es": "Deshacer corrección",
        "fr": "Annuler la correction",
        "ja": "修正を元に戻す",
        "ko": "수정 되돌리기",
        "pt-BR": "Desfazer correção",
        "zh-CN": "撤销修复",
        "zh-TW": "復原修正",
    },
}

ORDER = ['en', 'de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']


def fill(locale: str) -> int:
    path = LOCALES_DIR / locale / 'messages.po'
    text = path.read_text(encoding='utf-8')
    count = 0
    # Split into entries; replace the msgstr line for exact msgid matches.
    out = []
    current_msgid = None
    replaced = False
    for line in text.splitlines():
        m = re.match(r'^msgid "((?:[^"\\]|\\.)*)"$', line)
        if m:
            current_msgid = m.group(1).replace('\\"', '"').replace('\\n', '\n')
            replaced = False
        mstr = re.match(r'^msgstr "((?:[^"\\]|\\.)*)"$', line)
        if mstr and current_msgid and not replaced:
            tr = T.get(current_msgid)
            if tr is not None and locale in tr:
                value = tr[locale] if locale != 'en' else current_msgid
                esc = value.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n')
                out.append('msgstr "' + esc + '"')
                count += 1
                replaced = True
                continue
        out.append(line)
    path.write_text('\n'.join(out) + '\n', encoding='utf-8')
    return count


total = 0
for locale in ORDER:
    n = fill(locale)
    total += n
    print(locale, n)
print('total filled:', total)
