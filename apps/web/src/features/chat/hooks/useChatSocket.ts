/**
 * WebSocket Singleton — une seule connexion WS partagée dans toute l'app.
 *
 * PROBLÈME résolu : auparavant, chaque composant qui appelait useChatSocket()
 * créait sa propre connexion WebSocket. Résultat : useWebRTC (dans CallOverlay)
 * envoyait les signaux via un WS différent de celui qui recevait les messages,
 * et les signaux pouvaient être perdus si la connexion n'était pas encore établie.
 *
 * SOLUTION : un seul WebSocket maintenu ici. Tous les composants partagent la
 * même connexion via useChatSocket().
 */

import { useAuthStore } from '@/stores/auth.store'
import { notifTitle, notifBody } from '@/lib/notification-text'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useCallback } from 'react'
import { toast } from 'sonner'
import { applyMessageToConversationLists } from '@/features/chat/api'
import { isConversationOpen } from '@/lib/active-conversation'

// ─── Singleton WebSocket ────────────────────────────────────────────────────
let globalWs: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let currentToken: string | null = null
/** Une connexion a déjà réussi : les suivantes sont des reconnexions (messages possiblement manqués). */
let hasConnectedOnce = false

// ─── Connexion « fantôme » ──────────────────────────────────────────────────
// Quand le téléphone met l'app en veille, la connexion peut mourir SANS que `onclose` se déclenche :
// l'app se croit connectée mais ne reçoit plus rien en direct. On détecte ces connexions mortes
// (ping applicatif → pong du serveur) et on reconnecte dès le retour au premier plan.
const HEARTBEAT_INTERVAL_MS = 25_000
/** Sans aucune donnée du serveur depuis ce délai, la connexion est considérée comme morte. */
const DEAD_CONNECTION_MS = 60_000
/** Au retour sur l'app : délai de réponse au ping avant de forcer une reconnexion. */
const RESUME_PING_TIMEOUT_MS = 5_000
const RECONNECT_DELAY_MS = 2_000
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let lastServerDataAt = 0
/** Le serveur répond aux pings (API à jour) : sans ça, on n'exige jamais de pong (pas de boucle). */
let serverSupportsPong = false
let hiddenAt = 0

/** Présence : l'app est-elle au premier plan sur cet appareil ? (« En ligne » pour les autres) */
function sendPresenceState() {
  if (globalWs?.readyState !== WebSocket.OPEN) return
  const hidden = typeof document !== 'undefined' && document.hidden
  try { globalWs.send(JSON.stringify({ type: 'presence', state: hidden ? 'away' : 'active' })) } catch { /* reconnexion en cours */ }
}

function notifyHandlers(data: any) {
  messageHandlers.forEach((handler) => {
    try { handler(data) } catch (e) { console.error('[WS] handler error', e) }
  })
}

function stopHeartbeat() {
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null }
}

/** Ferme la connexion actuelle (même « fantôme ») et en ouvre une nouvelle tout de suite. */
function forceReconnect() {
  stopHeartbeat()
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
  if (globalWs) {
    globalWs.onclose = null
    try { globalWs.close() } catch { /* déjà fermée */ }
    globalWs = null
  }
  const token = useAuthStore.getState().accessToken
  if (token) connectGlobal(token)
}

function startHeartbeat(ws: WebSocket) {
  stopHeartbeat()
  heartbeatTimer = setInterval(() => {
    if (globalWs !== ws || ws.readyState !== WebSocket.OPEN) return
    if (serverSupportsPong && Date.now() - lastServerDataAt > DEAD_CONNECTION_MS) {
      console.log('[WS Global] No data from server — reconnecting')
      forceReconnect()
      return
    }
    try { ws.send(JSON.stringify({ type: 'ping' })) } catch { forceReconnect() }
  }, HEARTBEAT_INTERVAL_MS)
}

/** Retour de l'app au premier plan : connexion vérifiée / rétablie et messages resynchronisés. */
function handleAppResume() {
  const token = useAuthStore.getState().accessToken
  if (!token) return
  const wasHiddenLong = hiddenAt > 0 && Date.now() - hiddenAt > 3_000
  hiddenAt = 0
  if (!globalWs || globalWs.readyState === WebSocket.CLOSED || globalWs.readyState === WebSocket.CLOSING) {
    // Pas d'attente du délai de reconnexion : on reconnecte immédiatement (onopen resynchronise)
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    connectGlobal(token)
    return
  }
  if (globalWs.readyState !== WebSocket.OPEN) return
  // Connexion a priori ouverte : messages arrivés pendant la veille → resynchro immédiate
  if (wasHiddenLong) notifyHandlers({ type: 'ws:resumed' })
  // …et vérification qu'elle est vivante (sinon reconnexion)
  const ws = globalWs
  const pingAt = Date.now()
  try { ws.send(JSON.stringify({ type: 'ping' })) } catch { forceReconnect(); return }
  if (serverSupportsPong) {
    setTimeout(() => {
      if (globalWs === ws && lastServerDataAt < pingAt) {
        console.log('[WS Global] No pong after resume — reconnecting')
        forceReconnect()
      }
    }, RESUME_PING_TIMEOUT_MS)
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenAt = Date.now()
      sendPresenceState() // « away » : plus affiché en ligne pendant que l'app est en arrière-plan
    } else {
      handleAppResume()
      sendPresenceState() // « active »
    }
  })
}
if (typeof window !== 'undefined') {
  // Retour du réseau (Wi-Fi ↔ données mobiles) : la connexion précédente est souvent morte
  window.addEventListener('online', () => forceReconnect())
}

// Registry of message handlers (all useChatSocket instances register here)
type MessageHandler = (data: any) => void
const messageHandlers = new Set<MessageHandler>()

function getWsUrl(token: string): string {
  let wsUrl = (import.meta as any).env?.VITE_WS_URL as string | undefined
  if (wsUrl && !wsUrl.includes('onrender.com') && (wsUrl.includes('localhost') || wsUrl.includes('127.0.0.1') || wsUrl.includes('172.30.') || wsUrl.includes('192.168.'))) {
    // Local dev config from env, keep it
  } else {
    if (typeof window !== 'undefined' && window.location?.origin) {
      const origin = window.location.origin
      if (!origin.includes('localhost') && !origin.includes('127.0.0.1') && !origin.includes('192.168.')) {
        wsUrl = 'wss://let-s-out-production.up.railway.app'
      } else if (origin.includes(':3000')) {
        wsUrl = origin.replace('http://', 'ws://').replace(':3000', ':3001')
      } else {
        wsUrl = origin.replace('http://', 'ws://').replace('https://', 'wss://')
      }
    } else {
      wsUrl = 'ws://localhost:3001'
    }
  }
  return `${wsUrl}/api/v1/chat/ws?token=${token}`
}

function connectGlobal(token: string) {
  // Already connected or currently connecting with the same token
  if (globalWs && (globalWs.readyState === WebSocket.OPEN || globalWs.readyState === WebSocket.CONNECTING) && currentToken === token) {
    return
  }
  // Close stale connection
  if (globalWs) {
    globalWs.onclose = null // prevent auto-reconnect on manual close
    globalWs.close()
    globalWs = null
  }

  currentToken = token
  const url = getWsUrl(token)
  const ws = new WebSocket(url)
  globalWs = ws

  ws.onopen = () => {
    console.log('[WS Global] Connected')
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    lastServerDataAt = Date.now()
    startHeartbeat(ws)
    // Nouvelle connexion : le serveur la considère active ; on précise si l'app est en arrière-plan
    if (typeof document !== 'undefined' && document.hidden) sendPresenceState()
    // Reconnexion : les messages reçus pendant la coupure ne sont pas dans le cache → resynchro
    if (hasConnectedOnce) notifyHandlers({ type: 'ws:reconnected' })
    hasConnectedOnce = true
    // Flush queued messages
    while (messageQueue.length > 0) {
      const payload = messageQueue.shift()
      if (payload && globalWs?.readyState === WebSocket.OPEN) {
        globalWs.send(JSON.stringify(payload))
      }
    }
  }

  ws.onmessage = (event) => {
    lastServerDataAt = Date.now()
    try {
      const data = JSON.parse(event.data)
      // Réponse au ping : connexion vivante, rien d'autre à faire
      if (data.type === 'pong') { serverSupportsPong = true; return }
      
      // Global events: dispatch EXACTLY ONCE to the window,
      // avoiding duplicate events if multiple components call useChatSocket
      if (['call_start', 'call_offer', 'call_answer', 'ice_candidate', 'call_reject', 'call_end'].includes(data.type)) {
        window.dispatchEvent(new CustomEvent('ws:webrtc', { detail: data }))
      }
      if (data.type === 'typing') {
        window.dispatchEvent(new CustomEvent('ws:typing', {
          detail: { conversationId: data.conversationId, displayName: data.displayName }
        }))
      }

      // Local component events: notify each registered handler
      messageHandlers.forEach(handler => {
        try { handler(data) } catch (e) { console.error('[WS] handler error', e) }
      })
    } catch { /* ignore */ }
  }

  ws.onclose = () => {
    if (globalWs !== ws) return // ancienne connexion déjà remplacée
    stopHeartbeat()
    globalWs = null
    // Don't reconnect if token changed or expired
    const latestToken = useAuthStore.getState().accessToken
    if (!latestToken) return
    try {
      const payload = JSON.parse(atob(latestToken.split('.')[1]))
      if (payload.exp && payload.exp * 1000 < Date.now()) return
    } catch { return }

    console.log('[WS Global] Disconnected — reconnecting')
    reconnectTimer = setTimeout(() => connectGlobal(latestToken), RECONNECT_DELAY_MS)
  }

  ws.onerror = () => {
    ws.close()
  }
}

const messageQueue: Record<string, any>[] = []

export function sendGlobal(payload: Record<string, any>): boolean {
  if (globalWs?.readyState === WebSocket.OPEN) {
    globalWs.send(JSON.stringify(payload))
    return true
  }
  
  if (globalWs?.readyState === WebSocket.CONNECTING) {
    console.log('[WS Global] Queueing message (WebSocket is connecting)')
    messageQueue.push(payload)
    return true // Assume it will be sent when connected
  }

  const latestToken = useAuthStore.getState().accessToken
  if (latestToken) {
    console.log('[WS Global] WebSocket is closed/null. Forcing reconnection and queueing message.')
    messageQueue.push(payload)
    connectGlobal(latestToken)
    return true
  }

  console.warn('[WS Global] Cannot send — WebSocket not open/connecting and no token. State:', globalWs?.readyState)
  return false
}

// ─── React hook ─────────────────────────────────────────────────────────────
export function useChatSocket() {
  const token = useAuthStore((s) => s.accessToken)
  const qc = useQueryClient()
  const handlerRef = useRef<MessageHandler | null>(null)

  // Connect (or reuse) the global WebSocket whenever token changes
  useEffect(() => {
    if (!token) return
    connectGlobal(token)
  }, [token])

  // Register this hook's message handler
  useEffect(() => {
    const handler: MessageHandler = (data) => {
      if (data.type === 'new_message') {
        const userId = useAuthStore.getState().user?.id
        const msg = data.message
        if (!msg) return

        if (msg.senderId !== userId) {
          // Incoming message from someone else:
          // 1. Send delivered receipt
          sendGlobal({ type: 'delivered', conversationId: msg.conversationId, messageId: msg.id })
          // 2. Prepend the new message directly into cache (no refetch = no scroll jump)
          // Uniquement si la discussion est déjà en cache : sinon on créerait un cache ne contenant
          // que ce message (historique manquant à l'ouverture). Elle sera chargée en entier à l'ouverture.
          qc.setQueryData<any[]>(['chat', 'messages', msg.conversationId], (old) => {
            if (!old) return old
            // Avoid duplicates
            if (old.some((m) => m.id === msg.id)) return old
            return [msg, ...old]
          })
        }
        // Aperçu + compteur non lus mis à jour tout de suite dans la liste en cache,
        // puis resynchronisation serveur (source de vérité, ex. conversation absente du cache).
        applyMessageToConversationLists(qc, msg, userId)
        qc.invalidateQueries({ queryKey: ['chat', 'conversations'] })
      }

      if (data.type === 'presence' && typeof data.userId === 'string') {
        const online = data.online === true
        qc.setQueriesData<any[]>({ queryKey: ['chat', 'conversations'] }, (old) => {
          if (!Array.isArray(old)) return old
          return old.map((c) => (
            !c.isGroup && c.members?.some((m: { userId: string }) => m.userId === data.userId)
              ? { ...c, otherOnline: online }
              : c
          ))
        })
        qc.invalidateQueries({ queryKey: ['chat', 'presence'] })
        return
      }

      if (data.type === 'ws:reconnected' || data.type === 'ws:resumed') {
        qc.invalidateQueries({ queryKey: ['chat', 'messages'] })
        qc.invalidateQueries({ queryKey: ['chat', 'conversations'] })
        return
      }

      if (data.type === 'delivered' || data.type === 'read') {
        // Message status (sent → delivered → read) is derived from conversation.members
        // (lastDeliveredAt / lastReadAt), NOT from the messages themselves.
        // So we only need to refetch the conversation, not the full message list.
        // Refetching messages here was the cause of the scroll-to-top bug.
        qc.invalidateQueries({ queryKey: ['chat', 'conversation', data.conversationId] })
        qc.invalidateQueries({ queryKey: ['chat', 'conversations'] })
      }

      if (data.type === 'message_deleted') {
        // The backend only sends { messageId }, not conversationId, so we can't target
        // a single conversation's query — invalidate all message lists instead.
        qc.invalidateQueries({ queryKey: ['chat', 'messages'] })
        qc.invalidateQueries({ queryKey: ['chat', 'conversations'] })
      }

      if (data.type === 'reaction_update') {
        qc.invalidateQueries({ queryKey: ['chat', 'messages', data.conversationId] })
      }

      if (data.type === 'poll_voted') {
        const { messageId, poll } = data
        if (messageId && poll) {
          qc.setQueriesData({ queryKey: ['chat', 'messages'] }, (old: any) => {
            if (!Array.isArray(old)) return old
            return old.map((m: any) => (m.id === messageId ? { ...m, poll } : m))
          })
        }
      }

      if (data.type === 'notification:new') {
        qc.invalidateQueries({ queryKey: ['notifications'] })
        qc.invalidateQueries({ queryKey: ['notifications', 'unread-count'] })
        // Invitation OUT RADAR reçue / acceptée → liste + pastille « en attente » à jour tout de suite
        if (data.notification?.type === 'RADAR_INVITE' || data.notification?.type === 'RADAR_INVITE_ACCEPTED') {
          qc.invalidateQueries({ queryKey: ['radar', 'invites'] })
        }

        // Show real-time toast (sauf pour la discussion déjà ouverte à l'écran)
        if (data.notification?.title && data.notification?.body && !isConversationOpen(data.notification?.data?.conversationId)) {
          // Titre / texte traduits pour les notifications qui le permettent (billet d'accès)
          toast.success(notifTitle(data.notification), {
            description: notifBody(data.notification),
            duration: 5000,
          })
        }
      }
      
      // WebRTC and typing signals are now handled directly in ws.onmessage
      // to avoid duplicate dispatches from multiple hooks.
    }

    handlerRef.current = handler
    messageHandlers.add(handler)
    return () => {
      messageHandlers.delete(handler)
    }
  }, [qc])

  const send = useCallback((payload: Record<string, any>) => {
    return sendGlobal(payload)
  }, [])

  const sendMessage = useCallback(
    (conversationId: string, content: string, messageType: string = 'TEXT') =>
      send({ type: 'message', conversationId, content, messageType }),
    [send],
  )

  const sendTyping = useCallback(
    (conversationId: string) => send({ type: 'typing', conversationId }),
    [send],
  )

  const sendRead = useCallback(
    (conversationId: string, messageId: string) =>
      send({ type: 'read', conversationId, messageId }),
    [send],
  )

  const sendSignal = useCallback(
    (payload: Record<string, any>) => send(payload),
    [send]
  )

  return { sendMessage, sendTyping, sendRead, sendSignal, isConnected: globalWs?.readyState === WebSocket.OPEN }
}
