import { Capacitor } from '@capacitor/core'
import { PushNotifications } from '@capacitor/push-notifications'
import { LocalNotifications } from '@capacitor/local-notifications'
import { clearOneSignalNotifications } from './onesignal'

/**
 * Vide le tiroir de notifications du téléphone (push FCM, notifications locales « Répondre »
 * et notifications OneSignal). Appelé quand l'utilisateur consulte ses messages : ouverture
 * d'une discussion ou tap sur une notification. No-op sur le web.
 */
export function clearDeliveredNotifications(): void {
  try {
    if (!Capacitor.isNativePlatform()) return
  } catch {
    return
  }
  PushNotifications.removeAllDeliveredNotifications().catch(() => {})
  LocalNotifications.removeAllDeliveredNotifications().catch(() => {})
  clearOneSignalNotifications()
}
