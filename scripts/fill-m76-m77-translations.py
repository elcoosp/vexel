import os, re, glob

TRANSLATIONS = {
 'ar': {'Workspace commands': 'أوامر مساحة العمل', 'Loading commands…': 'جارٍ تحميل الأوامر…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'لا توجد أوامر مهيأة — أضف مدخلات command_<name> إلى workspace .vexel/config.toml',
        'Run command': 'تشغيل الأمر', 'Run': 'تشغيل', 'Running': 'جارٍ التشغيل', 'Done': 'تم', 'Failed': 'فشل',
        'finished': 'انتهى', 'failed': 'فشل', 'Workspace commands ready': 'أوامر مساحة العمل جاهزة',
        'Run a workspace command (M76 command runner)': 'تشغيل أمر مساحة عمل (مشغّل أوامر M76)'},
 'cs': {'Workspace commands': 'Příkazy pracovního prostoru', 'Loading commands…': 'Načítání příkazů…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Nejsou nakonfigurovány žádné příkazy — přidejte položky command_<name> do workspace .vexel/config.toml',
        'Run command': 'Spustit příkaz', 'Run': 'Spustit', 'Running': 'Spouští se', 'Done': 'Hotovo', 'Failed': 'Selhalo',
        'finished': 'dokončeno', 'failed': 'selhalo', 'Workspace commands ready': 'Příkazy pracovního prostoru připraveny',
        'Run a workspace command (M76 command runner)': 'Spustit příkaz pracovního prostoru (M76 command runner)'},
 'de': {'Workspace commands': 'Arbeitsbereich-Befehle', 'Loading commands…': 'Befehle werden geladen…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Keine Befehle konfiguriert — command_<name>-Einträge in der Workspace-.vexel/config.toml ergänzen',
        'Run command': 'Befehl ausführen', 'Run': 'Ausführen', 'Running': 'Läuft', 'Done': 'Fertig', 'Failed': 'Fehlgeschlagen',
        'finished': 'beendet', 'failed': 'fehlgeschlagen', 'Workspace commands ready': 'Arbeitsbereich-Befehle bereit',
        'Run a workspace command (M76 command runner)': 'Arbeitsbereich-Befehl ausführen (M76 command runner)'},
 'es': {'Workspace commands': 'Comandos del espacio de trabajo', 'Loading commands…': 'Cargando comandos…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'No hay comandos configurados — añade entradas command_<name> al workspace .vexel/config.toml',
        'Run command': 'Ejecutar comando', 'Run': 'Ejecutar', 'Running': 'Ejecutando', 'Done': 'Hecho', 'Failed': 'Falló',
        'finished': 'terminado', 'failed': 'falló', 'Workspace commands ready': 'Comandos del espacio de trabajo listos',
        'Run a workspace command (M76 command runner)': 'Ejecutar un comando del espacio de trabajo (M76 command runner)'},
 'fr': {'Workspace commands': 'Commandes de l’espace de travail', 'Loading commands…': 'Chargement des commandes…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Aucune commande configurée — ajoutez des entrées command_<name> au workspace .vexel/config.toml',
        'Run command': 'Exécuter la commande', 'Run': 'Exécuter', 'Running': 'En cours', 'Done': 'Terminé', 'Failed': 'Échec',
        'finished': 'terminé', 'failed': 'échoué', 'Workspace commands ready': 'Commandes de l’espace de travail prêtes',
        'Run a workspace command (M76 command runner)': 'Exécuter une commande de l’espace de travail (M76 command runner)'},
 'he': {'Workspace commands': 'פקודות סביבת העבודה', 'Loading commands…': 'טוען פקודות…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'לא הוגדרו פקודות — הוסיפו רשומות command_<name> ל-workspace .vexel/config.toml',
        'Run command': 'הפעל פקודה', 'Run': 'הפעל', 'Running': 'מופעל', 'Done': 'הושלם', 'Failed': 'נכשל',
        'finished': 'הסתיים', 'failed': 'נכשל', 'Workspace commands ready': 'פקודות סביבת העבודה מוכנות',
        'Run a workspace command (M76 command runner)': 'הפעלת פקודת סביבת עבודה (M76 command runner)'},
 'hi': {'Workspace commands': 'वर्कस्पेस कमांड', 'Loading commands…': 'कमांड लोड हो रहे हैं…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'कोई कमांड कॉन्फ़िगर नहीं है — workspace .vexel/config.toml में command_<name> प्रविष्टियाँ जोड़ें',
        'Run command': 'कमांड चलाएँ', 'Run': 'चलाएँ', 'Running': 'चल रहा है', 'Done': 'पूर्ण', 'Failed': 'विफल',
        'finished': 'समाप्त', 'failed': 'विफल', 'Workspace commands ready': 'वर्कस्पेस कमांड तैयार',
        'Run a workspace command (M76 command runner)': 'वर्कस्पेस कमांड चलाएँ (M76 command runner)'},
 'id': {'Workspace commands': 'Perintah workspace', 'Loading commands…': 'Memuat perintah…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Belum ada perintah — tambahkan entri command_<name> ke workspace .vexel/config.toml',
        'Run command': 'Jalankan perintah', 'Run': 'Jalankan', 'Running': 'Menjalankan', 'Done': 'Selesai', 'Failed': 'Gagal',
        'finished': 'selesai', 'failed': 'gagal', 'Workspace commands ready': 'Perintah workspace siap',
        'Run a workspace command (M76 command runner)': 'Jalankan perintah workspace (M76 command runner)'},
 'it': {'Workspace commands': 'Comandi del workspace', 'Loading commands…': 'Caricamento comandi…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Nessun comando configurato — aggiungi voci command_<name> al workspace .vexel/config.toml',
        'Run command': 'Esegui comando', 'Run': 'Esegui', 'Running': 'In esecuzione', 'Done': 'Fatto', 'Failed': 'Fallito',
        'finished': 'terminato', 'failed': 'fallito', 'Workspace commands ready': 'Comandi del workspace pronti',
        'Run a workspace command (M76 command runner)': 'Esegui un comando del workspace (M76 command runner)'},
 'ja': {'Workspace commands': 'ワークスペースコマンド', 'Loading commands…': 'コマンドを読み込み中…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'コマンドが未設定です — workspace .vexel/config.toml に command_<name> エントリを追加してください',
        'Run command': 'コマンドを実行', 'Run': '実行', 'Running': '実行中', 'Done': '完了', 'Failed': '失敗',
        'finished': '終了', 'failed': '失敗', 'Workspace commands ready': 'ワークスペースコマンド準備完了',
        'Run a workspace command (M76 command runner)': 'ワークスペースコマンドを実行 (M76 command runner)'},
 'ko': {'Workspace commands': '워크스페이스 명령', 'Loading commands…': '명령 로드 중…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': '구성된 명령이 없습니다 — workspace .vexel/config.toml에 command_<name> 항목을 추가하세요',
        'Run command': '명령 실행', 'Run': '실행', 'Running': '실행 중', 'Done': '완료', 'Failed': '실패',
        'finished': '종료됨', 'failed': '실패', 'Workspace commands ready': '워크스페이스 명령 준비됨',
        'Run a workspace command (M76 command runner)': '워크스페이스 명령 실행 (M76 command runner)'},
 'nl': {'Workspace commands': 'Werkruimte-opdrachten', 'Loading commands…': 'Opdrachten laden…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Geen opdrachten geconfigureerd — voeg command_<name>-items toe aan de workspace .vexel/config.toml',
        'Run command': 'Opdracht uitvoeren', 'Run': 'Uitvoeren', 'Running': 'Wordt uitgevoerd', 'Done': 'Klaar', 'Failed': 'Mislukt',
        'finished': 'voltooid', 'failed': 'mislukt', 'Workspace commands ready': 'Werkruimte-opdrachten gereed',
        'Run a workspace command (M76 command runner)': 'Werkruimte-opdracht uitvoeren (M76 command runner)'},
 'pl': {'Workspace commands': 'Polecenia obszaru roboczego', 'Loading commands…': 'Wczytywanie poleceń…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Brak skonfigurowanych poleceń — dodaj wpisy command_<name> do workspace .vexel/config.toml',
        'Run command': 'Uruchom polecenie', 'Run': 'Uruchom', 'Running': 'Uruchamianie', 'Done': 'Gotowe', 'Failed': 'Niepowodzenie',
        'finished': 'zakończono', 'failed': 'niepowodzenie', 'Workspace commands ready': 'Polecenia obszaru roboczego gotowe',
        'Run a workspace command (M76 command runner)': 'Uruchom polecenie obszaru roboczego (M76 command runner)'},
 'pt-BR': {'Workspace commands': 'Comandos do workspace', 'Loading commands…': 'Carregando comandos…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Nenhum comando configurado — adicione entradas command_<name> ao workspace .vexel/config.toml',
        'Run command': 'Executar comando', 'Run': 'Executar', 'Running': 'Executando', 'Done': 'Concluído', 'Failed': 'Falhou',
        'finished': 'concluído', 'failed': 'falhou', 'Workspace commands ready': 'Comandos do workspace prontos',
        'Run a workspace command (M76 command runner)': 'Executar um comando do workspace (M76 command runner)'},
 'pt-PT': {'Workspace commands': 'Comandos do espaço de trabalho', 'Loading commands…': 'A carregar comandos…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Sem comandos configurados — adicione entradas command_<name> ao workspace .vexel/config.toml',
        'Run command': 'Executar comando', 'Run': 'Executar', 'Running': 'A executar', 'Done': 'Concluído', 'Failed': 'Falhou',
        'finished': 'terminado', 'failed': 'falhou', 'Workspace commands ready': 'Comandos do espaço de trabalho prontos',
        'Run a workspace command (M76 command runner)': 'Executar um comando do espaço de trabalho (M76 command runner)'},
 'ru': {'Workspace commands': 'Команды рабочей области', 'Loading commands…': 'Загрузка команд…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Команды не настроены — добавьте записи command_<name> в workspace .vexel/config.toml',
        'Run command': 'Выполнить команду', 'Run': 'Запустить', 'Running': 'Выполняется', 'Done': 'Готово', 'Failed': 'Сбой',
        'finished': 'завершено', 'failed': 'сбой', 'Workspace commands ready': 'Команды рабочей области готовы',
        'Run a workspace command (M76 command runner)': 'Выполнить команду рабочей области (M76 command runner)'},
 'sv': {'Workspace commands': 'Arbetsytans kommandon', 'Loading commands…': 'Laddar kommandon…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Inga kommandon konfigurerade — lägg till command_<name>-poster i workspace .vexel/config.toml',
        'Run command': 'Kör kommando', 'Run': 'Kör', 'Running': 'Kör', 'Done': 'Klar', 'Failed': 'Misslyckades',
        'finished': 'avslutad', 'failed': 'misslyckades', 'Workspace commands ready': 'Arbetsytans kommandon klara',
        'Run a workspace command (M76 command runner)': 'Kör ett arbetsytekommando (M76 command runner)'},
 'th': {'Workspace commands': 'คำสั่งของพื้นที่ทำงาน', 'Loading commands…': 'กำลังโหลดคำสั่ง…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'ยังไม่มีคำสั่งที่ตั้งค่า — เพิ่มรายการ command_<name> ลงใน workspace .vexel/config.toml',
        'Run command': 'รันคำสั่ง', 'Run': 'รัน', 'Running': 'กำลังรัน', 'Done': 'เสร็จ', 'Failed': 'ล้มเหลว',
        'finished': 'เสร็จสิ้น', 'failed': 'ล้มเหลว', 'Workspace commands ready': 'คำสั่งของพื้นที่ทำงานพร้อม',
        'Run a workspace command (M76 command runner)': 'รันคำสั่งของพื้นที่ทำงาน (M76 command runner)'},
 'tr': {'Workspace commands': 'Çalışma alanı komutları', 'Loading commands…': 'Komutlar yükleniyor…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Yapılandırılmış komut yok — workspace .vexel/config.toml içine command_<name> girdileri ekleyin',
        'Run command': 'Komutu çalıştır', 'Run': 'Çalıştır', 'Running': 'Çalışıyor', 'Done': 'Tamamlandı', 'Failed': 'Başarısız',
        'finished': 'bitti', 'failed': 'başarısız', 'Workspace commands ready': 'Çalışma alanı komutları hazır',
        'Run a workspace command (M76 command runner)': 'Çalışma alanı komutu çalıştır (M76 command runner)'},
 'uk': {'Workspace commands': 'Команди робочої області', 'Loading commands…': 'Завантаження команд…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Команди не налаштовано — додайте записи command_<name> до workspace .vexel/config.toml',
        'Run command': 'Виконати команду', 'Run': 'Запустити', 'Running': 'Виконується', 'Done': 'Готово', 'Failed': 'Помилка',
        'finished': 'завершено', 'failed': 'помилка', 'Workspace commands ready': 'Команди робочої області готові',
        'Run a workspace command (M76 command runner)': 'Виконати команду робочої області (M76 command runner)'},
 'vi': {'Workspace commands': 'Lệnh của không gian làm việc', 'Loading commands…': 'Đang tải lệnh…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': 'Chưa có lệnh nào — thêm mục command_<name> vào workspace .vexel/config.toml',
        'Run command': 'Chạy lệnh', 'Run': 'Chạy', 'Running': 'Đang chạy', 'Done': 'Xong', 'Failed': 'Thất bại',
        'finished': 'hoàn tất', 'failed': 'thất bại', 'Workspace commands ready': 'Lệnh của không gian làm việc đã sẵn sàng',
        'Run a workspace command (M76 command runner)': 'Chạy lệnh không gian làm việc (M76 command runner)'},
 'zh-CN': {'Workspace commands': '工作区命令', 'Loading commands…': '正在加载命令…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': '尚未配置命令 — 在工作区 .vexel/config.toml 中添加 command_<name> 条目',
        'Run command': '运行命令', 'Run': '运行', 'Running': '正在运行', 'Done': '完成', 'Failed': '失败',
        'finished': '已结束', 'failed': '失败', 'Workspace commands ready': '工作区命令已就绪',
        'Run a workspace command (M76 command runner)': '运行工作区命令（M76 命令运行器）'},
 'zh-TW': {'Workspace commands': '工作區命令', 'Loading commands…': '正在載入命令…',
        'No commands configured — add command_<name> entries to the workspace .vexel/config.toml': '尚未設定命令 — 在工作區 .vexel/config.toml 中新增 command_<name> 項目',
        'Run command': '執行命令', 'Run': '執行', 'Running': '執行中', 'Done': '完成', 'Failed': '失敗',
        'finished': '已結束', 'failed': '失敗', 'Workspace commands ready': '工作區命令已就緒',
        'Run a workspace command (M76 command runner)': '執行工作區命令（M76 命令執行器）'},
}

def fill_po(path, table):
    src = open(path, encoding='utf-8').read()
    out = []
    i = 0
    entries = re.findall(r'(msgid ((?:"(?:[^"\\]|\\.)*"\n?)+)msgstr ("(?:[^"\\]|\\.)*"))', src)
    # simpler: iterate blocks
    blocks = re.split(r'(\n\n)', src)
    res = []
    for b in blocks:
        m = re.match(r'msgid ((?:"(?:[^"\\]|\\.)*"\n?)+)msgstr ("(?:[^"\\]|\\.)*")$', b.strip())
        if m:
            raw_ids = m.group(1)
            ids = ''.join(re.findall(r'"((?:[^"\\]|\\.)*)"', raw_ids))
            key = ids.replace('\\n','\n')
            tr = table.get(key)
            if tr is not None and tr:
                esc = tr.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n')
                newb = 'msgid ' + raw_ids.rstrip('\n') + '\nmsgstr "' + esc + '"'
                res.append(newb); continue
        res.append(b)
    open(path, 'w', encoding='utf-8').write(''.join(res))

count = 0
for loc, table in TRANSLATIONS.items():
    po = 'packages/extension/src/locales/%s/messages.po' % loc
    if os.path.exists(po):
        fill_po(po, table); count += 1
print('filled', count, 'locales')
