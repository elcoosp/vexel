#!/usr/bin/env python3
"""M133 — fill the new notebook strings in every locale catalog (the
M126/M132 fill-script pattern). Placeholders verbatim; em dashes kept."""
import glob
import re

T = {
 'Run cell': {
  'ar': 'تشغيل الخلية', 'cs': 'Spustit buňku', 'de': 'Zelle ausführen',
  'en': 'Run cell', 'es': 'Ejecutar celda', 'fr': 'Exécuter la cellule',
  'he': 'הפעלת תא', 'hi': 'सेल चलाएँ', 'id': 'Jalankan sel',
  'it': 'Esegui cella', 'ja': 'セルを実行', 'ko': '셀 실행',
  'nl': 'Cel uitvoeren', 'pl': 'Uruchom komórkę', 'pt-BR': 'Executar célula',
  'pt-PT': 'Executar célula', 'ru': 'Запустить ячейку', 'sv': 'Kör cell',
  'th': 'รันเซลล์', 'tr': 'Hücreyi çalıştır', 'uk': 'Запустити клітинку',
  'vi': 'Chạy ô', 'zh-CN': '运行单元格', 'zh-TW': '執行儲存格',
 },
 'Notebook cell': {
  'ar': 'خلية دفتر', 'cs': 'Buňka zápisníku', 'de': 'Notebook-Zelle',
  'en': 'Notebook cell', 'es': 'Celda de cuaderno', 'fr': 'Cellule de carnet',
  'he': 'תא מחברת', 'hi': 'नोटबुक सेल', 'id': 'Sel buku catatan',
  'it': 'Cella del notebook', 'ja': 'ノートブックセル', 'ko': '노트북 셀',
  'nl': 'Notitieboek-cel', 'pl': 'Komórka notesu', 'pt-BR': 'Célula de caderno',
  'pt-PT': 'Célula de caderno', 'ru': 'Ячейка блокнота', 'sv': 'Anteckningscell',
  'th': 'เซลล์สมุดจดบันทึก', 'tr': 'Defter hücresi', 'uk': 'Клітинка блокнота',
  'vi': 'Ô sổ ghi chép', 'zh-CN': '笔记本单元格', 'zh-TW': '筆記本儲存格',
 },
 'Done.': {
  'ar': 'تم.', 'cs': 'Hotovo.', 'de': 'Fertig.', 'en': 'Done.',
  'es': 'Hecho.', 'fr': 'Terminé.', 'he': 'הסתיים.', 'hi': 'पूर्ण हुआ।',
  'id': 'Selesai.', 'it': 'Fatto.', 'ja': '完了。', 'ko': '완료.',
  'nl': 'Klaar.', 'pl': 'Gotowe.', 'pt-BR': 'Concluído.', 'pt-PT': 'Concluído.',
  'ru': 'Готово.', 'sv': 'Klar.', 'th': 'เสร็จสิ้น', 'tr': 'Tamamlandı.',
  'uk': 'Готово.', 'vi': 'Xong.', 'zh-CN': '已完成。', 'zh-TW': '已完成。',
 },
 'Failed.': {
  'ar': 'فشل.', 'cs': 'Selhalo.', 'de': 'Fehlgeschlagen.', 'en': 'Failed.',
  'es': 'Falló.', 'fr': 'Échec.', 'he': 'נכשל.', 'hi': 'विफल रहा।',
  'id': 'Gagal.', 'it': 'Non riuscito.', 'ja': '失敗しました。', 'ko': '실패했습니다.',
  'nl': 'Mislukt.', 'pl': 'Nie powiodło się.', 'pt-BR': 'Falhou.', 'pt-PT': 'Falhou.',
  'ru': 'Сбой.', 'sv': 'Misslyckades.', 'th': 'ล้มเหลว', 'tr': 'Başarısız oldu.',
  'uk': 'Збій.', 'vi': 'Thất bại.', 'zh-CN': '失败。', 'zh-TW': '失敗。',
 },
 'Refused.': {
  'ar': 'مرفوض.', 'cs': 'Odmítnuto.', 'de': 'Abgelehnt.', 'en': 'Refused.',
  'es': 'Rechazado.', 'fr': 'Refusé.', 'he': 'נדחה.', 'hi': 'अस्वीकृत।',
  'id': 'Ditolak.', 'it': 'Rifiutato.', 'ja': '拒否されました。', 'ko': '거부됨.',
  'nl': 'Geweigerd.', 'pl': 'Odrzucono.', 'pt-BR': 'Recusado.', 'pt-PT': 'Recusado.',
  'ru': 'Отклонено.', 'sv': 'Nekat.', 'th': 'ถูกปฏิเสธ', 'tr': 'Reddedildi.',
  'uk': 'Відхилено.', 'vi': 'Bị từ chối.', 'zh-CN': '已拒绝。', 'zh-TW': '已拒絕。',
 },
 'Timed out.': {
  'ar': 'انتهت المهلة.', 'cs': 'Vypršel časový limit.', 'de': 'Zeitüberschreitung.',
  'en': 'Timed out.', 'es': 'Tiempo agotado.', 'fr': 'Délai dépassé.',
  'he': 'פסק הזמן פג.', 'hi': 'समय समाप्त।', 'id': 'Waktu habis.',
  'it': 'Tempo scaduto.', 'ja': 'タイムアウトしました。', 'ko': '시간 초과.',
  'nl': 'Time-out.', 'pl': 'Upłynął limit czasu.', 'pt-BR': 'Tempo esgotado.',
  'pt-PT': 'Tempo esgotado.', 'ru': 'Превышено время ожидания.', 'sv': 'Tiden ute.',
  'th': 'หมดเวลา', 'tr': 'Zaman aşımı.', 'uk': 'Перевищено час очікування.',
  'vi': 'Hết thời gian chờ.', 'zh-CN': '已超时。', 'zh-TW': '已逾時。',
 },
 'Reset session': {
  'ar': 'إعادة تعيين الجلسة', 'cs': 'Resetovat relaci', 'de': 'Sitzung zurücksetzen',
  'en': 'Reset session', 'es': 'Restablecer sesión', 'fr': 'Réinitialiser la session',
  'he': 'איפוס הפעלה', 'hi': 'सत्र रीसेट करें', 'id': 'Atur ulang sesi',
  'it': 'Reimposta sessione', 'ja': 'セッションをリセット', 'ko': '세션 초기화',
  'nl': 'Sessie resetten', 'pl': 'Resetuj sesję', 'pt-BR': 'Redefinir sessão',
  'pt-PT': 'Reiniciar sessão', 'ru': 'Сбросить сеанс', 'sv': 'Återställ session',
  'th': 'รีเซ็ตเซสชัน', 'tr': 'Oturumu sıfırla', 'uk': 'Скинути сеанс',
  'vi': 'Đặt lại phiên', 'zh-CN': '重置会话', 'zh-TW': '重設工作階段',
 },
 'Session reset.': {
  'ar': 'تمت إعادة تعيين الجلسة.', 'cs': 'Relace byla resetována.',
  'de': 'Sitzung zurückgesetzt.', 'en': 'Session reset.',
  'es': 'Sesión restablecida.', 'fr': 'Session réinitialisée.',
  'he': 'ההפעלה אופסה.', 'hi': 'सत्र रीसेट हुआ।', 'id': 'Sesi diatur ulang.',
  'it': 'Sessione reimpostata.', 'ja': 'セッションをリセットしました。',
  'ko': '세션이 초기화되었습니다.', 'nl': 'Sessie gereset.',
  'pl': 'Sesja została zresetowana.', 'pt-BR': 'Sessão redefinida.',
  'pt-PT': 'Sessão reiniciada.', 'ru': 'Сеанс сброшен.', 'sv': 'Sessionen återställd.',
  'th': 'รีเซ็ตเซสชันแล้ว', 'tr': 'Oturum sıfırlandı.', 'uk': 'Сеанс скинуто.',
  'vi': 'Đã đặt lại phiên.', 'zh-CN': '会话已重置。', 'zh-TW': '工作階段已重設。',
 },
 'Output truncated to the cap.': {
  'ar': 'تم اقتطاع المخرجات إلى الحد.', 'cs': 'Výstup zkrácen na limit.',
  'de': 'Ausgabe auf das Limit gekürzt.', 'en': 'Output truncated to the cap.',
  'es': 'Salida truncada al límite.', 'fr': 'Sortie tronquée à la limite.',
  'he': 'הפלט קוצר למגבלה.', 'hi': 'आउटपुट सीमा तक काटा गया।',
  'id': 'Keluaran dipotong ke batas.', 'it': 'Output troncato al limite.',
  'ja': '出力は上限で切り詰められました。', 'ko': '출력이 상한으로 잘렸습니다.',
  'nl': 'Uitvoer afgekapt tot de limiet.', 'pl': 'Wyjście skrócone do limitu.',
  'pt-BR': 'Saída truncada no limite.', 'pt-PT': 'Saída truncada no limite.',
  'ru': 'Вывод усечён до лимита.', 'sv': 'Utdata trunkerad till gränsen.',
  'th': 'ตัดผลลัพธ์ตามขีดจำกัด', 'tr': 'Çıktı üst sınıra kadar kısaltıldı.',
  'uk': 'Вивід обрізано до ліміту.', 'vi': 'Đầu ra bị cắt theo giới hạn.',
  'zh-CN': '输出已按上限截断。', 'zh-TW': '輸出已按上限截斷。',
 },
 'Workers are unavailable in this context.': {
  'ar': 'العاملات غير متوفرة في هذا السياق.', 'cs': 'Workery nejsou v tomto kontextu dostupné.',
  'de': 'Worker sind in diesem Kontext nicht verfügbar.',
  'en': 'Workers are unavailable in this context.',
  'es': 'Los workers no están disponibles en este contexto.',
  'fr': 'Les workers ne sont pas disponibles dans ce contexte.',
  'he': 'ה-Workers אינם זמינים בהקשר זה.', 'hi': 'इस संदर्भ में वर्कर उपलब्ध नहीं हैं।',
  'id': 'Worker tidak tersedia dalam konteks ini.',
  'it': 'I worker non sono disponibili in questo contesto.',
  'ja': 'このコンテキストではワーカーを利用できません。',
  'ko': '이 컨텍스트에서는 워커를 사용할 수 없습니다.',
  'nl': 'Workers zijn in deze context niet beschikbaar.',
  'pl': 'Workery nie są dostępne w tym kontekście.',
  'pt-BR': 'Os workers não estão disponíveis neste contexto.',
  'pt-PT': 'Os workers não estão disponíveis neste contexto.',
  'ru': 'Воркеры недоступны в этом контексте.',
  'sv': 'Workers är inte tillgängliga i detta sammanhang.',
  'th': 'Worker ไม่พร้อมใช้งานในบริบทนี้', 'tr': 'Worker’lar bu bağlamda kullanılamıyor.',
  'uk': 'Воркери недоступні в цьому контексті.',
  'vi': 'Worker không khả dụng trong ngữ cảnh này.',
  'zh-CN': '此环境中无法使用 Worker。', 'zh-TW': '此環境中無法使用 Worker。',
 },
 'Pyodide is not bundled — Python cells need the optional runtime.': {
  'ar': 'Pyodide غير مضمن — خلايا بايثون تحتاج وقت التشغيل الاختياري.',
  'cs': 'Pyodide není součástí balíčku — buňky Pythonu potřebují volitelné runtime.',
  'de': 'Pyodide ist nicht gebündelt — Python-Zellen brauchen die optionale Laufzeit.',
  'en': 'Pyodide is not bundled — Python cells need the optional runtime.',
  'es': 'Pyodide no está incluido — las celdas de Python necesitan el runtime opcional.',
  'fr': 'Pyodide n’est pas intégré — les cellules Python nécessitent le runtime optionnel.',
  'he': 'Pyodide אינו מובנה — תאי Python זקוקים לסביבת הרצה אופציונלית.',
  'hi': 'Pyodide बंडल में नहीं है — Python सेल को वैकल्पिक रनटाइम चाहिए।',
  'id': 'Pyodide tidak disertakan — sel Python memerlukan runtime opsional.',
  'it': 'Pyodide non è incluso — le celle Python richiedono il runtime opzionale.',
  'ja': 'Pyodide は同梱されていません — Python セルにはオプションのランタイムが必要です。',
  'ko': 'Pyodide가 포함되어 있지 않습니다 — Python 셀에는 선택적 런타임이 필요합니다.',
  'nl': 'Pyodide is niet gebundeld — Python-cellen hebben de optionele runtime nodig.',
  'pl': 'Pyodide nie jest dołączony — komórki Python wymagają opcjonalnego środowiska.',
  'pt-BR': 'Pyodide não está incluído — células Python precisam do runtime opcional.',
  'pt-PT': 'Pyodide não está incluído — células Python precisam do runtime opcional.',
  'ru': 'Pyodide не входит в комплект — ячейкам Python нужна опциональная среда выполнения.',
  'sv': 'Pyodide ingår inte — Python-celler behöver den valfria runtime.',
  'th': 'Pyodide ไม่ได้รวมมา — เซลล์ Python ต้องการรันไทม์เสริม',
  'tr': 'Pyodide pakette yok — Python hücreleri isteğe bağlı çalışma ortamı ister.',
  'uk': 'Pyodide не входить до комплекту — клітинкам Python потрібне опційне середовище виконання.',
  'vi': 'Pyodide không được đóng gói — ô Python cần runtime tùy chọn.',
  'zh-CN': '未内置 Pyodide — Python 单元格需要可选运行时。', 'zh-TW': '未內建 Pyodide — Python 儲存格需要可選執行環境。',
 },
 'The companion shell runner is not exposed to pages — run shell cells from the companion CLI.': {
  'ar': 'عداء الأوامر للمرافق غير مكشوف للصفحات — شغّل خلايا الصدفة من واجهة المرافق.',
  'cs': 'Shell runner companion není vystaven stránkám — spusťte shell buňky z CLI companionu.',
  'de': 'Der Companion-Shell-Runner ist für Seiten nicht erreichbar — führen Sie Shell-Zellen über die Companion-CLI aus.',
  'en': 'The companion shell runner is not exposed to pages — run shell cells from the companion CLI.',
  'es': 'El ejecutor de shell del companion no está expuesto a las páginas — ejecute celdas de shell desde la CLI del companion.',
  'fr': 'Le runner shell du compagnon n’est pas exposé aux pages — exécutez les cellules shell depuis la CLI du compagnon.',
  'he': 'מריץ ה-shell של המלווה אינו חשוף לדפים — הריצו תאי shell מ-CLI המלווה.',
  'hi': 'कंपैनियन शेल रनर पेजों के लिए उपलब्ध नहीं है — शेल सेल कंपैनियन CLI से चलाएँ।',
  'id': 'Shell runner companion tidak diekspos ke halaman — jalankan sel shell dari CLI companion.',
  'it': 'Il runner shell del companion non è esposto alle pagine — esegui le celle shell dalla CLI del companion.',
  'ja': 'コンパニオンのシェルランナーはページに公開されていません — シェルセルはコンパニオン CLI から実行してください。',
  'ko': '컴패니언 셸 러너는 페이지에 노출되지 않습니다 — 셸 셀은 컴패니언 CLI에서 실행하세요.',
  'nl': 'De companion shell runner is niet beschikbaar voor pagina’s — voer shell-cellen uit via de companion CLI.',
  'pl': 'Runner powłoki companionu nie jest widoczny dla stron — uruchamiaj komórki powłoki z CLI companionu.',
  'pt-BR': 'O executor de shell do companion não é exposto às páginas — execute células de shell pela CLI do companion.',
  'pt-PT': 'O executor de shell do companion não é exposto às páginas — execute células de shell pela CLI do companion.',
  'ru': 'Shell-раннер компаньона недоступен страницам — запускайте shell-ячейки из CLI компаньона.',
  'sv': 'Companionns shell-runner exponeras inte för sidor — kör shell-celler från companionns CLI.',
  'th': 'ตัวรันเชลล์ของ companion ไม่เปิดให้หน้าเว็บใช้ — รันเซลล์เชลล์จาก CLI ของ companion',
  'tr': 'Companion kabuk çalıştırıcısı sayfalara açık değildir — kabuk hücrelerini companion CLI’sinden çalıştırın.',
  'uk': 'Shell-раннер компаньона недоступний сторінкам — запускайте shell-клітинки з CLI компаньона.',
  'vi': 'Trình chạy shell của companion không lộ cho trang — chạy ô shell từ CLI của companion.',
  'zh-CN': '伴生进程的 shell 运行器不向页面开放 — 请从伴生 CLI 运行 shell 单元格。',
  'zh-TW': '伴隨程式的 shell 執行器不向頁面開放 — 請從伴隨 CLI 執行 shell 儲存格。',
 },
}

LOCALES = sorted(glob.glob('packages/extension/src/locales/*/messages.po'))
pat = re.compile(r'(msgid "((?:[^"\\]|\\.)+)"\n)msgstr ""\n', re.M)
filled = 0
for path in LOCALES:
    loc = path.split('/')[-2]
    src = open(path, encoding='utf-8').read()

    def repl(m: re.Match) -> str:
        global filled
        msgid = m.group(2)
        table = T.get(msgid)
        if table is None:
            return m.group(0)
        filled += 1
        return m.group(1) + 'msgstr ' + '"' + table[loc].replace('\\', '\\\\').replace('"', '\\"') + '"\n'

    out = pat.sub(repl, src)
    open(path, 'w', encoding='utf-8').write(out)
print('filled', filled, 'msgstr entries across', len(LOCALES), 'locales')
