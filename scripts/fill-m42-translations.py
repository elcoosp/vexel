#!/usr/bin/env python3
"""Fill the M42 settings-label translations in the Lingui .po catalogs.

Two new user-facing strings landed with M42 (milestones/M42.md):
  - "Budget warn threshold (%)"  (options page label for context.warnPercent)
  - "Token calibration (%)"      (options page label for context.calibrationPercent)

Every locale catalog must stay complete (pnpm i18n:check); this script writes
the translations for the 8 non-English locales in place.
"""

import pathlib

LOCALES = pathlib.Path("packages/extension/src/locales")

TRANSLATIONS = {
    "Budget warn threshold (%)": {
        "de": "Budget-Warnschwelle (%)",
        "es": "Umbral de aviso del presupuesto (%)",
        "fr": "Seuil d'alerte du budget (%)",
        "ja": "予算警告しきい値（%）",
        "ko": "예산 경고 임계값(%)",
        "pt-BR": "Limite de aviso do orçamento (%)",
        "zh-CN": "预算警告阈值（%）",
        "zh-TW": "預算警告閾值（%）",
    },
    "Token calibration (%)": {
        "de": "Token-Kalibrierung (%)",
        "es": "Calibración de tokens (%)",
        "fr": "Calibration des tokens (%)",
        "ja": "トークン較正（%）",
        "ko": "토큰 보정(%)",
        "pt-BR": "Calibração de tokens (%)",
        "zh-CN": "令牌校准（%）",
        "zh-TW": "權杖校準（%）",
    },
}

for locale_dir in sorted(LOCALES.iterdir()):
    po = locale_dir / "messages.po"
    if not po.exists():
        continue
    text = po.read_text(encoding="utf-8")
    for msgid, by_locale in TRANSLATIONS.items():
        translation = by_locale.get(locale_dir.name)
        if translation is None:
            continue
        entry = 'msgid "' + msgid + '"\nmsgstr ""'
        replacement = 'msgid "' + msgid + '"\nmsgstr "' + translation + '"'
        if entry in text:
            text = text.replace(entry, replacement, 1)
    po.write_text(text, encoding="utf-8")
    print("updated", po)
