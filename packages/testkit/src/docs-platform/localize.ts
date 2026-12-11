/**
 * docs-platform/localize — the M175 localization pipeline.
 *
 * M175.md scope: "Localization pipeline." The site chrome strings are
 * extracted as msgids; per-locale catalogs translate them, and the
 * completeness gate (run in the unit project) fails when a catalog drifts
 * behind the extracted strings — the same extract/check discipline the
 * extension's lingui catalogs follow (M173), applied to the docs site.
 */

import type { DocsSiteInput } from './site.ts'

/** The fixed UI strings the site layout renders — the extraction source. */
export const SITE_UI_STRINGS: readonly string[] = [
  'Vexel documentation',
  'Home',
  'Protocol',
  'Settings',
  'Storage',
  'Cookbook',
  'Demos',
  'Search',
  'archived documentation',
  'back to current',
  'Generated',
  'API references',
  'Guides',
  'Archived versions',
]

export interface SiteCatalog {
  locale: string
  strings: Record<string, string>
}

/**
 * Extract the msgids a site build renders. The input contributes the
 * site title; everything else is the fixed chrome vocabulary.
 */
export function extractMsgIds(input: DocsSiteInput): Set<string> {
  return new Set<string>([input.siteTitle, ...SITE_UI_STRINGS])
}

/**
 * The shipped catalogs. `en` is the source locale; de/es/fr translate the
 * chrome (recipe and reference content stays English — translating the
 * long-form guides is M194's scope, not M175's).
 */
export function loadSiteCatalogs(): readonly SiteCatalog[] {
  return [
    {
      locale: 'en',
      strings: {
        'Vexel documentation': 'Vexel documentation',
        Home: 'Home',
        Protocol: 'Protocol',
        Settings: 'Settings',
        Storage: 'Storage',
        Cookbook: 'Cookbook',
        Demos: 'Demos',
        Search: 'Search',
        'archived documentation': 'archived documentation',
        'back to current': 'back to current',
        Generated: 'Generated',
        'API references': 'API references',
        Guides: 'Guides',
        'Archived versions': 'Archived versions',
      },
    },
    {
      locale: 'de',
      strings: {
        'Vexel documentation': 'Vexel-Dokumentation',
        Home: 'Start',
        Protocol: 'Protokoll',
        Settings: 'Einstellungen',
        Storage: 'Speicher',
        Cookbook: 'Kochbuch',
        Demos: 'Demos',
        Search: 'Suche',
        'archived documentation': 'archivierte Dokumentation',
        'back to current': 'zur aktuellen Version',
        Generated: 'Generiert',
        'API references': 'API-Referenzen',
        Guides: 'Anleitungen',
        'Archived versions': 'Archivierte Versionen',
      },
    },
    {
      locale: 'es',
      strings: {
        'Vexel documentation': 'Documentación de Vexel',
        Home: 'Inicio',
        Protocol: 'Protocolo',
        Settings: 'Ajustes',
        Storage: 'Almacenamiento',
        Cookbook: 'Recetario',
        Demos: 'Demos',
        Search: 'Buscar',
        'archived documentation': 'documentación archivada',
        'back to current': 'volver a la versión actual',
        Generated: 'Generado',
        'API references': 'Referencias de API',
        Guides: 'Guías',
        'Archived versions': 'Versiones archivadas',
      },
    },
    {
      locale: 'fr',
      strings: {
        'Vexel documentation': 'Documentation Vexel',
        Home: 'Accueil',
        Protocol: 'Protocole',
        Settings: 'Paramètres',
        Storage: 'Stockage',
        Cookbook: 'Recueil',
        Demos: 'Démos',
        Search: 'Rechercher',
        'archived documentation': 'documentation archivée',
        'back to current': 'retour à la version actuelle',
        Generated: 'Généré',
        'API references': 'Références API',
        Guides: 'Guides',
        'Archived versions': 'Versions archivées',
      },
    },
  ]
}

export interface CatalogVerdict {
  locale: string
  /** msgids with no translation — must be [] for a complete catalog. */
  missing: string[]
  /** translated / total, 1 when complete. */
  ratio: number
}

export function catalogCompleteness(
  catalog: SiteCatalog,
  msgIds: ReadonlySet<string>
): CatalogVerdict {
  const missing: string[] = []
  for (const id of msgIds) {
    const value = catalog.strings[id]
    if (value === undefined || value === '') missing.push(id)
  }
  missing.sort()
  const ratio = msgIds.size === 0 ? 1 : (msgIds.size - missing.length) / msgIds.size
  return { locale: catalog.locale, missing, ratio }
}
