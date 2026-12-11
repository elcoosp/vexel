#!/usr/bin/env python3
"""Fill the M193 strings into all non-en locale catalogs.

Covers every msgid the M193 support-tooling work added to the error
viewer: the repro-bundle action and its two status lines, the FAQ
suggestion block's title and aria label, and the Doctor chip's aria
label ("Doctor" itself is not new — the M38 options page already ships
it). Parses .po entries as blank-line-separated blocks (robust to
multi-line msgids) and replaces empty msgstr blocks for known msgids,
preserving punctuation and the em dash verbatim.

Exits 1 unless every locale got translations for the full table (6
entries x 23 locales = 138 fills, matching the `lingui check missing`
delta this milestone introduced).
"""
import sys
from pathlib import Path

LOCALES = [
    'ar', 'cs', 'de', 'es', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko', 'nl',
    'pl', 'pt-BR', 'pt-PT', 'ru', 'sv', 'th', 'tr', 'uk', 'vi', 'zh-CN', 'zh-TW',
]
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

# The 6 msgids the M193 surfaces added, translated per locale.
T = {
'"Build repro bundle"': {
 'ar': 'إنشاء حزمة repro', 'cs': 'Vytvořit repro balíček',
 'de': 'Repro-Bündel erstellen', 'es': 'Crear paquete de repro',
 'fr': 'Créer le paquet de repro', 'he': 'צור חבילת repro',
 'hi': 'रेप्रो बंडल बनाएँ', 'id': 'Buat paket repro',
 'it': 'Crea pacchetto di repro', 'ja': 'Reproバンドルを作成',
 'ko': '재현 번들 만들기', 'nl': 'Repro-bundel maken',
 'pl': 'Utwórz pakiet repro', 'pt-BR': 'Criar pacote de repro',
 'pt-PT': 'Criar o pacote de repro', 'ru': 'Создать repro-пакет',
 'sv': 'Skapa repro-paket', 'th': 'สร้างแพ็กเกจ repro',
 'tr': 'Repro paketi oluştur', 'uk': 'Створити repro-пакет',
 'vi': 'Tạo gói repro', 'zh-CN': '创建复现包',
 'zh-TW': '建立重現包'},
'"Open the Doctor page"': {
 'ar': 'افتح صفحة Doctor', 'cs': 'Otevřít stránku Doctor',
 'de': 'Die Doctor-Seite öffnen', 'es': 'Abrir la página Doctor',
 'fr': 'Ouvrir la page Doctor', 'he': 'פתח את עמוד Doctor',
 'hi': 'Doctor पृष्ठ खोलें', 'id': 'Buka halaman Doctor',
 'it': 'Apri la pagina Doctor', 'ja': 'Doctorページを開く',
 'ko': 'Doctor 페이지 열기', 'nl': 'De Doctor-pagina openen',
 'pl': 'Otwórz stronę Doctor', 'pt-BR': 'Abrir a página Doctor',
 'pt-PT': 'Abrir a página Doctor', 'ru': 'Открыть страницу Doctor',
 'sv': 'Öppna Doctor-sidan', 'th': 'เปิดหน้า Doctor',
 'tr': 'Doctor sayfasını aç', 'uk': 'Відкрити сторінку Doctor',
 'vi': 'Mở trang Doctor', 'zh-CN': '打开 Doctor 页面',
 'zh-TW': '開啟 Doctor 頁面'},
'"Repro bundle built — review the preview, then copy or download it."': {
 'ar': 'تم إنشاء حزمة repro — راجع المعاينة ثم انسخها أو نزّلها.',
 'cs': 'Repro balíček vytvořen — zkontrolujte náhled a poté zkopírujte nebo stáhněte.',
 'de': 'Repro-Bündel erstellt — Vorschau prüfen, dann kopieren oder herunterladen.',
 'es': 'Paquete de repro creado — revisa la vista previa y luego cópialo o descárgalo.',
 'fr': 'Paquet de repro créé — vérifiez l’aperçu, puis copiez-le ou téléchargez-le.',
 'he': 'חבילת repro נוצרה — סקור את התצוגה המקדימה ואז העתק או הורד.',
 'hi': 'रेप्रो बंडल बनाया गया — पूर्वावलोकन की समीक्षा करें, फिर कॉपी करें या डाउनलोड करें।',
 'id': 'Paket repro dibuat — tinjau pratinjau, lalu salin atau unduh.',
 'it': 'Pacchetto di repro creato — controlla l’anteprima, poi copialo o scaricalo.',
 'ja': 'Reproバンドルを作成しました — プレビューを確認してから、コピーまたはダウンロードしてください。',
 'ko': '재현 번들이 만들어졌습니다 — 미리보기를 확인한 뒤 복사하거나 다운로드하세요.',
 'nl': 'Repro-bundel gemaakt — controleer de preview en kopieer of download daarna.',
 'pl': 'Pakiet repro utworzony — sprawdź podgląd, a następnie skopiuj lub pobierz.',
 'pt-BR': 'Pacote de repro criado — revise a pré-visualização e depois copie ou baixe.',
 'pt-PT': 'Pacote de repro criado — reveja a pré-visualização e depois copie ou transfira.',
 'ru': 'Repro-пакет создан — проверьте предпросмотр, затем скопируйте или скачайте.',
 'sv': 'Repro-paket skapat — granska förhandsvisningen och kopiera eller hämta sedan.',
 'th': 'สร้างแพ็กเกจ repro แล้ว — ตรวจสอบตัวอย่างก่อน แล้วจึงคัดลอกหรือดาวน์โหลด',
 'tr': 'Repro paketi oluşturuldu — önizlemeyi gözden geçirin, sonra kopyalayın veya indirin.',
 'uk': 'Repro-пакет створено — перевірте попередній перегляд, потім скопіюйте або завантажте.',
 'vi': 'Đã tạo gói repro — xem lại bản xem trước, rồi sao chép hoặc tải xuống.',
 'zh-CN': '复现包已创建 — 请先检查预览，然后复制或下载。',
 'zh-TW': '重現包已建立 — 請先檢視預覽，然後複製或下載。'},
'"Suggested fixes"': {
 'ar': 'إصلاحات مقترحة', 'cs': 'Navržené opravy',
 'de': 'Vorgeschlagene Lösungen', 'es': 'Correcciones sugeridas',
 'fr': 'Correctifs suggérés', 'he': 'תיקונים מוצעים',
 'hi': 'सुझाए गए समाधान', 'id': 'Perbaikan yang disarankan',
 'it': 'Correzioni suggerite', 'ja': '修正の候補',
 'ko': '제안된 수정', 'nl': 'Voorgestelde oplossingen',
 'pl': 'Sugerowane poprawki', 'pt-BR': 'Correções sugeridas',
 'pt-PT': 'Correções sugeridas', 'ru': 'Предлагаемые исправления',
 'sv': 'Föreslagna åtgärder', 'th': 'วิธีแก้ที่แนะนำ',
 'tr': 'Önerilen düzeltmeler', 'uk': 'Запропоновані виправлення',
 'vi': 'Bản sửa lỗi gợi ý', 'zh-CN': '建议的修复',
 'zh-TW': '建議的修正'},
'"Suggested fixes from the local FAQ"': {
 'ar': 'إصلاحات مقترحة من الأسئلة الشائعة المحلية',
 'cs': 'Navržené opravy z místní FAQ',
 'de': 'Vorgeschlagene Lösungen aus der lokalen FAQ',
 'es': 'Correcciones sugeridas de las FAQ locales',
 'fr': 'Correctifs suggérés depuis la FAQ locale',
 'he': 'תיקונים מוצעים מה-FAQ המקומית',
 'hi': 'स्थानीय FAQ से सुझाए गए समाधान',
 'id': 'Perbaikan yang disarankan dari FAQ lokal',
 'it': 'Correzioni suggerite dalla FAQ locale',
 'ja': 'ローカルFAQからの修正の候補',
 'ko': '로컬 FAQ의 제안된 수정',
 'nl': 'Voorgestelde oplossingen uit de lokale FAQ',
 'pl': 'Sugerowane poprawki z lokalnej FAQ',
 'pt-BR': 'Correções sugeridas da FAQ local',
 'pt-PT': 'Correções sugeridas das FAQ locais',
 'ru': 'Предлагаемые исправления из локальной FAQ',
 'sv': 'Föreslagna åtgärder från den lokala FAQ-en',
 'th': 'วิธีแก้ที่แนะนำจาก FAQ ในเครื่อง',
 'tr': 'Yerel SSS’den önerilen düzeltmeler',
 'uk': 'Запропоновані виправлення з локальної FAQ',
 'vi': 'Bản sửa lỗi gợi ý từ FAQ cục bộ',
 'zh-CN': '来自本地 FAQ 的建议修复',
 'zh-TW': '來自本地 FAQ 的建議修正'},
'"The repro bundle is too large to export."': {
 'ar': 'حزمة repro كبيرة جدًا بحيث لا يمكن تصديرها.',
 'cs': 'Repro balíček je příliš velký pro export.',
 'de': 'Das Repro-Bündel ist zu groß zum Exportieren.',
 'es': 'El paquete de repro es demasiado grande para exportarlo.',
 'fr': 'Le paquet de repro est trop volumineux pour être exporté.',
 'he': 'חבילת repro גדולה מכדי לייצא.',
 'hi': 'रेप्रो बंडल निर्यात करने के लिए बहुत बड़ा है।',
 'id': 'Paket repro terlalu besar untuk diekspor.',
 'it': 'Il pacchetto di repro è troppo grande per l’esportazione.',
 'ja': 'Reproバンドルが大きすぎてエクスポートできません。',
 'ko': '재현 번들이 너무 커서 내보낼 수 없습니다.',
 'nl': 'De repro-bundel is te groot om te exporteren.',
 'pl': 'Pakiet repro jest zbyt duży, aby go wyeksportować.',
 'pt-BR': 'O pacote de repro é grande demais para exportar.',
 'pt-PT': 'O pacote de repro é demasiado grande para exportar.',
 'ru': 'Repro-пакет слишком велик для экспорта.',
 'sv': 'Repro-paketet är för stort för att exporteras.',
 'th': 'แพ็กเกจ repro ใหญ่เกินกว่าจะส่งออก',
 'tr': 'Repro paketi dışa aktarmak için çok büyük.',
 'uk': 'Repro-пакет завеликий для експорту.',
 'vi': 'Gói repro quá lớn để xuất.',
 'zh-CN': '复现包过大，无法导出。',
 'zh-TW': '重現包過大，無法匯出。'},
}


def parse_blocks(text: str):
    """Split the .po into blank-line-separated blocks, keeping order."""
    blocks = []
    current = []
    for line in text.split('\n'):
        if line.strip() == '':
            if current:
                blocks.append(current)
                current = []
        else:
            current.append(line)
    if current:
        blocks.append(current)
    return blocks


def fill(path: Path, table: dict, locale: str) -> int:
    text = path.read_text(encoding='utf-8')
    blocks = parse_blocks(text)
    filled = 0
    out = []
    for block in blocks:
        joined = '\n'.join(block)
        msgid_match = None
        for line in block:
            if line.startswith('msgid '):
                msgid_match = line
                break
        msgid = msgid_match[len('msgid '):] if msgid_match is not None else None
        if (
            msgid is not None
            and msgid in table
            and any(l.startswith('msgstr ""') for l in block)
        ):
            new_block = []
            for line in block:
                if line.startswith('msgstr ""'):
                    new_block.append('msgstr "' + table[msgid][locale] + '"')
                    filled += 1
                else:
                    new_block.append(line)
            out.append('\n'.join(new_block))
        else:
            out.append(joined)
    path.write_text('\n\n'.join(out) + '\n', encoding='utf-8')
    return filled


def main() -> int:
    total = 0
    for locale in LOCALES:
        path = BASE / locale / 'messages.po'
        if not path.exists():
            print('missing catalog: ' + locale, file=sys.stderr)
            return 1
        n = fill(path, T, locale)
        total += n
        print(locale + ': ' + str(n) + ' fills')
    expected = len(T) * len(LOCALES)
    print('total fills: ' + str(total) + ' / expected ' + str(expected))
    return 0 if total == expected else 1


if __name__ == '__main__':
    sys.exit(main())
