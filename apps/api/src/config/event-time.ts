/**
 * Repères horaires des événements (source unique côté API).
 *
 * Les dates sont stockées en UTC ; le « jour J » d'un événement s'apprécie dans le fuseau local
 * des événements (surcharge possible : EVENT_TIMEZONE).
 */
export const EVENT_TIMEZONE = process.env.EVENT_TIMEZONE || 'Africa/Porto-Novo'

/**
 * Événement sans heure de fin réelle (fin = début, cas d'un formulaire sans date de fin) :
 * le contrôle des billets reste ouvert ce nombre d'heures après le début.
 */
export const CHECKIN_OPEN_HOURS_WITHOUT_END = 12

/** Rappel J-3 : envoyé quand le début est à moins de 72 h… */
export const REMINDER_J3_HOURS = 72
/** …mais encore à plus de 48 h (sinon trop tard pour un « J-3 » : marqué envoyé sans notification) */
export const REMINDER_J3_MIN_LEAD_HOURS = 48

/** Rappel de la veille : seulement si l'événement a lieu DEMAIN (jour calendaire) et commence dans 30 h au plus */
export const REMINDER_J1_MAX_LEAD_HOURS = 30
/**
 * Plage horaire locale (fuseau des événements) des rappels veille / jour J : pas de push la nuit.
 * Envoi possible de 7 h 00 à 21 h 59.
 */
export const REMINDER_SEND_FROM_HOUR = 7
export const REMINDER_SEND_UNTIL_HOUR = 22

/** Jour calendaire (AAAA-MM-JJ) d'un instant dans le fuseau des événements */
export function eventDayKey(d: Date, timeZone: string = EVENT_TIMEZONE): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
  } catch {
    return d.toISOString().slice(0, 10)
  }
}

/** Jour calendaire suivant une clé AAAA-MM-JJ */
export function nextDayKey(dayKey: string): string {
  const d = new Date(`${dayKey}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

/** Heure locale (0-23) d'un instant dans le fuseau des événements */
export function eventLocalHour(d: Date, timeZone: string = EVENT_TIMEZONE): number {
  try {
    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(d))
    return Number.isFinite(h) ? h : d.getUTCHours()
  } catch {
    return d.getUTCHours()
  }
}

/**
 * Rappel « jour » à envoyer maintenant pour un événement à venir :
 *  - 'TODAY' : l'événement a lieu aujourd'hui (jour calendaire local) → « C'est aujourd'hui ! »
 *  - 'J1'    : l'événement a lieu demain et commence dans REMINDER_J1_MAX_LEAD_HOURS au plus → veille
 *  - null    : rien pour l'instant (trop tôt, de nuit, déjà commencé ou déjà envoyé)
 * Un événement du jour même ne reçoit JAMAIS le rappel de la veille.
 */
export function dayReminderFor(
  startAt: Date,
  now: Date,
  sent: { j1: boolean; today: boolean },
  timeZone: string = EVENT_TIMEZONE,
): 'TODAY' | 'J1' | null {
  if (startAt.getTime() <= now.getTime()) return null
  const hour = eventLocalHour(now, timeZone)
  if (hour < REMINDER_SEND_FROM_HOUR || hour >= REMINDER_SEND_UNTIL_HOUR) return null
  const today = eventDayKey(now, timeZone)
  const eventDay = eventDayKey(startAt, timeZone)
  if (eventDay === today) return sent.today ? null : 'TODAY'
  const hoursLeft = (startAt.getTime() - now.getTime()) / 3600_000
  if (eventDay === nextDayKey(today) && hoursLeft <= REMINDER_J1_MAX_LEAD_HOURS) return sent.j1 ? null : 'J1'
  return null
}

/** Fin effective d'un événement pour le contrôle d'entrée */
export function checkInClosesAt(startAt: Date, endAt: Date): Date {
  return endAt.getTime() > startAt.getTime()
    ? endAt
    : new Date(startAt.getTime() + CHECKIN_OPEN_HOURS_WITHOUT_END * 3600_000)
}

/**
 * Fenêtre de contrôle des billets : du jour J à 00h00 (fuseau des événements) jusqu'à la fin de
 * l'événement.
 */
export function checkInWindow(startAt: Date, endAt: Date, now: Date = new Date()): 'OPEN' | 'TOO_EARLY' | 'ENDED' {
  if (eventDayKey(now) < eventDayKey(startAt)) return 'TOO_EARLY'
  if (now.getTime() > checkInClosesAt(startAt, endAt).getTime()) return 'ENDED'
  return 'OPEN'
}

/** Décalage (ms) du fuseau par rapport à UTC à un instant donné */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms))
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(ms / 1000) * 1000
}

/** Instant du minuit local (fuseau des événements) qui ouvre le jour calendaire AAAA-MM-JJ */
export function eventDayStartFromKey(dayKey: string, timeZone: string = EVENT_TIMEZONE): Date {
  const guess = Date.parse(`${dayKey}T00:00:00Z`)
  try {
    const first = guess - zoneOffsetMs(guess, timeZone)
    return new Date(guess - zoneOffsetMs(first, timeZone))
  } catch {
    return new Date(guess)
  }
}

/** Début (minuit local) du jour calendaire contenant `d` */
export function eventDayStart(d: Date, timeZone: string = EVENT_TIMEZONE): Date {
  return eventDayStartFromKey(eventDayKey(d, timeZone), timeZone)
}

/**
 * Fin effective d'un événement (affichage « En cours » / « Terminé » et listes) :
 *  - heure de fin explicite (fin > début) → cette heure ;
 *  - sans heure de fin (fin ≤ début) → fin de la journée calendaire du début (minuit suivant,
 *    fuseau des événements). Le statut COMPLETED (clôture par l'organisateur) prime.
 * Même règle côté app : apps/web/src/lib/event-status.ts.
 */
export function effectiveEventEnd(startAt: Date, endAt: Date, timeZone: string = EVENT_TIMEZONE): Date {
  if (endAt.getTime() > startAt.getTime()) return endAt
  return eventDayStartFromKey(nextDayKey(eventDayKey(startAt, timeZone)), timeZone)
}

/** En cours : commencé et pas encore terminé (fin effective) */
export function isEventLive(startAt: Date, endAt: Date, now: Date = new Date()): boolean {
  return startAt.getTime() <= now.getTime() && now.getTime() < effectiveEventEnd(startAt, endAt).getTime()
}
