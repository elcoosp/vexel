/**
 * M103 (milestones/M103.md) — the troubleshooting decision trees linked
 * from Doctor.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Troubleshooting decision trees linked from Doctor."
 * ROADMAP.md §5 P3 acceptance criterion pinned here:
 *   "Each Doctor failure links to a doc page."
 *
 * One tree node per DOCTOR_CHECK_IDS entry — the same stable 12-check
 * vocabulary the doctor engine answers (packages/companion/src/doctor.ts).
 * Every node is an ordered decision list (symptom → command → expected),
 * every non-ok doctor finding maps to a stable anchor in the generated
 * docs/companion/troubleshooting.md, and the symptom titles are localized
 * for the top doc locales (the "Localized versions for top locales" scope
 * line). The renderer is deterministic; the committed docs are pinned
 * docs-match-code by packages/companion/test/troubleshooting.unit.test.ts
 * and `pnpm check:links` re-verifies the relative links.
 *
 * Commands the tree advises stay on the two CLI surfaces this repo ships
 * (`vexel-companion`, `vexel-bridge`); raw OS shell probes live in the
 * per-OS verification sheets (packages/companion/src/install/os-docs.ts →
 * docs/companion/install-os.md) where they are generated from the real
 * M67 registration derivations.
 */

import {
  DOCTOR_CHECK_IDS,
  type CompanionDoctorFix,
  type DoctorCheckId,
  type DoctorStatus,
} from './doctor.ts'

/** The top doc locales — en plus the highest-traffic catalog locales. */
export const COMPANION_DOC_TOP_LOCALES = ['en', 'fr', 'de', 'es', 'ja'] as const

export type DocLocale = (typeof COMPANION_DOC_TOP_LOCALES)[number]

/** One string per top locale; the catalogs must stay complete. */
export type LocalizedText = Record<DocLocale, string>

export interface TroubleshootStep {
  /** What the user observes (localized). */
  symptom: LocalizedText
  /** The CLI verb to run, or a `#`-probe comment (localized commands stay on the CLIs). */
  command: string
  /** What success looks like. */
  expected: string
}

export interface TroubleshootNode {
  /** The doctor check id this node resolves. */
  id: DoctorCheckId
  /** The section title — also the doc anchor source (localized). */
  title: LocalizedText
  steps: readonly TroubleshootStep[]
}

const t = (en: string, fr: string, de: string, es: string, ja: string): LocalizedText => ({
  en,
  fr,
  de,
  es,
  ja,
})

/**
 * The decision tree, in DOCTOR_CHECK_IDS order. Every command is a verb
 * the two CLIs actually answer (or a `#` probe comment); expected lines
 * quote the real outputs the unit tests pin elsewhere.
 */
export const TROUBLESHOOT_TREE: readonly TroubleshootNode[] = [
  {
    id: 'daemon.lock',
    title: t(
      'Daemon is not running',
      'Le démon ne tourne pas',
      'Der Daemon läuft nicht',
      'El daemon no está en ejecución',
      'デーモンが起動していない'
    ),
    steps: [
      {
        symptom: t(
          'no daemon lock record — the daemon is not running',
          'aucun enregistrement de verrou — le démon ne tourne pas',
          'kein Lock-Eintrag — der Daemon läuft nicht',
          'sin registro de bloqueo — el daemon no se está ejecutando',
          'ロック記録がない — デーモンが起動していない'
        ),
        command: 'vexel-companion status',
        expected: '{"ok":false,"running":false} (exit 3) — confirms the daemon is down',
      },
      {
        symptom: t(
          'you want the daemon in the foreground',
          'vous voulez le démon au premier plan',
          'Sie möchten den Daemon im Vordergrund',
          'quiere el daemon en primer plano',
          'デーモンをフォアグラウンドで実行したい'
        ),
        command: 'vexel-companion daemon',
        expected: '{"ok":true,"listening":"<socket>","pid":<pid>} and the process holds',
      },
    ],
  },
  {
    id: 'socket.reachable',
    title: t(
      'Daemon socket does not answer',
      'Le socket du démon ne répond pas',
      'Der Daemon-Socket antwortet nicht',
      'El socket del daemon no responde',
      'デーモンのソケットが応答しない'
    ),
    steps: [
      {
        symptom: t(
          'a lock record exists but the socket does not answer — stale lock or crash',
          'un verrou existe mais le socket ne répond pas — verrou obsolète ou crash',
          'Lock vorhanden, aber Socket antwortet nicht — veralteter Lock oder Absturz',
          'existe bloqueo pero el socket no responde — bloqueo obsoleto o caída',
          'ロックはあるがソケットが応答しない — 古いロックまたはクラッシュ'
        ),
        command: 'vexel-companion stop',
        expected: '{"ok":true,"pid":<pid>} — the stale daemon is signalled',
      },
      {
        symptom: t(
          'restart after the stale lock is cleared',
          'redémarrer après le nettoyage du verrou obsolète',
          'Neustart nach dem Entfernen des veralteten Locks',
          'reiniciar tras limpiar el bloqueo obsoleto',
          '古いロックを解消してから再起動する'
        ),
        command: 'vexel-companion daemon',
        expected: 'a fresh lock record and an answering socket',
      },
    ],
  },
  {
    id: 'registration.manifest',
    title: t(
      'Native host not registered',
      'Hôte natif non enregistré',
      'Nativer Host nicht registriert',
      'Host nativo no registrado',
      'ネイティブホストが未登録'
    ),
    steps: [
      {
        symptom: t(
          'no native host registration — run install',
          'aucun enregistrement de l’hôte natif — lancez install',
          'keine Native-Host-Registrierung — install ausführen',
          'sin registro del host nativo — ejecute install',
          'ネイティブホスト登録がない — install を実行'
        ),
        command: 'vexel-companion install',
        expected: '{"ok":true,"written":N,"skipped":M} — one manifest per installed browser',
      },
      {
        symptom: t(
          'verify what the installer wrote',
          'vérifier ce que l’installateur a écrit',
          'Prüfen, was der Installer geschrieben hat',
          'verificar lo que el instalador escribió',
          'インストーラが書いた内容を確認する'
        ),
        command: 'vexel-companion registration-status',
        expected:
          'rows with state "ok" for every registered browser (docs/companion/install-os.md shows the exact paths)',
      },
    ],
  },
  {
    id: 'registration.binary',
    title: t(
      'Companion binary missing or not executable',
      'Binaire du compagnon absent ou non exécutable',
      'Companion-Binary fehlt oder ist nicht ausführbar',
      'Binario del companion ausente o no ejecutable',
      'Companion バイナリが存在しないか実行できない'
    ),
    steps: [
      {
        symptom: t(
          'the registered companion binary is missing or not executable — run repair',
          'le binaire enregistré est absent ou non exécutable — lancez repair',
          'das registrierte Binary fehlt oder ist nicht ausführbar — repair ausführen',
          'el binario registrado falta o no es ejecutable — ejecute repair',
          '登録されたバイナリが存在しないか実行不能 — repair を実行'
        ),
        command: 'vexel-companion repair',
        expected: '{"ok":true,"written":N} — the manifests point at the live binary again',
      },
      {
        symptom: t(
          'the binary moved on purpose (new install location)',
          'le binaire a été déplacé volontairement (nouvel emplacement)',
          'Das Binary wurde absichtlich verschoben (neuer Speicherort)',
          'el binario se movió a propósito (nueva ubicación)',
          'バイナリを意図的に移動した場合'
        ),
        command: 'vexel-companion install --binary <absolute-path>',
        expected: 'manifests rewritten with the new path',
      },
    ],
  },
  {
    id: 'browsers.detected',
    title: t(
      'No browser registration detected',
      'Aucun navigateur détecté',
      'Keine Browser-Registrierung erkannt',
      'No se detectó registro de navegador',
      'ブラウザ登録が検出されない'
    ),
    steps: [
      {
        symptom: t(
          'no browser registration detected — install to register the browsers',
          'aucun navigateur enregistré — lancez install',
          'keine Browser registriert — install ausführen',
          'sin navegadores registrados — ejecute install',
          'ブラウザ登録がない — install を実行'
        ),
        command: 'vexel-companion install',
        expected: 'rows with state "ok" per browser present on this machine',
      },
      {
        symptom: t(
          'a browser is installed but still missing — check its manifest location',
          'un navigateur installé reste absent — vérifiez son emplacement de manifest',
          'Browser installiert, aber fehlt — Manifest-Speicherort prüfen',
          'un navegador instalado sigue ausente — revise la ubicación del manifest',
          'ブラウザがあるのに登録されない — manifest の場所を確認'
        ),
        command: '# compare the browser row against docs/companion/install-os.md',
        expected:
          'the per-OS sheet lists the exact NativeMessagingHosts path (Flatpak/Snap included)',
      },
    ],
  },
  {
    id: 'permissions.manifest-dir',
    title: t(
      'Manifest directory not writable',
      'Répertoire des manifests non inscriptible',
      'Manifest-Verzeichnis nicht beschreibbar',
      'Directorio de manifests no escribible',
      'manifest ディレクトリに書き込めない'
    ),
    steps: [
      {
        symptom: t(
          'the manifest directory is not writable — permissions or missing dir',
          'le répertoire des manifests n’est pas inscriptible — droits ou dossier absent',
          'das Manifest-Verzeichnis ist nicht beschreibbar — Rechte oder fehlendes Verzeichnis',
          'el directorio de manifests no es escribible — permisos o directorio ausente',
          'manifest ディレクトリに書き込めない — 権限またはディレクトリ不足'
        ),
        command: 'vexel-companion repair',
        expected: 'the installer recreates the directory at user level and rewrites the manifests',
      },
      {
        symptom: t(
          'registration stays broken after repair — inspect the directory',
          'l’enregistrement reste cassé après repair — inspectez le répertoire',
          'Registrierung bleibt nach repair defekt — Verzeichnis prüfen',
          'el registro sigue roto tras repair — inspeccione el directorio',
          'repair 後も壊れたまま — ディレクトリを確認'
        ),
        command: '# the exact paths are listed in docs/companion/install-os.md',
        expected:
          'the directory exists and is owned by your user (never fix registration with sudo)',
      },
    ],
  },
  {
    id: 'permissions.binary-exec',
    title: t(
      'Binary lacks the executable bit',
      'Le binaire n’est pas exécutable',
      'Dem Binary fehlt das Ausführungsbit',
      'El binario carece del bit de ejecución',
      'バイナリに実行ビットがない'
    ),
    steps: [
      {
        symptom: t(
          'the binary lacks the executable bit — run repair',
          'le binaire n’est pas exécutable — lancez repair',
          'das Binary ist nicht ausführbar — repair ausführen',
          'el binario no es ejecutable — ejecute repair',
          'バイナリが実行不能 — repair を実行'
        ),
        command: 'vexel-companion repair',
        expected: '{"ok":true} and the doctor check flips to ok',
      },
      {
        symptom: t(
          'verify the binary the manifests point at after the repair',
          'vérifier le binaire visé par les manifests après réparation',
          'Nach der Reparatur das Binary der Manifeste prüfen',
          'verifique el binario al que apuntan los manifests tras reparar',
          '修復後に manifest が指すバイナリを確認'
        ),
        command: 'vexel-companion registration-status',
        expected: 'rows with state "ok" — every manifest resolves to an executable binary',
      },
    ],
  },
  {
    id: 'port.conflict',
    title: t(
      'Socket path in use without a daemon lock',
      'Socket occupé sans verrou de démon',
      'Socket belegt, ohne Daemon-Lock',
      'Socket en uso sin bloqueo de daemon',
      'ロックなしでソケットが使用中'
    ),
    steps: [
      {
        symptom: t(
          'the socket path is in use without a daemon lock — another process holds it',
          'le socket est occupé sans verrou — un autre processus le détient',
          'der Socket ist ohne Lock belegt — ein anderer Prozess hält ihn',
          'el socket está en uso sin bloqueo — otro proceso lo retiene',
          'ロックなしで別プロセスがソケットを保持'
        ),
        command: 'vexel-companion stop',
        expected: 'either the holder is a vexel daemon and exits, or nothing to stop',
      },
      {
        symptom: t(
          'a foreign process owns the path — move this daemon to its own socket',
          'un processus étranger détient le chemin — déplacez ce démon',
          'Ein fremder Prozess belegt den Pfad — Daemon auf eigenen Socket legen',
          'un proceso ajeno retiene la ruta — mueva este daemon a su propio socket',
          '外部プロセスが保持 — 別ソケットへ移す'
        ),
        command: 'vexel-companion daemon --socket <path>',
        expected: '{"ok":true,"listening":"<path>"} on a free path',
      },
    ],
  },
  {
    id: 'disk.space',
    title: t(
      'State directory filesystem low on space',
      'Système de fichiers de l’état presque plein',
      'Dateisystem des State-Verzeichnisses fast voll',
      'Sistema de archivos del estado casi lleno',
      '状態ディレクトリの空き容量が少ない'
    ),
    steps: [
      {
        symptom: t(
          'less than 512 MB free in the state directory filesystem',
          'moins de 512 Mo libres sur le système de fichiers de l’état',
          'weniger als 512 MB frei im State-Dateisystem',
          'menos de 512 MB libres en el sistema del estado',
          '状態ディレクトリの空きが 512 MB 未満'
        ),
        command:
          '# free space on that filesystem (the state dir is listed in docs/companion/install-os.md)',
        expected: 'the doctor check returns to ok once the filesystem has room again',
      },
      {
        symptom: t(
          'crash journals are the usual growth — check their size',
          'les journaux de crash sont la croissance habituelle — vérifiez leur taille',
          'Crash-Journals wachsen meist — Größe prüfen',
          'los diarios de crashe crecen sin control — revise su tamaño',
          'クラッシュジャーナルの肥大が定番 — サイズを確認'
        ),
        command: 'vexel-companion logs --lines 50',
        expected: 'the tail answers; prune or archive the journal file if it grew unbounded',
      },
    ],
  },
  {
    id: 'git.available',
    title: t(
      'git does not resolve',
      'git n’est pas disponible',
      'git ist nicht auflösbar',
      'git no está disponible',
      'git が解決できない'
    ),
    steps: [
      {
        symptom: t(
          'git does not resolve — git context features degrade',
          'git n’est pas disponible — les fonctions de contexte git se dégradent',
          'git fehlt — Git-Kontextfunktionen degradieren',
          'git no está disponible — el contexto git se degrada',
          'git がなく git コンテキスト機能が縮退'
        ),
        command: '# install git with your OS package manager, then re-run the doctor',
        expected: 'the doctor check answers ok once `git --version` resolves',
      },
      {
        symptom: t(
          'verify git works after installing it',
          'vérifier git après installation',
          'git nach der Installation prüfen',
          'verifique git tras instalarlo',
          'インストール後に git を確認'
        ),
        command: 'vexel-companion doctor',
        expected: '[OK] git.available - git resolves',
      },
    ],
  },
  {
    id: 'formatter.available',
    title: t(
      'No formatter binary resolves',
      'Aucun binaire de formatage',
      'Kein Formatter-Binary auflösbar',
      'Ningún binario de formato disponible',
      'フォーマッタが解決できない'
    ),
    steps: [
      {
        symptom: t(
          'no formatter binary resolves — format.code falls back to unavailable',
          'aucun formateur — format.code répond unavailable',
          'kein Formatter — format.code antwortet unavailable',
          'sin formateador — format.code responde unavailable',
          'フォーマッタがなく format.code は unavailable に縮退'
        ),
        command:
          '# install at least one formatter from the native chain (e.g. oxfmt, rustfmt), then re-run the doctor',
        expected: 'the doctor check answers ok once a chain binary resolves',
      },
      {
        symptom: t(
          'verify the formatter chain after installing one',
          'vérifier la chaîne de formatage après installation',
          'Formatter-Kette nach der Installation prüfen',
          'verifique la cadena de formato tras instalar uno',
          'インストール後にフォーマッタ列を確認'
        ),
        command: 'vexel-companion doctor',
        expected: '[OK] formatter.available - a formatter binary resolves',
      },
    ],
  },
  {
    id: 'trust.ledger',
    title: t(
      'Trust ledger corrupt',
      'Registre de confiance corrompu',
      'Trust-Ledger beschädigt',
      'Registro de confianza corrupto',
      '信頼レジャーが破損'
    ),
    steps: [
      {
        symptom: t(
          'the trust ledger is corrupt — default-deny until repaired (re-run trust decisions)',
          'le registre de confiance est corrompu — refus par défaut jusqu’à réparation',
          'der Trust-Ledger ist beschädigt — bis zur Reparatur default-deny',
          'el registro de confianza está corrupto — denegación por defecto hasta reparar',
          '信頼レジャー破損 — 修復まで既定で拒否'
        ),
        command: 'vexel-companion workspaces',
        expected:
          'the registered workspaces with no recorded trust state (default-deny, nothing auto-allows)',
      },
      {
        symptom: t(
          're-record the trust decision per workspace — the next decision rewrites the file',
          'refaites la décision de confiance par espace — la prochaine décision réécrit le fichier',
          'Trust-Entscheid je Workspace erneut treffen — die nächste Entscheidung schreibt die Datei neu',
          'vuelva a decidir la confianza por espacio — la próxima decisión reescribe el archivo',
          'ワークスペースごとに信頼を再決定 — 次の決定でファイル再生成'
        ),
        command:
          '# re-run the workspace trust decision in the extension options (companion permissions surface)',
        expected: 'a fresh 0600 trust.json and the doctor check back to ok',
      },
    ],
  },
]

/** The node for one doctor check id (undefined for foreign ids). */
export function troubleshootNodeForCheck(id: DoctorCheckId): TroubleshootNode | undefined {
  return TROUBLESHOOT_TREE.find((node) => node.id === id)
}

const DOC_REL = 'docs/companion/troubleshooting.md'

/** GitHub-style anchor slug: lowercase, non-alphanumerics collapse to `-`. */
export function docAnchorForCheck(id: DoctorCheckId): string {
  const node = troubleshootNodeForCheck(id)
  if (!node) {
    throw new Error('no troubleshooting node for doctor check ' + id)
  }
  return slugify(node.title.en)
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export interface TroubleshootFindingShape {
  id: string
  status: DoctorStatus
  /** The doctor finding's technical reason (rides along; unused here). */
  reason?: string
  /** The doctor finding's canonical fix (rides along; unused here). */
  fix?: CompanionDoctorFix
}

/**
 * "Each Doctor failure links to a doc page." Non-ok findings answer the
 * relative link into the generated doc; ok findings answer null.
 */
export function troubleshootingLinkForFinding(finding: TroubleshootFindingShape): string | null {
  if (finding.status === 'ok') return null
  const id = DOCTOR_CHECK_IDS.find((candidate) => candidate === finding.id)
  if (!id) return null
  return DOC_REL + '#' + docAnchorForCheck(id)
}

/** Catalog completeness: every localized text carries the locale. */
export function localizedCatalogComplete(locale: DocLocale): {
  complete: boolean
  missing: string[]
} {
  const missing: string[] = []
  for (const node of TROUBLESHOOT_TREE) {
    if (!node.title[locale]) missing.push(node.id + '.title')
    for (const [index, step] of node.steps.entries()) {
      if (!step.symptom[locale]) missing.push(node.id + '.steps[' + index + '].symptom')
    }
  }
  return { complete: missing.length === 0, missing }
}

/** The localized markdown doc — deterministic bytes for a tree state. */
export function renderTroubleshootingMarkdown(locale: DocLocale): string {
  const lines: string[] = [
    '# Companion troubleshooting',
    '',
    'Generated by `packages/companion/src/troubleshooting.ts` (M103) —',
    'docs-match-code pinned by',
    '`packages/companion/test/troubleshooting.unit.test.ts`; `pnpm check:links`',
    're-verifies the links. One decision tree per doctor check; the doctor',
    'links every failure to its section here.',
    '',
    '## Decision trees',
    '',
  ]
  for (const node of TROUBLESHOOT_TREE) {
    lines.push('### ' + node.title[locale])
    lines.push('')
    for (const step of node.steps) {
      lines.push('- ' + step.symptom[locale])
      lines.push('  - run: `' + step.command + '`')
      lines.push('  - expected: ' + step.expected)
    }
    lines.push('')
  }
  lines.push(
    '## Per-OS install and verification',
    '',
    'Registration paths and copy-paste verification commands live in',
    '[docs/companion/install-os.md](install-os.md), generated from the same',
    'M67 registration derivations the installer runs.',
    ''
  )
  return lines.join('\n')
}
