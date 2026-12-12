import os, re

# M78/M79 — fill the new surface strings into every locale catalog
# (scripts/fill-m76-m77-translations.py pattern).
TRANSLATIONS = {
 'en': {},
 'ar': {'Attach command output': 'إرفاق مخرجات الأمر', 'Attach': 'إرفاق', 'Attach selected': 'إرفاق المحدد',
        'error locations': 'مواضع الخطأ', 'snippets': 'المقتطفات', 'unresolved references': 'مراجع غير محلولة',
        'secrets redacted': 'أسرار محجوبة', 'lines trimmed': 'أسطر محذوفة', 'tokens': 'رموز', 'over budget': 'تجاوز الميزانية',
        'Fix this': 'أصلح هذا', 'Fix this instruction': 'تعليمات الإصلاح', 'Output attached to composer': 'تم إرفاق المخرجات بالمحرر',
        'Test failures': 'إخفاقات الاختبارات', 'Filter failures': 'تصفية الإخفاقات', 'No failing tests match': 'لا إخفاقات اختبارات مطابقة',
        'Test failures attached to composer': 'تم إرفاق إخفاقات الاختبارات بالمحرر', 'selected': 'محدد'},
 'cs': {'Attach command output': 'Připojit výstup příkazu', 'Attach': 'Připojit', 'Attach selected': 'Připojit vybrané',
        'error locations': 'místa chyb', 'snippets': 'úryvky', 'unresolved references': 'nevyřešené odkazy',
        'secrets redacted': 'utajované údaje skryty', 'lines trimmed': 'odstraněných řádků', 'tokens': 'tokenů', 'over budget': 'přes rozpočet',
        'Fix this': 'Opravit', 'Fix this instruction': 'Pokyn k opravě', 'Output attached to composer': 'Výstup připojen ke composeru',
        'Test failures': 'Selhání testů', 'Filter failures': 'Filtrovat selhání', 'No failing tests match': 'Žádná odpovídající selhání testů',
        'Test failures attached to composer': 'Selhání testů připojena ke composeru', 'selected': 'vybráno'},
 'de': {'Attach command output': 'Befehlsausgabe anhängen', 'Attach': 'Anhängen', 'Attach selected': 'Auswahl anhängen',
        'error locations': 'Fehlerstellen', 'snippets': 'Ausschnitte', 'unresolved references': 'unaufgelöste Verweise',
        'secrets redacted': 'geschwärzte Geheimnisse', 'lines trimmed': 'entfernte Zeilen', 'tokens': 'Tokens', 'over budget': 'über Budget',
        'Fix this': 'Beheben', 'Fix this instruction': 'Reparaturanweisung', 'Output attached to composer': 'Ausgabe an Composer angehängt',
        'Test failures': 'Testfehler', 'Filter failures': 'Fehler filtern', 'No failing tests match': 'Keine passenden Testfehler',
        'Test failures attached to composer': 'Testfehler an Composer angehängt', 'selected': 'ausgewählt'},
 'es': {'Attach command output': 'Adjuntar salida del comando', 'Attach': 'Adjuntar', 'Attach selected': 'Adjuntar selección',
        'error locations': 'ubicaciones de error', 'snippets': 'fragmentos', 'unresolved references': 'referencias sin resolver',
        'secrets redacted': 'secretos censurados', 'lines trimmed': 'líneas recortadas', 'tokens': 'tokens', 'over budget': 'fuera de presupuesto',
        'Fix this': 'Corregir esto', 'Fix this instruction': 'Instrucción de corrección', 'Output attached to composer': 'Salida adjunta al composer',
        'Test failures': 'Fallos de prueba', 'Filter failures': 'Filtrar fallos', 'No failing tests match': 'Ningún fallo coincide',
        'Test failures attached to composer': 'Fallos de prueba adjuntos al composer', 'selected': 'seleccionados'},
 'fr': {'Attach command output': 'Joindre la sortie de la commande', 'Attach': 'Joindre', 'Attach selected': 'Joindre la sélection',
        'error locations': 'emplacements d’erreur', 'snippets': 'extraits', 'unresolved references': 'références non résolues',
        'secrets redacted': 'secrets masqués', 'lines trimmed': 'lignes retirées', 'tokens': 'jetons', 'over budget': 'hors budget',
        'Fix this': 'Corriger', 'Fix this instruction': 'Instruction de correction', 'Output attached to composer': 'Sortie jointe au composer',
        'Test failures': 'Échecs de test', 'Filter failures': 'Filtrer les échecs', 'No failing tests match': 'Aucun échec correspondant',
        'Test failures attached to composer': 'Échecs de test joints au composer', 'selected': 'sélectionnés'},
 'he': {'Attach command output': 'צירוף פלט הפקודה', 'Attach': 'צירוף', 'Attach selected': 'צירוף הנבחרים',
        'error locations': 'מוקדי שגיאה', 'snippets': 'קטעי קוד', 'unresolved references': 'הפניות שלא נפתרו',
        'secrets redacted': 'סודות שהוסתרו', 'lines trimmed': 'שורות שהוסרו', 'tokens': 'אסימונים', 'over budget': 'מעל התקציב',
        'Fix this': 'תקן זאת', 'Fix this instruction': 'הוראת תיקון', 'Output attached to composer': 'הפלט צורף ליוצר',
        'Test failures': 'כשלי בדיקות', 'Filter failures': 'סינון כשלים', 'No failing tests match': 'אין כשלי בדיקות תואמים',
        'Test failures attached to composer': 'כשלי הבדיקות צורפו ליוצר', 'selected': 'נבחרו'},
 'hi': {'Attach command output': 'कमांड आउटपुट संलग्न करें', 'Attach': 'संलग्न करें', 'Attach selected': 'चयनित संलग्न करें',
        'error locations': 'त्रुटि स्थान', 'snippets': 'स्निपेट', 'unresolved references': 'अनिर्दिष्ट संदर्भ',
        'secrets redacted': 'संपादित रहस्य', 'lines trimmed': 'हटाई गई पंक्तियाँ', 'tokens': 'टोकन', 'over budget': 'बजट से अधिक',
        'Fix this': 'यह ठीक करें', 'Fix this instruction': 'समाधान निर्देश', 'Output attached to composer': 'आउटपुट कंपोज़र से संलग्न',
        'Test failures': 'टेस्ट विफलताएँ', 'Filter failures': 'विफलताएँ फ़िल्टर करें', 'No failing tests match': 'कोई मेल खाती विफलता नहीं',
        'Test failures attached to composer': 'टेस्ट विफलताएँ कंपोज़र से संलग्न', 'selected': 'चयनित'},
 'id': {'Attach command output': 'Lampirkan keluaran perintah', 'Attach': 'Lampirkan', 'Attach selected': 'Lampirkan pilihan',
        'error locations': 'lokasi galat', 'snippets': 'cuplikan', 'unresolved references': 'referensi tak terpecahkan',
        'secrets redacted': 'rahasia disunting', 'lines trimmed': 'baris dipangkas', 'tokens': 'token', 'over budget': 'melebihi anggaran',
        'Fix this': 'Perbaiki ini', 'Fix this instruction': 'Instruksi perbaikan', 'Output attached to composer': 'Keluaran dilampirkan ke composer',
        'Test failures': 'Kegagalan uji', 'Filter failures': 'Filter kegagalan', 'No failing tests match': 'Tidak ada kegagalan yang cocok',
        'Test failures attached to composer': 'Kegagalan uji dilampirkan ke composer', 'selected': 'dipilih'},
 'it': {'Attach command output': 'Allega output del comando', 'Attach': 'Allega', 'Attach selected': 'Allega selezione',
        'error locations': 'posizioni degli errori', 'snippets': 'frammenti', 'unresolved references': 'riferimenti non risolti',
        'secrets redacted': 'segreti oscurati', 'lines trimmed': 'righe rimosse', 'tokens': 'token', 'over budget': 'fuori budget',
        'Fix this': 'Correggi', 'Fix this instruction': 'Istruzione di correzione', 'Output attached to composer': 'Output allegato al composer',
        'Test failures': 'Fallimenti dei test', 'Filter failures': 'Filtra i fallimenti', 'No failing tests match': 'Nessun fallimento corrispondente',
        'Test failures attached to composer': 'Fallimenti dei test allegati al composer', 'selected': 'selezionati'},
 'ja': {'Attach command output': 'コマンド出力を添付', 'Attach': '添付', 'Attach selected': '選択項目を添付',
        'error locations': 'エラー箇所', 'snippets': 'スニペット', 'unresolved references': '未解決の参照',
        'secrets redacted': 'マスクされたシークレット', 'lines trimmed': '省略された行', 'tokens': 'トークン', 'over budget': '予算超過',
        'Fix this': '修正する', 'Fix this instruction': '修正の指示', 'Output attached to composer': '出力をコンポーザーへ添付しました',
        'Test failures': 'テスト失敗', 'Filter failures': '失敗を絞り込み', 'No failing tests match': '一致するテスト失敗はありません',
        'Test failures attached to composer': 'テスト失敗をコンポーザーへ添付しました', 'selected': '選択中'},
 'ko': {'Attach command output': '명령 출력 첨부', 'Attach': '첨부', 'Attach selected': '선택 항목 첨부',
        'error locations': '오류 위치', 'snippets': '스니펫', 'unresolved references': '미해결 참조',
        'secrets redacted': '비식별화된 시크릿', 'lines trimmed': '잘라낸 줄', 'tokens': '토큰', 'over budget': '예산 초과',
        'Fix this': '수정', 'Fix this instruction': '수정 지시', 'Output attached to composer': '출력이 컴포저에 첨부됨',
        'Test failures': '테스트 실패', 'Filter failures': '실패 필터', 'No failing tests match': '일치하는 테스트 실패 없음',
        'Test failures attached to composer': '테스트 실패가 컴포저에 첨부됨', 'selected': '선택됨'},
 'nl': {'Attach command output': 'Opdrachtuitvoer bijvoegen', 'Attach': 'Bijvoegen', 'Attach selected': 'Selectie bijvoegen',
        'error locations': 'foutlocaties', 'snippets': 'fragmenten', 'unresolved references': 'onopgeloste verwijzingen',
        'secrets redacted': 'gezwarte geheimen', 'lines trimmed': 'weggelaten regels', 'tokens': 'tokens', 'over budget': 'over budget',
        'Fix this': 'Dit herstellen', 'Fix this instruction': 'Herstelinstructie', 'Output attached to composer': 'Uitvoer aan composer toegevoegd',
        'Test failures': 'Testfouten', 'Filter failures': 'Fouten filteren', 'No failing tests match': 'Geen overeenkomende testfouten',
        'Test failures attached to composer': 'Testfouten aan composer toegevoegd', 'selected': 'geselecteerd'},
 'pl': {'Attach command output': 'Dołącz wynik polecenia', 'Attach': 'Dołącz', 'Attach selected': 'Dołącz zaznaczone',
        'error locations': 'miejsca błędów', 'snippets': 'fragmenty', 'unresolved references': 'nierozwiązane odwołania',
        'secrets redacted': 'zredagowane sekrety', 'lines trimmed': 'pominięte wiersze', 'tokens': 'tokeny', 'over budget': 'powyżej budżetu',
        'Fix this': 'Napraw to', 'Fix this instruction': 'Instrukcja naprawy', 'Output attached to composer': 'Wynik dołączony do kompozytora',
        'Test failures': 'Niepowodzenia testów', 'Filter failures': 'Filtruj niepowodzenia', 'No failing tests match': 'Brak pasujących niepowodzeń',
        'Test failures attached to composer': 'Niepowodzenia testów dołączone do kompozytora', 'selected': 'zaznaczono'},
 'pt-BR': {'Attach command output': 'Anexar saída do comando', 'Attach': 'Anexar', 'Attach selected': 'Anexar selecionados',
        'error locations': 'locais de erro', 'snippets': 'trechos', 'unresolved references': 'referências não resolvidas',
        'secrets redacted': 'segredos censurados', 'lines trimmed': 'linhas removidas', 'tokens': 'tokens', 'over budget': 'acima do orçamento',
        'Fix this': 'Corrigir isto', 'Fix this instruction': 'Instrução de correção', 'Output attached to composer': 'Saída anexada ao composer',
        'Test failures': 'Falhas de teste', 'Filter failures': 'Filtrar falhas', 'No failing tests match': 'Nenhuma falha correspondente',
        'Test failures attached to composer': 'Falhas de teste anexadas ao composer', 'selected': 'selecionados'},
 'pt-PT': {'Attach command output': 'Anexar saída do comando', 'Attach': 'Anexar', 'Attach selected': 'Anexar seleção',
        'error locations': 'locais de erro', 'snippets': 'excertos', 'unresolved references': 'referências não resolvidas',
        'secrets redacted': 'segredos ocultados', 'lines trimmed': 'linhas removidas', 'tokens': 'tokens', 'over budget': 'acima do orçamento',
        'Fix this': 'Corrigir isto', 'Fix this instruction': 'Instrução de correção', 'Output attached to composer': 'Saída anexada ao composer',
        'Test failures': 'Falhas de teste', 'Filter failures': 'Filtrar falhas', 'No failing tests match': 'Nenhuma falha correspondente',
        'Test failures attached to composer': 'Falhas de teste anexadas ao composer', 'selected': 'selecionados'},
 'ru': {'Attach command output': 'Прикрепить вывод команды', 'Attach': 'Прикрепить', 'Attach selected': 'Прикрепить выбранные',
        'error locations': 'места ошибок', 'snippets': 'фрагменты', 'unresolved references': 'неразрешённые ссылки',
        'secrets redacted': 'скрытые секреты', 'lines trimmed': 'пропущенные строки', 'tokens': 'токены', 'over budget': 'сверх бюджета',
        'Fix this': 'Исправить', 'Fix this instruction': 'Инструкция исправления', 'Output attached to composer': 'Вывод прикреплён к composer',
        'Test failures': 'Ошибки тестов', 'Filter failures': 'Фильтр ошибок', 'No failing tests match': 'Нет совпадающих ошибок',
        'Test failures attached to composer': 'Ошибки тестов прикреплены к composer', 'selected': 'выбрано'},
 'sv': {'Attach command output': 'Bifoga kommandoutdata', 'Attach': 'Bifoga', 'Attach selected': 'Bifoga markerade',
        'error locations': 'felplatser', 'snippets': 'utdrag', 'unresolved references': 'olösta referenser',
        'secrets redacted': 'svartade hemligheter', 'lines trimmed': 'utelämnade rader', 'tokens': 'tokens', 'over budget': 'över budget',
        'Fix this': 'Fixa detta', 'Fix this instruction': 'Fixarinstruktion', 'Output attached to composer': 'Utdata bifogad till composer',
        'Test failures': 'Testfel', 'Filter failures': 'Filtrera fel', 'No failing tests match': 'Inga matchande testfel',
        'Test failures attached to composer': 'Testfel bifogade till composer', 'selected': 'valda'},
 'th': {'Attach command output': 'แนบเอาต์พุตคำสั่ง', 'Attach': 'แนบ', 'Attach selected': 'แนบรายการที่เลือก',
        'error locations': 'ตำแหน่งข้อผิดพลาด', 'snippets': 'ข้อความตัวอย่าง', 'unresolved references': 'การอ้างอิงที่ยังไม่ได้แก้',
        'secrets redacted': 'ข้อมูลลับที่ถูกปิดบัง', 'lines trimmed': 'บรรทัดที่ตัดออก', 'tokens': 'โทเคน', 'over budget': 'เกินงบ',
        'Fix this': 'แก้ไขสิ่งนี้', 'Fix this instruction': 'คำสั่งการแก้ไข', 'Output attached to composer': 'แนบเอาต์พุตไปยัง composer แล้ว',
        'Test failures': 'การทดสอบที่ล้มเหลว', 'Filter failures': 'กรองความล้มเหลว', 'No failing tests match': 'ไม่มีความล้มเหลวที่ตรงกัน',
        'Test failures attached to composer': 'แนบความล้มเหลวไปยัง composer แล้ว', 'selected': 'เลือกแล้ว'},
 'tr': {'Attach command output': 'Komut çıktısını ekle', 'Attach': 'Ekle', 'Attach selected': 'Seçilenleri ekle',
        'error locations': 'hata konumları', 'snippets': 'parçacıklar', 'unresolved references': 'çözümlenmemiş başvurular',
        'secrets redacted': 'gizlenen sırlar', 'lines trimmed': 'atırlan satırlar', 'tokens': 'token', 'over budget': 'bütçe aşımı',
        'Fix this': 'Bunu düzelt', 'Fix this instruction': 'Düzeltme komutu', 'Output attached to composer': 'Çıktı composer’a eklendi',
        'Test failures': 'Test hataları', 'Filter failures': 'Hataları filtrele', 'No failing tests match': 'Eşleşen test hatası yok',
        'Test failures attached to composer': 'Test hataları composer’a eklendi', 'selected': 'seçildi'},
 'uk': {'Attach command output': 'Прикріпити вивід команди', 'Attach': 'Прикріпити', 'Attach selected': 'Прикріпити вибрані',
        'error locations': 'місця помилок', 'snippets': 'фрагменти', 'unresolved references': 'нерозв’язані посилання',
        'secrets redacted': 'приховані секрети', 'lines trimmed': 'пропущені рядки', 'tokens': 'токени', 'over budget': 'понад бюджет',
        'Fix this': 'Виправити', 'Fix this instruction': 'Інструкція виправлення', 'Output attached to composer': 'Вивід прикріплено до composer',
        'Test failures': 'Помилки тестів', 'Filter failures': 'Фільтр помилок', 'No failing tests match': 'Немає відповідних помилок',
        'Test failures attached to composer': 'Помилки тестів прикріплено до composer', 'selected': 'вибрано'},
 'vi': {'Attach command output': 'Đính kèm đầu ra lệnh', 'Attach': 'Đính kèm', 'Attach selected': 'Đính kèm mục đã chọn',
        'error locations': 'vị trí lỗi', 'snippets': 'đoạn trích', 'unresolved references': 'tham chiếu chưa resolve',
        'secrets redacted': 'bí mật đã che', 'lines trimmed': 'dòng đã lược', 'tokens': 'token', 'over budget': 'vượt ngân sách',
        'Fix this': 'Sửa lỗi này', 'Fix this instruction': 'Chỉ dẫn sửa lỗi', 'Output attached to composer': 'Đầu ra đã đính kèm vào composer',
        'Test failures': 'Lỗi kiểm thử', 'Filter failures': 'Lọc lỗi', 'No failing tests match': 'Không có lỗi nào khớp',
        'Test failures attached to composer': 'Đã đính kèm lỗi kiểm thử vào composer', 'selected': 'đã chọn'},
 'zh-CN': {'Attach command output': '附加命令输出', 'Attach': '附加', 'Attach selected': '附加所选',
        'error locations': '错误位置', 'snippets': '代码片段', 'unresolved references': '未解析引用',
        'secrets redacted': '已脱敏密钥', 'lines trimmed': '省略行数', 'tokens': '令牌', 'over budget': '超出预算',
        'Fix this': '修复此问题', 'Fix this instruction': '修复指令', 'Output attached to composer': '输出已附加到输入框',
        'Test failures': '测试失败', 'Filter failures': '筛选失败', 'No failing tests match': '没有匹配的测试失败',
        'Test failures attached to composer': '测试失败已附加到输入框', 'selected': '已选'},
 'zh-TW': {'Attach command output': '附加命令輸出', 'Attach': '附加', 'Attach selected': '附加所選',
        'error locations': '錯誤位置', 'snippets': '程式碼片段', 'unresolved references': '未解析參照',
        'secrets redacted': '已遮蔽密鑰', 'lines trimmed': '省略行數', 'tokens': '權杖', 'over budget': '超出預算',
        'Fix this': '修復此問題', 'Fix this instruction': '修復指示', 'Output attached to composer': '輸出已附加到輸入框',
        'Test failures': '測試失敗', 'Filter failures': '篩選失敗', 'No failing tests match': '沒有符合的測試失敗',
        'Test failures attached to composer': '測試失敗已附加到輸入框', 'selected': '已選'},
}

def fill_po(path, table):
    src = open(path, encoding='utf-8').read()
    blocks = re.split(r'(\n\n)', src)
    res = []
    for b in blocks:
        stripped = re.sub(r'^#[^\n]*\n', '', b, flags=re.M)
        m = re.match(r'msgid ((?:"(?:[^"\\]|\\.)*"\n?)+)msgstr ("(?:[^"\\]|\\.)*")$', stripped.strip())
        if m:
            raw_ids = m.group(1)
            ids = ''.join(re.findall(r'"((?:[^"\\]|\\.)*)"', raw_ids))
            key = ids.replace('\\n', '\n')
            tr = table.get(key)
            if tr:
                esc = tr.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n')
                newb = 'msgid ' + raw_ids.rstrip('\n') + '\nmsgstr "' + esc + '"'
                res.append(newb)
                continue
        res.append(b)
    open(path, 'w', encoding='utf-8').write(''.join(res))

count = 0
for loc, table in TRANSLATIONS.items():
    po = 'packages/extension/src/locales/%s/messages.po' % loc
    if os.path.exists(po) and table:
        fill_po(po, table)
        count += 1
print('filled', count, 'locales')
