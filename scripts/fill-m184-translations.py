#!/usr/bin/env python3
"""M184 — fill the new side-panel workspace strings in every locale
catalog (the M126/M110/M183 fill-script pattern). Placeholders are kept
verbatim; en fills from the msgid itself."""

import re
import sys

LOCALES = [
    'ar', 'cs', 'de', 'en', 'es', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko',
    'nl', 'pl', 'pt-BR', 'pt-PT', 'ru', 'sv', 'th', 'tr', 'uk', 'vi',
    'zh-CN', 'zh-TW',
]

# msgid → {locale: translation}
T = {
    'Workspace views': {
        'ar': 'مساحات العمل', 'cs': 'Zobrazení pracovny', 'de': 'Arbeitsbereichsansichten',
        'es': 'Vistas del espacio de trabajo', 'fr': 'Vues de l\'espace de travail',
        'he': 'תצוגות סביבת העבודה', 'hi': 'कार्यक्षेत्र दृश्य', 'id': 'Tampilan ruang kerja',
        'it': 'Viste dell\'area di lavoro', 'ja': 'ワークスペースビュー', 'ko': '작업 공간 뷰',
        'nl': 'Werkruimte-weergaven', 'pl': 'Widoki obszaru roboczego',
        'pt-BR': 'Exibições do espaço de trabalho', 'pt-PT': 'Vistas da área de trabalho',
        'ru': 'Представления рабочей области', 'sv': 'Arbetsytevyer', 'th': 'มุมมองพื้นที่ทำงาน',
        'tr': 'Çalışma alanı görünümleri', 'uk': 'Подання робочої області',
        'vi': 'Khung nhìn không gian làm việc', 'zh-CN': '工作区视图', 'zh-TW': '工作區視圖',
    },
    'Files & context': {
        'ar': 'الملفات والسياق', 'cs': 'Soubory a kontext', 'de': 'Dateien & Kontext',
        'es': 'Archivos y contexto', 'fr': 'Fichiers et contexte', 'he': 'קבצים והקשר',
        'hi': 'फ़ाइलें और संदर्भ', 'id': 'File & konteks', 'it': 'File e contesto',
        'ja': 'ファイルとコンテキスト', 'ko': '파일 및 컨텍스트', 'nl': 'Bestanden & context',
        'pl': 'Pliki i kontekst', 'pt-BR': 'Arquivos e contexto',
        'pt-PT': 'Ficheiros e contexto', 'ru': 'Файлы и контекст',
        'sv': 'Filer & kontext', 'th': 'ไฟล์และบริบท', 'tr': 'Dosyalar ve bağlam',
        'uk': 'Файли та контекст', 'vi': 'Tệp & ngữ cảnh', 'zh-CN': '文件与上下文',
        'zh-TW': '檔案與上下文',
    },
    'Packs': {
        'ar': 'الحزم', 'cs': 'Balíčky', 'de': 'Pakete', 'es': 'Paquetes', 'fr': 'Packs',
        'he': 'חבילות', 'hi': 'पैक', 'id': 'Paket', 'it': 'Pacchetti', 'ja': 'パック',
        'ko': '팩', 'nl': 'Pakketten', 'pl': 'Pakiety', 'pt-BR': 'Pacotes',
        'pt-PT': 'Pacotes', 'ru': 'Паки', 'sv': 'Paket', 'th': 'แพ็ก', 'tr': 'Paketler',
        'uk': 'Паки', 'vi': 'Gói', 'zh-CN': '上下文包', 'zh-TW': '上下文包',
    },
    'Library': {
        'ar': 'المكتبة', 'cs': 'Knihovna', 'de': 'Bibliothek', 'es': 'Biblioteca',
        'fr': 'Bibliothèque', 'he': 'ספרייה', 'hi': 'लाइब्रेरी', 'id': 'Pustaka',
        'it': 'Libreria', 'ja': 'ライブラリ', 'ko': '라이브러리', 'nl': 'Bibliotheek',
        'pl': 'Biblioteka', 'pt-BR': 'Biblioteca', 'pt-PT': 'Biblioteca', 'ru': 'Библиотека',
        'sv': 'Bibliotek', 'th': 'คลัง', 'tr': 'Kitaplık', 'uk': 'Бібліотека',
        'vi': 'Thư viện', 'zh-CN': '会话库', 'zh-TW': '會話庫',
    },
    'Tasks': {
        'ar': 'المهام', 'cs': 'Úkoly', 'de': 'Aufgaben', 'es': 'Tareas', 'fr': 'Tâches',
        'he': 'משימות', 'hi': 'कार्य', 'id': 'Tugas', 'it': 'Attività', 'ja': 'タスク',
        'ko': '작업', 'nl': 'Taken', 'pl': 'Zadania', 'pt-BR': 'Tarefas',
        'pt-PT': 'Tarefas', 'ru': 'Задачи', 'sv': 'Uppgifter', 'th': 'งาน', 'tr': 'Görevler',
        'uk': 'Завдання', 'vi': 'Việc cần làm', 'zh-CN': '任务', 'zh-TW': '任務',
    },
    'Checkpoints': {
        'ar': 'نقاط الحفظ', 'cs': 'Kontrolní body', 'de': 'Checkpoint-Kopien',
        'es': 'Puntos de control', 'fr': 'Points de contrôle', 'he': 'נקודות שמירה',
        'hi': 'चेकपॉइंट', 'id': 'Titik pemulihan', 'it': 'Checkpoint', 'ja': 'チェックポイント',
        'ko': '체크포인트', 'nl': 'Checkpoints', 'pl': 'Punkty kontrolne',
        'pt-BR': 'Pontos de restauração', 'pt-PT': 'Pontos de restauro', 'ru': 'Контрольные точки',
        'sv': 'Återställningspunkter', 'th': 'จุดกู้คืน', 'tr': 'Kontrol noktaları',
        'uk': 'Контрольні точки', 'vi': 'Điểm khôi phục', 'zh-CN': '检查点', 'zh-TW': '檢查點',
    },
    'Activity log': {
        'ar': 'سجل النشاط', 'cs': 'Protokol aktivit', 'de': 'Aktivitätsprotokoll',
        'es': 'Registro de actividad', 'fr': 'Journal d\'activité', 'he': 'יומן פעילות',
        'hi': 'गतिविधि लॉग', 'id': 'Log aktivitas', 'it': 'Registro attività',
        'ja': 'アクティビティログ', 'ko': '활동 로그', 'nl': 'Activiteitenlog',
        'pl': 'Dziennik aktywności', 'pt-BR': 'Registro de atividades',
        'pt-PT': 'Registo de atividades', 'ru': 'Журнал активности', 'sv': 'Aktivitetslogg',
        'th': 'บันทึกกิจกรรม', 'tr': 'Etkinlik günlüğü', 'uk': 'Журнал активності',
        'vi': 'Nhật ký hoạt động', 'zh-CN': '活动日志', 'zh-TW': '活動日誌',
    },
    'Open workspace': {
        'ar': 'افتح مساحة العمل', 'cs': 'Otevřít pracovnu', 'de': 'Arbeitsbereich öffnen',
        'es': 'Abrir el espacio de trabajo', 'fr': 'Ouvrir l\'espace de travail',
        'he': 'פתיחת סביבת העבודה', 'hi': 'कार्यक्षेत्र खोलें', 'id': 'Buka ruang kerja',
        'it': 'Apri l\'area di lavoro', 'ja': 'ワークスペースを開く', 'ko': '작업 공간 열기',
        'nl': 'Werkruimte openen', 'pl': 'Otwórz obszar roboczy',
        'pt-BR': 'Abrir o espaço de trabalho', 'pt-PT': 'Abrir a área de trabalho',
        'ru': 'Открыть рабочую область', 'sv': 'Öppna arbetsytan', 'th': 'เปิดพื้นที่ทำงาน',
        'tr': 'Çalışma alanını aç', 'uk': 'Відкрити робочу область',
        'vi': 'Mở không gian làm việc', 'zh-CN': '打开工作区', 'zh-TW': '開啟工作區',
    },
    'Synced across tabs.': {
        'ar': 'متزامن عبر علامات التبويب.', 'cs': 'Synchronizováno napříč kartami.',
        'de': 'Über Tabs synchronisiert.', 'es': 'Sincronizado entre pestañas.',
        'fr': 'Synchronisé entre les onglets.', 'he': 'מסונכרן בין לשוניות.',
        'hi': 'टैब के बीच समेकित।', 'id': 'Tersinkron lintas tab.', 'it': 'Sincronizzato tra le schede.',
        'ja': 'タブ間で同期済み。', 'ko': '탭 간 동기화됨.', 'nl': 'Gesynchroniseerd tussen tabs.',
        'pl': 'Zsynchronizowane między kartami.', 'pt-BR': 'Sincronizado entre abas.',
        'pt-PT': 'Sincronizado entre separadores.', 'ru': 'Синхронизировано между вкладками.',
        'sv': 'Synkroniserat mellan flikar.', 'th': 'ซิงก์ระหว่างแท็บแล้ว',
        'tr': 'Sekmeler arasında eşitlendi.', 'uk': 'Синхронізовано між вкладками.',
        'vi': 'Đã đồng bộ giữa các tab.', 'zh-CN': '已在标签页间同步。', 'zh-TW': '已在分頁間同步。',
    },
    'Sync unavailable — this window stands alone.': {
        'ar': 'المزامنة غير متاحة — هذه النافذة تعمل بمفردها.',
        'cs': 'Synchronizace nedostupná — toto okno funguje samostatně.',
        'de': 'Synchronisierung nicht verfügbar — dieses Fenster arbeitet allein.',
        'es': 'Sincronización no disponible: esta ventana funciona sola.',
        'fr': 'Synchronisation indisponible — cette fenêtre fonctionne seule.',
        'he': 'הסנכרון אינו זמין — החלון הזה פועל בפני עצמו.',
        'hi': 'सिंक अनुपलब्ध — यह विंडो स्वतंत्र रूप से चलती है।',
        'id': 'Sinkronisasi tidak tersedia — jendela ini berdiri sendiri.',
        'it': 'Sincronizzazione non disponibile — questa finestra lavora da sola.',
        'ja': '同期を利用できません — このウィンドウは単独で動作します。',
        'ko': '동기화를 사용할 수 없음 — 이 창은 단독으로 동작합니다.',
        'nl': 'Synchronisatie niet beschikbaar — dit venster staat op zichzelf.',
        'pl': 'Synchronizacja niedostępna — to okno działa samodzielnie.',
        'pt-BR': 'Sincronização indisponível — esta janela funciona sozinha.',
        'pt-PT': 'Sincronização indisponível — esta janela funciona sozinha.',
        'ru': 'Синхронизация недоступна — это окно работает отдельно.',
        'sv': 'Synkronisering otillgänglig — detta fönster står ensamt.',
        'th': 'การซิงก์ไม่พร้อมใช้งาน — หน้าต่างนี้ทำงานเดี่ยว',
        'tr': 'Eşitleme yok — bu pencere tek başına çalışıyor.',
        'uk': 'Синхронізація недоступна — це вікно працює окремо.',
        'vi': 'Không đồng bộ được — cửa sổ này đứng riêng.',
        'zh-CN': '同步不可用 — 此窗口独立运行。', 'zh-TW': '同步不可用 — 此視窗獨立運作。',
    },
    'No recent files yet — attach a folder with @ in the composer.': {
        'ar': 'لا ملفات حديثة بعد — أرفق مجلداً باستخدام @ في المحرر.',
        'cs': 'Zatím žádné nedávné soubory — připojte složku pomocí @ v editoru.',
        'de': 'Noch keine letzten Dateien — hänge mit @ im Composer einen Ordner an.',
        'es': 'Aún no hay archivos recientes: adjunta una carpeta con @ en el compositor.',
        'fr': 'Pas encore de fichiers récents — joignez un dossier avec @ dans le composer.',
        'he': 'אין עדיין קבצים אחרונים — צרפו תיקייה עם @ במלחין.',
        'hi': 'अभी कोई हालिया फ़ाइल नहीं — कंपोज़र में @ से फ़ोल्डर जोड़ें।',
        'id': 'Belum ada file terbaru — lampirkan folder dengan @ di composer.',
        'it': 'Nessun file recente — allega una cartella con @ nel composer.',
        'ja': '最近のファイルはまだありません — コンポーザーで @ 付きフォルダを添付してください。',
        'ko': '최근 파일이 아직 없습니다 — 작성기에서 @로 폴더를 연결하세요.',
        'nl': 'Nog geen recente bestanden — koppel een map met @ in de composer.',
        'pl': 'Nie ma jeszcze ostatnich plików — dołącz folder przez @ w kompozytorze.',
        'pt-BR': 'Ainda não há arquivos recentes — anexe uma pasta com @ no composer.',
        'pt-PT': 'Ainda não há ficheiros recentes — anexe uma pasta com @ no composer.',
        'ru': 'Недавних файлов пока нет — прикрепите папку через @ в композере.',
        'sv': 'Inga senaste filer ännu — bifoga en mapp med @ i composer-fältet.',
        'th': 'ยังไม่มีไฟล์ล่าสุด — แนบโฟลเดอร์ด้วย @ ในกล่องเขียน',
        'tr': 'Henüz son dosya yok — besteciye @ ile bir klasör ekleyin.',
        'uk': 'Недавніх файлів ще немає — прикріпіть папку через @ у композері.',
        'vi': 'Chưa có tệp nào gần đây — đính kèm thư mục bằng @ trong khung soạn.',
        'zh-CN': '暂无最近文件 — 在输入框用 @ 附加文件夹。', 'zh-TW': '尚無最近檔案 — 在輸入框用 @ 附加資料夾。',
    },
    'No context packs yet — save one from the composer\'s pack dialog.': {
        'ar': 'لا حزم سياق بعد — احفظ واحداً من حوار الحزم في المحرر.',
        'cs': 'Zatím žádné kontextové balíčky — uložte si je v dialogu balíčků editoru.',
        'de': 'Noch keine Kontextpakete — lege eines im Paket-Dialog des Composers an.',
        'es': 'Aún no hay paquetes de contexto: guarda uno en el diálogo de paquetes del compositor.',
        'fr': 'Pas encore de packs de contexte — enregistrez-en un depuis le dialogue packs du composer.',
        'he': 'אין עדיין חבילות הקשר — שמרו אחת מדיאלוג החבילות במלחין.',
        'hi': 'अभी कोई संदर्भ पैक नहीं — कंपोज़र के पैक डायलॉग से सेव करें।',
        'id': 'Belum ada pak konteks — simpan dari dialog pak composer.',
        'it': 'Nessun contesto salvato — salvalo dalla finestra pack del composer.',
        'ja': 'コンテキストパックはまだありません — コンポーザーのパックダイアログから保存してください。',
        'ko': '컨텍스트 팩이 아직 없습니다 — 작성기의 팩 대화상자에서 저장하세요.',
        'nl': 'Nog geen contextpakketten — sla er een op via het pakketdialoog van de composer.',
        'pl': 'Nie ma jeszcze pakietów kontekstu — zapisz je w oknie pakietów kompozytora.',
        'pt-BR': 'Ainda não há pacotes de contexto — salve um no diálogo de pacotes do composer.',
        'pt-PT': 'Ainda não há pacotes de contexto — guarde um no diálogo de pacotes do composer.',
        'ru': 'Паков контекста пока нет — сохраните их в диалоге паков композера.',
        'sv': 'Inga kontextpaket ännu — spara ett från composerns paketdialog.',
        'th': 'ยังไม่มีแพ็กบริบท — บันทึกจากกล่องแพ็กในกล่องเขียน',
        'tr': 'Henüz bağlam paketi yok — bestecinin paket penceresinden kaydedin.',
        'uk': 'Паків контексту ще немає — збережіть їх у діалозі паків композера.',
        'vi': 'Chưa có gói ngữ cảnh — lưu từ hộp thoại gói của khung soạn.',
        'zh-CN': '暂无上下文包 — 在输入框的包对话框中保存一个。', 'zh-TW': '尚無上下文包 — 在輸入框的包對話框中儲存一個。',
    },
    'The thread library is empty — save a conversation to build it.': {
        'ar': 'مكتبة المحادثات فارغة — احفظ محادثة لبنائها.',
        'cs': 'Knihovna vláken je prázdná — uložte konverzaci.',
        'de': 'Die Thread-Bibliothek ist leer — speichere eine Konversation.',
        'es': 'La biblioteca de hilos está vacía: guarda una conversación para llenarla.',
        'fr': 'La bibliothèque de fils est vide — enregistrez une conversation.',
        'he': 'ספריית השיחות ריקה — שמרו שיחה כדי להתחיל.',
        'hi': 'थ्रेड लाइब्रेरी खाली है — इसे बनाने के लिए बातचीत सेव करें।',
        'id': 'Pustaka utas masih kosong — simpan percakapan untuk mengisinya.',
        'it': 'La libreria delle conversazioni è vuota — salva una conversazione.',
        'ja': 'スレッドライブラリは空です — 会話を保存して作りましょう。',
        'ko': '스레드 라이브러리가 비어 있습니다 — 대화를 저장해 채워 보세요.',
        'nl': 'De gespreksbibliotheek is leeg — sla een gesprek op om te vullen.',
        'pl': 'Biblioteka wątków jest pusta — zapisz rozmowę, aby ją zapełnić.',
        'pt-BR': 'A biblioteca de conversas está vazia — salve uma conversa para começar.',
        'pt-PT': 'A biblioteca de conversas está vazia — guarde uma conversa para começar.',
        'ru': 'Библиотека потоков пуста — сохраните беседу, чтобы наполнить её.',
        'sv': 'Trådbiblioteket är tomt — spara en konversation för att fylla det.',
        'th': 'คลังเธรดยังว่าง — บันทึกบทสนทนาเพื่อเริ่มสร้าง',
        'tr': 'Konuşma kitaplığı boş — doldurmak için bir konuşma kaydedin.',
        'uk': 'Бібліотека потоків порожня — збережіть розмову, щоб наповнити її.',
        'vi': 'Thư viện hội thoại đang trống — lưu một hội thoại để bắt đầu.',
        'zh-CN': '会话库为空 — 保存一条对话来开始积累。', 'zh-TW': '會話庫為空 — 儲存一條對話來開始累積。',
    },
    'Saved conversations are sealed at rest — open the library panel to read them.': {
        'ar': 'المحادثات المحفوظة مشفرة عند التخزين — افتح لوحة المكتبة لقراءتها.',
        'cs': 'Uložené konverzace jsou šifrované — otevřete panel knihovny.',
        'de': 'Gespeicherte Konversationen liegen verschlüsselt vor — öffne das Bibliothekspanel.',
        'es': 'Las conversaciones guardadas están cifradas en reposo: abre el panel de biblioteca.',
        'fr': 'Les conversations enregistrées sont chiffrées au repos — ouvrez le panneau bibliothèque.',
        'he': 'השיחות השמורות מוצפנות באחסון — פתחו את פאנל הספרייה לקריאה.',
        'hi': 'सेव की गई बातचीत संग्रह पर एन्क्रिप्टेड है — पढ़ने के लिए लाइब्रेरी पैनल खोलें।',
        'id': 'Percakapan tersimpan terenkripsi — buka panel pustaka untuk membacanya.',
        'it': 'Le conversazioni salvate sono cifrate — apri il pannello libreria per leggerle.',
        'ja': '保存された会話は保存時に暗号化されます — 読むにはライブラリパネルを開いてください。',
        'ko': '저장된 대화는 보관 시 암호화됩니다 — 읽으려면 라이브러리 패널을 여세요.',
        'nl': 'Opgeslagen gesprekken zijn versleuteld — open het bibliotheekpaneel om te lezen.',
        'pl': 'Zapisane rozmowy są zaszyfrowane — otwórz panel biblioteki, aby je przeczytać.',
        'pt-BR': 'As conversas salvas são cifradas em repouso — abra o painel da biblioteca.',
        'pt-PT': 'As conversas guardadas são cifradas em repouso — abra o painel da biblioteca.',
        'ru': 'Сохранённые беседы шифруются при хранении — откройте панель библиотеки.',
        'sv': 'Sparade konversationer är krypterade i vila — öppna bibliotekspanelen.',
        'th': 'บทสนทนาที่บันทึกไว้เข้ารหัสไว้ — เปิดแผงคลังเพื่ออ่าน',
        'tr': 'Kaydedilen konuşmalar şifreli — okumak için kitaplık panelini açın.',
        'uk': 'Збережені розмови шифруються при зберіганні — відкрийте панель бібліотеки.',
        'vi': 'Hội thoại đã lưu được mã hóa khi lưu trữ — mở panel thư viện để đọc.',
        'zh-CN': '保存的会话静态加密 — 打开会话库面板阅读。', 'zh-TW': '儲存的對話靜態加密 — 開啟會話庫面板閱讀。',
    },
    'No tasks yet — capture a checklist from a conversation into TODO.md.': {
        'ar': 'لا مهام بعد — التقط قائمة تدقيق من محادثة إلى TODO.md.',
        'cs': 'Zatím žádné úkoly — zachyťte checklist z konverzace do TODO.md.',
        'de': 'Noch keine Aufgaben — erfasse eine Checkliste aus einer Konversation in TODO.md.',
        'es': 'Aún no hay tareas: captura una lista de una conversación en TODO.md.',
        'fr': 'Pas encore de tâches — capturez une liste depuis une conversation vers TODO.md.',
        'he': 'אין עדיין משימות — לכדו רשימת סימון משיחה אל TODO.md.',
        'hi': 'अभी कोई कार्य नहीं — बातचीत से चेकलिस्ट TODO.md में कैप्चर करें।',
        'id': 'Belum ada tugas — tangkap checklist dari percakapan ke TODO.md.',
        'it': 'Nessuna attività — cattura una checklist da una conversazione in TODO.md.',
        'ja': 'タスクはまだありません — 会話からチェックリストを TODO.md に取り込みましょう。',
        'ko': '작업이 아직 없습니다 — 대화에서 체크리스트를 TODO.md로 담으세요.',
        'nl': 'Nog geen taken — leg een checklist uit een gesprek vast in TODO.md.',
        'pl': 'Nie ma jeszcze zadań — przechwyć checklistę z rozmowy do TODO.md.',
        'pt-BR': 'Ainda não há tarefas — capture uma lista de uma conversa no TODO.md.',
        'pt-PT': 'Ainda não há tarefas — capture uma lista de uma conversa no TODO.md.',
        'ru': 'Задач пока нет — сохраните список из беседы в TODO.md.',
        'sv': 'Inga uppgifter ännu — fånga en lista från en konversation till TODO.md.',
        'th': 'ยังไม่มีงาน — จับเช็กลิสต์จากบทสนทนาลง TODO.md',
        'tr': 'Henüz görev yok — konuşmadan bir kontrol listesini TODO.md\'ye alın.',
        'uk': 'Завдань ще немає — збережіть список з розмови у TODO.md.',
        'vi': 'Chưa có việc nào — chụp danh sách việc từ hội thoại vào TODO.md.',
        'zh-CN': '暂无任务 — 从对话中把清单捕获到 TODO.md。', 'zh-TW': '尚無任務 — 從對話中把清單擷取到 TODO.md。',
    },
    'Checkpoints need the local companion — start vexel-companion.': {
        'ar': 'نقاط الحفظ تحتاج الرفيق المحلي — شغّل vexel-companion.',
        'cs': 'Kontrolní body potřebují lokálního společníka — spusťte vexel-companion.',
        'de': 'Checkpoints brauchen den lokalen Companion — starte vexel-companion.',
        'es': 'Los puntos de control necesitan el compañero local: inicia vexel-companion.',
        'fr': 'Les points de contrôle exigent le compagnon local — démarrez vexel-companion.',
        'he': 'נקודות השמירה דורשות את המלווה המקומי — הפעילו את vexel-companion.',
        'hi': 'चेकपॉइंट के लिए लोकल कंपेनियन चाहिए — vexel-companion शुरू करें।',
        'id': 'Titik pemulihan butuh companion lokal — jalankan vexel-companion.',
        'it': 'I checkpoint richiedono il companion locale — avvia vexel-companion.',
        'ja': 'チェックポイントにはローカルコンパニオンが必要です — vexel-companion を起動してください。',
        'ko': '체크포인트에는 로컬 컴패니언이 필요합니다 — vexel-companion을 시작하세요.',
        'nl': 'Checkpoints hebben de lokale companion nodig — start vexel-companion.',
        'pl': 'Punkty kontrolne wymagają lokalnego towarzysza — uruchom vexel-companion.',
        'pt-BR': 'Os pontos de restauração exigem o companion local — inicie o vexel-companion.',
        'pt-PT': 'Os pontos de restauro exigem o companion local — inicie o vexel-companion.',
        'ru': 'Контрольным точкам нужен локальный компаньон — запустите vexel-companion.',
        'sv': 'Återställningspunkter kräver den lokala companion — starta vexel-companion.',
        'th': 'จุดกู้คืนต้องมี companion ในเครื่อง — เริ่ม vexel-companion',
        'tr': 'Kontrol noktaları yerel companion ister — vexel-companion\'ı başlatın.',
        'uk': 'Контрольним точкам потрібен локальний компаньйон — запустіть vexel-companion.',
        'vi': 'Điểm khôi phục cần companion cục bộ — khởi động vexel-companion.',
        'zh-CN': '检查点需要本地伴侣进程 — 请启动 vexel-companion。', 'zh-TW': '檢查點需要本機伴侶程式 — 請啟動 vexel-companion。',
    },
    'The activity log needs the local companion — start vexel-companion.': {
        'ar': 'سجل النشاط يحتاج الرفيق المحلي — شغّل vexel-companion.',
        'cs': 'Protokol aktivit potřebuje lokálního společníka — spusťte vexel-companion.',
        'de': 'Das Aktivitätsprotokoll braucht den lokalen Companion — starte vexel-companion.',
        'es': 'El registro de actividad necesita el compañero local: inicia vexel-companion.',
        'fr': 'Le journal d\'activité exige le compagnon local — démarrez vexel-companion.',
        'he': 'יומן הפעילות דורש את המלווה המקומי — הפעילו את vexel-companion.',
        'hi': 'गतिविधि लॉग के लिए लोकल कंपेनियन चाहिए — vexel-companion शुरू करें।',
        'id': 'Log aktivitas butuh companion lokal — jalankan vexel-companion.',
        'it': 'Il registro attività richiede il companion locale — avvia vexel-companion.',
        'ja': 'アクティビティログにはローカルコンパニオンが必要です — vexel-companion を起動してください。',
        'ko': '활동 로그에는 로컬 컴패니언이 필요합니다 — vexel-companion을 시작하세요.',
        'nl': 'Het activiteitenlog heeft de lokale companion nodig — start vexel-companion.',
        'pl': 'Dziennik aktywności wymaga lokalnego towarzysza — uruchom vexel-companion.',
        'pt-BR': 'O registro de atividades exige o companion local — inicie o vexel-companion.',
        'pt-PT': 'O registo de atividades exige o companion local — inicie o vexel-companion.',
        'ru': 'Журналу активности нужен локальный компаньон — запустите vexel-companion.',
        'sv': 'Aktivitetsloggen kräver den lokala companion — starta vexel-companion.',
        'th': 'บันทึกกิจกรรมต้องมี companion ในเครื่อง — เริ่ม vexel-companion',
        'tr': 'Etkinlik günlüğü yerel companion ister — vexel-companion\'ı başlatın.',
        'uk': 'Журналу активності потрібен локальний компаньйон — запустіть vexel-companion.',
        'vi': 'Nhật ký hoạt động cần companion cục bộ — khởi động vexel-companion.',
        'zh-CN': '活动日志需要本地伴侣进程 — 请启动 vexel-companion。', 'zh-TW': '活動日誌需要本機伴侶程式 — 請啟動 vexel-companion。',
    },
    'Workspace view unchanged.': {
        'ar': 'عرض مساحة العمل دون تغيير.', 'cs': 'Zobrazení pracovny beze změny.',
        'de': 'Arbeitsbereichsansicht unverändert.', 'es': 'Vista del espacio sin cambios.',
        'fr': 'Vue de l\'espace de travail inchangée.', 'he': 'תצוגת סביבת העבודה ללא שינוי.',
        'hi': 'कार्यक्षेत्र दृश्य अपरिवर्तित।', 'id': 'Tampilan ruang kerja tidak berubah.',
        'it': 'Vista dell\'area di lavoro invariata.', 'ja': 'ワークスペースビューは変更なし。',
        'ko': '작업 공간 뷰 변경 없음.', 'nl': 'Werkruimte-weergave ongewijzigd.',
        'pl': 'Widok obszaru roboczego bez zmian.', 'pt-BR': 'Exibição do espaço inalterada.',
        'pt-PT': 'Vista da área de trabalho inalterada.', 'ru': 'Представление рабочей области без изменений.',
        'sv': 'Arbetsytevy oförändrad.', 'th': 'มุมมองพื้นที่ทำงานไม่เปลี่ยน',
        'tr': 'Çalışma alanı görünümü değişmedi.', 'uk': 'Подання робочої області без змін.',
        'vi': 'Khung nhìn không gian làm việc không đổi.', 'zh-CN': '工作区视图未更改。', 'zh-TW': '工作區視圖未變更。',
    },
    'Saved conversations': {
        'ar': 'المحادثات المحفوظة', 'cs': 'Uložené konverzace', 'de': 'Gespeicherte Konversationen',
        'es': 'Conversaciones guardadas', 'fr': 'Conversations enregistrées',
        'he': 'שיחות שמורות', 'hi': 'सेव की गई बातचीत', 'id': 'Percakapan tersimpan',
        'it': 'Conversazioni salvate', 'ja': '保存された会話', 'ko': '저장된 대화',
        'nl': 'Opgeslagen gesprekken', 'pl': 'Zapisane rozmowy', 'pt-BR': 'Conversas salvas',
        'pt-PT': 'Conversas guardadas', 'ru': 'Сохранённые беседы', 'sv': 'Sparade konversationer',
        'th': 'บทสนทนาที่บันทึกไว้', 'tr': 'Kaydedilen konuşmalar', 'uk': 'Збережені розмови',
        'vi': 'Hội thoại đã lưu', 'zh-CN': '保存的会话', 'zh-TW': '儲存的對話',
    },
}


def po_path(locale: str) -> str:
    return 'packages/extension/src/locales/' + locale + '/messages.po'


def escape(s: str) -> str:
    return s.replace('\\', '\\\\').replace('"', '\\"')


def main() -> int:
    missing: list[str] = []
    for locale in LOCALES:
        path = po_path(locale)
        text = open(path, encoding='utf-8').read()
        filled = 0
        for msgid, table in T.items():
            tr = table.get(locale)
            if tr is None and locale != 'en':
                missing.append(locale + ': ' + msgid)
                continue
            value = msgid if locale == 'en' else tr
            pattern = re.compile(
                r'(msgid "' + re.escape(escape(msgid)) + r'"\n)msgstr ""\n'
            )
            new_text, n = pattern.subn(r'\g<1>msgstr "' + escape(value) + '"\n', text)
            if n == 0 and locale != 'en':
                # The msgid may already be translated by an earlier
                # milestone (Library / Checkpoints / Activity log came
                # with the M75/M81 surfaces) — only report a true miss.
                already = re.search(
                    r'msgid "' + re.escape(escape(msgid)) + r'"\nmsgstr "[^"]+"', text
                )
                if already is None:
                    missing.append(locale + ' (no block): ' + msgid)
            if n > 0:
                filled += n
            text = new_text
        open(path, 'w', encoding='utf-8').write(text)
        print(locale + ': filled ' + str(filled))
    if missing:
        print('MISSING:')
        for m in missing:
            print('  ' + m)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
