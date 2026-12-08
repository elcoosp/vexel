#!/usr/bin/env python3
"""Fill the M105 strings into all non-en locale catalogs.

Covers every msgid the M105 on-device AI capability layer work added: the
model-manager panel surface (capability matrix badges, model rows, the
size line, consent, download/verify/remove, storage usage), the options
page's On-device AI section, and the manager notices. Parses .po entries as
blank-line-separated blocks (robust to multi-line msgids) and replaces
empty msgstr blocks for known msgids.

Exits 1 unless every locale got translations for the full table (33 entries
x 8 locales = 264 fills, matching the `lingui check missing` delta this
milestone introduced).
"""
import sys
import re
from pathlib import Path

LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

T = {
'"AI layer is unavailable"': {
 'de': 'KI-Schicht ist nicht verfügbar', 'es': 'La capa de IA no está disponible',
 'fr': "La couche IA n'est pas disponible", 'ja': 'AI レイヤーを利用できません',
 'ko': 'AI 레이어를 사용할 수 없습니다', 'pt-BR': 'A camada de IA não está disponível',
 'zh-CN': 'AI 层不可用', 'zh-TW': 'AI 層無法使用'},
'"AI model manager opened"': {
 'de': 'KI-Modellverwaltung geöffnet', 'es': 'Administrador de modelos de IA abierto',
 'fr': "Gestionnaire de modèles d'IA ouvert", 'ja': 'AIモデルマネージャーを開きました',
 'ko': 'AI 모델 관리자가 열렸습니다', 'pt-BR': 'Gerenciador de modelos de IA aberto',
 'zh-CN': 'AI 模型管理器已打开', 'zh-TW': 'AI 模型管理器已開啟'},
'"AI models"': {
 'de': 'KI-Modelle', 'es': 'Modelos de IA', 'fr': "Modèles d'IA",
 'ja': 'AIモデル', 'ko': 'AI 모델', 'pt-BR': 'Modelos de IA',
 'zh-CN': 'AI 模型', 'zh-TW': 'AI 模型'},
'"Built-in AI"': {
 'de': 'Integrierte KI', 'es': 'IA integrada', 'fr': 'IA intégrée',
 'ja': '組み込み AI', 'ko': '내장 AI', 'pt-BR': 'IA integrada',
 'zh-CN': '内置 AI', 'zh-TW': '內建 AI'},
'"Built-in model"': {
 'de': 'Integriertes Modell', 'es': 'Modelo integrado', 'fr': 'Modèle intégré',
 'ja': '組み込みモデル', 'ko': '내장 모델', 'pt-BR': 'Modelo integrado',
 'zh-CN': '内置模型', 'zh-TW': '內建模型'},
'"Bundled local engine"': {
 'de': 'Mitgelieferte lokale Engine', 'es': 'Motor local incluido',
 'fr': 'Moteur local intégré', 'ja': 'バンドルされたローカルエンジン',
 'ko': '번들 로컬 엔진', 'pt-BR': 'Motor local embutido',
 'zh-CN': '内置本地引擎', 'zh-TW': '內建本機引擎'},
'"Close AI model manager"': {
 'de': 'KI-Modellverwaltung schließen', 'es': 'Cerrar el administrador de modelos de IA',
 'fr': "Fermer le gestionnaire de modèles d'IA", 'ja': 'AIモデルマネージャーを閉じる',
 'ko': 'AI 모델 관리자 닫기', 'pt-BR': 'Fechar o gerenciador de modelos de IA',
 'zh-CN': '关闭 AI 模型管理器', 'zh-TW': '關閉 AI 模型管理器'},
'"Download refused"': {
 'de': 'Herunterladen abgelehnt', 'es': 'Descarga rechazada', 'fr': 'Téléchargement refusé',
 'ja': 'ダウンロードが拒否されました', 'ko': '다운로드가 거부되었습니다',
 'pt-BR': 'Download recusado', 'zh-CN': '下载被拒绝', 'zh-TW': '下載被拒絕'},
'"Download"': {
 'de': 'Herunterladen', 'es': 'Descargar', 'fr': 'Télécharger', 'ja': 'ダウンロード',
 'ko': '다운로드', 'pt-BR': 'Baixar', 'zh-CN': '下载', 'zh-TW': '下載'},
'"Downloaded and managed by your browser — size reported at install time."': {
 'de': 'Von Ihrem Browser heruntergeladen und verwaltet — die Größe wird bei der Installation gemeldet.',
 'es': 'Descargado y administrado por su navegador — el tamaño se informa al instalar.',
 'fr': "Téléchargé et géré par votre navigateur — la taille est indiquée au moment de l'installation.",
 'ja': 'お使いのブラウザがダウンロードして管理します — サイズはインストール時に表示されます。',
 'ko': '브라우저가 다운로드하고 관리합니다 — 크기는 설치 시 표시됩니다.',
 'pt-BR': 'Baixado e gerenciado pelo seu navegador — o tamanho é informado na instalação.',
 'zh-CN': '由您的浏览器下载并管理 — 大小在安装时显示。', 'zh-TW': '由您的瀏覽器下載並管理 — 大小於安裝時顯示。'},
'"I agree to download this model on this device"': {
 'de': 'Ich stimme zu, dieses Modell auf diesem Gerät herunterzuladen',
 'es': 'Acepto descargar este modelo en este dispositivo',
 'fr': "J'accepte de télécharger ce modèle sur cet appareil",
 'ja': 'このデバイスにこのモデルをダウンロードすることに同意します',
 'ko': '이 기기에 이 모델을 다운로드하는 데 동의합니다',
 'pt-BR': 'Concordo em baixar este modelo neste dispositivo',
 'zh-CN': '我同意在此设备上下载此模型', 'zh-TW': '我同意在此裝置上下載此模型'},
'"I agree"': {
 'de': 'Ich stimme zu', 'es': 'Acepto', 'fr': "J'accepte", 'ja': '同意します',
 'ko': '동의합니다', 'pt-BR': 'Eu concordo', 'zh-CN': '我同意', 'zh-TW': '我同意'},
'"Manage AI models"': {
 'de': 'KI-Modelle verwalten', 'es': 'Administrar modelos de IA',
 'fr': "Gérer les modèles d'IA", 'ja': 'AIモデルを管理', 'ko': 'AI 모델 관리',
 'pt-BR': 'Gerenciar modelos de IA', 'zh-CN': '管理 AI 模型', 'zh-TW': '管理 AI 模型'},
'"Model ready"': {
 'de': 'Modell bereit', 'es': 'Modelo listo', 'fr': 'Modèle prêt',
 'ja': 'モデルの準備ができました', 'ko': '모델 준비 완료', 'pt-BR': 'Modelo pronto',
 'zh-CN': '模型已就绪', 'zh-TW': '模型已就緒'},
'"Models and engines"': {
 'de': 'Modelle und Engines', 'es': 'Modelos y motores', 'fr': 'Modèles et moteurs',
 'ja': 'モデルとエンジン', 'ko': '모델과 엔진', 'pt-BR': 'Modelos e motores',
 'zh-CN': '模型与引擎', 'zh-TW': '模型與引擎'},
'"No engine available yet"': {
 'de': 'Noch keine Engine verfügbar', 'es': 'Aún no hay motor disponible',
 'fr': "Aucun moteur disponible pour l'instant", 'ja': '利用可能なエンジンはまだありません',
 'ko': '아직 사용 가능한 엔진이 없습니다', 'pt-BR': 'Nenhum motor disponível ainda',
 'zh-CN': '暂无可用引擎', 'zh-TW': '尚無可用引擎'},
'"No models yet."': {
 'de': 'Noch keine Modelle.', 'es': 'Aún no hay modelos.', 'fr': "Aucun modèle pour l'instant.",
 'ja': 'モデルはまだありません。', 'ko': '아직 모델이 없습니다.', 'pt-BR': 'Nenhum modelo ainda.',
 'zh-CN': '暂无模型。', 'zh-TW': '尚無模型。'},
'"On-device AI"': {
 'de': 'KI auf dem Gerät', 'es': 'IA en el dispositivo', 'fr': "IA sur l'appareil",
 'ja': 'デバイス上の AI', 'ko': '온디바이스 AI', 'pt-BR': 'IA no dispositivo',
 'zh-CN': '设备端 AI', 'zh-TW': '裝置端 AI'},
'"Remove record"': {
 'de': 'Eintrag entfernen', 'es': 'Eliminar registro', 'fr': "Supprimer l'entrée",
 'ja': '記録を削除', 'ko': '기록 삭제', 'pt-BR': 'Remover registro',
 'zh-CN': '删除记录', 'zh-TW': '刪除記錄'},
'"Runs on this device only — nothing you send is uploaded by Vexel."': {
 'de': 'Läuft nur auf diesem Gerät — nichts von Ihnen Gesendetes wird von Vexel hochgeladen.',
 'es': 'Se ejecuta solo en este dispositivo — Vexel no sube nada de lo que envíe.',
 'fr': "S'exécute uniquement sur cet appareil — Vexel ne téléverse rien de ce que vous envoyez.",
 'ja': 'このデバイス上でのみ実行されます — 送信した内容が Vexel によってアップロードされることはありません。',
 'ko': '이 기기에서만 실행됩니다 — 보내는 내용은 Vexel이 업로드하지 않습니다.',
 'pt-BR': 'Executa apenas neste dispositivo — nada do que você envia é enviado pelo Vexel.',
 'zh-CN': '仅在此设备上运行 — 您发送的任何内容都不会被 Vexel 上传。',
 'zh-TW': '僅在此裝置上執行 — 您傳送的任何內容都不會被 Vexel 上傳。'},
'"Storage used {0} MB of {1} MB"': {
 'de': '{0} MB von {1} MB Speicher belegt', 'es': '{0} MB de {1} MB de almacenamiento usados',
 'fr': '{0} Mo utilisés sur {1} Mo', 'ja': '{1} MB 中 {0} MB のストレージを使用',
 'ko': '{1} MB 중 {0} MB 저장소 사용', 'pt-BR': '{0} MB de {1} MB de armazenamento usados',
 'zh-CN': '已使用 {0} MB / 共 {1} MB', 'zh-TW': '已使用 {0} MB / 共 {1} MB'},
'"The built-in browser models and the bundled local engine — everything runs on this device."': {
 'de': 'Die integrierten Browser-Modelle und die mitgelieferte lokale Engine — alles läuft auf diesem Gerät.',
 'es': 'Los modelos integrados del navegador y el motor local incluido — todo se ejecuta en este dispositivo.',
 'fr': "Les modèles intégrés du navigateur et le moteur local intégré — tout s'exécute sur cet appareil.",
 'ja': 'ブラウザの組み込みモデルとバンドルされたローカルエンジン — すべてこのデバイス上で実行されます。',
 'ko': '브라우저의 내장 모델과 번들된 로컬 엔진 — 모두 이 기기에서 실행됩니다.',
 'pt-BR': 'Os modelos integrados do navegador e o motor local embutido — tudo é executado neste dispositivo.',
 'zh-CN': '浏览器的内置模型与内置本地引擎 — 一切都在此设备上运行。',
 'zh-TW': '瀏覽器的內建模型與內建本機引擎 — 一切都在此裝置上執行。'},
'"Verify"': {
 'de': 'Prüfen', 'es': 'Verificar', 'fr': 'Vérifier', 'ja': '検証', 'ko': '검증',
 'pt-BR': 'Verificar', 'zh-CN': '验证', 'zh-TW': '驗證'},
'"available"': {
 'de': 'verfügbar', 'es': 'disponible', 'fr': 'disponible', 'ja': '利用可能',
 'ko': '사용 가능', 'pt-BR': 'disponível', 'zh-CN': '可用', 'zh-TW': '可用'},
'"downloadable"': {
 'de': 'herunterladbar', 'es': 'descargable', 'fr': 'téléchargeable',
 'ja': 'ダウンロード可能', 'ko': '다운로드 가능', 'pt-BR': 'disponível para download',
 'zh-CN': '可下载', 'zh-TW': '可下載'},
'"downloading"': {
 'de': 'wird heruntergeladen', 'es': 'descargando', 'fr': 'téléchargement',
 'ja': 'ダウンロード中', 'ko': '다운로드 중', 'pt-BR': 'baixando',
 'zh-CN': '下载中', 'zh-TW': '下載中'},
'"failed"': {
 'de': 'fehlgeschlagen', 'es': 'falló', 'fr': 'échec', 'ja': '失敗', 'ko': '실패',
 'pt-BR': 'falhou', 'zh-CN': '失败', 'zh-TW': '失敗'},
'"not downloaded"': {
 'de': 'nicht heruntergeladen', 'es': 'no descargado', 'fr': 'non téléchargé',
 'ja': '未ダウンロード', 'ko': '다운로드되지 않음', 'pt-BR': 'não baixado',
 'zh-CN': '未下载', 'zh-TW': '未下載'},
'"ready"': {
 'de': 'bereit', 'es': 'listo', 'fr': 'prêt', 'ja': '準備完了', 'ko': '준비됨',
 'pt-BR': 'pronto', 'zh-CN': '就绪', 'zh-TW': '就緒'},
'"unavailable"': {
 'de': 'nicht verfügbar', 'es': 'no disponible', 'fr': 'indisponible',
 'ja': '利用不可', 'ko': '사용 불가', 'pt-BR': 'indisponível',
 'zh-CN': '不可用', 'zh-TW': '無法使用'},
'"{0} B"': {
 'de': '{0} B', 'es': '{0} B', 'fr': '{0} o', 'ja': '{0} B', 'ko': '{0} B',
 'pt-BR': '{0} B', 'zh-CN': '{0} B', 'zh-TW': '{0} B'},
'"{0} kB"': {
 'de': '{0} kB', 'es': '{0} kB', 'fr': '{0} ko', 'ja': '{0} kB', 'ko': '{0} kB',
 'pt-BR': '{0} kB', 'zh-CN': '{0} kB', 'zh-TW': '{0} kB'},
'"{0} MB"': {
 'de': '{0} MB', 'es': '{0} MB', 'fr': '{0} Mo', 'ja': '{0} MB', 'ko': '{0} MB',
 'pt-BR': '{0} MB', 'zh-CN': '{0} MB', 'zh-TW': '{0} MB'},
}


def fill_locale(locale: str) -> int:
    po = BASE / locale / 'messages.po'
    text = po.read_text(encoding='utf-8')
    blocks = text.split('\n\n')
    filled = 0
    for i, block in enumerate(blocks):
        m = re.search(r'^msgid ("(?:[^"\\]|\\.)*")$', block, re.M)
        if not m or m.group(1) not in T:
            continue
        if not re.search(r'^msgstr ""$', block, re.M):
            continue
        translation = T[m.group(1)][locale]
        blocks[i] = re.sub(r'^msgstr ""$', 'msgstr ' + _po_quote(translation), block, flags=re.M)
        filled += 1
    po.write_text('\n\n'.join(blocks), encoding='utf-8')
    return filled


def _po_quote(text: str) -> str:
    return '"' + text.replace('\\', '\\\\').replace('"', '\\"') + '"'


def main() -> int:
    total = 0
    failures = []
    for locale in LOCALES:
        n = fill_locale(locale)
        total += n
        if n != len(T):
            failures.append(locale + ': ' + str(n) + '/' + str(len(T)))
        print(locale, n)
    print('total fills:', total, '(expected', str(len(T) * len(LOCALES)) + ')')
    if failures:
        for f in failures:
            print('INCOMPLETE', f)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
