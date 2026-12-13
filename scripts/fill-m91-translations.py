#!/usr/bin/env python3
"""M91 — fill the new skill-suggest chip strings in every locale catalog
(the M89 fill-script pattern). en fills from the msgid itself; the other
locales get real translations, keeping catalogs complete (the M63
discipline: zero missing translations)."""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / 'packages' / 'extension' / 'src' / 'locales'

# msgid → {locale: translation} — en is filled from the msgid.
T = {
    'Skill suggestion': {
        'ar': 'اقتراح مهارة', 'cs': 'Návrh dovednosti', 'de': 'Skill-Vorschlag',
        'es': 'Sugerencia de habilidad', 'fr': 'Suggestion de compétence',
        'he': 'הצעת מיומנות', 'hi': 'कौशल सुझाव', 'id': 'Saran keahlian',
        'it': 'Suggerimento di competenza', 'ja': 'スキルの提案', 'ko': '스킬 제안',
        'nl': 'Skill-suggestie', 'pl': 'Sugestia umiejętności',
        'pt-BR': 'Sugestão de habilidade', 'pt-PT': 'Sugestão de competência',
        'ru': 'Предложение навыка', 'sv': 'Färdighetsförslag',
        'th': 'ข้อเสนอทักษะ', 'tr': 'Beceri önerisi', 'uk': 'Пропозиція навички',
        'vi': 'Gợi ý kỹ năng', 'zh-CN': '技能建议', 'zh-TW': '技能建議',
    },
    'Suggested because {0}': {
        'ar': 'مُقترَح لأن {0}', 'cs': 'Navrženo, protože {0}', 'de': 'Vorgeschlagen wegen {0}',
        'es': 'Sugerido porque {0}', 'fr': 'Suggéré parce que {0}',
        'he': 'הוצע כי {0}', 'hi': 'सुझाव का कारण {0}', 'id': 'Disarankan karena {0}',
        'it': 'Suggerito perché {0}', 'ja': '提案の理由: {0}', 'ko': '제안 이유: {0}',
        'nl': 'Voorgesteld omdat {0}', 'pl': 'Zasugerowano, ponieważ {0}',
        'pt-BR': 'Sugerido porque {0}', 'pt-PT': 'Sugerido porque {0}',
        'ru': 'Предложено, потому что {0}', 'sv': 'Föreslaget eftersom {0}',
        'th': 'แนะนำเพราะ {0}', 'tr': 'Şunun için önerildi: {0}',
        'uk': 'Запропоновано, оскільки {0}', 'vi': 'Gợi ý vì {0}',
        'zh-CN': '建议原因：{0}', 'zh-TW': '建議原因：{0}',
    },
    'Suggested from the session context': {
        'ar': 'مُقترَح من سياق الجلسة', 'cs': 'Navrženo z kontextu relace',
        'de': 'Aus dem Sitzungskontext vorgeschlagen',
        'es': 'Sugerido desde el contexto de la sesión',
        'fr': 'Suggéré depuis le contexte de la session',
        'he': 'הוצע מהקשר הפעלה', 'hi': 'सत्र संदर्भ से सुझाव', 'id': 'Disarankan dari konteks sesi',
        'it': 'Suggerito dal contesto della sessione', 'ja': 'セッションの文脈から提案',
        'ko': '세션 맥락에서 제안됨', 'nl': 'Voorgesteld vanuit de sessiecontext',
        'pl': 'Zasugerowano z kontekstu sesji', 'pt-BR': 'Sugerido do contexto da sessão',
        'pt-PT': 'Sugerido do contexto da sessão', 'ru': 'Предложено из контекста сессии',
        'sv': 'Föreslaget från sessionskontexten', 'th': 'แนะนำจากบริบทของเซสชัน',
        'tr': 'Oturum bağlamından önerildi', 'uk': 'Запропоновано з контексту сесії',
        'vi': 'Gợi ý từ ngữ cảnh phiên', 'zh-CN': '根据会话上下文建议',
        'zh-TW': '根據會話上下文建議',
    },
    'Auto rule': {
        'ar': 'قاعدة تلقائية', 'cs': 'Automatické pravidlo', 'de': 'Auto-Regel',
        'es': 'Regla automática', 'fr': 'Règle automatique', 'he': 'כלל אוטומטי',
        'hi': 'स्वतः नियम', 'id': 'Aturan otomatis', 'it': 'Regola automatica',
        'ja': '自動ルール', 'ko': '자동 규칙', 'nl': 'Automatische regel',
        'pl': 'Reguła automatyczna', 'pt-BR': 'Regra automática',
        'pt-PT': 'Regra automática', 'ru': 'Автоправило', 'sv': 'Automatregel',
        'th': 'กฎอัตโนมัติ', 'tr': 'Otomatik kural', 'uk': 'Автоправило',
        'vi': 'Quy tắc tự động', 'zh-CN': '自动规则', 'zh-TW': '自動規則',
    },
    'Auto rule attached {0}.': {
        'ar': 'ألحقت القاعدة التلقائية {0}.', 'cs': 'Automatické pravidlo připojilo {0}.',
        'de': 'Auto-Regel hat {0} angehängt.', 'es': 'La regla automática adjuntó {0}.',
        'fr': 'La règle automatique a attaché {0}.', 'he': 'הכלל האוטומטי צירף את {0}.',
        'hi': 'स्वतः नियम ने {0} जोड़ा.', 'id': 'Aturan otomatis melampirkan {0}.',
        'it': "La regola automatica ha allegato {0}.", 'ja': '自動ルールが {0} を適用しました。',
        'ko': '자동 규칙이 {0}을(를) 적용했습니다.', 'nl': 'Automatische regel heeft {0} toegevoegd.',
        'pl': 'Reguła automatyczna dołączyła {0}.', 'pt-BR': 'A regra automática anexou {0}.',
        'pt-PT': 'A regra automática anexou {0}.', 'ru': 'Автоправило подключило {0}.',
        'sv': 'Automatregeln bifogade {0}.', 'th': 'กฎอัตโนมัติแนบ {0} แล้ว',
        'tr': 'Otomatik kural {0} öğesini ekledi.', 'uk': 'Автоправило долучило {0}.',
        'vi': 'Quy tắc tự động đã đính kèm {0}.', 'zh-CN': '自动规则已附加 {0}。',
        'zh-TW': '自動規則已附加 {0}。',
    },
    'Insert suggested skill': {
        'ar': 'إدراج المهارة المقترحة', 'cs': 'Vložit navrženou dovednost',
        'de': 'Vorgeschlagenen Skill einfügen', 'es': 'Insertar la habilidad sugerida',
        'fr': 'Insérer la compétence suggérée', 'he': 'הוסף את המיומנות המוצעת',
        'hi': 'सुझाया गया कौशल डालें', 'id': 'Sisipkan keahlian yang disarankan',
        'it': 'Inserisci la competenza suggerita', 'ja': '提案されたスキルを挿入',
        'ko': '제안된 스킬 삽입', 'nl': 'Voorgestelde skill invoegen',
        'pl': 'Wstaw sugerowaną umiejętność', 'pt-BR': 'Inserir a habilidade sugerida',
        'pt-PT': 'Inserir a competência sugerida', 'ru': 'Вставить предложенный навык',
        'sv': 'Infoga föreslagen färdighet', 'th': 'แทรกทักษะที่แนะนำ',
        'tr': 'Önerilen beceriyi ekle', 'uk': 'Вставити запропоновану навичку',
        'vi': 'Chèn kỹ năng được gợi ý', 'zh-CN': '插入建议的技能',
        'zh-TW': '插入建議的技能',
    },
    'Mute': {
        'ar': 'كتم', 'cs': 'Skrýt', 'de': 'Stummschalten', 'es': 'Silenciar',
        'fr': 'Muet', 'he': 'השתק', 'hi': 'म्यूट करें', 'id': 'Bisukan',
        'it': 'Silenzia', 'ja': 'ミュート', 'ko': '뮤트', 'nl': 'Dempen',
        'pl': 'Wycisz', 'pt-BR': 'Silenciar', 'pt-PT': 'Silenciar', 'ru': 'Скрыть',
        'sv': 'Dölj', 'th': 'ซ่อน', 'tr': 'Gizle', 'uk': 'Приховати',
        'vi': 'Ẩn', 'zh-CN': '不再建议', 'zh-TW': '不再建議',
    },
    'Mute this suggestion': {
        'ar': 'كتم هذا الاقتراح', 'cs': 'Skrýt tento návrh', 'de': 'Diesen Vorschlag stummschalten',
        'es': 'Silenciar esta sugerencia', 'fr': 'Masquer cette suggestion',
        'he': 'השתק את ההצעה הזו', 'hi': 'इस सुझाव को म्यूट करें', 'id': 'Bisukan saran ini',
        'it': 'Silenzia questo suggerimento', 'ja': 'この提案をミュート', 'ko': '이 제안 뮤트',
        'nl': 'Deze suggestie dempen', 'pl': 'Wycisz tę sugestię',
        'pt-BR': 'Silenciar esta sugestão', 'pt-PT': 'Silenciar esta sugestão',
        'ru': 'Скрыть это предложение', 'sv': 'Dölj detta förslag',
        'th': 'ซ่อนข้อเสนอนี้', 'tr': 'Bu öneriyi gizle', 'uk': 'Приховати цю пропозицію',
        'vi': 'Ẩn gợi ý này', 'zh-CN': '不再建议此项', 'zh-TW': '不再建議此項',
    },
    'Dismiss the suggestion': {
        'ar': 'تجاهل الاقتراح', 'cs': 'Zavřít návrh', 'de': 'Vorschlag verwerfen',
        'es': 'Descartar la sugerencia', 'fr': 'Rejeter la suggestion',
        'he': 'התעלם מההצעה', 'hi': 'सुझाव खारिज करें', 'id': 'Abaikan saran',
        'it': 'Ignora il suggerimento', 'ja': '提案を閉じる', 'ko': '제안 닫기',
        'nl': 'Suggestie sluiten', 'pl': 'Odrzuć sugestię',
        'pt-BR': 'Descartar a sugestão', 'pt-PT': 'Descartar a sugestão',
        'ru': 'Закрыть предложение', 'sv': 'Stäng förslaget', 'th': 'ปิดข้อเสนอ',
        'tr': 'Öneriyi kapat', 'uk': 'Закрити пропозицію', 'vi': 'Đóng gợi ý',
        'zh-CN': '关闭建议', 'zh-TW': '關閉建議',
    },
    'Muted — the suggestion will not come back.': {
        'ar': 'تم الكتم — لن يعود هذا الاقتراح.',
        'cs': 'Skrýto — tento návrh se už nevrátí.',
        'de': 'Stummgeschaltet — dieser Vorschlag kommt nicht zurück.',
        'es': 'Silenciado — esta sugerencia no volverá.',
        'fr': 'Masqué — cette suggestion ne reviendra pas.',
        'he': 'הושתק — ההצעה לא תופיע שוב.',
        'hi': 'म्यूट किया गया — यह सुझाव दोबारा नहीं आएगा।',
        'id': 'Dibisukan — saran ini tidak akan muncul lagi.',
        'it': 'Silenziato — questo suggerimento non tornerà.',
        'ja': 'ミュートしました — この提案は再度表示されません。',
        'ko': '뮤트했습니다 — 이 제안은 다시 나타나지 않습니다.',
        'nl': 'Gedempt — deze suggestie komt niet terug.',
        'pl': 'Wyciszono — ta sugestia nie wróci.',
        'pt-BR': 'Silenciado — esta sugestão não voltará.',
        'pt-PT': 'Silenciado — esta sugestão não voltará.',
        'ru': 'Скрыто — это предложение больше не появится.',
        'sv': 'Döljt — detta förslag kommer inte tillbaka.',
        'th': 'ซ่อนแล้ว — ข้อเสนอนี้จะไม่กลับมา',
        'tr': 'Gizlendi — bu öneri bir daha gelmeyecek.',
        'uk': 'Приховано — ця пропозиція більше не з’явиться.',
        'vi': 'Đã ẩn — gợi ý này sẽ không quay lại.',
        'zh-CN': '已不再建议——此项建议不会再次出现。',
        'zh-TW': '已不再建議——此項建議不會再次出現。',
    },
    'Skill {0} inserted into the composer.': {
        'ar': 'تم إدراج المهارة {0} في المُحرِّر.',
        'cs': 'Dovednost {0} byla vložena do editoru.',
        'de': 'Skill {0} in den Composer eingefügt.',
        'es': 'Habilidad {0} insertada en el compositor.',
        'fr': 'Compétence {0} insérée dans le composer.',
        'he': 'המיומנות {0} הוספה ל-composer.',
        'hi': 'कौशल {0} कंपोज़र में डाला गया।',
        'id': 'Keahlian {0} disisipkan ke composer.',
        'it': 'Competenza {0} inserita nel composer.',
        'ja': 'スキル {0} をコンポーザーに挿入しました。',
        'ko': '스킬 {0}을(를) 컴포저에 삽입했습니다.',
        'nl': 'Skill {0} in de composer ingevoegd.',
        'pl': 'Umiejętność {0} wstawiono do kompozytora.',
        'pt-BR': 'Habilidade {0} inserida no composer.',
        'pt-PT': 'Competência {0} inserida no composer.',
        'ru': 'Навык {0} вставлен в композер.',
        'sv': 'Färdighet {0} infogad i composer-fältet.',
        'th': 'แทรกทักษะ {0} ลงในช่องเขียนแล้ว',
        'tr': '{0} becerisi besteciye eklendi.',
        'uk': 'Навичку {0} вставлено в композер.',
        'vi': 'Đã chèn kỹ năng {0} vào trình soạn thảo.',
        'zh-CN': '已将技能 {0} 插入输入框。',
        'zh-TW': '已將技能 {0} 插入輸入框。',
    },
    'The skill content could not be loaded.': {
        'ar': 'تعذر تحميل محتوى المهارة.',
        'cs': 'Obsah dovednosti se nepodařilo načíst.',
        'de': 'Der Skill-Inhalt konnte nicht geladen werden.',
        'es': 'No se pudo cargar el contenido de la habilidad.',
        'fr': 'Impossible de charger le contenu de la compétence.',
        'he': 'לא ניתן היה לטעון את תוכן המיומנות.',
        'hi': 'कौशल सामग्री लोड नहीं की जा सकी।',
        'id': 'Konten keahlian tidak dapat dimuat.',
        'it': 'Impossibile caricare il contenuto della competenza.',
        'ja': 'スキルの内容を読み込めませんでした。',
        'ko': '스킬 내용을 불러올 수 없습니다.',
        'nl': 'De skill-inhoud kon niet worden geladen.',
        'pl': 'Nie udało się wczytać treści umiejętności.',
        'pt-BR': 'Não foi possível carregar o conteúdo da habilidade.',
        'pt-PT': 'Não foi possível carregar o conteúdo da competência.',
        'ru': 'Не удалось загрузить содержимое навыка.',
        'sv': 'Kunde inte läsa in färdighetens innehåll.',
        'th': 'ไม่สามารถโหลดเนื้อหาของทักษะได้',
        'tr': 'Beceri içeriği yüklenemedi.',
        'uk': 'Не вдалося завантажити вміст навички.',
        'vi': 'Không thể tải nội dung của kỹ năng.',
        'zh-CN': '无法加载技能内容。',
        'zh-TW': '無法載入技能內容。',
    },
}


def po_escape(text: str) -> str:
    return text.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n')


def po_unescape(text: str) -> str:
    return text.replace('\\n', '\n').replace('\\"', '"').replace('\\\\', '\\')


def fill(locale_dir: Path, msgid_raw: str, translation: str) -> bool:
    po_file = locale_dir / 'messages.po'
    src = po_file.read_text(encoding='utf-8')
    msgid = po_unescape(msgid_raw)
    # Match the entry block for this exact msgid: find `msgid "<escaped>"\nmsgstr ""`
    needle = 'msgid "' + po_escape(msgid) + '"\nmsgstr ""'
    if needle not in src:
        return False
    replacement = 'msgid "' + po_escape(msgid) + '"\nmsgstr "' + po_escape(translation) + '"'
    src = src.replace(needle, replacement)
    po_file.write_text(src, encoding='utf-8')
    return True


def main() -> None:
    locales = sys.argv[1:] or sorted(
        d.name for d in ROOT.iterdir() if d.is_dir() and (d / 'messages.po').exists()
    )
    filled = 0
    missed: list[tuple[str, str]] = []
    for locale in locales:
        d = ROOT / locale
        if not (d / 'messages.po').exists():
            continue
        for msgid, table in T.items():
            translation = msgid if locale == 'en' else table.get(locale)
            if translation is None:
                continue
            if fill(d, msgid, translation):
                filled += 1
            else:
                missed.append((locale, msgid))
    print('filled', filled, 'entries')
    if missed:
        print('MISSING targets:')
        for locale, msgid in missed:
            print(' -', locale, '::', msgid)


if __name__ == '__main__':
    main()
