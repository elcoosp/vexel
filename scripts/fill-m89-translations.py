#!/usr/bin/env python3
"""M89 — fill the new skill-editor strings (and the four doctor/review
strings extract surfaced) in every locale catalog (the M131 fill-script
pattern). en fills from the msgid itself; the other locales get real
translations, keeping catalogs complete (the M63 discipline: zero missing
translations)."""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / 'packages' / 'extension' / 'src' / 'locales'

# msgid → {locale: translation} — en is filled from the msgid.
T = {
    'Skill editor': {
        'ar': 'محرر المهارات', 'cs': 'Editor dovedností', 'de': 'Skill-Editor',
        'es': 'Editor de habilidades', 'fr': 'Éditeur de compétences',
        'he': 'עורך המיומנויות', 'hi': 'कौशल संपादक', 'id': 'Editor keahlian',
        'it': 'Editor delle competenze', 'ja': 'スキルエディター', 'ko': '스킬 편집기',
        'nl': 'Skill-editor', 'pl': 'Edytor umiejętności', 'pt-BR': 'Editor de habilidades',
        'pt-PT': 'Editor de competências', 'ru': 'Редактор навыков', 'sv': 'Färdighetsredigerare',
        'th': 'ตัวแก้ไขทักษะ', 'tr': 'Beceri düzenleyicisi', 'uk': 'Редактор навичок',
        'vi': 'Trình soạn thảo kỹ năng', 'zh-CN': '技能编辑器', 'zh-TW': '技能編輯器',
    },
    'Close skill editor': {
        'ar': 'إغلاق محرر المهارات', 'cs': 'Zavřít editor dovedností', 'de': 'Skill-Editor schließen',
        'es': 'Cerrar el editor de habilidades', 'fr': 'Fermer l’éditeur de compétences',
        'he': 'סגירת עורך המיומנויות', 'hi': 'कौशल संपादक बंद करें', 'id': 'Tutup editor keahlian',
        'it': 'Chiudi editor delle competenze', 'ja': 'スキルエディターを閉じる', 'ko': '스킬 편집기 닫기',
        'nl': 'Skill-editor sluiten', 'pl': 'Zamknij edytor umiejętności', 'pt-BR': 'Fechar o editor de habilidades',
        'pt-PT': 'Fechar o editor de competências', 'ru': 'Закрыть редактор навыков', 'sv': 'Stäng färdighetsredigeraren',
        'th': 'ปิดตัวแก้ไขทักษะ', 'tr': 'Beceri düzenleyicisini kapat', 'uk': 'Закрити редактор навичок',
        'vi': 'Đóng trình soạn thảo kỹ năng', 'zh-CN': '关闭技能编辑器', 'zh-TW': '關閉技能編輯器',
    },
    'Skill name': {
        'ar': 'اسم المهارة', 'cs': 'Název dovednosti', 'de': 'Skill-Name',
        'es': 'Nombre de la habilidad', 'fr': 'Nom de la compétence',
        'he': 'שם המיומנות', 'hi': 'कौशल नाम', 'id': 'Nama keahlian',
        'it': 'Nome della competenza', 'ja': 'スキル名', 'ko': '스킬 이름',
        'nl': 'Skillnaam', 'pl': 'Nazwa umiejętności', 'pt-BR': 'Nome da habilidade',
        'pt-PT': 'Nome da competência', 'ru': 'Название навыка', 'sv': 'Färdighetsnamn',
        'th': 'ชื่อทักษะ', 'tr': 'Beceri adı', 'uk': 'Назва навички',
        'vi': 'Tên kỹ năng', 'zh-CN': '技能名称', 'zh-TW': '技能名稱',
    },
    'Name': {
        'ar': 'الاسم', 'cs': 'Název', 'de': 'Name', 'es': 'Nombre', 'fr': 'Nom',
        'he': 'שם', 'hi': 'नाम', 'id': 'Nama', 'it': 'Nome', 'ja': '名前', 'ko': '이름',
        'nl': 'Naam', 'pl': 'Nazwa', 'pt-BR': 'Nome', 'pt-PT': 'Nome', 'ru': 'Название',
        'sv': 'Namn', 'th': 'ชื่อ', 'tr': 'Ad', 'uk': 'Назва', 'vi': 'Tên',
        'zh-CN': '名称', 'zh-TW': '名稱',
    },
    'Description': {
        'ar': 'الوصف', 'cs': 'Popis', 'de': 'Beschreibung', 'es': 'Descripción',
        'fr': 'Description', 'he': 'תיאור', 'hi': 'विवरण', 'id': 'Deskripsi',
        'it': 'Descrizione', 'ja': '説明', 'ko': '설명', 'nl': 'Beschrijving',
        'pl': 'Opis', 'pt-BR': 'Descrição', 'pt-PT': 'Descrição', 'ru': 'Описание',
        'sv': 'Beskrivning', 'th': 'คำอธิบาย', 'tr': 'Açıklama', 'uk': 'Опис',
        'vi': 'Mô tả', 'zh-CN': '描述', 'zh-TW': '描述',
    },
    'Tags (comma-separated)': {
        'ar': 'الوسوم (مفصولة بفواصل)', 'cs': 'Značky (oddělené čárkami)',
        'de': 'Tags (durch Kommas getrennt)', 'es': 'Etiquetas (separadas por comas)',
        'fr': 'Étiquettes (séparées par des virgules)', 'he': 'תגיות (מופרדות בפסיקים)',
        'hi': 'टैग (अल्पविराम से अलग)', 'id': 'Tag (dipisahkan koma)',
        'it': 'Tag (separati da virgole)', 'ja': 'タグ（カンマ区切り）', 'ko': '태그(쉼표로 구분)',
        'nl': 'Tags (komma-gescheiden)', 'pl': 'Znaczniki (oddzielone przecinkami)',
        'pt-BR': 'Tags (separadas por vírgula)', 'pt-PT': 'Etiquetas (separadas por vírgulas)',
        'ru': 'Теги (через запятую)', 'sv': 'Taggar (kommaseparerade)',
        'th': 'แท็ก (คั่นด้วยเครื่องหมายจุลภาค)', 'tr': 'Etiketler (virgülle ayrılmış)',
        'uk': 'Теги (через кому)', 'vi': 'Thẻ (phân tách bằng dấu phẩy)',
        'zh-CN': '标签（逗号分隔）', 'zh-TW': '標籤（逗號分隔）',
    },
    'Tags': {
        'ar': 'الوسوم', 'cs': 'Značky', 'de': 'Tags', 'es': 'Etiquetas', 'fr': 'Étiquettes',
        'he': 'תגיות', 'hi': 'टैग', 'id': 'Tag', 'it': 'Tag', 'ja': 'タグ', 'ko': '태그',
        'nl': 'Tags', 'pl': 'Znaczniki', 'pt-BR': 'Tags', 'pt-PT': 'Etiquetas',
        'ru': 'Теги', 'sv': 'Taggar', 'th': 'แท็ก', 'tr': 'Etiketler', 'uk': 'Теги',
        'vi': 'Thẻ', 'zh-CN': '标签', 'zh-TW': '標籤',
    },
    'Triggers (comma-separated)': {
        'ar': 'المشغّلات (مفصولة بفواصل)', 'cs': 'Spouštěče (oddělené čárkami)',
        'de': 'Trigger (durch Kommas getrennt)', 'es': 'Desencadenadores (separados por comas)',
        'fr': 'Déclencheurs (séparés par des virgules)', 'he': 'מפעילים (מופרדים בפסיקים)',
        'hi': 'ट्रिगर (अल्पविराम से अलग)', 'id': 'Pemicu (dipisahkan koma)',
        'it': 'Trigger (separati da virgole)', 'ja': 'トリガー（カンマ区切り）', 'ko': '트리거(쉼표로 구분)',
        'nl': 'Triggers (komma-gescheiden)', 'pl': 'Wyzwalacze (oddzielone przecinkami)',
        'pt-BR': 'Gatilhos (separados por vírgula)', 'pt-PT': 'Acionadores (separados por vírgulas)',
        'ru': 'Триггеры (через запятую)', 'sv': 'Utlösare (kommaseparerade)',
        'th': 'ทริกเกอร์ (คั่นด้วยเครื่องหมายจุลภาค)', 'tr': 'Tetikleyiciler (virgülle ayrılmış)',
        'uk': 'Тригери (через кому)', 'vi': 'Kích hoạt (phân tách bằng dấu phẩy)',
        'zh-CN': '触发词（逗号分隔）', 'zh-TW': '觸發詞（逗號分隔）',
    },
    'Triggers': {
        'ar': 'المشغّلات', 'cs': 'Spouštěče', 'de': 'Trigger', 'es': 'Desencadenadores',
        'fr': 'Déclencheurs', 'he': 'מפעילים', 'hi': 'ट्रिगर', 'id': 'Pemicu',
        'it': 'Trigger', 'ja': 'トリガー', 'ko': '트리거', 'nl': 'Triggers',
        'pl': 'Wyzwalacze', 'pt-BR': 'Gatilhos', 'pt-PT': 'Acionadores', 'ru': 'Триггеры',
        'sv': 'Utlösare', 'th': 'ทริกเกอร์', 'tr': 'Tetikleyiciler', 'uk': 'Тригери',
        'vi': 'Kích hoạt', 'zh-CN': '触发词', 'zh-TW': '觸發詞',
    },
    'License': {
        'ar': 'الترخيص', 'cs': 'Licence', 'de': 'Lizenz', 'es': 'Licencia',
        'fr': 'Licence', 'he': 'רישיון', 'hi': 'लाइसेंस', 'id': 'Lisensi',
        'it': 'Licenza', 'ja': 'ライセンス', 'ko': '라이선스', 'nl': 'Licentie',
        'pl': 'Licencja', 'pt-BR': 'Licença', 'pt-PT': 'Licença', 'ru': 'Лицензия',
        'sv': 'Licens', 'th': 'สัญญาอนุญาต', 'tr': 'Lisans', 'uk': 'Ліцензія',
        'vi': 'Giấy phép', 'zh-CN': '许可证', 'zh-TW': '授權條款',
    },
    'Skill body': {
        'ar': 'نص المهارة', 'cs': 'Tělo dovednosti', 'de': 'Skill-Text',
        'es': 'Cuerpo de la habilidad', 'fr': 'Corps de la compétence',
        'he': 'גוף המיומנות', 'hi': 'कौशल मुख्य भाग', 'id': 'Isi keahlian',
        'it': 'Corpo della competenza', 'ja': 'スキル本文', 'ko': '스킬 본문',
        'nl': 'Skill-tekst', 'pl': 'Treść umiejętności', 'pt-BR': 'Corpo da habilidade',
        'pt-PT': 'Corpo da competência', 'ru': 'Текст навыка', 'sv': 'Färdighetstext',
        'th': 'เนื้อหาทักษะ', 'tr': 'Beceri gövdesi', 'uk': 'Текст навички',
        'vi': 'Nội dung kỹ năng', 'zh-CN': '技能正文', 'zh-TW': '技能內文',
    },
    'Variables palette': {
        'ar': 'لوحة المتغيرات', 'cs': 'Paleta proměnných', 'de': 'Variablen-Palette',
        'es': 'Paleta de variables', 'fr': 'Palette de variables',
        'he': 'לוח המשתנים', 'hi': 'वेरिएबल पैलेट', 'id': 'Palet variabel',
        'it': 'Tavolozza delle variabili', 'ja': '変数パレット', 'ko': '변수 팔레트',
        'nl': 'Variabelenpalet', 'pl': 'Paleta zmiennych', 'pt-BR': 'Paleta de variáveis',
        'pt-PT': 'Paleta de variáveis', 'ru': 'Палитра переменных', 'sv': 'Variabelpalett',
        'th': 'พาเลตต์ตัวแปร', 'tr': 'Değişken paleti', 'uk': 'Палітра змінних',
        'vi': 'Bảng biến', 'zh-CN': '变量面板', 'zh-TW': '變數面板',
    },
    'Insert {0}': {
        'ar': 'إدراج {0}', 'cs': 'Vložit {0}', 'de': '{0} einfügen', 'es': 'Insertar {0}',
        'fr': 'Insérer {0}', 'he': 'הוספת {0}', 'hi': '{0} डालें', 'id': 'Sisipkan {0}',
        'it': 'Inserisci {0}', 'ja': '{0} を挿入', 'ko': '{0} 삽입', 'nl': '{0} invoegen',
        'pl': 'Wstaw {0}', 'pt-BR': 'Inserir {0}', 'pt-PT': 'Inserir {0}', 'ru': 'Вставить {0}',
        'sv': 'Infoga {0}', 'th': 'แทรก {0}', 'tr': '{0} ekle', 'uk': 'Вставити {0}',
        'vi': 'Chèn {0}', 'zh-CN': '插入 {0}', 'zh-TW': '插入 {0}',
    },
    'Sample value for {0}': {
        'ar': 'قيمة عينة لـ {0}', 'cs': 'Ukázková hodnota pro {0}',
        'de': 'Beispielwert für {0}', 'es': 'Valor de muestra para {0}',
        'fr': 'Valeur d’exemple pour {0}', 'he': 'ערך לדוגמה עבור {0}',
        'hi': '{0} के लिए नमूना मान', 'id': 'Nilai contoh untuk {0}',
        'it': 'Valore di esempio per {0}', 'ja': '{0} のサンプル値', 'ko': '{0} 샘플 값',
        'nl': 'Voorbeeldwaarde voor {0}', 'pl': 'Przykładowa wartość dla {0}',
        'pt-BR': 'Valor de exemplo para {0}', 'pt-PT': 'Valor de exemplo para {0}',
        'ru': 'Пример значения для {0}', 'sv': 'Exempelvärde för {0}',
        'th': 'ค่าตัวอย่างสำหรับ {0}', 'tr': '{0} için örnek değer',
        'uk': 'Приклад значення для {0}', 'vi': 'Giá trị mẫu cho {0}',
        'zh-CN': '{0} 的示例值', 'zh-TW': '{0} 的範例值',
    },
    'Sample: {0}': {
        'ar': 'عينة: {0}', 'cs': 'Ukázka: {0}', 'de': 'Beispiel: {0}',
        'es': 'Muestra: {0}', 'fr': 'Exemple : {0}', 'he': 'דוגמה: {0}',
        'hi': 'नमूना: {0}', 'id': 'Contoh: {0}', 'it': 'Esempio: {0}',
        'ja': 'サンプル: {0}', 'ko': '샘플: {0}', 'nl': 'Voorbeeld: {0}',
        'pl': 'Przykład: {0}', 'pt-BR': 'Exemplo: {0}', 'pt-PT': 'Exemplo: {0}',
        'ru': 'Пример: {0}', 'sv': 'Exempel: {0}', 'th': 'ตัวอย่าง: {0}',
        'tr': 'Örnek: {0}', 'uk': 'Приклад: {0}', 'vi': 'Mẫu: {0}',
        'zh-CN': '示例：{0}', 'zh-TW': '範例：{0}',
    },
    'Preview': {
        'ar': 'المعاينة', 'cs': 'Náhled', 'de': 'Vorschau', 'es': 'Vista previa',
        'fr': 'Aperçu', 'he': 'תצוגה מקדימה', 'hi': 'पूर्वावलोकन', 'id': 'Pratinjau',
        'it': 'Anteprima', 'ja': 'プレビュー', 'ko': '미리보기', 'nl': 'Voorbeeld',
        'pl': 'Podgląd', 'pt-BR': 'Pré-visualização', 'pt-PT': 'Pré-visualização',
        'ru': 'Предпросмотр', 'sv': 'Förhandsvisning', 'th': 'ตัวอย่าง', 'tr': 'Önizleme',
        'uk': 'Попередній перегляд', 'vi': 'Xem trước', 'zh-CN': '预览', 'zh-TW': '預覽',
    },
    'Token estimate': {
        'ar': 'تقدير الرموز', 'cs': 'Odhad tokenů', 'de': 'Token-Schätzung',
        'es': 'Estimación de tokens', 'fr': 'Estimation de jetons',
        'he': 'הערכת אסימונים', 'hi': 'टोकन अनुमान', 'id': 'Estimasi token',
        'it': 'Stima dei token', 'ja': 'トークン推定', 'ko': '토큰 추정',
        'nl': 'Tokenschatting', 'pl': 'Szacowana liczba tokenów', 'pt-BR': 'Estimativa de tokens',
        'pt-PT': 'Estimativa de tokens', 'ru': 'Оценка токенов', 'sv': 'Tokenuppskattning',
        'th': 'ประมาณการโทเคน', 'tr': 'Token tahmini', 'uk': 'Оцінка токенів',
        'vi': 'Ước lượng token', 'zh-CN': 'Token 估算', 'zh-TW': 'Token 估算',
    },
    'Lint feedback': {
        'ar': 'ملاحظات الفحص', 'cs': 'Zpětná vazba kontroly', 'de': 'Lint-Rückmeldung',
        'es': 'Comentarios del linter', 'fr': 'Retour du linter',
        'he': 'משוב הבדיקה', 'hi': 'लिंट प्रतिक्रिया', 'id': 'Umpan balik lint',
        'it': 'Feedback del linter', 'ja': 'リント結果', 'ko': '린트 피드백',
        'nl': 'Lint-feedback', 'pl': 'Opinia lint', 'pt-BR': 'Feedback do lint',
        'pt-PT': 'Comentários do lint', 'ru': 'Результаты проверки', 'sv': 'Lint-feedback',
        'th': 'ผลตรวจ lint', 'tr': 'Lint geri bildirimi', 'uk': 'Результати перевірки',
        'vi': 'Phản hồi kiểm tra', 'zh-CN': '检查反馈', 'zh-TW': '檢查回饋',
    },
    'No issues — the skill passes the Skills v2 validator.': {
        'ar': 'لا مشاكل — تجتاز المهارة مدقق Skills v2.',
        'cs': 'Žádné problémy — dovednost prochází validátorem Skills v2.',
        'de': 'Keine Probleme — der Skill besteht den Skills-v2-Validator.',
        'es': 'Sin problemas: la habilidad pasa el validador Skills v2.',
        'fr': 'Aucun problème — la compétence passe le validateur Skills v2.',
        'he': 'אין בעיות — המיומנות עוברת את מאמת Skills v2.',
        'hi': 'कोई समस्या नहीं — कौशल Skills v2 सत्यापक पास करता है।',
        'id': 'Tidak ada masalah — keahlian lolos validator Skills v2.',
        'it': 'Nessun problema — la competenza passa il validatore Skills v2.',
        'ja': '問題なし — スキルは Skills v2 バリデーターに合格しています。',
        'ko': '문제 없음 — 스킬이 Skills v2 검증기를 통과합니다.',
        'nl': 'Geen problemen — de skill passeert de Skills-v2-validator.',
        'pl': 'Brak problemów — umiejętność przechodzi walidator Skills v2.',
        'pt-BR': 'Sem problemas — a habilidade passa no validador Skills v2.',
        'pt-PT': 'Sem problemas — a competência passa no validador Skills v2.',
        'ru': 'Проблем нет — навык проходит валидатор Skills v2.',
        'sv': 'Inga problem — färdigheten klarar Skills-v2-valideraren.',
        'th': 'ไม่มีปัญหา — ทักษะผ่านตัวตรวจสอบ Skills v2',
        'tr': 'Sorun yok — beceri Skills v2 doğrulayıcısını geçiyor.',
        'uk': 'Проблем немає — навичка проходить валідатор Skills v2.',
        'vi': 'Không có vấn đề — kỹ năng vượt qua bộ xác thực Skills v2.',
        'zh-CN': '没有问题 — 技能通过 Skills v2 校验器。', 'zh-TW': '沒有問題 — 技能通過 Skills v2 驗證器。',
    },
    'Save skill': {
        'ar': 'حفظ المهارة', 'cs': 'Uložit dovednost', 'de': 'Skill speichern',
        'es': 'Guardar habilidad', 'fr': 'Enregistrer la compétence',
        'he': 'שמירת המיומנות', 'hi': 'कौशल सहेजें', 'id': 'Simpan keahlian',
        'it': 'Salva competenza', 'ja': 'スキルを保存', 'ko': '스킬 저장',
        'nl': 'Skill opslaan', 'pl': 'Zapisz umiejętność', 'pt-BR': 'Salvar habilidade',
        'pt-PT': 'Guardar competência', 'ru': 'Сохранить навык', 'sv': 'Spara färdighet',
        'th': 'บันทึกทักษะ', 'tr': 'Beceriyi kaydet', 'uk': 'Зберегти навичку',
        'vi': 'Lưu kỹ năng', 'zh-CN': '保存技能', 'zh-TW': '儲存技能',
    },
    'Override and save skill': {
        'ar': 'التجاوز وحفظ المهارة', 'cs': 'Přepsat a uložit dovednost',
        'de': 'Übergehen und Skill speichern', 'es': 'Anular y guardar habilidad',
        'fr': 'Outrepasser et enregistrer la compétence', 'he': 'עקיפה ושמירת המיומנות',
        'hi': 'ओवरराइड कर कौशल सहेजें', 'id': 'Timpa dan simpan keahlian',
        'it': 'Forza e salva competenza', 'ja': '強制してスキルを保存', 'ko': '무시하고 스킬 저장',
        'nl': 'Overschrijven en skill opslaan', 'pl': 'Obejdź i zapisz umiejętność',
        'pt-BR': 'Sobrepor e salvar habilidade', 'pt-PT': 'Sobrepor e guardar competência',
        'ru': 'Принудительно сохранить навык', 'sv': 'Åsidosätt och spara färdighet',
        'th': 'บังคับบันทึกทักษะ', 'tr': 'Geçersiz kıl ve beceriyi kaydet',
        'uk': 'Примусово зберегти навичку', 'vi': 'Ghi đè và lưu kỹ năng',
        'zh-CN': '强制覆盖并保存技能', 'zh-TW': '強制覆蓋並儲存技能',
    },
    'Save anyway (override)': {
        'ar': 'الحفظ على أي حال (تجاوز)', 'cs': 'Přesto uložit (přepsat)',
        'de': 'Trotzdem speichern (Übergehen)', 'es': 'Guardar igualmente (anular)',
        'fr': 'Enregistrer quand même (outrepasser)', 'he': 'לשמור בכל זאת (עקיפה)',
        'hi': 'फिर भी सहेजें (ओवरराइड)', 'id': 'Simpan saja (timpa)',
        'it': 'Salva comunque (forza)', 'ja': '強制保存（上書き）', 'ko': '그래도 저장(무시)',
        'nl': 'Toch opslaan (overschrijven)', 'pl': 'Zapisz mimo to (obejdź)',
        'pt-BR': 'Salvar mesmo assim (sobrepor)', 'pt-PT': 'Guardar na mesma (sobrepor)',
        'ru': 'Всё равно сохранить (принудительно)', 'sv': 'Spara ändå (åsidosätt)',
        'th': 'บันทึกต่อไป (บังคับ)', 'tr': 'Yine de kaydet (geçersiz kıl)',
        'uk': 'Усе одно зберегти (примусово)', 'vi': 'Vẫn lưu (ghi đè)',
        'zh-CN': '仍然保存（强制）', 'zh-TW': '仍然儲存（強制）',
    },
    'Test run (insert without sending)': {
        'ar': 'تشغيل تجريبي (إدراج دون إرسال)', 'cs': 'Zkušební běh (vložit bez odeslání)',
        'de': 'Testlauf (einfügen ohne Senden)', 'es': 'Prueba (insertar sin enviar)',
        'fr': 'Essai (insérer sans envoyer)', 'he': 'הרצת בדיקה (הוספה ללא שליחה)',
        'hi': 'टेस्ट रन (भेजे बिना डालें)', 'id': 'Uji coba (sisipkan tanpa mengirim)',
        'it': 'Prova (inserisci senza inviare)', 'ja': 'テスト実行（送信せず挿入）',
        'ko': '테스트 실행(보내지 않고 삽입)', 'nl': 'Testrun (invoegen zonder verzenden)',
        'pl': 'Próba (wstaw bez wysyłania)', 'pt-BR': 'Teste (inserir sem enviar)',
        'pt-PT': 'Teste (inserir sem enviar)', 'ru': 'Пробный запуск (вставить без отправки)',
        'sv': 'Testkörning (infoga utan att skicka)', 'th': 'ทดสอบรัน (แทรกโดยไม่ส่ง)',
        'tr': 'Deneme çalıştırması (göndermeden ekle)',
        'uk': 'Пробний запуск (вставити без надсилання)',
        'vi': 'Chạy thử (chèn mà không gửi)', 'zh-CN': '测试运行（插入但不发送）',
        'zh-TW': '測試執行（插入但不傳送）',
    },
    'Test run': {
        'ar': 'تشغيل تجريبي', 'cs': 'Zkušební běh', 'de': 'Testlauf', 'es': 'Prueba',
        'fr': 'Essai', 'he': 'הרצת בדיקה', 'hi': 'टेस्ट रन', 'id': 'Uji coba',
        'it': 'Prova', 'ja': 'テスト実行', 'ko': '테스트 실행', 'nl': 'Testrun',
        'pl': 'Próba', 'pt-BR': 'Teste', 'pt-PT': 'Teste', 'ru': 'Пробный запуск',
        'sv': 'Testkörning', 'th': 'ทดสอบรัน', 'tr': 'Deneme çalıştırması',
        'uk': 'Пробний запуск', 'vi': 'Chạy thử', 'zh-CN': '测试运行', 'zh-TW': '測試執行',
    },
    'The skill has validation errors — save with override or fix them.': {
        'ar': 'المهارة بها أخطاء تحقق — احفظ مع التجاوز أو أصلحها.',
        'cs': 'Dovednost má validační chyby — uložte s přepsáním nebo je opravte.',
        'de': 'Der Skill hat Validierungsfehler — mit Übergehen speichern oder beheben.',
        'es': 'La habilidad tiene errores de validación: guarde con anulación o corríjalos.',
        'fr': 'La compétence comporte des erreurs de validation — enregistrez en outrepassant ou corrigez-les.',
        'he': 'למיומנות שגיאות אימות — שמרו עם עקיפה או תקנו אותן.',
        'hi': 'कौशल में सत्यापन त्रुटियाँ हैं — ओवरराइड के साथ सहेजें या ठीक करें।',
        'id': 'Keahlian memiliki kesalahan validasi — simpan dengan timpa atau perbaiki.',
        'it': 'La competenza ha errori di validazione — salva forzando o correggili.',
        'ja': 'スキルに検証エラーがあります — 強制保存するか修正してください。',
        'ko': '스킬에 검증 오류가 있습니다 — 강제 저장하거나 수정하세요.',
        'nl': 'De skill heeft validatiefouten — sla op met overschrijven of herstel ze.',
        'pl': 'Umiejętność ma błędy walidacji — zapisz z obejściem lub je popraw.',
        'pt-BR': 'A habilidade tem erros de validação — salve com sobreposição ou corrija-os.',
        'pt-PT': 'A competência tem erros de validação — guarde com sobreposição ou corrija-os.',
        'ru': 'В навыке есть ошибки проверки — сохраните принудительно или исправьте их.',
        'sv': 'Färdigheten har valideringsfel — spara med åsidosättning eller åtgärda dem.',
        'th': 'ทักษะมีข้อผิดพลาดในการตรวจสอบ — บันทึกแบบบังคับหรือแก้ไข',
        'tr': 'Beceride doğrulama hataları var — geçersiz kılarak kaydedin veya düzeltin.',
        'uk': 'Навичка має помилки валідації — збережіть примусово або виправте їх.',
        'vi': 'Kỹ năng có lỗi xác thực — lưu với ghi đè hoặc sửa chúng.',
        'zh-CN': '技能存在校验错误 — 请强制保存或修复它们。',
        'zh-TW': '技能存在驗證錯誤 — 請強制儲存或修復它們。',
    },
    'Skill saved to {0}': {
        'ar': 'تم حفظ المهارة في {0}', 'cs': 'Dovednost uložena do {0}',
        'de': 'Skill gespeichert unter {0}', 'es': 'Habilidad guardada en {0}',
        'fr': 'Compétence enregistrée dans {0}', 'he': 'המיומנות נשמרה אל {0}',
        'hi': 'कौशल {0} में सहेजा गया', 'id': 'Keahlian disimpan ke {0}',
        'it': 'Competenza salvata in {0}', 'ja': 'スキルを {0} に保存しました',
        'ko': '스킬이 {0}에 저장되었습니다', 'nl': 'Skill opgeslagen in {0}',
        'pl': 'Umiejętność zapisano w {0}', 'pt-BR': 'Habilidade salva em {0}',
        'pt-PT': 'Competência guardada em {0}', 'ru': 'Навык сохранён в {0}',
        'sv': 'Färdigheten sparades i {0}', 'th': 'บันทึกทักษะไปที่ {0} แล้ว',
        'tr': 'Beceri {0} konumuna kaydedildi', 'uk': 'Навичку збережено до {0}',
        'vi': 'Đã lưu kỹ năng vào {0}', 'zh-CN': '技能已保存到 {0}', 'zh-TW': '技能已儲存到 {0}',
    },
    'No safe skills directory for this name.': {
        'ar': 'لا يوجد دليل مهارات آمن لهذا الاسم.',
        'cs': 'Pro tento název neexistuje bezpečný adresář dovedností.',
        'de': 'Für diesen Namen gibt es kein sicheres Skills-Verzeichnis.',
        'es': 'No hay un directorio de habilidades seguro para este nombre.',
        'fr': 'Aucun répertoire de compétences sûr pour ce nom.',
        'he': 'אין תיקיית מיומנויות בטוחה עבור שם זה.',
        'hi': 'इस नाम के लिए कोई सुरक्षित कौशल निर्देशिका नहीं है।',
        'id': 'Tidak ada direktori keahlian yang aman untuk nama ini.',
        'it': 'Nessuna directory sicura delle competenze per questo nome.',
        'ja': 'この名前に安全なスキルディレクトリがありません。',
        'ko': '이 이름에 대한 안전한 스킬 디렉터리가 없습니다.',
        'nl': 'Geen veilige skills-map voor deze naam.',
        'pl': 'Brak bezpiecznego katalogu umiejętności dla tej nazwy.',
        'pt-BR': 'Não há diretório de habilidades seguro para este nome.',
        'pt-PT': 'Não há diretório de competências seguro para este nome.',
        'ru': 'Для этого имени нет безопасного каталога навыков.',
        'sv': 'Ingen säker färdighetskatalog för detta namn.',
        'th': 'ไม่มีไดเรกทอรีทักษะที่ปลอดภัยสำหรับชื่อนี้',
        'tr': 'Bu ad için güvenli bir beceri dizini yok.',
        'uk': 'Для цієї назви немає безпечного каталогу навичок.',
        'vi': 'Không có thư mục kỹ năng an toàn cho tên này.',
        'zh-CN': '该名称没有安全的技能目录。', 'zh-TW': '該名稱沒有安全的技能目錄。',
    },
    'Rendered skill inserted into the composer — nothing was sent.': {
        'ar': 'تم إدراج المهارة المصيّرة في المحرر — لم يُرسل شيء.',
        'cs': 'Vykreslená dovednost byla vložena do editoru — nic nebylo odesláno.',
        'de': 'Der gerenderte Skill wurde in den Composer eingefügt — nichts wurde gesendet.',
        'es': 'Habilidad renderizada insertada en el compositor — no se envió nada.',
        'fr': 'Compétence rendue insérée dans le composeur — rien n’a été envoyé.',
        'he': 'המיומנות המעובדת הוספה למחבר — לא נשלח דבר.',
        'hi': 'रेंडर किया कौशल कंपोज़र में डाला गया — कुछ नहीं भेजा गया।',
        'id': 'Keahlian yang dirender disisipkan ke composer — tidak ada yang dikirim.',
        'it': 'Competenza renderizzata inserita nel composer — non è stato inviato nulla.',
        'ja': 'レンダリング済みスキルをコンポーザーに挿入しました — 送信はされていません。',
        'ko': '렌더링된 스킬이 컴포저에 삽입되었습니다 — 아무것도 전송되지 않았습니다.',
        'nl': 'De gerenderde skill is ingevoegd in de composer — er is niets verzonden.',
        'pl': 'Wyrenderowana umiejętność wstawiona do kompozytora — nic nie wysłano.',
        'pt-BR': 'Habilidade renderizada inserida no compositor — nada foi enviado.',
        'pt-PT': 'Competência processada inserida no compositor — nada foi enviado.',
        'ru': 'Сформированный навык вставлен в композер — ничего не отправлено.',
        'sv': 'Den renderade färdigheten infogades i composerfältet — inget skickades.',
        'th': 'แทรกทักษะที่เรนเดอร์แล้วลงในช่องเขียน — ไม่มีการส่งอะไร',
        'tr': 'İşlenmiş beceri besteciye eklendi — hiçbir şey gönderilmedi.',
        'uk': 'Відрендерений навичку вставлено в композер — нічого не надіслано.',
        'vi': 'Kỹ năng đã kết xuất được chèn vào bộ soạn — không có gì được gửi.',
        'zh-CN': '已将渲染后的技能插入输入框 — 未发送任何内容。',
        'zh-TW': '已將渲染後的技能插入輸入框 — 未傳送任何內容。',
    },
    'Verified publisher': {
        'ar': 'ناشر موثّق', 'cs': 'Ověřený vydavatel', 'de': 'Verifizierter Herausgeber',
        'es': 'Editor verificado', 'fr': 'Éditeur vérifié', 'he': 'מפרסם מאומת',
        'hi': 'सत्यापित प्रकाशक', 'id': 'Penerbit terverifikasi', 'it': 'Editore verificato',
        'ja': '検証済みパブリッシャー', 'ko': '검증된 퍼블리셔', 'nl': 'Geverifieerde uitgever',
        'pl': 'Zweryfikowany wydawca', 'pt-BR': 'Editor verificado', 'pt-PT': 'Editor verificado',
        'ru': 'Проверенный издатель', 'sv': 'Verifierad utgivare', 'th': 'ผู้เผยแพร่ที่ผ่านการตรวจสอบ',
        'tr': 'Doğrulanmış yayıncı', 'uk': 'Перевірений видавець', 'vi': 'Nhà phát hành đã xác thực',
        'zh-CN': '已验证发布者', 'zh-TW': '已驗證發布者',
    },
    'Companion protocol current': {
        'ar': 'بروتوكول المرافق محدث', 'cs': 'Protokol companionu je aktuální',
        'de': 'Companion-Protokoll aktuell', 'es': 'Protocolo del companion actualizado',
        'fr': 'Protocole companion à jour', 'he': 'פרוטוקול המלווה עדכני',
        'hi': 'साथी प्रोटोकॉल वर्तमान', 'id': 'Protokol companion terkini',
        'it': 'Protocollo companion aggiornato', 'ja': 'コンパニオンプロトコルは最新',
        'ko': '컴패니언 프로토콜 최신', 'nl': 'Companion-protocol actueel',
        'pl': 'Protokół companionu aktualny', 'pt-BR': 'Protocolo do companion atualizado',
        'pt-PT': 'Protocolo do companion atualizado', 'ru': 'Протокол companion актуален',
        'sv': 'Companion-protokoll aktuell', 'th': 'โปรโตคอล companion เป็นปัจจุบัน',
        'tr': 'Companion protokolü güncel', 'uk': 'Протокол companion актуальний',
        'vi': 'Giao thức companion hiện hành', 'zh-CN': 'Companion 协议为最新', 'zh-TW': 'Companion 通訊協定為最新',
    },
    'Companion protocol mismatch': {
        'ar': 'عدم تطابق بروتوكول المرافق', 'cs': 'Nesoulad protokolu companionu',
        'de': 'Companion-Protokoll weicht ab', 'es': 'Desajuste del protocolo del companion',
        'fr': 'Incompatibilité du protocole companion', 'he': 'אי-התאמה בפרוטוקול המלווה',
        'hi': 'साथी प्रोटोकॉल बेमेल', 'id': 'Ketidakcocokan protokol companion',
        'it': 'Mancata corrispondenza del protocollo companion', 'ja': 'コンパニオンプロトコルの不一致',
        'ko': '컴패니언 프로토콜 불일치', 'nl': 'Companion-protocol mismatch',
        'pl': 'Niezgodność protokołu companionu', 'pt-BR': 'Incompatibilidade do protocolo do companion',
        'pt-PT': 'Incompatibilidade do protocolo do companion', 'ru': 'Несоответствие протокола companion',
        'sv': 'Companion-protokoll mismatch', 'th': 'โปรโตคอล companion ไม่ตรงกัน',
        'tr': 'Companion protokolü uyuşmazlığı', 'uk': 'Невідповідність протоколу companion',
        'vi': 'Lệch giao thức companion', 'zh-CN': 'Companion 协议不匹配', 'zh-TW': 'Companion 通訊協定不符',
    },
    'Copy failed — the command is: {COMPANION_UPDATE_COMMAND}': {
        'ar': 'فشل النسخ — الأمر هو: {COMPANION_UPDATE_COMMAND}',
        'cs': 'Kopírování selhalo — příkaz je: {COMPANION_UPDATE_COMMAND}',
        'de': 'Kopieren fehlgeschlagen — der Befehl ist: {COMPANION_UPDATE_COMMAND}',
        'es': 'Error al copiar — el comando es: {COMPANION_UPDATE_COMMAND}',
        'fr': 'Échec de la copie — la commande est : {COMPANION_UPDATE_COMMAND}',
        'he': 'ההעתקה נכשלה — הפקודה היא: {COMPANION_UPDATE_COMMAND}',
        'hi': 'कॉपी विफल — कमांड है: {COMPANION_UPDATE_COMMAND}',
        'id': 'Gagal menyalin — perintahnya adalah: {COMPANION_UPDATE_COMMAND}',
        'it': 'Copia non riuscita — il comando è: {COMPANION_UPDATE_COMMAND}',
        'ja': 'コピーに失敗しました — コマンド: {COMPANION_UPDATE_COMMAND}',
        'ko': '복사 실패 — 명령은: {COMPANION_UPDATE_COMMAND}',
        'nl': 'Kopiëren mislukt — het commando is: {COMPANION_UPDATE_COMMAND}',
        'pl': 'Kopiowanie nie powiodło się — polecenie to: {COMPANION_UPDATE_COMMAND}',
        'pt-BR': 'Falha ao copiar — o comando é: {COMPANION_UPDATE_COMMAND}',
        'pt-PT': 'Falha ao copiar — o comando é: {COMPANION_UPDATE_COMMAND}',
        'ru': 'Не удалось скопировать — команда: {COMPANION_UPDATE_COMMAND}',
        'sv': 'Kopiering misslyckades — kommandot är: {COMPANION_UPDATE_COMMAND}',
        'th': 'คัดลอกไม่สำเร็จ — คำสั่งคือ: {COMPANION_UPDATE_COMMAND}',
        'tr': 'Kopyalama başarısız — komut: {COMPANION_UPDATE_COMMAND}',
        'uk': 'Не вдалося скопіювати — команда: {COMPANION_UPDATE_COMMAND}',
        'vi': 'Sao chép thất bại — lệnh là: {COMPANION_UPDATE_COMMAND}',
        'zh-CN': '复制失败 — 命令为：{COMPANION_UPDATE_COMMAND}',
        'zh-TW': '複製失敗 — 指令為：{COMPANION_UPDATE_COMMAND}',
    },
    'Update Vexel from the browser\'s extension store, then reload': {
        'ar': 'حدّث Vexel من متجر إضافات المتصفح، ثم أعد التحميل',
        'cs': 'Aktualizujte Vexel z obchodu rozšíření prohlížeče a znovu načtěte',
        'de': 'Vexel aus dem Erweiterungsshop des Browsers aktualisieren, dann neu laden',
        'es': 'Actualice Vexel desde la tienda de extensiones del navegador y recargue',
        'fr': 'Mettez à jour Vexel depuis la boutique d’extensions du navigateur, puis rechargez',
        'he': 'עדכנו את Vexel מחנויות ההרחבות של הדפדפן ואז טענו מחדש',
        'hi': 'ब्राउज़र के एक्सटेंशन स्टोर से Vexel अपडेट करें, फिर पुनः लोड करें',
        'id': 'Perbarui Vexel dari toko ekstensi peramban, lalu muat ulang',
        'it': 'Aggiorna Vexel dallo store di estensioni del browser, poi ricarica',
        'ja': 'ブラウザの拡張機能ストアから Vexel を更新し、再読み込みしてください',
        'ko': '브라우저의 확장 스토어에서 Vexel을 업데이트한 후 다시 로드하세요',
        'nl': 'Werk Vexel bij vanuit de extensiewinkel van de browser en herlaad',
        'pl': 'Zaktualizuj Vexel ze sklepu rozszerzeń przeglądarki, a następnie przeładuj',
        'pt-BR': 'Atualize o Vexel pela loja de extensões do navegador e recarregue',
        'pt-PT': 'Atualize o Vexel pela loja de extensões do navegador e recarregue',
        'ru': 'Обновите Vexel в магазине расширений браузера и перезагрузите',
        'sv': 'Uppdatera Vexel från webbläsarens tilläggslagring och ladda om',
        'th': 'อัปเดต Vexel จากสโตร์ส่วนขยายของเบราว์เซอร์ แล้วโหลดใหม่',
        'tr': 'Vexel’i tarayıcının mağazasından güncelleyin, ardından yeniden yükleyin',
        'uk': 'Оновіть Vexel у магазині розширень браузера та перезавантажте',
        'vi': 'Cập nhật Vexel từ cửa hàng tiện ích của trình duyệt, rồi tải lại',
        'zh-CN': '请从浏览器的扩展商店更新 Vexel，然后重新加载',
        'zh-TW': '請從瀏覽器的擴充功能商店更新 Vexel，然後重新載入',
    },
}

LOCALES = sorted(
    d.name
    for d in ROOT.iterdir()
    if d.is_dir() and (d / 'messages.po').exists()
)

PO_RE = re.compile(
    r'(?:(?:#.*\n)*)msgid "((?:[^"\\]|\\.)*)"\nmsgstr "((?:[^"\\]|\\.)*)"\n'
)


def po_escape(text: str) -> str:
    return text.replace('\\', '\\\\').replace('"', '\\"')


def po_unescape(text: str) -> str:
    return text.replace('\\"', '"').replace('\\\\', '\\')


def fill(locale_dir: Path, msgid_raw: str, translation: str) -> bool:
    po_file = locale_dir / 'messages.po'
    src = po_file.read_text(encoding='utf-8')
    msgid = po_unescape(msgid_raw)
    # Match the entry block for this exact msgid: find `msgid "<escaped>"\nmsgstr ""`
    needle = 'msgid "' + po_escape(msgid) + '"\nmsgstr ""'
    if needle not in src:
        return False
    replacement = 'msgid "' + po_escape(msgid) + '"\nmsgstr "' + po_escape(translation) + '"'
    src = src.replace(needle, replacement, 1)
    po_file.write_text(src, encoding='utf-8')
    return True


def main() -> None:
    locales = sys.argv[1:] or LOCALES
    filled = 0
    missed: list[tuple[str, str]] = []
    for locale in locales:
        d = ROOT / locale
        if not (d / 'messages.po').exists():
            continue
        for msgid, table in T.items():
            translation = 'English source (msgid)' and (msgid if locale == 'en' else table.get(locale))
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
