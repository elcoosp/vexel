#!/usr/bin/env python3
"""Fill the M109 strings into all non-en locale catalogs.

Covers the msgids the M109 library-search work added: the has-code filter
chip and the jump-to-source action in the thread library panel. Parses
.po entries as blank-line-separated blocks and replaces empty msgstr
blocks for known msgids.

Exits 1 unless every locale got translations for the full table (2
entries x 8 locales = 16 fills).
"""
import sys
import re
from pathlib import Path

LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

T = {
'"Code only"': {
 'de': 'Nur Code', 'es': 'Solo código', 'fr': 'Code uniquement',
 'ja': 'コードのみ', 'ko': '코드만', 'pt-BR': 'Somente código',
 'zh-CN': '仅代码', 'zh-TW': '僅程式碼'},
'"Open source page"': {
 'de': 'Quellseite öffnen', 'es': 'Abrir página de origen', 'fr': 'Ouvrir la page source',
 'ja': 'ソースページを開く', 'ko': '원본 페이지 열기', 'pt-BR': 'Abrir página de origem',
 'zh-CN': '打开来源页面', 'zh-TW': '開啟來源頁面'},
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
        lines = block.splitlines()
        start = next(j for j, line in enumerate(lines) if line.startswith('msgstr'))
        end = start + 1
        while end < len(lines) and lines[end].startswith('"'):
            end += 1
        lines[start:end] = ['msgstr "' + value.replace('\\', '\\\\').replace('"', '\\"') + '"']
        blocks[i] = '\n'.join(lines)
        filled += 1
    path.write_text('\n\n'.join(blocks))
    return filled


def main() -> int:
    failed = False
    for locale in LOCALES:
        po = BASE / locale / 'messages.po'
        n = fill(po, T)
        print(f'{locale}: filled {n}/{len(T)}')
        if n != len(T):
            print(f'FAIL: {locale} missing fills', file=sys.stderr)
            failed = True
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
