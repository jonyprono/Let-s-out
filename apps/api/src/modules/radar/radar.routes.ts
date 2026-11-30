import { FastifyInstance } from 'fastify'
import { createAndSendNotification } from '../notifications/notifications.routes'
import { getMinSignupAge, ageFromStoredDate, SignupConfigError } from '../../services/signup-policy.service'

// Formule de Haversine pour le calcul de distance en kilomètres
function getDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLon = ((lon2 - lon1) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return R * c
}

// Tranches de proximité génériques (AUCUNE coordonnée exacte ni distance précise au mètre près)
export type ProximityTier = 'IMMEDIATE' | 'UNDER_1KM' | 'UNDER_3KM' | 'UNDER_5KM' | 'UNDER_10KM'

function getProximityInfo(distanceKm: number): { tier: ProximityTier; label: string } {
  if (distanceKm <= 0.5) return { tier: 'IMMEDIATE', label: 'À proximité immédiate' }
  if (distanceKm <= 1.0) return { tier: 'UNDER_1KM', label: "À moins d'1 km" }
  if (distanceKm <= 3.0) return { tier: 'UNDER_3KM', label: "À moins de 3 km" }
  if (distanceKm <= 5.0) return { tier: 'UNDER_5KM', label: 'À moins de 5 km' }
  return { tier: 'UNDER_10KM', label: 'Dans votre zone (moins de 10 km)' }
}

/**
 * Le message saisi avec l'invitation n'était stocké que sur RadarInvite.message :
 * la conversation créée à l'acceptation démarrait vide. On l'insère comme premier
 * vrai message (expéditeur = l'inviteur, horodaté à l'envoi de l'invitation),
 * dans le même `conversation.create` (écriture atomique).
 */
function radarInviteFirstMessage(invite: { senderId: string; message: string | null; createdAt: Date }) {
  const content = invite.message?.trim()
  if (!content) return {}
  return {
    lastMessageAt: new Date(), // remonte la discussion en tête de liste dès l'acceptation
    messages: {
      create: [{ senderId: invite.senderId, type: 'TEXT' as const, content, createdAt: invite.createdAt }],
    },
  }
}

// Anti-triangulation : mémorisation de l'horodatage de dernière recherche par utilisateur
const lastSearchTimestamps = new Map<string, number>()

// Purge périodique des entrées obsolètes (largement au-delà des 10s de cooldown)
// pour éviter que cette Map ne grossisse indéfiniment en mémoire.
const SEARCH_TIMESTAMP_TTL_MS = 10 * 60 * 1000
setInterval(() => {
  const cutoff = Date.now() - SEARCH_TIMESTAMP_TTL_MS
  for (const [userId, ts] of lastSearchTimestamps) {
    if (ts < cutoff) lastSearchTimestamps.delete(userId)
  }
}, 5 * 60 * 1000).unref()


/**
 * Contrôle d'âge OUT RADAR.
 * - Date de naissance ABSENTE : jamais bloquant (consigne produit : la date ne doit plus empêcher
 *   l'accès ; l'âge est déjà contrôlé à l'inscription). Plus aucune réponse `needsBirthDate`.
 * - Date ENREGISTRÉE montrant un âge < MIN_SIGNUP_AGE : refus maintenu (protection des mineurs :
 *   OUT RADAR rend l'utilisateur localisable par des inconnus à proximité).
 * Retourne la réponse d'erreur à envoyer, ou null si l'accès est autorisé.
 */
async function radarAgeDenial(
  app: FastifyInstance,
  birthDate: Date | null | undefined,
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  if (!birthDate) return null
  let minAge: number
  try {
    minAge = await getMinSignupAge(app.prisma)
  } catch (err) {
    if (err instanceof SignupConfigError) {
      return { status: 503, body: { error: 'OUT RADAR est momentanément indisponible.', code: 'SIGNUP_CONFIG_MISSING' } }
    }
    throw err
  }
  if (ageFromStoredDate(birthDate) < minAge) {
    return {
      status: 403,
      body: { error: `OUT RADAR est réservé aux membres de ${minAge} ans et plus.`, code: 'UNDERAGE', minSignupAge: minAge },
    }
  }
  return null
}

/** Rayons de recherche autorisés (km). 0,5 = 500 m. Le filtre de distance (Haversine) est en km. */
export const RADAR_ALLOWED_RADII_KM = [0.5, 1, 5, 10]

// Types de sorties autorisés
export const RADAR_OUTING_TYPES = [
  'SPONTANEOUS',     // Sortie spontanée
  'RESTAURANT_BAR',   // Restaurant ou bar
  'SPECIFIC_EVENT',   // Événement précis
  'GROUP_ACTIVITY',   // Activité de groupe
] as const

export default async function radarRoutes(app: FastifyInstance) {
  // ── 1. GET /status — Statut de visibilité actuel de l'utilisateur ───────────
  app.get('/status', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }

    const visibility = await app.prisma.radarVisibility.findUnique({
      where: { userId },
    })

    const now = new Date()

    // Si la visibilité est expirée, on purge immédiatement
    if (visibility?.isVisible && visibility.expiresAt && visibility.expiresAt <= now) {
      await app.prisma.radarVisibility.update({
        where: { userId },
        data: {
          isVisible: false,
          latitude: null,
          longitude: null,
          locationUpdatedAt: null,
          expiresAt: null,
        },
      })

      return reply.send({
        data: {
          isVisible: false,
          durationMinutes: visibility.durationMinutes,
          remainingSeconds: 0,
          expiresAt: null,
          outingType: visibility.outingType,
        },
      })
    }

    const remainingSeconds =
      visibility?.isVisible && visibility.expiresAt
        ? Math.max(0, Math.floor((visibility.expiresAt.getTime() - now.getTime()) / 1000))
        : 0

    return reply.send({
      data: {
        isVisible: Boolean(visibility?.isVisible),
        durationMinutes: visibility?.durationMinutes ?? null,
        remainingSeconds,
        expiresAt: visibility?.expiresAt ?? null,
        outingType: visibility?.outingType ?? null,
      },
    })
  })

  // ── 2. POST /visibility — Activer ou désactiver sa visibilité ────────────────
  app.post('/visibility', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { isVisible, durationMinutes, outingType, latitude, longitude } = req.body as {
      isVisible: boolean
      durationMinutes?: 30 | 60 | 180
      outingType?: string
      latitude?: number
      longitude?: number
    }

    // Âge ≥ MIN_SIGNUP_AGE (SystemSetting) seulement si une date est enregistrée ;
    // un compte sans date de naissance n'est plus bloqué (cf. radarAgeDenial).
    const profile = await app.prisma.profile.findUnique({
      where: { userId },
      select: { birthDate: true, kycBirthDate: true },
    })
    const ageDenied = await radarAgeDenial(app, profile?.kycBirthDate || profile?.birthDate)
    if (ageDenied) return reply.code(ageDenied.status).send(ageDenied.body)

    if (isVisible) {
      if (!durationMinutes || ![30, 60, 180].includes(durationMinutes)) {
        return reply.code(400).send({ error: 'La durée de visibilité doit être de 30, 60 ou 180 minutes.' })
      }

      if (
        typeof latitude !== 'number' ||
        typeof longitude !== 'number' ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
      ) {
        return reply.code(400).send({ error: 'Coordonnées de géolocalisation invalides.' })
      }

      const now = new Date()
      const expiresAt = new Date(now.getTime() + durationMinutes * 60 * 1000)

      const updated = await app.prisma.radarVisibility.upsert({
        where: { userId },
        create: {
          userId,
          isVisible: true,
          durationMinutes,
          outingType: outingType || 'SPONTANEOUS',
          latitude,
          longitude,
          activatedAt: now,
          expiresAt,
          locationUpdatedAt: now,
        },
        update: {
          isVisible: true,
          durationMinutes,
          outingType: outingType || 'SPONTANEOUS',
          latitude,
          longitude,
          activatedAt: now,
          expiresAt,
          locationUpdatedAt: now,
        },
      })

      return reply.send({
        data: {
          isVisible: true,
          durationMinutes: updated.durationMinutes,
          expiresAt: updated.expiresAt,
          remainingSeconds: durationMinutes * 60,
          outingType: updated.outingType,
        },
      })
    } else {
      // DÉSACTIVATION IMMÉDIATE : purge intégrale des coordonnées GPS
      await app.prisma.radarVisibility.upsert({
        where: { userId },
        create: {
          userId,
          isVisible: false,
          latitude: null,
          longitude: null,
          locationUpdatedAt: null,
          expiresAt: null,
        },
        update: {
          isVisible: false,
          latitude: null,
          longitude: null,
          locationUpdatedAt: null,
          expiresAt: null,
        },
      })

      return reply.send({
        data: {
          isVisible: false,
          durationMinutes: null,
          remainingSeconds: 0,
          expiresAt: null,
          outingType: null,
        },
      })
    }
  })

  // ── 3. POST /search — Recherche de profils visibles à proximité ─────────────
  app.post('/search', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { latitude, longitude, radiusKm, gender, verifiedOnly, outingType } = req.body as {
      latitude: number
      longitude: number
      radiusKm: number
      gender?: 'ALL' | 'FEMALE' | 'MALE'
      verifiedOnly?: boolean
      outingType?: string
    }

    // 0. Anti-triangulation : limite de 1 recherche toutes les 10 secondes
    const nowMs = Date.now()
    const lastSearch = lastSearchTimestamps.get(userId)
    if (lastSearch && nowMs - lastSearch < 10000) {
      const waitSec = Math.ceil((10000 - (nowMs - lastSearch)) / 1000)
      return reply.code(429).send({
        error: `Pour protéger la communauté, la prochaine recherche sera disponible dans ${waitSec} seconde${waitSec > 1 ? 's' : ''}.`,
      })
    }
    lastSearchTimestamps.set(userId, nowMs)

    // 1. Validation des coordonnées de recherche
    if (
      typeof latitude !== 'number' ||
      typeof longitude !== 'number' ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return reply.code(400).send({ error: 'Position actuelle requise pour effectuer une recherche.' })
    }

    // 2. Validation du rayon (liste fermée : 500 m, 1, 5, 10 km)
    if (!RADAR_ALLOWED_RADII_KM.includes(radiusKm)) {
      return reply.code(400).send({ error: 'Le rayon doit être de 500 m, 1 km, 5 km ou 10 km.' })
    }

    // 3. Âge du chercheur ≥ MIN_SIGNUP_AGE
    const userProfile = await app.prisma.profile.findUnique({
      where: { userId },
      select: { birthDate: true, kycBirthDate: true, kycStatus: true },
    })
    const ageDenied = await radarAgeDenial(app, userProfile?.kycBirthDate || userProfile?.birthDate)
    if (ageDenied) return reply.code(ageDenied.status).send(ageDenied.body)
    const minAge = await getMinSignupAge(app.prisma)
    // Filtre « Profils vérifiés uniquement » réservé aux comptes eux-mêmes vérifiés (KYC) : pour un
    // compte non vérifié (ancienne version de l'app), le filtre est simplement ignoré.
    const applyVerifiedOnly = !!verifiedOnly && userProfile?.kycStatus === 'verified'

    const now = new Date()

    // 4. Récupérer les utilisateurs bloqués (mutuel)
    const blocks = await app.prisma.userBlock.findMany({
      where: {
        OR: [{ blockerId: userId }, { blockedId: userId }],
      },
      select: { blockerId: true, blockedId: true },
    })

    const blockedUserIds = new Set<string>()
    for (const b of blocks) {
      if (b.blockerId === userId) blockedUserIds.add(b.blockedId)
      if (b.blockedId === userId) blockedUserIds.add(b.blockerId)
    }

    // 5. Récupérer les invitations récentes avec chaque utilisateur (pour état)
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000)
    const recentInvites = await app.prisma.radarInvite.findMany({
      where: {
        OR: [
          { senderId: userId, createdAt: { gte: oneDayAgo } },
          { receiverId: userId, createdAt: { gte: oneDayAgo } },
        ],
      },
      select: { id: true, senderId: true, receiverId: true, status: true, createdAt: true },
    })

    // 6. Requête des profils visibles actifs (candidats)
    // Pré-filtre géographique : seuls les profils dans le carré englobant le cercle de recherche
    // sont lus. Sans lui, la limite `take` s'appliquait à TOUS les profils visibles du pays (dans
    // un ordre quelconque) : au-delà de 100 profils visibles, des personnes toutes proches
    // pouvaient ne jamais apparaître. La distance exacte (Haversine) est vérifiée ensuite.
    const latDelta = radiusKm / 111.32
    const lonDelta = radiusKm / (111.32 * Math.max(Math.cos((latitude * Math.PI) / 180), 0.01))
    const candidates = await app.prisma.radarVisibility.findMany({
      where: {
        isVisible: true,
        expiresAt: { gt: now },
        latitude: { gte: latitude - latDelta, lte: latitude + latDelta },
        longitude: { gte: longitude - lonDelta, lte: longitude + lonDelta },
        userId: {
          not: userId,
          ...(blockedUserIds.size > 0 ? { notIn: Array.from(blockedUserIds) } : {}),
        },
        user: {
          isBanned: false,
          deletedAt: null,
          isActive: true,
        },
      },
      include: {
        user: {
          select: {
            id: true,
            isVerified: true,
            profile: {
              select: {
                displayName: true,
                username: true,
                avatarUrl: true,
                gender: true,
                kycStatus: true,
                birthDate: true,
                kycBirthDate: true,
              },
            },
          },
        },
      },
      // Profils dont la position est la plus récente d'abord ; limite haute avant le calcul exact
      orderBy: { locationUpdatedAt: 'desc' },
      take: 300,
    })

    // 7. Filtrage côté serveur (Distance Haversine + Filtres combinés stricts)
    const results: Array<{
      id: string
      displayName: string
      username: string
      avatarUrl: string | null
      isVerified: boolean
      gender: string | null
      outingType: string | null
      proximityTier: ProximityTier
      proximity: string
      inviteStatus: 'PENDING' | 'ACCEPTED' | 'DECLINED' | null
      canInvite: boolean
    }> = []

    for (const item of candidates) {
      if (!item.latitude || !item.longitude) continue

      // Sécurité : un profil dont la date ENREGISTRÉE indique un âge < MIN_SIGNUP_AGE n'est jamais
      // affiché. Une date absente n'exclut plus le profil (consigne : la date ne bloque plus).
      const targetBirthDate = item.user.profile?.kycBirthDate || item.user.profile?.birthDate
      if (targetBirthDate && ageFromStoredDate(targetBirthDate) < minAge) continue

      // Calcul de la distance
      const distance = getDistanceKm(latitude, longitude, item.latitude, item.longitude)
      if (distance > radiusKm) continue

      // Filtre Genre
      if (gender && gender !== 'ALL') {
        const itemGender = item.user.profile?.gender?.toUpperCase()
        if (gender === 'FEMALE' && itemGender !== 'FEMALE' && itemGender !== 'FEMME' && itemGender !== 'F') {
          continue
        }
        if (gender === 'MALE' && itemGender !== 'MALE' && itemGender !== 'HOMME' && itemGender !== 'M') {
          continue
        }
      }

      // Filtre Vérification KYC
      // Badge = KYC validé uniquement. `user.isVerified` vaut true dès l'inscription
      // (simple OTP téléphone / e-mail, cf. auth.service register) : ne PAS l'utiliser ici.
      const isVerified = item.user.profile?.kycStatus === 'verified'
      if (applyVerifiedOnly && !isVerified) continue

      // Filtre Type de sortie
      if (outingType && outingType !== 'ALL' && item.outingType !== outingType) {
        continue
      }

      // Vérifier le statut de l'invitation existante avec cet utilisateur
      const relatedInvite = recentInvites.find(
        (inv) =>
          (inv.senderId === userId && inv.receiverId === item.userId) ||
          (inv.senderId === item.userId && inv.receiverId === userId)
      )

      let inviteStatus: 'PENDING' | 'ACCEPTED' | 'DECLINED' | null = null
      let canInvite = true

      if (relatedInvite) {
        inviteStatus = relatedInvite.status as any
        if (relatedInvite.status === 'PENDING') {
          canInvite = false
        } else if (relatedInvite.status === 'DECLINED') {
          // Si refusé dans les 24h, on interdit de réinviter
          canInvite = false
        } else if (relatedInvite.status === 'ACCEPTED') {
          canInvite = false
        }
      }

      // Retourne uniquement les données non géographiques (JAMAIS les coordonnées brutes)
      const proxInfo = getProximityInfo(distance)
      results.push({
        id: item.user.id,
        displayName: item.user.profile?.displayName || 'Outster',
        username: item.user.profile?.username || '',
        avatarUrl: item.user.profile?.avatarUrl || null,
        isVerified,
        gender: item.user.profile?.gender || null,
        outingType: item.outingType || null,
        proximityTier: proxInfo.tier,
        proximity: proxInfo.label,
        inviteStatus,
        canInvite,
      })
    }

    return reply.send({ data: results })
  })

  // ── 4. POST /invites — Envoyer une invitation à un profil radar ─────────────
  app.post('/invites', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: senderId } = req.user as { sub: string }
    const { receiverId, outingType, message } = req.body as {
      receiverId: string
      outingType?: string
      message?: string
    }

    if (!receiverId || receiverId === senderId) {
      return reply.code(400).send({ error: 'Destinataire invalide.' })
    }

    // 1. Anti-spam : vérifier le nombre d'invitations envoyées dans la dernière heure (max 10)
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000)
    const sentCountLastHour = await app.prisma.radarInvite.count({
      where: {
        senderId,
        createdAt: { gte: oneHourAgo },
      },
    })

    if (sentCountLastHour >= 10) {
      return reply.code(429).send({
        error: "Limite d'invitations atteinte (10 par heure maximum). Merci de patienter.",
      })
    }

    // 2. Vérifier les blocages mutuels
    const block = await app.prisma.userBlock.findFirst({
      where: {
        OR: [
          { blockerId: senderId, blockedId: receiverId },
          { blockerId: receiverId, blockedId: senderId },
        ],
      },
    })

    if (block) {
      return reply.code(403).send({ error: 'Impossible d’envoyer une invitation à cet utilisateur.' })
    }

    // 3. Vérifier s'il y a déjà une invitation PENDING
    const existingPending = await app.prisma.radarInvite.findFirst({
      where: {
        senderId,
        receiverId,
        status: 'PENDING',
        expiresAt: { gt: new Date() },
      },
    })

    if (existingPending) {
      return reply.code(400).send({ error: 'Une invitation est déjà en cours avec cet utilisateur.' })
    }

    // 4. Vérifier s'il y a eu un refus dans les 24h
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000)
    const recentDeclined = await app.prisma.radarInvite.findFirst({
      where: {
        senderId,
        receiverId,
        status: 'DECLINED',
        updatedAt: { gte: oneDayAgo },
      },
    })

    if (recentDeclined) {
      return reply.code(403).send({
        error: 'Cet utilisateur a décliné une invitation récemment. Merci de patienter 24h avant de réessayer.',
      })
    }

    // 5. Création de l'invitation (expire après 2h)
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000)

    const invite = await app.prisma.radarInvite.create({
      data: {
        senderId,
        receiverId,
        status: 'PENDING',
        outingType: outingType || null,
        message: message?.trim() || null,
        expiresAt,
      },
      include: {
        sender: {
          select: {
            profile: { select: { displayName: true } },
          },
        },
      },
    })

    // 6. Notification au destinataire (Push + In-App)
    try {
      const senderName = invite.sender.profile?.displayName || 'Un Outster'
      await createAndSendNotification(app, {
        userId: receiverId,
        type: 'RADAR_INVITE' as any,
        title: 'Nouvelle invitation OUT RADAR',
        body: `${senderName} souhaite partager une sortie avec vous !`,
        data: { inviteId: invite.id, senderId },
      })
    } catch (e) {
      app.log.warn(`[OUT_RADAR] Failed to send push notification: ${e}`)
    }

    return reply.code(201).send({ data: invite })
  })

  // ── 5. GET /invites — Liste de mes invitations (reçues et envoyées) ─────────
  app.get('/invites', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }

    const invites = await app.prisma.radarInvite.findMany({
      where: {
        OR: [{ senderId: userId }, { receiverId: userId }],
      },
      include: {
        sender: {
          select: {
            id: true,
            isVerified: true,
            profile: { select: { displayName: true, username: true, avatarUrl: true, kycStatus: true } },
          },
        },
        receiver: {
          select: {
            id: true,
            isVerified: true,
            profile: { select: { displayName: true, username: true, avatarUrl: true, kycStatus: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    })

    // Ensure every accepted invite has a valid conversationId linked
    // Si conversationId est déjà défini, on le garde tel quel (pas de recyclage)
    const invitesWithConvs = await Promise.all(
      invites.map(async (inv) => {
        if (inv.status === 'ACCEPTED' && !inv.conversationId) {
          try {
            // Toujours créer une nouvelle conversation radar dédiée
            const newConv = await app.prisma.conversation.create({
              data: {
                isGroup: false,
                isRadar: true,
                members: {
                  create: [{ userId: inv.senderId }, { userId: inv.receiverId }],
                },
                ...radarInviteFirstMessage(inv),
              },
            })
            // Attache la conversation de façon atomique, uniquement si personne d'autre
            // n'a déjà rempli conversationId en parallèle (ex: polling multi-onglets).
            const claim = await app.prisma.radarInvite.updateMany({
              where: { id: inv.id, conversationId: null },
              data: { conversationId: newConv.id },
            })
            if (claim.count === 0) {
              // Perdu la course : on supprime la conversation orpheline qu'on vient de
              // créer et on renvoie celle déjà attachée par la requête concurrente.
              await app.prisma.conversation.delete({ where: { id: newConv.id } }).catch(() => {})
              const fresh = await app.prisma.radarInvite.findUnique({ where: { id: inv.id } })
              return { ...inv, conversationId: fresh?.conversationId ?? null }
            }
            return { ...inv, conversationId: newConv.id }
          } catch {
            return inv
          }
        }
        return inv
      })
    )

    return reply.send({ data: invitesWithConvs })
  })

  // ── 6. PATCH /invites/:id/respond — Répondre à une invitation (Accepter / Refuser)
  app.patch('/invites/:id/respond', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub: userId } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { action } = req.body as { action: 'ACCEPT' | 'DECLINE' }

    if (!['ACCEPT', 'DECLINE'].includes(action)) {
      return reply.code(400).send({ error: "Action invalide (doit être 'ACCEPT' ou 'DECLINE')." })
    }

    const invite = await app.prisma.radarInvite.findUnique({
      where: { id },
      include: {
        receiver: { select: { profile: { select: { displayName: true } } } },
      },
    })

    if (!invite) return reply.code(404).send({ error: 'Invitation introuvable.' })
    if (invite.receiverId !== userId) {
      return reply.code(403).send({ error: 'Vous n’êtes pas le destinataire de cette invitation.' })
    }

    if (invite.status !== 'PENDING') {
      return reply.code(400).send({ error: `Cette invitation est déjà ${invite.status.toLowerCase()}.` })
    }

    if (action === 'ACCEPT') {
      // Réclame l'invitation de façon atomique : si deux requêtes concurrentes (double-clic,
      // double appel réseau) arrivent ici, une seule passera ce updateMany conditionné sur
      // status === 'PENDING'. Ça évite de créer deux conversations radar pour la même invite.
      const claim = await app.prisma.radarInvite.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'ACCEPTED' },
      })
      if (claim.count === 0) {
        return reply.code(409).send({ error: 'Cette invitation a déjà été traitée.' })
      }

      // Toujours créer une NOUVELLE conversation pour cette session radar
      // On ne recycle jamais une conversation existante (même entre les mêmes utilisateurs)
      let conversationId: string | null = null
      try {
        const newConv = await app.prisma.conversation.create({
          data: {
            isGroup: false,
            isRadar: true,
            members: {
              create: [{ userId: invite.senderId }, { userId: invite.receiverId }],
            },
            ...radarInviteFirstMessage(invite),
          },
        })
        conversationId = newConv.id
        await app.prisma.radarInvite.update({
          where: { id },
          data: { conversationId },
        })
      } catch (err) {
        app.log.warn(`[OUT_RADAR] Failed to auto-create conversation: ${err}`)
      }

      const updated = { ...invite, status: 'ACCEPTED' as const, conversationId }

      // Notification à l'émetteur
      try {
        const receiverName = invite.receiver.profile?.displayName || 'Un Outster'
        await createAndSendNotification(app, {
          userId: invite.senderId,
          type: 'RADAR_INVITE_ACCEPTED' as any,
          title: 'Invitation OUT RADAR acceptée !',
          body: `${receiverName} a accepté votre invitation. Vous pouvez désormais discuter dans OUT RADAR.`,
          data: { inviteId: invite.id, conversationId },
        })
      } catch (e) {
        app.log.warn(`[OUT_RADAR] Notification error: ${e}`)
      }

      return reply.send({
        data: {
          ...updated,
          conversationId,
        },
      })
    } else {
      const updated = await app.prisma.radarInvite.update({
        where: { id },
        data: { status: 'DECLINED' },
      })

      return reply.send({ data: updated })
    }
  })
}
