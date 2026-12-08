#!/usr/bin/env python3
"""Fill the M106 strings into all non-en locale catalogs.

Covers every msgid the M106 local-embeddings work added: the embeddings
model manager panel (engine row, vector store row, re-embed progress,
clear action, privacy statement) and the options-page entry button.
Parses .po entries as blank-line-separated blocks (robust to multi-line
msgids) and replaces empty msgstr blocks for known msgids.

Exits 1 unless every locale got translations for the full table (28
entries x 8 locales = 224 fills, matching the `lingui check missing`
delta this milestone introduced). Reuses the established translations
for "Library" (Bibliothek / biblioteca / bibliothèque / ライブラリ /
라이브러리 / biblioteca / 库 / 庫) and "threads" (Threads / conversas /
fils / スレッド / 스레드 / 会话 / 會話).
"""
import sys
import re
from pathlib import Path

LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'zh-TW']
BASE = Path(__file__).resolve().parent.parent / 'packages/extension/src/locales'

T = {
'{0} B of vectors': {
 'de': '{0} B an Vektoren', 'es': '{0} B de vectores', 'fr': '{0} o de vecteurs',
 'ja': 'ベクトル {0} B', 'ko': '벡터 {0} B', 'pt-BR': '{0} B de vetores',
 'zh-CN': '{0} B 向量', 'zh-TW': '{0} B 向量'},
'{0} kB of vectors': {
 'de': '{0} kB an Vektoren', 'es': '{0} kB de vectores', 'fr': '{0} ko de vecteurs',
 'ja': 'ベクトル {0} kB', 'ko': '벡터 {0} kB', 'pt-BR': '{0} kB de vetores',
 'zh-CN': '{0} kB 向量', 'zh-TW': '{0} kB 向量'},
'{0} MB of vectors': {
 'de': '{0} MB an Vektoren', 'es': '{0} MB de vectores', 'fr': '{0} Mo de vecteurs',
 'ja': 'ベクトル {0} MB', 'ko': '벡터 {0} MB', 'pt-BR': '{0} MB de vetores',
 'zh-CN': '{0} MB 向量', 'zh-TW': '{0} MB 向量'},
'{0} thread indexed · model {1}': {
 'de': '{0} Thread indexiert · Modell {1}', 'es': '{0} conversa indexada · modelo {1}',
 'fr': '{0} fil indexé · modèle {1}', 'ja': '{0} スレッド索引済み · モデル {1}',
 'ko': '{0}개 스레드 색인됨 · 모델 {1}', 'pt-BR': '{0} conversa indexada · modelo {1}',
 'zh-CN': '已索引 {0} 个会话 · 模型 {1}', 'zh-TW': '已索引 {0} 個會話 · 模型 {1}'},
'{0} threads indexed · model {1}': {
 'de': '{0} Threads indexiert · Modell {1}', 'es': '{0} conversas indexadas · modelo {1}',
 'fr': '{0} fils indexés · modèle {1}', 'ja': '{0} スレッド索引済み · モデル {1}',
 'ko': '{0}개 스레드 색인됨 · 모델 {1}', 'pt-BR': '{0} conversas indexadas · modelo {1}',
 'zh-CN': '已索引 {0} 个会话 · 模型 {1}', 'zh-TW': '已索引 {0} 個會話 · 模型 {1}'},
'Bundled in the extension package — no download.': {
 'de': 'In der Erweiterung gebündelt — kein Download.',
 'es': 'Incluido en la extensión — sin descarga.',
 'fr': 'Intégré à l’extension — aucun téléchargement.',
 'ja': '拡張機能に同梱 — ダウンロード不要。',
 'ko': '확장 프로그램에 내장 — 다운로드 없음.',
 'pt-BR': 'Incluído na extensão — sem download.',
 'zh-CN': '内置于扩展程序 — 无需下载。', 'zh-TW': '內建於擴充功能 — 無需下載。'},
'Clear vectors': {
 'de': 'Vektoren löschen', 'es': 'Borrar vectores', 'fr': 'Effacer les vecteurs',
 'ja': 'ベクトルを消去', 'ko': '벡터 지우기', 'pt-BR': 'Apagar vetores',
 'zh-CN': '清除向量', 'zh-TW': '清除向量'},
'Close embedding model manager': {
 'de': 'Einbettungsmodell-Verwaltung schließen',
 'es': 'Cerrar el gestor de modelos de embeddings',
 'fr': 'Fermer le gestionnaire de modèles d’embeddings',
 'ja': '埋め込みモデルマネージャーを閉じる', 'ko': '임베딩 모델 관리자 닫기',
 'pt-BR': 'Fechar o gerenciador de modelos de embeddings',
 'zh-CN': '关闭嵌入模型管理器', 'zh-TW': '關閉嵌入模型管理器'},
'Dimension {0} · hashed word and character features': {
 'de': 'Dimension {0} · gehashte Wort- und Zeichenmerkmale',
 'es': 'Dimensión {0} · características hash de palabras y caracteres',
 'fr': 'Dimension {0} · caractéristiques hachées de mots et de caractères',
 'ja': '次元 {0} · 単語と文字のハッシュ特徴', 'ko': '차원 {0} · 단어·문자 해시 특징',
 'pt-BR': 'Dimensão {0} · características hash de palavras e caracteres',
 'zh-CN': '维度 {0} · 哈希词与字符特征', 'zh-TW': '維度 {0} · 雜湊詞與字元特徵'},
'Embedding layer is unavailable': {
 'de': 'Einbettungsschicht nicht verfügbar',
 'es': 'La capa de embeddings no está disponible',
 'fr': 'La couche d’embeddings est indisponible',
 'ja': '埋め込み層を利用できません', 'ko': '임베딩 레이어를 사용할 수 없습니다',
 'pt-BR': 'A camada de embeddings não está disponível',
 'zh-CN': '嵌入层不可用', 'zh-TW': '嵌入層無法使用'},
'Embedding model manager opened': {
 'de': 'Einbettungsmodell-Verwaltung geöffnet',
 'es': 'Gestor de modelos de embeddings abierto',
 'fr': 'Gestionnaire de modèles d’embeddings ouvert',
 'ja': '埋め込みモデルマネージャーを開きました', 'ko': '임베딩 모델 관리자를 열었습니다',
 'pt-BR': 'Gerenciador de modelos de embeddings aberto',
 'zh-CN': '已打开嵌入模型管理器', 'zh-TW': '已開啟嵌入模型管理器'},
'Embedding models': {
 'de': 'Einbettungsmodelle', 'es': 'Modelos de embeddings',
 'fr': 'Modèles d’embeddings', 'ja': '埋め込みモデル', 'ko': '임베딩 모델',
 'pt-BR': 'Modelos de embeddings', 'zh-CN': '嵌入模型', 'zh-TW': '嵌入模型'},
'Engine': {
 'de': 'Engine', 'es': 'Motor', 'fr': 'Moteur', 'ja': 'エンジン', 'ko': '엔진',
 'pt-BR': 'Motor', 'zh-CN': '引擎', 'zh-TW': '引擎'},
'Library thread vectors': {
 'de': 'Vektoren der Bibliotheksthreads',
 'es': 'Vectores de conversaciones de la biblioteca',
 'fr': 'Vecteurs des fils de la bibliothèque',
 'ja': 'ライブラリスレッドのベクトル', 'ko': '라이브러리 스레드 벡터',
 'pt-BR': 'Vetores de conversas da biblioteca',
 'zh-CN': '库会话向量', 'zh-TW': '庫會話向量'},
'Local embeddings are opt-in — enable them in the settings below.': {
 'de': 'Lokale Einbettungen sind Opt-in — aktivieren Sie sie in den Einstellungen unten.',
 'es': 'Los embeddings locales son opcionales — actívelos en la configuración de abajo.',
 'fr': 'Les embeddings locaux sont optionnels — activez-les dans les réglages ci-dessous.',
 'ja': 'ローカル埋め込みはオプトインです — 下の設定で有効にしてください。',
 'ko': '로컬 임베딩은 옵트인입니다 — 아래 설정에서 사용하세요.',
 'pt-BR': 'Os embeddings locais são opcionais — ative-os nas configurações abaixo.',
 'zh-CN': '本地嵌入需手动启用 — 请在下方设置中开启。',
 'zh-TW': '本地嵌入需手動啟用 — 請在下方設定中開啟。'},
'Manage embeddings': {
 'de': 'Einbettungen verwalten', 'es': 'Administrar embeddings', 'fr': 'Gérer les embeddings',
 'ja': '埋め込みを管理', 'ko': '임베딩 관리', 'pt-BR': 'Gerenciar embeddings',
 'zh-CN': '管理嵌入', 'zh-TW': '管理嵌入'},
'needs re-embed': {
 'de': 'neu einbetten nötig', 'es': 'necesita re-embedding', 'fr': 'ré-embedding nécessaire',
 'ja': '再埋め込みが必要', 'ko': '재임베딩 필요', 'pt-BR': 'precisa de re-embedding',
 'zh-CN': '需要重新嵌入', 'zh-TW': '需要重新嵌入'},
'off': {
 'de': 'aus', 'es': 'apagado', 'fr': 'désactivé', 'ja': 'オフ', 'ko': '꺼짐',
 'pt-BR': 'desativado', 'zh-CN': '关闭', 'zh-TW': '關閉'},
'Re-embed': {
 'de': 'Neu einbetten', 'es': 'Recalcular', 'fr': 'Recalculer', 'ja': '再埋め込み',
 'ko': '재임베딩', 'pt-BR': 'Recalcular', 'zh-CN': '重新嵌入', 'zh-TW': '重新嵌入'},
'Re-embed paused': {
 'de': 'Einbetten pausiert', 'es': 'Recalculo pausado', 'fr': 'Recalcul interrompu',
 'ja': '再埋め込みを一時停止しました', 'ko': '재임베딩 일시 중지', 'pt-BR': 'Recálculo pausado',
 'zh-CN': '重新嵌入已暂停', 'zh-TW': '重新嵌入已暫停'},
'Re-embed refused': {
 'de': 'Einbetten abgelehnt', 'es': 'Recalculo rechazado', 'fr': 'Recalcul refusé',
 'ja': '再埋め込みが拒否されました', 'ko': '재임베딩이 거부되었습니다', 'pt-BR': 'Recálculo recusado',
 'zh-CN': '重新嵌入被拒绝', 'zh-TW': '重新嵌入被拒絕'},
'Re-embedding {0} of {1} ({2}%)': {
 'de': 'Einbetten läuft: {0} von {1} ({2}%)', 'es': 'Recalculando {0} de {1} ({2}%)',
 'fr': 'Recalcul : {0} sur {1} ({2}%)', 'ja': '再埋め込み中 {0}/{1}（{2}%）',
 'ko': '재임베딩 중 {0}/{1}({2}%)', 'pt-BR': 'Recalculando {0} de {1} ({2}%)',
 'zh-CN': '正在重新嵌入 {0}/{1}（{2}%）', 'zh-TW': '正在重新嵌入 {0}/{1}（{2}%）'},
'up to date': {
 'de': 'aktuell', 'es': 'al día', 'fr': 'à jour', 'ja': '最新', 'ko': '최신 상태',
 'pt-BR': 'em dia', 'zh-CN': '已是最新', 'zh-TW': '已是最新'},
'Vector store': {
 'de': 'Vektorspeicher', 'es': 'Almacén de vectores', 'fr': 'Stockage de vecteurs',
 'ja': 'ベクトルストア', 'ko': '벡터 저장소', 'pt-BR': 'Armazenamento de vetores',
 'zh-CN': '向量存储', 'zh-TW': '向量儲存'},
'Vectors are derived locally from your library and sealed at rest — nothing leaves this device.': {
 'de': 'Vektoren werden lokal aus Ihrer Bibliothek abgeleitet und verschlüsselt gespeichert — nichts verlässt dieses Gerät.',
 'es': 'Los vectores se derivan localmente de su biblioteca y se guardan cifrados — nada sale de este dispositivo.',
 'fr': 'Les vecteurs sont calculés localement à partir de votre bibliothèque et chiffrés au repos — rien ne quitte cet appareil.',
 'ja': 'ベクトルはライブラリからローカルに生成され、保存時は暗号化されます — この端末の外には何も送信されません。',
 'ko': '벡터는 라이브러리에서 로컬로 생성되며 저장 시 암호화됩니다 — 이 기기를 벗어나지 않습니다.',
 'pt-BR': 'Os vetores são derivados localmente da sua biblioteca e selados em repouso — nada sai deste dispositivo.',
 'zh-CN': '向量由您的库在本地派生并静态加密 — 任何数据都不会离开此设备。',
 'zh-TW': '向量由您的庫在本地衍生並靜態加密 — 任何資料都不會離開此裝置。'},
'Vectors cleared': {
 'de': 'Vektoren gelöscht', 'es': 'Vectores borrados', 'fr': 'Vecteurs effacés',
 'ja': 'ベクトルを消去しました', 'ko': '벡터를 지웠습니다', 'pt-BR': 'Vetores apagados',
 'zh-CN': '已清除向量', 'zh-TW': '已清除向量'},
'Vectors up to date': {
 'de': 'Vektoren aktuell', 'es': 'Vectores al día', 'fr': 'Vecteurs à jour',
 'ja': 'ベクトルは最新です', 'ko': '벡터가 최신 상태입니다', 'pt-BR': 'Vetores em dia',
 'zh-CN': '向量已是最新', 'zh-TW': '向量已是最新'},
'Vectors up to date ({0} threads).': {
 'de': 'Vektoren aktuell ({0} Threads).', 'es': 'Vectores al día ({0} conversaciones).',
 'fr': 'Vecteurs à jour ({0} fils).', 'ja': 'ベクトルは最新です（{0} スレッド）。',
 'ko': '벡터가 최신 상태입니다({0}개 스레드).', 'pt-BR': 'Vetores em dia ({0} conversas).',
 'zh-CN': '向量已是最新（{0} 个会话）。', 'zh-TW': '向量已是最新（{0} 個會話）。'},
}


def unquote(block: str) -> str:
    """Concatenate the quoted string fragments of a msgid/msgstr field."""
    return ''.join(re.findall(r'"([^"]*)"', block))


def fill(path: Path, table: dict) -> int:
    text = path.read_text()
    blocks = text.split('\n\n')
    filled = 0
    for i, block in enumerate(blocks):
        m = re.search(r'^msgid ((?:"[^"\n]*"\n?)+)', block, re.M)
        s = re.search(r'^msgstr ((?:"[^"\n]*"\n?)+)', block, re.M)
        if not m or not s:
            continue
        msgid = unquote(m.group(1))
        msgstr = unquote(s.group(1))
        if msgstr != '' or msgid not in table:
            continue
        value = table[msgid].get(path.parent.name)
        if not value:
            continue
        # Replace the WHOLE msgstr field with one canonical line.
        lines = block.splitlines()
        start = next(j for j, line in enumerate(lines) if line.startswith('msgstr'))
        end = start + 1
        while end < len(lines) and lines[end].startswith('"'):
            end += 1
        lines[start:end] = ['msgstr "' + value.replace('\\', '\\\\').replace('"', '\\"') + '"']
        blocks[i] = '\n'.join(lines)
        filled += 1
    path.write_text('\n\n'.join(blocks))
    return filled


def main() -> int:
    total = 0
    expected = len(T)
    for locale in LOCALES:
        po = BASE / locale / 'messages.po'
        n = fill(po, T)
        print(f'{locale}: filled {n}/{expected}')
        if n != expected:
            print(f'FAIL: {locale} missing {expected - n} fills', file=sys.stderr)
            total = 1
    return total


if __name__ == '__main__':
    sys.exit(main())
