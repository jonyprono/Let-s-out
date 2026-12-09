import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { validateSystemSettingValue, clearSignupPolicyCache } from '../../services/signup-policy.service';
import { writeAuditLog } from '../../services/audit.service';
import { createAndSendNotification } from '../notifications/notifications.routes';

export default async function adminListsRoutes(app: FastifyInstance) {
  // ── Users List ────────────────────────────────────────────────────────
  app.get('/users', async (req, reply) => {
    const query = z.object({
      search: z.string().optional(),
      kycStatus: z.string().optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      sort: z.enum(['newest', 'oldest', 'lastActive']).default('newest'),
    }).parse(req.query);

    const where: any = {};
    if (query.kycStatus) {
      where.profile = { kycStatus: query.kycStatus };
    }
    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { phone: { contains: q } },
        { email: { contains: q, mode: 'insensitive' } },
        { profile: { displayName: { contains: q, mode: 'insensitive' } } },
        { profile: { username: { contains: q, mode: 'insensitive' } } },
      ];
    }

    let orderBy: any = { createdAt: 'desc' };
    if (query.sort === 'oldest') orderBy = { createdAt: 'asc' };
    else if (query.sort === 'lastActive') orderBy = { lastSeenAt: 'desc' };

    const [total, rows] = await Promise.all([
      app.prisma.user.count({ where }),
      app.prisma.user.findMany({
        where,
        orderBy,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          profile: { select: { displayName: true, username: true, avatarUrl: true, kycStatus: true } },
        },
      }),
    ]);

    return reply.send({
      data: rows,
      total,
      page: query.page,
      limit: query.limit,
      pages: Math.ceil(total / query.limit) || 1,
    });
  });

  // ── Events List ────────────────────────────────────────────────────────
  app.get('/events', async (req, reply) => {
    const query = z.object({
      search: z.string().optional(),
      status: z.string().optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    }).parse(req.query);

    const where: any = {};
    if (query.status) where.status = query.status;
    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { joinCode: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [total, rows] = await Promise.all([
      app.prisma.event.count({ where }),
      app.prisma.event.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          creator: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
        },
      }),
    ]);

    return reply.send({
      data: rows,
      total,
      page: query.page,
      limit: query.limit,
      pages: Math.ceil(total / query.limit) || 1,
    });
  });

  // ── Active Pools ────────────────────────────────────────────────────────
  app.get('/pools/active', async (_req, reply) => {
    const events = await app.prisma.event.findMany({
      where: { poolCollected: { gt: 0 }, poolReleased: false },
      orderBy: { poolCollected: 'desc' },
      take: 50,
      include: {
        creator: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
      }
    });
    return reply.send({ data: events });
  });

  // ── Active Validator Votes ───────────────────────────────────────────────
  app.get('/votes/active', async (_req, reply) => {
    const events = await app.prisma.event.findMany({
      where: { validatorVoteStatus: 'OPEN' },
      orderBy: { startAt: 'desc' },
      take: 50,
      include: {
        creator: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
        validatorVotes: true,
      }
    });
    return reply.send({ data: events });
  });

  // ── Pending Reports ──────────────────────────────────────────────────────
  app.get('/reports', async (req, reply) => {
    const query = z.object({
      status: z.string().default('PENDING'),
    }).parse(req.query);

    const reports = await app.prisma.report.findMany({
      where: { status: query.status as any },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        reporter: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
        reported: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
        event: { select: { title: true, id: true } },
      }
    });
    return reply.send({ data: reports });
  });

  // ── Demandes de remboursement (retraits par l'organisateur, départs payés, cagnottes) ──
  // Le remboursement lui-même reste manuel : l'admin rembourse puis clôture la demande ici.
  app.get('/refund-requests', async (req, reply) => {
    const query = z.object({
      status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING'),
    }).parse(req.query);

    const requests = await app.prisma.participantRefundRequest.findMany({
      where: { status: query.status },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        user: { select: { id: true, phone: true, profile: { select: { displayName: true, avatarUrl: true } } } },
        event: { select: { id: true, title: true, creatorId: true } },
      },
    });
    const initiatorIds = [...new Set(requests.map((r) => r.initiatorId).filter((v): v is string => !!v))];
    const initiators = initiatorIds.length
      ? await app.prisma.profile.findMany({ where: { userId: { in: initiatorIds } }, select: { userId: true, displayName: true } })
      : [];
    const initiatorName = new Map(initiators.map((p) => [p.userId, p.displayName]));
    return reply.send({
      data: requests.map((r) => ({ ...r, initiatorName: r.initiatorId ? initiatorName.get(r.initiatorId) ?? null : null })),
    });
  });

  app.patch('/refund-requests/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { sub } = req.user as { sub: string };
    const body = z.object({
      status: z.enum(['APPROVED', 'REJECTED']),
      comment: z.string().trim().max(500).optional(),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });

    // Conditionnel : une demande déjà traitée n'est jamais modifiée
    const { count } = await app.prisma.participantRefundRequest.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: body.data.status, reviewedAt: new Date() },
    });
    if (count === 0) return reply.code(409).send({ error: 'Demande introuvable ou déjà traitée.', code: 'ALREADY_RESOLVED' });

    const request = await app.prisma.participantRefundRequest.findUnique({
      where: { id },
      select: { userId: true, eventId: true, amount: true, event: { select: { title: true } } },
    });
    await writeAuditLog(app.prisma, {
      actorId: sub, actorRole: 'ADMIN', action: 'REFUND_RESOLVED',
      targetType: 'refundRequest', targetId: id, eventId: request?.eventId,
      amount: request?.amount, comment: body.data.comment,
      newValue: { status: body.data.status },
      ipAddress: req.ip,
    });
    if (request) {
      try {
        await createAndSendNotification(app, {
          userId: request.userId,
          type: 'SYSTEM',
          title: body.data.status === 'APPROVED' ? '✅ Remboursement validé' : '❌ Remboursement refusé',
          body: body.data.status === 'APPROVED'
            ? `Ton remboursement de ${request.amount.toLocaleString('fr-FR')} F CFA pour « ${request.event.title} » a été validé.`
            : `Ta demande de remboursement pour « ${request.event.title} » a été refusée.${body.data.comment ? ` Motif : ${body.data.comment}` : ''}`,
          data: { eventId: request.eventId, refundRequestId: id, screen: 'event-details' },
        });
      } catch (err) { app.log.warn({ err }, '[admin refunds] notification non envoyée'); }
    }
    return reply.send({ success: true });
  });

  // ── Blocked Users ────────────────────────────────────────────────────────
  app.get('/blocks', async (_req, reply) => {
    const blocks = await app.prisma.friendship.findMany({
      where: { status: 'BLOCKED' },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: {
        initiator: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
        receiver: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
      }
    });
    return reply.send({ data: blocks });
  });

  // ── System Settings (Commission) ────────────────────────────────────────
  app.get('/settings/:key', async (req, reply) => {
    const { key } = req.params as { key: string };
    const setting = await app.prisma.systemSetting.findUnique({
      where: { key }
    });
    return reply.send({ data: setting });
  });

  app.put('/settings/:key', async (req, reply) => {
    const { key } = req.params as { key: string };
    const { value, description } = z.object({
      value: z.string(),
      description: z.string().optional()
    }).parse(req.body);

    const settingError = validateSystemSettingValue(key, value);
    if (settingError) {
      return reply.code(400).send({ error: settingError });
    }

    const setting = await app.prisma.systemSetting.upsert({
      where: { key },
      update: { value, ...(description ? { description } : {}) },
      create: { key, value, description },
    });
    clearSignupPolicyCache();

    return reply.send({ data: setting });
  });
}
