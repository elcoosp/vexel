/**
 * Fill the M15 pairing-UX translations (popup pairing code flow, status and
 * forget action) into every non-source catalog (AGENTS.md §4: update all
 * locale .po files so i18n:check reports zero missing translations).
 * Idempotent: only `msgstr ""` entries are replaced, never existing
 * translations.
 *
 * Run: node scripts/fill-m15-translations.ts
 */
import fs from 'node:fs'
import path from 'node:path'

const LOCALES_DIR = new URL('../packages/extension/src/locales', import.meta.url).pathname

/** msgid -> { locale -> msgstr } */
const T: Record<string, Record<string, string>> = {
  'Forget bridge': {
    de: 'Bridge vergessen',
    es: 'Olvidar bridge',
    fr: 'Oublier ce bridge',
    ja: 'ブリッジを削除',
    ko: '브리지 삭제',
    'pt-BR': 'Esquecer bridge',
    'zh-CN': '取消配对',
    'zh-TW': '取消配對',
  },
  'Bridge paired': {
    de: 'Bridge gekoppelt',
    es: 'Bridge vinculado',
    fr: 'Bridge appairé',
    ja: 'ブリッジとペアリング済み',
    ko: '브리지 페어링됨',
    'pt-BR': 'Bridge pareado',
    'zh-CN': '已与桥接配对',
    'zh-TW': '已與橋接配對',
  },
  'Legacy token paired — pair again to upgrade': {
    de: 'Altes Token gekoppelt — zum Aktualisieren neu koppeln',
    es: 'Token heredado vinculado — vuelve a vincular para actualizar',
    fr: 'Jeton hérité appairé — appairez à nouveau pour mettre à jour',
    ja: '旧トークンでペアリング済み — 更新するには再ペアリングしてください',
    ko: '레거시 토큰 페어링됨 — 업그레이드하려면 다시 페어링하세요',
    'pt-BR': 'Token legado pareado — pareie novamente para atualizar',
    'zh-CN': '旧令牌已配对 — 请重新配对以升级',
    'zh-TW': '舊權杖已配對 — 請重新配對以升級',
  },
  'Bridge pairing expired — pair again': {
    de: 'Bridge-Kopplung abgelaufen — neu koppeln',
    es: 'El emparejamiento del bridge expiró — vuelve a vincular',
    fr: 'Appairage du bridge expiré — appairez à nouveau',
    ja: 'ブリッジのペアリングが期限切れです — 再ペアリングしてください',
    ko: '브리지 페어링이 만료되었습니다 — 다시 페어링하세요',
    'pt-BR': 'Pareamento do bridge expirou — pareie novamente',
    'zh-CN': '桥接配对已过期 — 请重新配对',
    'zh-TW': '橋接配對已過期 — 請重新配對',
  },
  'Wrong pairing code — check the bridge window': {
    de: 'Falscher Kopplungscode — prüfe das Bridge-Fenster',
    es: 'Código de emparejamiento incorrecto — revisa la ventana del bridge',
    fr: 'Code d’appairage incorrect — vérifiez la fenêtre du bridge',
    ja: 'ペアリングコードが正しくありません — ブリッジの画面を確認してください',
    ko: '페어링 코드가 올바르지 않습니다 — 브리지 창을 확인하세요',
    'pt-BR': 'Código de pareamento incorreto — verifique a janela do bridge',
    'zh-CN': '配对码错误 — 请检查桥接窗口',
    'zh-TW': '配對碼錯誤 — 請檢查橋接視窗',
  },
  'Bridge unreachable — start it and try again': {
    de: 'Bridge nicht erreichbar — starte ihn und versuche es erneut',
    es: 'Bridge inaccesible — inícialo e inténtalo de nuevo',
    fr: 'Bridge inaccessible — démarrez-le et réessayez',
    ja: 'ブリッジに接続できません — 起動してから再試行してください',
    ko: '브리지에 연결할 수 없습니다 — 시작한 후 다시 시도하세요',
    'pt-BR': 'Bridge inacessível — inicie-o e tente novamente',
    'zh-CN': '无法连接桥接 — 请先启动再试',
    'zh-TW': '無法連接橋接 — 請先啟動再試',
  },
  'Too many attempts — generate a new code on the bridge': {
    de: 'Zu viele Versuche — erzeuge einen neuen Code auf dem Bridge',
    es: 'Demasiados intentos — genera un nuevo código en el bridge',
    fr: 'Trop de tentatives — générez un nouveau code sur le bridge',
    ja: '試行回数が多すぎます — ブリッジで新しいコードを生成してください',
    ko: '시도가 너무 많습니다 — 브리지에서 새 코드를 생성하세요',
    'pt-BR': 'Muitas tentativas — gere um novo código no bridge',
    'zh-CN': '尝试次数过多 — 请在桥接端生成新配对码',
    'zh-TW': '嘗試次數過多 — 請在橋接端產生新配對碼',
  },
  'Forgotten ✓': {
    de: 'Vergessen ✓',
    es: 'Olvidado ✓',
    fr: 'Oublié ✓',
    ja: '削除しました ✓',
    ko: '삭제되었습니다 ✓',
    'pt-BR': 'Esquecido ✓',
    'zh-CN': '已取消配对 ✓',
    'zh-TW': '已取消配對 ✓',
  },
}

let filled = 0
for (const localeDir of fs.readdirSync(LOCALES_DIR, { withFileTypes: true })) {
  if (!localeDir.isDirectory()) continue
  const locale = localeDir.name
  if (locale === 'en') continue
  const poPath = path.join(LOCALES_DIR, locale, 'messages.po')
  if (!fs.existsSync(poPath)) continue
  let po = fs.readFileSync(poPath, 'utf8')
  for (const [msgid, translations] of Object.entries(T)) {
    const msgstr = translations[locale]
    if (!msgstr) continue
    // Match the entry block for this exact msgid and fill an empty msgstr.
    const entryRe = new RegExp(
      '(msgid ' + JSON.stringify(msgid).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n)msgstr ""',
      'g'
    )
    if (entryRe.test(po)) {
      po = po.replace(entryRe, '$1msgstr ' + JSON.stringify(msgstr))
      filled++
    }
  }
  fs.writeFileSync(poPath, po, 'utf8')
}
console.log('[fill-m15] filled ' + filled + ' empty translations across locales')
