/**
 * FeexPay — PRÉPARATION de la migration depuis FedaPay. Ce module n'est branché sur AUCUNE route :
 * FedaPay reste le seul prestataire actif tant que les points ci-dessous ne sont pas confirmés
 * dans la documentation officielle (https://docs.feexpay.me, rendue côté navigateur) ou par FeexPay.
 *
 * Variables d'environnement (jamais de clé en dur) :
 *   FEEXPAY_API_KEY         clé API (en-tête Authorization: Bearer …) — clés test et production distinctes
 *   FEEXPAY_SHOP_ID         identifiant de boutique (champ `shop` des requêtes)
 *   FEEXPAY_WEBHOOK_SECRET  secret de vérification des webhooks (mécanisme de signature À CONFIRMER)
 *   FEEXPAY_API_BASE_URL    facultatif — base de l'API (défaut : https://api-v2.feexpay.me/api)
 *
 * Seul élément publié (exemple de la page d'accueil feexpay.me, non vérifié sur la doc d'API) :
 *   POST {base}/transactions/requesttopay/integration
 *   Body : { shop, amount, phoneNumber, description } → { reference, status: 'PENDING' }
 *
 * À CONFIRMER avant toute activation en production :
 *   1. Base URL test vs production (URL distincte ou clé seule ?)
 *   2. Endpoints de collecte par opérateur / pays (MTN, Moov, Celtiis Bénin…) et champs requis
 *      (nom, e-mail, données personnalisées pour rattacher la commande, URL de retour)
 *   3. Endpoint de statut d'une transaction et valeurs de statut (succès / échec / en attente)
 *   4. Webhooks : configuration, contenu, en-tête de signature et algorithme (HMAC ?) — sans quoi
 *      aucun webhook ne doit confirmer un paiement (vérification serveur → serveur du statut à la place)
 *   5. Paiement par carte : checkout hébergé / SDK JS (URL du script, options)
 *   6. Payouts (retraits Mobile Money) : endpoints, champs, statuts, délais
 *   7. Montant minimum, devise (XOF), frais — pour recalibrer la commission Let's Out
 */

export class FeexpayNotConfirmedError extends Error {
  constructor(feature: string) {
    super(`[FeexPay] ${feature} : à confirmer dans la documentation officielle avant activation.`)
    this.name = 'FeexpayNotConfirmedError'
  }
}

export interface FeexpayConfig {
  apiKey: string
  shopId: string
  webhookSecret: string | null
  baseUrl: string
}

/** Configuration FeexPay depuis l'environnement, ou null si incomplète (FeexPay alors inutilisable). */
export function feexpayConfig(env: NodeJS.ProcessEnv = process.env): FeexpayConfig | null {
  const apiKey = env.FEEXPAY_API_KEY?.trim()
  const shopId = env.FEEXPAY_SHOP_ID?.trim()
  if (!apiKey || !shopId) return null
  return {
    apiKey,
    shopId,
    webhookSecret: env.FEEXPAY_WEBHOOK_SECRET?.trim() || null,
    baseUrl: (env.FEEXPAY_API_BASE_URL?.trim() || 'https://api-v2.feexpay.me/api').replace(/\/+$/, ''),
  }
}

export interface FeexpayRequestToPay {
  amount: number
  /** Numéro international sans « + » (ex. 2290197000000) */
  phoneNumber: string
  description: string
}

/**
 * Demande de paiement Mobile Money (format de l'exemple public — À VALIDER sur la doc d'API).
 * Non utilisé par l'application tant que la migration n'est pas validée.
 */
export async function feexpayRequestToPay(input: FeexpayRequestToPay): Promise<{ reference: string; status: string }> {
  const cfg = feexpayConfig()
  if (!cfg) throw new Error('[FeexPay] FEEXPAY_API_KEY et FEEXPAY_SHOP_ID requis')
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new Error('[FeexPay] montant invalide')
  const res = await fetch(`${cfg.baseUrl}/transactions/requesttopay/integration`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ shop: cfg.shopId, amount: input.amount, phoneNumber: input.phoneNumber, description: input.description }),
    signal: AbortSignal.timeout(30_000),
  })
  const data = (await res.json().catch(() => null)) as { reference?: unknown; status?: unknown } | null
  if (!res.ok || !data || typeof data.reference !== 'string') {
    throw new Error(`[FeexPay] demande de paiement refusée (HTTP ${res.status})`)
  }
  return { reference: data.reference, status: typeof data.status === 'string' ? data.status : 'PENDING' }
}

/** Statut d'une transaction — endpoint non documenté publiquement. */
export async function feexpayTransactionStatus(_reference: string): Promise<never> {
  throw new FeexpayNotConfirmedError('Statut de transaction')
}

/** Vérification de signature des webhooks — mécanisme non documenté publiquement : tout webhook est refusé. */
export function verifyFeexpayWebhook(_rawBody: string, _headers: Record<string, unknown>): { ok: false; reason: string } {
  return { ok: false, reason: 'Vérification de signature FeexPay non confirmée' }
}

/** Retrait Mobile Money (payout) — endpoints non documentés publiquement. */
export async function feexpayPayout(): Promise<never> {
  throw new FeexpayNotConfirmedError('Payouts Mobile Money')
}
