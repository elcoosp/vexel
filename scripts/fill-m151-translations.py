#!/usr/bin/env python3
"""Fill the M151 strings into all non-en locale catalogs.

Covers the two msgids the M151 Doctor check added to the surface
(findingTitle in packages/extension/src/doctor/surface.ts): the
platform.compat ok title ("Platform capabilities complete") and its warn
title ("Platform limits detected"). Parses .po entries as blank-line-
separated blocks (robust to multi-line msgids) and replaces empty msgstr
blocks for known msgids, preserving punctuation verbatim.

Exits 1 unless every locale got translations for the full table (2
entries x 23 locales = 46 fills, matching the `lingui check missing`
delta this milestone introduced).
"""
import sys
from pathlib import Path

LOCALES = [
    'ar', 'cs', 'de', 'es', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko', 'nl',
    'pl', 'pt-BR', 'pt-PT', 'ru', 'sv', 'th', 'tr', 'uk', 'vi', 'zh-CN', 'zh-TW',
]
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

# The 2 msgids the M151 surfaces added, translated per locale.
T = {
'"Platform capabilities complete"': {
 'ar': 'إمكانيات المنصة مكتملة', 'cs': 'Možnosti platformy jsou kompletní',
 'de': 'Plattformfunktionen vollständig', 'es': 'Capacidades de la plataforma completas',
 'fr': 'Fonctionnalités de la plateforme complètes', 'he': 'יכולות הפלטפורמה מלאות',
 'hi': 'प्लेटफ़ॉर्म क्षमताएँ पूर्ण', 'id': 'Kemampuan platform lengkap',
 'it': 'Funzionalità della piattaforma complete', 'ja': 'プラットフォーム機能は完全です',
 'ko': '플랫폼 기능이 모두 갖춰졌습니다', 'nl': 'Platformmogelijkheden volledig',
 'pl': 'Możliwości platformy kompletne', 'pt-BR': 'Recursos da plataforma completos',
 'pt-PT': 'Capacidades da plataforma completas', 'ru': 'Возможности платформы полны',
 'sv': 'Plattformfunktionerna är kompletta', 'th': 'ความสามารถของแพลตฟอร์มครบถ้วน',
 'tr': 'Platform yetenekleri eksiksiz', 'uk': 'Можливості платформи повні',
 'vi': 'Năng lực nền tảng đầy đủ', 'zh-CN': '平台能力完整',
 'zh-TW': '平台能力完整'},
'"Platform limits detected"': {
 'ar': 'قيود المنصة مرصودة', 'cs': 'Zjištěna omezení platformy',
 'de': 'Plattform-Einschränkungen erkannt', 'es': 'Límites de la plataforma detectados',
 'fr': 'Limites de la plateforme détectées', 'he': 'זוהו מגבלות פלטפורמה',
 'hi': 'प्लेटफ़ॉर्म सीमाएँ पाई गईं', 'id': 'Batasan platform terdeteksi',
 'it': 'Limiti della piattaforma rilevati', 'ja': 'プラットフォームの制限を検出しました',
 'ko': '플랫폼 제한이 감지되었습니다', 'nl': 'Platformbeperkingen gedetecteerd',
 'pl': 'Wykryto ograniczenia platformy', 'pt-BR': 'Limites da plataforma detectados',
 'pt-PT': 'Limites da plataforma detetados', 'ru': 'Обнаружены ограничения платформы',
 'sv': 'Plattformbegränsningar upptäckta', 'th': 'ตรวจพบข้อจำกัดของแพลตฟอร์ม',
 'tr': 'Platform sınırlamaları algılandı', 'uk': 'Виявлено обмеження платформи',
 'vi': 'Phát hiện giới hạn nền tảng', 'zh-CN': '检测到平台限制',
 'zh-TW': '偵測到平台限制'},
}


def fill_catalog(po_path: Path, table: dict) -> int:
    """Replace empty msgstr blocks for known msgids; return the fill count."""
    text = po_path.read_text(encoding='utf-8')
    blocks = text.split('\n\n')
    fills = 0
    for bi, block in enumerate(blocks):
        lines = block.split('\n')
        msgid = None
        for line in lines:
            if line.startswith('msgid '):
                msgid = line[len('msgid '):].strip()
                break
        if msgid is None or msgid not in table:
            continue
        locale = po_path.parent.name
        translated = table[msgid][locale]
        quoted = 'msgstr "' + translated + '"'
        for li, line in enumerate(lines):
            if line.startswith('msgstr'):
                # Fill EMPTY translations (or repair an unquoted write) —
                # never overwrite a real human translation.
                empty = line == 'msgstr ""' or (
                    line == 'msgstr ' + translated  # unquoted repair path
                )
                if empty:
                    lines[li] = quoted
                    fills += 1
                break
        blocks[bi] = '\n'.join(lines)
    po_path.write_text('\n\n'.join(blocks), encoding='utf-8')
    return fills


def main() -> int:
    total = 0
    for locale in LOCALES:
        po = BASE / locale / 'messages.po'
        if not po.exists():
            print('FAIL missing catalog: ' + str(po))
            return 1
        total += fill_catalog(po, T)
    expected = len(LOCALES) * len(T)
    if total != expected:
        print(f'FAIL filled {total} of {expected} expected translations')
        return 1
    print(f'OK filled {total}/{expected} translations across {len(LOCALES)} locales')
    return 0


if __name__ == '__main__':
    sys.exit(main())
