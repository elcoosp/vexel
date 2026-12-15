#!/usr/bin/env python3
"""M147 — fill the new deep-link strings in every locale catalog (the
M126/M133 fill-script pattern). Placeholders verbatim; em dashes kept."""
import glob
import re

T = {
 'Copy share link': {
  'ar': 'نسخ رابط المشاركة', 'cs': 'Zkopírovat odkaz ke sdílení', 'de': 'Freigabe-Link kopieren',
  'en': 'Copy share link', 'es': 'Copiar enlace para compartir', 'fr': 'Copier le lien de partage',
  'he': 'העתקת קישור לשיתוף', 'hi': 'शेयर लिंक कॉपी करें', 'id': 'Salin tautan berbagi',
  'it': 'Copia link di condivisione', 'ja': '共有リンクをコピー', 'ko': '공유 링크 복사',
  'nl': 'Deellink kopiëren', 'pl': 'Kopiuj link do udostępniania', 'pt-BR': 'Copiar link de compartilhamento',
  'pt-PT': 'Copiar link de partilha', 'ru': 'Копировать ссылку для совместного доступа', 'sv': 'Kopiera delningslänk',
  'th': 'คัดลอกลิงก์แชร์', 'tr': 'Paylaşım bağlantısını kopyala', 'uk': 'Копувати посилання для поширення',
  'vi': 'Sao chép liên kết chia sẻ', 'zh-CN': '复制分享链接', 'zh-TW': '複製分享連結',
 },
 'Copy share link (web+vexel://)': {
  'ar': 'نسخ رابط المشاركة (web+vexel://)', 'cs': 'Zkopírovat odkaz ke sdílení (web+vexel://)', 'de': 'Freigabe-Link kopieren (web+vexel://)',
  'en': 'Copy share link (web+vexel://)', 'es': 'Copiar enlace para compartir (web+vexel://)', 'fr': 'Copier le lien de partage (web+vexel://)',
  'he': 'העתקת קישור לשיתוף (web+vexel://)', 'hi': 'शेयर लिंक कॉपी करें (web+vexel://)', 'id': 'Salin tautan berbagi (web+vexel://)',
  'it': 'Copia link di condivisione (web+vexel://)', 'ja': '共有リンクをコピー (web+vexel://)', 'ko': '공유 링크 복사 (web+vexel://)',
  'nl': 'Deellink kopiëren (web+vexel://)', 'pl': 'Kopiuj link do udostępniania (web+vexel://)', 'pt-BR': 'Copiar link de compartilhamento (web+vexel://)',
  'pt-PT': 'Copiar link de partilha (web+vexel://)', 'ru': 'Копировать ссылку для совместного доступа (web+vexel://)', 'sv': 'Kopiera delningslänk (web+vexel://)',
  'th': 'คัดลอกลิงก์แชร์ (web+vexel://)', 'tr': 'Paylaşım bağlantısını kopyala (web+vexel://)', 'uk': 'Копувати посилання для поширення (web+vexel://)',
  'vi': 'Sao chép liên kết chia sẻ (web+vexel://)', 'zh-CN': '复制分享链接 (web+vexel://)', 'zh-TW': '複製分享連結 (web+vexel://)',
 },
 'Import from link': {
  'ar': 'استيراد من رابط', 'cs': 'Import z odkazu', 'de': 'Aus Link importieren',
  'en': 'Import from link', 'es': 'Importar desde enlace', 'fr': 'Importer depuis un lien',
  'he': 'ייבוא מקישור', 'hi': 'लिंक से आयात करें', 'id': 'Impor dari tautan',
  'it': 'Importa da link', 'ja': 'リンクからインポート', 'ko': '링크에서 가져오기',
  'nl': 'Uit link importeren', 'pl': 'Importuj z linku', 'pt-BR': 'Importar de um link',
  'pt-PT': 'Importar de uma ligação', 'ru': 'Импорт по ссылке', 'sv': 'Importera från länk',
  'th': 'นำเข้าจากลิงก์', 'tr': 'Bağlantıdan içe aktar', 'uk': 'Імпорт за посиланням',
  'vi': 'Nhập từ liên kết', 'zh-CN': '从链接导入', 'zh-TW': '從連結匯入',
 },
 'Imported workflows': {
  'ar': 'سير العمل المستوردة', 'cs': 'Importované pracovní postupy', 'de': 'Importierte Workflows',
  'en': 'Imported workflows', 'es': 'Flujos de trabajo importados', 'fr': 'Workflows importés',
  'he': 'תהליכי עבודה מיובאים', 'hi': 'आयातित वर्कफ़्लो', 'id': 'Alur kerja yang diimpor',
  'it': 'Workflow importati', 'ja': 'インポート済みワークフロー', 'ko': '가져온 워크플로',
  'nl': 'Geïmporteerde workflows', 'pl': 'Zaimportowane przepływy pracy', 'pt-BR': 'Workflows importados',
  'pt-PT': 'Workflows importados', 'ru': 'Импортированные рабочие процессы', 'sv': 'Importerade arbetsflöden',
  'th': 'เวิร์กโฟลว์ที่นำเข้า', 'tr': 'İçe aktarılan iş akışları', 'uk': 'Імпортовані робочі процеси',
  'vi': 'Quy trình đã nhập', 'zh-CN': '已导入的工作流', 'zh-TW': '已匯入的工作流',
 },
 'Nothing installs until you choose Import.': {
  'ar': 'لا يُثبَّت شيء حتى تختار الاستيراد.', 'cs': 'Nic se neinstaluje, dokud nevyberete Import.', 'de': 'Bis Sie „Importieren“ wählen, wird nichts installiert.',
  'en': 'Nothing installs until you choose Import.', 'es': 'No se instala nada hasta que elija Importar.', 'fr': 'Rien ne s’installe tant que vous ne choisissez pas Importer.',
  'he': 'לא יותקן דבר עד שתבחרו בייבוא.', 'hi': 'आयात चुनने तक कुछ भी इंस्टॉल नहीं होता।', 'id': 'Tidak ada yang terpasang sampai Anda memilih Impor.',
  'it': 'Nulla viene installato finché non scegli Importa.', 'ja': '「インポート」を選ぶまで何もインストールされません。', 'ko': '가져오기를 선택하기 전까지는 아무것도 설치되지 않습니다.',
  'nl': 'Er wordt niets geïnstalleerd totdat u Importeren kiest.', 'pl': 'Nic nie zostanie zainstalowane, dopóki nie wybierzesz Importuj.', 'pt-BR': 'Nada é instalado até você escolher Importar.',
  'pt-PT': 'Nada é instalado até escolher Importar.', 'ru': 'Ничего не устанавливается, пока вы не выберете «Импортировать».', 'sv': 'Inget installeras förrän du väljer Importera.',
  'th': 'จะไม่มีการติดตั้งใด ๆ จนกว่าคุณจะเลือกนำเข้า', 'tr': 'İçe Aktar’ı seçene kadar hiçbir şey kurulmaz.', 'uk': 'Нічого не встановлюється, доки ви не оберете «Імпортувати».',
  'vi': 'Không có gì được cài đặt cho đến khi bạn chọn Nhập.', 'zh-CN': '在您选择“导入”之前不会安装任何内容。', 'zh-TW': '在您選擇「匯入」之前不會安裝任何內容。',
 },
 'The clipboard refused the share link.': {
  'ar': 'رفضت الحافظة رابط المشاركة.', 'cs': 'Schránka odmítla odkaz ke sdílení.', 'de': 'Die Zwischenablage hat den Freigabe-Link abgelehnt.',
  'en': 'The clipboard refused the share link.', 'es': 'El portapapeles rechazó el enlace para compartir.', 'fr': 'Le presse-papiers a refusé le lien de partage.',
  'he': 'הלוח דחה את קישור השיתוף.', 'hi': 'क्लिपबोर्ड ने शेयर लिंक अस्वीकार कर दिया।', 'id': 'Papan klip menolak tautan berbagi.',
  'it': 'Gli appunti hanno rifiutato il link di condivisione.', 'ja': 'クリップボードが共有リンクを拒否しました。', 'ko': '클립보드가 공유 링크를 거부했습니다.',
  'nl': 'Het klembord heeft de deellink geweigerd.', 'pl': 'Schowek odrzucił link do udostępniania.', 'pt-BR': 'A área de transferência recusou o link de compartilhamento.',
  'pt-PT': 'A área de transferência recusou o link de partilha.', 'ru': 'Буфер обмена отклонил ссылку для совместного доступа.', 'sv': 'Urklavet nekade delningslänken.',
  'th': 'คลิปบอร์ดปฏิเสธลิงก์แชร์', 'tr': 'Pano, paylaşım bağlantısını reddetti.', 'uk': 'Буфер обміну відхилив посилання для поширення.',
  'vi': 'Bộ nhớ tạm đã từ chối liên kết chia sẻ.', 'zh-CN': '剪贴板拒绝了分享链接。', 'zh-TW': '剪貼簿拒絕了分享連結。',
 },
 'This link was refused: {0}': {
  'ar': 'تم رفض هذا الرابط: {0}', 'cs': 'Tento odkaz byl odmítnut: {0}', 'de': 'Dieser Link wurde abgelehnt: {0}',
  'en': 'This link was refused: {0}', 'es': 'Este enlace fue rechazado: {0}', 'fr': 'Ce lien a été refusé : {0}',
  'he': 'הקישור הזה נדחה: {0}', 'hi': 'यह लिंक अस्वीकार कर दिया गया: {0}', 'id': 'Tautan ini ditolak: {0}',
  'it': 'Questo link è stato rifiutato: {0}', 'ja': 'このリンクは拒否されました: {0}', 'ko': '이 링크는 거부되었습니다: {0}',
  'nl': 'Deze link is geweigerd: {0}', 'pl': 'Ten link został odrzucony: {0}', 'pt-BR': 'Este link foi recusado: {0}',
  'pt-PT': 'Esta ligação foi recusada: {0}', 'ru': 'Эта ссылка отклонена: {0}', 'sv': 'Denna länk nekades: {0}',
  'th': 'ลิงก์นี้ถูกปฏิเสธ: {0}', 'tr': 'Bu bağlantı reddedildi: {0}', 'uk': 'Це посилання відхилено: {0}',
  'vi': 'Liên kết này bị từ chối: {0}', 'zh-CN': '该链接已被拒绝：{0}', 'zh-TW': '該連結已被拒絕：{0}',
 },
 'Close import review': {
  'ar': 'إغلاق مراجعة الاستيراد', 'cs': 'Zavřít importní kontrolu', 'de': 'Importprüfung schließen',
  'en': 'Close import review', 'es': 'Cerrar la revisión de importación', 'fr': 'Fermer la revue d’importation',
  'he': 'סגירת סקירת הייבוא', 'hi': 'आयात समीक्षा बंद करें', 'id': 'Tutup tinjauan impor',
  'it': 'Chiudi revisione importazione', 'ja': 'インポートレビューを閉じる', 'ko': '가져오기 검토 닫기',
  'nl': 'Importcontrole sluiten', 'pl': 'Zamknij przegląd importu', 'pt-BR': 'Fechar a revisão de importação',
  'pt-PT': 'Fechar a revisão de importação', 'ru': 'Закрыть проверку импорта', 'sv': 'Stäng importgranskningen',
  'th': 'ปิดการตรวจทานการนำเข้า', 'tr': 'İçe aktarma incelemesini kapat', 'uk': 'Закрити перевірку імпорту',
  'vi': 'Đóng phần xem xét nhập', 'zh-CN': '关闭导入审查', 'zh-TW': '關閉匯入審查',
 },
 'Import failed': {
  'ar': 'فشل الاستيراد', 'cs': 'Import se nezdařil', 'de': 'Import fehlgeschlagen',
  'en': 'Import failed', 'es': 'Falló la importación', 'fr': 'Échec de l’importation',
  'he': 'הייבוא נכשל', 'hi': 'आयात विफल रहा', 'id': 'Impor gagal',
  'it': 'Importazione non riuscita', 'ja': 'インポートに失敗しました', 'ko': '가져오기 실패',
  'nl': 'Importeren mislukt', 'pl': 'Import nie powiódł się', 'pt-BR': 'Falha na importação',
  'pt-PT': 'Falha na importação', 'ru': 'Сбой импорта', 'sv': 'Importen misslyckades',
  'th': 'การนำเข้าล้มเหลว', 'tr': 'İçe aktarma başarısız oldu', 'uk': 'Помилка імпорту',
  'vi': 'Nhập thất bại', 'zh-CN': '导入失败', 'zh-TW': '匯入失敗',
 },
 'No import link was handed to this page — open a web+vexel:// link or paste it from the extension.': {
  'ar': 'لم يُسلَّم أي رابط استيراد إلى هذه الصفحة — افتح رابط web+vexel:// أو الصقه من الامتداد.',
  'cs': 'Na tuto stránku nebyl předán žádný importní odkaz — otevřete odkaz web+vexel:// nebo ho vložte z rozšíření.',
  'de': 'Auf dieser Seite wurde kein Import-Link übergeben — öffnen Sie einen web+vexel://-Link oder fügen Sie ihn aus der Erweiterung ein.',
  'en': 'No import link was handed to this page — open a web+vexel:// link or paste it from the extension.',
  'es': 'No se entregó ningún enlace de importación a esta página — abra un enlace web+vexel:// o péguelo desde la extensión.',
  'fr': 'Aucun lien d’importation n’a été transmis à cette page — ouvrez un lien web+vexel:// ou collez-le depuis l’extension.',
  'he': 'לא נמסר קישור ייבוא לדף הזה — פתחו קישור web+vexel:// או הדביקו אותו מהתוסף.',
  'hi': 'इस पेज को कोई आयात लिंक नहीं मिला — web+vexel:// लिंक खोलें या एक्सटेंशन से पेस्ट करें।',
  'id': 'Tidak ada tautan impor yang diteruskan ke halaman ini — buka tautan web+vexel:// atau tempel dari ekstensi.',
  'it': 'Nessun link di importazione è stato passato a questa pagina — apri un link web+vexel:// o incollalo dall’estensione.',
  'ja': 'このページにインポートリンクが渡されていません — web+vexel:// リンクを開くか、拡張機能から貼り付けてください。',
  'ko': '이 페이지로 가져오기 링크가 전달되지 않았습니다 — web+vexel:// 링크를 열거나 확장에서 붙여넣으세요.',
  'nl': 'Er is geen importlink aan deze pagina doorgegeven — open een web+vexel://-link of plak deze vanuit de extensie.',
  'pl': 'Żaden link importu nie został przekazany tej stronie — otwórz link web+vexel:// lub wklej go z rozszerzenia.',
  'pt-BR': 'Nenhum link de importação foi entregue a esta página — abra um link web+vexel:// ou cole-o pela extensão.',
  'pt-PT': 'Nenhuma ligação de importação foi entregue a esta página — abra uma ligação web+vexel:// ou cole-a pela extensão.',
  'ru': 'На эту страницу не передана ссылка для импорта — откройте ссылку web+vexel:// или вставьте её из расширения.',
  'sv': 'Ingen importlänk lämnades över till denna sida — öppna en web+vexel://-länk eller klistra in den från tillägget.',
  'th': 'ไม่มีลิงก์นำเข้าถูกส่งมายังหน้านี้ — เปิดลิงก์ web+vexel:// หรือวางจากส่วนขยาย',
  'tr': 'Bu sayfaya içe aktarma bağlantısı verilmedi — bir web+vexel:// bağlantısı açın veya uzantıdan yapıştırın.',
  'uk': 'На цю сторінку не передано посилання для імпорту — відкрийте посилання web+vexel:// або вставте його з розширення.',
  'vi': 'Không có liên kết nhập nào được chuyển đến trang này — mở liên kết web+vexel:// hoặc dán từ tiện ích.',
  'zh-CN': '没有导入链接传到此页面 — 请打开 web+vexel:// 链接或从扩展中粘贴。',
  'zh-TW': '沒有匯入連結傳到此頁面 — 請開啟 web+vexel:// 連結或從擴充功能貼上。',
 },
 'Pack "{0}" imported': {
  'ar': 'تم استيراد الحزمة "{0}"', 'cs': 'Balíček „{0}“ byl importován', 'de': 'Paket „{0}“ importiert',
  'en': 'Pack "{0}" imported', 'es': 'Paquete «{0}» importado', 'fr': 'Paquet « {0} » importé',
  'he': 'החבילה "{0}" יובאה', 'hi': 'पैक "{0}" आयात हुआ', 'id': 'Paket "{0}" diimpor',
  'it': 'Pacchetto "{0}" importato', 'ja': 'パック「{0}」をインポートしました', 'ko': '팩 "{0}"을(를) 가져왔습니다',
  'nl': 'Pakket "{0}" geïmporteerd', 'pl': 'Zaimportowano pakiet „{0}”', 'pt-BR': 'Pacote "{0}" importado',
  'pt-PT': 'Pacote "{0}" importado', 'ru': 'Пакет «{0}» импортирован', 'sv': 'Paketet "{0}" importerades',
  'th': 'นำเข้าแพ็ก "{0}" แล้ว', 'tr': '"{0}" paketi içe aktarıldı', 'uk': 'Пакет "{0}" імпортовано',
  'vi': 'Đã nhập gói "{0}"', 'zh-CN': '已导入数据包“{0}”', 'zh-TW': '已匯入資料包「{0}」',
 },
 'Share link copied — the receiver reviews before install.': {
  'ar': 'تم نسخ رابط المشاركة — يراجع المستقبِل قبل التثبيت.', 'cs': 'Odkaz ke sdílení zkopírován — příjemce před instalací zkontroluje.', 'de': 'Freigabe-Link kopiert — die Empfängerin prüft vor der Installation.',
  'en': 'Share link copied — the receiver reviews before install.', 'es': 'Enlace para compartir copiado — quien lo recibe revisa antes de instalar.', 'fr': 'Lien de partage copié — le destinataire examine avant d’installer.',
  'he': 'קישור השיתוף הועתק — המקבל סוקר לפני ההתקנה.', 'hi': 'शेयर लिंक कॉपी हुआ — प्राप्तकर्ता इंस्टॉल से पहले समीक्षा करता है।', 'id': 'Tautan berbagi disalin — penerima meninjau sebelum memasang.',
  'it': 'Link di condivisione copiato — chi lo riceve revisiona prima di installare.', 'ja': '共有リンクをコピーしました — 受け手はインストール前に確認します。', 'ko': '공유 링크가 복사되었습니다 — 받는 사람이 설치 전에 검토합니다.',
  'nl': 'Deellink gekopieerd — de ontvanger controleert vóór installatie.', 'pl': 'Skopiowano link do udostępniania — odbiorca przegląda przed instalacją.', 'pt-BR': 'Link de compartilhamento copiado — quem recebe revisa antes de instalar.',
  'pt-PT': 'Link de partilha copiado — quem recebe revê antes de instalar.', 'ru': 'Ссылка скопирована — получатель проверяет её перед установкой.', 'sv': 'Delningslänk kopierad — mottagaren granskar före installation.',
  'th': 'คัดลอกลิงก์แชร์แล้ว — ผู้รับจะตรวจทานก่อนติดตั้ง', 'tr': 'Paylaşım bağlantısı kopyalandı — alıcı kurulumdan önce inceler.', 'uk': 'Посилання для поширення скопійовано — отримувач перевіряє перед встановленням.',
  'vi': 'Đã sao chép liên kết chia sẻ — người nhận xem xét trước khi cài đặt.', 'zh-CN': '分享链接已复制 — 接收者会在安装前审查。', 'zh-TW': '分享連結已複製 — 接收者會在安裝前審查。',
 },
 'Share link refused: {0}': {
  'ar': 'تم رفض رابط المشاركة: {0}', 'cs': 'Odkaz ke sdílení byl odmítnut: {0}', 'de': 'Freigabe-Link abgelehnt: {0}',
  'en': 'Share link refused: {0}', 'es': 'Enlace para compartir rechazado: {0}', 'fr': 'Lien de partage refusé : {0}',
  'he': 'קישור השיתוף נדחה: {0}', 'hi': 'शेयर लिंक अस्वीकृत: {0}', 'id': 'Tautan berbagi ditolak: {0}',
  'it': 'Link di condivisione rifiutato: {0}', 'ja': '共有リンクが拒否されました: {0}', 'ko': '공유 링크 거부됨: {0}',
  'nl': 'Deellink geweigerd: {0}', 'pl': 'Link do udostępniania odrzucony: {0}', 'pt-BR': 'Link de compartilhamento recusado: {0}',
  'pt-PT': 'Link de partilha recusado: {0}', 'ru': 'Ссылка для совместного доступа отклонена: {0}', 'sv': 'Delningslänk nekades: {0}',
  'th': 'ลิงก์แชร์ถูกปฏิเสธ: {0}', 'tr': 'Paylaşım bağlantısı reddedildi: {0}', 'uk': 'Посилання для поширення відхилено: {0}',
  'vi': 'Liên kết chia sẻ bị từ chối: {0}', 'zh-CN': '分享链接被拒绝：{0}', 'zh-TW': '分享連結被拒絕：{0}',
 },
 'Skill "{0}" imported — review it to enable': {
  'ar': 'تم استيراد المهارة "{0}" — راجعها للتمكين', 'cs': 'Dovednost „{0}“ byla importována — zkontrolujte ji pro povolení', 'de': 'Skill „{0}“ importiert — zur Aktivierung prüfen',
  'en': 'Skill "{0}" imported — review it to enable', 'es': 'Habilidad «{0}» importada — revísala para activarla', 'fr': 'Compétence « {0} » importée — examinez-la pour l’activer',
  'he': 'המיומנות "{0}" יובאה — סקרו אותה כדי להפעיל', 'hi': 'स्किल "{0}" आयात हुआ — सक्रिय करने के लिए समीक्षा करें', 'id': 'Skill "{0}" diimpor — tinjau untuk mengaktifkan',
  'it': 'Skill "{0}" importata — revisionala per attivarla', 'ja': 'スキル「{0}」をインポートしました — 有効にするには確認してください', 'ko': '스킬 "{0}"을(를) 가져왔습니다 — 활성화하려면 검토하세요',
  'nl': 'Skill "{0}" geïmporteerd — controleer deze om te activeren', 'pl': 'Zaimportowano umiejętność „{0}” — przejrzyj ją, aby włączyć', 'pt-BR': 'Skill "{0}" importada — revise para habilitar',
  'pt-PT': 'Skill "{0}" importada — reveja para ativar', 'ru': 'Навык «{0}» импортирован — проверьте его для включения', 'sv': 'Skillen "{0}" importerades — granska för att aktivera',
  'th': 'นำเข้าสกิล "{0}" แล้ว — ตรวจทานเพื่อเปิดใช้งาน', 'tr': '"{0}" yeteneği içe aktarıldı — etkinleştirmek için inceleyin', 'uk': 'Навичку "{0}" імпортовано — перевірте її для увімкнення',
  'vi': 'Đã nhập skill "{0}" — xem xét để bật', 'zh-CN': '已导入技能“{0}” — 审查后启用', 'zh-TW': '已匯入技能「{0}」 — 審查後啟用',
 },
 'Workflow "{0}" imported': {
  'ar': 'تم استيراد سير العمل "{0}"', 'cs': 'Pracovní postup „{0}“ byl importován', 'de': 'Workflow „{0}“ importiert',
  'en': 'Workflow "{0}" imported', 'es': 'Flujo de trabajo «{0}» importado', 'fr': 'Workflow « {0} » importé',
  'he': 'תהליך העבודה "{0}" יובא', 'hi': 'वर्कफ़्लो "{0}" आयात हुआ', 'id': 'Alur kerja "{0}" diimpor',
  'it': 'Workflow "{0}" importato', 'ja': 'ワークフロー「{0}」をインポートしました', 'ko': '워크플로 "{0}"을(를) 가져왔습니다',
  'nl': 'Workflow "{0}" geïmporteerd', 'pl': 'Zaimportowano przepływ pracy „{0}”', 'pt-BR': 'Workflow "{0}" importado',
  'pt-PT': 'Workflow "{0}" importado', 'ru': 'Рабочий процесс «{0}» импортирован', 'sv': 'Arbetsflödet "{0}" importerades',
  'th': 'นำเข้าเวิร์กโฟลว์ "{0}" แล้ว', 'tr': '"{0}" iş akışı içe aktarıldı', 'uk': 'Робочий процес "{0}" імпортовано',
  'vi': 'Đã nhập quy trình "{0}"', 'zh-CN': '已导入工作流“{0}”', 'zh-TW': '已匯入工作流「{0}」',
 },
 'Import review opened': {
  'ar': 'تم فتح مراجعة الاستيراد', 'cs': 'Importní kontrola otevřena', 'de': 'Importprüfung geöffnet',
  'en': 'Import review opened', 'es': 'Revisión de importación abierta', 'fr': 'Revue d’importation ouverte',
  'he': 'סקירת הייבוא נפתחה', 'hi': 'आयात समीक्षा खुली', 'id': 'Tinjauan impor dibuka',
  'it': 'Revisione importazione aperta', 'ja': 'インポートレビューを開きました', 'ko': '가져오기 검토가 열렸습니다',
  'nl': 'Importcontrole geopend', 'pl': 'Otwarto przegląd importu', 'pt-BR': 'Revisão de importação aberta',
  'pt-PT': 'Revisão de importação aberta', 'ru': 'Проверка импорта открыта', 'sv': 'Importgranskningen öppnades',
  'th': 'เปิดการตรวจทานการนำเข้าแล้ว', 'tr': 'İçe aktarma incelemesi açıldı', 'uk': 'Перевірку імпорту відкрито',
  'vi': 'Đã mở phần xem xét nhập', 'zh-CN': '导入审查已打开', 'zh-TW': '匯入審查已開啟',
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
        # The .po escapes `"` inside msgids — unescape before the lookup.
        msgid = m.group(2).replace('\\"', '"')
        table = T.get(msgid)
        if table is None:
            return m.group(0)
        filled += 1
        return m.group(1) + 'msgstr ' + '"' + table[loc].replace('\\', '\\\\').replace('"', '\\"') + '"\n'

    out = pat.sub(repl, src)
    open(path, 'w', encoding='utf-8').write(out)
print('filled', filled, 'msgstr entries across', len(LOCALES), 'locales')
