#!/usr/bin/env python3
"""Fill the M110 strings into all non-en locale catalogs.

Covers the msgids the M110 auto-label work added to the thread library
panel: the Auto-label action, its completion/refusal notifications, the
early-stop notice, and the per-task progress detail line. Parses .po
entries as blank-line-separated blocks and replaces empty msgstr blocks
for known msgids.

Exits 1 unless every locale got translations for the full table
(5 entries x 8 locales = 40 fills).
"""
import sys
import re
from pathlib import Path

LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

T = {
'"Auto-label"': {
 'de': 'Auto-Beschriftung',
 'es': 'Etiquetado automático',
 'fr': 'Étiquetage auto',
 'ja': '自動ラベル',
 'ko': '자동 레이블',
 'pt-BR': 'Rotular automaticamente',
 'zh-CN': '自动标注',
 'zh-TW': '自動標註'},
'"Auto-labels generated"': {
 'de': 'Auto-Beschriftungen erstellt',
 'es': 'Etiquetas automáticas generadas',
 'fr': 'Étiquettes auto générées',
 'ja': '自動ラベルを生成しました',
 'ko': '자동 레이블이 생성되었습니다',
 'pt-BR': 'Rótulos automáticos gerados',
 'zh-CN': '自动标注已生成',
 'zh-TW': '自動標註已產生'},
'"Auto-label failed"': {
 'de': 'Auto-Beschriftung fehlgeschlagen',
 'es': 'Error al etiquetar automáticamente',
 'fr': 'Échec de l\'étiquetage auto',
 'ja': '自動ラベルに失敗しました',
 'ko': '자동 레이블 실패',
 'pt-BR': 'Falha ao rotular automaticamente',
 'zh-CN': '自动标注失败',
 'zh-TW': '自動標註失敗'},
'"Auto-label queue stopped early — run it again to continue."': {
 'de': 'Die Auto-Beschriftungswarteschlange wurde vorzeitig gestoppt — zum Fortfahren erneut ausführen.',
 'es': 'La cola de etiquetado automático se detuvo antes de tiempo: ejecútala de nuevo para continuar.',
 'fr': 'La file d\'étiquetage auto s\'est arrêtée tôt — relancez-la pour continuer.',
 'ja': '自動ラベルのキューが途中で停止しました。続けるにはもう一度実行してください。',
 'ko': '자동 레이블 대기열이 일찍 중단되었습니다. 계속하려면 다시 실행하세요.',
 'pt-BR': 'A fila de rotulagem automática parou cedo — execute novamente para continuar.',
 'zh-CN': '自动标注队列提前停止——再次运行以继续。',
 'zh-TW': '自動標註佇列提前停止——再次執行以繼續。'},
'"{0} titles · {1} summaries · {2} tag sets"': {
 'de': '{0} Titel · {1} Zusammenfassungen · {2} Tag-Sets',
 'es': '{0} títulos · {1} resúmenes · {2} conjuntos de etiquetas',
 'fr': '{0} titres · {1} résumés · {2} jeux d\'étiquettes',
 'ja': 'タイトル {0} 件 · 要約 {1} 件 · タグ {2} 組',
 'ko': '제목 {0}개 · 요약 {1}개 · 태그 {2}세트',
 'pt-BR': '{0} títulos · {1} resumos · {2} conjuntos de tags',
 'zh-CN': '{0} 个标题 · {1} 个摘要 · {2} 组标签',
 'zh-TW': '{0} 個標題 · {1} 個摘要 · {2} 組標籤'},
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
