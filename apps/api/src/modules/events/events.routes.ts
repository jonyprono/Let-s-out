import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { randomBytes } from 'crypto'
import { findEventByShareCode } from '../../services/event-share-code.service'
import { createAndSendNotification, createAndSendNotificationMany, notifyAccessTicketIssued } from '../notifications/notifications.routes'
import { uploadBufferToCloudinary } from '../../services/cloudinary.service'
import { EmailService } from '../../services/email.service'
import { eventGenderDenial } from '../../services/signup-policy.service'
import { isKycVerified } from '../../services/kyc.service'
import { isOwnMedicalProofRef, PUBLIC_PARTNER_ORG_SELECT } from '../charities/charities.routes'
import { canCheckIn, checkInTicket, ensureTicketToken, parseTicketPayload, ticketQrPayload, ticketQrPng } from '../../services/ticket.service'
import { eventTimeWhere } from './event-time-where'
import { reportBodySchema, submitReport } from '../../services/report.service'
import { writeAuditLog } from '../../services/audit.service'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'

/**
 * Champs d'un utilisateur visibles PUBLIQUEMENT (réactions, commentaires, médias d'événement).
 * SÉCURITÉ : ne jamais renvoyer l'enregistrement complet (include: { user: true } / profile: true) —
 * il contient e-mail, téléphone, hash du mot de passe et du PIN Wallet, pièces KYC, position GPS.
 */
const PUBLIC_USER_SELECT = {
  id: true,
  profile: { select: { username: true, displayName: true, avatarUrl: true } },
} as const

const CreateEventSchema = z.object({
  title: z.string().min(3).max(100),
  description: z.string().min(3).max(5000),
  category: z.enum(['SPORT','CULTURE','FOOD','NIGHTLIFE','TRAVEL','GAMING','WELLNESS','ART','MUSIC','OTHER','SOCIAL','TECH','SCIENCE','LIFESTYLE','TOURISM','GAMES','CONCERTS','COMEDY','CHARITY']).nullable().optional().transform(v => v || 'OTHER'),
  maxAttendees: z.number().int().positive().optional(),
  price: z.number().min(0).default(0),
  currency: z.string().length(3).default('XOF'),
  isPrivate: z.boolean().default(false),
  requiresApproval: z.boolean().default(false),
  showInFeed: z.boolean().default(false),
  showParticipants: z.boolean().default(true),
  allowGuestShare: z.boolean().default(false),
  address: z.string().optional(),
  city: z.string().optional(),
  country: z.string().optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  startAt: z.string().datetime(),
  endAt: z.string().datetime(),
  tags: z.array(z.string()).default([]),
  coverUrl: z.string().optional(),
  mediaUrls: z.array(z.string()).optional(),
  coHostIds: z.array(z.string()).optional(),
  poolTarget: z.number().optional(),
  poolDescription: z.string().optional(),
  registrationDeadline: z.string().datetime().optional(),
  poolMode: z.enum(['libre', 'minimum', 'fixe']).optional(),
  poolMinAmount: z.number().optional(),
  status: z.enum(['DRAFT', 'PUBLISHED']).default('PUBLISHED'),
  // Cagnotte solidaire (catégorie CHARITY) : ONG partenaire agréée + justificatif médical facultatif
  charityOrgId: z.string().min(1).optional(),
  medicalProofUrl: z.string().min(1).optional(),
})

/**
 * Cagnotte active pour laquelle des candidats validateurs ont un sens : objectif défini, cagnotte ni
 * versée ni clôturée, vote des validateurs pas encore clos. (Même règle côté app : ManageEvent.)
 */
export function hasActivePoolForCandidates(e: { poolTarget: number | null; poolReleased: boolean; poolClosedAt: Date | null; validatorVoteStatus: string | null }): boolean {
  return (e.poolTarget ?? 0) > 0 && !e.poolReleased && !e.poolClosedAt && e.validatorVoteStatus !== 'CLOSED'
}

// Whitelist for PATCH /:id — Zod strips any key not listed here by default,
// so sensitive fields (poolCollected, poolWithdrawn, validatorIds, joinCode,
// creatorId, id, createdAt, validatorVoteStatus, …) can never be mass-assigned
// by the organizer through this endpoint.
const UpdateEventSchema = z.object({
  title: z.string().min(3).max(100).optional(),
  description: z.string().min(3).max(5000).optional(),
  category: z.enum(['SPORT','CULTURE','FOOD','NIGHTLIFE','TRAVEL','GAMING','WELLNESS','ART','MUSIC','OTHER','SOCIAL','TECH','SCIENCE','LIFESTYLE','TOURISM','GAMES','CONCERTS','COMEDY','CHARITY']).nullable().optional(),
  maxAttendees: z.number().int().positive().nullable().optional(),
  price: z.number().min(0).optional(),
  currency: z.string().length(3).optional(),
  isPrivate: z.boolean().optional(),
  requiresApproval: z.boolean().optional(),
  showInFeed: z.boolean().optional(),
  showParticipants: z.boolean().optional(),
  allowGuestShare: z.boolean().optional(),
  genderRestriction: z.enum(['ANY', 'MALE', 'FEMALE']).optional(),
  address: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  startAt: z.string().datetime().optional(),
  endAt: z.string().datetime().optional(),
  tags: z.array(z.string()).optional(),
  coverUrl: z.string().nullable().optional(),
  mediaUrls: z.array(z.string()).optional(),
  coHostIds: z.array(z.string()).optional(),
  poolTarget: z.number().nullable().optional(),
  poolDescription: z.string().nullable().optional(),
  registrationDeadline: z.string().datetime().nullable().optional(),
  poolMode: z.enum(['libre', 'minimum', 'fixe']).nullable().optional(),
  poolMinAmount: z.number().nullable().optional(),
  status: z.enum(['DRAFT', 'PUBLISHED']).optional(),
})

export default async function eventsRoutes(app: FastifyInstance) {

  // Helper: get all user IDs that are blocked (in either direction) for a given user
  async function getBlockedIds(userId: string): Promise<string[]> {
    const blocks = await app.prisma.friendship.findMany({
      where: {
        status: 'BLOCKED',
        OR: [
          { initiatorId: userId },
          { receiverId: userId },
        ],
      },
      select: { initiatorId: true, receiverId: true },
    })
    const ids = new Set<string>()
    for (const b of blocks) {
      if (b.initiatorId !== userId) ids.add(b.initiatorId)
      if (b.receiverId !== userId) ids.add(b.receiverId)
    }
    return Array.from(ids)
  }

  // Helper: notify friends and followers when a public event is created or published
  async function notifyFriendsAndFollowersNewEvent(
    creatorId: string,
    event: { id: string; title: string; isPrivate?: boolean }
  ) {
    if (event.isPrivate) return

    try {
      const creatorProfile = await app.prisma.profile.findUnique({
        where: { userId: creatorId },
        select: { displayName: true },
      })
      const creatorName = creatorProfile?.displayName || 'Un ami'

      const [friendships, follows] = await Promise.all([
        app.prisma.friendship.findMany({
          where: {
            status: 'ACCEPTED',
            OR: [{ initiatorId: creatorId }, { receiverId: creatorId }],
          },
          select: { initiatorId: true, receiverId: true },
        }),
        app.prisma.follow.findMany({
          where: { followingId: creatorId },
          select: { followerId: true },
        }),
      ])

      const friendIds = friendships.map(f => f.initiatorId === creatorId ? f.receiverId : f.initiatorId)
      const followerIds = follows.map(f => f.followerId)
      const recipientIds = Array.from(new Set([...friendIds, ...followerIds])).filter(id => id !== creatorId)

      if (recipientIds.length === 0) return

      const notifications = recipientIds.map(uid => ({
        userId: uid,
        type: 'EVENT_INVITE',
        title: `🎉 ${creatorName} a créé un nouvel événement !`,
        body: `"${event.title}" vient d'être publié. Rejoins la sortie !`,
        data: { eventId: event.id, screen: 'event-details' },
      }))

      const BATCH = 50
      for (let i = 0; i < notifications.length; i += BATCH) {
        await createAndSendNotificationMany(app, notifications.slice(i, i + BATCH))
      }
      app.log.info(`[notifyFriendsAndFollowersNewEvent] Notified ${recipientIds.length} friends & followers for event ${event.id}`)
    } catch (err) {
      app.log.warn(`[notifyFriendsAndFollowersNewEvent] Error: ${err}`)
    }
  }

  // ── Public routes ────────────────────────────────────────────────────────
  // Get recommended events based on user interests
  app.get('/recommended', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    
    const userProfile = await app.prisma.profile.findUnique({
      where: { userId: sub },
      select: { interests: true },
    })

    const interests = userProfile?.interests || []

    const validEnums = ['SPORT','CULTURE','FOOD','NIGHTLIFE','TRAVEL','GAMING','WELLNESS','ART','MUSIC','OTHER','SOCIAL','TECH','SCIENCE','LIFESTYLE','TOURISM','GAMES','CONCERTS','COMEDY','CHARITY'];
    const mappedCategories = interests.map((i: string) => {
      const upper = i.toUpperCase();
      if (upper === 'MUSIQUE') return 'MUSIC';
      if (upper === 'GASTRONOMIE') return 'FOOD';
      if (upper === 'VIE NOCTURNE') return 'NIGHTLIFE';
      if (upper === 'VOYAGE') return 'TRAVEL';
      if (upper === 'JEUX') return 'GAMING';
      if (upper === 'BIEN-ÊTRE' || upper === 'BIEN ETRE') return 'WELLNESS';
      if (upper === 'NETWORKING') return 'SOCIAL';
      if (upper === 'TECHNOLOGIE') return 'TECH';
      if (upper === 'AUTRE') return 'OTHER';
      return upper;
    }).filter(c => validEnums.includes(c)) as import('@prisma/client').EventCategory[];

    const blockedIds = await getBlockedIds(sub)

    const events = await app.prisma.event.findMany({
      where: {
        status: 'PUBLISHED',
        isPrivate: false,
        startAt: { gte: new Date() }, // Only upcoming events
        ...(mappedCategories.length > 0 && { category: { in: mappedCategories } }),
        ...(blockedIds.length > 0 && { creatorId: { notIn: blockedIds } }),
      },
      include: {
        creator: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
        bookings: {
          where: { status: 'CONFIRMED' },
          take: 3,
          select: { user: { select: { profile: { select: { avatarUrl: true } } } } },
        },
        _count: { select: { bookings: true, comments: true } },
        payoutRequests: true,
      },
      orderBy: { startAt: 'asc' },
      take: 10,
    })

    return reply.send({ data: events, total: events.length })
  })

  // Get pending evaluations (past events attended by user, not yet reviewed)
  app.get('/pending-evaluations', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }

    // Find confirmed bookings for past events
    const bookings = await app.prisma.booking.findMany({
      where: {
        userId: sub,
        status: 'CONFIRMED',
        // Terminé selon la fin effective (sans heure de fin : à minuit le jour même)
        event: eventTimeWhere(app.prisma).ended,
      },
      include: {
        event: {
          include: {
            creator: {
              select: {
                id: true,
                profile: { select: { displayName: true, avatarUrl: true, username: true } }
              }
            }
          }
        }
      },
      orderBy: { event: { endAt: 'desc' } }
    })

    // Filter out events the user has already reviewed
    const eventIds = bookings.map(b => b.eventId);
    const existingReviews = await app.prisma.review.findMany({
      where: {
        userId: sub,
        eventId: { in: eventIds }
      },
      select: { eventId: true }
    });
    
    const reviewedEventIds = new Set(existingReviews.map(r => r.eventId));
    
    const pendingEvents = bookings
      .filter(b => !reviewedEventIds.has(b.eventId))
      .map(b => b.event);

    return reply.send({ data: pendingEvents, total: pendingEvents.length })
  })

  // Get current user events (created and joined)
  app.get('/me', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }

    const createdEvents = await app.prisma.event.findMany({
      where: {
        OR: [
          { creatorId: sub },
          { coHostIds: { has: sub } },
        ],
      },
      orderBy: { startAt: 'desc' },
      include: {
        creator: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
        bookings: { select: { id: true } },
      }
    })

    const joinedBookings = await app.prisma.booking.findMany({
      where: { userId: sub, status: { in: ['CONFIRMED', 'PENDING'] } },
      include: {
        event: {
          include: {
            creator: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
            bookings: { select: { id: true } }
          }
        }
      },
      orderBy: { event: { startAt: 'desc' } }
    })
    
    const joinedEvents = joinedBookings.map(b => b.event)

    return reply.send({
      data: {
        createdEvents,
        joinedEvents
      }
    })
  })

  // List events (with filters) — optionally authenticated to filter blocked creators
  app.get('/', { preHandler: [app.optionalAuthenticate] }, async (req, reply) => {
    const { category, city, status = 'PUBLISHED', limit = '20', offset = '0', search, upcoming, maxPrice, date, time, ongoing, recentlyEnded } = req.query as any
    const currentUser = (req.user as any)?.sub as string | undefined

    let startDateBoundary: Date | undefined;
    let endDateBoundary: Date | undefined;

    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const isRecentlyEnded = recentlyEnded === 'true' || recentlyEnded === true;
    const isUpcoming = upcoming === 'true' || upcoming === true;

    if (date) {
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const todayEnd = new Date(todayStart); todayEnd.setDate(todayEnd.getDate() + 1);

      if (date === 'today') {
        startDateBoundary = todayStart;
        endDateBoundary = todayEnd;
      } else if (date === 'tomorrow') {
        startDateBoundary = new Date(todayStart); startDateBoundary.setDate(startDateBoundary.getDate() + 1);
        endDateBoundary = new Date(todayStart); endDateBoundary.setDate(endDateBoundary.getDate() + 2);
      } else if (date === 'week') {
        startDateBoundary = todayStart;
        endDateBoundary = new Date(todayStart);
        const day = endDateBoundary.getDay();
        const diff = endDateBoundary.getDate() - day + (day === 0 ? 0 : 7);
        endDateBoundary.setDate(diff + 1);
      } else if (date === 'weekend') {
        startDateBoundary = new Date(todayStart);
        const day = startDateBoundary.getDay();
        const diffToSat = startDateBoundary.getDate() - day + (day === 0 ? -1 : 6);
        startDateBoundary.setDate(diffToSat);
        endDateBoundary = new Date(startDateBoundary);
        endDateBoundary.setDate(endDateBoundary.getDate() + 2);
      } else if (date.match(/^\d{4}-\d{2}-\d{2}$/)) {
        const parts = date.split('-');
        startDateBoundary = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
        endDateBoundary = new Date(startDateBoundary);
        endDateBoundary.setDate(endDateBoundary.getDate() + 1);
      }
    }

    if (time) {
      const baseDate = startDateBoundary || new Date(now.getFullYear(), now.getMonth(), now.getDate());
      
      let hourStart = 0;
      let hourEnd = 24;
      if (time === 'morning') { hourStart = 6; hourEnd = 12; }
      else if (time === 'afternoon') { hourStart = 12; hourEnd = 18; }
      else if (time === 'evening') { hourStart = 18; hourEnd = 24; }
      else if (time === 'night') { hourStart = 0; hourEnd = 6; }

      if (date === 'today' || date === 'tomorrow' || !date) {
         startDateBoundary = new Date(baseDate);
         startDateBoundary.setHours(hourStart);
         endDateBoundary = new Date(baseDate);
         endDateBoundary.setHours(hourEnd);
      }
    }

    // Filter out events from blocked users (if authenticated)
    let blockedCreatorIds: string[] = []
    if (currentUser) {
      blockedCreatorIds = await getBlockedIds(currentUser)
    }

    const whereClause: any = {
      status,
      OR: [
        { isPrivate: false },
        { isPrivate: true, showInFeed: true },
      ],
      ...(category && { category: category.includes(',') ? { in: category.split(',') } : category }),
      ...(city && { city: { contains: city, mode: 'insensitive' } }),
      ...(maxPrice && { price: { lte: Number(maxPrice) } }),
      ...(search && {
        AND: [
          {
            OR: [
              { title: { contains: search, mode: 'insensitive' } },
              { description: { contains: search, mode: 'insensitive' } },
            ],
          },
        ],
      }),
      ...(blockedCreatorIds.length > 0 && { creatorId: { notIn: blockedCreatorIds } }),
    };

    // Fin EFFECTIVE : un événement sans heure de fin reste « En cours » jusqu'à minuit le jour même
    const timeWhere = eventTimeWhere(app.prisma, now);
    const addTimeCondition = (cond: Prisma.EventWhereInput) => {
      whereClause.AND = [...(whereClause.AND ?? []), cond];
    };

    if (isRecentlyEnded) {
      // Events that ended within the last 7 days
      addTimeCondition(timeWhere.endedSince(sevenDaysAgo));
    } else if (ongoing === 'true') {
      addTimeCondition(timeWhere.live);
    } else if (isUpcoming) {
      // Upcoming or live events (not finished)
      addTimeCondition(timeWhere.notEnded);
      if (startDateBoundary) {
        whereClause.startAt = { gte: startDateBoundary };
      }
    } else if (startDateBoundary || endDateBoundary) {
      whereClause.startAt = {};
      if (startDateBoundary) whereClause.startAt.gte = startDateBoundary;
      if (endDateBoundary) whereClause.startAt.lt = endDateBoundary;
    } else if (!search) {
      // General public listing: automatically exclude events older than 7 days
      addTimeCondition(timeWhere.notEndedBefore(sevenDaysAgo));
    }

    const orderByClause = isRecentlyEnded ? { endAt: 'desc' as const } : { startAt: 'asc' as const };

    const events = await app.prisma.event.findMany({
      where: {
        ...whereClause,
        // Exclude events from deleted accounts
        creator: { deletedAt: null, isActive: true },
      },
      include: {
        creator: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
        bookings: { 
          where: { status: 'CONFIRMED' }, 
          take: 3, 
          select: { user: { select: { profile: { select: { avatarUrl: true } } } } } 
        },
        _count: { select: { bookings: true, comments: true } },
      },
      orderBy: orderByClause,
      take: Number(limit),
      skip: Number(offset),
    })

    const viewerId = (req.user as any)?.sub as string | undefined
    const eventIds = events.map((e) => e.id)
    const [total, reactionGroups, myReactions] = await Promise.all([
      app.prisma.event.count({
        where: {
          ...whereClause,
          creator: { deletedAt: null, isActive: true },
        },
      }),
      // Compteurs de réactions de TOUTE la page en 1 requête (avant : 1 requête /reactions par carte)
      eventIds.length
        ? app.prisma.eventReaction.groupBy({
            by: ['eventId', 'emoji'],
            where: { eventId: { in: eventIds }, user: { deletedAt: null, isActive: true } },
            _count: { _all: true },
          })
        : Promise.resolve([] as Array<{ eventId: string; emoji: string; _count: { _all: number } }>),
      viewerId && eventIds.length
        ? app.prisma.eventReaction.findMany({ where: { userId: viewerId, eventId: { in: eventIds } }, select: { eventId: true, emoji: true } })
        : Promise.resolve([] as Array<{ eventId: string; emoji: string }>),
    ])

    const countsByEvent = new Map<string, Record<string, number>>()
    for (const g of reactionGroups) {
      const counts = countsByEvent.get(g.eventId) ?? {}
      counts[g.emoji] = g._count._all
      countsByEvent.set(g.eventId, counts)
    }
    const myEmojiByEvent = new Map(myReactions.map((r) => [r.eventId, r.emoji]))
    const data = events.map((e) => ({
      ...e,
      // SÉCURITÉ : liste PUBLIQUE (sans connexion) — le code d'accès d'un événement privé affiché dans
      // le fil n'y figure JAMAIS. Il n'est délivré que par GET /:id, à l'organisateur / co-organisateurs
      // et aux participants confirmés. (Avant : renvoyé à tous ; l'app l'affichait 1–2 s sur la page
      // de l'événement, depuis ce cache, avant l'écran de restriction.)
      joinCode: null,
      // Résumé des réactions (même règle que GET /:id/reactions : comptes supprimés exclus)
      reactionSummary: { counts: countsByEvent.get(e.id) ?? {}, myEmoji: myEmojiByEvent.get(e.id) ?? null },
    }))

    return reply.send({ data, total })
  })

  // ─── VALIDATEURS (Cagnotte) ───────────────────────────────────────────────

  // Lancer le vote des validateurs
  app.post('/:id/validators/start', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { candidates, voteDeadline } = req.body as { candidates: string[], voteDeadline?: string }

    const event = await app.prisma.event.findUnique({ where: { id }, include: { conversation: true } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    const isOrganizer = event.creatorId === userId || (event.coHostIds || []).includes(userId)
    if (!isOrganizer) return reply.code(403).send({ error: 'Forbidden' })
    if (event.validatorVoteStatus === 'OPEN') return reply.code(400).send({ error: 'Vote is already open' })

    const updatedEvent = await app.prisma.event.update({
      where: { id },
      data: {
        validatorVoteStatus: 'OPEN',
        validatorCandidates: candidates,
        validatorVoteDeadline: voteDeadline ? new Date(voteDeadline) : null,
      }
    })

    // Create poll message in conversation
    if (event.conversation) {
      // Get candidates profiles to display in chat
      const candidateUsers = await app.prisma.user.findMany({
        where: { id: { in: candidates } },
        include: { profile: true }
      });
      const candidatesData = candidateUsers.map(u => ({
        id: u.id,
        displayName: u.profile?.displayName || u.profile?.username || 'Anonyme',
        avatarUrl: u.profile?.avatarUrl
      }));

      const pollMsg = await app.prisma.message.create({
        data: {
          conversationId: event.conversation.id,
          senderId: userId,
          type: 'POLL',
          content: JSON.stringify({ 
            text: "🗳️ L'organisateur a lancé le vote des validateurs. Choisis ton validateur.",
            candidates: candidatesData,
            deadline: voteDeadline
          }),
        }
      })
      await app.prisma.conversation.update({
        where: { id: event.conversation.id },
        data: { pinnedMessageId: pollMsg.id }
      })
    }

    // Notify all participants
    const bookings = await app.prisma.booking.findMany({ where: { eventId: id, status: 'CONFIRMED' } })
    if (bookings.length > 0) {
      await createAndSendNotificationMany(app, bookings.map(b => ({
        userId: b.userId,
        type: 'SYSTEM',
        title: '🗳️ À toi de voter !',
        body: `Le vote pour désigner les validateurs de la cagnotte "${event.title}" est ouvert. Exprime ton choix dès maintenant.`,
        data: { eventId: id, screen: 'pool-validation' }
      })))
    }

    return reply.send({ success: true, event: updatedEvent })
  })

  // Voter pour un candidat
  app.post('/:id/validators/vote', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { candidateId, vote } = req.body as { candidateId: string, vote: boolean }

    const event = await app.prisma.event.findUnique({
      where: { id },
      include: { bookings: { where: { status: 'CONFIRMED' } } }
    })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    if (event.validatorVoteStatus !== 'OPEN') return reply.code(400).send({ error: 'Vote is not open' })

    const booking = event.bookings.find(b => b.userId === userId)
    const isOrganizer = event.creatorId === userId || (event.coHostIds || []).includes(userId)
    if (!booking && !isOrganizer) return reply.code(403).send({ error: 'You are not a participant' })

    // Enregistrer le vote
    await app.prisma.validatorVote.upsert({
      where: { eventId_userId_candidateId: { eventId: id, userId, candidateId } },
      create: { eventId: id, userId, candidateId, vote },
      update: { vote }
    })

    // Vérifier si le candidat atteint le seuil (seulement si le vote est "Oui")
    if (vote) {
      const allVotes = await app.prisma.validatorVote.findMany({
        where: { eventId: id, candidateId, vote: true }
      })
      
      const totalEligibleVoters = event.bookings.length
      // On évite la division par zéro
      if (totalEligibleVoters > 0) {
        const threshold = event.validatorThreshold || 0.5
        if (allVotes.length / totalEligibleVoters >= threshold) {
          if (!event.validatorIds.includes(candidateId)) {
            await app.prisma.event.update({
              where: { id },
              data: { validatorIds: { push: candidateId } }
            })
          }
        }
      }
    }

    // Vérifier si tous les participants ont voté pour tous les candidats
    const allEventVotesCount = await app.prisma.validatorVote.count({
      where: { eventId: id }
    })
    
    const uniqueVoters = new Set(event.bookings.map(b => b.userId))
    uniqueVoters.delete(event.creatorId)
    const eligibleVotersCount = uniqueVoters.size
    const candidatesCount = event.validatorCandidates.length
    const expectedVotes = eligibleVotersCount * candidatesCount
    
    let autoClosed = false
    if (expectedVotes > 0 && allEventVotesCount >= expectedVotes) {
      const finalEvent = await app.prisma.event.update({
        where: { id },
        data: { validatorVoteStatus: 'CLOSED' }
      })
      autoClosed = true
      
      // Notifier l'organisateur
      await createAndSendNotification(app, {
        userId: event.creatorId,
        type: 'SYSTEM',
        title: '🏁 Fin des votes',
        body: `Tous les participants de "${event.title}" ont voté ! Le scrutin pour les validateurs est maintenant clos.`,
        data: { eventId: id, screen: 'event-details' }
      })

      // Notifier les validateurs retenus
      if (finalEvent.validatorIds.length > 0) {
        const payoutReq = await app.prisma.eventPayoutRequest.findFirst({
          where: { eventId: id },
          orderBy: { createdAt: 'desc' }
        })

        await createAndSendNotificationMany(app, finalEvent.validatorIds.map(valId => ({
          userId: valId,
          type: 'SYSTEM',
          title: '🛡️ Félicitations !',
          body: `Tu as été élu validateur pour la cagnotte "${event.title}". Tu auras la responsabilité de protéger les fonds.`,
          data: { eventId: id, screen: 'pool-validation' }
        })))

        // Si un déblocage était déjà demandé, notifier qu'ils doivent approuver
        if (payoutReq && payoutReq.status === 'PENDING') {
          await createAndSendNotificationMany(app, finalEvent.validatorIds.map(valId => ({
            userId: valId,
            type: 'SYSTEM',
            title: '💰 Validation de déblocage',
            body: `L'organisateur de "${event.title}" a demandé un retrait. En tant que validateur, examine cette demande !`,
            data: { eventId: id, payoutId: payoutReq.id, amount: String(payoutReq.amount), screen: 'payout-approval' }
          })))
        }
      }
    }

    return reply.send({ success: true, autoClosed })
  })

  // Clôturer le vote des validateurs
  app.post('/:id/validators/close', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const event = await app.prisma.event.findUnique({
      where: { id },
      include: { bookings: { where: { status: 'CONFIRMED' }, select: { userId: true } } }
    })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    const isOrganizer = event.creatorId === userId || (event.coHostIds || []).includes(userId)
    if (!isOrganizer) return reply.code(403).send({ error: 'Forbidden' })
    if (event.validatorVoteStatus !== 'OPEN') return reply.code(400).send({ error: 'Vote is not open' })

    // Recalculer les validateurs retenus avant de clôturer
    const uniqueVoters = new Set(event.bookings.map(b => b.userId))
    uniqueVoters.delete(event.creatorId)
    const eligibleVotersCount = uniqueVoters.size
    const threshold = event.validatorThreshold || 0.5

    const acceptedValidators: string[] = [...event.validatorIds]
    if (eligibleVotersCount > 0) {
      const candidatesToCheck = event.validatorCandidates.filter(c => !acceptedValidators.includes(c));
      if (candidatesToCheck.length > 0) {
        const voteCounts = await app.prisma.validatorVote.groupBy({
          by: ['candidateId'],
          where: { eventId: id, candidateId: { in: candidatesToCheck }, vote: true },
          _count: { vote: true }
        });
        
        const voteMap = new Map(voteCounts.map(v => [v.candidateId, v._count.vote]));
        
        for (const candidateId of candidatesToCheck) {
          const yesVotes = voteMap.get(candidateId) || 0;
          if (yesVotes / eligibleVotersCount >= threshold) {
            acceptedValidators.push(candidateId);
          }
        }
      }
    }

    const updatedEvent = await app.prisma.event.update({
      where: { id },
      data: { 
        validatorVoteStatus: 'CLOSED',
        validatorIds: { set: acceptedValidators }
      }
    })

    // Notifier les validateurs retenus
    if (updatedEvent.validatorIds.length > 0) {
      const payoutReq = await app.prisma.eventPayoutRequest.findFirst({
        where: { eventId: id },
        orderBy: { createdAt: 'desc' }
      })

      await createAndSendNotificationMany(app, updatedEvent.validatorIds.map(valId => ({
        userId: valId,
        type: 'SYSTEM',
        title: '🛡️ Félicitations !',
        body: `Tu as été élu validateur pour la cagnotte "${event.title}". Tu auras la responsabilité de protéger les fonds.`,
        data: { eventId: id, screen: 'pool-validation' }
      })))

      // Si un déblocage était déjà demandé, notifier qu'ils doivent approuver
      if (payoutReq && payoutReq.status === 'PENDING') {
        await createAndSendNotificationMany(app, updatedEvent.validatorIds.map(valId => ({
          userId: valId,
          type: 'SYSTEM',
          title: '💰 Validation de déblocage',
          body: `L'organisateur de "${event.title}" a demandé un retrait. En tant que validateur, examine cette demande !`,
          data: { eventId: id, payoutId: payoutReq.id, amount: String(payoutReq.amount), screen: 'payout-approval' }
        })))
      }
    }

    return reply.send({ success: true, event: updatedEvent })
  })

  // Ajouter ou retirer un candidat validateur
  app.patch('/:id/validators/candidates', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { action, candidateId } = req.body as { action: 'ADD' | 'REMOVE', candidateId: string }

    const event = await app.prisma.event.findUnique({
      where: { id },
      select: { creatorId: true, coHostIds: true, validatorCandidates: true, title: true, poolTarget: true, poolReleased: true, poolClosedAt: true, validatorVoteStatus: true }
    })

    if (!event) return reply.code(404).send({ error: 'Event not found' })
    const isOrganizer = event.creatorId === userId || (event.coHostIds || []).includes(userId)
    if (!isOrganizer) return reply.code(403).send({ error: 'Only organizer can modify candidates' })

    // Les candidats validateurs n'existent que pour une cagnotte ACTIVE dont le vote n'est pas clos
    // (même règle que l'affichage du bouton « Rendre candidat » dans l'app). Le retrait reste permis.
    if (action === 'ADD' && !hasActivePoolForCandidates(event)) {
      return reply.code(409).send({ error: "Pas de cagnotte active sur cet événement : aucun candidat validateur à désigner.", code: 'NO_ACTIVE_POOL' })
    }

    if (action === 'ADD') {
      if (!event.validatorCandidates.includes(candidateId)) {
        await app.prisma.event.update({
          where: { id },
          data: { validatorCandidates: { push: candidateId } }
        })
      }
      return reply.send({ success: true, message: 'Candidat ajouté' })
    }

    if (action === 'REMOVE') {
      const newCandidates = event.validatorCandidates.filter(c => c !== candidateId)
      await app.prisma.event.update({
        where: { id },
        data: { validatorCandidates: { set: newCandidates } }
      })

      // Révoquer les délégations "vivantes" pointant vers ce candidat
      const affectedBookings = await app.prisma.booking.findMany({
        where: { eventId: id, delegatedToId: candidateId }
      })

      if (affectedBookings.length > 0) {
        await app.prisma.booking.updateMany({
          where: { eventId: id, delegatedToId: candidateId },
          data: { poolValidationStatus: 'PENDING', delegatedToId: null }
        })

        // Notifier les utilisateurs affectés
        const userIdsToNotify = affectedBookings.map(b => b.userId)
        await createAndSendNotificationMany(app, userIdsToNotify.map(uid => ({
          userId: uid,
          type: 'SYSTEM',
          title: 'ℹ️ Candidature retirée',
          body: `Ton validateur n'est plus candidat pour "${event.title}". Tes délégations ont été réinitialisées.`,
          data: { eventId: id, screen: 'pool-validation' }
        })))
      }

      return reply.send({ success: true, message: 'Candidat retiré' })
    }
    
    return reply.code(400).send({ error: 'Invalid action' })
  })

  // Helper to get rating
  const getUserRating = async (userId: string) => {
    const events = await app.prisma.event.findMany({
      where: { creatorId: userId },
      include: { reviews: true }
    })
    let reviewCount = 0
    let totalRating = 0
    for (const e of events) {
      for (const r of e.reviews) {
        reviewCount++
        totalRating += r.rating
      }
    }
    return reviewCount > 0 ? Number((totalRating / reviewCount).toFixed(1)) : 0
  }

  // Get single event
  app.get('/:id', { preHandler: [app.optionalAuthenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const sub = (req.user as { sub?: string } | undefined)?.sub
    const event = await app.prisma.event.findUnique({
      where: { id },
      include: {
        creator: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true, followersCount: true, eventsCount: true } } } },
        _count: { select: { bookings: true, comments: true } },
        payoutRequests: true,
        // kycStatus : le badge « Structure certifiée » ne s'affiche que si l'ONG est toujours agréée
        charityOrg: { select: { ...PUBLIC_PARTNER_ORG_SELECT, kycStatus: true } },
      },
    })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    // Référence privée du justificatif médical : jamais renvoyée (indique seulement sa présence)
    const hasMedicalProof = !!event.medicalProofUrl
    event.medicalProofUrl = null

    // joinCode is only disclosed to the organizer/co-hosts or confirmed participants —
    // anonymous visitors and users who haven't joined must never see it.
    let canSeeJoinCode = false
    if (sub) {
      const isOrganizer = event.creatorId === sub || (event.coHostIds || []).includes(sub)
      if (isOrganizer) {
        canSeeJoinCode = true
        // Événement privé sans code (rendu privé avant que PATCH n'en génère un) : code créé à la
        // 1re ouverture par l'organisateur — le début de l'id ne permet plus de rejoindre un privé.
        if (event.isPrivate && !event.joinCode) {
          event.joinCode = randomBytes(5).toString('hex').toUpperCase()
          await app.prisma.event.update({ where: { id }, data: { joinCode: event.joinCode } }).catch(() => { event.joinCode = null })
        }
      } else {
        const booking = await app.prisma.booking.findUnique({
          where: { userId_eventId: { userId: sub, eventId: id } },
        })
        canSeeJoinCode = booking?.status === 'CONFIRMED'
      }
    }
    if (!canSeeJoinCode) {
      event.joinCode = null
    }

    const creatorRating = await getUserRating(event.creatorId)
    const eventWithRating = {
      ...event,
      creator: {
        ...event.creator,
        profile: {
          ...event.creator.profile,
          rating: creatorRating
        }
      }
    }

    // Fetch co-hosts if any
    let eventWithCoHosts = { ...eventWithRating, coHosts: [] as any[] }
    if (event.coHostIds && event.coHostIds.length > 0) {
      const coHosts = await app.prisma.user.findMany({
        where: { id: { in: event.coHostIds } },
        select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true, followersCount: true, eventsCount: true } } }
      })
      const coHostsWithRating = await Promise.all(coHosts.map(async (coHost) => {
        const rating = await getUserRating(coHost.id)
        return {
          ...coHost,
          profile: {
            ...coHost.profile,
            rating
          }
        }
      }))
      eventWithCoHosts.coHosts = coHostsWithRating
    }

    // Fetch validatorVotes if any
    const validatorVotes = await app.prisma.validatorVote.findMany({
      where: { eventId: id }
    })

    // Compute expectedValidatorVotes
    const bookings = await app.prisma.booking.findMany({
      where: { eventId: id, status: 'CONFIRMED' },
      select: { userId: true }
    })
    const uniqueVoters = new Set(bookings.map(b => b.userId))
    uniqueVoters.delete(event.creatorId)
    const eligibleVotersCount = uniqueVoters.size
    const expectedValidatorVotes = eligibleVotersCount * (event.validatorCandidates?.length || 0)

    // Increment view count (fire-and-forget, don't fail if this fails)
    app.prisma.event.update({ where: { id }, data: { viewCount: { increment: 1 } } }).catch(() => {})

    return reply.send({ ...eventWithCoHosts, validatorVotes, expectedValidatorVotes, hasMedicalProof })
  })

  // ── Protected routes ─────────────────────────────────────────────────────

  // Get current user's booking for an event
  app.get('/:id/my-booking', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const booking = await app.prisma.booking.findUnique({
      where: { userId_eventId: { userId: sub, eventId: id } },
      include: { _count: { select: { tickets: true } } },
    })

    if (!booking) return reply.code(404).send({ error: 'No booking found' })
    // ticketsCount : billets individuels réellement émis (billetterie). 0 = simple participation.
    const { _count, ...rest } = booking
    return reply.send({ ...rest, ticketsCount: _count.tickets })
  })

  // Upload event cover
  app.post('/upload-cover', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    let coverUrl: string | null = null

    try {
      for await (const part of req.parts()) {
        if (part.type !== 'file') continue
        const ext = path.extname(part.filename) || '.jpg'
        const filename = `cover-${uuidv4()}${ext}`
        const folder = `events/covers/${sub}`
        
        const buffer = await part.toBuffer()
        coverUrl = await uploadBufferToCloudinary(buffer, folder, filename)
        break // Only process first file
      }

      if (!coverUrl) {
        return reply.code(400).send({ error: 'Aucun fichier fourni' })
      }

      return reply.send({ success: true, url: coverUrl })
    } catch (err) {
      console.error('Event cover upload error', err)
      return reply.code(500).send({ error: 'Upload failed' })
    }
  })

  // Create event
  app.post('/', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }

    let body: any
    try {
      body = CreateEventSchema.parse(req.body)
    } catch (e: any) {
      // Return validation errors as 400 instead of crashing
      const issues = e.issues ?? []
      const messages = issues.map((i: any) => {
        const field = i.path?.[0] ?? 'champ'
        if (i.code === 'too_small') return `"${field}" doit contenir au moins ${i.minimum} caractères`
        if (i.code === 'too_big')   return `"${field}" ne peut pas dépasser ${i.maximum} caractères`
        return i.message
      })
      return reply.code(400).send({
        error: 'Validation échouée',
        details: messages,
        message: messages.join(', '),
      })
    }

    // Bug-1 guard: poolMinAmount must be strictly less than poolTarget
    if (
      body.poolTarget != null &&
      body.poolMinAmount != null &&
      body.poolMinAmount >= body.poolTarget
    ) {
      return reply.code(400).send({
        error: 'Montant minimum invalide',
        message: "Le montant minimum de participation doit être inférieur à l'objectif de la cagnotte.",
      })
    }

    // Bug-2 guard: cagnotte/paid events require KYC verification even at creation
    const hasFinancialFeature = (body.poolTarget && body.poolTarget > 0) || (body.price && body.price > 0)
    if (hasFinancialFeature) {
      if (!(await isKycVerified(app.prisma, sub))) {
        return reply.code(403).send({
          error: 'Vérification requise',
          message: "Votre compte doit être vérifié (KYC) pour créer un événement avec cagnotte ou ticket payant.",
        })
      }
    }

    // Cagnotte solidaire / santé : KYC vérifié + ONG partenaire agréée obligatoires
    const isCharity = body.category === 'CHARITY'
    if (isCharity) {
      if (!(await isKycVerified(app.prisma, sub))) {
        return reply.code(403).send({
          error: 'Vérification requise',
          code: 'KYC_REQUIRED',
          message: "Votre compte doit être vérifié (KYC) pour ouvrir une cagnotte solidaire.",
        })
      }
      if (!body.charityOrgId) {
        return reply.code(400).send({ error: 'ONG partenaire obligatoire', code: 'CHARITY_ORG_REQUIRED' })
      }
      const org = await app.prisma.partnerOrg.findUnique({
        where: { id: body.charityOrgId },
        select: { kycStatus: true, isEligibleForFundraisers: true },
      })
      if (!org || org.kycStatus !== 'VERIFIED' || !org.isEligibleForFundraisers) {
        return reply.code(400).send({ error: 'ONG partenaire non agréée', code: 'CHARITY_ORG_NOT_ELIGIBLE' })
      }
      if (!body.poolTarget || body.poolTarget <= 0) {
        return reply.code(400).send({ error: 'Objectif de cagnotte obligatoire', code: 'CHARITY_POOL_TARGET_REQUIRED' })
      }
      if (body.medicalProofUrl && !isOwnMedicalProofRef(body.medicalProofUrl, sub)) {
        return reply.code(400).send({ error: 'Justificatif médical invalide', code: 'INVALID_MEDICAL_PROOF' })
      }
    }

    const event = await app.prisma.event.create({
      data: {
        ...body,
        // Hors catégorie CHARITY : aucun rattachement ONG ni justificatif (ignorés)
        charityOrgId: isCharity ? body.charityOrgId : undefined,
        medicalProofUrl: isCharity ? body.medicalProofUrl : undefined,
        isCharityPool: isCharity,
        creatorId: sub,
        status: body.status, // use status from body
        startAt: new Date(body.startAt),
        endAt: new Date(body.endAt),
        // Generate a unique joinCode for private events
        ...(body.isPrivate && { joinCode: randomBytes(5).toString('hex').toUpperCase() }),
      },
    })

    // Post-creation side effects — wrapped in try/catch so they don't fail the main response
    try {
      await app.prisma.conversation.create({
        data: {
          name: event.title,
          isGroup: true,
          eventId: event.id,
          members: { create: { userId: sub, isAdmin: true } },
        },
      })
    } catch (e) {
      app.log.warn(`Failed to create event conversation: ${e}`)
    }

    try {
      await app.prisma.profile.update({
        where: { userId: sub },
        data: { eventsCount: { increment: 1 } },
      })
    } catch (e) {
      app.log.warn(`Failed to increment eventsCount: ${e}`)
    }

    // Send notifications to co-hosts if any are provided
    if (body.coHostIds && body.coHostIds.length > 0) {
      try {
        await createAndSendNotificationMany(
          app,
          body.coHostIds.map((uid: string) => ({
            userId: uid,
            type: 'SYSTEM',
            title: '👑 Nouveau rôle !',
            body: `Tu es désormais co-hôte de l'événement "${event.title}". Ton aide sera précieuse pour la gestion !`,
            data: { eventId: event.id, screen: 'event-details' },
          }))
        )
      } catch (e) {
        app.log.warn(`Failed to notify co-hosts: ${e}`)
      }
    }

    // ── Broadcast to all users (launch phase) ──────────────────────────────
    // Only for public events that are published at creation time
    if (!event.isPrivate && event.status === 'PUBLISHED') {
      try {
        const broadcastFlag = await (app as any).prisma.featureFlag.findUnique({
          where: { key: 'new_event_broadcast' },
        })
        if (broadcastFlag?.isActive) {
          // Fire-and-forget — run async in background, never block the response
          setImmediate(async () => {
            try {
              // Fetch all user IDs except the creator
              const users = await (app as any).prisma.user.findMany({
                where: { id: { not: sub } },
                select: { id: true },
              })

              // Format date
              const startDate = new Date(event.startAt)
              const dateStr = startDate.toLocaleDateString('fr-FR', {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              })

              const city = (event as any).city || (event as any).location || ''
              const notifBody = city
                ? `${event.title} — ${city}, le ${dateStr}`
                : `${event.title} — le ${dateStr}`

              const notifications = users.map((u: { id: string }) => ({
                userId: u.id,
                type: 'SYSTEM',
                title: '🎉 Nouvel événement près de chez toi !',
                body: notifBody,
                data: { eventId: event.id, screen: 'event-details' },
              }))

              // Send in batches of 100 to avoid overwhelming the DB
              const BATCH = 100
              for (let i = 0; i < notifications.length; i += BATCH) {
                await createAndSendNotificationMany(app, notifications.slice(i, i + BATCH))
              }
              app.log.info(`[broadcast] Sent new-event notification to ${users.length} users for event ${event.id}`)
            } catch (broadcastErr) {
              app.log.warn(`[broadcast] Failed to fan-out event notification: ${broadcastErr}`)
            }
          })
        }
      } catch (flagErr) {
        app.log.warn(`[broadcast] Could not check feature flag: ${flagErr}`)
      }
    }

    // Notify friends & followers when a public event is published at creation
    if (!event.isPrivate && event.status === 'PUBLISHED') {
      notifyFriendsAndFollowersNewEvent(sub, event).catch((err) => {
        app.log.warn(`[notifyFriendsAndFollowersNewEvent] Error: ${err}`)
      })
    }

    return reply.code(201).send(event)
  })

  // Publish event (Draft -> Published)
  app.put('/:id/publish', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const event = await app.prisma.event.findUnique({ where: { id } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    const isOrganizer = event.creatorId === sub || (event.coHostIds || []).includes(sub)
    if (!isOrganizer) return reply.code(403).send({ error: 'Forbidden' })

    const needsVerification = (event.price && event.price > 0) || (event.poolTarget && event.poolTarget > 0)
    if (needsVerification) {
      const creatorProfile = await app.prisma.profile.findUnique({ where: { userId: event.creatorId } })
      const userProfile = sub === event.creatorId ? creatorProfile : await app.prisma.profile.findUnique({ where: { userId: sub } })
      if (creatorProfile?.kycStatus !== 'verified' && userProfile?.kycStatus !== 'verified') {
        return reply.code(403).send({ error: "Le profil de l'organisateur doit être vérifié (KYC) pour publier cet événement." })
      }
    }

    const updated = await app.prisma.event.update({
      where: { id },
      data: { status: 'PUBLISHED' },
    })

    // Notify friends & followers
    if (!updated.isPrivate) {
      notifyFriendsAndFollowersNewEvent(updated.creatorId, updated).catch((err) => {
        app.log.warn(`[notifyFriendsAndFollowersNewEvent] Error: ${err}`)
      })
    }

    return reply.send(updated)
  })


  // Update event
  app.patch('/:id', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const event = await app.prisma.event.findUnique({ where: { id } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    const isOrganizer = event.creatorId === sub || (event.coHostIds || []).includes(sub)
    if (!isOrganizer) return reply.code(403).send({ error: 'Forbidden' })

    let updateData: z.infer<typeof UpdateEventSchema>
    try {
      updateData = UpdateEventSchema.parse(req.body)
    } catch (e: any) {
      const issues = e.issues ?? []
      const messages = issues.map((i: any) => i.message)
      return reply.code(400).send({ error: 'Validation échouée', details: messages, message: messages.join(', ') })
    }

    // Une cagnotte solidaire est fixée à la création (KYC + ONG contrôlés à ce moment-là) :
    // impossible de basculer un événement vers ou depuis la catégorie CHARITY ensuite.
    if (updateData.category !== undefined) {
      const wasCharity = event.category === 'CHARITY'
      const willBeCharity = updateData.category === 'CHARITY'
      if (wasCharity !== willBeCharity) {
        return reply.code(409).send({
          error: 'La catégorie « Solidaire » ne peut pas être ajoutée ou retirée après la création.',
          code: 'CHARITY_CATEGORY_LOCKED',
        })
      }
    }
    // Une cagnotte solidaire ne peut pas être supprimée (dons destinés à l'ONG)
    if (event.isCharityPool && updateData.poolTarget === null) {
      return reply.code(409).send({ error: 'La cagnotte d\'un événement solidaire ne peut pas être supprimée.', code: 'CHARITY_POOL_LOCKED' })
    }

    // Keep published status if already published
    if (event.status === 'PUBLISHED' && updateData.status === 'DRAFT') {
      delete updateData.status;
    }

    // Determine effective new values
    const newPrice = updateData.price !== undefined ? updateData.price : event.price;
    // poolTarget: null means organizer is removing the pool (switching to free)
    const isRemovingPool = updateData.poolTarget === null;
    const newPoolTarget = updateData.poolTarget !== undefined ? updateData.poolTarget : event.poolTarget;

    // Billetterie et cagnotte sont exclusives (l'argent des billets ne doit jamais partir dans une cagnotte)
    if (event.ticketingEnabled && updateData.poolTarget != null && updateData.poolTarget > 0) {
      return reply.code(409).send({ error: 'Cagnotte impossible : cet événement a une billetterie.', code: 'TICKETING_POOL_CONFLICT' })
    }

    // KYC check only when setting/keeping a paid feature — not when removing it
    const needsVerification = !isRemovingPool && ((newPrice && newPrice > 0) || (newPoolTarget && newPoolTarget > 0));
    if (needsVerification) {
      const creatorProfile = await app.prisma.profile.findUnique({ where: { userId: event.creatorId } })
      const userProfile = sub === event.creatorId ? creatorProfile : await app.prisma.profile.findUnique({ where: { userId: sub } })
      if (creatorProfile?.kycStatus !== 'verified' && userProfile?.kycStatus !== 'verified') {
        return reply.code(403).send({ error: "Le profil de l'organisateur doit être vérifié (KYC) pour activer cette option financière." })
      }
    }

    // Guard: cannot remove pool if contributions already collected
    if (isRemovingPool && event.poolCollected > 0) {
      return reply.code(400).send({ error: "Impossible de supprimer la cagnotte : des contributions ont déjà été reçues. Vous devez rembourser les participants d'abord." })
    }

    if (updateData.registrationDeadline) {
      const newDeadline = new Date(updateData.registrationDeadline)
      if (newDeadline < new Date()) {
        return reply.code(400).send({ error: "La date limite d'inscription ne peut pas être fixée dans le passé." })
      }
    }

    // Report d'un événement TERMINÉ (nouvelle date) : uniquement s'il n'y a pas d'argent en jeu.
    // Billets vendus, entrée payante ou cagnotte suivent leurs propres échéances (versements,
    // remboursements) calées sur la date de fin : on ne les déplace pas après coup.
    const changesDates = updateData.startAt !== undefined || updateData.endAt !== undefined
    if (changesDates && event.endAt < new Date()) {
      const hasMoney = (event.price ?? 0) > 0 || !!event.ticketingEnabled || (event.poolTarget ?? 0) > 0 || (event.poolCollected ?? 0) > 0
      if (hasMoney) {
        return reply.code(409).send({ error: 'Un événement terminé avec paiement, billetterie ou cagnotte ne peut pas être reporté.', code: 'RESCHEDULE_PAID_EVENT' })
      }
    }

    const updated = await app.prisma.event.update({
      where: { id },
      data: {
        ...updateData,
        // category is non-nullable in the DB — explicit null means "reset to default"
        category: updateData.category === null ? 'OTHER' : updateData.category,
        // Événement rendu privé après sa création : il lui faut un code (seul moyen de le rejoindre)
        ...(updateData.isPrivate === true && !event.joinCode && { joinCode: randomBytes(5).toString('hex').toUpperCase() }),
      },
    })

    // Notify new co-hosts if any
    if (updateData.coHostIds && Array.isArray(updateData.coHostIds)) {
      const oldCoHosts = event.coHostIds || [];
      const newCoHosts = updateData.coHostIds.filter((cid: string) => !oldCoHosts.includes(cid));
      
      if (newCoHosts.length > 0) {
        try {
          await createAndSendNotificationMany(app, newCoHosts.map((userId: string) => ({
            userId,
            type: 'CO_HOST_INVITE',
            title: '👑 Nouveau rôle !',
            body: `Tu es désormais co-hôte de l'événement "${event.title}". Ton aide sera précieuse pour la gestion !`,
            data: { eventId: id, screen: 'event-details' }
          })))
        } catch (e) {
          app.log.warn(`Failed to send co-host notifications: ${e}`)
        }
      }
    }

    // Notify all confirmed participants about the update
    try {
      const bookings = await app.prisma.booking.findMany({
        where: { eventId: id, status: 'CONFIRMED' }
      })
      if (bookings.length > 0) {
        await createAndSendNotificationMany(app, bookings.map(b => ({
          userId: b.userId,
          type: 'EVENT_UPDATE',
          title: '✏️ Événement mis à jour',
          body: `L'organisateur a apporté des modifications à l'événement "${event.title}". Consulte les nouveaux détails.`,
          data: { eventId: id, screen: 'event-details' }
        })))
      }
    } catch (e) { app.log.warn(`Failed to send update notifications: ${e}`) }

    return reply.send(updated)
  })

  // Delete / Cancel event
  app.delete('/:id', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const event = await app.prisma.event.findUnique({ where: { id } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    const isOrganizer = event.creatorId === sub || (event.coHostIds || []).includes(sub)
    if (!isOrganizer) return reply.code(403).send({ error: 'Forbidden' })

    await app.prisma.event.update({ where: { id }, data: { status: 'CANCELLED' } })

    // Notify all confirmed/pending participants about the cancellation
    try {
      const bookings = await app.prisma.booking.findMany({
        where: { eventId: id, status: { in: ['CONFIRMED', 'PENDING'] } }
      })
      if (bookings.length > 0) {
        await createAndSendNotificationMany(app, bookings.map(b => ({
          userId: b.userId,
          type: 'EVENT_CANCELLED',
          title: '❌ Événement annulé',
          body: `L'événement "${event.title}" a été malheureusement annulé par son organisateur.`,
          data: { eventId: id, screen: 'event-details' }
        })))
      }
    } catch (e) { app.log.warn(`Failed to send cancellation notifications: ${e}`) }

    return reply.send({ message: 'Event cancelled' })
  })

  // Join event (booking) — free events only
  app.post('/:id/join', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const event = await app.prisma.event.findUnique({ where: { id } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    if (event.status !== 'PUBLISHED') return reply.code(400).send({ error: 'Event not available' })

    // Paid events must go through the payment flow, unless they require approval and are just submitting a request
    if (event.price > 0 && !event.requiresApproval) {
      return reply.code(402).send({ error: 'PAYMENT_REQUIRED', message: 'Ce événement est payant. Veuillez procéder au paiement.' })
    }

    // Gender check — règle validée : FEMALE ↔ événements femmes, MALE ↔ événements hommes,
    // OTHER (et toute valeur non reconnue) uniquement pour les événements mixtes (ANY).
    const genderDenied = await eventGenderDenial(app.prisma, sub, event.genderRestriction)
    if (genderDenied) return reply.code(genderDenied.status).send(genderDenied.body)

    // maxAttendees check: count only CONFIRMED bookings to avoid PENDING requests consuming slots
    if (event.maxAttendees) {
      const confirmedCount = await app.prisma.booking.count({
        where: { eventId: id, status: 'CONFIRMED' }
      })
      if (confirmedCount >= event.maxAttendees) {
        return reply.code(400).send({ error: 'Event is full' })
      }
    }

    // Block creator and co-hosts from joining their own event
    if (event.creatorId === sub || (event.coHostIds && event.coHostIds.includes(sub))) {
      return reply.code(409).send({ error: 'Vous êtes déjà organisateur de cet événement', alreadyJoined: true, isOrganizer: true })
    }

    const existing = await app.prisma.booking.findUnique({
      where: { userId_eventId: { userId: sub, eventId: id } },
    })
    // Participant parti de lui-même (« Quitter l'événement ») : il peut rejoindre / redemander comme
    // la première fois (la réservation existante est réutilisée : 1 réservation par personne et par
    // événement). Un refus de l'organisateur (CANCELLED sans leftAt) reste bloquant, comme avant.
    const rejoinAfterLeaving = !!existing && existing.status === 'CANCELLED' && !!existing.leftAt
    if (existing && !rejoinAfterLeaving) return reply.code(409).send({ error: 'Already joined', alreadyJoined: true })

    // In REQUEST_APPROVAL mode: create PENDING booking without incrementing currentAttendees.
    // currentAttendees is only incremented when the request is approved.
    const booking = rejoinAfterLeaving
      ? await app.prisma.booking.update({
          where: { id: existing!.id },
          data: {
            status: event.requiresApproval ? 'PENDING' : 'CONFIRMED',
            leftAt: null,
            // Ancien passage d'entrée effacé : la nouvelle participation part de zéro
            checkedInAt: null,
            checkedInById: null,
          },
        })
      : await app.prisma.booking.create({
          data: {
            userId: sub,
            eventId: id,
            status: event.requiresApproval ? 'PENDING' : 'CONFIRMED',
          },
        })

    if (!event.requiresApproval) {
      await app.prisma.event.update({
        where: { id },
        data: { currentAttendees: { increment: 1 } },
      })
    }

    // Add to event conversation
    try {
      const conversation = await app.prisma.conversation.findUnique({ where: { eventId: id } })
      if (conversation && !event.requiresApproval) {
        await app.prisma.conversationMember.upsert({
          where: { conversationId_userId: { conversationId: conversation.id, userId: sub } },
          create: { conversationId: conversation.id, userId: sub },
          update: {},
        })
      }
    } catch (e) { app.log.warn(`Failed to add to conversation: ${e}`) }

    // Notifications
    try {
      const userProfile = await app.prisma.profile.findUnique({ where: { userId: sub } })
      const userName = userProfile?.displayName || 'Quelqu\'un'

      if (event.requiresApproval) {
        await createAndSendNotification(app, {
          userId: event.creatorId,
          type: 'JOIN_REQUEST',
          title: '🙋 Nouvelle demande',
          body: `"${userName}" souhaite rejoindre ton événement "${event.title}". Accepte ou refuse sa participation.`,
          data: { eventId: id, bookingId: booking.id, requesterId: sub, screen: 'event-details' }
        })
      } else {
        await createAndSendNotification(app, {
          userId: event.creatorId,
          type: 'JOIN_CONFIRMED',
          title: '🎉 Nouveau Outster !',
          body: `${userName} a rejoint ton événement "${event.title}".`,
          data: { eventId: id, bookingId: booking.id, joinerId: sub, screen: 'event-details' }
        })
      }
    } catch (e) { app.log.warn(`Failed to send join notification: ${e}`) }

    // Billet d'accès émis (participation confirmée) : avertissement « QR code personnel »
    if (!event.requiresApproval) {
      await notifyAccessTicketIssued(app, { userId: sub, eventId: id, eventTitle: event.title, bookingId: booking.id })
    }

    if (!event.requiresApproval) {
      try {
        const user = await app.prisma.user.findUnique({ where: { id: sub } })
        const payer = await app.prisma.profile.findUnique({ where: { userId: sub } })
        
        if (user?.email && event) {
          app.log.info(`[DEBUG EMAIL] Sending free ticket email to ${user.email} for booking ${booking.id}`);
          const emailService = new EmailService()
          await emailService.sendTicketEmail({
            to: user.email,
            userName: payer?.displayName || 'Cher utilisateur',
            eventName: event.title,
            eventDate: event.startAt,
            location: event.address || event.city || 'Lieu non spécifié',
            bookingId: booking.id,
            ticketToken: await ensureTicketToken(app.prisma, booking.id),
            price: 0,
            quantity: 1,
            coverImage: event.coverUrl || undefined,
          })
          app.log.info(`[DEBUG EMAIL] Successfully triggered emailService.sendTicketEmail for ${user.email}`);
        } else {
          app.log.warn(`[DEBUG EMAIL] Did not send free ticket email because user.email is missing or event is null`);
        }
      } catch (err) {
        app.log.error(`Failed to send email ticket for free booking ${booking.id}: ${err}`)
      }
    }

    return reply.code(201).send(booking)
  })

  // Leave event
  app.delete('/:id/join', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    // Raison du départ (facultative) ; requestRefund : participation payée → demande de remboursement
    const leaveBody = z.object({
      reason: z.string().trim().max(300).optional(),
      requestRefund: z.boolean().optional(),
    }).safeParse(req.body ?? {})
    const leaveReason = leaveBody.success ? leaveBody.data.reason || '' : ''
    const wantsRefund = leaveBody.success && leaveBody.data.requestRefund === true

    const event = await app.prisma.event.findUnique({
      where: { id },
      select: { conversation: { select: { id: true } }, creatorId: true, title: true }
    })

    if (event?.creatorId === sub) {
      return reply.code(400).send({ error: 'Organizer cannot leave' })
    }

    const booking = await app.prisma.booking.findUnique({
      where: { userId_eventId: { userId: sub, eventId: id } },
      include: {
        tickets: { select: { price: true } },
        _count: { select: { tickets: true, payments: { where: { status: 'SUCCEEDED' } } } },
      },
    })

    // Participation PAYÉE (prix, billets ou cagnotte, y compris contribution anonyme) : quitter
    // annulerait l'accès sans remboursement → jamais de départ direct. Avec requestRefund, une demande
    // de remboursement est envoyée à l'organisateur ; la place est conservée tant qu'elle n'est pas traitée.
    const paid = booking ? paidParticipation(booking) : null
    if (booking && booking.status === 'CONFIRMED' && paid?.isPaid) {
      if (!wantsRefund) {
        return reply.code(409).send({
          error: 'Participation payée : utilisez la demande de remboursement.',
          code: 'PAID_PARTICIPATION',
        })
      }
      const pendingRefund = await app.prisma.participantRefundRequest.findFirst({
        where: { bookingId: booking.id, status: 'PENDING' },
        select: { id: true },
      })
      if (pendingRefund) {
        return reply.code(409).send({ error: 'Une demande de remboursement est déjà en cours.', code: 'REFUND_ALREADY_REQUESTED' })
      }
      const refundRequest = await app.prisma.participantRefundRequest.create({
        data: {
          userId: sub, eventId: id, bookingId: booking.id, amount: paid.amount,
          reason: leaveReason || 'Départ de l\'événement',
          origin: 'PARTICIPANT_LEAVE', initiatorId: sub,
        },
        select: { id: true },
      })
      await writeAuditLog(app.prisma, {
        actorId: sub, actorRole: 'PARTICIPANT', action: 'REFUND_REQUESTED',
        targetType: 'refundRequest', targetId: refundRequest.id, eventId: id,
        amount: paid.amount, comment: leaveReason || undefined, ipAddress: req.ip,
      })
      if (event?.creatorId) {
        try {
          const profile = await app.prisma.profile.findUnique({ where: { userId: sub }, select: { displayName: true } })
          const firstName = (profile?.displayName || '').trim().split(/\s+/)[0] || 'Un participant'
          await createAndSendNotification(app, {
            userId: event.creatorId,
            type: 'SYSTEM',
            title: '💸 Demande de remboursement',
            body: `${firstName} souhaite quitter « ${event.title} » et demande le remboursement de ${paid.amount.toLocaleString('fr-FR')} F CFA.${leaveReason ? ` Raison : ${leaveReason}` : ''}`,
            data: { eventId: id, refundRequestId: refundRequest.id, kind: 'LEAVE_REFUND_REQUEST', screen: 'event-details' },
          })
        } catch (e) { app.log.warn(`Failed to send leave-refund notification: ${e}`) }
      }
      return reply.code(202).send({ refundRequested: true, refundRequestId: refundRequest.id })
    }

    const operations: any[] = []
    const wasConfirmed = booking?.status === 'CONFIRMED'

    if (booking && booking.status === 'CONFIRMED') {
      // Only decrement if booking was CONFIRMED (not a pending request being cancelled)
      operations.push(
        app.prisma.booking.update({
          where: { id: booking.id },
          // leftAt : départ VOLONTAIRE → pourra rejoindre à nouveau (≠ refus de l'organisateur)
          data: { status: 'CANCELLED', leftAt: new Date() },
        })
      )
      operations.push(
        app.prisma.event.update({
          where: { id },
          data: { currentAttendees: { decrement: 1 } },
        })
      )
    } else if (booking && booking.status === 'PENDING') {
      // Pending request: cancel without touching currentAttendees.
      // leftAt : demande retirée par l'utilisateur lui-même → il pourra redemander plus tard.
      operations.push(
        app.prisma.booking.update({
          where: { id: booking.id },
          data: { status: 'CANCELLED', leftAt: new Date() },
        })
      )
    }

    if (event?.conversation?.id) {
      operations.push(
        app.prisma.conversationMember.deleteMany({
          where: { conversationId: event.conversation.id, userId: sub }
        })
      )
    }

    if (operations.length > 0) {
      await app.prisma.$transaction(operations)
    } else if (!booking) {
      return reply.code(404).send({ error: 'Not joined' })
    }

    // L'organisateur est prévenu du départ d'un participant CONFIRMÉ (pas d'un simple retrait de
    // demande). Prénom = 1er mot du nom affiché. L'app traduit le texte (type PARTICIPANT_LEFT).
    if (wasConfirmed && event?.creatorId) {
      try {
        const profile = await app.prisma.profile.findUnique({ where: { userId: sub }, select: { displayName: true } })
        const firstName = (profile?.displayName || '').trim().split(/\s+/)[0] || 'Un participant'
        await createAndSendNotification(app, {
          userId: event.creatorId,
          type: 'PARTICIPANT_LEFT',
          title: '👋 Départ d\'un participant',
          body: `${firstName} a quitté ton événement « ${event.title} ».${leaveReason ? ` Raison : ${leaveReason}` : ''}`,
          data: { eventId: id, firstName, eventTitle: event.title, leaverId: sub, screen: 'event-details', ...(leaveReason ? { reason: leaveReason } : {}) },
        })
      } catch (e) { app.log.warn(`Failed to send participant-left notification: ${e}`) }
    }

    return reply.send({ message: 'Left event' })
  })

  // Get event attendees & contributions (incluant les dons directs et contributions anonymes)
  app.get('/:id/attendees', async (req, reply) => {
    const { id } = req.params as { id: string }
    const { limit = '20', offset = '0' } = req.query as any
    const event = await app.prisma.event.findUnique({
      where: { id },
      select: { creatorId: true, coHostIds: true, isPrivate: true, showParticipants: true },
    })
    if (!event) return reply.code(404).send({ error: 'Event not found' })

    // Appelant (route publique : la connexion est facultative)
    let callerId: string | null = null
    try {
      const decoded: any = await req.jwtVerify()
      callerId = decoded?.sub ?? null
    } catch (_) {}
    const isOrganizer = !!callerId && (event.creatorId === callerId || (event.coHostIds || []).includes(callerId))

    // If private event with hidden participant profiles, only organizer/co-hosts can see the list
    if (event.isPrivate && !event.showParticipants && !isOrganizer) {
      return reply.send({ data: [] })
    }

    const bookings = await app.prisma.booking.findMany({
      where: { eventId: id, status: 'CONFIRMED' },
      include: { 
        user: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
        payoutItems: {
          select: { amountDeducted: true, payoutRequest: { select: { status: true } } }
        },
        // Entrées validées des billets individuels (billetterie) : heure d'entrée côté organisateur
        tickets: { select: { checkedInAt: true } },
      },
      take: Number(limit),
      skip: Number(offset),
    });

    // Contributions anonymes (participants ayant contribué anonymement + dons directs anonymes)
    const anonymousPayments = await app.prisma.payment.findMany({
      where: { eventId: id, status: 'SUCCEEDED', isAnonymous: true },
      include: {
        payoutDirectItems: {
          select: { amountDeducted: true, payoutRequest: { select: { status: true } } }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    // Dons directs non anonymes (sans Booking)
    const directNonAnonPayments = await app.prisma.payment.findMany({
      where: { eventId: id, bookingId: null, status: 'SUCCEEDED', isAnonymous: false },
      include: {
        user: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
        payoutDirectItems: {
          select: { amountDeducted: true, payoutRequest: { select: { status: true } } }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    const attendeesData = bookings.map(b => {
      const deducted = b.payoutItems
        .filter((item: any) => item.payoutRequest.status !== 'REJECTED' && item.payoutRequest.status !== 'CANCELLED')
        .reduce((sum: number, item: any) => sum + item.amountDeducted, 0);
      // SÉCURITÉ : le jeton du billet (contenu du QR) ne doit JAMAIS sortir de cette route publique —
      // avant, `...b` l'exposait et permettait d'entrer avec le billet d'un autre participant.
      const { ticketToken: _ticketToken, checkedInById: _checkedInById, tickets, checkedInAt, ...rest } = b
      // Heure d'entrée (réservation, ou 1er billet individuel validé) : organisateurs uniquement
      const ticketEntries = tickets.map(t => t.checkedInAt).filter((d): d is Date => !!d).sort((x, y) => x.getTime() - y.getTime())
      const entryAt = checkedInAt ?? ticketEntries[0] ?? null
      return {
        ...rest,
        ...(isOrganizer && {
          checkedInAt: entryAt,
          ticketsCount: tickets.length,
          ticketsCheckedIn: ticketEntries.length,
        }),
        remainingAmount: Math.max(0, b.totalPaid - deducted)
      }
    });

    const anonymousData = anonymousPayments.map(p => {
      const deducted = (p.payoutDirectItems || [])
        .filter((item: any) => item.payoutRequest.status !== 'REJECTED' && item.payoutRequest.status !== 'CANCELLED')
        .reduce((sum: number, item: any) => sum + item.amountDeducted, 0);
      return {
        id: `anon-${p.id}`,
        eventId: id,
        status: 'CONFIRMED',
        totalPaid: p.amount,
        remainingAmount: Math.max(0, p.amount - deducted),
        isAnonymous: true,
        createdAt: p.createdAt,
        user: {
          id: null,
          profile: {
            displayName: 'Contribution anonyme',
            username: null,
            avatarUrl: null
          }
        }
      }
    });

    const directNonAnonData = directNonAnonPayments.map(p => {
      const deducted = (p.payoutDirectItems || [])
        .filter((item: any) => item.payoutRequest.status !== 'REJECTED' && item.payoutRequest.status !== 'CANCELLED')
        .reduce((sum: number, item: any) => sum + item.amountDeducted, 0);
      return {
        id: `direct-${p.id}`,
        eventId: id,
        status: 'CONFIRMED',
        totalPaid: p.amount,
        remainingAmount: Math.max(0, p.amount - deducted),
        isAnonymous: false,
        createdAt: p.createdAt,
        user: p.user
      }
    });

    const data = [...attendeesData, ...anonymousData, ...directNonAnonData];

    return reply.send({ data })
  })

  // List pending join requests (organizer/cohost only)
  app.get('/:id/pending-requests', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const event = await app.prisma.event.findUnique({ where: { id }, select: { creatorId: true, coHostIds: true } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    const isOrganizer = event.creatorId === sub || (event.coHostIds || []).includes(sub)
    if (!isOrganizer) return reply.code(403).send({ error: 'Forbidden' })

    const pending = await app.prisma.booking.findMany({
      where: { eventId: id, status: 'PENDING' },
      include: {
        user: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } }
      },
      orderBy: { createdAt: 'asc' },
    })
    return reply.send({ data: pending })
  })

  // Approve a join request (organizer/cohost only)
  app.patch('/:id/bookings/:bookingId/approve', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id, bookingId } = req.params as { id: string; bookingId: string }

    const event = await app.prisma.event.findUnique({ where: { id } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    const isOrganizer = event.creatorId === sub || (event.coHostIds || []).includes(sub)
    if (!isOrganizer) return reply.code(403).send({ error: 'Forbidden' })

    const booking = await app.prisma.booking.findUnique({ where: { id: bookingId } })
    if (!booking || booking.eventId !== id) return reply.code(404).send({ error: 'Booking not found' })
    if (booking.status !== 'PENDING') return reply.code(400).send({ error: 'Request is not pending' })

    // Check capacity with confirmed count — PENDING slots don't count toward maxAttendees
    if (event.maxAttendees) {
      const confirmedCount = await app.prisma.booking.count({
        where: { eventId: id, status: 'CONFIRMED' }
      })
      if (confirmedCount >= event.maxAttendees) {
        return reply.code(400).send({ error: "L'événement est complet — impossible d'approuver cette demande.", code: 'EVENT_FULL' })
      }
    }

    // Approve: if event is paid, set APPROVED (user must pay to be CONFIRMED)
    // If event is free, set directly to CONFIRMED
    const isPaidEvent = (event.price ?? 0) > 0;

    if (isPaidEvent) {
      // Just mark as APPROVED — payment will trigger CONFIRMED
      await app.prisma.booking.update({ where: { id: bookingId }, data: { status: 'APPROVED' } })

      // Notify the requester to proceed with payment
      try {
        await createAndSendNotification(app, {
          userId: booking.userId,
          type: 'JOIN_APPROVED',
          title: '✅ Demande approuvée !',
          body: `Ta demande pour rejoindre "${event.title}" a été approuvée. Finalise ton inscription en effectuant le paiement.`,
          data: { eventId: id, eventTitle: event.title, screen: 'event-details', requiresPayment: 'true' }
        })
      } catch (e) { app.log.warn(`Failed to send approval notification: ${e}`) }
    } else {
      // Free event: confirm directly + increment counter + add to conversation.
      // Passage PENDING → CONFIRMED conditionnel : un double appui (ou deux co-organisateurs en même
      // temps) n'incrémente pas deux fois le compteur de participants.
      const confirmed = await app.prisma.$transaction(async (tx) => {
        const upd = await tx.booking.updateMany({ where: { id: bookingId, status: 'PENDING' }, data: { status: 'CONFIRMED' } })
        if (upd.count === 0) return false
        await tx.event.update({ where: { id }, data: { currentAttendees: { increment: 1 } } })
        return true
      })
      if (!confirmed) return reply.code(400).send({ error: 'Request is not pending' })

      // Billet d'accès généré immédiatement (QR unique), avant la notification « votre billet est prêt »
      let ticketToken: string | null = null
      try { ticketToken = await ensureTicketToken(app.prisma, bookingId) } catch (e) { app.log.warn(`Failed to create ticket token on approval: ${e}`) }

      // Add to event conversation (only now — not during the request)
      try {
        const conversation = await app.prisma.conversation.findUnique({ where: { eventId: id } })
        if (conversation) {
          await app.prisma.conversationMember.upsert({
            where: { conversationId_userId: { conversationId: conversation.id, userId: booking.userId } },
            create: { conversationId: conversation.id, userId: booking.userId },
            update: {},
          })
        }
      } catch (e) { app.log.warn(`Failed to add approved user to conversation: ${e}`) }

      // Notify the requester
      try {
        await createAndSendNotification(app, {
          userId: booking.userId,
          type: 'JOIN_APPROVED',
          title: '✅ Demande acceptée !',
          // Texte traduit côté app (lib/notification-text.ts) d'après data.eventTitle ; celui-ci sert au push natif
          body: `Ta demande pour ${event.title} a été acceptée ! Ton billet est disponible.`,
          data: { eventId: id, eventTitle: event.title, ticketReady: 'true', screen: 'event-details' }
        })
      } catch (e) { app.log.warn(`Failed to send approval notification: ${e}`) }
      // Billet d'accès émis (réservation CONFIRMED) : avertissement « QR code personnel »
      await notifyAccessTicketIssued(app, { userId: booking.userId, eventId: id, eventTitle: event.title, bookingId })

      // Billet par e-mail, comme pour un événement gratuit rejoint sans approbation
      if (ticketToken) {
        try {
          const approvedUser = await app.prisma.user.findUnique({ where: { id: booking.userId }, select: { email: true } })
          if (approvedUser?.email) {
            const approvedProfile = await app.prisma.profile.findUnique({ where: { userId: booking.userId }, select: { displayName: true } })
            await new EmailService().sendTicketEmail({
              to: approvedUser.email,
              userName: approvedProfile?.displayName || 'Cher utilisateur',
              eventName: event.title,
              eventDate: event.startAt,
              location: event.address || event.city || 'Lieu non spécifié',
              bookingId,
              ticketToken,
              price: 0,
              quantity: 1,
              coverImage: event.coverUrl || undefined,
            })
          }
        } catch (err) {
          app.log.error(`Failed to send ticket email after approval for booking ${bookingId}: ${err}`)
        }
      }
    } // end else (free event)

    return reply.send({ message: 'Request approved' })
  })


  // Reject a join request (organizer/cohost only)
  app.patch('/:id/bookings/:bookingId/reject', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id, bookingId } = req.params as { id: string; bookingId: string }

    const event = await app.prisma.event.findUnique({ where: { id }, select: { creatorId: true, coHostIds: true, title: true } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    const isOrganizer = event.creatorId === sub || (event.coHostIds || []).includes(sub)
    if (!isOrganizer) return reply.code(403).send({ error: 'Forbidden' })

    const booking = await app.prisma.booking.findUnique({ where: { id: bookingId } })
    if (!booking || booking.eventId !== id) return reply.code(404).send({ error: 'Booking not found' })
    if (booking.status !== 'PENDING') return reply.code(400).send({ error: 'Request is not pending' })

    // Reject: set CANCELLED — currentAttendees was never incremented for PENDING, so no decrement needed
    await app.prisma.booking.update({ where: { id: bookingId }, data: { status: 'CANCELLED' } })

    // Notify the requester
    try {
      await createAndSendNotification(app, {
        userId: booking.userId,
        type: 'JOIN_REJECTED',
        title: '❌ Demande refusée',
        body: `Ta demande pour rejoindre "${event.title}" n'a pas été approuvée.`,
        data: { eventId: id, screen: 'event-details' }
      })
    } catch (e) { app.log.warn(`Failed to send rejection notification: ${e}`) }

    return reply.send({ message: 'Request rejected' })
  })

  // ── Billets ─────────────────────────────────────────────────────────────────

  // Image PNG du QR d'un billet (utilisée dans l'e-mail). Publique : le jeton de 256 bits EST le secret,
  // et l'image ne fait que l'encoder. Générée par notre API — aucun service tiers ne voit le jeton.
  app.get('/tickets/qr/:file', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { file } = req.params as { file: string }
    const token = parseTicketPayload(file.replace(/\.png$/, ''))
    if (!token) return reply.code(404).send({ error: 'Not found' })
    // Billet individuel (billetterie) ou ancien billet porté par la réservation
    const exists =
      (await app.prisma.ticket.findUnique({ where: { ticketToken: token }, select: { id: true } })) ??
      (await app.prisma.booking.findUnique({ where: { ticketToken: token }, select: { id: true } }))
    if (!exists) return reply.code(404).send({ error: 'Not found' })
    const png = await ticketQrPng(token)
    return reply
      .header('Content-Type', 'image/png')
      .header('Cache-Control', 'private, max-age=86400')
      .send(png)
  })

  // « Mon billet » : QR du participant connecté pour cet événement (réservation CONFIRMED uniquement)
  app.get('/:id/my-ticket', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const booking = await app.prisma.booking.findUnique({
      where: { userId_eventId: { userId: sub, eventId: id } },
      select: {
        id: true, status: true, checkedInAt: true, _count: { select: { tickets: true } },
        event: { select: { price: true, poolTarget: true } },
      },
    })
    if (!booking || booking.status !== 'CONFIRMED') {
      return reply.code(404).send({ error: 'Aucun billet confirmé pour cet événement.', code: 'NO_TICKET' })
    }
    // Commande de billetterie : les billets individuels (GET /events/:id/my-tickets) sont les SEULS valables.
    // Ne jamais générer de QR au niveau de la réservation (ce serait une entrée en plus).
    if (booking._count.tickets > 0) {
      return reply.code(409).send({ error: 'Utilisez vos billets individuels.', code: 'USE_TICKETS' })
    }
    const token = await ensureTicketToken(app.prisma, booking.id)
    // Prix d'ENTRÉE affiché sur le billet : 0 = « Gratuit ». Une cagnotte n'est pas un droit
    // d'entrée (gestion commune des fonds) → billet gratuit, même si le participant a contribué.
    const hasPool = (booking.event?.poolTarget ?? 0) > 0
    const entryPrice = hasPool ? 0 : Math.max(0, Math.round(booking.event?.price ?? 0))
    return reply.send({
      bookingRef: booking.id.slice(-8).toUpperCase(),
      qrPayload: ticketQrPayload(token),
      checkedInAt: booking.checkedInAt,
      price: entryPrice,
    })
  })

  // Validation à l'entrée — créateur et co-organisateurs uniquement (403 sinon).
  // 1er scan : 200 + participant. 2e scan : 409 « Billet déjà validé » + heure du 1er scan.
  app.post('/:id/tickets/check-in', {
    preHandler: [app.authenticate],
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { qr } = (req.body ?? {}) as { qr?: string }
    const result = await checkInTicket(app.prisma, id, sub, qr)
    return reply.code(result.status).send(result.body)
  })

  // Récapitulatif d'entrée d'un participant (heure, billet / moyen de validation, qui a validé).
  // CONFIDENTIEL : créateur et co-organisateurs uniquement (403 pour les participants).
  app.get('/:id/attendees/:userId/entry', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id, userId } = req.params as { id: string; userId: string }
    const event = await app.prisma.event.findUnique({ where: { id }, select: { creatorId: true, coHostIds: true } })
    if (!event) return reply.code(404).send({ error: 'Événement introuvable.', code: 'EVENT_NOT_FOUND' })
    if (!canCheckIn(event, sub)) {
      return reply.code(403).send({ error: 'Réservé à l\'organisateur et aux co-organisateurs.', code: 'ENTRY_FORBIDDEN' })
    }

    const booking = await app.prisma.booking.findFirst({
      where: { eventId: id, userId, status: 'CONFIRMED' },
      orderBy: { createdAt: 'desc' },
      select: {
        checkedInAt: true, checkedInById: true, checkInMethod: true,
        tickets: {
          select: { tierName: true, price: true, checkedInAt: true, checkedInById: true, checkInMethod: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    })
    if (!booking) return reply.code(404).send({ error: 'Participation introuvable.', code: 'BOOKING_NOT_FOUND' })

    // Billetterie : une entrée par billet individuel ; sinon le billet unique de la réservation
    const rawEntries = booking.tickets.length > 0
      ? booking.tickets.map((t) => ({ ticketLabel: t.tierName as string | null, price: t.price as number | null, checkedInAt: t.checkedInAt, checkedInById: t.checkedInById, method: t.checkInMethod }))
      : [{ ticketLabel: null, price: null, checkedInAt: booking.checkedInAt, checkedInById: booking.checkedInById, method: booking.checkInMethod }]

    const validatorIds = [...new Set(rawEntries.map((e) => e.checkedInById).filter((v): v is string => !!v))]
    const profiles = validatorIds.length
      ? await app.prisma.profile.findMany({ where: { userId: { in: validatorIds } }, select: { userId: true, displayName: true, username: true } })
      : []
    const nameById = new Map(profiles.map((p) => [p.userId, p.displayName || p.username || null]))
    const roleOf = (uid: string): 'ORGANIZER' | 'CO_HOST' | null =>
      uid === event.creatorId ? 'ORGANIZER' : (event.coHostIds || []).includes(uid) ? 'CO_HOST' : null

    return reply.send({
      data: {
        entries: rawEntries.map((e) => ({
          ticketLabel: e.ticketLabel,
          price: e.price,
          checkedInAt: e.checkedInAt,
          method: e.method === 'QR' || e.method === 'CODE' ? e.method : null,
          validatedBy: e.checkedInById
            ? { name: nameById.get(e.checkedInById) ?? null, role: roleOf(e.checkedInById) }
            : null,
        })),
      },
    })
  })

  // Retrait d'un participant par l'organisateur / un co-organisateur.
  //  - participation gratuite : retrait direct (motif facultatif) ;
  //  - participation PAYÉE (prix, billets, cagnotte) : motif obligatoire + demande de remboursement
  //    ouverte automatiquement (origine ORGANIZER_REMOVAL), visible et traitée par l'admin —
  //    aucun retrait payant ne peut se faire sans remboursement.
  app.post('/:id/attendees/:userId/remove', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id, userId } = req.params as { id: string; userId: string }
    const parsedBody = z.object({ reason: z.string().trim().max(500).optional() }).safeParse(req.body ?? {})
    if (!parsedBody.success) return reply.code(400).send({ error: parsedBody.error.message, code: 'INVALID_BODY' })
    const reason = parsedBody.data.reason ?? ''

    const event = await app.prisma.event.findUnique({
      where: { id },
      select: { id: true, title: true, creatorId: true, coHostIds: true, conversation: { select: { id: true } } },
    })
    if (!event) return reply.code(404).send({ error: 'Événement introuvable.', code: 'EVENT_NOT_FOUND' })
    if (!canCheckIn(event, sub)) {
      return reply.code(403).send({ error: 'Seuls l\'organisateur et les co-organisateurs peuvent retirer un participant.', code: 'REMOVE_FORBIDDEN' })
    }
    if (userId === event.creatorId) return reply.code(400).send({ error: 'L\'organisateur ne peut pas être retiré.', code: 'CANNOT_REMOVE_ORGANIZER' })
    if (userId === sub) return reply.code(400).send({ error: 'Utilise « Quitter l\'événement ».', code: 'CANNOT_REMOVE_SELF' })
    if ((event.coHostIds || []).includes(userId) && sub !== event.creatorId) {
      return reply.code(403).send({ error: 'Seul l\'organisateur peut retirer un co-organisateur.', code: 'COHOST_REMOVAL_FORBIDDEN' })
    }

    const booking = await app.prisma.booking.findUnique({
      where: { userId_eventId: { userId, eventId: id } },
      include: { tickets: { select: { price: true } }, _count: { select: { payments: { where: { status: 'SUCCEEDED' } } } } },
    })
    if (!booking || booking.status !== 'CONFIRMED') {
      return reply.code(404).send({ error: 'Cette personne ne participe pas à l\'événement.', code: 'NOT_A_PARTICIPANT' })
    }
    const paid = paidParticipation(booking)
    if (paid.isPaid && reason.length < 10) {
      return reply.code(400).send({
        error: 'Participation payée : indique le motif du retrait (10 caractères minimum). Un remboursement sera ouvert.',
        code: 'REMOVAL_REASON_REQUIRED',
      })
    }

    const outcome = await app.prisma.$transaction(async (tx) => {
      // Conditionnel : deux retraits simultanés ne décomptent qu'une place
      const { count } = await tx.booking.updateMany({
        where: { id: booking.id, status: 'CONFIRMED' },
        // leftAt null : retrait par l'organisateur (≠ départ volontaire) → ne peut pas rejoindre seul
        data: { status: 'CANCELLED', leftAt: null },
      })
      if (count === 0) return { removed: false as const }
      await tx.event.update({ where: { id }, data: { currentAttendees: { decrement: 1 } } })
      if (event.conversation?.id) {
        await tx.conversationMember.deleteMany({ where: { conversationId: event.conversation.id, userId } })
      }
      const refundRequest = paid.isPaid
        ? await tx.participantRefundRequest.create({
            data: {
              userId, eventId: id, bookingId: booking.id, amount: paid.amount,
              reason: `Retrait par l'organisateur : ${reason}`,
              origin: 'ORGANIZER_REMOVAL', initiatorId: sub,
            },
            select: { id: true },
          })
        : null
      return { removed: true as const, refundRequestId: refundRequest?.id ?? null }
    })
    if (!outcome.removed) return reply.code(409).send({ error: 'Participant déjà retiré.', code: 'ALREADY_REMOVED' })

    await writeAuditLog(app.prisma, {
      actorId: sub,
      actorRole: sub === event.creatorId ? 'ORGANIZER' : 'CO_HOST',
      action: 'PARTICIPANT_REMOVED',
      targetType: 'booking',
      targetId: booking.id,
      eventId: id,
      amount: paid.isPaid ? paid.amount : undefined,
      comment: reason || undefined,
      newValue: { removedUserId: userId, refundRequestId: outcome.refundRequestId },
      ipAddress: req.ip,
    })

    try {
      await createAndSendNotification(app, {
        userId,
        type: 'SYSTEM',
        title: '🚪 Retrait d\'un événement',
        body: paid.isPaid
          ? `Tu as été retiré de « ${event.title} ». Motif : ${reason}. Une demande de remboursement de ${paid.amount.toLocaleString('fr-FR')} F CFA a été ouverte et sera traitée par l'équipe Let's Out.`
          : `Tu as été retiré de « ${event.title} »${reason ? `. Motif : ${reason}` : ''}.`,
        data: { eventId: id, kind: 'REMOVED_FROM_EVENT', screen: 'event-details', ...(outcome.refundRequestId ? { refundRequestId: outcome.refundRequestId } : {}) },
      })
      if (paid.isPaid) {
        const admins = await app.prisma.user.findMany({ where: { role: 'ADMIN', deletedAt: null }, select: { id: true } })
        await createAndSendNotificationMany(app, admins.map((a) => ({
          userId: a.id,
          type: 'SYSTEM',
          title: '💸 Remboursement à traiter',
          body: `Un participant payant (${paid.amount.toLocaleString('fr-FR')} F CFA) a été retiré de « ${event.title} ». Motif : ${reason}`,
          data: { eventId: id, kind: 'REFUND_TO_PROCESS', refundRequestId: outcome.refundRequestId ?? '', screen: 'admin-refunds' },
        })))
      }
    } catch (e) { app.log.warn(`[remove participant] notification non envoyée: ${e}`) }

    return reply.send({ removed: true, refundRequestId: outcome.refundRequestId })
  })

  // Join private event via code (QR scan)
  app.post('/join-by-code/:code', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { code } = req.params as { code: string }

    // SÉCURITÉ : un événement PRIVÉ ne se rejoint qu'avec son code exact. Le début de l'identifiant
    // (liens de partage /event/join/<5 caractères>) ne vaut que pour les événements PUBLICS : sinon,
    // n'importe qui ayant le lien /events/<id> d'un événement privé pouvait le rejoindre sans code.
    // Même résolution que l'aperçu de partage (share.routes) : toujours le même événement
    const found = await findEventByShareCode(app.prisma, code, { id: true })
    const event = found ? await app.prisma.event.findUnique({ where: { id: found.id } }) : null
    if (!event) return reply.code(404).send({ error: 'Code invalide ou événement introuvable' })
    if (event.status === 'CANCELLED') return reply.code(400).send({ error: "Cet événement a été annulé." })

    // Auto-publish private events that were created in DRAFT if they don't have unverified financial obligations
    if (event.status === 'DRAFT') {
      const hasFinancialFeature = (event.price && event.price > 0) || (event.poolTarget && event.poolTarget > 0)
      if (!hasFinancialFeature) {
        await app.prisma.event.update({
          where: { id: event.id },
          data: { status: 'PUBLISHED' },
        })
        event.status = 'PUBLISHED'
      } else {
        return reply.code(400).send({ error: "Cet événement n'a pas encore été publié par l'organisateur. Réessayez dans quelques instants." })
      }
    }
    if (event.status !== 'PUBLISHED') return reply.code(400).send({ error: "Cet événement n'est plus disponible." })

    // Block the creator and co-hosts from joining their own event
    if (event.creatorId === sub || (event.coHostIds && event.coHostIds.includes(sub))) {
      return reply.send({ event, alreadyJoined: true, isOrganizer: true })
    }

    if (event.maxAttendees && event.currentAttendees >= event.maxAttendees) {
      return reply.code(400).send({ error: 'Événement complet' })
    }

    const existing = await app.prisma.booking.findUnique({
      where: { userId_eventId: { userId: sub, eventId: event.id } },
    })
    if (existing) return reply.send({ event, alreadyJoined: true })

    // Restriction de genre (même règle que le join classique et le paiement)
    const genderDenied = await eventGenderDenial(app.prisma, sub, event.genderRestriction)
    if (genderDenied) return reply.code(genderDenied.status).send(genderDenied.body)

    if (event.price > 0) {
      // Return event info for the user to proceed to payment
      return reply.send({ event, requiresPayment: true })
    }

    const [booking] = await app.prisma.$transaction([
      app.prisma.booking.create({ data: { userId: sub, eventId: event.id, status: 'CONFIRMED' } }),
      app.prisma.event.update({ where: { id: event.id }, data: { currentAttendees: { increment: 1 } } }),
    ])

    // Add to event conversation
    try {
      const conv = await app.prisma.conversation.findUnique({ where: { eventId: event.id } })
      if (conv) {
        await app.prisma.conversationMember.upsert({
          where: { conversationId_userId: { conversationId: conv.id, userId: sub } },
          create: { conversationId: conv.id, userId: sub },
          update: {},
        })
      }
    } catch (e) { app.log.warn(`Failed to add to conversation: ${e}`) }

    // Notify creator
    try {
      const userProfile = await app.prisma.profile.findUnique({ where: { userId: sub } })
      const userName = userProfile?.displayName || 'Quelqu\'un'
      await createAndSendNotification(app, {
        userId: event.creatorId,
        type: 'JOIN_CONFIRMED',
        title: '🔐 Nouveau Outster (privé)',
        body: `${userName} a rejoint "${event.title}" via le code privé.`,
        data: { eventId: event.id, bookingId: booking.id, joinerId: sub, screen: 'event-details' }
      })
    } catch (e) { app.log.warn(`Failed to send notification: ${e}`) }

    return reply.code(201).send({ event, booking, joined: true })
  })


  // ── Invite friends to an event ──────────────────────────────────────────────
  app.post('/:id/invite', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { userIds } = req.body as { userIds: string[] }

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return reply.code(400).send({ error: 'userIds must be a non-empty array' })
    }

    const event = await app.prisma.event.findUnique({ where: { id } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })

    // If private event, verify sharing/invitation permission
    if (event.isPrivate) {
      const isOrganizer = event.creatorId === sub || (event.coHostIds || []).includes(sub)
      if (!isOrganizer) {
        if (!event.allowGuestShare) {
          return reply.code(403).send({ error: "L'organisateur n'a pas autorisé les invitations pour cet événement privé." })
        }
        const hasJoined = await app.prisma.booking.findFirst({
          where: { eventId: id, userId: sub, status: 'CONFIRMED' }
        })
        if (!hasJoined) {
          return reply.code(403).send({ error: "Vous devez d'abord rejoindre l'événement privé pour pouvoir inviter d'autres personnes." })
        }
      }
    }

    const senderProfile = await app.prisma.profile.findUnique({ where: { userId: sub } })
    const senderName = senderProfile?.displayName || 'Quelqu\'un'

    // Send invitations to each user (skip if already joined)
    const validUserIds = userIds.filter((uid) => uid !== sub)
    await createAndSendNotificationMany(
      app,
      validUserIds.map((uid) => ({
        userId: uid,
        type: 'EVENT_INVITE',
        title: '🎟️ Invitation reçue !',
        body: `"${senderName}" t'a invité à participer à l'événement "${event.title}". Rejoins-nous vite pour réserver ta place !`,
        data: { eventId: id, inviterId: sub, screen: 'event-details' },
      }))
    )

    return reply.send({ success: true, invited: validUserIds.length })
  })

  // ── Reviews ─────────────────────────────────────────────────────────────────
  app.post('/:id/reviews', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { rating, punctualityRating, attitudeRating, reliabilityRating, comment } = req.body as { rating: number; punctualityRating?: number; attitudeRating?: number; reliabilityRating?: number; comment?: string }

    if (rating < 1 || rating > 5) {
      return reply.code(400).send({ error: 'Rating must be between 1 and 5' })
    }

    const event = await app.prisma.event.findUnique({ where: { id } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })

    const hasJoined = await app.prisma.booking.findFirst({
      where: { eventId: id, userId: sub, status: { not: 'CANCELLED' } },
    })
    if (!hasJoined) return reply.code(403).send({ error: 'You must join the event to review it' })

    const existingReview = await app.prisma.review.findUnique({
      where: { userId_eventId: { userId: sub, eventId: id } },
    })
    if (existingReview) return reply.code(400).send({ error: 'You have already reviewed this event' })

    const review = await app.prisma.review.create({
      data: { userId: sub, eventId: id, rating, punctualityRating, attitudeRating, reliabilityRating, comment },
    })

    // Compute Badges for Organizer
    const creatorId = event.creatorId;
    if (creatorId) {
      const { assignBadgeByName } = await import('../../services/badge.service')
      const allReviewsForCreator = await app.prisma.review.findMany({
        where: { event: { creatorId: creatorId } },
      });

      if (allReviewsForCreator.length >= 3) {
        const punctReviews = allReviewsForCreator.filter(r => r.punctualityRating !== null && r.punctualityRating !== undefined);
        const avgPunctuality = punctReviews.length > 0 ? punctReviews.reduce((acc, r) => acc + (r.punctualityRating || 0), 0) / punctReviews.length : 0;
        
        const attReviews = allReviewsForCreator.filter(r => r.attitudeRating !== null && r.attitudeRating !== undefined);
        const avgAttitude = attReviews.length > 0 ? attReviews.reduce((acc, r) => acc + (r.attitudeRating || 0), 0) / attReviews.length : 0;
        
        const relReviews = allReviewsForCreator.filter(r => r.reliabilityRating !== null && r.reliabilityRating !== undefined);
        const avgReliability = relReviews.length > 0 ? relReviews.reduce((acc, r) => acc + (r.reliabilityRating || 0), 0) / relReviews.length : 0;

        const assignBadge = async (badgeName: string) => {
          const success = await assignBadgeByName(app.prisma, creatorId, badgeName);
          if (success) {
            // Notify the creator
            await createAndSendNotification(app, {
              userId: creatorId,
              type: 'NEW_BADGE',
              title: 'Nouveau Badge Débloqué ! 🏅',
              body: `Félicitations, tu as obtenu le badge "${badgeName}" grâce à tes excellentes évaluations !`,
              data: { badgeName }
            });
          }
        };

        if (avgPunctuality >= 4.5) await assignBadge('Ponctuel');
        if (avgAttitude >= 4.5) await assignBadge('Accueillant');
        if (avgReliability >= 4.5) await assignBadge('Fiable');
        
        if (allReviewsForCreator.length >= 5) {
          const avgOverall = allReviewsForCreator.reduce((acc, r) => acc + r.rating, 0) / allReviewsForCreator.length;
          if (avgOverall >= 4.5) await assignBadge('Top Org.');
        }
      }

      await createAndSendNotification(app, {
        userId: creatorId,
        type: 'SYSTEM',
        title: 'Nouvel avis reçu 📝',
        body: `Un participant a évalué ton événement "${event.title}".`,
        data: { eventId: id, screen: 'event-details' }
      });
    }

    return reply.status(201).send({ data: review })
  })

  app.get('/:id/reviews', async (req, reply) => {
    const { id } = req.params as { id: string }

    const reviews = await app.prisma.review.findMany({
      where: { eventId: id },
      include: {
        user: { select: { id: true, profile: { select: { displayName: true, avatarUrl: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    })

    const averageRating = reviews.length > 0
      ? reviews.reduce((acc, r) => acc + r.rating, 0) / reviews.length
      : 0

    return reply.send({ data: reviews, meta: { total: reviews.length, averageRating } })
  })

  // ── Reactions ──────────────────────────────────────────────────────────────
  app.post('/:id/reactions', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { id: eventId } = req.params as { id: string }
    const { emoji } = req.body as { emoji: string }

    const allowedEmojis = ['❤️', '🔥', '😍', '👀', '🎉']
    if (!allowedEmojis.includes(emoji)) {
      return reply.code(400).send({ error: 'Emoji non autorisé' })
    }

    try {
      const existing = await app.prisma.eventReaction.findUnique({
        where: { userId_eventId: { userId, eventId } }
      })

      if (existing) {
        if (existing.emoji === emoji) {
          // Même emoji → on retire (toggle off)
          await app.prisma.eventReaction.delete({ where: { id: existing.id } })
          req.log.info({ reactionId: existing.id, eventId, userId, emoji, action: 'removed' }, '[REACTION] Reaction removed')
          return reply.send({ success: true, action: 'removed' })
        } else {
          const updated = await app.prisma.eventReaction.update({
            where: { id: existing.id },
            data: { emoji }
          })
          req.log.info({ reactionId: updated.id, eventId, userId, emoji, action: 'updated' }, '[REACTION] Reaction updated')
          return reply.send({ success: true, action: 'updated', data: updated })
        }
      } else {
        const reaction = await app.prisma.eventReaction.create({
          data: { userId, eventId, emoji }
        })
        req.log.info({ reactionId: reaction.id, eventId, userId, emoji, action: 'added' }, '[REACTION] Reaction created')
        return reply.send({ success: true, action: 'added', data: reaction })
      }
    } catch (err: any) {
      req.log.error(err, 'Failed to process reaction')
      // Filet de sécurité pour les race conditions (double tap)
      if (err?.code === 'P2002') {
        req.log.info('Idempotent success: reaction already exists (P2002)')
        return reply.send({ success: true, action: 'added' })
      }
      if (err?.code === 'P2025') {
        req.log.info('Idempotent success: reaction already deleted (P2025)')
        return reply.send({ success: true, action: 'removed' })
      }
      // P2021 = table does not exist (missing migration)
      if (err?.code === 'P2021') {
        return reply.code(503).send({ success: false, action: 'error', error: 'La table des réactions est manquante en base — migration non appliquée.' })
      }
      return reply.code(500).send({ success: false, action: 'error', data: null })
    }
  })

  app.get('/:id/reactions', async (req, reply) => {
    const { id: eventId } = req.params as { id: string }

    try {
      const reactions = await app.prisma.eventReaction.findMany({
        where: {
          eventId,
          // Exclude reactions from deleted accounts
          user: { deletedAt: null, isActive: true },
        },
        include: { user: { select: PUBLIC_USER_SELECT } }
      })

      const grouped = reactions.reduce((acc: any, r: any) => {
        if (!acc[r.emoji]) acc[r.emoji] = { count: 0, users: [] }
        acc[r.emoji].count++
        acc[r.emoji].users.push(r.user)
        return acc
      }, {})

      return reply.send({ data: grouped })
    } catch (err: any) {
      req.log.error(err, 'Failed to fetch reactions')
      // Return empty data gracefully so the UI doesn't crash, but log the real error
      return reply.send({ data: {}, _error: err?.code ?? 'UNKNOWN' })
    }
  })

  // ── Comments ───────────────────────────────────────────────────────────────
  app.post('/:id/comments', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { id: eventId } = req.params as { id: string }
    const { content } = req.body as { content: string }

    if (!content?.trim()) {
      return reply.code(400).send({ error: 'Commentaire vide' })
    }

    const comment = await app.prisma.eventComment.create({
      data: { userId, eventId, content: content.trim() },
      include: { user: { select: PUBLIC_USER_SELECT } }
    })
    return reply.send({ data: comment })
  })

  app.get('/:id/comments', async (req, reply) => {
    const { id: eventId } = req.params as { id: string }
    const comments = await app.prisma.eventComment.findMany({
      where: {
        eventId,
        // Exclude comments from deleted accounts
        user: { deletedAt: null, isActive: true },
      },
      orderBy: { createdAt: 'desc' },
      include: { user: { select: PUBLIC_USER_SELECT } }
    })
    return reply.send({ data: comments })
  })

  app.delete('/:id/comments/:commentId', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { id: eventId, commentId } = req.params as { id: string; commentId: string }

    const comment = await app.prisma.eventComment.findUnique({ where: { id: commentId } })
    if (!comment || comment.eventId !== eventId) return reply.code(404).send({ error: 'Commentaire introuvable' })

    const event = await app.prisma.event.findUnique({ where: { id: eventId }, select: { creatorId: true, coHostIds: true } })
    const isOwner = comment.userId === userId
    const isOrganizer = event?.creatorId === userId || (event?.coHostIds || []).includes(userId)

    if (!isOwner && !isOrganizer) return reply.code(403).send({ error: 'Non autorisé' })

    try {
      await app.prisma.eventComment.delete({ where: { id: commentId } })
      return reply.send({ success: true, action: 'deleted' })
    } catch (err: any) {
      if (err?.code === 'P2025') {
        // Déjà supprimé : succès idempotent
        return reply.send({ success: true, action: 'deleted' })
      }
      req.log.error(err, 'Failed to delete comment')
      return reply.code(500).send({ error: 'Erreur lors de la suppression du commentaire' })
    }
  })

  // ── Media (Feed) ───────────────────────────────────────────────────────────
  app.get('/feed/media', async (_req, reply) => {
    const medias = await app.prisma.eventMedia.findMany({
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: {
        user: { select: PUBLIC_USER_SELECT },
        event: { select: { id: true, title: true, coverUrl: true } }
      }
    })
    return reply.send({ data: medias })
  })

  app.post('/:id/media', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { id: eventId } = req.params as { id: string }

    let url: string | null = null
    let type = 'image'

    try {
      for await (const partRaw of req.parts()) {
        const part = partRaw as any
        if (!part.file) continue

        const filename = `${eventId}-${Date.now()}-${part.filename}`
        const folder = `events/medias/${eventId}`
        
        if (part.mimetype.startsWith('video/')) type = 'video'
        else if (part.mimetype.startsWith('image/')) type = 'image'
        else return reply.code(400).send({ error: 'Format non supporté' })

        const buffer = await part.toBuffer()
        url = await uploadBufferToCloudinary(buffer, folder, filename)
        break
      }

      if (!url) return reply.code(400).send({ error: 'Aucun fichier' })

      const media = await app.prisma.eventMedia.create({
        data: { eventId, uploadedBy: userId, type, url },
        include: { user: { select: PUBLIC_USER_SELECT } }
      })

      return reply.send({ data: media })
    } catch (err) {
      console.error('Media upload error', err)
      return reply.code(500).send({ error: 'Upload failed' })
    }
  })

  // ── Report an event ────────────────────────────────────────────────────────
  app.post('/:id/report', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { id: eventId } = req.params as { id: string }
    // Motif validé (avant : motif libre → erreur 500 si inconnu)
    const parsed = reportBodySchema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message, code: 'INVALID_REPORT' })

    const event = await app.prisma.event.findUnique({ where: { id: eventId }, select: { id: true, creatorId: true } })
    if (!event) return reply.code(404).send({ error: 'Event not found' })
    if (event.creatorId === userId) return reply.code(400).send({ error: 'Tu ne peux pas signaler ton propre événement.', code: 'SELF_REPORT' })

    await submitReport(app, {
      reporterId: userId,
      target: { eventId },
      reason: parsed.data.reason,
      description: parsed.data.description,
      source: parsed.data.source ?? 'EVENT',
    })

    return reply.send({ success: true })
  })
}

/**
 * Participation payée (prix, billets ou cagnotte, y compris contribution anonyme) et montant à
 * rembourser : le plus élevé entre le total payé et la somme des billets individuels.
 */
function paidParticipation(booking: { totalPaid: number | null; tickets: Array<{ price: number }>; _count: { payments: number } }): { isPaid: boolean; amount: number } {
  const ticketsTotal = booking.tickets.reduce((sum, t) => sum + (t.price || 0), 0)
  const amount = Math.max(booking.totalPaid ?? 0, ticketsTotal)
  return { isPaid: amount > 0 || booking.tickets.length > 0 || booking._count.payments > 0, amount }
}
