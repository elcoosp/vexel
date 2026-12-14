#!/usr/bin/env python3
"""M126 — fill the new usage-insights strings in every locale catalog (the
M110/M122/M124 fill-script pattern). Placeholders are kept verbatim; en
fills from the msgid itself."""

import re
import sys

LOCALES = [
    'ar', 'cs', 'de', 'en', 'es', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko',
    'nl', 'pl', 'pt-BR', 'pt-PT', 'ru', 'sv', 'th', 'tr', 'uk', 'vi',
    'zh-CN', 'zh-TW',
]

# msgid → {locale: translation}
T = {
    'Copy your usage stats as JSON to the clipboard': {
        'ar': 'انسخ إحصاءات الاستخدام الخاصة بك بصيغة JSON إلى الحافظة',
        'cs': 'Zkopírujte své statistiky použití jako JSON do schránky',
        'de': 'Deine Nutzungsstatistiken als JSON in die Zwischenablage kopieren',
        'es': 'Copia tus estadísticas de uso como JSON al portapapeles',
        'fr': "Copier vos statistiques d'utilisation en JSON dans le presse-papiers",
        'he': 'העתקת נתוני השימוש שלך כ-JSON ללוח',
        'hi': 'अपने उपयोग आंकड़े JSON के रूप में क्लिपबोर्ड पर कॉपी करें',
        'id': 'Salin statistik penggunaan Anda sebagai JSON ke papan klip',
        'it': 'Copia le tue statistiche di utilizzo come JSON negli appunti',
        'ja': '使用統計を JSON としてクリップボードにコピー',
        'ko': '사용 통계를 JSON으로 클립보드에 복사',
        'nl': 'Kopieer je gebruiksstatistieken als JSON naar het klembord',
        'pl': 'Skopiuj statystyki użycia jako JSON do schowka',
        'pt-BR': 'Copie suas estatísticas de uso como JSON para a área de transferência',
        'pt-PT': 'Copie as suas estatísticas de utilização como JSON para a área de transferência',
        'ru': 'Скопировать статистику использования в буфер обмена (JSON)',
        'sv': 'Kopiera dina användningsstatistik som JSON till urklipp',
        'th': 'คัดลอกสถิติการใช้งานของคุณเป็น JSON ไปยังคลิปบอร์ด',
        'tr': 'Kullanım istatistiklerinizi JSON olarak panoya kopyalayın',
        'uk': 'Скопіювати статистику використання в буфер обміну (JSON)',
        'vi': 'Sao chép số liệu sử dụng của bạn dưới dạng JSON vào bảng tạm',
        'zh-CN': '将你的使用统计以 JSON 复制到剪贴板',
        'zh-TW': '將你的使用統計以 JSON 複製到剪貼簿',
    },
    'Could not wipe the counters.': {
        'ar': 'تعذّر مسح العدادات.',
        'cs': 'Čítače se nepodařilo vymazat.',
        'de': 'Die Zähler konnten nicht gelöscht werden.',
        'es': 'No se pudieron borrar los contadores.',
        'fr': 'Impossible de réinitialiser les compteurs.',
        'he': 'לא ניתן היה למחוק את המונים.',
        'hi': 'काउंटर मिटाए नहीं जा सके।',
        'id': 'Tidak dapat menghapus penghitung.',
        'it': 'Impossibile cancellare i contatori.',
        'ja': 'カウンターを消去できませんでした。',
        'ko': '카운터를 지울 수 없습니다.',
        'nl': 'De tellers konden niet gewist worden.',
        'pl': 'Nie udało się wyczyścić liczników.',
        'pt-BR': 'Não foi possível limpar os contadores.',
        'pt-PT': 'Não foi possível limpar os contadores.',
        'ru': 'Не удалось очистить счётчики.',
        'sv': 'Kunde inte räknarna.',
        'th': 'ไม่สามารถล้างตัวนับได้',
        'tr': 'Sayaçlar silinemedi.',
        'uk': 'Не вдалося очистити лічильники.',
        'vi': 'Không thể xoá bộ đếm.',
        'zh-CN': '无法清空计数器。',
        'zh-TW': '無法清空計數器。',
    },
    'Counters wiped.': {
        'ar': 'تم مسح العدادات.',
        'cs': 'Čítače byly vymazány.',
        'de': 'Zähler gelöscht.',
        'es': 'Contadores borrados.',
        'fr': 'Compteurs réinitialisés.',
        'he': 'המונים נמחקו.',
        'hi': 'काउंटर मिटा दिए गए।',
        'id': 'Penghitung dihapus.',
        'it': 'Contatori cancellati.',
        'ja': 'カウンターを消去しました。',
        'ko': '카운터를 지웠습니다.',
        'nl': 'Tellers gewist.',
        'pl': 'Liczniki wyczyszczone.',
        'pt-BR': 'Contadores limpos.',
        'pt-PT': 'Contadores limpos.',
        'ru': 'Счётчики очищены.',
        'sv': 'Räknarna rensade.',
        'th': 'ล้างตัวนับแล้ว',
        'tr': 'Sayaçlar silindi.',
        'uk': 'Лічильники очищено.',
        'vi': 'Đã xoá bộ đếm.',
        'zh-CN': '计数器已清空。',
        'zh-TW': '計數器已清空。',
    },
    'Export stats': {
        'ar': 'تصدير الإحصاءات', 'cs': 'Exportovat statistiky',
        'de': 'Statistiken exportieren', 'es': 'Exportar estadísticas',
        'fr': 'Exporter les statistiques', 'he': 'ייצוא נתונים',
        'hi': 'आंकड़े निर्यात करें', 'id': 'Ekspor statistik',
        'it': 'Esporta statistiche', 'ja': '統計をエクスポート',
        'ko': '통계 내보내기', 'nl': 'Statistieken exporteren',
        'pl': 'Eksportuj statystyki', 'pt-BR': 'Exportar estatísticas',
        'pt-PT': 'Exportar estatísticas', 'ru': 'Экспорт статистики',
        'sv': 'Exportera statistik', 'th': 'ส่งออกสถิติ',
        'tr': 'İstatistikleri dışa aktar', 'uk': 'Експорт статистики',
        'vi': 'Xuất số liệu', 'zh-CN': '导出统计', 'zh-TW': '匯出統計',
    },
    'Insights': {
        'ar': 'الرؤى', 'cs': 'Přehledy', 'de': 'Einblicke', 'es': 'Perspectivas',
        'fr': 'Analyses', 'he': 'תובנות', 'hi': 'इनसाइट्स', 'id': 'Wawasan',
        'it': 'Analisi', 'ja': 'インサイト', 'ko': '인사이트', 'nl': 'Inzichten',
        'pl': 'Analizy', 'pt-BR': 'Análises', 'pt-PT': 'Análises',
        'ru': 'Аналитика', 'sv': 'Insikter', 'th': 'ข้อมูลเชิงลึก',
        'tr': 'Öngörüler', 'uk': 'Аналітика', 'vi': 'Phân tích',
        'zh-CN': '洞察', 'zh-TW': '洞察',
    },
    'Large attachment': {
        'ar': 'مرفق كبير', 'cs': 'Velká příloha', 'de': 'Großer Anhang',
        'es': 'Adjunto grande', 'fr': 'Pièce jointe volumineuse', 'he': 'קובץ מצורף גדול',
        'hi': 'बड़ा अनुलग्नक', 'id': 'Lampiran besar', 'it': 'Allegato grande',
        'ja': '大きな添付', 'ko': '큰 첨부 파일', 'nl': 'Grote bijlage',
        'pl': 'Duży załącznik', 'pt-BR': 'Anexo grande', 'pt-PT': 'Anexo grande',
        'ru': 'Большое вложение', 'sv': 'Stor bilaga', 'th': 'ไฟล์แนบขนาดใหญ่',
        'tr': 'Büyük ek', 'uk': 'Велике вкладення', 'vi': 'Đính kèm lớn',
        'zh-CN': '大附件', 'zh-TW': '大附件',
    },
    'Local-only usage of Vexel features on this device — nothing leaves it.': {
        'ar': 'استخدام ميزات Vexel على هذا الجهاز فقط — لا شيء يخرج منه.',
        'cs': 'Používání funkcí Vexel pouze na tomto zařízení — nic neopouští zařízení.',
        'de': 'Nutzung der Vexel-Funktionen nur auf diesem Gerät — nichts verlässt es.',
        'es': 'Uso de las funciones de Vexel solo en este dispositivo — nada sale de él.',
        'fr': 'Utilisation des fonctions Vexel sur cet appareil uniquement — rien ne le quitte.',
        'he': 'שימוש בתכונות Vexel במכשיר זה בלבד — שום דבר לא יוצא ממנו.',
        'hi': 'इस डिवाइस पर Vexel सुविधाओं का उपयोग — कुछ भी बाहर नहीं जाता।',
        'id': 'Penggunaan fitur Vexel hanya di perangkat ini — tidak ada yang keluar.',
        'it': 'Utilizzo delle funzioni di Vexel solo su questo dispositivo — nulla lo lascia.',
        'ja': 'このデバイス上での Vexel 機能の使用のみ — データは一切外に出ません。',
        'ko': '이 기기에서만 Vexel 기능 사용 기록 — 어떤 데이터도 기기를 벗어나지 않습니다.',
        'nl': 'Gebruik van Vexel-functies alleen op dit apparaat — niets verlaat het.',
        'pl': 'Użycie funkcji Vexel tylko na tym urządzeniu — nic z niego nie wychodzi.',
        'pt-BR': 'Uso dos recursos do Vexel apenas neste dispositivo — nada sai dele.',
        'pt-PT': 'Utilização das funções do Vexel apenas neste dispositivo — nada sai dele.',
        'ru': 'Использование функций Vexel только на этом устройстве — ничего не покидает его.',
        'sv': 'Användning av Vexels funktioner endast på denna enhet — inget lämnar den.',
        'th': 'การใช้ฟีเจอร์ Vexel บนอุปกรณ์นี้เท่านั้น — ไม่มีข้อมูลออกจากอุปกรณ์',
        'tr': 'Vexel özelliklerinin bu cihazdaki kullanımı — hiçbir veri dışarı çıkmaz.',
        'uk': 'Використання функцій Vexel лише на цьому пристрої — ніщо не покидає його.',
        'vi': 'Chỉ theo dõi việc dùng tính năng Vexel trên thiết bị này — không gì rời khỏi thiết bị.',
        'zh-CN': '仅在本设备上记录 Vexel 功能的使用 — 任何数据都不会离开设备。',
        'zh-TW': '僅在本裝置上記錄 Vexel 功能的使用 — 任何資料都不會離開裝置。',
    },
    'Manage skills': {
        'ar': 'إدارة المهارات', 'cs': 'Spravovat dovednosti', 'de': 'Skills verwalten',
        'es': 'Gestionar habilidades', 'fr': 'Gérer les skills', 'he': 'ניהול מיומנויות',
        'hi': 'स्किल प्रबंधित करें', 'id': 'Kelola skill', 'it': 'Gestisci skill',
        'ja': 'スキルを管理', 'ko': '스킬 관리', 'nl': 'Skills beheren',
        'pl': 'Zarządzaj skillami', 'pt-BR': 'Gerenciar skills',
        'pt-PT': 'Gerir skills', 'ru': 'Управление навыками', 'sv': 'Hantera skills',
        'th': 'จัดการสกิล', 'tr': 'Yetenekleri yönet', 'uk': 'Керування навичками',
        'vi': 'Quản lý skill', 'zh-CN': '管理技能', 'zh-TW': '管理技能',
    },
    "No insights yet — the cards appear as you use Vexel's features.": {
        'ar': 'لا توجد رؤى بعد — تظهر البطاقات أثناء استخدامك لميزات Vexel.',
        'cs': 'Zatím žádné přehledy — karty se objeví, jak budete Vexel používat.',
        'de': 'Noch keine Einblicke — die Karten erscheinen mit der Nutzung von Vexel.',
        'es': 'Aún no hay perspectivas — las tarjetas aparecen al usar las funciones de Vexel.',
        'fr': "Pas encore d'analyses — les cartes apparaissent en utilisant les fonctions de Vexel.",
        'he': 'אין עדיין תובנות — הכרטיסים מופיעים ככל שמשתמשים בתכונות Vexel.',
        'hi': 'अभी कोई इनसाइट नहीं — Vexel का उपयोग करने पर कार्ड दिखाई देंगे।',
        'id': 'Belum ada wawasan — kartu muncul saat Anda memakai fitur Vexel.',
        'it': 'Nessuna analisi — le schede appaiono usando le funzioni di Vexel.',
        'ja': 'まだインサイトはありません — Vexel を使うとカードが現れます。',
        'ko': '아직 인사이트가 없습니다 — Vexel 기능을 사용하면 카드가 나타납니다.',
        'nl': 'Nog geen inzichten — de kaarten verschijnen naarmate je Vexel gebruikt.',
        'pl': 'Jeszcze bez analiz — karty pojawiają się w miarę używania Vexela.',
        'pt-BR': 'Ainda sem análises — os cartões aparecem conforme você usa o Vexel.',
        'pt-PT': 'Ainda sem análises — os cartões aparecem à medida que usa as funções do Vexel.',
        'ru': 'Аналитики пока нет — карточки появляются по мере использования Vexel.',
        'sv': 'Inga insikter ännu — korten visas när du använder Vexels funktioner.',
        'th': 'ยังไม่มีข้อมูลเชิงลึก — การ์ดจะปรากฏเมื่อคุณใช้งานฟีเจอร์ของ Vexel',
        'tr': 'Henüz öngörü yok — Vexel özelliklerini kullandıkça kartlar görünür.',
        'uk': 'Аналітики поки немає — картки з\u2019являються в міру використання Vexel.',
        'vi': 'Chưa có phân tích — thẻ sẽ xuất hiện khi bạn dùng các tính năng của Vexel.',
        'zh-CN': '暂无洞察 — 随着使用 Vexel 功能，卡片会逐渐出现。',
        'zh-TW': '暫無洞察 — 隨著使用 Vexel 功能，卡片會逐漸出現。',
    },
    'Record it as a skill': {
        'ar': 'سجّلها كمهارة', 'cs': 'Uložit jako dovednost', 'de': 'Als Skill aufnehmen',
        'es': 'Registrarla como habilidad', 'fr': 'Lenregistrer comme skill',
        'he': 'רישום כמיומנות', 'hi': 'इसे स्किल के रूप में दर्ज करें',
        'id': 'Catat sebagai skill', 'it': 'Registra come skill',
        'ja': 'スキルとして記録', 'ko': '스킬로 기록하기', 'nl': 'Als skill opnemen',
        'pl': 'Zapisz jako skill', 'pt-BR': 'Registrar como skill',
        'pt-PT': 'Registar como skill', 'ru': 'Записать как навык',
        'sv': 'Spara som skill', 'th': 'บันทึกเป็นสกิล',
        'tr': 'Yetenek olarak kaydet', 'uk': 'Записати як навичку',
        'vi': 'Lưu thành skill', 'zh-CN': '记录为技能', 'zh-TW': '記錄為技能',
    },
    'Repeated step': {
        'ar': 'خطوة متكررة', 'cs': 'Opakovaný krok', 'de': 'Wiederholter Schritt',
        'es': 'Paso repetido', 'fr': 'Étape répétée', 'he': 'שלב חוזר',
        'hi': 'दोहराया गया चरण', 'id': 'Langkah berulang', 'it': 'Passo ripetuto',
        'ja': '繰り返している手順', 'ko': '반복되는 단계', 'nl': 'Herhaalde stap',
        'pl': 'Powtarzany krok', 'pt-BR': 'Passo repetido',
        'pt-PT': 'Passo repetido', 'ru': 'Повторяющийся шаг',
        'sv': 'Upprepad steg', 'th': 'ขั้นตอนที่ทำซ้ำ',
        'tr': 'Tekrarlanan adım', 'uk': 'Повторюваний крок',
        'vi': 'Bước lặp lại', 'zh-CN': '重复步骤', 'zh-TW': '重複步驟',
    },
    'Reset all counters': {
        'ar': 'إعادة تعيين كل العدادات', 'cs': 'Vymazat všechny čítače',
        'de': 'Alle Zähler zurücksetzen', 'es': 'Restablecer todos los contadores',
        'fr': 'Réinitialiser tous les compteurs', 'he': 'איפוס כל המונים',
        'hi': 'सभी काउंटर रीसेट करें', 'id': 'Atur ulang semua penghitung',
        'it': 'Azzera tutti i contatori', 'ja': 'すべてのカウンターをリセット',
        'ko': '모든 카운터 초기화', 'nl': 'Alle tellers wissen',
        'pl': 'Wyczyść wszystkie liczniki', 'pt-BR': 'Limpar todos os contadores',
        'pt-PT': 'Limpar todos os contadores', 'ru': 'Сбросить все счётчики',
        'sv': 'Rensa alla räknare', 'th': 'รีเซ็ตตัวนับทั้งหมด',
        'tr': 'Tüm sayaçları sıfırla', 'uk': 'Скинути всі лічильники',
        'vi': 'Xoá tất cả bộ đếm', 'zh-CN': '清空所有计数器', 'zh-TW': '清空所有計數器',
    },
    'Review attachments': {
        'ar': 'مراجعة المرفقات', 'cs': 'Zkontrolovat přílohy', 'de': 'Anhänge prüfen',
        'es': 'Revisar adjuntos', 'fr': 'Vérifier les pièces jointes', 'he': 'סקירת הקבצים המצורפים',
        'hi': 'अनुलग्नक समीक्षा करें', 'id': 'Tinjau lampiran', 'it': 'Rivedi allegati',
        'ja': '添付を確認', 'ko': '첨부 검토', 'nl': 'Bijlagen bekijken',
        'pl': 'Sprawdź załączniki', 'pt-BR': 'Revisar anexos',
        'pt-PT': 'Rever anexos', 'ru': 'Проверить вложения',
        'sv': 'Granska bilagor', 'th': 'ตรวจทานไฟล์แนบ',
        'tr': 'Ekleri incele', 'uk': 'Перевірити вкладення',
        'vi': 'Xem lại tệp đính kèm', 'zh-CN': '检查附件', 'zh-TW': '檢查附件',
    },
    'Stats copied to the clipboard as JSON.': {
        'ar': 'تم نسخ الإحصاءات إلى الحافظة بصيغة JSON.',
        'cs': 'Statistiky byly zkopírovány do schránky jako JSON.',
        'de': 'Statistiken als JSON in die Zwischenablage kopiert.',
        'es': 'Estadísticas copiadas al portapapeles como JSON.',
        'fr': 'Statistiques copiées dans le presse-papiers en JSON.',
        'he': 'הנתונים הועתקו ללוח כ-JSON.',
        'hi': 'आंकड़े JSON के रूप में क्लिपबोर्ड पर कॉपी हो गए।',
        'id': 'Statistik disalin ke papan klip sebagai JSON.',
        'it': 'Statistiche copiate negli appunti come JSON.',
        'ja': '統計を JSON としてクリップボードにコピーしました。',
        'ko': '통계를 JSON으로 클립보드에 복사했습니다.',
        'nl': 'Statistieken als JSON naar het klembord gekopieerd.',
        'pl': 'Statystyki skopiowane do schowka jako JSON.',
        'pt-BR': 'Estatísticas copiadas para a área de transferência como JSON.',
        'pt-PT': 'Estatísticas copiadas para a área de transferência como JSON.',
        'ru': 'Статистика скопирована в буфер обмена в формате JSON.',
        'sv': 'Statistiken kopierad till urklipp som JSON.',
        'th': 'คัดลอกสถิติไปยังคลิปบอร์ดเป็น JSON แล้ว',
        'tr': 'İstatistikler JSON olarak panoya kopyalandı.',
        'uk': 'Статистику скопійовано в буфер обміну у форматі JSON.',
        'vi': 'Đã sao chép số liệu vào bảng tạm dưới dạng JSON.',
        'zh-CN': '统计已以 JSON 复制到剪贴板。',
        'zh-TW': '統計已以 JSON 複製到剪貼簿。',
    },
    'Unused skill': {
        'ar': 'مهارة غير مستخدمة', 'cs': 'Nepoužívaná dovednost', 'de': 'Ungenutzter Skill',
        'es': 'Habilidad sin uso', 'fr': 'Skill inutilisé', 'he': 'מיומנות שאינה בשימוש',
        'hi': 'अप्रयुक्त स्किल', 'id': 'Skill tak terpakai', 'it': 'Skill inutilizzata',
        'ja': '使っていないスキル', 'ko': '사용하지 않는 스킬', 'nl': 'Ongebruikte skill',
        'pl': 'Nieużywany skill', 'pt-BR': 'Skill sem uso',
        'pt-PT': 'Skill sem utilização', 'ru': 'Неиспользуемый навык',
        'sv': 'Oanvänd skill', 'th': 'สกิลที่ไม่ได้ใช้',
        'tr': 'Kullanılmayan yetenek', 'uk': 'Невикористана навичка',
        'vi': 'Skill không dùng', 'zh-CN': '未使用的技能', 'zh-TW': '未使用的技能',
    },
    'Usage insights': {
        'ar': 'رؤى الاستخدام', 'cs': 'Přehled použití', 'de': 'Nutzungseinblicke',
        'es': 'Perspectivas de uso', 'fr': "Analyses d'utilisation", 'he': 'תובנות שימוש',
        'hi': 'उपयोग इनसाइट्स', 'id': 'Wawasan penggunaan', 'it': 'Analisi di utilizzo',
        'ja': '使用インサイト', 'ko': '사용 인사이트', 'nl': 'Gebruiksinzichten',
        'pl': 'Analiza użycia', 'pt-BR': 'Análises de uso',
        'pt-PT': 'Análises de utilização', 'ru': 'Аналитика использования',
        'sv': 'Användningsinsikter', 'th': 'ข้อมูลเชิงลึกการใช้งาน',
        'tr': 'Kullanım öngörüleri', 'uk': 'Аналітика використання',
        'vi': 'Phân tích sử dụng', 'zh-CN': '使用洞察', 'zh-TW': '使用洞察',
    },
    'Usage insights panel opened': {
        'ar': 'تم فتح لوحة رؤى الاستخدام',
        'cs': 'Panel přehledu použití otevřen',
        'de': 'Nutzungseinblicke-Panel geöffnet',
        'es': 'Panel de perspectivas de uso abierto',
        'fr': "Panneau d'analyses d'utilisation ouvert",
        'he': 'לוח תובנות השימוש נפתח',
        'hi': 'उपयोग इनसाइट्स पैनल खुल गया',
        'id': 'Panel wawasan penggunaan dibuka',
        'it': 'Pannello di analisi di utilizzo aperto',
        'ja': '使用インサイトパネルを開きました',
        'ko': '사용 인사이트 패널이 열렸습니다',
        'nl': 'Gebruiksinzichten-paneel geopend',
        'pl': 'Panel analizy użycia otwarty',
        'pt-BR': 'Painel de análises de uso aberto',
        'pt-PT': 'Painel de análises de utilização aberto',
        'ru': 'Панель аналитики использования открыта',
        'sv': 'Användningsinsikter-panelen öppnad',
        'th': 'เปิดแผงข้อมูลเชิงลึกการใช้งานแล้ว',
        'tr': 'Kullanım öngörüleri paneli açıldı',
        'uk': 'Панель аналітики використання відкрито',
        'vi': 'Đã mở bảng phân tích sử dụng',
        'zh-CN': '已打开使用洞察面板',
        'zh-TW': '已開啟使用洞察面板',
    },
    'Wipe all usage counters on this device': {
        'ar': 'مسح كل عدادات الاستخدام على هذا الجهاز',
        'cs': 'Vymazat všechny čítače použití na tomto zařízení',
        'de': 'Alle Nutzungszähler auf diesem Gerät löschen',
        'es': 'Borrar todos los contadores de uso en este dispositivo',
        'fr': "Réinitialiser tous les compteurs d'utilisation sur cet appareil",
        'he': 'מחיקת כל מוני השימוש במכשיר זה',
        'hi': 'इस डिवाइस पर सभी उपयोग काउंटर मिटाएँ',
        'id': 'Hapus semua penghitung penggunaan di perangkat ini',
        'it': 'Cancella tutti i contatori di utilizzo su questo dispositivo',
        'ja': 'このデバイス上のすべての使用カウンターを消去',
        'ko': '이 기기의 모든 사용 카운터 지우기',
        'nl': 'Alle gebruiksteller op dit apparaat wissen',
        'pl': 'Wyczyść wszystkie liczniki użycia na tym urządzeniu',
        'pt-BR': 'Limpar todos os contadores de uso neste dispositivo',
        'pt-PT': 'Limpar todos os contadores de utilização neste dispositivo',
        'ru': 'Очистить все счётчики использования на этом устройстве',
        'sv': 'Rensa alla användningsräknare på denna enhet',
        'th': 'ล้างตัวนับการใช้งานทั้งหมดบนอุปกรณ์นี้',
        'tr': 'Bu cihazdaki tüm kullanım sayaçlarını sil',
        'uk': 'Очистити всі лічильники використання на цьому пристрої',
        'vi': 'Xoá tất cả bộ đếm sử dụng trên thiết bị này',
        'zh-CN': '清空本设备上的所有使用计数器',
        'zh-TW': '清空本裝置上的所有使用計數器',
    },
}

ENTRY = re.compile(r'(msgid "((?:[^"\\]|\\.)*)"\n)msgstr ""\n')


def po_escape(text: str) -> str:
    return text.replace('\\', '\\\\').replace('"', '\\"')


def main() -> int:
    base = 'packages/extension/src/locales'
    total_filled = 0
    problems: list[str] = []
    for locale in LOCALES:
        path = f'{base}/{locale}/messages.po'
        raw = open(path, encoding='utf-8').read()

        def repl(match: re.Match[str]) -> str:
            nonlocal total_filled
            msgid = match.group(2)
            if msgid == '':
                return match.group(0)  # the PO header
            if locale == 'en':
                translation = msgid
            else:
                table = T.get(msgid)
                if table is None:
                    return match.group(0)
                translation = table.get(locale)
                if translation is None:
                    problems.append(f'{locale}: no entry for {msgid!r}')
                    return match.group(0)
            total_filled += 1
            return match.group(1) + 'msgstr "' + po_escape(translation) + '"\n'

        raw = ENTRY.sub(repl, raw)
        open(path, 'w', encoding='utf-8').write(raw)
    print(f'filled {total_filled} msgstr entries')
    for problem in problems:
        print('PROBLEM:', problem)
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
