#!/usr/bin/env python3
"""M132 — fill the new read-aloud strings in every locale catalog (the
M129/M130/M131 fill-script pattern). Placeholders ({0}, {1}) verbatim."""
import re

LOCALES = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']
T = {
 'Read aloud': {'de':'Vorlesen','es':'Leer en voz alta','fr':'Lecture à voix haute','ja':'読み上げ','ko':'소리 내어 읽기','pt-BR':'Ler em voz alta','zh-CN':'朗读','zh-TW':'朗讀'},
 'Close read aloud': {'de':'Vorlesen schließen','es':'Cerrar la lectura en voz alta','fr':'Fermer la lecture à voix haute','ja':'読み上げを閉じる','ko':'소리 내어 읽기 닫기','pt-BR':'Fechar a leitura em voz alta','zh-CN':'关闭朗读','zh-TW':'關閉朗讀'},
 'Previous block': {'de':'Vorheriger Block','es':'Bloque anterior','fr':'Bloc précédent','ja':'前のブロック','ko':'이전 블록','pt-BR':'Bloco anterior','zh-CN':'上一个块','zh-TW':'上一個區塊'},
 'Next block': {'de':'Nächster Block','es':'Bloque siguiente','fr':'Bloc suivant','ja':'次のブロック','ko':'다음 블록','pt-BR':'Próximo bloco','zh-CN':'下一个块','zh-TW':'下一個區塊'},
 'Stop': {'de':'Stopp','es':'Detener','fr':'Arrêter','ja':'停止','ko':'중지','pt-BR':'Interromper','zh-CN':'停止','zh-TW':'停止'},
 'Speech rate': {'de':'Sprechgeschwindigkeit','es':'Velocidad de la voz','fr':'Vitesse de la voix','ja':'読み上げ速度','ko':'말하기 속도','pt-BR':'Velocidade da fala','zh-CN':'语速','zh-TW':'語速'},
 'Code reading': {'de':'Code-Lesen','es':'Lectura de código','fr':'Lecture du code','ja':'コードの読み方','ko':'코드 읽기','pt-BR':'Leitura de código','zh-CN':'代码朗读','zh-TW':'程式碼朗讀'},
 'Skip code': {'de':'Code überspringen','es':'Omitir el código','fr':'Ignorer le code','ja':'コードをスキップ','ko':'코드 건너뛰기','pt-BR':'Pular o código','zh-CN':'跳过代码','zh-TW':'略過程式碼'},
 'Summarize code': {'de':'Code zusammenfassen','es':'Resumir el código','fr':'Résumer le code','ja':'コードを要約','ko':'코드 요약','pt-BR':'Resumir o código','zh-CN':'概述代码','zh-TW':'概述程式碼'},
 'Read code in full': {'de':'Code vollständig vorlesen','es':'Leer el código completo','fr':'Lire le code en entier','ja':'コードを全文読み上げ','ko':'코드 전체 읽기','pt-BR':'Ler o código por completo','zh-CN':'完整朗读代码','zh-TW':'完整朗讀程式碼'},
 'Voice': {'de':'Stimme','es':'Voz','fr':'Voix','ja':'音声','ko':'음성','pt-BR':'Voz','zh-CN':'语音','zh-TW':'語音'},
 'cloud': {'de':'Cloud','es':'nube','fr':'cloud','ja':'クラウド','ko':'클라우드','pt-BR':'nuvem','zh-CN':'云端','zh-TW':'雲端'},
 'Default voice': {'de':'Standardstimme','es':'Voz predeterminada','fr':'Voix par défaut','ja':'既定の音声','ko':'기본 음성','pt-BR':'Voz padrão','zh-CN':'默认语音','zh-TW':'預設語音'},
 'Paused': {'de':'Pausiert','es':'En pausa','fr':'En pause','ja':'一時停止中','ko':'일시정지','pt-BR':'Pausado','zh-CN':'已暂停','zh-TW':'已暫停'},
 'Finished reading': {'de':'Vorlesen beendet','es':'Lectura finalizada','fr':'Lecture terminée','ja':'読み上げが完了しました','ko':'읽기 완료','pt-BR':'Leitura concluída','zh-CN':'朗读完成','zh-TW':'朗讀完成'},
 'Read-aloud paused': {'de':'Vorlesen pausiert','es':'Lectura en pausa','fr':'Lecture en pause','ja':'読み上げを一時停止しました','ko':'읽기 일시정지','pt-BR':'Leitura pausada','zh-CN':'朗读已暂停','zh-TW':'朗讀已暫停'},
 'Read-aloud resumed': {'de':'Vorlesen fortgesetzt','es':'Lectura reanudada','fr':'Lecture reprise','ja':'読み上げを再開しました','ko':'읽기 재개','pt-BR':'Leitura retomada','zh-CN':'朗读已恢复','zh-TW':'朗讀已恢復'},
 'Read-aloud stopped': {'de':'Vorlesen gestoppt','es':'Lectura detenida','fr':'Lecture arrêtée','ja':'読み上げを停止しました','ko':'읽기 중지','pt-BR':'Leitura interrompida','zh-CN':'朗读已停止','zh-TW':'朗讀已停止'},
 'Play': {'de':'Abspielen','es':'Reproducir','fr':'Lecture','ja':'再生','ko':'재생','pt-BR':'Reproduzir','zh-CN':'播放','zh-TW':'播放'},
 'Resume': {'de':'Fortsetzen','es':'Reanudar','fr':'Reprendre','ja':'再開','ko':'계속','pt-BR':'Retomar','zh-CN':'继续','zh-TW':'繼續'},
 'Pause': {'de':'Pause','es':'Pausa','fr':'Pause','ja':'一時停止','ko':'일시정지','pt-BR':'Pausar','zh-CN':'暂停','zh-TW':'暫停'},
 'Read aloud is off — enable it in settings first.': {'de':'Vorlesen ist aus — aktivieren Sie es zuerst in den Einstellungen.','es':'La lectura en voz alta está desactivada — actívala primero en los ajustes.','fr':'La lecture à voix haute est désactivée — activez-la d’abord dans les réglages.','ja':'読み上げはオフです — 先に設定で有効にしてください。','ko':'소리 내어 읽기가 꺼져 있습니다 — 먼저 설정에서 켜세요.','pt-BR':'A leitura em voz alta está desativada — ative-a primeiro nas configurações.','zh-CN':'朗读已关闭 — 请先在设置中开启。','zh-TW':'朗讀已關閉 — 請先在設定中開啟。'},
 'Speech synthesis is not available in this context.': {'de':'Sprachsynthese ist in diesem Kontext nicht verfügbar.','es':'La síntesis de voz no está disponible en este contexto.','fr':'La synthèse vocale n’est pas disponible dans ce contexte.','ja':'このコンテキストでは音声合成を利用できません。','ko':'이 컨텍스트에서는 음성 합성을 사용할 수 없습니다.','pt-BR':'A síntese de fala não está disponível neste contexto.','zh-CN':'此环境中没有可用的语音合成。','zh-TW':'此環境中沒有可用的語音合成。'},
 'Nothing to read yet — open a thread with answers.': {'de':'Noch nichts vorzulesen — öffnen Sie einen Thread mit Antworten.','es':'Nada que leer todavía — abre un hilo con respuestas.','fr':'Rien à lire pour l’instant — ouvrez un fil avec des réponses.','ja':'読み上げるものはまだありません — 回答のあるスレッドを開いてください。','ko':'아직 읽을 것이 없습니다 — 답변이 있는 스레드를 여세요.','pt-BR':'Nada para ler ainda — abra uma thread com respostas.','zh-CN':'暂无可朗读内容 — 请打开包含回答的会话。','zh-TW':'暫無可朗讀內容 — 請開啟包含回答的會話。'},
 'Read-aloud ready': {'de':'Vorlesen bereit','es':'Lectura lista','fr':'Lecture prête','ja':'読み上げの準備ができました','ko':'읽기 준비 완료','pt-BR':'Leitura pronta','zh-CN':'朗读已就绪','zh-TW':'朗讀已就緒'},
 'restored turn (no highlight)': {'de':'wiederhergestellter Thread (keine Hervorhebung)','es':'turno restaurado (sin resaltado)','fr':'tour restauré (sans surlignage)','ja':'復元されたターン（ハイライトなし）','ko':'복원된 턴(강조 없음)','pt-BR':'turno restaurado (sem destaque)','zh-CN':'已恢复的回合（无高亮）','zh-TW':'已復原的回合（無高亮）'},
 'Reading block {0} of {1}': {'de':'Lese Block {0} von {1}','es':'Leyendo el bloque {0} de {1}','fr':'Lecture du bloc {0} sur {1}','ja':'ブロック {0} / {1} を読み上げ中','ko':'블록 {0} / {1} 읽는 중','pt-BR':'Lendo o bloco {0} de {1}','zh-CN':'正在朗读第 {0} 块，共 {1} 块','zh-TW':'正在朗讀第 {0} 塊，共 {1} 塊'},
 'Ready — {0} blocks': {'de':'Bereit — {0} Blöcke','es':'Listo — {0} bloques','fr':'Prêt — {0} blocs','ja':'準備完了 — {0} ブロック','ko':'준비됨 — 블록 {0}개','pt-BR':'Pronto — {0} blocos','zh-CN':'就绪 — {0} 个块','zh-TW':'就緒 — {0} 個區塊'},
 'On-device voices only': {'de':'Nur On-Device-Stimmen','es':'Solo voces en el dispositivo','fr':'Voix locales uniquement','ja':'端末内の音声のみ','ko':'기기 내 음성만','pt-BR':'Apenas vozes no dispositivo','zh-CN':'仅设备端语音','zh-TW':'僅裝置端語音'},
 'Pause between blocks (ms)': {'de':'Pause zwischen Blöcken (ms)','es':'Pausa entre bloques (ms)','fr':'Pause entre les blocs (ms)','ja':'ブロック間の一時停止 (ms)','ko':'블록 사이 대기 (ms)','pt-BR':'Pausa entre blocos (ms)','zh-CN':'块间停顿（毫秒）','zh-TW':'區塊間停頓（毫秒）'},
 'Preferred voice': {'de':'Bevorzugte Stimme','es':'Voz preferida','fr':'Voix préférée','ja':'優先する音声','ko':'선호하는 음성','pt-BR':'Voz preferida','zh-CN':'首选语音','zh-TW':'偏好語音'},
 'Read aloud card': {'de':'Vorlesen-Karte','es':'Tarjeta de lectura en voz alta','fr':'Carte de lecture à voix haute','ja':'読み上げカード','ko':'읽기 카드','pt-BR':'Cartão de leitura em voz alta','zh-CN':'朗读卡片','zh-TW':'朗讀卡片'},
}

def po_escape(s): return s.replace('\\', '\\\\').replace('"', '\\"')

total = 0
for loc in LOCALES:
    if loc == 'en':
        continue
    path = f'packages/extension/src/locales/{loc}/messages.po'
    src = open(path, encoding='utf-8').read()
    filled = 0
    for msgid, per in T.items():
        tr = per.get(loc)
        if not tr:
            print(f'  !! {loc}: missing {msgid[:50]!r}'); continue
        pat = re.compile(r'(msgid "' + re.escape(po_escape(msgid)) + r'"\nmsgstr ")((?:[^"\\]|\\.)*)(")')
        new_src, n = pat.subn(lambda m: m.group(1) + po_escape(tr) + m.group(3), src)
        if n: src = new_src; filled += n
    open(path, 'w', encoding='utf-8').write(src)
    total += filled
    print(f'{loc}: {filled}')
print('total', total)
