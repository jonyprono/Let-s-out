import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import bcrypt from 'bcryptjs'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'
import { createAndSendNotification } from '../notifications/notifications.routes'
import { reportBodySchema, submitReport } from '../../services/report.service'
import { uploadKycFile } from '../../services/cloudinary.service'
import { evaluateUserBadges } from '../../services/badge.service'
import { KYC_DOCUMENT_ERROR_MESSAGES, findKycDuplicates, isKycDocumentType, validateKycDocument } from '../../services/kyc-document.service'
import { findUpcomingConfirmedBookings, sendUpcomingTicketsToEmail } from '../../services/ticket-mailer.service'
import { AuthService } from '../auth/auth.service'
import {
  checkBirthDate,
  parseBirthDateInput,
  sameBirthDay,
  normalizeGender,
  birthDateErrorMessage,
  SignupConfigError,
  type BirthDateCheck,
} from '../../services/signup-policy.service'

/** Durée de validité d'une preuve Firebase (connexion par SMS) pour changer de numéro */
const PHONE_PROOF_MAX_AGE_S = Number(process.env.PHONE_PROOF_MAX_AGE_S) || 15 * 60

async function getDetailedStats(app: FastifyInstance, userId: string) {
  const events = await app.prisma.event.findMany({
    where: { creatorId: userId },
    include: { reviews: true }
  });
  
  let reviewCount = 0;
  let totalRating = 0;
  let punctuality = 0;
  let attitude = 0;
  let reliability = 0;
  
  for (const e of events) {
    for (const r of e.reviews) {
      reviewCount++;
      totalRating += r.rating;
      punctuality += (r.punctualityRating ?? r.rating);
      attitude += (r.attitudeRating ?? r.rating);
      reliability += (r.reliabilityRating ?? r.rating);
    }
  }
  
  if (reviewCount === 0) return null;
  return {
    reviewCount,
    rating: totalRating / reviewCount,
    punctuality: punctuality / reviewCount,
    attitude: attitude / reviewCount,
    reliability: reliability / reviewCount
  };
}

/**
 * SÉCURITÉ — champs d'un profil visibles par un AUTRE membre (profil, recherche).
 * Liste blanche : tout champ ajouté au modèle Profile reste privé tant qu'il n'est pas listé ici.
 * Jamais : pièces / selfies / numéro / identité KYC, date de naissance, genre, position GPS.
 */
const PUBLIC_PROFILE_FIELDS = [
  'id', 'userId', 'username', 'displayName', 'bio', 'avatarUrl', 'coverUrl', 'city', 'country',
  'interests', 'isPublic', 'followersCount', 'followingCount', 'eventsCount', 'createdAt',
  'kycStatus', 'reliabilityScore',
] as const

/** Pièces KYC : jamais renvoyées par les routes de profil, même à leur propriétaire */
const KYC_DOCUMENT_FIELDS = ['kycIdNumber', 'kycIdFront', 'kycIdBack', 'kycSelfie', 'kycSelfieWithId'] as const

/** Profil tel que renvoyé : un tiers ne reçoit que la liste blanche ; le propriétaire
 *  garde ses propres données (prénom, date de naissance…) sauf les pièces KYC. */
function toVisibleProfile<T extends Record<string, any>>(profile: T, isOwner: boolean, extra: Record<string, any> = {}) {
  const out: Record<string, any> = {}
  if (isOwner) {
    for (const [k, v] of Object.entries(profile)) if (!(KYC_DOCUMENT_FIELDS as readonly string[]).includes(k)) out[k] = v
  } else {
    for (const k of PUBLIC_PROFILE_FIELDS) if (k in profile) out[k] = profile[k]
  }
  if ('user' in profile) out.user = profile.user // relation déjà limitée par son `select`
  return { ...out, ...extra }
}

export default async function usersRoutes(app: FastifyInstance) {
  // All routes require authentication
  app.addHook('preHandler', app.authenticate)

  // Get user profile by user ID (public)
  app.get('/by-id/:userId', async (req, reply) => {
    const { userId } = req.params as { userId: string }
    const { sub } = req.user as { sub: string }

    const profile = await app.prisma.profile.findUnique({
      where: { userId },
      include: { user: { select: { id: true, role: true, createdAt: true, lastSeenAt: true, deletedAt: true, isActive: true, badges: { include: { badge: true } } } } },
    })
    if (!profile) return reply.code(404).send({ error: 'User not found' })
    // Hide deleted accounts
    if (profile.user?.deletedAt || profile.user?.isActive === false) return reply.code(404).send({ error: 'User not found' })

    const friendship = await app.prisma.friendship.findFirst({
      where: {
        OR: [
          { initiatorId: sub, receiverId: userId },
          { initiatorId: userId, receiverId: sub }
        ]
      }
    })

    let friendshipStatus = 'none'
    if (friendship) {
      if (friendship.status === 'BLOCKED') {
        if (friendship.receiverId === sub) {
          // The current user has been blocked by the target user
          return reply.code(403).send({ error: 'Vous ne pouvez pas voir ce profil.' })
        } else {
          // The current user blocked the target user
          friendshipStatus = 'blocked'
        }
      } else if (friendship.status === 'ACCEPTED') {
        friendshipStatus = 'friend'
      } else {
        friendshipStatus = friendship.initiatorId === sub ? 'pending_sent' : 'pending_received'
      }
    }

    const followRecord = await app.prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: sub, followingId: userId } }
    })
    const isFollowing = !!followRecord

    // Common events: events both users have a confirmed booking on
    const commonEvents = await app.prisma.event.findMany({
      where: {
        bookings: {
          some: { userId: sub, status: 'CONFIRMED' }
        },
        AND: [
          { bookings: { some: { userId: userId, status: 'CONFIRMED' } } }
        ]
      },
      select: { id: true }
    })
    const commonEventsCount = commonEvents.length

    const detailedStats = await getDetailedStats(app, userId)

    const friendsCount = await app.prisma.friendship.count({
      where: { OR: [{ initiatorId: userId }, { receiverId: userId }], status: 'ACCEPTED' }
    })

    return reply.send(toVisibleProfile(profile, profile.userId === sub, { friendshipStatus, isFollowing, commonEventsCount, detailedStats, friendsCount }))
  })

  // Get user profile by username
  app.get('/:username', async (req, reply) => {
    const { username } = req.params as { username: string }
    const { sub } = req.user as { sub: string }

    let profile = await app.prisma.profile.findUnique({
      where: { username },
      include: { user: { select: { id: true, role: true, createdAt: true, lastSeenAt: true, deletedAt: true, isActive: true, badges: { include: { badge: true } } } } },
    })
    
    // Fallback: If username wasn't found, try treating the parameter as a userId
    if (!profile) {
      profile = await app.prisma.profile.findUnique({
        where: { userId: username },
        include: { user: { select: { id: true, role: true, createdAt: true, lastSeenAt: true, deletedAt: true, isActive: true, badges: { include: { badge: true } } } } },
      })
    }
    
    if (!profile) return reply.code(404).send({ error: 'User not found' })
    // Hide deleted accounts
    if (profile.user?.deletedAt || profile.user?.isActive === false) return reply.code(404).send({ error: 'User not found' })

    const userId = profile.userId
    const friendship = await app.prisma.friendship.findFirst({
      where: {
        OR: [
          { initiatorId: sub, receiverId: userId },
          { initiatorId: userId, receiverId: sub }
        ]
      }
    })

    let friendshipStatus = 'none'
    if (friendship) {
      if (friendship.status === 'BLOCKED') {
        if (friendship.receiverId === sub) {
          // The current user has been blocked by the target user
          return reply.code(403).send({ error: 'Vous ne pouvez pas voir ce profil.' })
        } else {
          // The current user blocked the target user
          friendshipStatus = 'blocked'
        }
      } else if (friendship.status === 'ACCEPTED') {
        friendshipStatus = 'friend'
      } else {
        friendshipStatus = friendship.initiatorId === sub ? 'pending_sent' : 'pending_received'
      }
    }

    const followRecord = await app.prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: sub, followingId: userId } }
    })
    const isFollowing = !!followRecord

    // Common events: events both users have a confirmed booking on
    const commonEvents = await app.prisma.event.findMany({
      where: {
        bookings: {
          some: { userId: sub, status: 'CONFIRMED' }
        },
        AND: [
          { bookings: { some: { userId: userId, status: 'CONFIRMED' } } }
        ]
      },
      select: { id: true }
    })
    const commonEventsCount = commonEvents.length

    const detailedStats = await getDetailedStats(app, userId)

    const friendsCount = await app.prisma.friendship.count({
      where: { OR: [{ initiatorId: userId }, { receiverId: userId }], status: 'ACCEPTED' }
    })

    return reply.send(toVisibleProfile(profile, userId === sub, { friendshipStatus, isFollowing, commonEventsCount, detailedStats, friendsCount }))
  })

  // Update own profile
  app.patch('/me/profile', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const body = req.body as any
    const birthDateValue = body.birthDate || body.birthdate

    // ── Date de naissance : modifiable par l'utilisateur (plus de verrou BIRTHDATE_LOCKED) ──
    // Chaque nouvelle valeur reste contrôlée : date réelle, pas dans le futur, ≤ 120 ans et
    // ≥ MIN_SIGNUP_AGE (cohérence avec l'inscription et l'accès à OUT RADAR).
    let birthDateToSet: Date | undefined
    if (birthDateValue) {
      const current = await app.prisma.profile.findUnique({
        where: { userId: sub },
        select: { birthDate: true },
      })
      const parsed = parseBirthDateInput(birthDateValue)
      const unchanged = !!current?.birthDate && !!parsed && sameBirthDay(current.birthDate, parsed)
      if (!unchanged) {
        let check: BirthDateCheck
        try {
          check = await checkBirthDate(app.prisma, birthDateValue)
        } catch (err) {
          if (err instanceof SignupConfigError) {
            return reply.code(503).send({ error: 'Service momentanément indisponible.', code: 'SIGNUP_CONFIG_MISSING' })
          }
          throw err
        }
        if (!check.ok) {
          return reply.code(check.code === 'UNDERAGE' ? 403 : 400).send({
            error: birthDateErrorMessage(check),
            code: check.code,
            minSignupAge: check.minAge,
          })
        }
        birthDateToSet = check.date
        if (current?.birthDate) app.log.info({ userId: sub }, '[profile] date de naissance modifiée par l\'utilisateur')
      }
    }

    // ── Genre : valeurs normalisées FEMALE | MALE | OTHER (anciennes valeurs acceptées) ──
    let genderToSet: string | undefined
    if (body.gender !== undefined && body.gender !== null && body.gender !== '') {
      const normalized = normalizeGender(body.gender)
      if (!normalized) {
        return reply.code(400).send({ error: 'Genre invalide.', code: 'INVALID_GENDER' })
      }
      genderToSet = normalized
    }

    const profile = await app.prisma.profile.update({
      where: { userId: sub },
      data: {
        displayName: body.displayName,
        bio: body.bio,
        city: body.city,
        country: body.country,
        latitude: body.latitude,
        longitude: body.longitude,
        interests: body.interests,
        avatarUrl: body.avatarUrl,
        coverUrl: body.coverUrl,
        isPublic: body.isPublic,
        gender: genderToSet,
        ...(birthDateToSet ? { birthDate: birthDateToSet } : {}),
      },
    })
    return reply.send(profile)
  })

  // ─── Sessions (Refresh Tokens) ──────────────────────────────────────────
  
  // Get active sessions
  app.get('/me/sessions', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const currentToken = req.cookies['refresh_token'] || (req.body as any)?.refreshToken

    const tokens = await app.prisma.refreshToken.findMany({
      where: { 
        userId: sub,
        revokedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        userAgent: true,
        ipAddress: true,
        createdAt: true,
        expiresAt: true,
        token: true,
      }
    })

    const sessions = tokens.map(t => {
      const isCurrent = t.token === currentToken
      return {
        id: t.id,
        userAgent: t.userAgent,
        ipAddress: t.ipAddress,
        createdAt: t.createdAt,
        expiresAt: t.expiresAt,
        isCurrent
      }
    })

    return reply.send(sessions)
  })

  // Revoke a specific session
  app.delete('/me/sessions/:id', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const record = await app.prisma.refreshToken.findUnique({ where: { id } })
    if (!record || record.userId !== sub) {
      return reply.code(404).send({ error: 'Session not found' })
    }

    await app.prisma.refreshToken.update({
      where: { id },
      data: { revokedAt: new Date() }
    })
    
    await app.redis.del(`refresh:${record.token}`)

    return reply.send({ success: true, message: 'Session revoked' })
  })

  // Revoke all other sessions
  app.delete('/me/sessions', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const currentToken = req.cookies['refresh_token'] || (req.body as any)?.refreshToken

    const otherSessions = await app.prisma.refreshToken.findMany({
      where: {
        userId: sub,
        token: { not: currentToken },
        revokedAt: null
      }
    })

    await app.prisma.refreshToken.updateMany({
      where: {
        userId: sub,
        token: { not: currentToken },
        revokedAt: null
      },
      data: { revokedAt: new Date() }
    })

    for (const session of otherSessions) {
      await app.redis.del(`refresh:${session.token}`)
    }

    return reply.send({ success: true, message: 'All other sessions revoked' })
  })

  // Submit KYC documents (multipart)
  app.post('/me/kyc', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const saved: Record<string, string> = {}
    const fields: Record<string, string> = {}

    try {
      const existingProfile = await app.prisma.profile.findUnique({ where: { userId: sub } })
      if (!existingProfile) return reply.code(404).send({ error: 'Profile not found' })

      for await (const part of req.parts()) {
        if (part.type === 'field') {
          fields[part.fieldname] = part.value as string
          continue
        }
        if (part.type !== 'file') continue
        const ext = path.extname(part.filename) || '.jpg'
        const filename = `${part.fieldname}-${uuidv4()}${ext}`
        const folder = `kyc/${sub}`
        
        const buffer = await part.toBuffer()
        // SÉCURITÉ : stockage privé (lien signé admin uniquement) — jamais un lien public
        saved[part.fieldname] = await uploadKycFile(buffer, folder, filename)
      }

      if (Object.keys(saved).length === 0) {
        return reply.code(400).send({ error: 'Aucun document fourni' })
      }

      const docTypeStr = fields.kycDocumentType?.trim().toUpperCase()
      
      if (!docTypeStr || !isKycDocumentType(docTypeStr)) {
        return reply.code(400).send({ error: 'Type de document invalide ou manquant' })
      }

      // Pièce : format du numéro (NPI), dates cohérentes, pièce non expirée
      const docCheck = validateKycDocument({
        documentType: docTypeStr,
        idNumber: fields.idNumber,
        birthDate: fields.birthDate,
        expiryDate: fields.expiryDate,
      })
      if (!docCheck.ok) {
        return reply.code(400).send({ error: KYC_DOCUMENT_ERROR_MESSAGES[docCheck.code], code: docCheck.code })
      }
      // Anti-doublon : une pièce déjà CERTIFIÉE sur un autre compte est refusée d'emblée.
      // (Un autre dossier seulement EN ATTENTE avec la même pièce est signalé à l'admin, qui ne
      // pourra en certifier qu'un seul : un tiers ne peut pas bloquer le vrai titulaire.)
      const duplicates = await findKycDuplicates(app.prisma, sub, docCheck.value.idKey)
      if (duplicates.some((d) => d.kycStatus === 'verified')) {
        return reply.code(409).send({ error: KYC_DOCUMENT_ERROR_MESSAGES.KYC_DOCUMENT_ALREADY_USED, code: 'KYC_DOCUMENT_ALREADY_USED' })
      }

      const isRectoOnly = docTypeStr === 'PASSEPORT' || docTypeStr === 'CIP'
      
      if (!saved.idFront) {
        return reply.code(400).send({ error: 'La photo recto du document est obligatoire' })
      }
      if (!isRectoOnly && !saved.idBack) {
        return reply.code(400).send({ error: 'La photo verso du document est obligatoire pour ce type de document' })
      }
      if (!saved.selfie) {
        return reply.code(400).send({ error: 'Le selfie est obligatoire' })
      }
      if (!saved.selfieWithId) {
        return reply.code(400).send({ error: 'Le selfie avec la pièce d\'identité est obligatoire' })
      }

      // -- Validation automatique (nom et date de naissance) --
      let isRejected = false
      let rejectReason = ''

      const kycFirstName = fields.firstName?.trim().toLowerCase() || ''
      const kycLastName = fields.lastName?.trim().toLowerCase() || ''
      const profileName = existingProfile.displayName.trim().toLowerCase()
      
      const kycBirthDateStr = fields.birthDate
      const profileBirthDate = existingProfile.birthDate

      // Vérifier le prénom
      const nameMatches = kycFirstName.includes(profileName) || profileName.includes(kycFirstName) || kycLastName.includes(profileName) || profileName.includes(kycLastName)
      
      if (!nameMatches) {
        isRejected = true
        rejectReason = 'Le nom/prénom fourni ne correspond pas à votre profil.'
      } else if (profileBirthDate && kycBirthDateStr) {
        // Comparer l'année et le mois au moins, ou date exacte.
        // On compare sous format YYYY-MM-DD
        const kycDate = new Date(kycBirthDateStr).toISOString().split('T')[0]
        const profDate = new Date(profileBirthDate).toISOString().split('T')[0]
        if (kycDate !== profDate) {
          isRejected = true
          rejectReason = 'La date de naissance fournie ne correspond pas à celle de votre profil.'
        }
      }

      const finalStatus = isRejected ? 'rejected' : 'pending'

      const profile = await app.prisma.profile.update({
        where: { userId: sub },
        data: {
          kycStatus: finalStatus,
          kycDocumentType: docTypeStr,
          kycSubmittedAt: new Date(),
          kycReviewedAt: isRejected ? new Date() : null,
          kycRejectedReason: isRejected ? rejectReason : null,
          kycIdNumber: fields.idNumber?.trim() || undefined,
          kycIdKey: docCheck.value.idKey,
          kycIdExpiresAt: docCheck.value.expiresAt,
          kycFirstName: fields.firstName ?? undefined,
          kycLastName: fields.lastName ?? undefined,
          kycBirthDate: fields.birthDate ? new Date(fields.birthDate) : undefined,
          kycCity: fields.city ?? undefined,
          kycIdFront: saved.idFront ?? undefined,
          kycIdBack: saved.idBack ?? undefined,
          kycSelfie: saved.selfie ?? undefined,
          kycSelfieWithId: saved.selfieWithId ?? undefined,
        },
      })

      // Pièces reçues (oui / non) — jamais leur référence de stockage
      const documents = Object.fromEntries(Object.keys(saved).map((k) => [k, true]))
      return reply.send({ success: true, kycStatus: profile.kycStatus, documents, reason: rejectReason })
    } catch (err) {
      console.error('KYC Upload error', err)
      return reply.code(500).send({ error: 'Upload failed' })
    }
  })

  // Get current KYC status for the authenticated user
  app.get('/me/kyc-status', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const profile = await app.prisma.profile.findUnique({
      where: { userId: sub },
      select: {
        kycStatus: true,
        kycSubmittedAt: true,
        kycReviewedAt: true,
        kycRejectedReason: true,
      },
    })
    if (!profile) return reply.code(404).send({ error: 'Profile not found' })
    
    // Fix: Un nouveau compte a 'pending' par défaut dans le schéma, 
    // mais s'il n'a jamais rien soumis, le statut réel est 'non vérifié' (null).
    if (profile.kycStatus === 'pending' && !profile.kycSubmittedAt) {
      profile.kycStatus = null
    }

    return reply.send(profile)
  })

  // Update password
  app.patch('/me/password', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const schema = z.object({
      oldPassword: z.string().optional(),
      newPassword: z.string().min(6),
    })

    const result = schema.safeParse(req.body)
    if (!result.success) return reply.code(400).send({ error: 'Données invalides' })

    const user = await app.prisma.user.findUnique({ where: { id: sub } })
    if (!user) return reply.code(404).send({ error: 'Utilisateur non trouvé' })

    if (user.passwordHash) {
      if (!result.data.oldPassword) return reply.code(400).send({ error: 'Ancien mot de passe requis' })
      const valid = await bcrypt.compare(result.data.oldPassword, user.passwordHash)
      if (!valid) return reply.code(400).send({ error: 'Ancien mot de passe incorrect' })
    }

    const newHash = await bcrypt.hash(result.data.newPassword, 10)
    await app.prisma.user.update({
      where: { id: sub },
      data: { passwordHash: newHash }
    })

    return reply.send({ success: true })
  })

  // Update phone
  // Le numéro n'est enregistré qu'avec une PREUVE de possession vérifiée ici, côté serveur (avant :
  // n'importe quel compte connecté pouvait s'attribuer n'importe quel numéro en appelant l'API) :
  //   - idToken : jeton Firebase obtenu par SMS — signature vérifiée, numéro du jeton identique au
  //     nouveau numéro, connexion de moins de PHONE_PROOF_MAX_AGE_S (un vieux jeton ne sert pas) ;
  //   - code    : code OTP reçu sur ce numéro (secours WhatsApp) — vérifié et consommé (usage unique).
  app.patch('/me/phone', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const schema = z.object({
      phone: z.string().transform((v) => v.replace(/[\s.()-]/g, '')).pipe(z.string().regex(/^\+\d{6,15}$/)),
      idToken: z.string().min(20).optional(),
      code: z.string().regex(/^\d{6}$/).optional(),
    })

    const result = schema.safeParse(req.body)
    if (!result.success) return reply.code(400).send({ error: 'Numéro invalide', code: 'INVALID_INPUT' })
    const { phone, idToken, code } = result.data
    if (!idToken && !code) {
      return reply.code(400).send({ error: 'Vérification du numéro requise.', code: 'PHONE_PROOF_REQUIRED' })
    }

    const existing = await app.prisma.user.findUnique({ where: { phone } })
    if (existing && existing.id !== sub) {
      return reply.code(409).send({ error: 'Ce numéro est déjà utilisé' })
    }

    const authService = new AuthService(app.prisma, app.redis)
    if (idToken) {
      const { decoded } = await authService.verifyAndDecodeGoogleToken(idToken)
      const tokenPhone = decoded?.phone_number?.replace(/[\s.()-]/g, '')
      const ageS = decoded ? Math.floor(Date.now() / 1000) - decoded.auth_time : Infinity
      if (!decoded || tokenPhone !== phone || ageS > PHONE_PROOF_MAX_AGE_S) {
        return reply.code(400).send({ error: 'Vérification du numéro invalide ou expirée.', code: 'PHONE_PROOF_INVALID' })
      }
    } else if (code) {
      // Vérification + consommation du code (usage unique, compteur de tentatives de verifyOtp)
      const otpValid = await authService.verifyOtp(phone, code)
      if (!otpValid) {
        return reply.code(400).send({ error: 'Code invalide ou expiré.', code: 'OTP_INVALID' })
      }
      await authService.consumeVerifiedSession(phone)
    }

    const updated = await app.prisma.user.update({
      where: { id: sub },
      data: { phone }
    })

    return reply.send({ success: true, phone: updated.phone })
  })

  // Update email
  // L'adresse n'est enregistrée qu'avec le code OTP reçu SUR cette adresse, vérifié ici côté
  // serveur (l'app le contrôlait seule auparavant) : on n'envoie jamais de billets ni d'e-mails
  // Let's Out à une adresse non prouvée.
  app.patch('/me/email', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const schema = z.object({
      email: z.string().trim().email(),
      code: z.string().regex(/^\d{6}$/),
    })

    const result = schema.safeParse(req.body)
    if (!result.success) {
      const missingCode = !(req.body as any)?.code
      return reply.code(400).send({
        error: missingCode ? 'Code de vérification requis.' : 'E-mail ou code invalide',
        code: missingCode ? 'OTP_REQUIRED' : 'INVALID_INPUT',
      })
    }

    const existing = await app.prisma.user.findUnique({ where: { email: result.data.email } })
    if (existing && existing.id !== sub) {
      return reply.code(409).send({ error: 'Cet e-mail est déjà utilisé' })
    }

    // Vérification + consommation du code (usage unique, compteur de tentatives de verifyOtp)
    const authService = new AuthService(app.prisma, app.redis)
    const otpValid = await authService.verifyOtp(result.data.email, result.data.code)
    if (!otpValid) {
      return reply.code(400).send({ error: 'Code invalide ou expiré.', code: 'OTP_INVALID' })
    }
    await authService.consumeVerifiedSession(result.data.email)

    const before = await app.prisma.user.findUnique({ where: { id: sub }, select: { email: true } })
    const updated = await app.prisma.user.update({
      where: { id: sub },
      data: { email: result.data.email }
    })

    // Nouvelle adresse (ex. compte créé par téléphone) : on lui envoie aussitôt les billets des
    // événements à venir, depuis tickets@letsout.app. Les réservations futures y partiront
    // automatiquement (comme pour les comptes Google). Envoi en arrière-plan : réponse immédiate.
    let ticketsToSend = 0
    if (updated.email && updated.email !== before?.email) {
      ticketsToSend = (await findUpcomingConfirmedBookings(app.prisma, sub)).length
      if (ticketsToSend > 0) {
        sendUpcomingTicketsToEmail(app.prisma, sub, updated.email).catch((err) =>
          app.log.error({ err }, '[me/email] envoi des billets échoué'),
        )
      }
    }

    return reply.send({ success: true, email: updated.email, ticketsToSend })
  })

  // Get friends list
  app.get('/me/friends', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { search } = req.query as { search?: string }
    const friendships = await app.prisma.friendship.findMany({
      where: {
        status: 'ACCEPTED',
        OR: [
          { initiatorId: sub },
          { receiverId: sub },
        ]
      },
      include: {
        initiator: { select: { profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
        receiver: { select: { profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
      }
    })

    // Extract the friend's profile (the one who is not the current user)
    let friends = friendships.map(f => {
      const isInitiator = f.initiatorId === sub
      const friendId = isInitiator ? f.receiverId : f.initiatorId
      const profile = isInitiator ? f.receiver.profile : f.initiator.profile
      return {
        userId: friendId,
        friendshipId: f.id,
        username: profile?.username,
        displayName: profile?.displayName,
        avatarUrl: profile?.avatarUrl,
      }
    })

    if (search) {
      const s = search.toLowerCase()
      friends = friends.filter(f => f.displayName?.toLowerCase().includes(s) || f.username?.toLowerCase().includes(s))
    }

    return reply.send({ data: friends })
  })

  // Get friends list for a specific user
  app.get('/:userId/friends', async (req, reply) => {
    const { userId } = req.params as { userId: string }
    const { search } = req.query as { search?: string }
    const friendships = await app.prisma.friendship.findMany({
      where: {
        status: 'ACCEPTED',
        OR: [
          { initiatorId: userId },
          { receiverId: userId },
        ]
      },
      include: {
        initiator: { select: { profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
        receiver: { select: { profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
      }
    })

    let friends = friendships.map(f => {
      const isInitiator = f.initiatorId === userId
      const friendId = isInitiator ? f.receiverId : f.initiatorId
      const profile = isInitiator ? f.receiver.profile : f.initiator.profile
      return {
        userId: friendId,
        friendshipId: f.id,
        username: profile?.username,
        displayName: profile?.displayName,
        avatarUrl: profile?.avatarUrl,
      }
    })

    if (search) {
      const s = search.toLowerCase()
      friends = friends.filter(f => f.displayName?.toLowerCase().includes(s) || f.username?.toLowerCase().includes(s))
    }

    return reply.send({ data: friends })
  })

  // Get pending friend requests received by current user
  app.get('/me/friend-requests', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const requests = await app.prisma.friendship.findMany({
      where: { receiverId: sub, status: 'PENDING' },
      include: {
        initiator: {
          select: {
            id: true,
            profile: { select: { username: true, displayName: true, avatarUrl: true, bio: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    })
    return reply.send({ data: requests })
  })

  // Search users
  app.get('/search', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { q, limit = '20', offset = '0' } = req.query as any
    const users = await app.prisma.profile.findMany({
      where: {
        OR: [
          { username: { contains: q, mode: 'insensitive' } },
          { displayName: { contains: q, mode: 'insensitive' } },
        ],
        isPublic: true,
        // Exclude deleted accounts from search results
        user: { deletedAt: null, isActive: true },
      },
      take: Number(limit) * 2, // Take more to account for filtered out users
      skip: Number(offset),
      // SÉCURITÉ : liste blanche (avant : profil complet → pièces KYC, GPS, date de naissance)
      select: Object.fromEntries(PUBLIC_PROFILE_FIELDS.map((k) => [k, true])) as Record<(typeof PUBLIC_PROFILE_FIELDS)[number], true>,
    })

    // Filter out users who have blocked the current user or whom the current user has blocked
    const userIds = users.map(u => u.userId)
    const blocks = await app.prisma.friendship.findMany({
      where: {
        status: 'BLOCKED',
        OR: [
          { initiatorId: sub, receiverId: { in: userIds } },
          { initiatorId: { in: userIds }, receiverId: sub }
        ]
      }
    })

    const blockedIds = new Set(blocks.flatMap(b => [b.initiatorId, b.receiverId]))
    const filteredUsers = users.filter(u => !blockedIds.has(u.userId)).slice(0, Number(limit))

    return reply.send({ data: filteredUsers, total: filteredUsers.length })
  })

  // Send friend request
  app.post('/:userId/friend-request', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { userId } = req.params as { userId: string }
    if (sub === userId) return reply.code(400).send({ error: 'Cannot add yourself' })

    const existing = await app.prisma.friendship.findFirst({
      where: {
        OR: [
          { initiatorId: sub, receiverId: userId },
          { initiatorId: userId, receiverId: sub },
        ],
      },
    })
    if (existing) return reply.code(409).send({ error: 'Request already exists' })

    const friendship = await app.prisma.friendship.create({
      data: { initiatorId: sub, receiverId: userId },
    })

    // Fetch initiator details for the notification
    const initiatorProfile = await app.prisma.profile.findUnique({ where: { userId: sub } })
    const initiatorName = initiatorProfile?.displayName || 'Quelqu\'un'

    await createAndSendNotification(app, {
      userId: userId,
      type: 'FRIEND_REQUEST',
      title: '🙋 Nouvelle demande d\'ami',
      body: `"${initiatorName}" t'a envoyé une demande d'ami.`,
      data: { friendshipId: friendship.id, initiatorId: sub, screen: 'user-profile' }
    })

    return reply.code(201).send(friendship)
  })

  // Accept friend request
  app.patch('/friend-requests/:friendshipId/accept', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { friendshipId } = req.params as { friendshipId: string }

    const friendship = await app.prisma.friendship.findFirst({
      where: { id: friendshipId, receiverId: sub, status: 'PENDING' },
    })
    if (!friendship) return reply.code(404).send({ error: 'Friend request not found' })

    const updated = await app.prisma.friendship.update({
      where: { id: friendshipId },
      data: { status: 'ACCEPTED' },
    })

    // Fetch receiver (who accepted) details for the notification
    const receiverProfile = await app.prisma.profile.findUnique({ where: { userId: sub } })
    const receiverName = receiverProfile?.displayName || 'Quelqu\'un'

    await createAndSendNotification(app, {
      userId: friendship.initiatorId,
      type: 'FRIEND_ACCEPTED',
      title: '✅ Demande d\'ami acceptée',
      body: `"${receiverName}" a accepté ta demande d'ami.`,
      data: { friendshipId: friendship.id, receiverId: sub, screen: 'user-profile' }
    })

    return reply.send(updated)
  })

  // Get user activity (created events & past participated events)
  app.get('/:userId/activity', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { userId } = req.params as { userId: string }
    const { sub } = req.user as { sub: string }
    const isOwner = sub === userId

    // Events created by user OR where user is a co-host
    const createdEvents = await app.prisma.event.findMany({
      where: { 
        OR: [
          { creatorId: userId },
          { coHostIds: { has: userId } },
        ],
        status: 'PUBLISHED', 
        ...(isOwner ? {} : { isPrivate: false }) 
      },
      orderBy: { startAt: 'desc' },
      take: 20,
      include: {
        creator: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
        bookings: {
          where: { status: 'CONFIRMED' },
          take: 3,
          select: { user: { select: { profile: { select: { avatarUrl: true } } } } },
        },
        _count: { select: { bookings: true } },
      },
      // poolTarget & poolCollected needed for Party Maker badge
    })

    // Past events + bookings (with pool data for badge progress)
    const bookings = await app.prisma.booking.findMany({
      where: {
        userId,
        status: 'CONFIRMED',
      },
      include: {
        event: {
          include: {
            creator: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
            reviews: isOwner ? undefined : { where: { userId } },
            bookings: {
              where: { status: 'CONFIRMED' },
              take: 3,
              select: { user: { select: { profile: { select: { avatarUrl: true } } } } },
            },
            _count: { select: { bookings: true } },
          }
        }
      },
      orderBy: { event: { startAt: 'desc' } },
      take: 50  // increased to get all bookings for badge computation
    })

    const pastEvents = bookings
      .filter(b => b.event.startAt < new Date() && !b.event.isPrivate)
      .map(b => ({
        ...b.event,
        isReviewed: b.event.reviews && b.event.reviews.length > 0
      }))

    // Raw bookings with totalPaid for badge computation (Top Donateur)
    const bookingsForBadge = bookings.map(b => ({
      eventId: b.eventId,
      totalPaid: b.totalPaid,
      event: {
        poolTarget: (b.event as any).poolTarget,
        poolMinAmount: (b.event as any).poolMinAmount,
      }
    }))

    let draftEvents: any[] = []
    if (isOwner) {
      draftEvents = await app.prisma.event.findMany({
        where: {
          creatorId: userId,
          status: 'DRAFT'
        },
        orderBy: { updatedAt: 'desc' },
        include: {
          creator: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
          bookings: {
            where: { status: 'CONFIRMED' },
            take: 3,
            select: { user: { select: { profile: { select: { avatarUrl: true } } } } },
          },
          _count: { select: { bookings: true } },
        }
      })
    }

    const joinedEvents = bookings
      .filter(b => isOwner || !b.event.isPrivate)
      .map(b => ({
        ...b.event,
        isReviewed: b.event.reviews && b.event.reviews.length > 0
      }))

    return reply.send({
      createdEvents,
      pastEvents,
      joinedEvents,
      draftEvents,
      bookings: bookingsForBadge,
    })
  })

  // ─── FOLLOWERS ─────────────────────────────────────────────────────────────

  // Follow a user
  app.post('/:userId/follow', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { userId } = req.params as { userId: string }
    
    if (sub === userId) return reply.code(400).send({ error: 'Cannot follow yourself' })
    
    const existing = await app.prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: sub, followingId: userId } }
    })
    
    if (existing) return reply.send({ success: true, message: 'Already following' })
    
    await app.prisma.$transaction([
      app.prisma.follow.create({ data: { followerId: sub, followingId: userId } }),
      app.prisma.profile.update({ where: { userId: userId }, data: { followersCount: { increment: 1 } } }),
      app.prisma.profile.update({ where: { userId: sub }, data: { followingCount: { increment: 1 } } })
    ])
    
    try {
      const followerProfile = await app.prisma.profile.findUnique({ where: { userId: sub } });
      if (followerProfile) {
        await createAndSendNotification(app, {
          userId: userId,
          type: 'NEW_FOLLOWER',
          title: '🔔 Nouvel abonné !',
          body: `"${followerProfile.displayName || followerProfile.username}" a commencé à te suivre. Découvre son profil !`,
          data: { followerId: sub, screen: 'user-profile' }
        });
      }
    } catch (e) {
      app.log.warn(`Failed to send follow notification: ${e}`);
    }

    return reply.code(201).send({ success: true })
  })

  // Unfollow a user
  app.delete('/:userId/follow', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { userId } = req.params as { userId: string }
    
    const existing = await app.prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: sub, followingId: userId } }
    })
    
    if (!existing) return reply.send({ success: true, message: 'Not following' })
    
    await app.prisma.$transaction([
      app.prisma.follow.delete({ where: { followerId_followingId: { followerId: sub, followingId: userId } } }),
      app.prisma.profile.update({ where: { userId: userId }, data: { followersCount: { decrement: 1 } } }),
      app.prisma.profile.update({ where: { userId: sub }, data: { followingCount: { decrement: 1 } } })
    ])
    
    return reply.send({ success: true })
  })

  // Get followers
  app.get('/:userId/followers', async (req, reply) => {
    const { userId } = req.params as { userId: string }
    const follows = await app.prisma.follow.findMany({
      where: { followingId: userId },
      include: { follower: { select: { profile: { select: { userId: true, username: true, displayName: true, avatarUrl: true } } } } }
    })
    return reply.send({ data: follows.map(f => f.follower.profile) })
  })

  // Get following (users + pages)
  app.get('/:userId/following', async (req, reply) => {
    const { userId } = req.params as { userId: string }

    // 1. Users followed
    const userFollows = await app.prisma.follow.findMany({
      where: { followerId: userId },
      include: { following: { select: { profile: { select: { userId: true, username: true, displayName: true, avatarUrl: true } } } } }
    })

    // 2. Pages followed
    const pageFollows = await app.prisma.pageFollower.findMany({
      where: { userId },
      include: { page: { select: { id: true, name: true, avatarUrl: true, category: true, verificationStatus: true, verificationBadge: true } } }
    })

    const users = userFollows
      .filter(f => f.following?.profile)
      .map(f => ({ ...f.following.profile, type: 'user' as const, isPage: false }))

    const pages = pageFollows
      .filter(f => f.page)
      .map(f => ({
        userId: f.page.id,
        username: f.page.name,
        displayName: f.page.name,
        avatarUrl: f.page.avatarUrl,
        category: f.page.category,
        type: 'page' as const,
        isPage: true,
      }))

    return reply.send({ data: [...users, ...pages] })
  })

  // Delete own account (soft delete + tracking)
  app.delete('/me', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const body = req.body as { reason?: string } | undefined

    // 1. Get the user and profile
    const user = await app.prisma.user.findUnique({
      where: { id: sub },
      include: { profile: true }
    })

    if (!user) return reply.code(404).send({ error: 'User not found' })
    if (user.deletedAt) return reply.code(400).send({ error: 'User already deleted' })

    // 2. Track deleted account (store the reason if provided)
    await app.prisma.deletedAccountTracker.create({
      data: {
        userId: sub,
        email: user.email,
        phone: user.phone,
        reason: body?.reason || 'Account deleted by user via settings',
      }
    })

    // 3. Delete from Firebase Auth so the user can never log in again
    try {
      const admin = require('firebase-admin')
      if (admin.apps.length) {
        if (user.email) {
          const fbUser = await admin.auth().getUserByEmail(user.email).catch(() => null)
          if (fbUser) await admin.auth().deleteUser(fbUser.uid)
        }
        if (user.phone) {
          const fbUser = await admin.auth().getUserByPhoneNumber(user.phone).catch(() => null)
          if (fbUser) await admin.auth().deleteUser(fbUser.uid)
        }
      }
    } catch (err) {
      console.error('[Firebase] Failed to delete user from Firebase Auth:', err)
      // Continue anyway — soft delete in DB is still applied
    }

    // 4. Soft delete in DB + anonymize profile
    //    Nullify email/phone so unique constraints don't block future accounts with same credentials
    await app.prisma.$transaction([
      app.prisma.user.update({
        where: { id: sub },
        data: {
          deletedAt: new Date(),
          isActive: false,
          email: null,
          phone: null,
        }
      }),
      app.prisma.profile.update({
        where: { userId: sub },
        data: {
          displayName: 'Utilisateur Supprimé',
          avatarUrl: null,
          coverUrl: null,
          bio: null,
          city: null,
          country: null,
        }
      }),
      // Revoke all refresh tokens and device tokens
      app.prisma.refreshToken.deleteMany({ where: { userId: sub } }),
      app.prisma.deviceToken.deleteMany({ where: { userId: sub } }),
    ])

    return reply.send({ success: true, message: 'Account deleted successfully' })
  })


  // Report a user
  app.post('/:userId/report', async (req, reply) => {
    const { userId } = req.params as { userId: string }
    const { sub } = req.user as { sub: string }
    const parsed = reportBodySchema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message })
    if (userId === sub) return reply.code(400).send({ error: 'Tu ne peux pas te signaler toi-même.', code: 'SELF_REPORT' })
    const target = await app.prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
    if (!target) return reply.code(404).send({ error: 'Utilisateur introuvable.', code: 'USER_NOT_FOUND' })

    // Un signalement en attente par signaleur ; alerte admin en cas de signalements répétés (dont OUT RADAR)
    await submitReport(app, {
      reporterId: sub,
      target: { reportedId: userId },
      reason: parsed.data.reason,
      description: parsed.data.description,
      source: parsed.data.source,
    })

    return reply.send({ success: true })
  })

  // ── Badges ────────────────────────────────────────────────────────

  // Get user's earned badges and all available badges
  app.get('/me/badges', async (req, reply) => {
    const { sub } = req.user as { sub: string }

    const [allBadges, userBadges] = await Promise.all([
      app.prisma.badge.findMany({ where: { isActive: true }, orderBy: { createdAt: 'desc' } }),
      app.prisma.userBadge.findMany({ where: { userId: sub } })
    ])

    const earnedBadgeIds = new Set(userBadges.map(ub => ub.badgeId))
    
    const enrichedBadges = allBadges.map(b => ({
      ...b,
      isEarned: earnedBadgeIds.has(b.id),
      earnedAt: userBadges.find(ub => ub.badgeId === b.id)?.earnedAt || null
    }))

    return reply.send({ data: enrichedBadges })
  })

  // Trigger evaluation of badges
  app.post('/me/badges/evaluate', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const result = await evaluateUserBadges(app.prisma, sub)
    return reply.send({ data: result || { newBadgeIds: [] } })
  })

  // Get user's raw stats for badge progression display
  app.get('/me/badges/stats', async (req, reply) => {
    const { sub } = req.user as { sub: string }

    const [
      user,
      eventsCreated,
      eventsJoined,
      friendsCount,
      eventsForRating,
      votesParticipated,
      timesAppointedValidator,
      validationsPerformed
    ] = await Promise.all([
      app.prisma.user.findUnique({ where: { id: sub }, select: { createdAt: true } }),
      app.prisma.event.count({ where: { creatorId: sub } }),
      app.prisma.booking.count({ where: { userId: sub, status: { not: 'CANCELLED' } } }),
      app.prisma.friendship.count({ where: { status: 'ACCEPTED', OR: [{ initiatorId: sub }, { receiverId: sub }] } }),
      app.prisma.event.findMany({ where: { creatorId: sub }, include: { reviews: true } }),
      app.prisma.validatorVote.count({ where: { userId: sub } }),
      app.prisma.event.count({ where: { validatorIds: { has: sub } } }),
      app.prisma.validatorVote.count({ where: { userId: sub, event: { validatorIds: { has: sub } } } })
    ])

    let reviewCount = 0, totalRating = 0
    for (const e of eventsForRating) {
      for (const r of e.reviews) { reviewCount++; totalRating += r.rating }
    }
    const rating = reviewCount > 0 ? totalRating / reviewCount : 0
    const accountAgeDays = user ? Math.floor((Date.now() - user.createdAt.getTime()) / (1000 * 60 * 60 * 24)) : 0

    return reply.send({
      data: {
        eventsCreated,
        eventsJoined,
        friendsCount,
        rating: Math.round(rating * 10) / 10,
        accountAgeDays,
        votesParticipated,
        timesAppointedValidator,
        validationsPerformed
      }
    })
  })

  // ── Block / Unblock User ──────────────────────────────────────────────────
  app.post('/:userId/block', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { userId } = req.params as { userId: string }

    if (sub === userId) return reply.code(400).send({ error: 'Cannot block yourself' })

    const userToBlock = await app.prisma.user.findUnique({ where: { id: userId } })
    if (!userToBlock) return reply.code(404).send({ error: 'User not found' })

    await app.prisma.userBlock.upsert({
      where: { blockerId_blockedId: { blockerId: sub, blockedId: userId } },
      create: { blockerId: sub, blockedId: userId },
      update: {}
    })

    // Remove any existing accepted/pending friendship between the two
    await app.prisma.friendship.deleteMany({
      where: {
        OR: [
          { initiatorId: sub, receiverId: userId },
          { initiatorId: userId, receiverId: sub }
        ]
      }
    })

    // Create a BLOCKED friendship record to ensure backward compatibility with existing getBlockedIds logic
    await app.prisma.friendship.create({
      data: { initiatorId: sub, receiverId: userId, status: 'BLOCKED' },
    })

    return reply.send({ success: true, message: 'User blocked' })
  })

  app.post('/:userId/unblock', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { userId } = req.params as { userId: string }

    await app.prisma.userBlock.deleteMany({
      where: { blockerId: sub, blockedId: userId }
    })

    await app.prisma.friendship.deleteMany({
      where: { initiatorId: sub, receiverId: userId, status: 'BLOCKED' }
    })

    return reply.send({ success: true, message: 'User unblocked' })
  })
}
