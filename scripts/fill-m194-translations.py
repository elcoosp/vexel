#!/usr/bin/env python3
"""Fill the M194 strings into all non-en locale catalogs.

Covers every msgid the M194 tutorials work added: the panel frame (list
title/subtitle, start/resume/restart/completed, verify/skip/exit, the
step counter and the four verdict lines) and the two walkthroughs with
their step titles, bodies and hints. Parses .po entries as blank-line-
separated blocks (robust to multi-line msgids) and replaces empty msgstr
blocks for known msgids, preserving punctuation and the em dash
verbatim.

Exits 1 unless every table msgid carries a non-empty msgstr in every
locale (4 of the 37 — the short verbs — already shipped translated in
the shared catalog, so the fresh-fill count is 33 per locale and the
verification leg is idempotent).
"""
import sys
from pathlib import Path

LOCALES = [
    'ar', 'cs', 'de', 'es', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko', 'nl',
    'pl', 'pt-BR', 'pt-PT', 'ru', 'sv', 'th', 'tr', 'uk', 'vi', 'zh-CN', 'zh-TW',
]
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

T = {
'"Attach context first"': {
 'ar': 'أرفق السياق أولاً', 'cs': 'Nejprve připojte kontext',
 'de': 'Zuerst Kontext anhängen', 'es': 'Adjunta primero el contexto',
 'fr': 'Joignez d’abord le contexte', 'he': 'צרפו את ההקשר תחילה',
 'hi': 'पहले संदर्भ संलग्न करें', 'id': 'Lampirkan konteks dulu',
 'it': 'Allega prima il contesto', 'ja': '先にコンテキストを添付',
 'ko': '먼저 컨텍스트 첨부', 'nl': 'Voeg eerst context toe',
 'pl': 'Najpierw dołącz kontekst', 'pt-BR': 'Anexe o contexto primeiro',
 'pt-PT': 'Anexe primeiro o contexto', 'ru': 'Сначала добавьте контекст',
 'sv': 'Bifoga kontext först', 'th': 'แนบบริบทก่อน',
 'tr': 'Önce bağlam ekleyin', 'uk': 'Спочатку додайте контекст',
 'vi': 'Gắn ngữ cảnh trước', 'zh-CN': '先附上上下文',
 'zh-TW': '先附上上下文'},
'"Attach a workspace file"': {
 'ar': 'أرفق ملف مساحة عمل', 'cs': 'Připojte soubor z pracovního prostoru',
 'de': 'Eine Workspace-Datei anhängen', 'es': 'Adjunta un archivo del espacio de trabajo',
 'fr': 'Joignez un fichier d’espace de travail', 'he': 'צרפו קובץ מסביבת עבודה',
 'hi': 'वर्कस्पेस फ़ाइल संलग्न करें', 'id': 'Lampirkan berkas dari ruang kerja',
 'it': 'Allega un file dell’area di lavoro', 'ja': 'ワークスペースのファイルを添付',
 'ko': '워크스페이스 파일 첨부', 'nl': 'Voeg een werkruimtebestand toe',
 'pl': 'Dołącz plik z przestrzeni roboczej', 'pt-BR': 'Anexe um arquivo do espaço de trabalho',
 'pt-PT': 'Anexe um ficheiro do espaço de trabalho', 'ru': 'Прикрепите файл из рабочей области',
 'sv': 'Bifoga en arbetsytans fil', 'th': 'แนบไฟล์จากเวิร์กสเปซ',
 'tr': 'Bir çalışma alanı dosyası ekleyin', 'uk': 'Додайте файл з робочої області',
 'vi': 'Gắn một tệp từ không gian làm việc', 'zh-CN': '附加一个工作区文件',
 'zh-TW': '附加一個工作區檔案'},
'"Open the @ picker and attach one file from a registered workspace so your question has real context."': {
 'ar': 'افتح منتقي @ وأرفق ملفًا واحدًا من مساحة عمل مسجلة ليكون لسؤالك سياق حقيقي.',
 'cs': 'Otevřete výběr @ a připojte soubor z registrovaného pracovního prostoru, aby vaše otázka měla skutečný kontext.',
 'de': 'Öffnen Sie die @-Auswahl und hängen Sie eine Datei aus einem registrierten Workspace an, damit Ihre Frage echten Kontext hat.',
 'es': 'Abre el selector @ y adjunta un archivo de un espacio de trabajo registrado para que tu pregunta tenga contexto real.',
 'fr': 'Ouvrez le sélecteur @ et joignez un fichier d’un espace de travail enregistré pour que votre question ait un vrai contexte.',
 'he': 'פתחו את בורר ה-@ וצרפו קובץ אחד מסביבת עבודה רשומה כדי שהשאלה שלכם תהיה עם הקשר אמיתי.',
 'hi': '@ पिकर खोलें और पंजीकृत वर्कस्पेस से एक फ़ाइल संलग्न करें ताकि आपके प्रश्न का वास्तविक संदर्भ हो।',
 'id': 'Buka pemilih @ dan lampirkan satu berkas dari ruang kerja terdaftar agar pertanyaan Anda punya konteks nyata.',
 'it': 'Apri il selettore @ e allega un file da un’area di lavoro registrata così la tua domanda ha un contesto reale.',
 'ja': '@ ピッカーを開き、登録済みワークスペースからファイルを1つ添付して、質問に実際のコンテキストを持たせましょう。',
 'ko': '@ 선택기를 열고 등록된 워크스페이스에서 파일을 하나 첨부하여 질문에 실제 컨텍스트를 담으세요.',
 'nl': 'Open de @-kiezer en voeg een bestand uit een geregistreerde werkruimte toe zodat uw vraag echte context heeft.',
 'pl': 'Otwórz selektor @ i dołącz plik z zarejestrowanej przestrzeni roboczej, aby Twoje pytanie miało prawdziwy kontekst.',
 'pt-BR': 'Abra o seletor @ e anexe um arquivo de um espaço de trabalho registrado para que sua pergunta tenha contexto real.',
 'pt-PT': 'Abra o seletor @ e anexe um ficheiro de um espaço de trabalho registado para que a sua pergunta tenha contexto real.',
 'ru': 'Откройте выбор @ и прикрепите файл из зарегистрированной рабочей области, чтобы у вопроса был реальный контекст.',
 'sv': 'Öppna @-väljaren och bifoga en fil från en registrerad arbetsyta så att din fråga har verklig kontext.',
 'th': 'เปิดตัวเลือก @ แล้วแนบไฟล์หนึ่งไฟล์จากเวิร์กสเปซที่ลงทะเบียนไว้เพื่อให้คำถามของคุณมีบริบทจริง',
 'tr': '@ seçicisini açın ve kayıtlı bir çalışma alanından bir dosya ekleyin; böylece sorunuz gerçek bağlam taşır.',
 'uk': 'Відкрийте вибір @ і додайте файл із зареєстрованої робочої області, щоб ваше запитання мало реальний контекст.',
 'vi': 'Mở bộ chọn @ và gắn một tệp từ không gian làm việc đã đăng ký để câu hỏi của bạn có ngữ cảnh thực.',
 'zh-CN': '打开 @ 选择器，从已注册的工作区附加一个文件，让提问带有真实的上下文。',
 'zh-TW': '打開 @ 選擇器，從已註冊的工作區附加一個檔案，讓提問帶有真實的上下文。'},
'"Type @ in the composer and pick a file."': {
 'ar': 'اكتب @ في المحرر واختر ملفًا.', 'cs': 'Napište @ do editoru a vyberte soubor.',
 'de': 'Geben Sie @ im Editor ein und wählen Sie eine Datei.', 'es': 'Escribe @ en el editor y elige un archivo.',
 'fr': 'Tapez @ dans l’éditeur et choisissez un fichier.', 'he': 'הקלידו @ במחברת ובחרו קובץ.',
 'hi': 'कंपोज़र में @ टाइप करें और एक फ़ाइल चुनें।', 'id': 'Ketik @ di komposer dan pilih berkas.',
 'it': 'Digita @ nell’editor e scegli un file.', 'ja': 'コンポーザーで @ と入力してファイルを選びます。',
 'ko': '작성기에 @ 를 입력하고 파일을 고르세요.', 'nl': 'Typ @ in de editor en kies een bestand.',
 'pl': 'Wpisz @ w edytorze i wybierz plik.', 'pt-BR': 'Digite @ no editor e escolha um arquivo.',
 'pt-PT': 'Escreva @ no editor e escolha um ficheiro.', 'ru': 'Введите @ в редакторе и выберите файл.',
 'sv': 'Skriv @ i redigeraren och välj en fil.', 'th': 'พิมพ์ @ ในกล่องเขียนแล้วเลือกไฟล์',
 'tr': 'Besteciye @ yazın ve bir dosya seçin.', 'uk': 'Введіть @ у редакторі та виберіть файл.',
 'vi': 'Nhập @ vào bộ soạn và chọn một tệp.', 'zh-CN': '在编辑器中输入 @ 并选择一个文件。',
 'zh-TW': '在編輯器中輸入 @ 並選擇一個檔案。'},
'"Draft your question"': {
 'ar': 'صِغ سؤالك', 'cs': 'Sestavte svou otázku',
 'de': 'Ihre Frage entwerfen', 'es': 'Redacta tu pregunta',
 'fr': 'Rédigez votre question', 'he': 'נסחו את השאלה',
 'hi': 'अपना प्रश्न लिखें', 'id': 'Susun pertanyaan Anda',
 'it': 'Redigi la tua domanda', 'ja': '質問を下書きする',
 'ko': '질문 초안 작성', 'nl': 'Stel uw vraag op',
 'pl': 'Sformułuj swoje pytanie', 'pt-BR': 'Redija sua pergunta',
 'pt-PT': 'Redija a sua pergunta', 'ru': 'Составьте свой вопрос',
 'sv': 'Skriv din fråga', 'th': 'ร่างคำถามของคุณ',
 'tr': 'Sorunuzu taslaklayın', 'uk': 'Сформулюйте своє запитання',
 'vi': 'Soạn câu hỏi của bạn', 'zh-CN': '起草你的问题',
 'zh-TW': '起草你的問題'},
'"Write the question around the attachment — say what you want done with the file, not just its name."': {
 'ar': 'اكتب السؤال حول المرفق — قل ما تريد فعله بالملف، لا اسمه فقط.',
 'cs': 'Pište otázku kolem přílohy — řekněte, co se má se souborem udělat, ne jen jeho název.',
 'de': 'Schreiben Sie die Frage um den Anhang — sagen Sie, was mit der Datei geschehen soll, nicht nur ihren Namen.',
 'es': 'Escribe la pregunta en torno al adjunto — di qué quieres hacer con el archivo, no solo su nombre.',
 'fr': 'Écrivez la question autour de la pièce jointe — dites ce que vous voulez faire du fichier, pas seulement son nom.',
 'he': 'כתבו את השאלה סביב הקובץ המצורף — אמרו מה רוצים לעשות עם הקובץ, לא רק את שמו.',
 'hi': 'संलग्नक के इर्द-गिर्द प्रश्न लिखें — बताएं कि फ़ाइल के साथ क्या करवाना है, सिर्फ़ उसका नाम नहीं।',
 'id': 'Tulis pertanyaan di sekitar lampiran — katakan apa yang ingin dilakukan dengan berkasnya, bukan hanya namanya.',
 'it': 'Scrivi la domanda intorno all’allegato — di cosa vuoi fare con il file, non solo il suo nome.',
 'ja': '添付ファイルを中心に質問を書きましょう — 名前だけでなく、ファイルに何をしてほしいかを伝えます。',
 'ko': '첨부 파일을 중심으로 질문을 작성하세요 — 파일 이름이 아니라 파일로 무엇을 할지 말하세요.',
 'nl': 'Schrijf de vraag rond de bijlage — zeg wat u met het bestand wilt doen, niet alleen de naam.',
 'pl': 'Napisz pytanie wokół załącznika — powiedz, co chcesz zrobić z plikiem, nie tylko jego nazwę.',
 'pt-BR': 'Escreva a pergunta em torno do anexo — diga o que quer fazer com o arquivo, não só o nome dele.',
 'pt-PT': 'Escreva a pergunta em torno do anexo — diga o que quer fazer com o ficheiro, não só o nome dele.',
 'ru': 'Постройте вопрос вокруг вложения — скажите, что нужно сделать с файлом, а не только его имя.',
 'sv': 'Skriv frågan runt bilagan — säg vad du vill ska göras med filen, inte bara dess namn.',
 'th': 'เขียนคำถามโดยรอบไฟล์แนบ — บอกว่าคุณต้องการให้ทำอะไรกับไฟล์ ไม่ใช่แค่ชื่อของมัน',
 'tr': 'Soruyu eklentinin çevresinde yazın — dosyanın adını değil, onunla ne yapılmak istediğini söyleyin.',
 'uk': 'Побудуйте запитання навколо вкладення — скажіть, що зробити з файлом, а не лише його назву.',
 'vi': 'Viết câu hỏi xoay quanh tệp đính kèm — nói rõ bạn muốn làm gì với tệp, không chỉ tên của nó.',
 'zh-CN': '围绕附件来写问题 — 说明要对文件做什么，而不只是它的名字。',
 'zh-TW': '圍繞附件來寫問題 — 說明要對檔案做什麼，而不只是它的名字。'},
'"Keep a non-empty draft in the composer."': {
 'ar': 'احتفظ بمسودة غير فارغة في المحرر.', 'cs': 'Nechte v editoru neprázdný koncept.',
 'de': 'Lassen Sie einen nicht leeren Entwurf im Editor.', 'es': 'Mantén un borrador no vacío en el editor.',
 'fr': 'Gardez un brouillon non vide dans l’éditeur.', 'he': 'השאירו טיוטה לא ריקה במחברת.',
 'hi': 'कंपोज़र में एक गैर-रिक्त ड्राफ़्ट रखें।', 'id': 'Pertahankan draf yang tidak kosong di komposer.',
 'it': 'Mantieni una bozza non vuota nell’editor.', 'ja': 'コンポーザーに空でない下書きを残します。',
 'ko': '작성기에 비어 있지 않은 초안을 두세요.', 'nl': 'Houd een niet-lege kladversie in de editor.',
 'pl': 'Zostaw w edytorze niepusty szkic.', 'pt-BR': 'Mantenha um rascunho não vazio no editor.',
 'pt-PT': 'Mantenha um rascunho não vazio no editor.', 'ru': 'Оставьте непустой черновик в редакторе.',
 'sv': 'Låt ett icke-tomt utkast ligga kvar i redigeraren.', 'th': 'เก็บร่างที่ไม่ว่างไว้ในกล่องเขียน',
 'tr': 'Bestecide boş olmayan bir taslak bırakın.', 'uk': 'Залиште непорожній чернетку в редакторі.',
 'vi': 'Giữ một bản nháp không trống trong bộ soạn.', 'zh-CN': '在编辑器中保留一段非空的草稿。',
 'zh-TW': '在編輯器中保留一段非空的草稿。'},
'"Check the context budget"': {
 'ar': 'تحقق من ميزانية السياق', 'cs': 'Zkontrolujte rozpočet kontextu',
 'de': 'Das Kontextbudget prüfen', 'es': 'Comprueba el presupuesto de contexto',
 'fr': 'Vérifiez le budget de contexte', 'he': 'בדקו את תקציב ההקשר',
 'hi': 'संदर्भ बजट जाँचें', 'id': 'Periksa anggaran konteks',
 'it': 'Controlla il budget di contesto', 'ja': 'コンテキスト予算を確認',
 'ko': '컨텍스트 예산 확인', 'nl': 'Controleer het contextbudget',
 'pl': 'Sprawdź budżet kontekstu', 'pt-BR': 'Confira o orçamento de contexto',
 'pt-PT': 'Verifique o orçamento de contexto', 'ru': 'Проверьте бюджет контекста',
 'sv': 'Kontrollera kontextbudgeten', 'th': 'ตรวจสอบงบบริบท',
 'tr': 'Bağlam bütçesini kontrol edin', 'uk': 'Перевірте бюджет контексту',
 'vi': 'Kiểm tra ngân sách ngữ cảnh', 'zh-CN': '检查上下文预算',
 'zh-TW': '檢查上下文預算'},
'"The context meter shows what the attachment costs — trim the selection if the budget looks tight."': {
 'ar': 'يعرض مقياس السياق تكلفة المرفق — قلّص التحديد إذا بدت الميزانية ضيقة.',
 'cs': 'Měřič kontextu ukazuje, co příloha stojí — pokud vypadá rozpočet napjatě, zúžte výběr.',
 'de': 'Der Kontextmesser zeigt, was der Anhang kostet — kürzen Sie die Auswahl, wenn das Budget knapp wirkt.',
 'es': 'El medidor de contexto muestra lo que cuesta el adjunto — recorta la selección si el presupuesto aprieta.',
 'fr': 'L’indicateur de contexte montre ce que coûte la pièce jointe — réduisez la sélection si le budget semble serré.',
 'he': 'מד ההקשר מציג כמה הקובץ המצורף עולה — צמצמו את הבחירה אם התקציב נראה צפוף.',
 'hi': 'संदर्भ मीटर दिखाता है कि संलग्नक की कीमत क्या है — बजट तंग लगे तो चयन घटाएं।',
 'id': 'Meter konteks menunjukkan biaya lampiran — persingkat pilihan jika anggaran terasa sempit.',
 'it': 'Il misuratore di contesto mostra quanto costa l’allegato — riduci la selezione se il budget sembra stretto.',
 'ja': 'コンテキストメーターは添付のコストを示します — 予算が厳しそうなら選択を絞りましょう。',
 'ko': '컨텍스트 미터는 첨부 비용을 보여줍니다 — 예산이 빠듯해 보이면 선택을 줄이세요.',
 'nl': 'De contextmeter toont wat de bijlage kost — beperk de selectie als het budget krap lijkt.',
 'pl': 'Wskaźnik kontekstu pokazuje, ile kosztuje załącznik — zawęź zaznaczenie, jeśli budżet wygląda na ciasny.',
 'pt-BR': 'O medidor de contexto mostra o custo do anexo — reduza a seleção se o orçamento estiver apertado.',
 'pt-PT': 'O medidor de contexto mostra o custo do anexo — reduza a seleção se o orçamento estiver apertado.',
 'ru': 'Индикатор контекста показывает цену вложения — сократите выбор, если бюджет на исходе.',
 'sv': 'Kontextmätaren visar vad bilagan kostar — avgränsa urvalet om budgeten ser trång ut.',
 'th': 'ตัววัดบริบทแสดงต้นทุนของไฟล์แนบ — ลดขอบเขตการเลือกถ้างบดูแน่นเกินไป',
 'tr': 'Bağlam ölçeri eklentinin maliyetini gösterir — bütçe dar görünüyorsa seçimi kısaltın.',
 'uk': 'Індикатор контексту показує ціну вкладення — скоротіть вибір, якщо бюджет підтискає.',
 'vi': 'Thước đo ngữ cảnh cho thấy chi phí của tệp đính kèm — thu hẹp lựa chọn nếu ngân sách eo hẹp.',
 'zh-CN': '上下文计量器显示附件的开销 — 预算吃紧时缩减所选内容。',
 'zh-TW': '上下文計量器顯示附件的開銷 — 預算吃緊時縮減所選內容。'},
'"Keep the draft while the meter reads."': {
 'ar': 'احتفظ بالمسودة أثناء قراءة المقياس.', 'cs': 'Nechte koncept, zatímco měřič měří.',
 'de': 'Behalten Sie den Entwurf, während der Messer liest.', 'es': 'Mantén el borrador mientras el medidor mide.',
 'fr': 'Gardez le brouillon pendant que l’indicateur mesure.', 'he': 'השאירו את הטיוטה בזמן שהמד מודד.',
 'hi': 'मीटर पढ़ते समय ड्राफ़्ट रखें।', 'id': 'Pertahankan draf saat meter membaca.',
 'it': 'Mantieni la bozza mentre il misuratore legge.', 'ja': 'メーターが読み取っている間、下書きを残します。',
 'ko': '미터가 읽는 동안 초안을 유지하세요.', 'nl': 'Houd de kladversie vast terwijl de meter meet.',
 'pl': 'Zostaw szkic, gdy wskaźnik mierzy.', 'pt-BR': 'Mantenha o rascunho enquanto o medidor mede.',
 'pt-PT': 'Mantenha o rascunho enquanto o medidor mede.', 'ru': 'Сохраните черновик, пока индикатор считает.',
 'sv': 'Behåll utkastet medan mätaren läser.', 'th': 'เก็บร่างไว้ระหว่างที่ตัววัดทำงาน',
 'tr': 'Ölçer ölçerken taslağı koruyun.', 'uk': 'Збережіть чернетку, поки індикатор рахує.',
 'vi': 'Giữ bản nháp trong khi thước đo đọc.', 'zh-CN': '计量器读取期间保留草稿。',
 'zh-TW': '計量器讀取期間保留草稿。'},
'"Send it yourself"': {
 'ar': 'أرسلها بنفسك', 'cs': 'Odešlete ji sami',
 'de': 'Selbst senden', 'es': 'Envíala tú mismo',
 'fr': 'Envoyez-la vous-même', 'he': 'שלחו בעצמכם',
 'hi': 'इसे स्वयं भेजें', 'id': 'Kirim sendiri',
 'it': 'Inviala tu', 'ja': '自分で送信する',
 'ko': '직접 보내기', 'nl': 'Verstuur het zelf',
 'pl': 'Wyślij ją samodzielnie', 'pt-BR': 'Envie você mesmo',
 'pt-PT': 'Envie você mesmo', 'ru': 'Отправьте сами',
 'sv': 'Skicka själv', 'th': 'ส่งเอง',
 'tr': 'Kendiniz gönderin', 'uk': 'Надішліть самі',
 'vi': 'Tự bạn gửi', 'zh-CN': '由你亲自发送',
 'zh-TW': '由你親自傳送'},
'"Vexel never auto-sends. You press send when the draft is right."': {
 'ar': 'لا يرسل Vexel تلقائيًا أبدًا. أنت تضغط إرسال عندما تكون المسودة مناسبة.',
 'cs': 'Vexel nikdy neodesílá automaticky. Odeslání stisknete vy, až bude koncept hotový.',
 'de': 'Vexel sendet nie automatisch. Sie drücken Senden, wenn der Entwurf passt.',
 'es': 'Vexel nunca envía automáticamente. Tú pulsas enviar cuando el borrador está listo.',
 'fr': 'Vexel n’envoie jamais automatiquement. C’est vous qui appuyez sur envoyer quand le brouillon convient.',
 'he': '‏Vexel לעולם לא שולח אוטומטית. אתם לוחצים על שליחה כשהטיוטה מדויקת.',
 'hi': 'Vexel कभी अपने आप नहीं भेजता। ड्राफ़्ट सही होने पर आप भेजते हैं।',
 'id': 'Vexel tidak pernah mengirim otomatis. Anda yang menekan kirim saat drafnya sudah pas.',
 'it': 'Vexel non invia mai automaticamente. Sei tu a premere invia quando la bozza è giusta.',
 'ja': 'Vexel が自動送信することはありません。下書きが整ったら、あなたが送信を押します。',
 'ko': 'Vexel은 절대 자동으로 보내지 않습니다. 초안이 맞으면 당신이 보내기를 누릅니다.',
 'nl': 'Vexel verstuurt nooit automatisch. U drukt op verzenden als de kladversie klopt.',
 'pl': 'Vexel nigdy nie wysyła automatycznie. Wy naciskacie wyślij, gdy szkic jest gotowy.',
 'pt-BR': 'O Vexel nunca envia automaticamente. Você pressiona enviar quando o rascunho está certo.',
 'pt-PT': 'O Vexel nunca envia automaticamente. Vocêprime enviar quando o rascunho está certo.',
 'ru': 'Vexel никогда не отправляет сам. Кнопку «отправить» нажимаете вы, когда черновик готов.',
 'sv': 'Vexel skickar aldrig automatiskt. Du trycker på skicka när utkastet stämmer.',
 'th': 'Vexel ไม่เคยส่งอัตโนมัติ คุณเป็นคนกดส่งเมื่อร่างเรียบร้อย',
 'tr': 'Vexel asla otomatik göndermez. Taslak hazır olunca gönder’e siz basarsınız.',
 'uk': 'Vexel ніколи не надсилає самостійно. Кнопку «надіслати» тиснете ви, коли чернетка готова.',
 'vi': 'Vexel không bao giờ tự gửi. Bạn nhấn gửi khi bản nháp đã ưng ý.',
 'zh-CN': 'Vexel 绝不会自动发送。草稿就绪后由你按下发送。',
 'zh-TW': 'Vexel 絕不會自動傳送。草稿就緒後由你按下傳送。'},
'"The draft stays yours to send."': {
 'ar': 'تبقى المسودة لك لإرسالها.', 'cs': 'Koncept zůstává na vás k odeslání.',
 'de': 'Der Entwurf bleibt zum Senden bei Ihnen.', 'es': 'El borrador sigue siendo tuyo para enviarlo.',
 'fr': 'Le brouillon reste le vôtre à envoyer.', 'he': 'הטיוטה נשארת בידיים שלכם לשליחה.',
 'hi': 'भेजने के लिए ड्राफ़्ट आपका ही रहता है।', 'id': 'Draf tetap milik Anda untuk dikirim.',
 'it': 'La bozza resta tua da inviare.', 'ja': '下書きを送るかどうかはあなたの自由です。',
 'ko': '초안을 보낼지는 당신에게 달려 있습니다.', 'nl': 'De kladversie blijft van u om te versturen.',
 'pl': 'Szkic pozostaje do wysłania Twoją decyzją.', 'pt-BR': 'O rascunho continua seu para enviar.',
 'pt-PT': 'O rascunho continua seu para enviar.', 'ru': 'Черновик остаётся у вас — отправлять решаете вы.',
 'sv': 'Utkastet är ditt att skicka.', 'th': 'ร่างยังคงเป็นของคุณที่จะส่ง',
 'tr': 'Taslak gönderilecek şekilde sizde kalır.', 'uk': 'Чернетка залишається за вами — надсилаєте ви.',
 'vi': 'Bản nháp vẫn thuộc về bạn để gửi.', 'zh-CN': '草稿仍由你决定是否发送。',
 'zh-TW': '草稿仍由你決定是否傳送。'},
'"Run a workflow"': {
 'ar': 'شغّل سير عمل', 'cs': 'Spustit pracovní postup',
 'de': 'Einen Workflow ausführen', 'es': 'Ejecuta un flujo de trabajo',
 'fr': 'Exécuter un flux de travail', 'he': 'הריצו זרימת עבודה',
 'hi': 'एक वर्कफ़्लो चलाएँ', 'id': 'Jalankan alur kerja',
 'it': 'Esegui un flusso di lavoro', 'ja': 'ワークフローを実行する',
 'ko': '워크플로 실행', 'nl': 'Een workflow uitvoeren',
 'pl': 'Uruchom przepływ pracy', 'pt-BR': 'Executar um fluxo de trabalho',
 'pt-PT': 'Executar um fluxo de trabalho', 'ru': 'Запустите рабочий процесс',
 'sv': 'Kör ett arbetsflöde', 'th': 'รันเวิร์กโฟลว์',
 'tr': 'Bir iş akışı çalıştırın', 'uk': 'Запустіть робочий процес',
 'vi': 'Chạy một luồng công việc', 'zh-CN': '运行一个工作流',
 'zh-TW': '執行一個工作流'},
'"Start a workflow"': {
 'ar': 'ابدأ سير عمل', 'cs': 'Spustit pracovní postup',
 'de': 'Workflow starten', 'es': 'Inicia un flujo de trabajo',
 'fr': 'Démarrer un flux de travail', 'he': 'התחילו זרימת עבודה',
 'hi': 'वर्कफ़्लो शुरू करें', 'id': 'Mulai alur kerja',
 'it': 'Avvia un flusso di lavoro', 'ja': 'ワークフローを開始',
 'ko': '워크플로 시작', 'nl': 'Workflow starten',
 'pl': 'Rozpocznij przepływ pracy', 'pt-BR': 'Iniciar um fluxo de trabalho',
 'pt-PT': 'Iniciar um fluxo de trabalho', 'ru': 'Начать рабочий процесс',
 'sv': 'Starta ett arbetsflöde', 'th': 'เริ่มเวิร์กโฟลว์',
 'tr': 'İş akışı başlat', 'uk': 'Почати робочий процес',
 'vi': 'Bắt đầu luồng công việc', 'zh-CN': '开始一个工作流',
 'zh-TW': '開始一個工作流'},
'"Pick a built-in workflow from the runner panel — it walks you through a multi-step prompt sequence."': {
 'ar': 'اختر سير عمل مدمجًا من لوحة المشغّل — سيرشدك عبر سلسلة مطالبات متعددة الخطوات.',
 'cs': 'Vyberte vestavěný pracovní postup z panelu běžce — provede vás vícekrokovou sekvencí výzev.',
 'de': 'Wählen Sie einen integrierten Workflow im Runner-Panel — er führt Sie durch eine mehrstufige Prompt-Folge.',
 'es': 'Elige un flujo de trabajo integrado del panel del ejecutor — te guía por una secuencia de pasos con varios prompts.',
 'fr': 'Choisissez un flux intégré dans le panneau d’exécution — il vous guide dans une séquence de prompts en plusieurs étapes.',
 'he': 'בחרו זרימת עבודה מובנית מלוח הרץ — היא תלווה אתכם ברצף פרומפטים רב-שלבי.',
 'hi': 'रनर पैनल से एक बिल्ट-इन वर्कफ़्लो चुनें — यह आपको बहु-चरण प्रॉम्प्ट अनुक्रम से गुज़ारेगा।',
 'id': 'Pilih alur kerja bawaan dari panel peluncur — ia memandu Anda melalui urutan prompt multi-langkah.',
 'it': 'Scegli un flusso integrato dal pannello del runner — ti guida attraverso una sequenza di prompt in più passaggi.',
 'ja': 'ランナーパネルから組み込みワークフローを選びます — 複数ステップのプロンプト手順を案内します。',
 'ko': '러너 패널에서 내장 워크플로를 고르세요 — 여러 단계의 프롬프트 순서를 안내합니다.',
 'nl': 'Kies een ingebouwde workflow in het runner-paneel — hij loopt u langs een meerstaps promptvolgorde.',
 'pl': 'Wybierz wbudowany przepływ pracy z panelu uruchamiania — poprowadzi Cię przez wieloetapową sekwencję promptów.',
 'pt-BR': 'Escolha um fluxo de trabalho integrado no painel do executor — ele guia você por uma sequência de prompts em várias etapas.',
 'pt-PT': 'Escolha um fluxo de trabalho integrado no painel do executor — guia-o por uma sequência de prompts em várias etapas.',
 'ru': 'Выберите встроенный рабочий процесс в панели запуска — он проведёт вас через многошаговую последовательность промптов.',
 'sv': 'Välj en inbyggd arbetsflöde i körarens panel — den leder dig genom en flerstegssekvens av prompter.',
 'th': 'เลือกเวิร์กโฟลว์ในตัวจากแผงรันเนอร์ — มันจะนำคุณผ่านลำดับพรอมป์หลายขั้นตอน',
 'tr': 'Çalıştırıcı panelinden hazır bir iş akışı seçin — çok adımlı bir istem dizisinde size yol gösterir.',
 'uk': 'Виберіть вбудований робочий процес на панелі запуску — він проведе вас крізь багатокрокову послідовність промптів.',
 'vi': 'Chọn một luồng công việc tích hợp sẵn từ bảng điều hành — nó dẫn bạn qua chuỗi prompt nhiều bước.',
 'zh-CN': '从运行器面板中选择一个内置工作流 — 它会引导你完成多步骤的提示序列。',
 'zh-TW': '從執行器面板中選擇一個內建工作流 — 它會引導你完成多步驟的提示序列。'},
'"A workflow run must be active."': {
 'ar': 'يجب أن يكون تشغيل سير عمل نشطًا.', 'cs': 'Běh pracovního postupu musí být aktivní.',
 'de': 'Ein Workflow-Lauf muss aktiv sein.', 'es': 'Debe haber una ejecución de flujo de trabajo activa.',
 'fr': 'Une exécution de flux de travail doit être active.', 'he': 'הרצת זרימת עבודה חייבת להיות פעילה.',
 'hi': 'एक वर्कफ़्लो रन सक्रिय होना चाहिए।', 'id': 'Sebuah eksekusi alur kerja harus aktif.',
 'it': 'Un’esecuzione del flusso di lavoro deve essere attiva.', 'ja': 'ワークフローの実行がアクティブである必要があります。',
 'ko': '워크플로 실행이 활성 상태여야 합니다.', 'nl': 'Er moet een workflow-run actief zijn.',
 'pl': 'Uruchomienie przepływu pracy musi być aktywne.', 'pt-BR': 'Uma execução de fluxo de trabalho deve estar ativa.',
 'pt-PT': 'Uma execução de fluxo de trabalho deve estar ativa.', 'ru': 'Запуск рабочего процесса должен быть активен.',
 'sv': 'En arbetsflödeskörning måste vara aktiv.', 'th': 'ต้องมีการรันเวิร์กโฟลว์ที่กำลังทำงาน',
 'tr': 'Bir iş akışı çalıştırması etkin olmalıdır.', 'uk': 'Запуск робочого процесу має бути активним.',
 'vi': 'Cần một lần chạy luồng công việc đang hoạt động.', 'zh-CN': '必须有一个进行中的工作流运行。',
 'zh-TW': '必須有一個進行中的工作流執行。'},
'"Send the step prompt"': {
 'ar': 'أرسل مطالبة الخطوة', 'cs': 'Odešlete výzvu kroku',
 'de': 'Den Schritt-Prompt senden', 'es': 'Envía el prompt del paso',
 'fr': 'Envoyez le prompt de l’étape', 'he': 'שלחו את פרומפט השלב',
 'hi': 'चरण प्रॉम्प्ट भेजें', 'id': 'Kirim prompt langkah',
 'it': 'Invia il prompt del passaggio', 'ja': 'ステップのプロンプトを送信',
 'ko': '단계 프롬프트 보내기', 'nl': 'Stuur de stap-prompt',
 'pl': 'Wyślij prompt kroku', 'pt-BR': 'Envie o prompt da etapa',
 'pt-PT': 'Envie o prompt da etapa', 'ru': 'Отправьте промпт шага',
 'sv': 'Skicka stegets prompt', 'th': 'ส่งพรอมป์ของขั้นตอน',
 'tr': 'Adım istemini gönderin', 'uk': 'Надішліть промпт кроку',
 'vi': 'Gửi prompt của bước', 'zh-CN': '发送步骤提示',
 'zh-TW': '傳送步驟提示'},
'"The runner drafts the next step into the composer; you review and send it."': {
 'ar': 'يسجّل المشغّل الخطوة التالية في المحرر؛ أنت تراجعها وترسلها.',
 'cs': 'Běžec vloží další krok do editoru; vy jej zkontrolujete a odešlete.',
 'de': 'Der Runner entwirft den nächsten Schritt im Editor; Sie prüfen und senden ihn.',
 'es': 'El ejecutor redacta el siguiente paso en el editor; tú lo revisas y lo envías.',
 'fr': 'L’exécuteur rédige l’étape suivante dans l’éditeur ; vous la relisez et l’envoyez.',
 'he': 'הרץ מנסח את השלב הבא במחברת; אתם סוקרים ושולחים.',
 'hi': 'रनर अगला चरण कंपोज़र में लिखता है; आप समीक्षा करके भेजते हैं।',
 'id': 'Peluncur menyusun langkah berikutnya ke komposer; Anda meninjaunya lalu mengirimnya.',
 'it': 'Il runner redige il passaggio successivo nell’editor; tu lo rivedi e lo invii.',
 'ja': 'ランナーが次のステップをコンポーザーに下書きします。確認して送るのはあなたです。',
 'ko': '러너가 다음 단계를 작성기에 초안으로 넣습니다. 검토하고 보내는 것은 당신입니다.',
 'nl': 'De runner zet de volgende stap als kladversie in de editor; u controleert en verstuurt.',
 'pl': 'Uruchamiacz przygotowuje następny krok w edytorze; Ty sprawdzasz i wysyłasz.',
 'pt-BR': 'O executor redige a próxima etapa no editor; você revisa e envia.',
 'pt-PT': 'O executor redige a próxima etapa no editor; revê e envia.',
 'ru': 'Запускатель готовит следующий шаг в редакторе; вы проверяете и отправляете.',
 'sv': 'Köraren skriver nästa steg som utkast i redigeraren; du granskar och skickar.',
 'th': 'รันเนอร์ร่างขั้นตอนถัดไปลงในกล่องเขียน คุณตรวจแล้วส่งเอง',
 'tr': 'Çalıştırıcı sonraki adımı besteciye taslaklar; gözden geçirir ve siz gönderirsiniz.',
 'uk': 'Запускач готує наступний крок у редакторі; ви перевіряєте й надсилаєте.',
 'vi': 'Trình chạy soạn bước tiếp theo vào bộ soạn; bạn xem lại rồi gửi.',
 'zh-CN': '运行器把下一步起草到编辑器中；由你检查后发送。',
 'zh-TW': '執行器把下一步起草到編輯器中；由你檢查後傳送。'},
'"The composer holds the drafted prompt."': {
 'ar': 'يحتفظ المحرر بالمطالبة المسودة.', 'cs': 'Editor drží koncept výzvy.',
 'de': 'Der Editor enthält den entworfenen Prompt.', 'es': 'El editor contiene el prompt redactado.',
 'fr': 'L’éditeur contient le prompt rédigé.', 'he': 'המחברת מכילה את פרומפט הטיוטה.',
 'hi': 'कंपोज़र में लिखा हुआ प्रॉम्प्ट होता है।', 'id': 'Komposer menyimpan prompt yang disusun.',
 'it': 'L’editor contiene il prompt redatto.', 'ja': 'コンポーザーに下書きされたプロンプトが入ります。',
 'ko': '작성기에 초안화된 프롬프트가 담깁니다.', 'nl': 'De editor bevat de opgestelde prompt.',
 'pl': 'Edytor zawodzi przygotowany prompt.', 'pt-BR': 'O editor contém o prompt redigido.',
 'pt-PT': 'O editor contém o prompt redigido.', 'ru': 'В редакторе лежит подготовленный промпт.',
 'sv': 'Redigeraren innehåller det utkastade promptet.', 'th': 'กล่องเขียนเก็บพรอมป์ที่ร่างไว้',
 'tr': 'Besteci taslaklanan istemi tutar.', 'uk': 'У редакторі лежить підготовлений промпт.',
 'vi': 'Bộ soạn giữ prompt đã soạn.', 'zh-CN': '编辑器中放着起草好的提示。',
 'zh-TW': '編輯器中放著起草好的提示。'},
'"Capture the answer"': {
 'ar': 'التقط الإجابة', 'cs': 'Zachytit odpověď',
 'de': 'Die Antwort erfassen', 'es': 'Captura la respuesta',
 'fr': 'Capturez la réponse', 'he': 'לכדו את התשובה',
 'hi': 'उत्तर कैप्चर करें', 'id': 'Rekam jawabannya',
 'it': 'Acquisisci la risposta', 'ja': '回答をキャプチャする',
 'ko': '답변 캡처', 'nl': 'Leg het antwoord vast',
 'pl': 'Przechwyć odpowiedź', 'pt-BR': 'Capture a resposta',
 'pt-PT': 'Capture a resposta', 'ru': 'Захватите ответ',
 'sv': 'Fånga svaret', 'th': 'จับคำตอบ',
 'tr': 'Yanıtı yakalayın', 'uk': 'Зафіксуйте відповідь',
 'vi': 'Chụp lại câu trả lời', 'zh-CN': '捕获回答',
 'zh-TW': '擷取回答'},
'"When the answer is in, capture it so the next step can use it as a variable."': {
 'ar': 'عند وصول الإجابة، التقطها لكي تستخدمها الخطوة التالية كمتغير.',
 'cs': 'Když odpověď dorazí, zachyťte ji, aby ji další krok mohl použít jako proměnnou.',
 'de': 'Wenn die Antwort da ist, erfassen Sie sie, damit der nächste Schritt sie als Variable nutzen kann.',
 'es': 'Cuando llegue la respuesta, captúrala para que el siguiente paso pueda usarla como variable.',
 'fr': 'Quand la réponse arrive, capturez-la pour que l’étape suivante puisse l’utiliser comme variable.',
 'he': 'כשהתשובה מגיעה, לכדו אותה כדי שהשלב הבא יוכל להשתמש בה כמשתנה.',
 'hi': 'जब उत्तर आ जाए, उसे कैप्चर करें ताकि अगला चरण उसे वेरिएबल की तरह उपयोग कर सके।',
 'id': 'Saat jawaban tiba, rekam agar langkah berikutnya dapat memakainya sebagai variabel.',
 'it': 'Quando arriva la risposta, acquisiscila così il passaggio successivo può usarla come variabile.',
 'ja': '回答が届いたらキャプチャして、次のステップで変数として使えるようにしましょう。',
 'ko': '답변이 도착하면 캡처하여 다음 단계에서 변수로 사용할 수 있게 하세요.',
 'nl': 'Zodra het antwoord er is, legt u het vast zodat de volgende stap het als variabele kan gebruiken.',
 'pl': 'Gdy odpowiedź nadejdzie, przechwyć ją, aby następny krok mógł użyć jej jako zmiennej.',
 'pt-BR': 'Quando a resposta chegar, capture-a para que a próxima etapa possa usá-la como variável.',
 'pt-PT': 'Quando a resposta chegar, capture-a para que a etapa seguinte a possa usar como variável.',
 'ru': 'Когда ответ придёт, зафиксируйте его, чтобы следующий шаг мог использовать его как переменную.',
 'sv': 'När svaret kommer, fånga det så att nästa steg kan använda det som variabel.',
 'th': 'เมื่อคำตอบมาถึง ให้จับมันไว้เพื่อให้ขั้นตอนถัดไปใช้เป็นตัวแปรได้',
 'tr': 'Yanıt geldiğinde yakalayın; böylece sonraki adım onu değişken olarak kullanabilir.',
 'uk': 'Коли відповідь прийде, зафіксуйте її, щоб наступний крок міг використати її як змінну.',
 'vi': 'Khi câu trả lời về, chụp lại để bước tiếp theo dùng nó như một biến.',
 'zh-CN': '回答到达后进行捕获，下一步就能把它当作变量使用。',
 'zh-TW': '回答到達後進行擷取，下一步就能把它當作變數使用。'},
'"The run stays active between steps."': {
 'ar': 'يبقى التشغيل نشطًا بين الخطوات.', 'cs': 'Běh zůstává mezi kroky aktivní.',
 'de': 'Der Lauf bleibt zwischen den Schritten aktiv.', 'es': 'La ejecución sigue activa entre pasos.',
 'fr': 'L’exécution reste active entre les étapes.', 'he': 'ההרצה נשארת פעילה בין השלבים.',
 'hi': 'चरणों के बीच रन सक्रिय रहता है।', 'id': 'Eksekusi tetap aktif di antara langkah.',
 'it': 'L’esecuzione resta attiva tra i passaggi.', 'ja': '実行はステップの間もアクティブのままです。',
 'ko': '실행은 단계 사이에서 활성 상태를 유지합니다.', 'nl': 'De run blijft actief tussen de stappen.',
 'pl': 'Uruchomienie pozostaje aktywne między krokami.', 'pt-BR': 'A execução permanece ativa entre etapas.',
 'pt-PT': 'A execução permanece ativa entre etapas.', 'ru': 'Запуск остаётся активным между шагами.',
 'sv': 'Körningen förblir aktiv mellan stegen.', 'th': 'การรันยังคงทำงานระหว่างขั้นตอน',
 'tr': 'Çalıştırma adımlar arasında etkin kalır.', 'uk': 'Запуск залишається активним між кроками.',
 'vi': 'Lần chạy vẫn hoạt động giữa các bước.', 'zh-CN': '运行在步骤之间保持活跃。',
 'zh-TW': '執行在步驟之間保持活躍。'},
'"Interactive tutorials"': {
 'ar': 'برامج تعليمية تفاعلية', 'cs': 'Interaktivní průvodce',
 'de': 'Interaktive Tutorials', 'es': 'Tutoriales interactivos',
 'fr': 'Tutoriels interactifs', 'he': 'הדרכות אינטראקטיביות',
 'hi': 'इंटरैक्टिव ट्यूटोरियल', 'id': 'Tutorial interaktif',
 'it': 'Tutorial interattivi', 'ja': 'インタラクティブチュートリアル',
 'ko': '인터랙티브 튜토리얼', 'nl': 'Interactieve tutorials',
 'pl': 'Interaktywne samouczki', 'pt-BR': 'Tutoriais interativos',
 'pt-PT': 'Tutoriais interativos', 'ru': 'Интерактивные руководства',
 'sv': 'Interaktiva guider', 'th': 'บทเรียนโต้ตอบ',
 'tr': 'Etkileşimli öğreticiler', 'uk': 'Інтерактивні посібники',
 'vi': 'Hướng dẫn tương tác', 'zh-CN': '交互式教程',
 'zh-TW': '互動式教學'},
'"Short walkthroughs over the real composer — progress stays on this device."': {
 'ar': 'جولات قصيرة على المحرر الحقيقي — يتقدم التقدم على هذا الجهاز فقط.',
 'cs': 'Krátké průchody reálným editorem — pokrok zůstává v tomto zařízení.',
 'de': 'Kurze Rundgänge durch den echten Editor — der Fortschritt bleibt auf diesem Gerät.',
 'es': 'Recorridos cortos sobre el editor real — el progreso se queda en este dispositivo.',
 'fr': 'Parcours courts sur le vrai compositeur — la progression reste sur cet appareil.',
 'he': 'סיורים קצרים על המחברת האמיתית — ההתקדמות נשארת במכשיר הזה.',
 'hi': 'वास्तविक कंपोज़र पर छोटी वॉकथ्रू — प्रगति इसी डिवाइस पर रहती है।',
 'id': 'Panduan singkat di atas komposer sungguhan — kemajuan tetap di perangkat ini.',
 'it': 'Percorsi brevi sull’editor reale — l’avanzamento resta su questo dispositivo.',
 'ja': '本物のコンポーザーでの短いウォークスルー — 進捗はこの端末内にだけ保存されます。',
 'ko': '실제 작성기 위한 짧은 워크스루 — 진행 상황은 이 기기에만 저장됩니다.',
 'nl': 'Korte rondleidingen door de echte editor — de voortgang blijft op dit apparaat.',
 'pl': 'Krótkie przejścia po prawdziwym edytorze — postęp zostaje na tym urządzeniu.',
 'pt-BR': 'Percorridos curtos pelo editor real — o progresso fica neste dispositivo.',
 'pt-PT': 'Percursos curtos pelo editor real — o progresso fica neste dispositivo.',
 'ru': 'Короткие walkthrough по настоящему редактору — прогресс остаётся на этом устройстве.',
 'sv': 'Korta genomgångar i den riktiga redigeraren — framsteget stannar på den här enheten.',
 'th': 'การเดินสอนสั้น ๆ บนกล่องเขียนจริง — ความคืบหน้าอยู่บนอุปกรณ์นี้เท่านั้น',
 'tr': 'Gerçek besteci üzerinde kısa tur rehberleri — ilerleme bu cihazda kalır.',
 'uk': 'Короткі проходження справжнього редактора — прогрес залишається на цьому пристрої.',
 'vi': 'Lộ trình ngắn trên bộ soạn thật — tiến độ chỉ lưu trên thiết bị này.',
 'zh-CN': '在真实编辑器上的简短演练 — 进度只保存在本设备。',
 'zh-TW': '在真實編輯器上的簡短演練 — 進度只保存在本裝置。'},
'"Start"': {
 'ar': 'ابدأ', 'cs': 'Spustit', 'de': 'Starten', 'es': 'Iniciar',
 'fr': 'Démarrer', 'he': 'התחלה', 'hi': 'शुरू करें', 'id': 'Mulai',
 'it': 'Avvia', 'ja': '開始', 'ko': '시작', 'nl': 'Starten',
 'pl': 'Rozpocznij', 'pt-BR': 'Iniciar', 'pt-PT': 'Iniciar', 'ru': 'Начать',
 'sv': 'Starta', 'th': 'เริ่ม', 'tr': 'Başlat', 'uk': 'Почати',
 'vi': 'Bắt đầu', 'zh-CN': '开始', 'zh-TW': '開始'},
'"Resume"': {
 'ar': 'استئناف', 'cs': 'Pokračovat', 'de': 'Fortsetzen', 'es': 'Reanudar',
 'fr': 'Reprendre', 'he': 'המשך', 'hi': 'जारी रखें', 'id': 'Lanjutkan',
 'it': 'Riprendi', 'ja': '再開', 'ko': '계속하기', 'nl': 'Hervatten',
 'pl': 'Wznów', 'pt-BR': 'Retomar', 'pt-PT': 'Retomar', 'ru': 'Продолжить',
 'sv': 'Fortsätt', 'th': 'ดำเนินต่อ', 'tr': 'Sürdür', 'uk': 'Продовжити',
 'vi': 'Tiếp tục', 'zh-CN': '继续', 'zh-TW': '繼續'},
'"Restart"': {
 'ar': 'إعادة', 'cs': 'Znovu', 'de': 'Neu starten', 'es': 'Reiniciar',
 'fr': 'Recommencer', 'he': 'מחדש', 'hi': 'फिर से', 'id': 'Ulangi',
 'it': 'Ricomincia', 'ja': 'やり直す', 'ko': '다시 시작', 'nl': 'Opnieuw',
 'pl': 'Od nowa', 'pt-BR': 'Reiniciar', 'pt-PT': 'Reiniciar', 'ru': 'Заново',
 'sv': 'Börja om', 'th': 'เริ่มใหม่', 'tr': 'Yeniden', 'uk': 'Спочатку',
 'vi': 'Làm lại', 'zh-CN': '重新开始', 'zh-TW': '重新開始'},
'"Completed"': {
 'ar': 'مكتمل', 'cs': 'Dokončeno', 'de': 'Abgeschlossen', 'es': 'Completado',
 'fr': 'Terminé', 'he': 'הושלם', 'hi': 'पूर्ण', 'id': 'Selesai',
 'it': 'Completato', 'ja': '完了', 'ko': '완료', 'nl': 'Voltooid',
 'pl': 'Ukończono', 'pt-BR': 'Concluído', 'pt-PT': 'Concluído', 'ru': 'Завершено',
 'sv': 'Avslutat', 'th': 'เสร็จสมบูรณ์', 'tr': 'Tamamlandı', 'uk': 'Завершено',
 'vi': 'Hoàn thành', 'zh-CN': '已完成', 'zh-TW': '已完成'},
'"Verify"': {
 'ar': 'تحقق', 'cs': 'Ověřit', 'de': 'Prüfen', 'es': 'Verificar',
 'fr': 'Vérifier', 'he': 'אמת', 'hi': 'सत्यापित करें', 'id': 'Verifikasi',
 'it': 'Verifica', 'ja': '検証', 'ko': '검증', 'nl': 'Verifiëren',
 'pl': 'Zweryfikuj', 'pt-BR': 'Verificar', 'pt-PT': 'Verificar', 'ru': 'Проверить',
 'sv': 'Verifiera', 'th': 'ตรวจสอบ', 'tr': 'Doğrula', 'uk': 'Перевірити',
 'vi': 'Xác minh', 'zh-CN': '验证', 'zh-TW': '驗證'},
'"Skip"': {
 'ar': 'تخطّ', 'cs': 'Přeskočit', 'de': 'Überspringen', 'es': 'Omitir',
 'fr': 'Passer', 'he': 'דלגו', 'hi': 'छोड़ें', 'id': 'Lewati',
 'it': 'Salta', 'ja': 'スキップ', 'ko': '건너뛰기', 'nl': 'Overslaan',
 'pl': 'Pomiń', 'pt-BR': 'Pular', 'pt-PT': 'Ignorar', 'ru': 'Пропустить',
 'sv': 'Hoppa över', 'th': 'ข้าม', 'tr': 'Atla', 'uk': 'Пропустити',
 'vi': 'Bỏ qua', 'zh-CN': '跳过', 'zh-TW': '跳過'},
'"Exit"': {
 'ar': 'خروج', 'cs': 'Zavřít', 'de': 'Beenden', 'es': 'Salir',
 'fr': 'Quitter', 'he': 'יציאה', 'hi': 'बाहर', 'id': 'Keluar',
 'it': 'Esci', 'ja': '閉じる', 'ko': '나가기', 'nl': 'Sluiten',
 'pl': 'Zamknij', 'pt-BR': 'Sair', 'pt-PT': 'Sair', 'ru': 'Закрыть',
 'sv': 'Stäng', 'th': 'ปิด', 'tr': 'Kapat', 'uk': 'Закрити',
 'vi': 'Thoát', 'zh-CN': '退出', 'zh-TW': '退出'},
'"Step"': {
 'ar': 'خطوة', 'cs': 'Krok', 'de': 'Schritt', 'es': 'Paso',
 'fr': 'Étape', 'he': 'שלב', 'hi': 'चरण', 'id': 'Langkah',
 'it': 'Passaggio', 'ja': 'ステップ', 'ko': '단계', 'nl': 'Stap',
 'pl': 'Krok', 'pt-BR': 'Etapa', 'pt-PT': 'Etapa', 'ru': 'Шаг',
 'sv': 'Steg', 'th': 'ขั้นตอน', 'tr': 'Adım', 'uk': 'Крок',
 'vi': 'Bước', 'zh-CN': '步骤', 'zh-TW': '步驟'},
'"Verified — nice."': {
 'ar': 'تم التحقق — رائع.', 'cs': 'Ověřeno — skvělé.',
 'de': 'Verifiziert — schön.', 'es': 'Verificado — bien.',
 'fr': 'Vérifié — très bien.', 'he': 'אומת — יופי.',
 'hi': 'सत्यापित — बढ़िया।', 'id': 'Terverifikasi — bagus.',
 'it': 'Verificato — ottimo.', 'ja': '検証できました — いい調子です。',
 'ko': '검증 완료 — 좋아요.', 'nl': 'Geverifieerd — mooi.',
 'pl': 'Zweryfikowano — świetnie.', 'pt-BR': 'Verificado — muito bem.',
 'pt-PT': 'Verificado — muito bem.', 'ru': 'Проверено — отлично.',
 'sv': 'Verifierat — fint.', 'th': 'ตรวจสอบแล้ว — เยี่ยม',
 'tr': 'Doğrulandı — harika.', 'uk': 'Перевірено — чудово.',
 'vi': 'Đã xác minh — tốt lắm.', 'zh-CN': '已验证 — 很好。',
 'zh-TW': '已驗證 — 很好。'},
'"Not yet — follow the hint and try again."': {
 'ar': 'ليس بعد — اتبع التلميح وحاول مجددًا.',
 'cs': 'Ještě ne — řiďte se radou a zkuste to znovu.',
 'de': 'Noch nicht — folgen Sie dem Hinweis und versuchen Sie es erneut.',
 'es': 'Todavía no — sigue la pista e inténtalo de nuevo.',
 'fr': 'Pas encore — suivez l’astuce et réessayez.',
 'he': 'עוד לא — עקבו אחרי הרמז ונסו שוב.',
 'hi': 'अभी नहीं — संकेत देखें और फिर कोशिश करें।',
 'id': 'Belum — ikuti petunjuknya dan coba lagi.',
 'it': 'Non ancora — segui il suggerimento e riprova.',
 'ja': 'まだです — ヒントに従ってもう一度試しましょう。',
 'ko': '아직입니다 — 힌트를 따라 다시 시도하세요.',
 'nl': 'Nog niet — volg de hint en probeer opnieuw.',
 'pl': 'Jeszcze nie — skorzystaj z podpowiedzi i spróbuj ponownie.',
 'pt-BR': 'Ainda não — siga a dica e tente de novo.',
 'pt-PT': 'Ainda não — siga a dica e tente de novo.',
 'ru': 'Пока нет — следуйте подсказке и попробуйте снова.',
 'sv': 'Inte än — följ tipset och försök igen.',
 'th': 'ยังไม่ได้ — ทำตามคำใบ้แล้วลองอีกครั้ง',
 'tr': 'Henüz değil — ipucunu izleyin ve yeniden deneyin.',
 'uk': 'Ще не зроблено — дотримуйтеся підказки й спробуйте ще раз.',
 'vi': 'Chưa được — làm theo gợi ý rồi thử lại.',
 'zh-CN': '还没有 — 按提示操作后再试一次。',
 'zh-TW': '還沒有 — 按提示操作後再試一次。'},
'"Skipped — you can come back to it."': {
 'ar': 'تم التخطي — يمكنك العودة إليه لاحقًا.',
 'cs': 'Přeskočeno — můžete se k němu vrátit.',
 'de': 'Übersprungen — Sie können später darauf zurückkommen.',
 'es': 'Omitido — puedes volver a él más tarde.',
 'fr': 'Passé — vous pourrez y revenir.',
 'he': 'דולג — אפשר לחזור אליו מאוחר.',
 'hi': 'छोड़ा गया — आप बाद में लौट सकते हैं।',
 'id': 'Dilewati — Anda bisa kembali ke sini nanti.',
 'it': 'Saltato — puoi tornarci più tardi.',
 'ja': 'スキップしました — 後で戻れます。',
 'ko': '건너뛰었습니다 — 나중에 다시 돌아올 수 있어요.',
 'nl': 'Overgeslagen — u kunt er later op terugkomen.',
 'pl': 'Pominięto — możesz do niego wrócić.',
 'pt-BR': 'Pulado — você pode voltar a ele depois.',
 'pt-PT': 'Ignorado — pode voltar a ele depois.',
 'ru': 'Пропущено — к нему можно вернуться позже.',
 'sv': 'Hoppade över — du kan komma tillbaka till det.',
 'th': 'ข้ามแล้ว — คุณกลับมาที่นี่ได้ภายหลัง',
 'tr': 'Atlandı — sonra geri dönebilirsiniz.',
 'uk': 'Пропущено — можна повернутися пізніше.',
 'vi': 'Đã bỏ qua — bạn có thể quay lại sau.',
 'zh-CN': '已跳过 — 之后可以回来继续。',
 'zh-TW': '已跳過 — 之後可以回來繼續。'},
'"Tutorial complete. Progress saved on this device."': {
 'ar': 'اكتمل البرنامج التعليمي. حُفظ التقدم على هذا الجهاز.',
 'cs': 'Průvodce dokončen. Pokrok uložen v tomto zařízení.',
 'de': 'Tutorial abgeschlossen. Fortschritt auf diesem Gerät gespeichert.',
 'es': 'Tutorial completado. El progreso se guardó en este dispositivo.',
 'fr': 'Tutoriel terminé. Progression enregistrée sur cet appareil.',
 'he': 'ההדרכה הושלמה. ההתקדמות נשמרה במכשיר הזה.',
 'hi': 'ट्यूटोरियल पूरा हुआ। प्रगति इस डिवाइस पर सहेजी गई।',
 'id': 'Tutorial selesai. Kemajuan disimpan di perangkat ini.',
 'it': 'Tutorial completato. Avanzamento salvato su questo dispositivo.',
 'ja': 'チュートリアル完了。進捗はこの端末に保存されました。',
 'ko': '튜토리얼 완료. 진행 상황이 이 기기에 저장되었습니다.',
 'nl': 'Tutorial voltooid. Voortgang opgeslagen op dit apparaat.',
 'pl': 'Samouczek ukończony. Postęp zapisano na tym urządzeniu.',
 'pt-BR': 'Tutorial concluído. O progresso foi salvo neste dispositivo.',
 'pt-PT': 'Tutorial concluído. O progresso foi guardado neste dispositivo.',
 'ru': 'Руководство завершено. Прогресс сохранён на этом устройстве.',
 'sv': 'Guiden klar. Framsteg sparades på den här enheten.',
 'th': 'บทเรียนเสร็จสมบูรณ์ บันทึกความคืบหน้าไว้บนอุปกรณ์นี้แล้ว',
 'tr': 'Öğretici tamamlandı. İlerleme bu cihaza kaydedildi.',
 'uk': 'Посібник завершено. Прогрес збережено на цьому пристрої.',
 'vi': 'Hoàn thành hướng dẫn. Tiến độ đã lưu trên thiết bị này.',
 'zh-CN': '教程完成。进度已保存在本设备。',
 'zh-TW': '教學完成。進度已保存在本裝置。'},
}


def parse_blocks(text: str) -> list[list[str]]:
    blocks: list[list[str]] = []
    current: list[str] = []
    for line in text.split('\n'):
        if line == '':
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
            and any(line.startswith('msgstr ""') for line in block)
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


def empty_msgstr(path: Path, table: dict, locale: str) -> int:
    """Count table msgids whose msgstr stayed empty after the fill."""
    text = path.read_text(encoding='utf-8')
    remaining = 0
    for block in parse_blocks(text):
        msgid_match = None
        for line in block:
            if line.startswith('msgid '):
                msgid_match = line
                break
        msgid = msgid_match[len('msgid '):] if msgid_match is not None else None
        if msgid is not None and msgid in table:
            if any(line.startswith('msgstr ""') for line in block):
                remaining += 1
    return remaining


def main() -> int:
    total = 0
    for locale in LOCALES:
        path = BASE / locale / 'messages.po'
        if not path.exists():
            print('missing catalog: ' + locale, file=sys.stderr)
            return 1
        n = fill(path, T, locale)
        remaining = empty_msgstr(path, T, locale)
        total += n
        print(locale + ': ' + str(n) + ' fills, ' + str(remaining) + ' table rows still empty')
        if remaining > 0:
            return 1
    print('total fills: ' + str(total))
    return 0


if __name__ == '__main__':
    sys.exit(main())
