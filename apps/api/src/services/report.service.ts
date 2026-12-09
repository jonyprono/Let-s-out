import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { createAndSendNotificationMany } from '../modules/notifications/notifications.routes'

/** Motifs acceptés (enum ReportReason) */
export const reportReasonSchema = z.enum([
  'SPAM', 'INAPPROPRIATE', 'FAKE', 'HARASSMENT', 'SCAM', 'HATE_SPEECH', 'OTHER', 'ILLEGAL', 'PORNOGRAPHIC', 'IDENTITY_THEFT',
])

/** Écran d'origine du signalement */
export const reportSourceSchema = z.enum(['PROFILE', 'CHAT', 'GROUP', 'RADAR', 'EVENT'])
export type ReportSource = z.infer<typeof reportSourceSchema>

export const reportBodySchema = z.object({
  reason: reportReasonSchema,
  description: z.string().trim().max(500).optional(),
  source: reportSourceSchema.optional(),
})

/** Fenêtre et paliers d'alerte : l'admin est prévenu quand une cible atteint 3, 5 puis 10 signaleurs distincts */
const ALERT_WINDOW_DAYS = 30
const ALERT_THRESHOLDS = [3, 5, 10]

type ReportTarget = { reportedId: string; eventId?: undefined } | { eventId: string; reportedId?: undefined }

/**
 * Enregistre un signalement (un seul signalement EN ATTENTE par signaleur et par cible : les
 * répétitions ne gonflent pas le compteur) puis alerte les admins lorsque la cible franchit un palier
 * de signaleurs distincts sur les 30 derniers jours (abus répétés).
 */
export async function submitReport(
  app: FastifyInstance,
  input: { reporterId: string; target: ReportTarget; reason: z.infer<typeof reportReasonSchema>; description?: string; source?: ReportSource },
): Promise<{ created: boolean; distinctReporters: number }> {
  const targetWhere = input.target.reportedId ? { reportedId: input.target.reportedId } : { eventId: input.target.eventId }

  const existing = await app.prisma.report.findFirst({
    where: { reporterId: input.reporterId, status: 'PENDING', ...targetWhere },
    select: { id: true },
  })
  if (existing) return { created: false, distinctReporters: 0 }

  await app.prisma.report.create({
    data: {
      reporterId: input.reporterId,
      ...targetWhere,
      reason: input.reason,
      description: input.description || null,
      source: input.source ?? null,
    },
  })

  const since = new Date(Date.now() - ALERT_WINDOW_DAYS * 24 * 3600_000)
  const reporters = await app.prisma.report.groupBy({
    by: ['reporterId'],
    where: { ...targetWhere, createdAt: { gte: since }, status: { in: ['PENDING', 'REVIEWED'] } },
  })
  const distinctReporters = reporters.length

  if (ALERT_THRESHOLDS.includes(distinctReporters)) {
    try {
      const admins = await app.prisma.user.findMany({ where: { role: 'ADMIN', deletedAt: null }, select: { id: true } })
      let label = ''
      if (input.target.reportedId) {
        const profile = await app.prisma.profile.findUnique({ where: { userId: input.target.reportedId }, select: { displayName: true, username: true } })
        label = `l'utilisateur ${profile?.displayName || profile?.username || input.target.reportedId}`
      } else if (input.target.eventId) {
        const event = await app.prisma.event.findUnique({ where: { id: input.target.eventId }, select: { title: true } })
        label = `l'événement « ${event?.title ?? input.target.eventId} »`
      }
      await createAndSendNotificationMany(app, admins.map((a) => ({
        userId: a.id,
        type: 'SYSTEM',
        title: '🚨 Signalements répétés',
        body: `${label} a été signalé par ${distinctReporters} personnes différentes ces ${ALERT_WINDOW_DAYS} derniers jours${input.source === 'RADAR' ? ' (dont OUT RADAR)' : ''}. À examiner.`,
        data: {
          kind: 'REPORT_THRESHOLD',
          screen: 'admin-reports',
          distinctReporters: String(distinctReporters),
          ...(input.target.reportedId ? { reportedUserId: input.target.reportedId } : {}),
          ...(input.target.eventId ? { eventId: input.target.eventId } : {}),
        },
      })))
    } catch (err) {
      app.log.warn({ err }, '[reports] alerte admin non envoyée')
    }
  }

  return { created: true, distinctReporters }
}
