#!/usr/bin/env python3
"""M92 — fill the new project-instructions strings in every locale
catalog (the M89 fill-script pattern). en fills from the msgid itself;
the other locales get real translations, keeping catalogs complete (the
M63 discipline: zero missing translations)."""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / 'packages' / 'extension' / 'src' / 'locales'

# msgid → {locale: translation} — en is filled from the msgid.
T = {
    'Project instructions': {
        'ar': 'تعليمات المشروع', 'cs': 'Pokyny projektu', 'de': 'Projektanweisungen',
        'es': 'Instrucciones del proyecto', 'fr': 'Instructions du projet',
        'he': 'הוראות הפרויקט', 'hi': 'प्रोजेक्ट निर्देश', 'id': 'Instruksi proyek',
        'it': 'Istruzioni del progetto', 'ja': 'プロジェクト指示', 'ko': '프로젝트 지침',
        'nl': 'Projectinstructies', 'pl': 'Instrukcje projektu',
        'pt-BR': 'Instruções do projeto', 'pt-PT': 'Instruções do projeto',
        'ru': 'Инструкции проекта', 'sv': 'Projektinstruktioner',
        'th': 'คำแนะนำโครงการ', 'tr': 'Proje talimatları', 'uk': 'Інструкції проєкту',
        'vi': 'Hướng dẫn dự án', 'zh-CN': '项目指令', 'zh-TW': '專案指令',
    },
    'Close project instructions': {
        'ar': 'إغلاق تعليمات المشروع', 'cs': 'Zavřít pokyny projektu',
        'de': 'Projektanweisungen schließen', 'es': 'Cerrar las instrucciones del proyecto',
        'fr': 'Fermer les instructions du projet', 'he': 'סגירת הוראות הפרויקט',
        'hi': 'प्रोजेक्ट निर्देश बंद करें', 'id': 'Tutup instruksi proyek',
        'it': 'Chiudi istruzioni del progetto', 'ja': 'プロジェクト指示を閉じる',
        'ko': '프로젝트 지침 닫기', 'nl': 'Projectinstructies sluiten',
        'pl': 'Zamknij instrukcje projektu', 'pt-BR': 'Fechar as instruções do projeto',
        'pt-PT': 'Fechar as instruções do projeto', 'ru': 'Закрыть инструкции проекта',
        'sv': 'Stäng projektinstruktioner', 'th': 'ปิดคำแนะนำโครงการ',
        'tr': 'Proje talimatlarını kapat', 'uk': 'Закрити інструкції проєкту',
        'vi': 'Đóng hướng dẫn dự án', 'zh-CN': '关闭项目指令', 'zh-TW': '關閉專案指令',
    },
    'Instructions document': {
        'ar': 'مستند التعليمات', 'cs': 'Dokument pokynů', 'de': 'Anweisungsdokument',
        'es': 'Documento de instrucciones', 'fr': 'Document des instructions',
        'he': 'מסמך ההוראות', 'hi': 'निर्देश दस्तावेज़', 'id': 'Dokumen instruksi',
        'it': 'Documento delle istruzioni', 'ja': '指示ドキュメント', 'ko': '지침 문서',
        'nl': 'Instructiedocument', 'pl': 'Dokument instrukcji',
        'pt-BR': 'Documento de instruções', 'pt-PT': 'Documento de instruções',
        'ru': 'Документ инструкций', 'sv': 'Instruktionsdokument',
        'th': 'เอกสารคำแนะนำ', 'tr': 'Talimat belgesi', 'uk': 'Документ інструкцій',
        'vi': 'Tài liệu hướng dẫn', 'zh-CN': '指令文档', 'zh-TW': '指令文件',
    },
    '{0} of {1} file(s) kept (~{2} tokens, budget {3})': {
        'ar': 'تم الاحتفاظ بـ {0} من {1} ملف (~{2} رمز، الميزانية {3})',
        'cs': 'Zachováno {0} z {1} souborů (~{2} tokenů, rozpočet {3})',
        'de': '{0} von {1} Datei(en) behalten (~{2} Tokens, Budget {3})',
        'es': '{0} de {1} archivo(s) conservado(s) (~{2} tokens, presupuesto {3})',
        'fr': '{0} fichier(s) sur {1} conservé(s) (~{2} tokens, budget {3})',
        'he': '{0} מתוך {1} קבצים נשמרו (~{2} אסימונים, תקציב {3})',
        'hi': '{1} फ़ाइल(ों) में से {0} रखी गईं (~{2} टोकन, बजट {3})',
        'id': '{0} dari {1} berkas disimpan (~{2} token, anggaran {3})',
        'it': '{0} di {1} file conservati (~{2} token, budget {3})',
        'ja': '{1} ファイル中 {0} を保持（約 {2} トークン、予算 {3}）',
        'ko': '{1}개 파일 중 {0}개 유지 (약 {2} 토큰, 예산 {3})',
        'nl': '{0} van {1} bestand(en) behouden (~{2} tokens, budget {3})',
        'pl': 'Zachowano {0} z {1} plików (~{2} tokenów, budżet {3})',
        'pt-BR': '{0} de {1} arquivo(s) mantido(s) (~{2} tokens, orçamento {3})',
        'pt-PT': '{0} de {1} ficheiro(s) mantido(s) (~{2} tokens, orçamento {3})',
        'ru': 'Сохранено {0} из {1} файлов (~{2} токенов, бюджет {3})',
        'sv': '{0} av {1} fil(er) behållna (~{2} tokens, budget {3})',
        'th': 'เก็บ {0} จาก {1} ไฟล์ (~{2} โทเคน, งบ {3})',
        'tr': '{1} dosyadan {0} tanesi tutuldu (~{2} jeton, bütçe {3})',
        'uk': 'Збережено {0} з {1} файлів (~{2} токенів, бюджет {3})',
        'vi': 'Đã giữ {0} trong {1} tệp (~{2} token, ngân sách {3})',
        'zh-CN': '保留 {1} 个文件中的 {0} 个（约 {2} token，预算 {3}）',
        'zh-TW': '保留 {1} 個檔案中的 {0} 個（約 {2} token，預算 {3}）',
    },
    'root': {
        'ar': 'الجذر', 'cs': 'kořen', 'de': 'Stammverzeichnis', 'es': 'raíz',
        'fr': 'racine', 'he': 'שורש', 'hi': 'मूल', 'id': 'akar', 'it': 'radice',
        'ja': 'ルート', 'ko': '루트', 'nl': 'hoofdmap', 'pl': 'katalog główny',
        'pt-BR': 'raiz', 'pt-PT': 'raiz', 'ru': 'корень', 'sv': 'rot',
        'th': 'ราก', 'tr': 'kök', 'uk': 'корінь', 'vi': 'gốc',
        'zh-CN': '根目录', 'zh-TW': '根目錄',
    },
    'scope {0}': {
        'ar': 'النطاق {0}', 'cs': 'obor {0}', 'de': 'Bereich {0}', 'es': 'ámbito {0}',
        'fr': 'périmètre {0}', 'he': 'היקף {0}', 'hi': 'क्षेत्र {0}', 'id': 'cakupan {0}',
        'it': 'ambito {0}', 'ja': 'スコープ {0}', 'ko': '범위 {0}', 'nl': 'bereik {0}',
        'pl': 'zakres {0}', 'pt-BR': 'escopo {0}', 'pt-PT': 'âmbito {0}',
        'ru': 'область {0}', 'sv': 'omfång {0}', 'th': 'ขอบเขต {0}', 'tr': 'kapsam {0}',
        'uk': 'область {0}', 'vi': 'phạm vi {0}', 'zh-CN': '范围 {0}', 'zh-TW': '範圍 {0}',
    },
    'Disabled — untrusted instructions require explicit enable.': {
        'ar': 'معطّل — التعليمات غير الموثوقة تتطلب تمكينًا صريحًا.',
        'cs': 'Vypnuto — nedůvěryhodné pokyny vyžadují výslovné zapnutí.',
        'de': 'Deaktiviert — nicht vertrauenswürdige Anweisungen erfordern explizites Aktivieren.',
        'es': 'Desactivado — las instrucciones no confiables requieren activación explícita.',
        'fr': 'Désactivé — les instructions non fiables exigent une activation explicite.',
        'he': 'מושבת — הוראות לא מהימנות דורשות הפעלה מפורשת.',
        'hi': 'अक्षम — अविश्वसनीय निर्देशों को स्पष्ट सक्षम चाहिए।',
        'id': 'Nonaktif — instruksi yang tidak tepercaya memerlukan pengaktifan eksplisit.',
        'it': 'Disabilitato — le istruzioni non attendibili richiedono attivazione esplicita.',
        'ja': '無効 — 信頼できない指示には明示的な有効化が必要です。',
        'ko': '비활성 — 신뢰할 수 없는 지침은 명시적 활성화가 필요합니다.',
        'nl': 'Uitgeschakeld — niet-vertrouwde instructies vereisen expliciete activering.',
        'pl': 'Wyłączono — niezaufane instrukcje wymagają jawnego włączenia.',
        'pt-BR': 'Desativado — instruções não confiáveis exigem ativação explícita.',
        'pt-PT': 'Desativado — instruções não fidedignas exigem ativação explícita.',
        'ru': 'Отключено — недоверенные инструкции требуют явного включения.',
        'sv': 'Inaktiverat — opålitliga instruktioner kräver uttrycklig aktivering.',
        'th': 'ปิดอยู่ — คำแนะนำที่ไม่น่าเชื่อถือต้องเปิดใช้อย่างชัดแจ้ง',
        'tr': 'Devre dışı — güvenilmeyen talimatlar açık etkinleştirme gerektirir.',
        'uk': 'Вимкнено — недовірені інструкції потребують явного увімкнення.',
        'vi': 'Đã tắt — hướng dẫn không đáng tin cần được bật rõ ràng.',
        'zh-CN': '已禁用——不受信任的指令需要显式启用。',
        'zh-TW': '已停用——不受信任的指令需要明確啟用。',
    },
    'Toggle instructions for this thread': {
        'ar': 'تبديل التعليمات لهذه الجلسة', 'cs': 'Přepnout pokyny pro toto vlákno',
        'de': 'Anweisungen für diesen Thread umschalten',
        'es': 'Alternar las instrucciones para este hilo',
        'fr': 'Basculer les instructions pour ce fil',
        'he': 'הדלק/כבה את ההוראות עבור שיחה זו',
        'hi': 'इस थ्रेड के लिए निर्देश टॉगल करें',
        'id': 'Alihkan instruksi untuk utas ini',
        'it': 'Attiva/disattiva le istruzioni per questo thread',
        'ja': 'このスレッドの指示を切り替える',
        'ko': '이 스레드의 지침 전환',
        'nl': 'Instructies voor deze thread wisselen',
        'pl': 'Przełącz instrukcje dla tego wątku',
        'pt-BR': 'Alternar as instruções para esta thread',
        'pt-PT': 'Alternar as instruções para esta thread',
        'ru': 'Переключить инструкции для этой ветки',
        'sv': 'Växla instruktioner för denna tråd',
        'th': 'สลับคำแนะนำสำหรับเธรดนี้',
        'tr': 'Bu iş parçacığı için talimatları değiştir',
        'uk': 'Перемкнути інструкції для цієї гілки',
        'vi': 'Bật/tắt hướng dẫn cho luồng này',
        'zh-CN': '切换此会话的指令附加', 'zh-TW': '切換此會話的指令附加',
    },
    'Thread: attached': {
        'ar': 'الجلسة: مُرفقة', 'cs': 'Vlákno: připojeno', 'de': 'Thread: angehängt',
        'es': 'Hilo: adjuntado', 'fr': 'Fil : attaché', 'he': 'שיחה: מצורף',
        'hi': 'थ्रेड: संलग्न', 'id': 'Utas: terlampir', 'it': 'Thread: allegato',
        'ja': 'スレッド: アタッチ済み', 'ko': '스레드: 첨부됨', 'nl': 'Thread: toegevoegd',
        'pl': 'Wątek: dołączono', 'pt-BR': 'Thread: anexado', 'pt-PT': 'Thread: anexado',
        'ru': 'Ветка: прикреплено', 'sv': 'Tråd: bifogad', 'th': 'เธรด: แนบแล้ว',
        'tr': 'İş parçacığı: eklendi', 'uk': 'Гілка: долучено', 'vi': 'Luồng: đã đính kèm',
        'zh-CN': '会话：已附加', 'zh-TW': '會話：已附加',
    },
    'Thread: paused': {
        'ar': 'الجلسة: متوقفة', 'cs': 'Vlákno: pozastaveno', 'de': 'Thread: pausiert',
        'es': 'Hilo: pausado', 'fr': 'Fil : en pause', 'he': 'שיחה: מושהה',
        'hi': 'थ्रेड: रुका हुआ', 'id': 'Utas: dijeda', 'it': 'Thread: in pausa',
        'ja': 'スレッド: 一時停止中', 'ko': '스레드: 일시중지', 'nl': 'Thread: gepauzeerd',
        'pl': 'Wątek: wstrzymano', 'pt-BR': 'Thread: pausado', 'pt-PT': 'Thread: pausado',
        'ru': 'Ветка: приостановлено', 'sv': 'Tråd: pausad', 'th': 'เธรด: หยุดชั่วคราว',
        'tr': 'İş parçacığı: duraklatıldı', 'uk': 'Гілка: призупинено',
        'vi': 'Luồng: tạm dừng', 'zh-CN': '会话：已暂停', 'zh-TW': '會話：已暫停',
    },
    'Attach instructions to the composer': {
        'ar': 'إرفاق التعليمات بالمُحرِّر', 'cs': 'Připojit pokyny k editoru',
        'de': 'Anweisungen an den Composer anhängen',
        'es': 'Adjuntar las instrucciones al compositor',
        'fr': 'Joindre les instructions au composer',
        'he': 'צרף את ההוראות ל-composer',
        'hi': 'निर्देश कंपोज़र से जोड़ें',
        'id': 'Lampirkan instruksi ke composer',
        'it': 'Allega le istruzioni al composer',
        'ja': '指示をコンポーザーに添付',
        'ko': '지침을 컴포저에 첨부',
        'nl': 'Instructies aan de composer toevoegen',
        'pl': 'Dołącz instrukcje do kompozytora',
        'pt-BR': 'Anexar as instruções ao composer',
        'pt-PT': 'Anexar as instruções ao composer',
        'ru': 'Прикрепить инструкции к композеру',
        'sv': 'Bifoga instruktioner till composer-fältet',
        'th': 'แนบคำแนะนำลงในช่องเขียน',
        'tr': 'Talimatları besteciye ekle',
        'uk': 'Долучити інструкції до композера',
        'vi': 'Đính kèm hướng dẫn vào trình soạn thảo',
        'zh-CN': '将指令附加到输入框', 'zh-TW': '將指令附加到輸入框',
    },
    'Instructions attached to the composer — nothing was sent.': {
        'ar': 'تم إرفاق التعليمات بالمُحرِّر — لم يُرسل شيء.',
        'cs': 'Pokyny byly připojeny k editoru — nic nebylo odesláno.',
        'de': 'Anweisungen an den Composer angehängt — nichts wurde gesendet.',
        'es': 'Instrucciones adjuntas al compositor — no se envió nada.',
        'fr': 'Instructions jointes au composer — rien n’a été envoyé.',
        'he': 'ההוראות צורפו ל-composer — לא נשלח דבר.',
        'hi': 'निर्देश कंपोज़र से जुड़ गए — कुछ नहीं भेजा गया।',
        'id': 'Instruksi dilampirkan ke composer — tidak ada yang dikirim.',
        'it': 'Istruzioni allegate al composer — non è stato inviato nulla.',
        'ja': '指示をコンポーザーに添付しました — 何も送信していません。',
        'ko': '지침을 컴포저에 첨부했습니다 — 아무것도 전송하지 않았습니다.',
        'nl': 'Instructies aan de composer toegevoegd — er is niets verzonden.',
        'pl': 'Instrukcje dołączono do kompozytora — nic nie wysłano.',
        'pt-BR': 'Instruções anexadas ao composer — nada foi enviado.',
        'pt-PT': 'Instruções anexadas ao composer — nada foi enviado.',
        'ru': 'Инструкции прикреплены к композеру — ничего не отправлено.',
        'sv': 'Instruktioner bifogade till composer-fältet — inget skickades.',
        'th': 'แนบคำแนะนำลงในช่องเขียนแล้ว — ไม่มีการส่งอะไร',
        'tr': 'Talimatlar besteciye eklendi — hiçbir şey gönderilmedi.',
        'uk': 'Інструкції долучено до композера — нічого не надіслано.',
        'vi': 'Đã đính kèm hướng dẫn vào trình soạn thảo — không gửi gì cả.',
        'zh-CN': '已将指令附加到输入框——未发送任何内容。',
        'zh-TW': '已將指令附加到輸入框——未發送任何內容。',
    },
    'The workspace could not be read.': {
        'ar': 'تعذر قراءة مساحة العمل.',
        'cs': 'Pracovní prostor nebylo možné přečíst.',
        'de': 'Der Arbeitsbereich konnte nicht gelesen werden.',
        'es': 'No se pudo leer el espacio de trabajo.',
        'fr': 'Impossible de lire l’espace de travail.',
        'he': 'לא ניתן היה לקרוא את סביבת העבודה.',
        'hi': 'कार्यक्षेत्र पढ़ा नहीं जा सका।',
        'id': 'Ruang kerja tidak dapat dibaca.',
        'it': 'Impossibile leggere lo spazio di lavoro.',
        'ja': 'ワークスペースを読み取れませんでした。',
        'ko': '워크스페이스를 읽을 수 없습니다.',
        'nl': 'De werkruimte kon niet worden gelezen.',
        'pl': 'Nie udało się odczytać przestrzeni roboczej.',
        'pt-BR': 'Não foi possível ler o espaço de trabalho.',
        'pt-PT': 'Não foi possível ler o espaço de trabalho.',
        'ru': 'Не удалось прочитать рабочее пространство.',
        'sv': 'Arbetsytan kunde inte läsas.',
        'th': 'ไม่สามารถอ่านพื้นที่ทำงานได้',
        'tr': 'Çalışma alanı okunamadı.',
        'uk': 'Не вдалося прочитати робочий простір.',
        'vi': 'Không thể đọc không gian làm việc.',
        'zh-CN': '无法读取工作区。', 'zh-TW': '無法讀取工作區。',
    },
}


def po_escape(text: str) -> str:
    return text.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n')


def po_unescape(text: str) -> str:
    return text.replace('\\n', '\n').replace('\\"', '"').replace('\\\\', '\\')


def fill(locale_dir: Path, msgid_raw: str, translation: str) -> bool:
    po_file = locale_dir / 'messages.po'
    src = po_file.read_text(encoding='utf-8')
    msgid = po_unescape(msgid_raw)
    needle = 'msgid "' + po_escape(msgid) + '"\nmsgstr ""'
    if needle not in src:
        return False
    replacement = 'msgid "' + po_escape(msgid) + '"\nmsgstr "' + po_escape(translation) + '"'
    src = src.replace(needle, replacement)
    po_file.write_text(src, encoding='utf-8')
    return True


def main() -> None:
    locales = sys.argv[1:] or sorted(
        d.name for d in ROOT.iterdir() if d.is_dir() and (d / 'messages.po').exists()
    )
    filled = 0
    missed: list[tuple[str, str]] = []
    for locale in locales:
        d = ROOT / locale
        if not (d / 'messages.po').exists():
            continue
        for msgid, table in T.items():
            translation = msgid if locale == 'en' else table.get(locale)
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
