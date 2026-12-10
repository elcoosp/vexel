#!/usr/bin/env python3
"""Fill the M188 strings into all non-en locale catalogs.

Covers every msgid the M188 drift-patch work added: the options dashboard
(section title, sub copy, Check/Rollback actions, the status line's
channel state / active revision / verdict / next-check fragments) and the
two schema field labels. Parses .po entries as blank-line-separated
blocks (robust to multi-line msgids) and replaces empty msgstr blocks for
known msgids, preserving the ICU placeholders ({0} {1} {state}) verbatim.

Exits 1 unless every locale got translations for the full table (19
entries x 23 locales = 437 fills, matching the `lingui check missing`
delta this milestone introduced).
"""
import sys
from pathlib import Path

LOCALES = [
    'ar', 'cs', 'de', 'es', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko', 'nl',
    'pl', 'pt-BR', 'pt-PT', 'ru', 'sv', 'th', 'tr', 'uk', 'vi', 'zh-CN', 'zh-TW',
]
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

# The 19 msgids the M188 surfaces added, translated per locale. Placeholders
# stay verbatim; the em dash and middle dot copy the source typography.
T = {
'"Channel {state} (opt-in)"': {
 'ar': 'القناة {state} (اختيارية)', 'cs': 'Kanál {state} (volitelný)',
 'de': 'Kanal {state} (Opt-in)', 'es': 'Canal {state} (opcional)',
 'fr': 'Canal {state} (opt-in)', 'he': 'הערוץ {state} (על בסיס הסכמה)',
 'hi': 'चैनल {state} (ऑप्ट-इन)', 'id': 'Kanal {state} (opt-in)',
 'it': 'Canale {state} (opt-in)', 'ja': 'チャネル {state}（オプトイン）',
 'ko': '채널 {state} (옵트인)', 'nl': 'Kanaal {state} (opt-in)',
 'pl': 'Kanał {state} (opt-in)', 'pt-BR': 'Canal {state} (opcional)',
 'pt-PT': 'Canal {state} (opcional)', 'ru': 'Канал {state} (по согласию)',
 'sv': 'Kanal {state} (opt-in)', 'th': 'ช่องทาง {state} (สมัครเข้าใช้)',
 'tr': 'Kanal {state} (opt-in)', 'uk': 'Канал {state} (за згодою)',
 'vi': 'Kênh {state} (chọn tham gia)', 'zh-CN': '渠道 {state}（需主动开启）',
 'zh-TW': '渠道 {state}（需主動開啟）'},
'"Patch feed URL"': {
 'ar': 'عنوان URL لمصدر التصحيحات', 'cs': 'URL zdroje záplat',
 'de': 'URL des Patch-Feeds', 'es': 'URL del canal de parches',
 'fr': 'URL du flux de correctifs', 'he': 'כתובת הזנת התיקונים',
 'hi': 'पैच फ़ीड URL', 'id': 'URL umpan patch',
 'it': 'URL del feed di patch', 'ja': 'パッチフィードのURL',
 'ko': '패치 피드 URL', 'nl': 'URL van de patchfeed',
 'pl': 'Adres URL kanała poprawek', 'pt-BR': 'URL do canal de patches',
 'pt-PT': 'URL do feed de correções', 'ru': 'URL канала исправлений',
 'sv': 'URL för patchflödet', 'th': 'URL ของฟีดแพตช์',
 'tr': 'Yama akışı URL\'si', 'uk': 'URL канала виправлень',
 'vi': 'URL nguồn vá', 'zh-CN': '补丁源 URL',
 'zh-TW': '修補來源 URL'},
'"Rejected: {0} — {1}"': {
 'ar': 'مرفوض: {0} — {1}', 'cs': 'Odmítnuto: {0} — {1}',
 'de': 'Abgelehnt: {0} — {1}', 'es': 'Rechazado: {0} — {1}',
 'fr': 'Refusé : {0} — {1}', 'he': 'נדחה: {0} — {1}',
 'hi': 'अस्वीकृत: {0} — {1}', 'id': 'Ditolak: {0} — {1}',
 'it': 'Rifiutato: {0} — {1}', 'ja': '拒否されました: {0} — {1}',
 'ko': '거부됨: {0} — {1}', 'nl': 'Geweigerd: {0} — {1}',
 'pl': 'Odrzucono: {0} — {1}', 'pt-BR': 'Rejeitado: {0} — {1}',
 'pt-PT': 'Recusado: {0} — {1}', 'ru': 'Отклонено: {0} — {1}',
 'sv': 'Avvisad: {0} — {1}', 'th': 'ปฏิเสธ: {0} — {1}',
 'tr': 'Reddedildi: {0} — {1}', 'uk': 'Відхилено: {0} — {1}',
 'vi': 'Bị từ chối: {0} — {1}', 'zh-CN': '已拒绝：{0} — {1}',
 'zh-TW': '已拒絕：{0} — {1}'},
'"Roll back"': {
 'ar': 'تراجع', 'cs': 'Vrátit zpět',
 'de': 'Zurückrollen', 'es': 'Revertir',
 'fr': 'Restaurer', 'he': 'החזר לאחור',
 'hi': 'रोल बैक करें', 'id': 'Kembalikan',
 'it': 'Ripristina', 'ja': 'ロールバック',
 'ko': '롤백', 'nl': 'Terugdraaien',
 'pl': 'Wycofaj', 'pt-BR': 'Reverter',
 'pt-PT': 'Reverter', 'ru': 'Откатить',
 'sv': 'Rulla tillbaka', 'th': 'ย้อนกลับ',
 'tr': 'Geri al', 'uk': 'Відкотити',
 'vi': 'Hoàn tác', 'zh-CN': '回滚',
 'zh-TW': '復原'},
'"Rollback refused: {0}"': {
 'ar': 'تم رفض التراجع: {0}', 'cs': 'Vrácení odmítnuto: {0}',
 'de': 'Zurückrollen abgelehnt: {0}', 'es': 'Reversión rechazada: {0}',
 'fr': 'Restauration refusée : {0}', 'he': 'ההחזר נדחה: {0}',
 'hi': 'रोल बैक अस्वीकृत: {0}', 'id': 'Pembatalan ditolak: {0}',
 'it': 'Ripristino rifiutato: {0}', 'ja': 'ロールバック拒否: {0}',
 'ko': '롤백 거부됨: {0}', 'nl': 'Terugdraaien geweigerd: {0}',
 'pl': 'Wycofanie odrzucone: {0}', 'pt-BR': 'Reversão recusada: {0}',
 'pt-PT': 'Reversão recusada: {0}', 'ru': 'Откат отклонён: {0}',
 'sv': 'Tillbakarullning avvisad: {0}', 'th': 'การย้อนกลับถูกปฏิเสธ: {0}',
 'tr': 'Geri alma reddedildi: {0}', 'uk': 'Відкат відхилено: {0}',
 'vi': 'Hoàn tác bị từ chối: {0}', 'zh-CN': '回滚被拒绝：{0}',
 'zh-TW': '復原被拒絕：{0}'},
'"Rolled back — {0}"': {
 'ar': 'تم التراجع — {0}', 'cs': 'Vráceno — {0}',
 'de': 'Zurückgerollt — {0}', 'es': 'Revertido — {0}',
 'fr': 'Restauré — {0}', 'he': 'הוחזר לאחור — {0}',
 'hi': 'रोल बैक हो गया — {0}', 'id': 'Dikembalikan — {0}',
 'it': 'Ripristinato — {0}', 'ja': 'ロールバックしました — {0}',
 'ko': '롤백됨 — {0}', 'nl': 'Teruggerold — {0}',
 'pl': 'Wycofano — {0}', 'pt-BR': 'Revertido — {0}',
 'pt-PT': 'Revertido — {0}', 'ru': 'Откачено — {0}',
 'sv': 'Rullat tillbaka — {0}', 'th': 'ย้อนกลับแล้ว — {0}',
 'tr': 'Geri alındı — {0}', 'uk': 'Відкотено — {0}',
 'vi': 'Đã hoàn tác — {0}', 'zh-CN': '已回滚 — {0}',
 'zh-TW': '已復原 — {0}'},
'"Selector hot-patches"': {
 'ar': 'التصحيحات السريعة للمحددات', 'cs': 'Hot-fixy selektorů',
 'de': 'Selektor-Hot-Patches', 'es': 'Parches rápidos de selectores',
 'fr': 'Correctifs rapides de sélecteurs', 'he': 'תיקונים מהירים לבוררים',
 'hi': 'सेलेक्टर हॉट-पैच', 'id': 'Hot-patch selektor',
 'it': 'Hot-patch dei selettori', 'ja': 'セレクターのホットパッチ',
 'ko': '셀렉터 핫패치', 'nl': 'Hotpatches voor selectors',
 'pl': 'Poprawki hot selektorów', 'pt-BR': 'Hot patches de seletores',
 'pt-PT': 'Correções rápidas de seletores', 'ru': 'Быстрые исправления селекторов',
 'sv': 'Snabbpatchar för selektorer', 'th': 'แพตช์ด่วนของตัวเลือก',
 'tr': 'Seçici hızlı yamaları', 'uk': 'Швидкі виправлення селекторів',
 'vi': 'Bản vá nhanh bộ chọn', 'zh-CN': '选择器热修补',
 'zh-TW': '選擇器熱修補'},
'"Signed selector hot-patches"': {
 'ar': 'التصحيحات السريعة الموقعة للمحددات', 'cs': 'Podepsané hot-fixy selektorů',
 'de': 'Signierte Selektor-Hot-Patches', 'es': 'Parches rápidos de selectores firmados',
 'fr': 'Correctifs rapides de sélecteurs signés', 'he': 'תיקונים מהירים חתומים לבוררים',
 'hi': 'हस्ताक्षरित सेलेक्टर हॉट-पैच', 'id': 'Hot-patch selektor bertanda tangan',
 'it': 'Hot-patch firmati dei selettori', 'ja': '署名済みセレクターホットパッチ',
 'ko': '서명된 셀렉터 핫패치', 'nl': 'Ondertekende hotpatches voor selectors',
 'pl': 'Podpisane poprawki hot selektorów', 'pt-BR': 'Hot patches de seletores assinados',
 'pt-PT': 'Correções rápidas de seletores assinadas', 'ru': 'Подписанные исправления селекторов',
 'sv': 'Signerade snabbpatchar för selektorer', 'th': 'แพตช์ด่วนของตัวเลือกที่ลงนาม',
 'tr': 'İmzalı seçici hızlı yamaları', 'uk': 'Підписані швидкі виправлення селекторів',
 'vi': 'Bản vá nhanh bộ chọn đã ký', 'zh-CN': '已签名的选择器热修补',
 'zh-TW': '已簽署的選擇器熱修補'},
'"Signed, data-only selector updates for site drift — off by default, verified against a pinned key, and the bundled selectors always work."': {
 'ar': 'تحديثات موقعة للبيانات فقط لمحددات الموقع عند تغيّره — معطلة افتراضياً، يتم التحقق منها بمفتاح مثبت، والمحددات المدمجة تعمل دائماً.',
 'cs': 'Podepsané, pouze-datové aktualizace selektorů při driftu webu — ve výchozím stavu vypnuté, ověřené pevným klíčem; vestavěné selektory vždy fungují.',
 'de': 'Signierte, rein datenbasierte Selektor-Updates gegen Site-Drift — standardmäßig aus, gegen einen gepinnten Schlüssel verifiziert; die gebündelten Selektoren funktionieren immer.',
 'es': 'Actualizaciones firmadas y solo de datos para los selectores ante cambios del sitio — desactivadas por defecto, verificadas con una clave fija; los selectores integrados siempre funcionan.',
 'fr': 'Mises à jour signées, données uniquement, pour les sélecteurs en cas de dérive du site — désactivées par défaut, vérifiées contre une clé épinglée ; les sélecteurs intégrés fonctionnent toujours.',
 'he': 'עדכוני בוררים חתומים, נתונים בלבד, נגד שינויי אתר — כבוי כברירת מחדל, מאומתים מול מפתח צבור, והבוררים המובנים תמיד עובדים.',
 'hi': 'साइट ड्रिफ्ट के लिए हस्ताक्षरित, केवल-डेटा सेलेक्टर अपडेट — डिफ़ॉल्ट रूप से बंद, एक पिन की गई कुंजी से सत्यापित, और बंडल किए गए सेलेक्टर हमेशा काम करते हैं।',
 'id': 'Pembaruan selektor bertanda tangan, hanya data, untuk drift situs — mati secara bawaan, diverifikasi terhadap kunci yang dipinkan, dan selektor bawaan selalu berfungsi.',
 'it': 'Aggiornamenti firmati, solo dati, dei selettori per la deriva del sito — disattivati per impostazione predefinita, verificati con una chiave fissata; i selettori integrati funzionano sempre.',
 'ja': 'サイトのドリフトに対する署名済み・データのみのセレクター更新 — 既定ではオフ、固定キーで検証され、バンドルされたセレクターは常に機能します。',
 'ko': '사이트 드리프트에 대응하는 서명된 데이터 전용 셀렉터 업데이트 — 기본적으로 꺼져 있고 고정 키로 검증되며 번들 셀렉터는 항상 작동합니다.',
 'nl': 'Ondertekende, alleen-data selector-updates voor site-drift — standaard uit, geverifieerd tegen een vastgepinde sleutel; de gebundelde selectors werken altijd.',
 'pl': 'Podpisane, wyłącznie danych aktualizacje selektorów przy dryfie witryny — domyślnie wyłączone, weryfikowane względem przypiętego klucza; wbudowane selektory zawsze działają.',
 'pt-BR': 'Atualizações assinadas, apenas de dados, para os seletores contra mudanças do site — desativadas por padrão, verificadas com uma chave fixada; os seletores integrados sempre funcionam.',
 'pt-PT': 'Atualizações assinadas, apenas de dados, para os seletores face à deriva do site — desativadas por predefinição, verificadas com uma chave afixada; os seletores integrados funcionam sempre.',
 'ru': 'Подписанные обновления селекторов (только данные) на случай дрейфа сайта — по умолчанию выключены, проверяются по закреплённому ключу; встроенные селекторы работают всегда.',
 'sv': 'Signerade, enbart data-selektoruppdateringar vid webbplatsdrift — av som standard, verifierade mot en fast nyckel; de medföljande selektorerna fungerar alltid.',
 'th': 'อัปเดตตัวเลือกแบบลงนามและเป็นข้อมูลเท่านั้นสำหรับการเปลี่ยนแปลงของไซต์ — ปิดอยู่ตามค่าเริ่มต้น ตรวจสอบด้วยคีย์ที่ปักหมุด และตัวเลือกในตัวใช้งานได้เสมอ',
 'tr': 'Site kaymasına karşı imzalı, yalnızca veri içeren seçici güncellemeleri — varsayılan olarak kapalı, sabitlenmiş bir anahtarla doğrulanır; paketlenmiş seçiciler her zaman çalışır.',
 'uk': 'Підписані оновлення селекторів (лише дані) на випадок дрейфу сайту — типово вимкнені, перевіряються закріпленим ключем; вбудовані селектори працюють завжди.',
 'vi': 'Cập nhật bộ chọn đã ký, chỉ gồm dữ liệu, cho trôi trang web — tắt theo mặc định, được xác minh bằng khóa ghim, và bộ chọn tích hợp luôn hoạt động.',
 'zh-CN': '针对站点漂移的已签名、纯数据选择器更新 — 默认关闭，使用固定密钥验证，内置选择器始终有效。',
 'zh-TW': '針對網站漂移的已簽署、純資料選擇器更新 — 預設關閉，使用固定金鑰驗證，內建選擇器始終有效。'},
'"The channel check failed — bundled selectors stay active."': {
 'ar': 'فشل فحص القناة — المحددات المدمجة تظل نشطة.',
 'cs': 'Ověření kanálu selhalo — vestavěné selektory zůstávají aktivní.',
 'de': 'Die Kanalprüfung ist fehlgeschlagen — die gebündelten Selektoren bleiben aktiv.',
 'es': 'La comprobación del canal falló — los selectores integrados siguen activos.',
 'fr': 'La vérification du canal a échoué — les sélecteurs intégrés restent actifs.',
 'he': 'בדיקת הערוץ נכשלה — הבוררים המובנים נשארים פעילים.',
 'hi': 'चैनल जाँच विफल हो गई — बंडल किए गए सेलेक्टर सक्रिय रहते हैं।',
 'id': 'Pemeriksaan kanal gagal — selektor bawaan tetap aktif.',
 'it': 'La verifica del canale non è riuscita — i selettori integrati restano attivi.',
 'ja': 'チャネルのチェックに失敗しました — バンドルされたセレクターは引き続き有効です。',
 'ko': '채널 확인에 실패했습니다 — 번들 셀렉터가 계속 활성 상태로 유지됩니다.',
 'nl': 'De kanaalcontrole is mislukt — de gebundelde selectors blijven actief.',
 'pl': 'Sprawdzenie kanału nie powiodło się — wbudowane selektory pozostają aktywne.',
 'pt-BR': 'A verificação do canal falhou — os seletores integrados permanecem ativos.',
 'pt-PT': 'A verificação do canal falhou — os seletores integrados permanecem ativos.',
 'ru': 'Проверка канала не удалась — встроенные селекторы остаются активными.',
 'sv': 'Kanal kontrollen misslyckades — de medföljande selektorerna förblir aktiva.',
 'th': 'การตรวจสอบช่องทางล้มเหลว — ตัวเลือกในตัวยังคงทำงาน',
 'tr': 'Kanal denetimi başarısız oldu — paketlenmiş seçiciler etkin kalır.',
 'uk': 'Перевірка канала не вдалася — вбудовані селектори залишаються активними.',
 'vi': 'Kiểm tra kênh thất bại — bộ chọn tích hợp vẫn hoạt động.',
 'zh-CN': '渠道检查失败 — 内置选择器保持有效。',
 'zh-TW': '渠道檢查失敗 — 內建選擇器保持有效。'},
'"The drift channel status is unavailable in this context."': {
 'ar': 'حالة قناة التصحيحات غير متوفرة في هذا السياق.',
 'cs': 'Stav kanálu záplat není v tomto kontextu dostupný.',
 'de': 'Der Status des Drift-Kanals ist in diesem Kontext nicht verfügbar.',
 'es': 'El estado del canal de parches no está disponible en este contexto.',
 'fr': "L'état du canal de correctifs n'est pas disponible dans ce contexte.",
 'he': 'מצב ערוץ התיקונים אינו זמין בהקשר זה.',
 'hi': 'इस संदर्भ में ड्रिफ्ट चैनल की स्थिति उपलब्ध नहीं है।',
 'id': 'Status kanal drift tidak tersedia dalam konteks ini.',
 'it': "Lo stato del canale di drift non è disponibile in questo contesto.",
 'ja': 'このコンテキストではドリフトチャネルの状態を取得できません。',
 'ko': '이 컨텍스트에서는 드리프트 채널 상태를 사용할 수 없습니다.',
 'nl': 'De status van het driftkanaal is in deze context niet beschikbaar.',
 'pl': 'Stan kanału dryfu jest niedostępny w tym kontekście.',
 'pt-BR': 'O status do canal de patches não está disponível neste contexto.',
 'pt-PT': 'O estado do canal de correções não está disponível neste contexto.',
 'ru': 'Состояние канала исправлений недоступно в этом контексте.',
 'sv': 'Statusen för driftkanalen är inte tillgänglig i detta sammanhang.',
 'th': 'สถานะช่องทางแพตช์ไม่พร้อมใช้งานในบริบทนี้',
 'tr': 'Kayma kanalının durumu bu bağlamda kullanılamıyor.',
 'uk': 'Стан канала виправлень недоступний у цьому контексті.',
 'vi': 'Trạng thái kênh vá không khả dụng trong ngữ cảnh này.',
 'zh-CN': '当前上下文中无法获取修补渠道的状态。',
 'zh-TW': '目前情境無法取得修補渠道的狀態。'},
'"The rollback failed — the applied patch stays recorded."': {
 'ar': 'فشل التراجع — التصحيح المطبق يبقى مسجلاً.',
 'cs': 'Vrácení selhalo — použitá záplata zůstává zaznamenána.',
 'de': 'Das Zurückrollen ist fehlgeschlagen — der angewandte Patch bleibt verzeichnet.',
 'es': 'La reversión falló — el parche aplicado sigue registrado.',
 'fr': "La restauration a échoué — le correctif appliqué reste enregistré.",
 'he': 'ההחזר נכשל — התיקון שהוחל נשאר רשום.',
 'hi': 'रोल बैक विफल हो गया — लागू किया गया पैच दर्ज रहता है।',
 'id': 'Pembatalan gagal — patch yang diterapkan tetap tercatat.',
 'it': 'Il ripristino non è riuscito — la patch applicata resta registrata.',
 'ja': 'ロールバックに失敗しました — 適用済みのパッチは記録に残ります。',
 'ko': '롤백에 실패했습니다 — 적용된 패치가 기록에 유지됩니다.',
 'nl': 'Het terugdraaien is mislukt — de toegepaste patch blijft geregistreerd.',
 'pl': 'Wycofanie nie powiodło się — zastosowana poprawka pozostaje odnotowana.',
 'pt-BR': 'A reversão falhou — o patch aplicado permanece registrado.',
 'pt-PT': 'A reversão falhou — a correção aplicada permanece registada.',
 'ru': 'Откат не удался — применённое исправление остаётся в записи.',
 'sv': 'Tillbakarullningen misslyckades — den tillämpade patchen finns kvar i protokollet.',
 'th': 'การย้อนกลับล้มเหลว — แพตช์ที่ใช้งานยังคงถูกบันทึก',
 'tr': 'Geri alma başarısız oldu — uygulanan yama kayıtlı kalır.',
 'uk': 'Відкат не вдався — застосоване виправлення залишається в записі.',
 'vi': 'Hoàn tác thất bại — bản vá đã áp dụng vẫn được ghi nhận.',
 'zh-CN': '回滚失败 — 已应用的补丁保留在记录中。',
 'zh-TW': '復原失敗 — 已套用的修補保留在記錄中。'},
'"Update applied: {0}"': {
 'ar': 'تم تطبيق التحديث: {0}', 'cs': 'Aktualizace použita: {0}',
 'de': 'Update angewandt: {0}', 'es': 'Actualización aplicada: {0}',
 'fr': 'Mise à jour appliquée : {0}', 'he': 'העדכון הוחל: {0}',
 'hi': 'अपडेट लागू किया गया: {0}', 'id': 'Pembaruan diterapkan: {0}',
 'it': 'Aggiornamento applicato: {0}', 'ja': '更新を適用しました: {0}',
 'ko': '업데이트 적용됨: {0}', 'nl': 'Update toegepast: {0}',
 'pl': 'Aktualizacja zastosowana: {0}', 'pt-BR': 'Atualização aplicada: {0}',
 'pt-PT': 'Atualização aplicada: {0}', 'ru': 'Обновление применено: {0}',
 'sv': 'Uppdatering tillämpad: {0}', 'th': 'ใช้การอัปเดตแล้ว: {0}',
 'tr': 'Güncelleme uygulandı: {0}', 'uk': 'Оновлення застосовано: {0}',
 'vi': 'Đã áp dụng cập nhật: {0}', 'zh-CN': '已应用更新：{0}',
 'zh-TW': '已套用更新：{0}'},
'"active patch revision {0}"': {
 'ar': 'نسخة التصحيح النشطة {0}', 'cs': 'aktivní revize záplaty {0}',
 'de': 'aktive Patch-Revision {0}', 'es': 'revisión del parche activo {0}',
 'fr': 'révision du correctif actif {0}', 'he': 'מהדורת התיקון הפעילה {0}',
 'hi': 'सक्रिय पैच रिवीज़न {0}', 'id': 'revisi patch aktif {0}',
 'it': 'revisione della patch attiva {0}', 'ja': '適用中のパッチリビジョン {0}',
 'ko': '활성 패치 리비전 {0}', 'nl': 'actieve patchrevisie {0}',
 'pl': 'aktywna rewizja poprawki {0}', 'pt-BR': 'revisão do patch ativo {0}',
 'pt-PT': 'revisão da correção ativa {0}', 'ru': 'активная ревизия исправления {0}',
 'sv': 'aktiv patchrevision {0}', 'th': 'รีวิชันแพตช์ที่ใช้งาน {0}',
 'tr': 'etkin yama revizyonu {0}', 'uk': 'активна ревізія виправлення {0}',
 'vi': 'bản vá đang hoạt động bản sửa đổi {0}', 'zh-CN': '活跃补丁版本 {0}',
 'zh-TW': '作用中的修補版本 {0}'},
'"bundled selectors (no patch applied)"': {
 'ar': 'المحددات المدمجة (لا تصحيح مطبق)', 'cs': 'vestavěné selektory (bez záplaty)',
 'de': 'gebündelte Selektoren (kein Patch angewandt)', 'es': 'selectores integrados (sin parche aplicado)',
 'fr': 'sélecteurs intégrés (aucun correctif appliqué)', 'he': 'בוררים מובנים (לא הוחל תיקון)',
 'hi': 'बंडल किए गए सेलेक्टर (कोई पैच लागू नहीं)', 'id': 'selektor bawaan (tidak ada patch diterapkan)',
 'it': 'selettori integrati (nessuna patch applicata)', 'ja': 'バンドルされたセレクター（パッチ未適用）',
 'ko': '번들 셀렉터 (적용된 패치 없음)', 'nl': 'gebundelde selectors (geen patch toegepast)',
 'pl': 'wbudowane selektory (brak zastosowanej poprawki)', 'pt-BR': 'seletores integrados (nenhum patch aplicado)',
 'pt-PT': 'seletores integrados (nenhuma correção aplicada)', 'ru': 'встроенные селекторы (исправление не применено)',
 'sv': 'medföljande selektorer (ingen patch tillämpad)', 'th': 'ตัวเลือกในตัว (ไม่มีแพตช์ที่ใช้งาน)',
 'tr': 'paketlenmiş seçiciler (uygulanmış yama yok)', 'uk': 'вбудовані селектори (виправлення не застосовано)',
 'vi': 'bộ chọn tích hợp (chưa áp dụng bản vá)', 'zh-CN': '内置选择器（未应用补丁）',
 'zh-TW': '內建選擇器（未套用修補）'},
'"last check: {0}"': {
 'ar': 'آخر فحص: {0}', 'cs': 'poslední ověření: {0}',
 'de': 'letzte Prüfung: {0}', 'es': 'última comprobación: {0}',
 'fr': 'dernière vérification : {0}', 'he': 'בדיקה אחרונה: {0}',
 'hi': 'अंतिम जाँच: {0}', 'id': 'pemeriksaan terakhir: {0}',
 'it': 'ultima verifica: {0}', 'ja': '最終チェック: {0}',
 'ko': '마지막 확인: {0}', 'nl': 'laatste controle: {0}',
 'pl': 'ostatnie sprawdzenie: {0}', 'pt-BR': 'última verificação: {0}',
 'pt-PT': 'última verificação: {0}', 'ru': 'последняя проверка: {0}',
 'sv': 'senaste kontroll: {0}', 'th': 'ตรวจสอบล่าสุด: {0}',
 'tr': 'son denetim: {0}', 'uk': 'остання перевірка: {0}',
 'vi': 'kiểm tra lần trước: {0}', 'zh-CN': '上次检查：{0}',
 'zh-TW': '上次檢查：{0}'},
'"last verdict: {0}"': {
 'ar': 'آخر نتيجة: {0}', 'cs': 'poslední verdikt: {0}',
 'de': 'letztes Urteil: {0}', 'es': 'último veredicto: {0}',
 'fr': 'dernier verdict : {0}', 'he': 'פסיקה אחרונה: {0}',
 'hi': 'अंतिम निर्णय: {0}', 'id': 'putusan terakhir: {0}',
 'it': 'ultimo verdetto: {0}', 'ja': '最終判定: {0}',
 'ko': '마지막 판정: {0}', 'nl': 'laatste uitspraak: {0}',
 'pl': 'ostatni werdykt: {0}', 'pt-BR': 'último veredito: {0}',
 'pt-PT': 'último veredito: {0}', 'ru': 'последний вердикт: {0}',
 'sv': 'senaste utlåtande: {0}', 'th': 'ผลการตัดสินล่าสุด: {0}',
 'tr': 'son karar: {0}', 'uk': 'останній вердикт: {0}',
 'vi': 'kết luận lần trước: {0}', 'zh-CN': '上次判定：{0}',
 'zh-TW': '上次判定：{0}'},
'"next check: {0}"': {
 'ar': 'الفحص التالي: {0}', 'cs': 'příští ověření: {0}',
 'de': 'nächste Prüfung: {0}', 'es': 'próxima comprobación: {0}',
 'fr': 'prochaine vérification : {0}', 'he': 'בדיקה הבאה: {0}',
 'hi': 'अगली जाँच: {0}', 'id': 'pemeriksaan berikutnya: {0}',
 'it': 'prossima verifica: {0}', 'ja': '次のチェック: {0}',
 'ko': '다음 확인: {0}', 'nl': 'volgende controle: {0}',
 'pl': 'następne sprawdzenie: {0}', 'pt-BR': 'próxima verificação: {0}',
 'pt-PT': 'próxima verificação: {0}', 'ru': 'следующая проверка: {0}',
 'sv': 'nästa kontroll: {0}', 'th': 'ตรวจสอบครั้งถัดไป: {0}',
 'tr': 'sonraki denetim: {0}', 'uk': 'наступна перевірка: {0}',
 'vi': 'kiểm tra lần tới: {0}', 'zh-CN': '下次检查：{0}',
 'zh-TW': '下次檢查：{0}'},
'"on"': {
 'ar': 'تشغيل', 'cs': 'zapnuto',
 'de': 'ein', 'es': 'activado',
 'fr': 'activé', 'he': 'פעיל',
 'hi': 'चालू', 'id': 'aktif',
 'it': 'attivo', 'ja': 'オン',
 'ko': '켜짐', 'nl': 'aan',
 'pl': 'włączony', 'pt-BR': 'ligado',
 'pt-PT': 'ligado', 'ru': 'включён',
 'sv': 'på', 'th': 'เปิด',
 'tr': 'açık', 'uk': 'увімкнено',
 'vi': 'bật', 'zh-CN': '开启',
 'zh-TW': '開啟'},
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
