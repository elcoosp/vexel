#!/usr/bin/env python3
"""M183 — fill the new information-architecture strings in every locale
catalog (the M126/M110 fill-script pattern). Placeholders are kept
verbatim; en fills from the msgid itself."""

import re
import sys

LOCALES = [
    'ar', 'cs', 'de', 'en', 'es', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko',
    'nl', 'pl', 'pt-BR', 'pt-PT', 'ru', 'sv', 'th', 'tr', 'uk', 'vi',
    'zh-CN', 'zh-TW',
]

HINT_KEY = (
    'Power-user mode reveals every group, densifies the layout and enables '
    'the keyboard layer: \\"/\\" focuses search, \\"[\\" and \\"]\\" move '
    'between groups, Alt+P toggles the mode.'
)

# msgid → {locale: translation}
T = {
    'Essentials': {
        'ar': 'الأساسيات', 'cs': 'Základy', 'de': 'Grundlagen', 'es': 'Esenciales',
        'fr': 'Essentiels', 'he': 'יסודות', 'hi': 'मूल बातें', 'id': 'Esensial',
        'it': 'Essenziali', 'ja': '基本', 'ko': '기본', 'nl': 'Basis',
        'pl': 'Podstawy', 'pt-BR': 'Essenciais', 'pt-PT': 'Essenciais',
        'ru': 'Основное', 'sv': 'Grundläggande', 'th': 'พื้นฐาน', 'tr': 'Temel',
        'uk': 'Основне', 'vi': 'Cơ bản', 'zh-CN': '基础', 'zh-TW': '基本',
    },
    'Context & repair': {
        'ar': 'السياق والإصلاح', 'cs': 'Kontext a opravy', 'de': 'Kontext & Reparatur',
        'es': 'Contexto y reparación', 'fr': 'Contexte et réparation', 'he': 'הקשר ותיקון',
        'hi': 'संदर्भ और मरम्मत', 'id': 'Konteks & perbaikan', 'it': 'Contesto e riparazione',
        'ja': 'コンテキストと修復', 'ko': '컨텍스트 및 복구', 'nl': 'Context & reparatie',
        'pl': 'Kontekst i naprawy', 'pt-BR': 'Contexto e reparo', 'pt-PT': 'Contexto e reparação',
        'ru': 'Контекст и исправление', 'sv': 'Kontext och reparation',
        'th': 'บริบทและการซ่อมแซม', 'tr': 'Bağlam ve onarım', 'uk': 'Контекст і виправлення',
        'vi': 'Ngữ cảnh & sửa chữa', 'zh-CN': '上下文与修复', 'zh-TW': '上下文與修復',
    },
    'Privacy & redaction': {
        'ar': 'الخصوصية والحجب', 'cs': 'Soukromí a skrytí údajů', 'de': 'Datenschutz & Schwärzung',
        'es': 'Privacidad y ocultación', 'fr': 'Confidentialité et anonymisation',
        'he': 'פרטיות והשחרה', 'hi': 'गोपनीयता और छिपाना', 'id': 'Privasi & penyamaran',
        'it': 'Privacy e oscuramento', 'ja': 'プライバシーとマスキング', 'ko': '개인정보 및 마스킹',
        'nl': 'Privacy & anonymisering', 'pl': 'Prywatność i ukrywanie danych',
        'pt-BR': 'Privacidade e ocultação', 'pt-PT': 'Privacidade e ocultação',
        'ru': 'Приватность и скрытие данных', 'sv': 'Integritet & maskering',
        'th': 'ความเป็นส่วนตัวและการปกปิด', 'tr': 'Gizlilik ve kapatma',
        'uk': 'Приватність і приховування даних', 'vi': 'Quyền riêng tư & che giấu',
        'zh-CN': '隐私与脱敏', 'zh-TW': '隱私與遮蔽',
    },
    'Intelligence': {
        'ar': 'الذكاء', 'cs': 'Inteligence', 'de': 'Intelligenz', 'es': 'Inteligencia',
        'fr': 'Intelligence', 'he': 'אינטליגנציה', 'hi': 'बुद्धिमत्ता', 'id': 'Kecerdasan',
        'it': 'Intelligenza', 'ja': 'インテリジェンス', 'ko': '인텔리전스', 'nl': 'Intelligentie',
        'pl': 'Inteligencja', 'pt-BR': 'Inteligência', 'pt-PT': 'Inteligência',
        'ru': 'Интеллект', 'sv': 'Intelligens', 'th': 'ความฉลาด', 'tr': 'Zekâ',
        'uk': 'Інтелект', 'vi': 'Thông minh', 'zh-CN': '智能', 'zh-TW': '智慧',
    },
    'Connectivity': {
        'ar': 'الاتصال', 'cs': 'Připojení', 'de': 'Verbindungen', 'es': 'Conectividad',
        'fr': 'Connectivité', 'he': 'קישוריות', 'hi': 'कनेक्शन', 'id': 'Konektivitas',
        'it': 'Connettività', 'ja': '接続', 'ko': '연결', 'nl': 'Connectiviteit',
        'pl': 'Łączność', 'pt-BR': 'Conectividade', 'pt-PT': 'Conectividade',
        'ru': 'Подключения', 'sv': 'Anslutningar', 'th': 'การเชื่อมต่อ', 'tr': 'Bağlantı',
        "uk": "З'єднання", 'vi': 'Kết nối', 'zh-CN': '连接', 'zh-TW': '連線',
    },
    'Companion': {
        'ar': 'الرفيق', 'cs': 'Companion', 'de': 'Companion', 'es': 'Companion',
        'fr': 'Companion', 'he': 'המלווה', 'hi': 'कंपेनियन', 'id': 'Companion',
        'it': 'Companion', 'ja': 'コンパニオン', 'ko': '컴패니언', 'nl': 'Companion',
        'pl': 'Companion', 'pt-BR': 'Companion', 'pt-PT': 'Companion',
        'ru': 'Компаньон', 'sv': 'Companion', 'th': 'คอมแพเนียน', 'tr': 'Companion',
        'uk': 'Компаньйон', 'vi': 'Companion', 'zh-CN': '伴侣助手', 'zh-TW': '伴侶助手',
    },
    'Transparency': {
        'ar': 'الشفافية', 'cs': 'Průhlednost', 'de': 'Transparenz', 'es': 'Transparencia',
        'fr': 'Transparence', 'he': 'שקיפות', 'hi': 'पारदर्शिता', 'id': 'Transparansi',
        'it': 'Trasparenza', 'ja': '透明性', 'ko': '투명성', 'nl': 'Transparantie',
        'pl': 'Przejrzystość', 'pt-BR': 'Transparência', 'pt-PT': 'Transparência',
        'ru': 'Прозрачность', 'sv': 'Transparens', 'th': 'ความโปร่งใส', 'tr': 'Şeffaflık',
        'uk': 'Прозорість', 'vi': 'Minh bạch', 'zh-CN': '透明度', 'zh-TW': '透明度',
    },
    'Maintenance': {
        'ar': 'الصيانة', 'cs': 'Údržba', 'de': 'Wartung', 'es': 'Mantenimiento',
        'fr': 'Maintenance', 'he': 'תחזוקה', 'hi': 'रखरखाव', 'id': 'Pemeliharaan',
        'it': 'Manutenzione', 'ja': 'メンテナンス', 'ko': '유지 관리', 'nl': 'Onderhoud',
        'pl': 'Konserwacja', 'pt-BR': 'Manutenção', 'pt-PT': 'Manutenção',
        'ru': 'Обслуживание', 'sv': 'Underhåll', 'th': 'การบำรุงรักษา', 'tr': 'Bakım',
        'uk': 'Обслуговування', 'vi': 'Bảo trì', 'zh-CN': '维护', 'zh-TW': '維護',
    },
    'Settings sections': {
        'ar': 'أقسام الإعدادات', 'cs': 'Sekce nastavení', 'de': 'Einstellungsbereiche',
        'es': 'Secciones de ajustes', 'fr': 'Sections des réglages', 'he': 'מקטעי הגדרות',
        'hi': 'सेटिंग अनुभाग', 'id': 'Bagian pengaturan', 'it': 'Sezioni delle impostazioni',
        'ja': '設定セクション', 'ko': '설정 섹션', 'nl': 'Instellingssecties',
        'pl': 'Sekcje ustawień', 'pt-BR': 'Seções de configurações', 'pt-PT': 'Secções de definições',
        'ru': 'Разделы настроек', 'sv': 'Inställningsavsnitt', 'th': 'ส่วนของการตั้งค่า',
        'tr': 'Ayarlar bölümleri', 'uk': 'Розділи налаштувань', 'vi': 'Phần cài đặt',
        'zh-CN': '设置分组', 'zh-TW': '設定區塊',
    },
    'Power-user mode': {
        'ar': 'وضع المستخدم المتقدم', 'cs': 'Pokročilý režim', 'de': 'Power-User-Modus',
        'es': 'Modo usuario avanzado', 'fr': 'Mode utilisateur avancé', 'he': 'מצב משתמש מתקדם',
        'hi': 'पावर-यूज़र मोड', 'id': 'Mode pengguna mahir', 'it': 'Modalità utente esperto',
        'ja': 'パワーユーザーモード', 'ko': '파워 유저 모드', 'nl': 'Power-user-modus',
        'pl': 'Tryb zaawansowany', 'pt-BR': 'Modo usuário avançado', 'pt-PT': 'Modo de utilizador avançado',
        'ru': 'Режим для опытных', 'sv': 'Avancerat användarläge', 'th': 'โหมดผู้ใช้ขั้นสูง',
        'tr': 'Güç kullanıcı modu', 'uk': 'Режим досвідченого користувача',
        'vi': 'Chế độ người dùng nâng cao', 'zh-CN': '高级用户模式', 'zh-TW': '進階使用者模式',
    },
    'Power-user mode on': {
        'ar': 'وضع المستخدم المتقدم مُفعّل', 'cs': 'Pokročilý režim zapnut',
        'de': 'Power-User-Modus aktiviert', 'es': 'Modo usuario avanzado activado',
        'fr': 'Mode utilisateur avancé activé', 'he': 'מצב משתמש מתקדם מופעל',
        'hi': 'पावर-यूज़र मोड चालू', 'id': 'Mode pengguna mahir aktif',
        'it': 'Modalità utente esperto attivata', 'ja': 'パワーユーザーモードが有効',
        'ko': '파워 유저 모드 켜짐', 'nl': 'Power-user-modus ingeschakeld',
        'pl': 'Tryb zaawansowany włączony', 'pt-BR': 'Modo usuário avançado ativado',
        'pt-PT': 'Modo de utilizador avançado ativado', 'ru': 'Режим для опытных включён',
        'sv': 'Avancerat användarläge på', 'th': 'โหมดผู้ใช้ขั้นสูงเปิดอยู่',
        'tr': 'Güç kullanıcı modu açık', 'uk': 'Режим досвідченого користувача увімкнено',
        'vi': 'Đã bật chế độ người dùng nâng cao', 'zh-CN': '高级用户模式已开启',
        'zh-TW': '進階使用者模式已開啟',
    },
    'Power-user mode off': {
        'ar': 'وضع المستخدم المتقدم مُعطّل', 'cs': 'Pokročilý režim vypnut',
        'de': 'Power-User-Modus deaktiviert', 'es': 'Modo usuario avanzado desactivado',
        'fr': 'Mode utilisateur avancé désactivé', 'he': 'מצב משתמש מתקדם כבוי',
        'hi': 'पावर-यूज़र मोड बंद', 'id': 'Mode pengguna mahir nonaktif',
        'it': 'Modalità utente esperto disattivata', 'ja': 'パワーユーザーモードが無効',
        'ko': '파워 유저 모드 꺼짐', 'nl': 'Power-user-modus uitgeschakeld',
        'pl': 'Tryb zaawansowany wyłączony', 'pt-BR': 'Modo usuário avançado desativado',
        'pt-PT': 'Modo de utilizador avançado desativado', 'ru': 'Режим для опытных выключен',
        'sv': 'Avancerat användarläge av', 'th': 'โหมดผู้ใช้ขั้นสูงปิดอยู่',
        'tr': 'Güç kullanıcı modu kapalı', 'uk': 'Режим досвідченого користувача вимкнено',
        'vi': 'Đã tắt chế độ người dùng nâng cao', 'zh-CN': '高级用户模式已关闭',
        'zh-TW': '進階使用者模式已關閉',
    },
    'Open settings': {
        'ar': 'فتح الإعدادات', 'cs': 'Otevřít nastavení', 'de': 'Einstellungen öffnen',
        'es': 'Abrir ajustes', 'fr': 'Ouvrir les réglages', 'he': 'פתח הגדרות',
        'hi': 'सेटिंग खोलें', 'id': 'Buka pengaturan', 'it': 'Apri impostazioni',
        'ja': '設定を開く', 'ko': '설정 열기', 'nl': 'Instellingen openen',
        'pl': 'Otwórz ustawienia', 'pt-BR': 'Abrir configurações', 'pt-PT': 'Abrir definições',
        'ru': 'Открыть настройки', 'sv': 'Öppna inställningar', 'th': 'เปิดการตั้งค่า',
        'tr': 'Ayarları aç', 'uk': 'Відкрити налаштування', 'vi': 'Mở cài đặt',
        'zh-CN': '打开设置', 'zh-TW': '開啟設定',
    },
    HINT_KEY: {
        'ar': 'وضع المستخدم المتقدم يكشف كل الأقسام، يكثّف التخطيط ويُفعّل طبقة لوحة المفاتيح: \"/\" للتركيز على البحث، \"[\" و \"]\" للتنقل بين الأقسام، و Alt+P لتبديل الوضع.',
        'cs': 'Pokročilý režim zobrazí všechny skupiny, zhušťuje rozložení a zapíná klávesnici: \"/\" přepne do hledání, \"[\" a \"]\" přecházejí mezi skupinami, Alt+P režim přepne.',
        'de': 'Der Power-User-Modus zeigt alle Gruppen, verdichtet das Layout und aktiviert die Tastatursteuerung: \"/\" fokussiert die Suche, \"[\" und \"]\" springen zwischen Gruppen, Alt+P schaltet den Modus um.',
        'es': 'El modo usuario avanzado muestra todos los grupos, compacta el diseño y activa los atajos de teclado: \"/\" enfoca la búsqueda, \"[\" y \"]\" pasan al grupo anterior o siguiente, Alt+P alterna el modo.',
        'fr': 'Le mode utilisateur avancé révèle tous les groupes, densifie la disposition et active le clavier : \"/\" cible la recherche, \"[\" et \"]\" passent d\'un groupe à l\'autre, Alt+P bascule le mode.',
        'he': 'מצב משתמש מתקדם חושף את כל הקבוצות, מצפיף את הפריסה ומפעיל את שכבת המקלדת: \"/\" ממוקד חיפוש, \"[\" ו-\"]\" מעבירים בין קבוצות, Alt+P מחליף את המצב.',
        'hi': 'पावर-यूज़र मोड सभी समूह दिखाता है, लेआउट सघन करता है और कीबोर्ड परत सक्रिय करता है: \"/\" खोज पर फ़ोकस, \"[\" और \"]\" समूहों के बीच, Alt+P मोड बदलता है।',
        'id': 'Mode pengguna mahir menampilkan semua grup, memadatkan tata letak, dan mengaktifkan papan tik: \"/\" menuju pencarian, \"[\" dan \"]\" pindah grup, Alt+P mengalihkan mode.',
        'it': 'La modalità utente esperto mostra tutti i gruppi, compatta il layout e attiva la tastiera: \"/\" attiva la ricerca, \"[\" e \"]\" passano da un gruppo all\'altro, Alt+P attiva o disattiva la modalità.',
        'ja': 'パワーユーザーモードはすべてのグループを表示し、レイアウトを密にし、キーボード操作を有効化します: \"/\" で検索へ、\"[\" と \"]\" でグループ間を移動、Alt+P でモードを切り替え。',
        'ko': '파워 유저 모드는 모든 그룹을 표시하고, 레이아웃을 조밀하게 하며, 키보드 계층을 활성화합니다: \"/\" 검색 이동, \"[\" 및 \"]\" 그룹 간 이동, Alt+P 모드 전환.',
        'nl': 'De power-user-modus toont alle groepen, maakt het strakker en activeert het toetsenbord: \"/\" focusst de zoekbalk, \"[\" en \"]\" wisselen van groep, Alt+P schakelt de modus.',
        'pl': 'Tryb zaawansowany pokazuje wszystkie grupy, zagęszcza układ i włącza obsługę klawiatury: \"/\" przechodzi do wyszukiwania, \"[\" i \"]\" zmieniają grupę, Alt+P przełącza tryb.',
        'pt-BR': 'O modo usuário avançado revela todos os grupos, compacta o layout e ativa o teclado: \"/\" foca a busca, \"[\" e \"]\" mudam de grupo, Alt+P alterna o modo.',
        'pt-PT': 'O modo de utilizador avançado revela todos os grupos, compacta a disposição e ativa o teclado: \"/\" foca a pesquisa, \"[\" e \"]\" mudam de grupo, Alt+P alterna o modo.',
        'ru': 'Режим для опытных показывает все группы, уплотняет интерфейс и включает клавиатуру: \"/\" — поиск, \"[\" и \"]\" — переход между группами, Alt+P — переключение режима.',
        'sv': 'Det avancerade användarläget visar alla grupper, tätnar layouten och aktiverar tangentbordet: \"/\" fokuserar sökrutan, \"[\" och \"]\" byter grupp, Alt+P växlar läget.',
        'th': 'โหมดผู้ใช้ขั้นสูงแสดงทุกกลุ่ม จัดเลย์เอาต์แบบแน่น และเปิดชั้นคีย์บอร์ด: \"/\" โฟกัสช่องค้นหา \"[\" และ \"]\" สลับกลุ่ม Alt+P สลับโหมด',
        'tr': 'Güç kullanıcı modu tüm grupları gösterir, düzeni sıkılaştırır ve klavye katmanını açar: \"/\" aramaya odaklanır, \"[\" ve \"]\" gruplar arasında geçer, Alt+P modu değiştirir.',
        'uk': 'Режим досвідченого користувача показує всі групи, ущільнює інтерфейс і вмикає клавіатуру: \"/\" — пошук, \"[\" і \"]\" — перехід між групами, Alt+P — перемикання режиму.',
        'vi': 'Chế độ người dùng nâng cao hiển thị mọi nhóm, bố cục dày hơn và bật điều hướng bàn phím: \"/\" tới ô tìm kiếm, \"[\" và \"]\" chuyển nhóm, Alt+P bật/tắt chế độ.',
        'zh-CN': '高级用户模式显示全部分组、收紧布局并启用键盘操作：\"/\" 聚焦搜索，\"[\" 和 \"]\" 在分组间移动，Alt+P 切换模式。',
        'zh-TW': '進階使用者模式顯示全部分區、收緊版面並啟用鍵盤操作：\"/\" 聚焦搜尋，\"[\" 和 \"]\" 在分區間移動，Alt+P 切換模式。',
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
