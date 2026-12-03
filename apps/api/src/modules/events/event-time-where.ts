import type { Prisma, PrismaClient } from '@prisma/client'
import { eventDayStart } from '../../config/event-time'

/**
 * Filtres Prisma fondés sur la fin EFFECTIVE d'un événement (cf. effectiveEventEnd) :
 * sans heure de fin (fin ≤ début), un événement reste « En cours » jusqu'à minuit (fuseau des
 * événements) le jour de son début ; avec une heure de fin, jusqu'à celle-ci.
 * La clôture par l'organisateur passe par le statut (COMPLETED), filtré à part.
 */
export function eventTimeWhere(prisma: PrismaClient, now: Date = new Date()) {
  const startField = prisma.event.fields.startAt
  const noExplicitEnd: Prisma.EventWhereInput = { endAt: { lte: startField } }
  const explicitEnd: Prisma.EventWhereInput = { endAt: { gt: startField } }
  const todayStart = eventDayStart(now)

  /** Pas encore terminé (à venir ou en cours) */
  const notEnded: Prisma.EventWhereInput = {
    OR: [
      { endAt: { gte: now } },
      { AND: [noExplicitEnd, { startAt: { gte: todayStart } }] },
    ],
  }

  /** En cours : commencé et pas encore terminé */
  const live: Prisma.EventWhereInput = { AND: [{ startAt: { lte: now } }, notEnded] }

  /** Terminé depuis `since` au plus (fin effective dans [since, now[) */
  const endedSince = (since: Date): Prisma.EventWhereInput => ({
    OR: [
      { AND: [explicitEnd, { endAt: { gte: since, lt: now } }] },
      { AND: [noExplicitEnd, { startAt: { gte: eventDayStart(since), lt: todayStart } }] },
    ],
  })

  /** Pas terminé avant `since` (fin effective ≥ since) */
  const notEndedBefore = (since: Date): Prisma.EventWhereInput => ({
    OR: [
      { endAt: { gte: since } },
      { AND: [noExplicitEnd, { startAt: { gte: eventDayStart(since) } }] },
    ],
  })

  /** Terminé (fin effective dépassée) */
  const ended: Prisma.EventWhereInput = {
    OR: [
      { AND: [explicitEnd, { endAt: { lt: now } }] },
      { AND: [noExplicitEnd, { startAt: { lt: todayStart } }] },
    ],
  }

  return { notEnded, live, endedSince, notEndedBefore, ended }
}
