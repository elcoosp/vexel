#!/usr/bin/env python3
"""M167 — fill the new forge strings in every locale catalog (the
M126/M132 fill-script pattern). Placeholders ({0}) verbatim; em dashes kept."""
import glob
import re

T = {
 'Forge context attached to the composer (not sent).': {
  'ar': 'تم إرفاق سياق forge بمحرر الرسائل (لم يُرسل).', 'cs': 'Kontext forge byl připojen do editoru (neodesláno).',
  'de': 'Forge-Kontext in den Composer eingefügt (nicht gesendet).', 'en': 'Forge context attached to the composer (not sent).',
  'es': 'Contexto de forge adjuntado al compositor (no enviado).', 'fr': 'Contexte de forge joint au composeur (non envoyé).',
  'he': 'הקשר ה-forge צורף למלחין (לא נשלח).', 'hi': 'फोर्ज संदर्भ संगीतकार में जोड़ा गया (नहीं भेजा गया)।',
  'id': 'Konteks forge dilampirkan ke composer (tidak dikirim).', 'it': 'Contesto della forge allegato al composer (non inviato).',
  'ja': 'Forge のコンテキストをコンポーザーに添付しました（送信はしていません）。', 'ko': '포지 컨텍스트가 컴포저에 첨부되었습니다(전송되지 않음).',
  'nl': 'Forge-context aan de composer toegevoegd (niet verzonden).', 'pl': 'Kontein forge dodany do kompozytora (nie wysłano).',
  'pt-BR': 'Contexto de forge anexado ao composer (não enviado).', 'pt-PT': 'Contexto de forge anexado ao compositor (não enviado).',
  'ru': 'Контекст forge добавлен в композер (не отправлен).', 'sv': 'Forge-kontext bifogad i composer-fältet (inte skickat).',
  'th': 'แนบบริบท forge ลงใน composer แล้ว (ยังไม่ได้ส่ง)', 'tr': 'Forge bağlamı besteciye eklendi (gönderilmedi).',
  'uk': 'Контекст forge додано до композера (не надіслано).', 'vi': 'Đã đính kèm ngữ cảnh forge vào trình soạn (chưa gửi).',
  'zh-CN': '已将 Forge 上下文插入输入框（未发送）。', 'zh-TW': '已將 Forge 上下文插入輸入框（未發送）。',
 },
 'Forge context copied — no composer found on this tab.': {
  'ar': 'تم نسخ سياق forge — لم يُعثر على محرر في هذا التبويب.', 'cs': 'Kontext forge zkopírován — v této kartě nebyl nalezen editor.',
  'de': 'Forge-Kontext kopiert — kein Composer auf diesem Tab gefunden.', 'en': 'Forge context copied — no composer found on this tab.',
  'es': 'Contexto de forge copiado — no se encontró compositor en esta pestaña.', 'fr': 'Contexte de forge copié — aucun composeur trouvé dans cet onglet.',
  'he': 'הקשר ה-forge הועתק — לא נמצא מלחין בכרטיסייה זו.', 'hi': 'फोर्ज संदर्भ कॉपी किया गया — इस टैब पर संगीतकार नहीं मिला।',
  'id': 'Konteks forge disalin — tidak ada composer di tab ini.', 'it': 'Contesto della forge copiato — nessun composer trovato in questa scheda.',
  'ja': 'Forge のコンテキストをコピーしました — このタブにコンポーザーが見つかりません。', 'ko': '포지 컨텍스트를 복사했습니다 — 이 탭에서 컴포저를 찾을 수 없습니다.',
  'nl': 'Forge-context gekopieerd — geen composer gevonden op dit tabblad.', 'pl': 'Skopiowano kontein forge — nie znaleziono kompozytora w tej karcie.',
  'pt-BR': 'Contexto de forge copiado — nenhum composer encontrado nesta aba.', 'pt-PT': 'Contexto de forge copiado — nenhum compositor encontrado neste separador.',
  'ru': 'Контекст forge скопирован — композер на этой вкладке не найден.', 'sv': 'Forge-kontext kopierad — ingen composer hittades på denna flik.',
  'th': 'คัดลอกบริบท forge แล้ว — ไม่พบ composer ในแท็บนี้', 'tr': 'Forge bağlamı kopyalandı — bu sekmede besteci bulunamadı.',
  'uk': 'Контекст forge скопійовано — композер на цій вкладці не знайдено.', 'vi': 'Đã sao chép ngữ cảnh forge — không tìm thấy trình soạn trên thẻ này.',
  'zh-CN': '已复制 Forge 上下文——此标签页未找到输入框。', 'zh-TW': '已複製 Forge 上下文——此分頁未找到輸入框。',
 },
 'Grant the {0} permission in Vexel settings first.': {
  'ar': 'امنح إذن {0} في إعدادات Vexel أولاً.', 'cs': 'Nejprve udělte oprávnění {0} v nastavení Vexel.',
  'de': 'Erteilen Sie zuerst die {0}-Berechtigung in den Vexel-Einstellungen.', 'en': 'Grant the {0} permission in Vexel settings first.',
  'es': 'Conceda primero el permiso de {0} en la configuración de Vexel.', 'fr': "Accordez d'abord l'autorisation {0} dans les réglages de Vexel.",
  'he': 'העניק קודם את הרשאת {0} בהגדרות Vexel.', 'hi': 'पहले Vexel सेटिंग्स में {0} अनुमति दें।',
  'id': 'Berikan izin {0} di pengaturan Vexel terlebih dahulu.', 'it': 'Concedi prima l\'autorizzazione {0} nelle impostazioni di Vexel.',
  'ja': '先に Vexel の設定で {0} の権限を許可してください。', 'ko': '먼저 Vexel 설정에서 {0} 권한을 허용하세요.',
  'nl': 'Verleen eerst de {0}-toestemming in de Vexel-instellingen.', 'pl': 'Najpierw nadaj uprawnienie {0} w ustawieniach Vexel.',
  'pt-BR': 'Conceda primeiro a permissão de {0} nas configurações do Vexel.', 'pt-PT': 'Conceda primeiro a permissão de {0} nas definições do Vexel.',
  'ru': 'Сначала выдайте разрешение {0} в настройках Vexel.', 'sv': 'Bevilja först {0}-behörigheten i Vexels inställningar.',
  'th': 'ให้สิทธิ์ {0} ในการตั้งค่า Vexel ก่อน', 'tr': 'Önce Vexel ayarlarında {0} iznini verin.',
  'uk': 'Спочатку надайте дозвіл {0} у налаштуваннях Vexel.', 'vi': 'Cấp quyền {0} trong cài đặt Vexel trước.',
  'zh-CN': '请先在 Vexel 设置中授予 {0} 权限。', 'zh-TW': '請先在 Vexel 設定中授予 {0} 權限。',
 },
 'Sign in to {0} in the Vexel keychain first.': {
  'ar': 'سجّل الدخول إلى {0} في حزمة مفاتيح Vexel أولاً.', 'cs': 'Nejprve se přihlaste ke {0} ve svazku klíčů Vexel.',
  'de': 'Melden Sie sich zuerst bei {0} im Vexel-Schlüsselbund an.', 'en': 'Sign in to {0} in the Vexel keychain first.',
  'es': 'Inicie sesión primero en {0} en el llavero de Vexel.', 'fr': "Connectez-vous d'abord à {0} dans le trousseau Vexel.",
  'he': 'היכנס קודם ל-{0} בצרור המפתחות של Vexel.', 'hi': 'पहले Vexel कीचेन में {0} में साइन इन करें।',
  'id': 'Masuk ke {0} di gantungan kunci Vexel terlebih dahulu.', 'it': 'Accedi prima a {0} nel portachiavi di Vexel.',
  'ja': 'まず Vexel キーチェーンで {0} にサインインしてください。', 'ko': '먼저 Vexel 키체인에서 {0}에 로그인하세요.',
  'nl': 'Meld u eerst bij {0} aan in de Vexel-sleutelbos.', 'pl': 'Najpierw zaloguj się do {0} w breloku Vexel.',
  'pt-BR': 'Entre primeiro em {0} no chaveiro do Vexel.', 'pt-PT': 'Inicie sessão primeiro em {0} no porta-chaves do Vexel.',
  'ru': 'Сначала войдите в {0} в связке ключей Vexel.', 'sv': 'Logga först in på {0} i Vexels nyckelring.',
  'th': 'ลงชื่อเข้าใช้ {0} ในพวงกุญแจ Vexel ก่อน', 'tr': 'Önce Vexel anahtarlığında {0} hesabına giriş yapın.',
  'uk': "Спочатку увійдіть до {0} у зв'язці ключів Vexel.", 'vi': 'Đăng nhập vào {0} trong móc khóa Vexel trước.',
  'zh-CN': '请先在 Vexel 钥匙串中登录 {0}。', 'zh-TW': '請先在 Vexel 鑰匙圈中登入 {0}。',
 },
 'Vexel forge context': {
  'ar': 'سياق forge في Vexel', 'cs': 'Kontext forge Vexel',
  'de': 'Vexel-Forge-Kontext', 'en': 'Vexel forge context',
  'es': 'Contexto de forge de Vexel', 'fr': 'Contexte de forge Vexel',
  'he': 'הקשר forge של Vexel', 'hi': 'Vexel फोर्ज संदर्भ',
  'id': 'Konteks forge Vexel', 'it': 'Contesto forge di Vexel',
  'ja': 'Vexel フォージコンテキスト', 'ko': 'Vexel 포지 컨텍스트',
  'nl': 'Vexel forge-context', 'pl': 'Kontekst forge Vexel',
  'pt-BR': 'Contexto de forge do Vexel', 'pt-PT': 'Contexto de forge do Vexel',
  'ru': 'Контекст forge Vexel', 'sv': 'Vexel forge-kontext',
  'th': 'บริบท forge ของ Vexel', 'tr': 'Vexel forge bağlamı',
  'uk': 'Контекст forge Vexel', 'vi': 'Ngữ cảnh forge của Vexel',
  'zh-CN': 'Vexel Forge 上下文', 'zh-TW': 'Vexel Forge 上下文',
 },
}


def po_escape(value: str) -> str:
    return value.replace('\\', '\\\\').replace('"', '\\"')


def fill(path: str, locale: str) -> int:
    src = open(path, encoding='utf-8').read()
    filled = 0
    for msgid, table in T.items():
        translation = table.get(locale)
        if translation is None:
            continue
        pattern = 'msgid "' + msgid + '"\nmsgstr ""'
        replacement = 'msgid "' + msgid + '"\nmsgstr "' + po_escape(translation) + '"'
        if pattern in src:
            src = src.replace(pattern, replacement)
            filled += 1
    open(path, 'w', encoding='utf-8').write(src)
    return filled


def main() -> None:
    total = 0
    for path in sorted(glob.glob('packages/extension/src/locales/*/messages.po')):
        locale = path.split('/')[-2]
        total += fill(path, locale)
    print('filled', total, 'entries across', len(glob.glob('packages/extension/src/locales/*/messages.po')), 'locales')


if __name__ == '__main__':
    main()
