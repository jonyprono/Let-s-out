/**
 * Statut temporel d'un événement (source unique côté app, même règle que l'API :
 * apps/api/src/config/event-time.ts → effectiveEventEnd).
 *
 * Fin effective :
 *  - heure de fin explicite (fin > début) → cette heure ;
 *  - sans heure de fin (fin absente ou ≤ début) → fin de la journée calendaire du début,
 *    dans le fuseau des événements (minuit suivant, heure de Porto-Novo) ;
 *  - clôture par l'organisateur (statut COMPLETED) → terminé immédiatement.
 */
export type EventTimeStatus = 'upcoming' | 'live' | 'ended'

type EventTimeFields = {
  startAt?: string | Date | null
  endAt?: string | Date | null
  status?: string | null
}

/** Fuseau des événements (identique à EVENT_TIMEZONE côté API) */
export const EVENT_TIMEZONE = 'Africa/Porto-Novo'

const formatters = new Map<string, Intl.DateTimeFormat>()

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    formatters.set(timeZone, f)
  }
  return f
}

/** Date et heure locales (fuseau donné) d'un instant, en champs numériques */
function zonedParts(ms: number, timeZone: string) {
  const parts = partsFormatter(timeZone).formatToParts(new Date(ms))
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') }
}

/** Décalage (ms) du fuseau par rapport à UTC à un instant donné */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const p = zonedParts(ms, timeZone)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

/** Instant du minuit local suivant le jour calendaire (fuseau des événements) contenant `ms` */
export function nextEventDayStart(ms: number, timeZone: string = EVENT_TIMEZONE): number {
  try {
    const p = zonedParts(ms, timeZone)
    const guess = Date.UTC(p.year, p.month - 1, p.day + 1)
    const first = guess - zoneOffsetMs(guess, timeZone)
    return guess - zoneOffsetMs(first, timeZone)
  } catch {
    const d = new Date(ms)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
  }
}

const toMs = (v: string | Date | null | undefined): number => (v ? new Date(v).getTime() : NaN)

/** Fin effective (voir en-tête) ; null si l'événement n'a aucune date exploitable */
export function eventEffectiveEnd(event: EventTimeFields): Date | null {
  const start = toMs(event.startAt)
  const end = toMs(event.endAt)
  if (Number.isNaN(start)) return Number.isNaN(end) ? null : new Date(end)
  if (!Number.isNaN(end) && end > start) return new Date(end)
  return new Date(nextEventDayStart(start))
}

export function eventTimeStatus(event: EventTimeFields, now: Date = new Date()): EventTimeStatus {
  const start = toMs(event.startAt)
  if (event.status === 'COMPLETED') return 'ended'
  if (Number.isNaN(start) || start > now.getTime()) return 'upcoming'
  const end = eventEffectiveEnd(event)
  return end && now.getTime() < end.getTime() ? 'live' : 'ended'
}

export function isEventLive(event: EventTimeFields, now: Date = new Date()): boolean {
  return eventTimeStatus(event, now) === 'live'
}

export function isEventEnded(event: EventTimeFields, now: Date = new Date()): boolean {
  return eventTimeStatus(event, now) === 'ended'
}
