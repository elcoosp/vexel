#!/usr/bin/env python3
"""M74/M75 — fill the new capability-policy and audit-log strings into
every locale catalog (the fill-m132 pattern). The three palette search
section labels ("Matches", "Symbols", "No search matches to attach")
surfaced by the same extract ride along (M72 drift). Placeholders {0}/{1}
verbatim."""
import re

LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW', 'it',
           'ru', 'tr', 'nl', 'pl', 'id', 'vi', 'th', 'ar', 'he', 'hi',
           'uk', 'sv', 'cs', 'pt-PT']

T = {
 'Activity log': {
  'de':'Aktivitätsprotokoll','es':'Registro de actividad','fr':'Journal d’activité','ja':'アクティビティ ログ','ko':'활동 로그','pt-BR':'Registro de atividades','zh-CN':'活动日志','zh-TW':'活動日誌',
  'it':'Registro attività','ru':'Журнал активности','tr':'Etkinlik günlüğü','nl':'Activiteitenlog','pl':'Dziennik aktywności','id':'Log aktivitas','vi':'Nhật ký hoạt động','th':'บันทึกกิจกรรม',
  'ar':'سجل النشاط','he':'יומן פעילות','hi':'गतिविधि लॉग','uk':'Журнал активності','sv':'Aktivitetslogg','cs':'Protokol aktivit','pt-PT':'Registo de atividades'},
 'All outcomes': {
  'de':'Alle Ergebnisse','es':'Todos los resultados','fr':'Tous les résultats','ja':'すべての結果','ko':'모든 결과','pt-BR':'Todos os resultados','zh-CN':'全部结果','zh-TW':'全部結果',
  'it':'Tutti gli esiti','ru':'Все результаты','tr':'Tüm sonuçlar','nl':'Alle uitkomsten','pl':'Wszystkie wyniki','id':'Semua hasil','vi':'Tất cả kết quả','th':'ทุกผลลัพธ์',
  'ar':'كل النتائج','he':'כל התוצאות','hi':'सभी परिणाम','uk':'Усі результати','sv':'Alla utfall','cs':'Všechny výsledky','pt-PT':'Todos os resultados'},
 'Capability decisions are managed by your organization\'s policy — prompts and remembered grants are disabled.': {
  'de':'Fähigkeitsentscheidungen werden durch die Richtlinie Ihrer Organisation verwaltet — Aufforderungen und gespeicherte Erteilungen sind deaktiviert.','es':'Las decisiones de capacidades las gestiona la política de su organización: las solicitudes y las concesiones recordadas están desactivadas.','fr':'Les décisions de capacités sont gérées par la stratégie de votre organisation — les invites et les autorisations mémorisées sont désactivées.','ja':'機能の許可は組織のポリシーで管理されています — プロンプトと記憶された許可は無効です。','ko':'기능 권한 결정은 조직의 정책이 관리합니다 — 프롬프트와 저장된 권한은 비활성화됩니다.','pt-BR':'As decisões de capacidades são gerenciadas pela política da sua organização — solicitações e concessões memorizadas estão desativadas.','zh-CN':'能力决策由您组织的策略管理 — 提示与已记住的授权均已停用。','zh-TW':'能力決策由您組織的原則管理 — 提示與已記住的授權皆已停用。',
  'it':'Le decisioni sulle capacità sono gestite dalla policy della tua organizzazione — prompt e concessioni memorizzate sono disattivate.','ru':'Решения о возможностях управляются политикой вашей организации — запросы и сохранённые выдачи отключены.','tr':'Yetki kararları kurumunuzun ilkesi tarafından yönetilir — istemler ve hatırlanan yetkiler devre dışıdır.','nl':'Mogelijkheidsbeslissingen worden beheerd door het beleid van uw organisatie — prompts en onthouden verleningen zijn uitgeschakeld.','pl':'Decyzje dotyczące uprawnień są zarządzane przez politykę Twojej organizacji — monity i zapamiętane nadania są wyłączone.','id':'Keputusan kemampuan dikelola oleh kebijakan organisasi Anda — permintaan dan izin yang diingat dinonaktifkan.','vi':'Các quyết định cấp quyền do chính sách tổ chức của bạn quản lý — lời nhắc và quyền đã ghi nhớ bị tắt.','th':'การตัดสินใจเรื่องความสามารถถูกจัดการโดยนโยบายขององค์กรของคุณ — พร้อมท์และสิทธิ์ที่จดจำไว้ถูกปิดใช้งาน',
  'ar':'تتم إدارة قرارات الصلاحيات بواسطة سياسة مؤسستك — المطالبات والمنح المحفوظة معطلة.','he':'החלטות יכולות מנוהלות על ידי מדיניות הארגון שלך — בקשות והרשאות זכורות מנוטרלות.','hi':'क्षमता निर्णय आपके संगठन की नीति द्वारा प्रबंधित हैं — प्रॉम्प्ट और याद रखे गए अनुदान अक्षम हैं।','uk':'Рішення щодо можливостей керує політика вашої організації — запити та збережені надання вимкнено.','sv':'Funktionsbeslut hanteras av din organisations policy — frågor och sparade beviljanden är inaktiverade.','cs':'Rozhodnutí o oprávněních spravuje zásada vaší organizace — výzvy a zapamatovaná udělení jsou zakázána.','pt-PT':'As decisões de capacidades são geridas pela política da sua organização — os pedidos e as concessões memorizadas estão desativados.'},
 'Capability grants': {
  'de':'Fähigkeitserteilungen','es':'Concesiones de capacidades','fr':'Autorisations de capacités','ja':'機能の許可','ko':'기능 권한','pt-BR':'Concessões de capacidades','zh-CN':'能力授权','zh-TW':'能力授權',
  'it':'Concessioni di capacità','ru':'Выдача возможностей','tr':'Yetki tanımları','nl':'Mogelijkheidsverleningen','pl':'Nadania uprawnień','id':'Pemberian kemampuan','vi':'Cấp quyền năng lực','th':'การให้สิทธิ์ความสามารถ',
  'ar':'منح الصلاحيات','he':'הרשאות יכולות','hi':'क्षमता अनुदान','uk':'Надання можливостей','sv':'Funktionsbeviljanden','cs':'Udělení oprávnění','pt-PT':'Concessões de capacidades'},
 'Chain broken at position {0}: {1}': {
  'de':'Kette an Position {0} gebrochen: {1}','es':'Cadena rota en la posición {0}: {1}','fr':'Chaîne rompue à la position {0} : {1}','ja':'チェーンが位置 {0} で破損: {1}','ko':'{0} 위치에서 체인 손상: {1}','pt-BR':'Cadeia quebrada na posição {0}: {1}','zh-CN':'链在位置 {0} 处断裂：{1}','zh-TW':'鏈在位置 {0} 處中斷：{1}',
  'it':'Catena interrotta alla posizione {0}: {1}','ru':'Цепочка нарушена в позиции {0}: {1}','tr':'Zincir {0} konumunda kırıldı: {1}','nl':'Keten gebroken op positie {0}: {1}','pl':'Łańcuch przerwany na pozycji {0}: {1}','id':'Rantai putus di posisi {0}: {1}','vi':'Chuỗi đứt tại vị trí {0}: {1}','th':'โซ่หักตำแหน่ง {0}: {1}',
  'ar':'السلسلة مكسورة عند الموضع {0}: {1}','he':'השרשרת נשברה במקום {0}: {1}','hi':'श्रृंखला स्थिति {0} पर टूटी: {1}','uk':'Ланцюг порушено на позиції {0}: {1}','sv':'Kedjan bruten på position {0}: {1}','cs':'Řetězec přerušen na pozici {0}: {1}','pt-PT':'Cadeia quebrada na posição {0}: {1}'},
 'Chain verified — every recorded entry is intact.': {
  'de':'Kette geprüft — jeder aufgezeichnete Eintrag ist intakt.','es':'Cadena verificada: cada entrada registrada está intacta.','fr':'Chaîne vérifiée — chaque entrée enregistrée est intacte.','ja':'チェーンを検証しました — 記録されたエントリはすべて完全です。','ko':'체인 검증 완료 — 기록된 항목이 모두 온전합니다.','pt-BR':'Cadeia verificada — cada entrada registrada está intacta.','zh-CN':'链已验证 — 每条记录均完整无损。','zh-TW':'鏈已驗證 — 每條記錄均完整無損。',
  'it':'Catena verificata — ogni voce registrata è intatta.','ru':'Цепочка проверена — каждая запись цела.','tr':'Zincir doğrulandı — kayıtlı her girdi sağlam.','nl':'Keten geverifieerd — elke geregistreerde invoer is intact.','pl':'Łańcuch zweryfikowany — każdy zapisany wpis jest nienaruszony.','id':'Rantai terverifikasi — setiap entri yang dicatat utuh.','vi':'Đã xác minh chuỗi — mọi mục đã ghi đều nguyên vẹn.','th':'ตรวจสอบโซ่แล้ว — รายการที่บันทึกทุกรายการสมบูรณ์',
  'ar':'تم التحقق من السلسلة — كل قيد مسجل سليم.','he':'השרשרת אומתה — כל רשומה שנרשמה תקינה.','hi':'श्रृंखला सत्यापित — प्रत्येक रिकॉर्ड प्रविष्टि अक्षुण्ण है।','uk':'Ланцюг перевірено — кожен запис цілий.','sv':'Kedjan verifierad — varje registrerad post är intakt.','cs':'Řetězec ověřen — každý zaznamenaný záznam je neporušený.','pt-PT':'Cadeia verificada — cada entrada registada está intacta.'},
 'Denied': {
  'de':'Abgelehnt','es':'Denegado','fr':'Refusé','ja':'拒否','ko':'거부됨','pt-BR':'Negado','zh-CN':'已拒绝','zh-TW':'已拒絕',
  'it':'Negato','ru':'Отклонено','tr':'Reddedildi','nl':'Geweigerd','pl':'Odmówiono','id':'Ditolak','vi':'Bị từ chối','th':'ถูกปฏิเสธ',
  'ar':'مرفوض','he':'נדחה','hi':'अस्वीकृत','uk':'Відмовлено','sv':'Nekad','cs':'Odmítnuto','pt-PT':'Negado'},
 'Error': {
  'de':'Fehler','es':'Error','fr':'Erreur','ja':'エラー','ko':'오류','pt-BR':'Erro','zh-CN':'错误','zh-TW':'錯誤',
  'it':'Errore','ru':'Ошибка','tr':'Hata','nl':'Fout','pl':'Błąd','id':'Kesalahan','vi':'Lỗi','th':'ข้อผิดพลาด',
  'ar':'خطأ','he':'שגיאה','hi':'त्रुटि','uk':'Помилка','sv':'Fel','cs':'Chyba','pt-PT':'Erro'},
 'Every sensitive companion action — reads, writes, commands, installs and grant decisions — is recorded in a local hash-chained log you can filter, export and verify.': {
  'de':'Jede sensible Companion-Aktion — Lesevorgänge, Schreibvorgänge, Befehle, Installationen und Erteilungsentscheidungen — wird in einem lokalen, hash-verketteten Protokoll aufgezeichnet, das Sie filtern, exportieren und prüfen können.','es':'Cada acción sensible del companion —lecturas, escrituras, comandos, instalaciones y decisiones de concesión— se registra en un registro local con cadena de hash que puede filtrar, exportar y verificar.','fr':'Chaque action sensible du compagnon — lectures, écritures, commandes, installations et décisions d’autorisation — est consignée dans un journal local à chaîne de hachage que vous pouvez filtrer, exporter et vérifier.','ja':'コンパニオンの機密性の高い操作（読み取り、書き込み、コマンド、インストール、許可の決定）はすべて、フィルタリング・エクスポート・検証できるローカルのハッシュチェーン ログに記録されます。','ko':'컴패니언의 민감한 모든 작업(읽기, 쓰기, 명령, 설치, 권한 결정)은 필터링·내보내기·검증할 수 있는 로컬 해시 체인 로그에 기록됩니다.','pt-BR':'Cada ação sensível do companion — leituras, escritas, comandos, instalações e decisões de concessão — é registrada em um log local com cadeia de hash que você pode filtrar, exportar e verificar.','zh-CN':'每个敏感的伴侣操作 — 读取、写入、命令、安装和授权决策 — 都会记录在本地哈希链日志中，可筛选、导出和验证。','zh-TW':'每個敏感的伴侶操作 — 讀取、寫入、命令、安裝和授權決策 — 都會記錄在本地雜湊鏈日誌中，可篩選、匯出和驗證。',
  'it':'Ogni azione sensibile del companion — letture, scritture, comandi, installazioni e decisioni di concessione — viene registrata in un registro locale con catena di hash che puoi filtrare, esportare e verificare.','ru':'Каждое важное действие компаньона — чтение, запись, команды, установки и решения о выдаче — записывается в локальный журнал с хеш-цепочкой, который можно фильтровать, экспортировать и проверять.','tr':'Companion’ın her hassas eylemi — okumalar, yazmalar, komutlar, kurulumlar ve yetki kararları — filtreleyebileceğiniz, dışa aktarabileceğiniz ve doğrulayabileceğiniz yerel bir karma zincirli günlüğe kaydedilir.','nl':'Elke gevoelige companion-actie — lees-, schrijf-, commando-, installatie- en verleningsbeslissingen — wordt vastgelegd in een lokaal hash-ketenlogboek dat u kunt filteren, exporteren en verifiëren.','pl':'Każda wrażliwa akcja towarzysza — odczyty, zapisy, polecenia, instalacje i decyzje o nadaniu — jest zapisywana w lokalnym dzienniku z łańcuchem skrótów, który można filtrować, eksportować i weryfikować.','id':'Setiap tindakan companion yang sensitif — baca, tulis, perintah, instalasi, dan keputusan pemberian izin — dicatat dalam log berantai hash lokal yang dapat Anda filter, ekspor, dan verifikasi.','vi':'Mọi hành động nhạy cảm của companion — đọc, ghi, lệnh, cài đặt và quyết định cấp quyền — đều được ghi vào nhật ký chuỗi băm cục bộ mà bạn có thể lọc, xuất và xác minh.','th':'ทุกการกระทำที่ละเอียดอ่อนของ companion — การอ่าน การเขียน คำสั่ง การติดตั้ง และการตัดสินใจให้สิทธิ์ — จะถูกบันทึกในบันทึกแบบแฮชเชนในเครื่องที่คุณกรอง ส่งออก และตรวจสอบได้',
  'ar':'كل إجراء حساس للرفيق — القراءات والكتابات والأوامر والتثبيتات وقرارات المنح — يُسجل في سجل محلي بسلسلة تجزئة يمكنك تصفيته وتصديره والتحقق منه.','he':'כל פעולה רגישה של המלווה — קריאות, כתיבות, פקודות, התקנות והחלטות הרשאה — נרשמת ביומן מקומי עם שרשרת גיבוב שניתן לסנן, לייצא ולאמת.','hi':'साथी की हर संवेदनशील क्रिया — पढ़ना, लिखना, कमांड, इंस्टॉल और अनुदान निर्णय — एक स्थानीय हैश-श्रृंखलित लॉग में दर्ज होती है जिसे आप फ़िल्टर, निर्यात और सत्यापित कर सकते हैं।','uk':'Кожна чутлива дія компаньйона — читання, запис, команди, встановлення та рішення про надання — записується в локальний журнал із хеш-ланцюгом, який можна фільтрувати, експортувати й перевіряти.','sv':'Varje känslig companion-åtgärd — läsningar, skrivningar, kommandon, installationer och beviljandebeslut — registreras i en lokal hashkedjad logg som du kan filtrera, exportera och verifiera.','cs':'Každá citlivá akce companionu — čtení, zápisy, příkazy, instalace a rozhodnutí o udělení — se zaznamenává do lokálního protokolu s hash-řetězcem, který můžete filtrovat, exportovat a ověřit.','pt-PT':'Cada ação sensível do companion — leituras, escritas, comandos, instalações e decisões de concessão — é registada num registo local com cadeia de hash que pode filtrar, exportar e verificar.'},
 'Export JSONL': {
  'de':'JSONL exportieren','es':'Exportar JSONL','fr':'Exporter en JSONL','ja':'JSONL をエクスポート','ko':'JSONL 내보내기','pt-BR':'Exportar JSONL','zh-CN':'导出 JSONL','zh-TW':'匯出 JSONL',
  'it':'Esporta JSONL','ru':'Экспортировать JSONL','tr':'JSONL dışa aktar','nl':'JSONL exporteren','pl':'Eksportuj JSONL','id':'Ekspor JSONL','vi':'Xuất JSONL','th':'ส่งออก JSONL',
  'ar':'تصدير JSONL','he':'ייצוא JSONL','hi':'JSONL निर्यात करें','uk':'Експортувати JSONL','sv':'Exportera JSONL','cs':'Exportovat JSONL','pt-PT':'Exportar JSONL'},
 'Exported {0} entries as JSONL.': {
  'de':'{0} Einträge als JSONL exportiert.','es':'{0} entradas exportadas como JSONL.','fr':'{0} entrées exportées en JSONL.','ja':'{0} 件のエントリを JSONL としてエクスポートしました。','ko':'{0}개 항목을 JSONL로 내보냈습니다.','pt-BR':'{0} entradas exportadas como JSONL.','zh-CN':'已导出 {0} 条条目为 JSONL。','zh-TW':'已匯出 {0} 條條目為 JSONL。',
  'it':'{0} voci esportate come JSONL.','ru':'Экспортировано записей: {0} (JSONL).','tr':'{0} girdi JSONL olarak dışa aktarıldı.','nl':'{0} items geëxporteerd als JSONL.','pl':'Wyeksportowano {0} wpisów jako JSONL.','id':'{0} entri diekspor sebagai JSONL.','vi':'Đã xuất {0} mục dưới dạng JSONL.','th':'ส่งออก {0} รายการเป็น JSONL แล้ว',
  'ar':'تم تصدير {0} من القيود بصيغة JSONL.','he':'יוצאו {0} רשומות כ-JSONL.','hi':'{0} प्रविष्टियाँ JSONL के रूप में निर्यात की गईं।','uk':'Експортовано {0} записів у JSONL.','sv':'Exporterade {0} poster som JSONL.','cs':'Vyexportováno {0} záznamů jako JSONL.','pt-PT':'{0} entradas exportadas como JSONL.'},
 'Filter by capability': {
  'de':'Nach Fähigkeit filtern','es':'Filtrar por capacidad','fr':'Filtrer par capacité','ja':'機能で絞り込む','ko':'기능으로 필터','pt-BR':'Filtrar por capacidade','zh-CN':'按能力筛选','zh-TW':'按能力篩選',
  'it':'Filtra per capacità','ru':'Фильтр по возможности','tr':'Yetkiye göre filtrele','nl':'Filter op mogelijkheid','pl':'Filtruj według uprawnienia','id':'Filter menurut kemampuan','vi':'Lọc theo năng lực','th':'กรองตามความสามารถ',
  'ar':'تصفية حسب الصلاحية','he':'סינון לפי יכולת','hi':'क्षमता के अनुसार फ़िल्टर करें','uk':'Фільтр за можливістю','sv':'Filtrera på funktion','cs':'Filtrovat podle oprávnění','pt-PT':'Filtrar por capacidade'},
 'Filter by outcome': {
  'de':'Nach Ergebnis filtern','es':'Filtrar por resultado','fr':'Filtrer par résultat','ja':'結果で絞り込む','ko':'결과로 필터','pt-BR':'Filtrar por resultado','zh-CN':'按结果筛选','zh-TW':'按結果篩選',
  'it':'Filtra per esito','ru':'Фильтр по результату','tr':'Sonuca göre filtrele','nl':'Filter op uitkomst','pl':'Filtruj według wyniku','id':'Filter menurut hasil','vi':'Lọc theo kết quả','th':'กรองตามผลลัพธ์',
  'ar':'تصفية حسب النتيجة','he':'סינון לפי תוצאה','hi':'परिणाम के अनुसार फ़िल्टर करें','uk':'Фільтр за результатом','sv':'Filtrera på utfall','cs':'Filtrovat podle výsledku','pt-PT':'Filtrar por resultado'},
 'Group by thread': {
  'de':'Nach Thread gruppieren','es':'Agrupar por hilo','fr':'Grouper par fil','ja':'スレッドでグループ化','ko':'스레드로 그룹화','pt-BR':'Agrupar por thread','zh-CN':'按会话分组','zh-TW':'按會話分組',
  'it':'Raggruppa per thread','ru':'Группировать по треду','tr':'Konuya göre grupla','nl':'Groeperen op thread','pl':'Grupuj według wątku','id':'Kelompokkan menurut utas','vi':'Nhóm theo luồng','th':'จัดกลุ่มตามเธรด',
  'ar':'تجميع حسب المحادثة','he':'קיבוץ לפי שיחה','hi':'थ्रेड के अनुसार समूहित करें','uk':'Групувати за тредом','sv':'Gruppera per tråd','cs':'Seskupit podle vlákna','pt-PT':'Agrupar por thread'},
 'Matches': {
  'de':'Treffer','es':'Coincidencias','fr':'Correspondances','ja':'一致','ko':'일치','pt-BR':'Correspondências','zh-CN':'匹配','zh-TW':'相符',
  'it':'Corrispondenze','ru':'Совпадения','tr':'Eşleşmeler','nl':'Overeenkomsten','pl':'Dopasowania','id':'Kecocokan','vi':'Khớp','th':'จับคู่',
  'ar':'التطابقات','he':'התאמות','hi':'मैच','uk':'Збіги','sv':'Träffar','cs':'Shody','pt-PT':'Correspondências'},
 'No audit entries match the current filters.': {
  'de':'Keine Protokolleinträge entsprechen den aktuellen Filtern.','es':'Ninguna entrada del registro coincide con los filtros actuales.','fr':'Aucune entrée du journal ne correspond aux filtres actuels.','ja':'現在のフィルタに一致するログエントリはありません。','ko':'현재 필터와 일치하는 로그 항목이 없습니다.','pt-BR':'Nenhuma entrada do log corresponde aos filtros atuais.','zh-CN':'没有审计条目符合当前筛选条件。','zh-TW':'沒有稽核條目符合目前篩選條件。',
  'it':'Nessuna voce del registro corrisponde ai filtri correnti.','ru':'Нет записей журнала, соответствующих текущим фильтрам.','tr':'Geçerli filtrelerle eşleşen günlük girdisi yok.','nl':'Geen logboekitems komen overeen met de huidige filters.','pl':'Żaden wpis dziennika nie pasuje do bieżących filtrów.','id':'Tidak ada entri log yang cocok dengan filter saat ini.','vi':'Không có mục nhật ký nào khớp với bộ lọc hiện tại.','th':'ไม่มีรายการบันทึกที่ตรงกับตัวกรองปัจจุบัน',
  'ar':'لا توجد قيود في السجل تطابق عوامل التصفية الحالية.','he':'אין רשומות יומן שתואמות למסננים הנוכחיים.','hi':'कोई ऑडिट प्रविष्टि वर्तमान फ़िल्टरों से मेल नहीं खाती।','uk':'Немає записів журналу, що відповідають поточним фільтрам.','sv':'Inga loggposter matchar de aktuella filtren.','cs':'Žádné záznamy protokolu neodpovídají aktuálním filtrům.','pt-PT':'Nenhuma entrada do registo corresponde aos filtros atuais.'},
 'No remembered capability decisions.': {
  'de':'Keine gespeicherten Fähigkeitsentscheidungen.','es':'No hay decisiones de capacidades recordadas.','fr':'Aucune décision de capacité mémorisée.','ja':'記憶された機能の許可はありません。','ko':'저장된 기능 권한 결정이 없습니다.','pt-BR':'Nenhuma decisão de capacidade memorizada.','zh-CN':'没有已记住的能力决策。','zh-TW':'沒有已記住的能力決策。',
  'it':'Nessuna decisione di capacità memorizzata.','ru':'Сохранённых решений о возможностях нет.','tr':'Hatırlanan yetki kararı yok.','nl':'Geen onthouden mogelijkheidsbeslissingen.','pl':'Brak zapamiętanych decyzji o uprawnieniach.','id':'Tidak ada keputusan kemampuan yang diingat.','vi':'Không có quyết định cấp quyền nào được ghi nhớ.','th':'ไม่มีการตัดสินใจความสามารถที่จดจำไว้',
  'ar':'لا توجد قرارات صلاحيات محفوظة.','he':'אין החלטות יכולות זכורות.','hi':'कोई याद रखी गई क्षमता निर्णय नहीं।','uk':'Збережених рішень щодо можливостей немає.','sv':'Inga sparade funktionsbeslut.','cs':'Žádná zapamatovaná rozhodnutí o oprávněních.','pt-PT':'Nenhuma decisão de capacidade memorizada.'},
 'No search matches to attach': {
  'de':'Keine Suchtreffer zum Anhängen','es':'Ninguna coincidencia de búsqueda que adjuntar','fr':'Aucune correspondance à joindre','ja':'添付できる検索結果はありません','ko':'첨부할 검색 결과가 없습니다','pt-BR':'Nenhuma correspondência de busca para anexar','zh-CN':'没有可附加的搜索匹配','zh-TW':'沒有可附加的搜尋相符',
  'it':'Nessuna corrispondenza da allegare','ru':'Нет совпадений для прикрепления','tr':'Eklenecek arama eşleşmesi yok','nl':'Geen zoekovereenkomsten om bij te voegen','pl':'Brak dopasowań do dołączenia','id':'Tidak ada kecocokan pencarian untuk dilampirkan','vi':'Không có kết quả tìm kiếm nào để đính kèm','th':'ไม่มีผลการค้นหาที่จะแนบ',
  'ar':'لا توجد نتائج بحث لإرفاقها','he':'אין התאמות חיפוש לצירוף','hi':'जोड़ने के लिए कोई खोज मैच नहीं','uk':'Немає збігів для додавання','sv':'Inga sökträffar att bifoga','cs':'Žádné shody vyhledávání k připojení','pt-PT':'Nenhuma correspondência de pesquisa para anexar'},
 'No thread': {
  'de':'Kein Thread','es':'Sin hilo','fr':'Aucun fil','ja':'スレッドなし','ko':'스레드 없음','pt-BR':'Sem thread','zh-CN':'无会话','zh-TW':'無會話',
  'it':'Nessun thread','ru':'Без треда','tr':'Konu yok','nl':'Geen thread','pl':'Brak wątku','id':'Tanpa utas','vi':'Không có luồng','th':'ไม่มีเธรด',
  'ar':'بدون محادثة','he':'ללא שיחה','hi':'कोई थ्रेड नहीं','uk':'Без треду','sv':'Ingen tråd','cs':'Bez vlákna','pt-PT':'Sem thread'},
 'Ok': {
  'de':'Ok','es':'Ok','fr':'Ok','ja':'OK','ko':'성공','pt-BR':'Ok','zh-CN':'成功','zh-TW':'成功',
  'it':'Ok','ru':'Успешно','tr':'Tamam','nl':'Ok','pl':'Ok','id':'Ok','vi':'Ok','th':'สำเร็จ',
  'ar':'تم','he':'תקין','hi':'ठीक','uk':'Успішно','sv':'Ok','cs':'Ok','pt-PT':'Ok'},
 'Search target or action': {
  'de':'Ziel oder Aktion suchen','es':'Buscar objetivo o acción','fr':'Rechercher une cible ou une action','ja':'対象または操作を検索','ko':'대상 또는 작업 검색','pt-BR':'Pesquisar destino ou ação','zh-CN':'搜索目标或操作','zh-TW':'搜尋目標或操作',
  'it':'Cerca destinazione o azione','ru':'Поиск цели или действия','tr':'Hedef veya eylem ara','nl':'Zoek doel of actie','pl':'Szukaj celu lub akcji','id':'Cari target atau tindakan','vi':'Tìm mục tiêu hoặc hành động','th':'ค้นหาเป้าหมายหรือการกระทำ',
  'ar':'ابحث عن هدف أو إجراء','he':'חפש יעד או פעולה','hi':'लक्ष्य या क्रिया खोजें','uk':'Пошук цілі або дії','sv':'Sök mål eller åtgärd','cs':'Hledat cíl nebo akci','pt-PT':'Pesquisar destino ou ação'},
 'Showing {0} of {1} entries': {
  'de':'{0} von {1} Einträgen angezeigt','es':'Mostrando {0} de {1} entradas','fr':'Affichage de {0} entrées sur {1}','ja':'{1} 件中 {0} 件を表示','ko':'{1}개 중 {0}개 표시','pt-BR':'Mostrando {0} de {1} entradas','zh-CN':'显示 {1} 条中的 {0} 条','zh-TW':'顯示 {1} 條中的 {0} 條',
  'it':'Visualizzazione di {0} voci su {1}','ru':'Показано {0} из {1} записей','tr':'{1} girdiden {0} tanesi gösteriliyor','nl':'{0} van {1} items weergegeven','pl':'Wyświetlanie {0} z {1} wpisów','id':'Menampilkan {0} dari {1} entri','vi':'Hiển thị {0} trên {1} mục','th':'แสดง {0} จาก {1} รายการ',
  'ar':'عرض {0} من {1} قيود','he':'מוצגות {0} מתוך {1} רשומות','hi':'{1} में से {0} प्रविष्टियाँ दिखाई जा रही हैं','uk':'Показано {0} із {1} записів','sv':'Visar {0} av {1} poster','cs':'Zobrazeno {0} z {1} záznamů','pt-PT':'A mostrar {0} de {1} entradas'},
 'Symbols': {
  'de':'Symbole','es':'Símbolos','fr':'Symboles','ja':'シンボル','ko':'심볼','pt-BR':'Símbolos','zh-CN':'符号','zh-TW':'符號',
  'it':'Simboli','ru':'Символы','tr':'Semboller','nl':'Symbolen','pl':'Symbole','id':'Simbol','vi':'Ký hiệu','th':'สัญลักษณ์',
  'ar':'الرموز','he':'סימנים','hi':'प्रतीक','uk':'Символи','sv':'Symboler','cs':'Symboly','pt-PT':'Símbolos'},
 'The companion refuses writes, formatter runs and skill installs without an explicit grant — decisions are remembered per scope (once, session, always) and revoking takes effect immediately.': {
  'de':'Der Companion verweigert Schreibvorgänge, Formatter-Läufe und Skill-Installationen ohne explizite Erteilung — Entscheidungen werden je Umfang gemerkt (einmal, Sitzung, immer) und ein Widerruf wirkt sofort.','es':'El companion rechaza escrituras, ejecuciones de formateadores e instalaciones de skills sin una concesión explícita — las decisiones se recuerdan por alcance (una vez, sesión, siempre) y revocar surte efecto de inmediato.','fr':'Le compagnon refuse les écritures, les exécutions de formateurs et les installations de skills sans autorisation explicite — les décisions sont mémorisées par portée (une fois, session, toujours) et la révocation est immédiate.','ja':'コンパニオンは明示的な許可なしに書き込み、フォーマッタの実行、スキルのインストールを拒否します — 決定はスコープ別に記憶され（1 回、セッション、常に）、取り消しは直ちに有効になります。','ko':'컴패니언은 명시적 권한 없이 쓰기, 포맷터 실행, 스킬 설치를 거부합니다 — 결정은 범위별로 기억되고(1회, 세션, 항상) 철회는 즉시 적용됩니다.','pt-BR':'O companion recusa escritas, execuções de formatadores e instalações de skills sem uma concessão explícita — as decisões são memorizadas por escopo (uma vez, sessão, sempre) e revogar tem efeito imediato.','zh-CN':'伴侣拒绝在没有明确授权的情况下执行写入、格式化器运行和技能安装 — 决策按范围记忆（一次、会话、始终），撤销立即生效。','zh-TW':'伴侶拒絕在沒有明確授權的情況下執行寫入、格式化器執行和技能安裝 — 決策按範圍記憶（一次、會話、始終），撤銷立即生效。',
  'it':'Il companion rifiuta scritture, esecuzioni di formatter e installazioni di skill senza una concessione esplicita — le decisioni sono memorizzate per ambito (una volta, sessione, sempre) e la revoca ha effetto immediato.','ru':'Компаньон отклоняет записи, запуск форматтеров и установку навыков без явного разрешения — решения запоминаются по области действия (один раз, сессия, навсегда), отзыв действует немедленно.','tr':'Companion, açık bir yetki olmadan yazmaları, biçimlendirici çalıştırmalarını ve skill kurulumlarını reddeder — kararlar kapsama göre hatırlanır (bir kez, oturum, her zaman) ve iptal anında geçerli olur.','nl':'De companion weigert schrijfacties, formatter-runnen en skill-installaties zonder een expliciete verlening — beslissingen worden per bereik onthouden (eenmalig, sessie, altijd) en intrekken werkt onmiddellijk.','pl':'Towarzysz odmawia zapisów, uruchomień formatatorów i instalacji umiejętności bez wyraźnego nadania — decyzje są zapamiętywane per zakres (jednorazowo, sesja, zawsze), a odwołanie działa natychmiast.','id':'Companion menolak penulisan, eksekusi formatter, dan instalasi skill tanpa pemberian izin eksplisit — keputusan diingat per cakupan (sekali, sesi, selalu) dan pencabutan langsung berlaku.','vi':'Companion từ chối ghi, chạy bộ định dạng và cài đặt kỹ năng khi chưa được cấp quyền rõ ràng — các quyết định được ghi nhớ theo phạm vi (một lần, phiên, luôn luôn) và việc thu hồi có hiệu lực ngay lập tức.','th':'Companion ปฏิเสธการเขียน การรันฟอร์แมตเตอร์ และการติดตั้งสกิลโดยไม่มีการให้สิทธิ์อย่างชัดเจน — การตัดสินใจจะถูกจดจำตามขอบเขต (ครั้งเดียว, เซสชัน, ตลอดไป) และการเพิกถอนมีผลทันที',
  'ar':'يرفض الرفيق الكتابات وتشغيل المنسقات وتثبيت المهارات دون منح صريح — تُحفظ القرارات لكل نطاق (مرة، جلسة، دائماً) والإلغاء يسري فوراً.','he':'המלווה מסרב לבצע כתיבות, הרצות מעצב והתקנות מיומנויות ללא הרשאה מפורשת — ההחלטות נזכרות לפי היקף (פעם אחת, הפעלה, תמיד) והביטול נכנס לתוקף מיד.','hi':'साथी स्पष्ट अनुदान के बिना लेखन, फॉर्मेटर रन और कौशल स्थापना को अस्वीकार करता है — निर्णय प्रति क्षेत्र याद रखे जाते हैं (एक बार, सत्र, सदैव) और रद्द करना तुरंत प्रभावी होता है।','uk':'Компаньйон відмовляє записам, запускам форматувальників і встановленню навичок без явного надання — рішення запам\'ятовуються за областю (один раз, сеанс, завжди), а відкликання діє негайно.','sv':'Companion vägrar skrivningar, formatterarkörningar och skill-installationer utan ett uttryckligt beviljande — beslut minns per omfattning (en gång, session, alltid) och indragning verkar omedelbart.','cs':'Companion odmítá zápisy, spuštění formátovačů a instalace dovedností bez výslovného udělení — rozhodnutí se pamatují podle rozsahu (jednou, sezení, vždy) a odvolání okamžitě účinkuje.','pt-PT':'O companion recusa escritas, execuções de formatadores e instalações de skills sem uma concessão explícita — as decisões são memorizadas por âmbito (uma vez, sessão, sempre) e revogar tem efeito imediato.'},
 'Verify chain': {
  'de':'Kette prüfen','es':'Verificar cadena','fr':'Vérifier la chaîne','ja':'チェーンを検証','ko':'체인 검증','pt-BR':'Verificar cadeia','zh-CN':'验证链','zh-TW':'驗證鏈',
  'it':'Verifica catena','ru':'Проверить цепочку','tr':'Zinciri doğrula','nl':'Keten verifiëren','pl':'Zweryfikuj łańcuch','id':'Verifikasi rantai','vi':'Xác minh chuỗi','th':'ตรวจสอบโซ่',
  'ar':'تحقق من السلسلة','he':'אמת את השרשרת','hi':'श्रृंखला सत्यापित करें','uk':'Перевірити ланцюг','sv':'Verifiera kedjan','cs':'Ověřit řetězec','pt-PT':'Verificar cadeia'},
}

# The five "companion refused" lines share one per-locale sentence frame.
REFUSALS = {
 'the decision': {
  'de':'die Entscheidung','es':'la decisión','fr':'la décision','ja':'その決定','ko':'결정','pt-BR':'a decisão','zh-CN':'该决策','zh-TW':'該決策',
  'it':'la decisione','ru':'решение','tr':'kararı','nl':'de beslissing','pl':'decyzję','id':'keputusan itu','vi':'quyết định','th':'การตัดสินใจ',
  'ar':'القرار','he':'ההחלטה','hi':'निर्णय','uk':'рішення','sv':'beslutet','cs':'rozhodnutí','pt-PT':'a decisão'},
 'the revocation': {
  'de':'die Widerrufung','es':'la revocación','fr':'la révocation','ja':'取り消し','ko':'철회','pt-BR':'a revogação','zh-CN':'撤销','zh-TW':'撤銷',
  'it':'la revoca','ru':'отзыв','tr':'iptali','nl':'de intrekking','pl':'odwołanie','id':'pencabutan itu','vi':'việc thu hồi','th':'การเพิกถอน',
  'ar':'الإلغاء','he':'הביטול','hi':'रद्द करना','uk':'відкликання','sv':'indragningen','cs':'odvolání','pt-PT':'a revogação'},
 'the query': {
  'de':'die Abfrage','es':'la consulta','fr':'la requête','ja':'クエリ','ko':'쿼리','pt-BR':'a consulta','zh-CN':'该查询','zh-TW':'該查詢',
  'it':'la query','ru':'запрос','tr':'sorguyu','nl':'de query','pl':'zapytanie','id':'kueri itu','vi':'truy vấn','th':'การสืบค้น',
  'ar':'الاستعلام','he':'השאילתה','hi':'क्वेरी','uk':'запит','sv':'frågan','cs':'dotaz','pt-PT':'a consulta'},
 'the verification': {
  'de':'die Prüfung','es':'la verificación','fr':'la vérification','ja':'検証','ko':'검증','pt-BR':'a verificação','zh-CN':'验证','zh-TW':'驗證',
  'it':'la verifica','ru':'проверку','tr':'doğrulamayı','nl':'de verificatie','pl':'weryfikację','id':'verifikasi itu','vi':'việc xác minh','th':'การตรวจสอบ',
  'ar':'التحقق','he':'האימות','hi':'सत्यापन','uk':'перевірку','sv':'verifieringen','cs':'ověření','pt-PT':'a verificação'},
 'the export': {
  'de':'den Export','es':'la exportación','fr':'l’exportation','ja':'エクスポート','ko':'내보내기','pt-BR':'a exportação','zh-CN':'导出','zh-TW':'匯出',
  'it':'l’esportazione','ru':'экспорт','tr':'dışa aktarmayı','nl':'de export','pl':'eksport','id':'ekspor itu','vi':'việc xuất','th':'การส่งออก',
  'ar':'التصدير','he':'הייצוא','hi':'निर्यात','uk':'експорт','sv':'exporten','cs':'export','pt-PT':'a exportação'},
}

def refusal_msgid(what, milestone, surface):
    if what == 'the decision':
        return 'The companion refused the decision — is it running the M74 policy surface?'
    if what == 'the revocation':
        return 'The companion refused the revocation — is it running the M74 policy surface?'
    if what == 'the query':
        return 'The companion refused the query — is it running the M75 audit surface?'
    if what == 'the verification':
        return 'The companion refused the verification — is it running the M75 audit surface?'
    return 'The companion refused the export — is it running the M75 audit surface?'

REFUSAL_T = {
 'de': { 'verb': 'abgelehnt', 'tail': 'Läuft die M{0}-Oberfläche {1}?' },
 'es': { 'verb': 'rechazado', 'tail': '¿se está ejecutando la superficie {1} de M{0}?' },
 'fr': { 'verb': 'refusé', 'tail': 'la surface {1} de M{0} est-elle active ?' },
 'ja': { 'verb': '拒否されました', 'tail': 'M{0} の {1} は実行されていますか？' },
 'ko': { 'verb': '거부되었습니다', 'tail': 'M{0} {1}이(가) 실행 중인가요?' },
 'pt-BR': { 'verb': 'recusou', 'tail': 'a superfície {1} do M{0} está em execução?' },
 'zh-CN': { 'verb': '拒绝了', 'tail': 'M{0} 的{1}界面是否在运行？' },
 'zh-TW': { 'verb': '拒絕了', 'tail': 'M{0} 的{1}介面是否在執行？' },
 'it': { 'verb': 'ha rifiutato', 'tail': 'la superficie {1} di M{0} è in esecuzione?' },
 'ru': { 'verb': 'отклонил', 'tail': 'запущена ли поверхность {1} M{0}?' },
 'tr': { 'verb': 'reddetti', 'tail': 'M{0} {1} yüzeyi çalışıyor mu?' },
 'nl': { 'verb': 'weigerde', 'tail': 'draait het M{0}-{1}-oppervlak?' },
 'pl': { 'verb': 'odrzuciło', 'tail': 'czy powierzchnia {1} M{0} działa?' },
 'id': { 'verb': 'menolak', 'tail': 'apakah permukaan {1} M{0} sedang berjalan?' },
 'vi': { 'verb': 'đã từ chối', 'tail': 'bề mặt {1} của M{0} có đang chạy không?' },
 'th': { 'verb': 'ปฏิเสธ', 'tail': 'พื้นผิว {1} ของ M{0} กำลังทำงานอยู่หรือไม่?' },
 'ar': { 'verb': 'رفض', 'tail': 'هل تعمل واجهة {1} الخاصة بـ M{0}؟' },
 'he': { 'verb': 'סירב לבצע', 'tail': 'האם ממשק ה-{1} של M{0} פועל?' },
 'hi': { 'verb': 'ने अस्वीकार किया', 'tail': 'क्या M{0} की {1} सतह चल रही है?' },
 'uk': { 'verb': 'відмовив', 'tail': 'чи запущено поверхню {1} M{0}?' },
 'sv': { 'verb': 'nekade', 'tail': 'körs M{0}:s {1}-yta?' },
 'cs': { 'verb': 'odmítl', 'tail': 'běží povrch {1} M{0}?' },
 'pt-PT': { 'verb': 'recusou', 'tail': 'a superfície {1} do M{0} está em execução?' },
}

def po_escape(s): return s.replace('\\', '\\\\').replace('"', '\\"')

def fill(path, msgid, translation):
    src = open(path, encoding='utf-8').read()
    pat = re.compile(r'(msgid "' + re.escape(po_escape(msgid)) + r'"\nmsgstr ")((?:[^"\\]|\\.)*)(")')
    new_src, n = pat.subn(lambda m: m.group(1) + po_escape(translation) + m.group(3), src)
    if n:
        open(path, 'w', encoding='utf-8').write(new_src)
    return n

total = 0
for loc in LOCALES:
    path = f'packages/extension/src/locales/{loc}/messages.po'
    filled = 0
    for msgid, per in T.items():
        tr = per.get(loc)
        if not tr:
            print(f'  !! {loc}: missing table entry {msgid[:40]!r}')
            continue
        filled += fill(path, msgid, tr)
    sur = 'Richtlinie' if loc == 'de' else 'policy'
    for what in REFUSALS:
        msgid = refusal_msgid(what, 0, 0)
        frame = REFUSAL_T[loc]
        tr = f'Der Companion hat {REFUSALS[what][loc]} {frame["verb"]} — {frame["tail"].replace("{0}", "74").replace("{1}", sur)}' if loc == 'de' else None
        # The per-locale frames above are composed per sentence; build them
        # uniformly here.
        m = {'the decision': '74', 'the revocation': '74', 'the query': '75',
             'the verification': '75', 'the export': '75'}[what]
        surface = {'de': 'Policy', 'en': 'policy'}[loc] if loc == 'de' else 'policy' if m == '74' else 'audit'
        tr = None
        if loc == 'de':
            noun = REFUSALS[what][loc]
            verb = 'Der Companion hat ' + noun + ' abgelehnt'
            tail = ' — läuft die M' + m + '-' + ('Policy' if m == '74' else 'Audit') + '-Oberfläche?'
            tr = verb + tail
        elif loc in ('es','fr','it','pt-BR','pt-PT','nl','pl','id','vi','th','ru','tr','uk','sv','cs'):
            tail = frame['tail'].replace('{0}', m).replace('{1}', 'policy' if m == '74' else 'audit')
            lead = {
              'es': 'El companion rechazó ' , 'fr': 'Le compagnon a refusé ',
              'it': 'Il companion ha rifiutato ', 'pt-BR': 'O companion recusou ',
              'pt-PT': 'O companion recusou ', 'nl': 'De companion weigerde ',
              'pl': 'Companion odrzucił ', 'id': 'Companion menolak ',
              'vi': 'Companion đã từ chối ', 'th': 'Companion ปฏิเสธ ',
              'ru': 'Компаньон отклонил ', 'tr': 'Companion reddetti: ',
              'uk': 'Компаньйон відмовив ', 'sv': 'Companion nekade ',
              'cs': 'Companion odmítl ',
            }[loc]
            tr = lead + REFUSALS[what][loc] + ' — ' + tail
        elif loc in ('ja','ko','zh-CN','zh-TW'):
            verb = {'ja': 'コンパニオンは', 'ko': '컴패니언이 ', 'zh-CN': '伴侣', 'zh-TW': '伴侶'}[loc]
            refused = {'ja': 'を拒否しました', 'ko': '을(를) 거부했습니다', 'zh-CN': '拒绝了', 'zh-TW': '拒絕了'}[loc]
            tail = frame['tail'].replace('{0}', m).replace('{1}', 'policy' if m == '74' else 'audit')
            tr = verb + REFUSALS[what][loc] + refused + ' — ' + tail
        elif loc == 'ar':
            tr = 'رفض الرفيق ' + REFUSALS[what][loc] + ' — هل تعمل واجهة ' + ('السياسة' if m == '74' else 'التدقيق') + ' الخاصة بـ M' + m + '؟'
        elif loc == 'he':
            tr = 'המלווה סירב לבצע את ' + REFUSALS[what][loc] + ' — האם ממשק ה-' + ('מדיניות' if m == '74' else 'ביקורת') + ' של M' + m + ' פועל?'
        elif loc == 'hi':
            tr = 'साथी ने ' + REFUSALS[what][loc] + ' अस्वीकार कर दी — क्या M' + m + ' की ' + ('नीति' if m == '74' else 'ऑडिट') + ' सतह चल रही है?'
        if tr:
            filled += fill(path, msgid, tr)
    open(path, 'a', encoding='utf-8').write('') if False else None
    total += filled
    print(f'{loc}: {filled}')
print(f'total filled: {total}')
