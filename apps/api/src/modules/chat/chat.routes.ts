import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import { sendPushToUser } from '../../services/push.service'
import { aiService } from '../../services/ai.service'

/** Discussion mise en sourdine par ce membre (POST /conversations/:id/mute) jusqu'à cette date. */
function isMutedNow(mutedUntil: Date | null | undefined): boolean {
  return !!mutedUntil && mutedUntil.getTime() > Date.now()
}

// In-memory map: userId -> Set of WebSocket connections
const connections = new Map<string, Set<WebSocket>>()

// ── Présence « En ligne » ─────────────────────────────────────────────────────
// Une connexion ouverte ne suffit pas : en arrière-plan, la WebView peut garder son socket ouvert.
// Chaque socket porte un état « actif » (app au premier plan) envoyé par le client ; un utilisateur
// est EN LIGNE seulement s'il a au moins un socket actif. Les sockets morts sont fermés par le
// battement de cœur (≤ 40 s), ce qui le fait passer hors ligne.
const activeSockets = new WeakSet<WebSocket>()

export function isUserOnline(userId: string): boolean {
  const sockets = connections.get(userId)
  if (!sockets) return false
  for (const ws of sockets) if (activeSockets.has(ws) && ws.readyState === ws.OPEN) return true
  return false
}

/** Prévient immédiatement les interlocuteurs (discussions privées) d'un changement de présence. */
async function broadcastPresence(app: FastifyInstance, userId: string, online: boolean) {
  try {
    const partners = await app.prisma.conversationMember.findMany({
      where: {
        userId: { not: userId },
        conversation: { isGroup: false, members: { some: { userId } } },
      },
      select: { userId: true },
    })
    const payload = { type: 'presence', userId, online }
    for (const id of new Set(partners.map((m) => m.userId))) broadcastToUser(id, payload)
  } catch (e) {
    app.log.warn(`[presence] diffusion impossible: ${String(e)}`)
  }
}

export function broadcastToUser(userId: string, data: unknown) {
  const sockets = connections.get(userId)
  if (!sockets) return
  const payload = JSON.stringify(data)
  sockets.forEach((ws) => {
    if (ws.readyState === ws.OPEN) ws.send(payload)
  })
}

export function broadcastToConversation(
  app: FastifyInstance,
  conversationId: string,
  data: unknown,
  excludeUserId?: string,
) {
  app.prisma.conversationMember
    .findMany({ where: { conversationId }, select: { userId: true } })
    .then((members) => {
      members.forEach(({ userId }) => {
        if (userId !== excludeUserId) broadcastToUser(userId, data)
      })
    })
}

function triggerAiBotLogic(
  app: FastifyInstance,
  conversation: any,
  message: any,
  senderIsAdmin: boolean,
  senderIsBot: boolean
) {
  const botMembers = conversation.members.filter((m: any) => m.user?.isBot || m.userId.startsWith('bot_'))

  app.log.info(`[BOT] Message in conv ${conversation.id}: senderIsBot=${senderIsBot}, senderIsAdmin=${senderIsAdmin}, bots=${botMembers.length}, paused=${conversation.isBotPaused}`)

  if (botMembers.length > 0 && !senderIsBot) {
    let shouldReply = false
    let currentPaused = conversation.isBotPaused

    if (senderIsAdmin) {
      app.log.info(`[BOT] Admin message detected, pausing bot in conv ${conversation.id}`)
      app.prisma.conversation.update({
        where: { id: conversation.id },
        data: { isBotPaused: true, adminLastMessageAt: new Date() }
      }).catch(console.error)
    } else {
      if (currentPaused) {
        if (!conversation.adminLastMessageAt) {
          app.prisma.conversation.update({
            where: { id: conversation.id },
            data: { isBotPaused: false }
          }).catch(console.error)
          currentPaused = false
          app.log.info(`[BOT] Bot auto-reactivated (no admin timestamp) in conv ${conversation.id}`)
        } else {
          const minutesSinceAdmin = (Date.now() - new Date(conversation.adminLastMessageAt).getTime()) / 60000
          app.log.info(`[BOT] Bot was paused, ${minutesSinceAdmin.toFixed(1)} min since admin message`)
          if (minutesSinceAdmin > 5) {
            app.prisma.conversation.update({
              where: { id: conversation.id },
              data: { isBotPaused: false }
            }).catch(console.error)
            currentPaused = false
            app.log.info(`[BOT] Bot auto-reactivated after 5 min in conv ${conversation.id}`)
          }
        }
      }

      if (!currentPaused) {
        shouldReply = true
      } else {
        app.log.info(`[BOT] Bot still paused in conv ${conversation.id}, not replying`)
      }
    }

    if (shouldReply) {
      const bot = botMembers[0]
      app.log.info(`[BOT] Triggering reply from ${bot.userId} in conv ${conversation.id}`)

      app.prisma.profile.findUnique({
        where: { userId: bot.userId },
        select: { displayName: true }
      }).then(botProfile => {
        const sendTyping = () => broadcastToConversation(app, conversation.id, {
          type: 'typing',
          userId: bot.userId,
          conversationId: conversation.id,
          displayName: botProfile?.displayName ?? 'Agent',
        }, bot.userId)

        sendTyping()
        const typingInterval = setInterval(sendTyping, 2000)

        app.prisma.message.findMany({
          where: { conversationId: conversation.id },
          orderBy: { createdAt: 'desc' },
          take: 12
        })
          .then(history => {
            const reversed = history.reverse()
            const formattedHistory = reversed
              .slice(0, reversed.length - 1)
              .map(m => ({ role: m.senderId === bot.userId ? 'bot' : 'user', content: m.content || '...' }))
            app.log.info(`[BOT] History length: ${formattedHistory.length}`)
            return aiService.generateSupportResponse(bot.userId, conversation.id, formattedHistory, message.content || '[Fichier/Image joint]', message.mediaUrl)
          })
          .then(replyContent => {
            app.log.info(`[BOT] Got reply: "${replyContent?.substring(0, 80)}..."`)
            if (replyContent) {
              return app.prisma.message.create({
                data: {
                  conversationId: conversation.id,
                  senderId: bot.userId,
                  type: 'TEXT',
                  content: replyContent
                },
                include: {
                  sender: { select: { profile: { select: { username: true, displayName: true, avatarUrl: true } } } }
                }
              })
            }
            return null
          })
          .then(replyMsg => {
            clearInterval(typingInterval)
            if (replyMsg) {
              broadcastToConversation(app, conversation.id, { type: 'new_message', message: replyMsg }, undefined)
              return app.prisma.conversation.update({
                where: { id: conversation.id },
                data: { lastMessageAt: new Date() }
              })
            }
          })
          .catch(err => {
            clearInterval(typingInterval)
            app.log.error(`[BOT] Error in bot response chain: ${String(err)}`)
          })
      })
    }
  }
}

export default async function chatRoutes(app: FastifyInstance) {

  // ── WebSocket endpoint ───────────────────────────────────────────────────
  app.get('/ws', { websocket: true }, async (socket, req) => {
    // Auth: expect ?token=<jwt> in query
    const { token } = req.query as { token?: string }
    if (!token) {
      socket.close(1008, 'Missing token')
      return
    }

    let userId: string
    try {
      const payload = app.jwt.verify<{ sub: string }>(token)
      userId = payload.sub
    } catch {
      socket.close(1008, 'Invalid token')
      return
    }

    // Register connection
    const wasOnline = isUserOnline(userId)
    if (!connections.has(userId)) connections.set(userId, new Set())
    connections.get(userId)!.add(socket)
    activeSockets.add(socket) // le client précise ensuite s'il passe en arrière-plan
    app.log.info(`WS connected: ${userId} (${connections.get(userId)!.size} sockets)`)
    if (!wasOnline) void broadcastPresence(app, userId, true)

    // Update last seen
    // Use updateMany so it silently skips if user not found (avoids P2025 crash)
    await app.prisma.user.updateMany({ where: { id: userId }, data: { lastSeenAt: new Date() } })

    // Connexions mortes (téléphone en veille, réseau coupé) : sans réponse au ping protocolaire,
    // la connexion est fermée → l'utilisateur n'est plus compté « en ligne » à tort.
    let isAlive = true
    socket.on('pong', () => { isAlive = true })
    const heartbeat = setInterval(() => {
      if (!isAlive) { socket.terminate(); return }
      isAlive = false
      try { socket.ping() } catch { /* fermeture en cours */ }
    }, 20_000)

    socket.on('message', async (raw: Buffer | string) => {
      isAlive = true
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: 'message' | 'typing' | 'read' | 'delivered' | 'call_start' | 'call_offer' | 'call_answer' | 'ice_candidate' | 'call_reject' | 'call_end'
          conversationId: string
          content?: string
          messageType?: string
          messageId?: string
        }

        // Ping applicatif du client : il vérifie ainsi que la connexion est vivante
        if ((msg as { type: string }).type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong' }))
          return
        }

        // App au premier plan (« active ») ou en arrière-plan (« away ») sur cet appareil
        if ((msg as { type: string }).type === 'presence') {
          const state = (msg as { state?: string }).state
          const before = isUserOnline(userId)
          if (state === 'away') activeSockets.delete(socket)
          else if (state === 'active') activeSockets.add(socket)
          const after = isUserOnline(userId)
          if (before !== after) void broadcastPresence(app, userId, after)
          return
        }

        if (msg.type === 'message' && msg.content) {
          // Verify member and fetch conversation with members
          const conversation = await app.prisma.conversation.findUnique({
            where: { id: msg.conversationId },
            include: { members: { include: { user: true } } }
          })
          if (!conversation) return

          const sender = conversation.members.find(m => m.userId === userId)
          if (!sender) return

          const message = await app.prisma.message.create({
            data: {
              conversationId: msg.conversationId,
              senderId: userId,
              type: (msg.messageType as any) || 'TEXT',
              content: msg.content,
            },
            include: {
              sender: { select: { profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
            },
          })

          await app.prisma.conversation.update({
            where: { id: msg.conversationId },
            data: { lastMessageAt: new Date() },
          })

          // Broadcast to all conversation members except the sender
          broadcastToConversation(app, msg.conversationId, {
            type: 'new_message',
            message,
          }, userId)

          // AI Bot Logic has been moved out
        }

        if (msg.type === 'typing') {
          // Get sender display name for the typing indicator
          const profile = await app.prisma.profile.findUnique({
            where: { userId },
            select: { displayName: true },
          })
          broadcastToConversation(app, msg.conversationId, {
            type: 'typing',
            userId,
            conversationId: msg.conversationId,
            displayName: profile?.displayName ?? 'Quelqu\'un',
          }, userId)
        }

        if (msg.type === 'read' && msg.messageId) {
          await app.prisma.conversationMember.updateMany({
            where: { conversationId: msg.conversationId, userId },
            data: { lastReadAt: new Date(), lastDeliveredAt: new Date() }, // Si lu, c'est aussi distribué
          })
          broadcastToConversation(app, msg.conversationId, {
            type: 'read',
            userId,
            conversationId: msg.conversationId,
            messageId: msg.messageId,
          }, userId)
        }

        if (msg.type === 'delivered' && msg.messageId) {
          await app.prisma.conversationMember.updateMany({
            where: { conversationId: msg.conversationId, userId },
            data: { lastDeliveredAt: new Date() },
          })
          broadcastToConversation(app, msg.conversationId, {
            type: 'delivered',
            userId,
            conversationId: msg.conversationId,
            messageId: msg.messageId,
          }, userId)
        }

        // WebRTC Signaling
        if (['call_start', 'call_offer', 'call_answer', 'ice_candidate', 'call_reject', 'call_end'].includes(msg.type)) {
          // Simply relay the signaling message to other members in the conversation
          broadcastToConversation(app, msg.conversationId, {
            ...msg,
            userId, // append the sender's userId so the receiver knows who it's from
          }, userId)

          // When a call_offer arrives, send a FCM push to all offline members
          // so they receive an incoming call notification even when the app is closed
          if (msg.type === 'call_offer') {
            try {
              // Get caller profile
              const callerProfile = await app.prisma.profile.findUnique({
                where: { userId },
                select: { displayName: true, avatarUrl: true },
              })
              const callerName = callerProfile?.displayName ?? 'Quelqu\'un'
              const mediaType = (msg as any).mediaType ?? 'audio'
              const mediaLabel = mediaType === 'video' ? 'vidéo' : 'audio'

              // Get all members except the caller
              const members = await app.prisma.conversationMember.findMany({
                where: { conversationId: msg.conversationId, userId: { not: userId } },
                select: { userId: true },
              })

              // Only send FCM push if the user is NOT connected via WebSocket.
              // If they are online via WS, the call_offer was already relayed above.
              // Sending FCM to an online user would cause a DUPLICATE call_offer on the client
              // which triggers an auto-reject (callStatus !== 'IDLE') and silently kills the call.
              await Promise.allSettled(
                members.map(async ({ userId: recipientId }) => {
                  const isOnline = connections.has(recipientId) && connections.get(recipientId)!.size > 0
                  if (isOnline) {
                    app.log.info(`[FCM] Skipping push for ${recipientId} — already online via WS`)
                    return
                  }
                  await sendPushToUser(app.prisma, recipientId, {
                    title: `📞 Appel ${mediaLabel} entrant`,
                    body: `${callerName} vous appelle`,
                    isCall: true,
                    data: {
                      type: 'INCOMING_CALL',
                      conversationId: msg.conversationId,
                      callerId: userId,
                      mediaType,
                      offer: JSON.stringify((msg as any).offer ?? null),
                      callerName,
                      callerAvatar: callerProfile?.avatarUrl ?? '',
                      wsRelayed: 'false',
                    },
                  })
                })
              )
            } catch (callPushErr) {
              app.log.warn(`[FCM] Failed to send call push: ${String(callPushErr)}`)
            }
          }
        }
      } catch (e) {
        app.log.error(e)
      }
    })

    socket.on('close', () => {
      clearInterval(heartbeat)
      // Socket déjà fermé ici (readyState ≠ OPEN) : on se fie à son état actif juste avant la fermeture
      const wasOnline = activeSockets.has(socket) || isUserOnline(userId)
      activeSockets.delete(socket)
      connections.get(userId)?.delete(socket)
      if (connections.get(userId)?.size === 0) connections.delete(userId)
      app.log.info(`WS disconnected: ${userId}`)
      if (wasOnline && !isUserOnline(userId)) {
        void broadcastPresence(app, userId, false)
        app.prisma.user.updateMany({ where: { id: userId }, data: { lastSeenAt: new Date() } }).catch(() => {})
      }
    })
  })

  // ── Public REST endpoints ──────────────────────────────────────────────────
  // List public groups for discovery
  app.get('/conversations/groups/discover', async (req, reply) => {
    const { limit = '10', offset = '0', search } = req.query as any

    const groups = await app.prisma.conversation.findMany({
      where: {
        isGroup: true,
        ...(search && { name: { contains: search, mode: 'insensitive' } }),
      },
      include: {
        _count: { select: { members: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: Number(limit),
      skip: Number(offset),
    })

    return reply.send({ data: groups })
  })

  // ── Protected REST endpoints ───────────────────────────────────────────────
  app.register(async function (app) {
    app.addHook('preHandler', app.authenticate)

  // POST /conversations/:conversationId/messages — persister un message
  app.post(
    '/conversations/:conversationId/messages',
    async (req, reply) => {
      const { sub, role } = req.user as { sub: string; role?: string }
      const { conversationId } = req.params as { conversationId: string }
      const { content, type = 'TEXT', mediaUrl, caption, replyToId } = req.body as { content?: string; type?: string; mediaUrl?: string; caption?: string; replyToId?: string }

      let finalContent = content
      let finalMediaUrl = mediaUrl

      // Compatibility: The frontend used to send the image URL in `content`.
      // If we receive a media URL in `mediaUrl`, we use it. If we only receive `content` but type is IMAGE/VIDEO/FILE,
      // it means the old behavior where the URL is in `content`.
      if ((type === 'IMAGE' || type === 'VIDEO' || type === 'FILE' || type === 'AUDIO') && !mediaUrl) {
        finalMediaUrl = content
        finalContent = caption
      }

      if (!finalContent?.trim() && !finalMediaUrl?.trim()) return reply.code(400).send({ error: 'Content or media required' })

      const conversation = await app.prisma.conversation.findUnique({
        where: { id: conversationId },
        include: { members: { include: { user: true } } }
      })

      if (!conversation) return reply.code(404).send({ error: 'Conversation not found' })

      let member = conversation.members.find(m => m.userId === sub)
      let effectiveSenderId = sub

      if (role === 'ADMIN') {
        const botMember = conversation.members.find(m => m.user.isBot || m.userId.startsWith('bot_'))
        if (!botMember) {
          return reply.code(403).send({ error: 'Impossible de répondre (aucun bot dans cette conversation)' })
        }
        effectiveSenderId = botMember.userId
        // Admin overrides member check
      } else {
        if (!member) return reply.code(403).send({ error: 'Not a member' })
      }

      if (role !== 'ADMIN' && !conversation.isGroup) {
        // It's a DM, check if the other member has blocked this user or if this user has blocked the other
        const otherMember = conversation.members.find(m => m.userId !== sub)
        if (otherMember) {
          const block = await app.prisma.friendship.findFirst({
            where: {
              status: 'BLOCKED',
              OR: [
                { initiatorId: sub, receiverId: otherMember.userId },
                { initiatorId: otherMember.userId, receiverId: sub }
              ]
            }
          })
          if (block) {
            return reply.code(403).send({ error: 'Impossible d\'envoyer un message.' })
          }
        }
      }

      const message = await app.prisma.message.create({
        data: { conversationId, senderId: effectiveSenderId, content: finalContent, mediaUrl: finalMediaUrl, type: type as any, replyToId },
        include: {
          sender: {
            select: {
              id: true,
              profile: { select: { username: true, displayName: true, avatarUrl: true } },
            },
          },
          replyTo: { select: { id: true, content: true, type: true, sender: { select: { profile: { select: { displayName: true } } } } } },
        },
      })

      await app.prisma.conversation.update({
        where: { id: conversationId },
        data: { 
          lastMessageAt: new Date(),
          ...(role === 'ADMIN' ? { isBotPaused: true, adminLastMessageAt: new Date() } : {})
        },
      })

      // Notifier les autres membres en temps réel
      broadcastToConversation(app, conversationId, { type: 'new_message', message }, sub)

      const groupName = conversation.name || (conversation.isGroup ? 'Groupe' : message.sender.profile?.displayName)

      // Notify other members who are offline/not the sender
      // (sauf ceux qui ont mis la discussion en sourdine : ni notification, ni push)
      const offlineMembers = conversation?.members.filter(m => m.userId !== sub && !isMutedNow(m.mutedUntil)) || []
      
      const safeContentForBody = finalContent || ''

      if (offlineMembers.length > 0) {
        await app.prisma.notification.createMany({
          data: offlineMembers.map(m => ({
            userId: m.userId,
            type: 'NEW_MESSAGE',
            title: `Nouveau message dans ${groupName}`,
            body: `${message.sender.profile?.displayName}: ${safeContentForBody.substring(0, 50)}${safeContentForBody.length > 50 ? '...' : ''}`,
            data: { conversationId, messageId: message.id }
          }))
        })

        const safeContent = finalContent || ''
        const senderName = message.sender.profile?.displayName ?? 'Quelqu\'un'
        const msgPreviewRaw = type === 'TEXT'
          ? safeContent.substring(0, 60) + (safeContent.length > 60 ? '...' : '')
          : type === 'IMAGE' ? '📷 Photo'
          : type === 'VIDEO' ? '🎥 Vidéo'
          : type === 'AUDIO' ? '🎵 Message vocal'
          : safeContent.substring(0, 60)

        const isGroup = conversation?.isGroup === true;
        const pushTitle = isGroup ? (conversation.name || 'Groupe') : senderName;
        const pushBody = isGroup ? `${senderName}: ${msgPreviewRaw}` : msgPreviewRaw;

        await Promise.allSettled(
          offlineMembers.map(({ userId: recipientId }) =>
            sendPushToUser(app.prisma, recipientId, {
              title: pushTitle,
              body: pushBody,
              data: {
                type: 'NEW_MESSAGE',
                conversationId,
                messageId: message.id,
                senderId: effectiveSenderId,  // lets client suppress own-msg notifications
              },
            })
          )
        )
      }

      // Trigger AI bot logic if applicable
      triggerAiBotLogic(
        app,
        conversation,
        message,
        role === 'ADMIN',
        role !== 'ADMIN' && effectiveSenderId.startsWith('bot_')
      )

      return reply.code(201).send(message)
    }
  )

  app.post('/conversations/:id/read', async (req, reply) => {
    const { sub, role } = req.user as { sub: string; role?: string }
    const { id } = req.params as { id: string }
    
    if (role === 'ADMIN') return reply.send({ success: true }) // Admins don't trigger read receipts

    await app.prisma.conversationMember.updateMany({
      where: {
        conversationId: id,
        userId: sub,
      },
      data: { lastReadAt: new Date() }
    })
    
    return reply.send({ success: true })
  })

  // List conversations
  app.get('/conversations', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { limit = '20', offset = '0', includeRadar, onlyRadar } = req.query as any

    // Par défaut : sans les discussions OUT RADAR. onlyRadar=true : uniquement elles (onglet OUT RADAR).
    const radarFilter = onlyRadar === 'true'
      ? { conversation: { isRadar: true } }
      : includeRadar === 'true' ? {} : { conversation: { isRadar: false } }

    const convos = await app.prisma.conversationMember.findMany({
      where: {
        userId: sub,
        ...radarFilter,
      },
      include: {
        conversation: {
          include: {
            members: {
              include: { user: { select: { profile: { select: { username: true, displayName: true, avatarUrl: true } } } } },
            },
            messages: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              include: { sender: { select: { profile: { select: { displayName: true } } } } },
            },
            event: { select: { coverUrl: true, title: true } },
          },
        },
      },
      orderBy: { conversation: { lastMessageAt: 'desc' } },
      take: Number(limit),
      skip: Number(offset),
    })

    const convosWithUnread = await Promise.all(
      convos.map(async (c) => {
        // Count messages from others (not self) after last read — avoids showing own sends as "unread"
        const unreadCount = c.lastReadAt
          ? await app.prisma.message.count({
              where: {
                conversationId: c.conversationId,
                createdAt: { gt: c.lastReadAt },
                senderId: { not: sub },
              },
            })
          : await app.prisma.message.count({
              where: {
                conversationId: c.conversationId,
                senderId: { not: sub },
              },
            })

        // « Effacer la discussion » : le dernier message n'est plus montré s'il est antérieur à l'effacement
        const visibleMessages = c.clearedAt
          ? c.conversation.messages.filter((m) => m.createdAt > c.clearedAt!)
          : c.conversation.messages

        // Discussion privée : l'interlocuteur est-il en ligne (app ouverte au premier plan) ?
        const other = c.conversation.isGroup ? undefined : c.conversation.members.find((m) => m.userId !== sub)
        const otherOnline = !!other && isUserOnline(other.userId)

        return {
          ...c.conversation,
          otherOnline,
          messages: visibleMessages,
          // Always use the live event title if available — avoids showing stale Conversation.name
          // when the organizer renames the event after the conversation was created.
          name: c.conversation.event?.title ?? c.conversation.name,
          avatarUrl: c.conversation.avatarUrl || c.conversation.event?.coverUrl || null,
          eventId: c.conversation.eventId,
          unread: unreadCount,
        }
      })
    )

    return reply.send({ data: convosWithUnread })
  })

  // Get or create DM conversation
  app.post('/conversations/dm', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { userId } = req.body as { userId: string }

    if (sub === userId) return reply.code(400).send({ error: 'Cannot DM yourself' })

    // Check if there is a block
    const block = await app.prisma.friendship.findFirst({
      where: {
        status: 'BLOCKED',
        OR: [
          { initiatorId: sub, receiverId: userId },
          { initiatorId: userId, receiverId: sub }
        ]
      }
    })

    if (block) {
      return reply.code(403).send({ error: 'Impossible de contacter cet utilisateur.' })
    }

    // Check if DM already exists
    const existing = await app.prisma.conversation.findFirst({
      where: {
        isGroup: false,
        members: { every: { userId: { in: [sub, userId] } } },
      },
      include: {
        members: {
          include: {
            user: { select: { profile: { select: { displayName: true, avatarUrl: true, username: true } } } },
          },
        },
      },
    })

    if (existing && existing.members.length === 2) return reply.send(existing)

    const conversation = await app.prisma.conversation.create({
      data: {
        isGroup: false,
        members: {
          create: [{ userId: sub }, { userId }],
        },
      },
      include: {
        members: {
          include: {
            user: { select: { profile: { select: { displayName: true, avatarUrl: true, username: true } } } },
          },
        },
      },
    })

    // If chatting with a bot, send a welcome message automatically
    const targetUser = await app.prisma.user.findUnique({
      where: { id: userId },
      select: { isBot: true, botPrompt: true, profile: true }
    })

    if (targetUser?.isBot) {
      const botName = targetUser.profile?.displayName || 'votre agent'
      const welcomePrompt = `Bonjour ! Je suis ${botName}, votre agent de support Let's Out. Comment puis-je vous aider aujourd'hui ?`
      app.prisma.message.create({
        data: {
          conversationId: conversation.id,
          senderId: userId,
          type: 'TEXT',
          content: welcomePrompt
        },
        include: { sender: { select: { profile: { select: { username: true, displayName: true, avatarUrl: true } } } } }
      }).then(welcomeMsg => {
        broadcastToConversation(app, conversation.id, { type: 'new_message', message: welcomeMsg }, undefined)
        return app.prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } })
      }).catch(console.error)
    }

    return reply.code(201).send(conversation)
  })

  // Get conversation linked to an event
  app.get('/conversations/by-event/:eventId', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { eventId } = req.params as { eventId: string }

    const conversation = await app.prisma.conversation.findUnique({
      where: { eventId },
      include: {
        members: {
          include: {
            user: { select: { profile: { select: { displayName: true, avatarUrl: true, username: true } } } },
          },
        },
      },
    })

    if (!conversation) return reply.code(404).send({ error: 'Conversation not found' })

    // Check if user is a member
    const isMember = conversation.members.some((m) => m.userId === sub)
    if (!isMember) {
      // Quitter le chat ne retire pas de l'événement : un participant confirmé (ou un organisateur)
      // qui a quitté la discussion y est réintégré en l'ouvrant depuis la fiche de l'événement.
      const ev = await app.prisma.event.findUnique({ where: { id: eventId }, select: { creatorId: true, coHostIds: true } })
      const isOrganizer = !!ev && (ev.creatorId === sub || (ev.coHostIds || []).includes(sub))
      const confirmed = isOrganizer || !!(await app.prisma.booking.findFirst({
        where: { userId: sub, eventId, status: 'CONFIRMED' },
        select: { id: true },
      }))
      if (!confirmed) return reply.code(403).send({ error: 'Not a member. Join the event first.' })
      await app.prisma.conversationMember.upsert({
        where: { conversationId_userId: { conversationId: conversation.id, userId: sub } },
        create: { conversationId: conversation.id, userId: sub },
        update: {},
      })
    }

    return reply.send(conversation)
  })

  // ── Admin Bot Management ──────────────────────────────────────────────────
  app.get('/admin/bots', { preHandler: [app.requireAdmin] }, async (_req, reply) => {
    try {
      const bots = await app.prisma.user.findMany({
        where: { isBot: true },
        include: { profile: true }
      })
      return bots
    } catch (err) {
      app.log.error(`[admin/bots] ${String(err)}`)
      reply.code(500)
      return { error: 'Erreur lors de la récupération des agents IA.' }
    }
  })

  app.put('/admin/bots/:id', { preHandler: [app.requireAdmin] }, async (req, reply) => {
    try {
      const { id } = req.params as { id: string }
      const { botPrompt } = req.body as { botPrompt: string }
      const updated = await app.prisma.user.update({
        where: { id },
        data: { botPrompt }
      })
      return updated
    } catch (err) {
      app.log.error(`[admin/bots PUT] ${String(err)}`)
      reply.code(500)
      return { error: 'Erreur lors de la mise à jour de l\'agent.' }
    }
  })

  app.get('/admin/bot-conversations', { preHandler: [app.requireAdmin] }, async (_req, reply) => {
    try {
      const conversations = await app.prisma.conversation.findMany({
        where: {
          members: { some: { user: { isBot: true } } }
        },
        include: {
          // Use a separate select to avoid crash when a member's user was hard-deleted
          members: {
            include: {
              user: {
                select: {
                  id: true,
                  isBot: true,
                  profile: {
                    select: {
                      displayName: true,
                      avatarUrl: true,
                      username: true,
                    }
                  }
                }
              }
            }
          },
          messages: { orderBy: { createdAt: 'desc' }, take: 1 }
        },
        orderBy: { lastMessageAt: 'desc' }
      })
      // Filter out members whose user record was hard-deleted (user = null)
      const safe = conversations.map(conv => ({
        ...conv,
        members: conv.members.filter(m => m.user !== null)
      }))
      return safe
    } catch (err) {
      app.log.error(`[admin/bot-conversations] ${String(err)}`)
      reply.code(500)
      return { error: 'Erreur lors de la récupération des conversations de support.' }
    }
  })

  // Get messages in a conversation
  app.get('/conversations/:id/messages', async (req, reply) => {
    const { sub, role } = req.user as { sub: string; role?: string }
    const { id } = req.params as { id: string }
    const { limit = '50', before } = req.query as any

    const member = await app.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: id, userId: sub } },
    })
    if (!member && role !== 'ADMIN') return reply.code(403).send({ error: 'Not a member' })

    const messages = await app.prisma.message.findMany({
      where: {
        conversationId: id,
        isDeleted: false,
        ...((before || member?.clearedAt) && {
          createdAt: {
            ...(before && { lt: new Date(before) }),
            ...(member?.clearedAt && { gt: member.clearedAt }),
          },
        }),
      },
      include: {
        sender: { select: { id: true, profile: { select: { username: true, displayName: true, avatarUrl: true } } } },
        replyTo: { select: { id: true, content: true, type: true, sender: { select: { profile: { select: { displayName: true } } } } } },
        reactions: {
          include: { user: { select: { id: true, profile: { select: { displayName: true } } } } },
        },
        poll: {
          include: {
            options: {
              include: {
                votes: {
                  include: {
                    user: {
                      select: { id: true, profile: { select: { displayName: true, avatarUrl: true } } },
                    },
                  },
                },
              },
              orderBy: { order: 'asc' },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: Number(limit),
    })

    return reply.send({ data: messages.reverse() })
  })

  // Add or toggle a reaction on a message
  app.post('/messages/:id/react', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { emoji } = req.body as { emoji: string }

    if (!emoji) return reply.code(400).send({ error: 'emoji required' })

    const msg = await app.prisma.message.findUnique({ where: { id }, select: { id: true, conversationId: true } })
    if (!msg) return reply.code(404).send({ error: 'Message not found' })

    // Check membership
    const member = await app.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: msg.conversationId, userId: sub } },
    })
    if (!member) return reply.code(403).send({ error: 'Not a member' })

    // Toggle: if same emoji already exists, delete it; otherwise upsert
    const existing = await app.prisma.messageReaction.findUnique({
      where: { messageId_userId_emoji: { messageId: id, userId: sub, emoji } }
    })

    if (existing) {
      await app.prisma.messageReaction.delete({ where: { id: existing.id } })
    } else {
      await app.prisma.messageReaction.create({ data: { messageId: id, userId: sub, emoji } })
    }

    // Fetch updated reactions
    const reactions = await app.prisma.messageReaction.findMany({
      where: { messageId: id },
      include: { user: { select: { id: true, profile: { select: { displayName: true } } } } },
    })

    // Broadcast to all conversation members
    broadcastToConversation(app, msg.conversationId, {
      type: 'reaction_update',
      messageId: id,
      reactions,
    })

    return reply.send({ reactions })
  })

  // Delete message (soft delete)
  app.delete('/messages/:id', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const msg = await app.prisma.message.findUnique({ where: { id } })
    if (!msg) return reply.code(404).send({ error: 'Message not found' })
    if (msg.senderId !== sub) return reply.code(403).send({ error: 'Forbidden' })

    await app.prisma.message.update({ where: { id }, data: { isDeleted: true, content: null } })
    
    // Broadcast message deletion
    broadcastToConversation(app, msg.conversationId, { type: 'message_deleted', messageId: msg.id }, sub)

    return reply.send({ message: 'Deleted' })
  })

  // ── Create a Poll in a conversation ───────────────────────────────────────
  app.post('/conversations/:id/polls', async (req, reply) => {
    const { sub, role } = req.user as { sub: string; role?: string }
    const { id: conversationId } = req.params as { id: string }
    const {
      question,
      options,
      durationDays = null,
    } = req.body as {
      question?: string
      options?: string[]
      allowMultiple?: boolean
      durationDays?: number | null
    }

    if (!question || !question.trim()) {
      return reply.code(400).send({ error: 'La question du sondage est requise.' })
    }

    const cleanOptions = (options || [])
      .map((o) => (typeof o === 'string' ? o.trim() : ''))
      .filter((o) => o.length > 0)

    if (cleanOptions.length < 2) {
      return reply.code(400).send({ error: 'Un sondage doit comporter au moins 2 options.' })
    }

    if (cleanOptions.length > 25) {
      return reply.code(400).send({ error: 'Un sondage ne peut pas dépasser 25 options.' })
    }

    const conversation = await app.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { members: { include: { user: true } } },
    })
    if (!conversation) return reply.code(404).send({ error: 'Conversation non trouvée.' })

    const member = conversation.members.find((m) => m.userId === sub)
    if (!member && role !== 'ADMIN') return reply.code(403).send({ error: 'Vous ne faites pas partie de cette conversation.' })

    let expiresAt: Date | null = null
    if (durationDays && Number(durationDays) > 0) {
      expiresAt = new Date(Date.now() + Number(durationDays) * 24 * 60 * 60 * 1000)
    }

    // Créer le message de type POLL avec le sondage et ses options (un seul choix par utilisateur)
    const message = await app.prisma.message.create({
      data: {
        conversationId,
        senderId: sub,
        type: 'POLL',
        content: question.trim(),
        poll: {
          create: {
            question: question.trim(),
            allowMultiple: false,
            expiresAt,
            options: {
              create: cleanOptions.map((text, idx) => ({
                text,
                order: idx,
              })),
            },
          },
        },
      },
      include: {
        sender: {
          select: {
            id: true,
            profile: { select: { username: true, displayName: true, avatarUrl: true } },
          },
        },
        poll: {
          include: {
            options: {
              include: {
                votes: {
                  include: {
                    user: {
                      select: { id: true, profile: { select: { displayName: true, avatarUrl: true } } },
                    },
                  },
                },
              },
              orderBy: { order: 'asc' },
            },
          },
        },
      },
    })

    await app.prisma.conversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date() },
    })

    // Broadcast à la conversation
    broadcastToConversation(app, conversationId, { type: 'new_message', message }, sub)

    // Notifier les membres hors ligne (sauf discussion mise en sourdine)
    const offlineMembers = conversation.members.filter((m) => m.userId !== sub && !isMutedNow(m.mutedUntil))
    if (offlineMembers.length > 0) {
      const groupName = conversation.name || 'Discussion'
      const senderName = message.sender.profile?.displayName || "Quelqu'un"
      const title = conversation.isGroup ? (conversation.name || 'Groupe') : senderName
      const body = `📊 ${senderName} a créé un sondage : ${question.trim()}`

      await app.prisma.notification.createMany({
        data: offlineMembers.map((m) => ({
          userId: m.userId,
          type: 'NEW_MESSAGE',
          title: `Nouveau sondage dans ${groupName}`,
          body,
          data: { conversationId, messageId: message.id },
        })),
      })

      await Promise.allSettled(
        offlineMembers.map(({ userId: recipientId }) =>
          sendPushToUser(app.prisma, recipientId, {
            title,
            body,
            data: {
              type: 'NEW_MESSAGE',
              conversationId,
              messageId: message.id,
              senderId: sub,
            },
          })
        )
      )
    }

    return reply.code(201).send({ data: message })
  })

  // ── Vote / Toggle vote on a poll option ──────────────────────────────────
  app.post('/polls/:id/vote', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id: pollId } = req.params as { id: string }
    const { optionId } = req.body as { optionId: string }

    if (!optionId) {
      return reply.code(400).send({ error: 'optionId requis' })
    }

    const poll = await app.prisma.poll.findUnique({
      where: { id: pollId },
      include: {
        message: { select: { id: true, conversationId: true } },
        options: { select: { id: true } },
      },
    })

    if (!poll) return reply.code(404).send({ error: 'Sondage non trouvé.' })

    if (poll.isClosed || (poll.expiresAt && poll.expiresAt < new Date())) {
      return reply.code(400).send({ error: 'Ce sondage est clôturé.' })
    }

    // Vérifier l'appartenance à la conversation
    const member = await app.prisma.conversationMember.findUnique({
      where: {
        conversationId_userId: {
          conversationId: poll.message.conversationId,
          userId: sub,
        },
      },
    })
    if (!member) return reply.code(403).send({ error: 'Non autorisé' })

    const targetOption = poll.options.find((o) => o.id === optionId)
    if (!targetOption) return reply.code(404).send({ error: 'Option non trouvée dans ce sondage.' })

    // Vérifier si l'utilisateur a déjà voté pour cette option
    const existingVote = await app.prisma.pollVote.findUnique({
      where: {
        optionId_userId: { optionId, userId: sub },
      },
    })

    if (existingVote) {
      // Annuler ce vote
      await app.prisma.pollVote.delete({
        where: { id: existingVote.id },
      })
    } else {
      // Un seul choix par utilisateur : supprimer tout vote existant pour ce sondage
      const allOptionIds = poll.options.map((o) => o.id)
      await app.prisma.pollVote.deleteMany({
        where: {
          optionId: { in: allOptionIds },
          userId: sub,
        },
      })

      await app.prisma.pollVote.create({
        data: {
          optionId,
          userId: sub,
        },
      })
    }

    // Récupérer le sondage mis à jour complet
    const updatedPoll = await app.prisma.poll.findUnique({
      where: { id: pollId },
      include: {
        options: {
          include: {
            votes: {
              include: {
                user: {
                  select: { id: true, profile: { select: { displayName: true, avatarUrl: true } } },
                },
              },
            },
          },
          orderBy: { order: 'asc' },
        },
        message: {
          select: { id: true, conversationId: true },
        },
      },
    })

    // Broadcast en temps réel de la mise à jour du sondage
    broadcastToConversation(
      app,
      poll.message.conversationId,
      {
        type: 'poll_voted',
        messageId: poll.message.id,
        poll: updatedPoll,
      },
      undefined
    )

    return reply.send({ data: updatedPoll })
  })

  // ── Get single conversation details ─────────────────────────────────────────
  app.get('/conversations/:id', async (req, reply) => {
    const { sub, role } = req.user as { sub: string; role?: string }
    const { id } = req.params as { id: string }

    const member = await app.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: id, userId: sub } },
    })
    if (!member && role !== 'ADMIN') return reply.code(403).send({ error: 'Not a member' })

    const conversation = await app.prisma.conversation.findUnique({
      where: { id },
      include: {
        members: {
          include: {
            user: {
              select: {
                profile: { select: { displayName: true, avatarUrl: true, username: true } },
              },
            },
          },
        },
      },
    })

    if (!conversation) return reply.code(404).send({ error: 'Conversation not found' })

    // For DM conversations, check if there's a block between the two users
    let blockStatus: 'none' | 'i_blocked' | 'they_blocked' = 'none'
    if (!conversation.isGroup) {
      const otherMemberId = conversation.members.find(m => m.userId !== sub)?.userId
      if (otherMemberId) {
        const block = await app.prisma.friendship.findFirst({
          where: {
            status: 'BLOCKED',
            OR: [
              { initiatorId: sub, receiverId: otherMemberId },
              { initiatorId: otherMemberId, receiverId: sub },
            ]
          }
        })
        if (block) {
          blockStatus = block.initiatorId === sub ? 'i_blocked' : 'they_blocked'
        }
      }
    }

    return reply.send({ ...conversation, blockStatus })

  })

  // ── Leave group conversation ────────────────────────────────────────────────
  app.delete('/conversations/:id/leave', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const member = await app.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: id, userId: sub } },
      include: { conversation: true },
    })

    if (!member) return reply.code(403).send({ error: 'Not a member' })
    if (!member.conversation.isGroup) return reply.code(400).send({ error: 'Cannot leave a direct conversation' })

    await app.prisma.conversationMember.delete({
      where: { conversationId_userId: { conversationId: id, userId: sub } },
    })

    return reply.send({ success: true })
  })

  // ── Update conversation (avatarUrl, name) ──────────────────────────────────
  app.patch('/conversations/:id', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { avatarUrl, name } = req.body as { avatarUrl?: string; name?: string }

    const member = await app.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: id, userId: sub } },
    })
    if (!member) return reply.code(403).send({ error: 'Not a member' })

    const updated = await app.prisma.conversation.update({
      where: { id },
      data: {
        ...(avatarUrl !== undefined ? { avatarUrl } : {}),
        ...(name !== undefined ? { name } : {}),
      },
    })
    return reply.send({ success: true, conversation: updated })
  })

  // ── Create group conversation ────────────────────────────────────────────────
  app.post('/conversations/group', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { name, memberIds, avatarUrl } = req.body as {
      name: string
      memberIds: string[]
      avatarUrl?: string
    }

    if (!name || !memberIds?.length) {
      return reply.code(400).send({ error: 'name and memberIds are required' })
    }

    // Always include creator
    const allMemberIds = [...new Set([sub, ...memberIds])]

    const conversation = await app.prisma.conversation.create({
      data: {
        name,
        isGroup: true,
        avatarUrl,
        members: {
          create: allMemberIds.map((userId) => ({
            userId,
            isAdmin: userId === sub,
          })),
        },
      },
      include: {
        members: {
          include: {
            user: { select: { profile: { select: { displayName: true, avatarUrl: true, username: true } } } },
          },
        },
      },
    })

    return reply.code(201).send(conversation)
  })

  // ── Add member to a group ────────────────────────────────────────────────────
  app.post('/conversations/:id/members', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { userId } = req.body as { userId: string }

    const member = await app.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: id, userId: sub } },
    })
    if (!member?.isAdmin) return reply.code(403).send({ error: 'Admin only' })

    await app.prisma.conversationMember.upsert({
      where: { conversationId_userId: { conversationId: id, userId } },
      create: { conversationId: id, userId },
      update: {},
    })

    return reply.send({ message: 'Member added' })
  })

  // ── Join a public group ──────────────────────────────────────────────────────
  app.post('/conversations/:id/join', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }

    const conversation = await app.prisma.conversation.findUnique({
      where: { id },
      include: { event: true },
    })

    if (!conversation || !conversation.isGroup) {
      return reply.code(404).send({ error: 'Public group not found' })
    }

    // Groups tied to a private or approval-gated event are not open-join:
    // only the organizer/co-hosts or users with a CONFIRMED booking may enter.
    const event = conversation.event
    if (event && (event.isPrivate || event.requiresApproval)) {
      const isOrganizer = event.creatorId === sub || (event.coHostIds || []).includes(sub)
      if (!isOrganizer) {
        const booking = await app.prisma.booking.findUnique({
          where: { userId_eventId: { userId: sub, eventId: event.id } },
        })
        if (!booking || booking.status !== 'CONFIRMED') {
          return reply.code(403).send({ error: 'Vous devez avoir rejoint cet événement pour accéder à sa discussion.' })
        }
      }
    }

    await app.prisma.conversationMember.upsert({
      where: { conversationId_userId: { conversationId: id, userId: sub } },
      create: { conversationId: id, userId: sub },
      update: {},
    })

    return reply.code(201).send({ message: 'Joined group' })
  })

  // Get real-time presence for a conversation
  app.get('/conversations/:id/presence', async (req, reply) => {
    const { sub, role } = req.user as { sub: string; role?: string }
    const { id } = req.params as { id: string }

    const conversation = await app.prisma.conversation.findUnique({
      where: { id },
      include: { members: true }
    })

    if (!conversation) return reply.code(404).send({ error: 'Not found' })
    if (role !== 'ADMIN' && !conversation.members.some((m: any) => m.userId === sub)) return reply.code(403).send({ error: 'Forbidden' })

    // Count how many members (excluding the current user) are online
    let onlineCount = 0
    let isOtherOnline = false

    conversation.members.forEach((m: any) => {
      if (m.userId === sub) return
      const isOnline = isUserOnline(m.userId)
      if (isOnline) {
        onlineCount++
        isOtherOnline = true
      }
    })

    return reply.send({ onlineCount, isOtherOnline, totalMembers: conversation.members.length })
  })

  // Mute/unmute a conversation
  // « Effacer la discussion » : vide l'historique POUR MOI uniquement (les autres membres gardent tout)
  app.post('/conversations/:id/clear', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const member = await app.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: id, userId: sub } },
      select: { id: true },
    })
    if (!member) return reply.code(403).send({ error: 'Not a member' })
    const now = new Date()
    await app.prisma.conversationMember.update({
      where: { id: member.id },
      // Messages effacés = plus de non-lus
      data: { clearedAt: now, lastReadAt: now },
    })
    return reply.send({ success: true, clearedAt: now })
  })

  // Rechercher dans la discussion (textes et légendes de photos), messages visibles par moi uniquement
  app.get('/conversations/:id/messages/search', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const q = String((req.query as { q?: string }).q ?? '').trim()
    if (q.length < 2 || q.length > 100) return reply.send({ data: [] })
    const member = await app.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: id, userId: sub } },
      select: { clearedAt: true },
    })
    if (!member) return reply.code(403).send({ error: 'Not a member' })
    const results = await app.prisma.message.findMany({
      where: {
        conversationId: id,
        isDeleted: false,
        type: { in: ['TEXT', 'IMAGE'] },
        content: { contains: q, mode: 'insensitive' },
        NOT: { content: { startsWith: 'http' } }, // URL de fichier, pas une légende
        ...(member.clearedAt && { createdAt: { gt: member.clearedAt } }),
      },
      select: {
        id: true, content: true, type: true, createdAt: true, senderId: true,
        sender: { select: { profile: { select: { displayName: true } } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    })
    return reply.send({ data: results })
  })

  app.post('/conversations/:id/mute', async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { id } = req.params as { id: string }
    const { mutedUntil } = req.body as { mutedUntil?: string | null } // null to unmute

    const member = await app.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: id, userId: sub } }
    })

    if (!member) return reply.code(403).send({ error: 'Forbidden' })

    await app.prisma.conversationMember.update({
      where: { conversationId_userId: { conversationId: id, userId: sub } },
      data: { mutedUntil: mutedUntil ? new Date(mutedUntil) : null }
    })

    return reply.send({ success: true })
  })

  }) // End of protected routes
}
