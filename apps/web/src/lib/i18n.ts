import i18n, { type BackendModule, type ResourceKey } from 'i18next';
import { initReactI18next } from 'react-i18next';

/**
 * i18n.ts — Lightweight configuration for react-i18next.
 *
 * Locale files live in apps/web/src/locales/*.json.
 * The French file (fr.json) is the single source of truth — NEVER edit it manually.
 * All other languages are generated automatically via:
 *   node scripts/translate.mjs --lang en
 *
 * To add a new language:
 *   1. Run: node scripts/translate.mjs --lang es
 *   2. Add its loader to LOCALE_LOADERS below
 *   3. Add it to AVAILABLE_LANGUAGES in PreferencesModal.tsx
 *
 * Poids au démarrage : seul le français (langue par défaut et de secours) est intégré au bundle.
 * Les autres langues sont des fichiers séparés, téléchargés uniquement si l'utilisateur les utilise ;
 * i18next les charge avant de changer de langue (changeLanguage attend la fin du chargement).
 */
import fr from '../locales/fr.json';

const LOCALE_LOADERS: Record<string, () => Promise<{ default: ResourceKey }>> = {
  en: () => import('../locales/en.json'),
  es: () => import('../locales/es.json'),
  // pt: () => import('../locales/pt.json'),
};

/** Chargeur i18next des langues non intégrées (fichiers JSON séparés). */
const lazyLocales: BackendModule = {
  type: 'backend',
  init() { /* rien à configurer */ },
  read(language, _namespace, callback) {
    const load = LOCALE_LOADERS[language];
    if (!load) { callback(null, {}); return; } // français (intégré) ou langue inconnue → secours fr
    load().then((m) => callback(null, m.default)).catch((e) => callback(e, null));
  },
};

const SUPPORTED = ['fr', ...Object.keys(LOCALE_LOADERS)];

/**
 * Langue initiale : celle choisie dans l'app (préférences enregistrées), sinon le français.
 * Même règle que le reste de l'app (settings.store : 'fr' par défaut, appliqué par AppBootstrap) :
 * aucun fichier de langue n'est téléchargé pour rien avant de revenir au français.
 */
const getInitialLanguage = (): string => {
  try {
    const saved = JSON.parse(localStorage.getItem('letsout-settings') || '{}')?.state?.language;
    if (typeof saved === 'string' && SUPPORTED.includes(saved)) return saved;
  } catch { /* stockage indisponible */ }
  return 'fr';
};

/** Résolu quand la langue initiale est prête (immédiat en français, après téléchargement sinon). */
export const i18nReady = i18n
  .use(lazyLocales)
  .use(initReactI18next)
  .init({
    resources: {
      fr: { translation: fr },
    },
    // fr est intégré, les autres langues passent par le chargeur ci-dessus
    partialBundledLanguages: true,
    lng: getInitialLanguage(),
    fallbackLng: 'fr',
    interpolation: {
      escapeValue: false,
    },
  });

export default i18n;
