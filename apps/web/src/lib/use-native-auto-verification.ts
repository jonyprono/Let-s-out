import { useEffect, useRef } from 'react'
import { Capacitor } from '@capacitor/core'
import { watchNativeAutoVerification, type AutoVerification } from '@/lib/phone-sms'

interface AutoVerificationHandlers {
  /** Une vérification est déjà en cours (saisie manuelle) : on ignore la validation automatique */
  isBusy?: () => boolean
  /**
   * Android a validé le numéro tout seul : l'écran garde le jeton, remplit les cases avec le code
   * lu dans le SMS (s'il est fourni) et attend que l'utilisateur appuie sur « Suivant ».
   */
  onAutoVerified: (result: AutoVerification) => void
}

/**
 * Validation automatique Android pendant l'écran de saisie du code (natif uniquement).
 * Aucun changement d'étape automatique : l'utilisateur voit son code s'inscrire puis confirme
 * lui-même. Écoute retirée quand l'écran est quitté ou que l'étape change.
 */
export function useNativeAutoVerification(active: boolean, handlers: AutoVerificationHandlers): void {
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers

  useEffect(() => {
    if (!active || !Capacitor.isNativePlatform()) return
    // Chaque demande de code (envoi ou renvoi) produit un NOUVEAU résultat : on ignore seulement
    // la répétition du même résultat, pas la validation automatique d'un code renvoyé
    let last: AutoVerification | null = null
    return watchNativeAutoVerification((result) => {
      if (result === last || handlersRef.current.isBusy?.()) return
      last = result
      handlersRef.current.onAutoVerified(result)
    })
  }, [active])
}
