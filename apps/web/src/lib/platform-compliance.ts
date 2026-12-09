import { Capacitor } from '@capacitor/core'

/**
 * Conformité App Store (règle 2.5.19 — fonctionnalités cachées).
 *
 * Sur l'app iOS, AUCUNE fonction de retrait d'argent n'existe : ni retrait du portefeuille vers
 * Mobile Money, ni demande de déblocage des fonds d'une cagnotte, ni espace d'administration,
 * ni panneau de diagnostic caché, ni bannière « PRO » pilotée à distance. Les organisateurs
 * retirent leurs revenus depuis leur espace web (letsout.app). Android et Web sont inchangés.
 *
 * Double protection :
 *  1. IOS_STORE_BUILD — fixé À LA COMPILATION par le workflow iOS (VITE_TARGET_PLATFORM=ios) :
 *     les écrans concernés sont retirés du bundle iOS (aucun code présent, donc rien à réactiver).
 *  2. Capacitor.getPlatform() === 'ios' — si un build iOS était produit sans la variable, les
 *     écrans restent inaccessibles. Aucun feature flag distant ne peut lever ces restrictions.
 */
export const IOS_STORE_BUILD: boolean = import.meta.env.VITE_TARGET_PLATFORM === 'ios'

/** App iOS (build App Store ou exécution native iOS) */
export function isIosApp(): boolean {
  return IOS_STORE_BUILD || Capacitor.getPlatform() === 'ios'
}

/** Retrait d'argent (portefeuille, déblocage des fonds) disponible sur cette plateforme */
export function canWithdrawMoney(): boolean {
  return !isIosApp()
}

/** Espace d'administration et outils internes (diagnostic) disponibles sur cette plateforme */
export function canUseInternalTools(): boolean {
  return !isIosApp()
}
