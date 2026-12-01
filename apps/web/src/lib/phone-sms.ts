import { FirebaseAuthentication } from '@capacitor-firebase/authentication'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import i18n from '@/lib/i18n'
import { auth } from '@/lib/firebase'

/**
 * Langue du SMS Firebase = langue de l'app (« 123456 est votre code de validation… »).
 * Firebase n'envoie que le texte de son propre modèle : seule la langue est réglable.
 * Non bloquant : en cas d'échec, le SMS part dans la langue par défaut.
 */
export async function setFirebaseSmsLanguage(): Promise<void> {
  const languageCode = (i18n.resolvedLanguage || i18n.language || 'fr').split('-')[0].toLowerCase()
  try {
    if (Capacitor.isNativePlatform()) await FirebaseAuthentication.setLanguageCode({ languageCode })
    else auth.languageCode = languageCode
  } catch (err) {
    console.warn('[SMS] Langue du SMS Firebase non appliquée :', err)
  }
}

/** Validation automatique Android : jeton Firebase et, si Android a lu le SMS, le code reçu */
export interface AutoVerification {
  idToken: string
  smsCode?: string
}

/**
 * Envoi d'un code SMS Firebase sur mobile (iOS / Android) et lecture des erreurs Firebase.
 *
 * Avec @capacitor-firebase/authentication, `signInWithPhoneNumber()` se termine SANS erreur même
 * quand Firebase refuse l'envoi : le résultat n'arrive que par des événements. Ici on écoute les
 * trois issues AVANT de lancer l'envoi :
 *   - `phoneCodeSent`              → code envoyé : saisie du code ;
 *   - `phoneVerificationCompleted` → Android a validé le numéro tout seul : jeton direct ;
 *   - `phoneVerificationFailed`    → échec (région bloquée, quota, numéro invalide…) : erreur levée,
 *     ce qui déclenche l'envoi de secours de l'écran appelant.
 * Sans aucune réponse après `timeoutMs`, une erreur est levée aussi (plus d'écran bloqué).
 */

export type NativeSmsResult =
  | { kind: 'codeSent'; verificationId: string }
  /** smsCode : code lu dans le SMS par Android (absent en cas de validation instantanée sans SMS) */
  | { kind: 'autoVerified'; idToken: string; smsCode?: string }

export class PhoneSmsError extends Error {
  constructor(message: string, readonly code: 'failed' | 'timeout') {
    super(message)
    this.name = 'PhoneSmsError'
  }
}

/** Délai max avant de considérer l'envoi comme échoué (la vérification de l'app peut ouvrir un reCAPTCHA) */
const NATIVE_SMS_TIMEOUT_MS = 60_000

// ── Validation automatique Android APRÈS l'envoi du code ─────────────────────────────────────
// Android lit souvent le SMS tout seul (SMS Retriever) quelques secondes après `phoneCodeSent` :
// le plugin connecte alors l'utilisateur côté natif (signInWithCredential), ce qui CONSOMME le code,
// puis émet `phoneVerificationCompleted`. Si personne n'écoute, la saisie manuelle du même code
// échoue ensuite (« code invalide ou expiré »). Un écouteur global, posé dès l'envoi, mémorise
// donc le jeton obtenu et le transmet à l'écran de saisie (watchNativeAutoVerification).

/** Demande de code en cours : numéro et heure de la demande (pour écarter une ancienne session) */
let pending: { phone: string; requestedAt: number } | null = null
/** Jeton issu de la validation automatique de la demande en cours */
let autoVerified: AutoVerification | null = null
const autoSubscribers = new Set<(result: AutoVerification) => void>()
let globalListener: Promise<PluginListenerHandle> | null = null

function ensureAutoVerificationListener() {
  if (globalListener) return
  globalListener = FirebaseAuthentication.addListener('phoneVerificationCompleted', (event) => {
    if (!pending) return
    // Code lu dans le SMS (absent en cas de validation « instantanée » sans SMS)
    const smsCode = event.verificationCode && /^\d{6}$/.test(event.verificationCode) ? event.verificationCode : undefined
    void FirebaseAuthentication.getIdToken()
      .then(({ token }) => {
        if (!token || !pending) return
        const result: AutoVerification = { idToken: token, smsCode }
        autoVerified = result
        autoSubscribers.forEach((notify) => notify(result))
      })
      .catch(() => { /* la saisie manuelle (et son filet de sécurité) reste possible */ })
  })
}

/**
 * Écran de saisie du code (natif) : appelle `onVerified({ idToken, smsCode })` si Android valide le
 * numéro tout seul, y compris si c'est déjà arrivé avant l'ouverture de l'écran. Renvoie la
 * fonction de désinscription (démontage, changement d'étape, renvoi du code).
 * Dans un composant React, utiliser plutôt useNativeAutoVerification (transition visible).
 */
export function watchNativeAutoVerification(onVerified: (result: AutoVerification) => void): () => void {
  autoSubscribers.add(onVerified)
  const already = autoVerified
  if (already) queueMicrotask(() => { if (autoSubscribers.has(onVerified)) onVerified(already) })
  return () => { autoSubscribers.delete(onVerified) }
}

/** Compare deux numéros au format E.164, sans espaces ni séparateurs */
const sameNumber = (a: string, b: string) => a.replace(/[^\d+]/g, '') === b.replace(/[^\d+]/g, '')

/**
 * Confirme le code saisi (natif) et renvoie le jeton Firebase.
 * Filet de sécurité : si la confirmation échoue parce que la validation automatique Android a déjà
 * consommé le code, la vérification est considérée réussie — uniquement si l'utilisateur Firebase
 * natif a le MÊME numéro et s'est connecté APRÈS la demande de code (une ancienne session ne peut
 * pas valider un faux code).
 */
export async function confirmNativeSmsCode(verificationId: string, verificationCode: string, phoneNumber: string): Promise<string> {
  try {
    await FirebaseAuthentication.confirmVerificationCode({ verificationId, verificationCode })
    const { token } = await FirebaseAuthentication.getIdToken()
    if (!token) throw new PhoneSmsError('no id token after confirmation', 'failed')
    return token
  } catch (err) {
    if (autoVerified && pending && sameNumber(pending.phone, phoneNumber)) return autoVerified.idToken
    try {
      const { user } = await FirebaseAuthentication.getCurrentUser()
      const signedInAt = user?.metadata?.lastSignInTime ?? 0
      if (user?.phoneNumber && pending && sameNumber(user.phoneNumber, phoneNumber) && signedInAt >= pending.requestedAt - 5_000) {
        const { token } = await FirebaseAuthentication.getIdToken()
        if (token) return token
      }
    } catch { /* pas d'utilisateur natif : vraie erreur ci-dessous */ }
    throw err
  }
}

/** Clé i18n d'une erreur de CONFIRMATION du code (code faux / expiré / autre) */
export function phoneSmsVerifyErrorKey(err: unknown): string {
  const code = typeof err === 'object' && err && 'code' in err ? String((err as { code: unknown }).code) : ''
  const message = err instanceof Error ? err.message : ''
  const text = `${code} ${message}`.toLowerCase()
  if (/expired|session|code-expired|session-expired/.test(text)) return 'phoneAuth.codeExpired'
  if (/invalid-verification-code|invalid.*(sms|verification) code|code.*invalid/.test(text)) return 'phoneAuth.codeInvalid'
  return 'phoneAuth.codeInvalid'
}

export async function requestNativeSmsCode(phoneNumber: string, timeoutMs = NATIVE_SMS_TIMEOUT_MS): Promise<NativeSmsResult> {
  // Nouvelle demande (premier envoi ou renvoi) : oublie la validation automatique précédente
  ensureAutoVerificationListener()
  pending = { phone: phoneNumber, requestedAt: Date.now() }
  autoVerified = null
  await setFirebaseSmsLanguage()
  const handles: PluginListenerHandle[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  const cleanup = () => {
    if (timer) clearTimeout(timer)
    handles.forEach((h) => { void h.remove() })
  }

  try {
    return await new Promise<NativeSmsResult>((resolve, reject) => {
      let settled = false
      const finish = (fn: () => void) => { if (!settled) { settled = true; fn() } }

      void (async () => {
        try {
          handles.push(await FirebaseAuthentication.addListener('phoneCodeSent', (event) => {
            finish(() => resolve({ kind: 'codeSent', verificationId: event.verificationId }))
          }))
          handles.push(await FirebaseAuthentication.addListener('phoneVerificationFailed', (event) => {
            finish(() => reject(new PhoneSmsError(event.message || 'phoneVerificationFailed', 'failed')))
          }))
          handles.push(await FirebaseAuthentication.addListener('phoneVerificationCompleted', (event) => {
            // Le plugin a déjà connecté l'utilisateur côté natif : on récupère son jeton
            const smsCode = event.verificationCode && /^\d{6}$/.test(event.verificationCode) ? event.verificationCode : undefined
            void FirebaseAuthentication.getIdToken()
              .then((r) => {
                if (r.token) finish(() => resolve({ kind: 'autoVerified', idToken: r.token, smsCode }))
                else finish(() => reject(new PhoneSmsError('autoVerified without token', 'failed')))
              })
              .catch((e: unknown) => finish(() => reject(e)))
          }))
          timer = setTimeout(() => finish(() => reject(new PhoneSmsError('timeout', 'timeout'))), timeoutMs)
          await FirebaseAuthentication.signInWithPhoneNumber({ phoneNumber })
        } catch (e) {
          finish(() => reject(e))
        }
      })()
    })
  } finally {
    cleanup()
  }
}

/**
 * Clé i18n (`phoneAuth.*`) décrivant une erreur d'envoi Firebase (web ou natif), pour un message
 * clair à la place du texte technique de Firebase.
 */
export function phoneSmsErrorKey(err: unknown): string {
  if (err instanceof PhoneSmsError && err.code === 'timeout') return 'phoneAuth.reasonTimeout'
  const code = typeof err === 'object' && err && 'code' in err ? String((err as { code: unknown }).code) : ''
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  const text = `${code} ${message}`.toLowerCase()
  if (/region|operation-not-allowed|operation_not_allowed/.test(text)) return 'phoneAuth.reasonRegion'
  if (/invalid-phone-number|invalid_phone_number|format of the phone number|phone number.*(invalid|incorrect)|too_short|too_long/.test(text)) return 'phoneAuth.reasonInvalidNumber'
  if (/too-many-requests|too_many_attempts|quota|unusual activity|blocked all requests/.test(text)) return 'phoneAuth.reasonTooMany'
  if (/network|timeout|unavailable|offline/.test(text)) return 'phoneAuth.reasonNetwork'
  return 'phoneAuth.reasonGeneric'
}
