#!/usr/bin/env python3
"""M131 — fill the new voice-dictation strings in every locale catalog
(the M129/M130 fill-script pattern). en fills from the msgid itself; the
other locales get real translations, keeping catalogs complete (the M63
discipline: zero missing translations)."""

import re

LOCALES = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']

# msgid → {locale: translation}
T = {
    'Voice dictation': {
        'de': 'Sprachdiktat', 'es': 'Dictado por voz', 'fr': 'Dictée vocale',
        'ja': '音声入力', 'ko': '음성 받아쓰기', 'pt-BR': 'Dictado por voz',
        'zh-CN': '语音听写', 'zh-TW': '語音聽寫',
    },
    'Close voice dictation': {
        'de': 'Sprachdiktat schließen', 'es': 'Cerrar el dictado por voz',
        'fr': 'Fermer la dictée vocale', 'ja': '音声入力を閉じる',
        'ko': '음성 받아쓰기 닫기', 'pt-BR': 'Fechar o dictado por voz',
        'zh-CN': '关闭语音听写', 'zh-TW': '關閉語音聽寫',
    },
    'Dictation transcript': {
        'de': 'Diktat-Transkript', 'es': 'Transcripción del dictado',
        'fr': 'Transcription de la dictée', 'ja': '書き起こし',
        'ko': '받아쓰기 전사', 'pt-BR': 'Transcrição do dictado',
        'zh-CN': '听写转录文本', 'zh-TW': '聽寫轉錄文字',
    },
    'Dictation idle': {
        'de': 'Diktat inaktiv', 'es': 'Dictado inactivo', 'fr': 'Dictée inactive',
        'ja': '音声入力は待機中', 'ko': '받아쓰기 대기 중',
        'pt-BR': 'Dictado inativo', 'zh-CN': '听写空闲', 'zh-TW': '聽寫閒置',
    },
    'Dictation starting': {
        'de': 'Diktat wird gestartet', 'es': 'Iniciando el dictado',
        'fr': 'Démarrage de la dictée', 'ja': '音声入力を開始しています',
        'ko': '받아쓰기 시작 중', 'pt-BR': 'Iniciando o dictado',
        'zh-CN': '正在启动听写', 'zh-TW': '正在啟動聽寫',
    },
    'Listening — speak now': {
        'de': 'Hört zu — sprechen Sie jetzt',
        'es': 'Escuchando — hable ahora',
        'fr': 'Écoute en cours — parlez maintenant',
        'ja': '聴き取り中 — 今お話しください',
        'ko': '듣고 있습니다 — 지금 말씀하세요',
        'pt-BR': 'Ouvindo — fale agora',
        'zh-CN': '正在聆听 — 请开始说话',
        'zh-TW': '正在聆聽 — 請開始說話',
    },
    'Requesting microphone…': {
        'de': 'Mikrofon wird angefragt…', 'es': 'Solicitando el micrófono…',
        'fr': 'Demande du micro…', 'ja': 'マイクを要求中…',
        'ko': '마이크 요청 중…', 'pt-BR': 'Solicitando o microfone…',
        'zh-CN': '正在请求麦克风…', 'zh-TW': '正在請求麥克風…',
    },
    'Dictation stopped': {
        'de': 'Diktat gestoppt', 'es': 'Dictado detenido', 'fr': 'Dictée arrêtée',
        'ja': '音声入力を停止しました', 'ko': '받아쓰기 중지됨',
        'pt-BR': 'Dictado interrompido', 'zh-CN': '听写已停止', 'zh-TW': '聽寫已停止',
    },
    'Dictation stopped.': {
        'de': 'Diktat gestoppt.', 'es': 'Dictado detenido.', 'fr': 'Dictée arrêtée.',
        'ja': '音声入力を停止しました。', 'ko': '받아쓰기가 중지되었습니다.',
        'pt-BR': 'Dictado interrompido.', 'zh-CN': '听写已停止。',
        'zh-TW': '聽寫已停止。',
    },
    'Transcript inserted': {
        'de': 'Transkript eingefügt', 'es': 'Transcripción insertada',
        'fr': 'Transcription insérée', 'ja': '書き起こしを挿入しました',
        'ko': '전사가 삽입되었습니다', 'pt-BR': 'Transcrição inserida',
        'zh-CN': '已插入转录文本', 'zh-TW': '已插入轉錄文字',
    },
    'Start dictating': {
        'de': 'Diktat starten', 'es': 'Iniciar el dictado', 'fr': 'Démarrer la dictée',
        'ja': '音声入力を開始', 'ko': '받아쓰기 시작', 'pt-BR': 'Iniciar o dictado',
        'zh-CN': '开始听写', 'zh-TW': '開始聽寫',
    },
    'Pause': {
        'de': 'Pause', 'es': 'Pausa', 'fr': 'Pause', 'ja': '一時停止',
        'ko': '일시정지', 'pt-BR': 'Pausar', 'zh-CN': '暂停', 'zh-TW': '暫停',
    },
    'Hold to dictate': {
        'de': 'Zum Diktieren gedrückt halten',
        'es': 'Mantén pulsado para dictar',
        'fr': 'Maintenir pour dicter',
        'ja': '押し続けて音声入力',
        'ko': '길게 눌러 받아쓰기',
        'pt-BR': 'Segure para ditar',
        'zh-CN': '按住进行听写', 'zh-TW': '按住進行聽寫',
    },
    'Release to stop': {
        'de': 'Zum Stoppen loslassen', 'es': 'Suelta para detener',
        'fr': 'Relâcher pour arrêter', 'ja': '離すと停止',
        'ko': '놓으면 중지', 'pt-BR': 'Solte para interromper',
        'zh-CN': '松开即停止', 'zh-TW': '放開即停止',
    },
    'Stop': {
        'de': 'Stopp', 'es': 'Detener', 'fr': 'Arrêter', 'ja': '停止',
        'ko': '중지', 'pt-BR': 'Interromper', 'zh-CN': '停止', 'zh-TW': '停止',
    },
    'Voice dictation is off — enable it in settings first.': {
        'de': 'Sprachdiktat ist aus — aktivieren Sie es zuerst in den Einstellungen.',
        'es': 'El dictado por voz está desactivado — actívalo primero en los ajustes.',
        'fr': 'La dictée vocale est désactivée — activez-la d’abord dans les réglages.',
        'ja': '音声入力はオフです — 先に設定で有効にしてください。',
        'ko': '음성 받아쓰기가 꺼져 있습니다 — 먼저 설정에서 켜세요.',
        'pt-BR': 'O dictado por voz está desativado — ative-o primeiro nas configurações.',
        'zh-CN': '语音听写已关闭 — 请先在设置中开启。',
        'zh-TW': '語音聽寫已關閉 — 請先在設定中開啟。',
    },
    'Dictation is off — enable it in settings first.': {
        'de': 'Diktat ist aus — aktivieren Sie es zuerst in den Einstellungen.',
        'es': 'El dictado está desactivado — actívalo primero en los ajustes.',
        'fr': 'La dictée est désactivée — activez-la d’abord dans les réglages.',
        'ja': '音声入力はオフです — 先に設定で有効にしてください。',
        'ko': '받아쓰기가 꺼져 있습니다 — 먼저 설정에서 켜세요.',
        'pt-BR': 'O dictado está desativado — ative-o primeiro nas configurações.',
        'zh-CN': '听写已关闭 — 请先在设置中开启。',
        'zh-TW': '聽寫已關閉 — 請先在設定中開啟。',
    },
    'Microphone access was denied — allow it for this site to dictate.': {
        'de': 'Mikrofonzugriff wurde verweigert — erlauben Sie ihn für diese Seite, um zu diktieren.',
        'es': 'Se denegó el acceso al micrófono — permítelo para este sitio para dictar.',
        'fr': 'L’accès au micro a été refusé — autorisez-le pour ce site afin de dicter.',
        'ja': 'マイクへのアクセスが拒否されました — このサイトで許可すると音声入力できます。',
        'ko': '마이크 접근이 거부되었습니다 — 이 사이트에서 허용해야 받아쓰기할 수 있습니다.',
        'pt-BR': 'O acesso ao microfone foi negado — permita-o para este site para ditar.',
        'zh-CN': '麦克风访问被拒绝 — 请为本站点允许访问以便听写。',
        'zh-TW': '麥克風存取被拒絕 — 請為本站點允許存取以便聽寫。',
    },
    'No speech engine is available in this context.': {
        'de': 'In diesem Kontext ist keine Sprach-Engine verfügbar.',
        'es': 'No hay ningún motor de voz disponible en este contexto.',
        'fr': 'Aucun moteur de reconnaissance vocale n’est disponible dans ce contexte.',
        'ja': 'このコンテキストで利用できる音声エンジンはありません。',
        'ko': '이 컨텍스트에서 사용할 수 있는 음성 엔진이 없습니다.',
        'pt-BR': 'Nenhum mecanismo de voz está disponível neste contexto.',
        'zh-CN': '此环境中没有可用的语音引擎。',
        'zh-TW': '此環境中沒有可用的語音引擎。',
    },
    'Only cloud speech engines are available, and Local only is on.': {
        'de': 'Es sind nur Cloud-Sprach-Engines verfügbar und „Nur lokale“ ist aktiv.',
        'es': 'Solo hay motores de voz en la nube disponibles y «Solo locales» está activado.',
        'fr': 'Seuls des moteurs vocaux dans le cloud sont disponibles et « Local uniquement » est activé.',
        'ja': 'クラウド音声エンジンのみ利用可能で、「ローカルのみ」が有効です。',
        'ko': '클라우드 음성 엔진만 사용 가능하고 “로컬 전용”이 켜져 있습니다.',
        'pt-BR': 'Apenas mecanismos de voz em nuvem estão disponíveis e “Somente local” está ativo.',
        'zh-CN': '只有云端语音引擎可用，且“仅本地引擎”已开启。',
        'zh-TW': '只有雲端語音引擎可用，且「僅本地引擎」已開啟。',
    },
    'The available speech engine may send audio off this device — allow cloud engines in settings first.': {
        'de': 'Die verfügbare Sprach-Engine kann Audio von diesem Gerät senden — erlauben Sie Cloud-Engines zuerst in den Einstellungen.',
        'es': 'El motor de voz disponible puede enviar audio fuera de este dispositivo — permite primero los motores en la nube en los ajustes.',
        'fr': 'Le moteur vocal disponible peut envoyer l’audio hors de cet appareil — autorisez d’abord les moteurs cloud dans les réglages.',
        'ja': '利用可能な音声エンジンはこの端末の外へ音声を送信する可能性があります — 先に設定でクラウドエンジンを許可してください。',
        'ko': '사용 가능한 음성 엔진은 이 기기 밖으로 오디오를 보낼 수 있습니다 — 먼저 설정에서 클라우드 엔진을 허용하세요.',
        'pt-BR': 'O mecanismo de voz disponível pode enviar áudio para fora deste dispositivo — permita primeiro os mecanismos em nuvem nas configurações.',
        'zh-CN': '可用的语音引擎可能会把音频发送到本设备之外 — 请先在设置中允许云端引擎。',
        'zh-TW': '可用的語音引擎可能會把音訊傳送到本裝置之外 — 請先在設定中允許雲端引擎。',
    },
    'You are offline and only a cloud engine is available.': {
        'de': 'Sie sind offline und es ist nur eine Cloud-Engine verfügbar.',
        'es': 'Estás sin conexión y solo hay un motor en la nube disponible.',
        'fr': 'Vous êtes hors ligne et seul un moteur cloud est disponible.',
        'ja': 'オフラインのため、利用できるのはクラウドエンジンのみです。',
        'ko': '오프라인 상태이며 클라우드 엔진만 사용할 수 있습니다.',
        'pt-BR': 'Você está offline e apenas um mecanismo em nuvem está disponível.',
        'zh-CN': '你已离线，且只有云端引擎可用。',
        'zh-TW': '你已離線，且只有雲端引擎可用。',
    },
    'This engine may send audio off this device while dictating.': {
        'de': 'Diese Engine kann beim Diktieren Audio von diesem Gerät senden.',
        'es': 'Este motor puede enviar audio fuera de este dispositivo mientras dictas.',
        'fr': 'Ce moteur peut envoyer l’audio hors de cet appareil pendant la dictée.',
        'ja': 'このエンジンは音声入力中、端末の外へ音声を送信する可能性があります。',
        'ko': '이 엔진은 받아쓰기 중 이 기기 밖으로 오디오를 보낼 수 있습니다.',
        'pt-BR': 'Este mecanismo pode enviar áudio para fora deste dispositivo durante o dictado.',
        'zh-CN': '听写期间，此引擎可能会把音频发送到本设备之外。',
        'zh-TW': '聽寫期間，此引擎可能會把音訊傳送到本裝置之外。',
    },
    'Nothing heard — try again.': {
        'de': 'Nichts gehört — versuchen Sie es erneut.',
        'es': 'No se escuchó nada — inténtalo de nuevo.',
        'fr': 'Rien entendu — réessayez.',
        'ja': '何も聞き取れませんでした — もう一度お試しください。',
        'ko': '아무것도 들리지 않았습니다 — 다시 시도하세요.',
        'pt-BR': 'Nada foi ouvido — tente novamente.',
        'zh-CN': '没有听到内容 — 请重试。',
        'zh-TW': '沒有聽到內容 — 請重試。',
    },
    'No microphone was found.': {
        'de': 'Kein Mikrofon gefunden.', 'es': 'No se encontró ningún micrófono.',
        'fr': 'Aucun micro n’a été trouvé.', 'ja': 'マイクが見つかりません。',
        'ko': '마이크를 찾을 수 없습니다.', 'pt-BR': 'Nenhum microfone foi encontrado.',
        'zh-CN': '未找到麦克风。', 'zh-TW': '未找到麥克風。',
    },
    'The speech engine failed (network).': {
        'de': 'Die Sprach-Engine ist fehlgeschlagen (Netzwerk).',
        'es': 'El motor de voz falló (red).',
        'fr': 'Le moteur vocal a échoué (réseau).',
        'ja': '音声エンジンが失敗しました（ネットワーク）。',
        'ko': '음성 엔진이 실패했습니다(네트워크).',
        'pt-BR': 'O mecanismo de voz falhou (rede).',
        'zh-CN': '语音引擎失败（网络）。',
        'zh-TW': '語音引擎失敗（網路）。',
    },
    'Dictation mode': {
        'de': 'Diktatmodus', 'es': 'Modo de dictado', 'fr': 'Mode de dictée',
        'ja': '音声入力モード', 'ko': '받아쓰기 모드', 'pt-BR': 'Modo de dictado',
        'zh-CN': '听写模式', 'zh-TW': '聽寫模式',
    },
    'Dictation language': {
        'de': 'Diktatsprache', 'es': 'Idioma del dictado', 'fr': 'Langue de la dictée',
        'ja': '音声入力の言語', 'ko': '받아쓰기 언어', 'pt-BR': 'Idioma do dictado',
        'zh-CN': '听写语言', 'zh-TW': '聽寫語言',
    },
    'Local engines only': {
        'de': 'Nur lokale Engines', 'es': 'Solo motores locales',
        'fr': 'Moteurs locaux uniquement', 'ja': 'ローカルエンジンのみ',
        'ko': '로컬 엔진만', 'pt-BR': 'Somente mecanismos locais',
        'zh-CN': '仅本地引擎', 'zh-TW': '僅本地引擎',
    },
    'Allow cloud speech engines': {
        'de': 'Cloud-Sprach-Engines erlauben', 'es': 'Permitir motores de voz en la nube',
        'fr': 'Autoriser les moteurs vocaux cloud', 'ja': 'クラウド音声エンジンを許可',
        'ko': '클라우드 음성 엔진 허용', 'pt-BR': 'Permitir mecanismos de voz em nuvem',
        'zh-CN': '允许云端语音引擎', 'zh-TW': '允許雲端語音引擎',
    },
    'Voice dictation': {
        'de': 'Sprachdiktat', 'es': 'Dictado por voz', 'fr': 'Dictée vocale',
        'ja': '音声入力', 'ko': '음성 받아쓰기', 'pt-BR': 'Dictado por voz',
        'zh-CN': '语音听写', 'zh-TW': '語音聽寫',
    },
}


def po_escape(s: str) -> str:
    return s.replace('\\', '\\\\').replace('"', '\\"')


def fill(locale: str) -> int:
    if locale == 'en':
        return 0
    path = f'packages/extension/src/locales/{locale}/messages.po'
    src = open(path, encoding='utf-8').read()
    filled = 0
    for msgid, per in T.items():
        tr = per.get(locale)
        if not tr:
            print(f'  !! {locale}: no translation for {msgid[:60]!r}')
            continue
        pat = re.compile(
            r'(msgid "' + re.escape(po_escape(msgid)) + r'"\nmsgstr ")((?:[^"\\]|\\.)*)(")'
        )
        new_src, n = pat.subn(lambda m: m.group(1) + po_escape(tr) + m.group(3), src)
        if n:
            src = new_src
            filled += n
    open(path, 'w', encoding='utf-8').write(src)
    return filled


total = 0
for loc in LOCALES:
    n = fill(loc)
    total += n
    print(f'{loc}: filled {n}')
print('total', total)
