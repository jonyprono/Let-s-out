import { useState, useRef, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { motion, useMotionValue, useTransform, animate } from 'motion/react'
import { useParams, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronDown, Send, Play, Pause, Maximize, MapPin, Calendar, Users, Share2, X, MoreVertical, Trash2, AlertCircle } from 'lucide-react'
import axios from 'axios'
import { format } from 'date-fns'
import { useAuthStore } from '@/stores/auth.store'
import { useConversationMessages, useConversation, chatApi, useSendMessage, useConversationPresence } from '@/features/chat/api'
import { eventsApi } from '@/features/events/api'
import { useChatSocket } from '@/features/chat/hooks/useChatSocket'
import { SafeImage } from '@/components/shared/SafeImage'
import { optimizeImageUrl } from '@/lib/cloudinary-image'
import { ShareModal } from '@/components/shared/ShareModal'
import { useUserProfile } from '@/features/users/UserProfileContext'
import { apiClient } from '@/lib/api-client'
import { ContributeModal } from '@/components/shared/ContributeModal'
import { toast } from 'sonner'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { Capacitor } from '@capacitor/core'
import { Haptics, ImpactStyle } from '@capacitor/haptics'
import { resolveContributionAmount, computePoolStats, hasActivePool } from '@/lib/pool-contribution'
import { MessageBubble } from '@/components/ui/message-bubble'
import { ChatInput } from '@/components/ui/chat-input'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { GroupChatInfoSheet } from './GroupChatInfoSheet'
import { ForwardMessageModal } from './ForwardMessageModal'
import { CreatePollModal } from './CreatePollModal'
import { PollCard } from './PollCard'
import { ChatOptionsSheet } from './ChatOptionsSheet'
import { ChatSearchPanel } from './ChatSearchPanel'
import { PendingVideoPreview } from './PendingVideoPreview'
import { groupReactions, ReactionPill, ReactionsSheet } from './MessageReactions'
import { FeedVideoPlayer } from '@/components/shared/FeedVideoPlayer'

import { dateLocale } from '@/lib/locale'
import { useTranslation } from 'react-i18next'
import { setActiveConversation } from '@/lib/active-conversation'
import { clearDeliveredNotifications } from '@/lib/notification-tray'
import type { Message } from '@/features/chat/api'
import {
  mediaKindOf, validateMediaFile, prepareImageForUpload, uploadErrorKey, playableAudioUrl, videoPosterUrl,
  isBareUrl, isCloudinaryImageUrl, TRANSPARENT_POSTER, type MediaKind,
} from '@/features/chat/media-upload'

/** Message affiché localement pendant l'envoi d'une photo / vidéo (pas encore en base). */
type UploadingMessage = Message & { _optimistic: true; _uploadProgress: number }
// Swipe to reply row component — must be top-level for React hooks
interface SwipeReplyRowProps {
  msgId: string
  msgType: string
  msgContent: string
  senderName?: string
  onSwipeReply: (id: string, content: string, senderName: string, type: string) => void
  children: React.ReactNode
}
function SwipeReplyRow({ msgId, msgType, msgContent, senderName, onSwipeReply, children }: SwipeReplyRowProps) {
  const x = useMotionValue(0)
  const iconOpacity = useTransform(x, [0, 50], [0, 1])
  const handleDragEnd = (_: unknown, info: { offset: { x: number } }) => {
    if (info.offset.x > 50) {
      if (Capacitor.isNativePlatform()) {
        Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {})
      } else {
        try { navigator.vibrate?.(30) } catch {}
      }
      onSwipeReply(msgId, msgContent, senderName ?? 'Moi', msgType)
    }
    animate(x, 0, { type: 'spring', stiffness: 400, damping: 30 })
  }
  return (
    <div className="relative">
      {/* Reply icon revealed on swipe */}
      <motion.div
        className="absolute left-2 top-1/2 -translate-y-1/2 flex items-center justify-center w-8 h-8 rounded-full bg-gray-200 dark:bg-[#333] pointer-events-none z-10"
        style={{ opacity: iconOpacity }}
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FF7A00" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="9 17 4 12 9 7" /><path d="M20 18v-2a4 4 0 0 0-4-4H4" />
        </svg>
      </motion.div>
      <motion.div
        drag="x"
        dragConstraints={{ left: 0, right: 80 }}
        dragElastic={{ left: 0, right: 0.3 }}
        dragMomentum={false}
        style={{ x }}
        onDragEnd={handleDragEnd}
      >
        {children}
      </motion.div>
    </div>
  )
}

async function saveFileLocally(file: File | Blob, name: string) {
  if (!Capacitor.isNativePlatform()) return null
  try {
    const base64Data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.onerror = reject
      reader.readAsDataURL(file)
    })
    
    // remove data:image/png;base64, prefix
    const data = base64Data.split(',')[1]

    const savedFile = await Filesystem.writeFile({
      path: `lets_out_media/${name}`,
      data: data,
      directory: Directory.Documents,
      recursive: true
    })
    return savedFile.uri
  } catch (e) {
    console.error("Failed to save file locally", e)
    return null
  }
}
const REACTION_EMOJIS = ['❤️', '😂', '👍', '😮', '😢', '🙏']


/** Met en pause tous les vocaux / médias de la page (sauf `except`). */
function pauseAllMedia(except?: HTMLMediaElement | null) {
  if (typeof document === 'undefined') return
  document.querySelectorAll('audio, video').forEach((el) => {
    const media = el as HTMLMediaElement
    if (media !== except && !media.paused) media.pause()
  })
}

/** Contenu d'un message envoyé (même forme que useSendMessage) */
type SendMessagePayload = { content: string; type?: string; mediaUrl?: string; replyToId?: string; caption?: string; _replyTo?: Message | null }

/** Envoi d'un média : conservé tant qu'il n'est pas parti, pour « Réessayer » sans tout refaire */
type MediaSendJob = {
  tempId: string
  file: File
  kind: MediaKind | 'AUDIO'
  /** Aperçu local (blob) affiché pendant l'envoi */
  localUrl: string
  placeholder: Message
  showProgress: boolean
  buildPayload: (url: string) => SendMessagePayload
  /** Renseigné une fois le fichier en ligne : un nouvel essai ne renvoie alors que le message */
  uploadedUrl?: string
}

/** Citation jointe à un vocal envoyé en réponse */
type VoiceReplyFields = { replyToId?: string; _replyTo?: Message }

/** État d'un enregistrement vocal : tout ce qui lui appartient, isolé des enregistrements suivants. */
type VoiceRecordingSession = {
  recorder: MediaRecorder
  stream: MediaStream
  chunks: Blob[]
  startedAt: number
  cancelled: boolean
}

/** Arrête le recorder (si besoin) et attend l'événement `stop`, après le dernier `dataavailable`. */
function stopVoiceRecorder(recorder: MediaRecorder): Promise<void> {
  return new Promise((resolve) => {
    if (recorder.state === 'inactive') { resolve(); return }
    recorder.addEventListener('stop', () => resolve(), { once: true })
    try {
      recorder.stop()
    } catch {
      resolve()
    }
  })
}

const formatMediaTime = (secs: number) => {
  if (!secs || !Number.isFinite(secs)) return '0:00'
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

type AudioStatus = 'idle' | 'loading' | 'playing' | 'paused'

/**
 * Note vocale.
 * - Lecture directe du fichier (aucun AudioContext : sur iPhone, un AudioContext faisait passer la
 *   session audio en mode « ambiant », d'où un 1er lancement muet en mode silencieux).
 * - Vocaux WebM (Android) lus en MP3 converti par Cloudinary : durée connue et lisibles sur iPhone.
 * - Le décompte n'avance que quand le son sort vraiment (événement « playing »).
 */
function AudioMessage({ src }: { src: string }) {
  const { t } = useTranslation()
  const playSrc = playableAudioUrl(src)
  const [status, setStatus] = useState<AudioStatus>('idle')
  const [progress, setProgress] = useState(0)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const audioRef = useRef<HTMLAudioElement>(null)
  const waveformRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    const applyDuration = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration)
    }
    const updateProgress = () => {
      const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0
      setCurrentTime(audio.currentTime)
      setProgress(total > 0 ? Math.min(100, (audio.currentTime / total) * 100) : 0)
    }
    // Un seul son à la fois : quand celui-ci joue réellement, les autres médias s'arrêtent
    const handlePlaying = () => { pauseAllMedia(audio); setStatus('playing') }
    const handleWaiting = () => { if (!audio.paused) setStatus('loading') }
    const handlePause = () => setStatus((s) => (s === 'idle' ? s : 'paused'))
    const handleEnd = () => { setStatus('idle'); setProgress(0); setCurrentTime(0) }
    const handleError = () => setStatus('idle')

    audio.addEventListener('loadedmetadata', applyDuration)
    audio.addEventListener('durationchange', applyDuration)
    audio.addEventListener('timeupdate', updateProgress)
    audio.addEventListener('playing', handlePlaying)
    audio.addEventListener('waiting', handleWaiting)
    audio.addEventListener('pause', handlePause)
    audio.addEventListener('ended', handleEnd)
    audio.addEventListener('error', handleError)
    return () => {
      audio.removeEventListener('loadedmetadata', applyDuration)
      audio.removeEventListener('durationchange', applyDuration)
      audio.removeEventListener('timeupdate', updateProgress)
      audio.removeEventListener('playing', handlePlaying)
      audio.removeEventListener('waiting', handleWaiting)
      audio.removeEventListener('pause', handlePause)
      audio.removeEventListener('ended', handleEnd)
      audio.removeEventListener('error', handleError)
    }
  }, [playSrc])

  const startPlayback = async (audio: HTMLAudioElement, retried = false): Promise<void> => {
    try {
      await audio.play()
    } catch (err) {
      const name = (err as { name?: string } | null)?.name
      // Lecture interrompue pendant le chargement : on recharge une fois puis on relance
      if (!retried && name !== 'NotAllowedError') {
        audio.load()
        return startPlayback(audio, true)
      }
      setStatus('idle')
      toast.error(t('chatDetails.audioPlayError'))
    }
  }

  const togglePlay = () => {
    const audio = audioRef.current
    if (!audio) return
    if (!audio.paused) { audio.pause(); return }
    pauseAllMedia(audio)
    audio.muted = false
    audio.volume = 1
    setStatus('loading')
    // play() appelé directement dans le geste de l'utilisateur (exigence iOS / Android)
    void startPlayback(audio)
  }

  /** Avancer / reculer : position du doigt sur l'onde → moment du vocal. */
  const seekFromPointer = (clientX: number) => {
    const audio = audioRef.current
    const el = waveformRef.current
    const total = audio && Number.isFinite(audio.duration) ? audio.duration : duration
    if (!audio || !el || !(total > 0)) return
    const rect = el.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    audio.currentTime = ratio * total
    setCurrentTime(audio.currentTime)
    setProgress(ratio * 100)
  }

  const waveformHeights = [4, 7, 12, 5, 14, 16, 11, 6, 9, 15, 18, 11, 7, 13, 16, 10, 5, 9, 4, 7, 10, 6]
  const isPlaying = status === 'playing'

  return (
    <div className="flex flex-row items-center gap-[10px] w-full">
      <button
        type="button"
        onClick={togglePlay}
        aria-label={isPlaying ? t('chatDetails.pauseAudio') : t('chatDetails.playAudio')}
        className="flex items-center justify-center active:scale-95 transition-transform flex-shrink-0 text-[#8D8D8D] w-5 h-5"
      >
        {status === 'loading'
          ? <span className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
          : isPlaying
            ? <span className="w-3.5 h-3.5 bg-current rounded-sm" />
            : <Play className="w-[20px] h-[20px] text-current fill-current" />}
      </button>

      {/* Onde : partie lue en orange, reste en gris ; appuyer / glisser pour avancer ou reculer */}
      <div
        ref={waveformRef}
        className="flex-1 flex items-center gap-[2px] h-[24px] cursor-pointer touch-none select-none"
        onPointerDown={(e) => {
          e.stopPropagation() // pas de glisser-pour-répondre / appui long sur la bulle
          e.currentTarget.setPointerCapture?.(e.pointerId)
          seekFromPointer(e.clientX)
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) seekFromPointer(e.clientX)
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {waveformHeights.map((h, i) => {
          const played = progress > (i / waveformHeights.length) * 100
          return (
            <div
              key={i}
              className={`w-[2.5px] rounded-full transition-colors duration-150 pointer-events-none ${played ? 'bg-[#FF7A00]' : 'bg-gray-300 dark:bg-gray-600'}`}
              style={{ height: `${h}px` }}
            />
          )
        })}
      </div>

      {/* Lecture : temps écoulé ; sinon durée totale */}
      <span className="text-[12px] font-medium text-[#1B1818] tabular-nums min-w-[30px] text-right">
        {formatMediaTime(isPlaying ? currentTime : duration)}
      </span>
      <audio ref={audioRef} src={playSrc} className="hidden" preload="metadata" />
    </div>
  )
}

/**
 * Visualiseur photo plein écran (rendu dans document.body) : fond noir, bouton fermer sombre
 * translucide, fermeture en touchant le fond, en glissant vers le bas ou avec Échap.
 */
function PhotoViewer({ src, onClose }: { src: string; onClose: () => void }) {
  const { t } = useTranslation()
  const touchStartY = useRef<number | null>(null)
  const [dragY, setDragY] = useState(0)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-[300] bg-black flex flex-col animate-in fade-in duration-200"
      style={{ backgroundColor: `rgba(0,0,0,${Math.max(0.4, 1 - Math.abs(dragY) / 400)})` }}
      onClick={onClose}
      onTouchStart={(e) => { if (e.touches.length === 1) touchStartY.current = e.touches[0].clientY }}
      onTouchMove={(e) => {
        if (touchStartY.current !== null && e.touches.length === 1) setDragY(e.touches[0].clientY - touchStartY.current)
      }}
      onTouchEnd={() => {
        if (Math.abs(dragY) > 90) onClose()
        touchStartY.current = null
        setDragY(0)
      }}
    >
      <div className="flex justify-end items-center px-4 pt-safe-4 pt-4 pb-2 shrink-0">
        <button
          type="button"
          aria-label={t('chatDetails.closeVideo')}
          onClick={(e) => { e.stopPropagation(); onClose() }}
          className="w-10 h-10 rounded-full bg-white/15 flex items-center justify-center text-white active:scale-95 transition-transform"
        >
          <X className="w-6 h-6" />
        </button>
      </div>
      <div className="flex-1 min-h-0 flex items-center justify-center px-2 pb-safe-4 pb-4">
        <img
          src={src}
          alt={t('chatDetails.photo')}
          onClick={(e) => e.stopPropagation()}
          className="max-w-full max-h-full object-contain select-none"
          style={{ transform: dragY ? `translateY(${dragY}px)` : undefined, transition: dragY ? 'none' : 'transform 0.2s ease-out' }}
          draggable={false}
        />
      </div>
    </div>
  )
}

/**
 * Lecteur vidéo plein écran : toucher la vidéo = lecture / pause (icône centrale en fondu),
 * barre de progression déplaçable, temps écoulé / durée, bouton plein écran natif.
 */
function FullscreenVideoPlayer({ src, poster, startAt = 0, onClose }: { src: string; poster?: string; startAt?: number; onClose: () => void }) {
  const { t } = useTranslation()
  const videoRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [flash, setFlash] = useState<{ icon: 'play' | 'pause'; id: number } | null>(null)
  const [flashVisible, setFlashVisible] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Icône centrale : apparaît puis s'efface en fondu
  useEffect(() => {
    if (!flash) return
    setFlashVisible(true)
    const hide = setTimeout(() => setFlashVisible(false), 450)
    return () => clearTimeout(hide)
  }, [flash])

  const togglePlay = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      pauseAllMedia(v)
      v.play().catch(() => setPlaying(false))
      setFlash({ icon: 'play', id: Date.now() })
    } else {
      v.pause()
      setFlash({ icon: 'pause', id: Date.now() })
    }
  }

  const enterNativeFullscreen = () => {
    const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
    if (!v) return
    if (v.requestFullscreen) v.requestFullscreen().catch(() => v.webkitEnterFullscreen?.())
    else v.webkitEnterFullscreen?.() // iPhone
  }

  return (
    <div className="fixed inset-0 z-[300] bg-black flex flex-col animate-in fade-in duration-200" onClick={(e) => e.stopPropagation()}>
      <div className="flex justify-end items-center px-4 pt-safe-4 pt-4 pb-2 shrink-0">
        <button
          type="button"
          aria-label={t('chatDetails.closeVideo')}
          onClick={onClose}
          className="w-10 h-10 rounded-full bg-white/15 flex items-center justify-center text-white active:scale-95 transition-transform"
        >
          <X className="w-6 h-6" />
        </button>
      </div>

      <div className="relative flex-1 min-h-0 flex items-center justify-center px-2" onClick={togglePlay}>
        <video
          ref={videoRef}
          src={src}
          poster={poster ?? TRANSPARENT_POSTER}
          autoPlay
          playsInline
          onPlay={(e) => pauseAllMedia(e.currentTarget)}
          onPlaying={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget
            if (Number.isFinite(v.duration)) setDuration(v.duration)
            // Reprise là où la vidéo était dans la bulle
            if (startAt > 0 && Number.isFinite(v.duration) && startAt < v.duration) v.currentTime = startAt
          }}
          onDurationChange={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d)) setDuration(d) }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          className="max-w-full max-h-full object-contain"
        />
        {flash && (
          <div
            key={flash.id}
            className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-300 ${flashVisible ? 'opacity-100' : 'opacity-0'}`}
          >
            <div className="w-16 h-16 rounded-full bg-black/55 flex items-center justify-center animate-in zoom-in-75 duration-200">
              {flash.icon === 'pause'
                ? <Pause className="w-7 h-7 text-white fill-white" />
                : <Play className="w-7 h-7 text-white fill-white ml-1" />}
            </div>
          </div>
        )}
      </div>

      {/* Contrôles : lecture / pause, temps écoulé, progression, durée, plein écran */}
      <div className="shrink-0 flex items-center gap-3 px-4 pt-3 pb-safe-4 pb-4 text-white" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          aria-label={playing ? t('chatDetails.pauseVideo') : t('chatDetails.playVideo')}
          onClick={togglePlay}
          className="w-9 h-9 flex items-center justify-center active:scale-95"
        >
          {playing ? <Pause className="w-5 h-5 fill-white" /> : <Play className="w-5 h-5 fill-white" />}
        </button>
        <span className="text-[12px] tabular-nums w-10 text-right">{formatMediaTime(currentTime)}</span>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(currentTime, duration || 0)}
          aria-label={t('chatDetails.seekVideo')}
          onChange={(e) => {
            const v = videoRef.current
            if (!v) return
            v.currentTime = Number(e.target.value)
            setCurrentTime(v.currentTime)
          }}
          className="flex-1 h-1 accent-[#FF7A00] cursor-pointer"
        />
        <span className="text-[12px] tabular-nums w-10">{formatMediaTime(duration)}</span>
        <button
          type="button"
          aria-label={t('chatDetails.fullscreenVideo')}
          onClick={enterNativeFullscreen}
          className="w-9 h-9 flex items-center justify-center active:scale-95"
        >
          <Maximize className="w-5 h-5" />
        </button>
      </div>
    </div>
  )
}

/**
 * Vidéo dans une bulle : aperçu non rogné (ratio conservé), durée affichée, lecture en plein écran
 * avec les contrôles natifs (lecture / pause, barre de progression, temps, plein écran).
 * Le plein écran est rendu dans document.body : la bulle a une transformation CSS qui « piégeait »
 * l'élément `fixed` (vidéo rognée, il fallait faire défiler pour en voir le bas).
 */
function VideoMessage({ src, uploadProgress }: { src: string; uploadProgress?: number }) {
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [startAt, setStartAt] = useState(0)
  const poster = videoPosterUrl(src)

  // Envoi en cours : aperçu local fixe avec le pourcentage envoyé
  if (uploadProgress !== undefined) {
    return (
      <div className="relative w-64 max-w-full bg-black rounded-lg overflow-hidden">
        <video
          src={`${src}#t=0.001`}
          poster={TRANSPARENT_POSTER}
          className="block w-full max-h-[320px] object-contain"
          preload="metadata"
          muted
          playsInline
          disablePictureInPicture
          controls={false}
        />
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="flex flex-col items-center gap-1.5 rounded-xl bg-black/55 px-3 py-2">
            <span className="w-6 h-6 rounded-full border-2 border-white border-t-transparent animate-spin" />
            <span className="text-[11px] font-semibold text-white tabular-nums">{uploadProgress}%</span>
          </div>
        </div>
      </div>
    )
  }

  return (
    <>
      {/* Même lecteur que les vidéos des publications de page : lecture / pause au toucher, son,
          progression, temps et bouton « Agrandir » (plein écran). Pas de lecture automatique dans le chat. */}
      <div className="w-64 max-w-full rounded-lg overflow-hidden">
        <FeedVideoPlayer
          src={src}
          maxHeight="320px"
          objectFit="contain"
          autoPlayInView={false}
          onExpand={(time) => { setStartAt(time); setIsFullscreen(true) }}
        />
      </div>

      {isFullscreen && createPortal(
        <FullscreenVideoPlayer src={src} poster={poster} startAt={startAt} onClose={() => setIsFullscreen(false)} />,
        document.body,
      )}
    </>
  )
}

const MessageStatusIcon = ({ status, color = "currentColor" }: { status: string, color?: string }) => {
  if (status === 'sending') return <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="opacity-70"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
  if (status === 'sent') return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="opacity-70"><polyline points="20 6 9 17 4 12"></polyline></svg>
  if (status === 'delivered') return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="opacity-70"><polyline points="18 6 7 17 2 12"></polyline><polyline points="22 10 16 16 14 14"></polyline></svg>
  if (status === 'read') return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#4CAF50" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="18 6 7 17 2 12"></polyline><polyline points="22 10 16 16 14 14"></polyline></svg>
  return null;
}

export interface ChatDetailsProps {
  conversationId?: string
  onBack?: () => void
  isRadarMode?: boolean
}

export function ChatDetails({ conversationId: propConvId, onBack, isRadarMode }: ChatDetailsProps = {}) {
  const { t } = useTranslation()
  const { id: paramId } = useParams<{ id: string }>()
  const id = propConvId || paramId
  const navigate = useNavigate()

  // Conversation ouverte : aucune notification (locale, toast, OneSignal) pour ses nouveaux messages,
  // et le tiroir de notifications du téléphone est vidé (messages consultés)
  useEffect(() => {
    if (!id) return
    setActiveConversation(id)
    clearDeliveredNotifications()
    return () => setActiveConversation(null)
  }, [id])
  const { user } = useAuthStore()
  const { sendTyping, sendRead } = useChatSocket()

  const { data: messages = [], isLoading, refetch: refetchMessages } = useConversationMessages(id!)
  const { data: conversation } = useConversation(id!)
  const { data: event } = useQuery({
    queryKey: ['events', conversation?.eventId],
    queryFn: () => conversation?.eventId ? eventsApi.getById(conversation.eventId).then((r) => r.data) : Promise.resolve(null),
    enabled: !!conversation?.eventId,
    staleTime: 5_000,
    refetchOnWindowFocus: true,
  })
  const { mutate: sendMsg, mutateAsync: sendMsgAsync } = useSendMessage(id!)
  const { data: presence } = useConversationPresence(id!)
  const isGroup = conversation?.isGroup ?? false
  
  const getTargetMember = () => {
    if (!conversation) return null
    if (user?.role === 'ADMIN') {
      return conversation.members.find((m) => !m.userId.startsWith('bot_')) ?? conversation.members[0]
    }
    return conversation.members.find((m) => m.userId !== user?.id)
  }
  
  const targetMember = getTargetMember()

  const conversationTitle = event?.title ?? (conversation
    ? conversation.isGroup
      ? (conversation.name ?? 'Groupe')
      : (targetMember?.user?.profile?.displayName ?? 'Conversation')
    : 'Conversation')

  const conversationAvatar = event?.coverUrl ?? (conversation
    ? conversation.isGroup
      ? conversation.avatarUrl
      : (targetMember?.user?.profile?.avatarUrl ?? null)
    : null)

  const otherMember = conversation?.isGroup ? null : targetMember
  // Menu « ⋮ » d'une discussion privée (sourdine / blocage)
  const [showChatOptions, setShowChatOptions] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const myMembership = conversation?.members?.find(m => m.userId === user?.id)
  const isConversationMuted = !!myMembership?.mutedUntil && new Date(myMembership.mutedUntil).getTime() > Date.now()

  const memberCount = conversation?.members?.length ?? 0

  const otherMembers = conversation?.members?.filter(m => m.userId !== user?.id) || []

  // Block status: 'i_blocked' = I blocked them, 'they_blocked' = they blocked me, 'none' = no block
  const blockStatus = conversation?.blockStatus ?? 'none'
  const isBlocked = blockStatus !== 'none'
  
  const getMessageStatus = (msg: any) => {
    if (msg._optimistic) return 'sending'
    const msgDate = new Date(msg.createdAt).getTime()
    
    // Check if anyone read it
    const isRead = otherMembers.some(m => m.lastReadAt && new Date(m.lastReadAt).getTime() >= msgDate)
    if (isRead) return 'read'
    
    // Check if anyone received it
    const isDelivered = otherMembers.some(m => m.lastDeliveredAt && new Date(m.lastDeliveredAt).getTime() >= msgDate)
    if (isDelivered) return 'delivered'
    
    return 'sent'
  }

  // UI state
  const [inputText, setInputText] = useState('')
  const [showEventInfo, setShowEventInfo] = useState(false)
  const [showShareModal, setShowShareModal] = useState(false)
  const [showContributeModal, setShowContributeModal] = useState(false)
  const [fullscreenImage, setFullscreenImage] = useState<string | null>(null)
  const [pickerMsgId, setPickerMsgId] = useState<string | null>(null)
  const [selectedMsgId, setSelectedMsgId] = useState<string | null>(null)
  const [forwardMsg, setForwardMsg] = useState<{ content: string; type: string } | null>(null)
  // Reply-to state: message quoted when sending a file
  const [replyToMsg, setReplyToMsg] = useState<{ id: string; content: string; senderName: string; type: string } | null>(null)
  // Valeur courante de la citation, lue au moment de l'envoi d'un vocal (callback asynchrone de l'enregistreur)
  const replyToMsgRef = useRef(replyToMsg)
  replyToMsgRef.current = replyToMsg
  // Pending file with optional caption (image + text)
  const [pendingFile, setPendingFile] = useState<{ file: File; localUrl: string; kind: MediaKind } | null>(null)
  const [localDeletedMessages, setLocalDeletedMessagesState] = useState<string[]>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(`deleted-messages-${id}`)
      return saved ? JSON.parse(saved) : []
    }
    return []
  })

  const setLocalDeletedMessages = (updater: string[] | ((prev: string[]) => string[])) => {
    setLocalDeletedMessagesState(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater
      if (typeof window !== 'undefined') {
        localStorage.setItem(`deleted-messages-${id}`, JSON.stringify(next))
      }
      return next
    })
  }
  const [typingUser, setTypingUser] = useState<string | null>(null)
  // Scroll container ref (flex-col-reverse: scrollTop=0 = visual bottom)
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  
  const { openUserProfile } = useUserProfile()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout>>()
  const qc = useQueryClient()
  const [showAttachSheet, setShowAttachSheet] = useState(false)
  const [showCreatePoll, setShowCreatePoll] = useState(false)

  // Voice recording states
  const [isRecording, setIsRecording] = useState(false)
  const [recordingTime, setRecordingTime] = useState(0)
  // Une session par enregistrement : recorder, flux micro et morceaux audio sont propres à chaque
  // vocal. Un vocal encore en cours d'envoi ne partage donc rien avec le suivant (plus de morceaux
  // vidés ou mélangés quand on enchaîne deux vocaux).
  const recordingSessionRef = useRef<VoiceRecordingSession | null>(null)
  const isStartingRecordingRef = useRef(false)
  const recordingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Scroll to bottom (flex-col-reverse: scrollTop = 0 is the visual bottom)
  const scrollToBottom = useCallback((smooth = true) => {
    const container = messagesContainerRef.current
    if (!container) return
    if (smooth) {
      container.scrollTo({ top: 0, behavior: 'smooth' })
    } else {
      container.scrollTop = 0
    }
  }, [])

  // Discussion toujours à jour : à l'ouverture (y compris depuis une notification), au retour sur l'app
  // et au tap sur une notification de cette discussion alors qu'elle est déjà affichée.
  // cancelRefetch: false → réutilise un chargement déjà en cours au lieu d'en relancer un.
  useEffect(() => {
    if (!id) return
    const refresh = () => {
      refetchMessages({ cancelRefetch: false }).then(() => scrollToBottom(false)).catch(() => {})
    }
    refresh()
    const onVisible = () => { if (!document.hidden) refresh() }
    const onNotificationTap = (e: Event) => {
      if ((e as CustomEvent<{ conversationId?: string }>).detail?.conversationId === id) refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('chat:refresh', onNotificationTap)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('chat:refresh', onNotificationTap)
    }
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Toucher une citation : défilement jusqu'au message d'origine + surbrillance (comme WhatsApp). */
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout>>()
  const jumpToMessage = useCallback((messageId: string) => {
    const container = messagesContainerRef.current
    const target = container?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`)
    if (!target) {
      // Message trop ancien (pas dans l'historique chargé) ou supprimé
      toast.info(t('chatDetails.quotedNotLoaded'))
      return
    }
    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightedMsgId(messageId)
    clearTimeout(highlightTimerRef.current)
    highlightTimerRef.current = setTimeout(() => setHighlightedMsgId(null), 1600)
  }, [t])
  useEffect(() => () => clearTimeout(highlightTimerRef.current), [])

  /**
   * Aller à un message (résultat de recherche, citation) : s'il n'est pas dans l'historique affiché,
   * les pages plus anciennes sont chargées (50 messages par page, 20 pages au plus) jusqu'à le trouver.
   */
  const goToMessage = useCallback(async (messageId: string) => {
    if (!id) return
    const key = ['chat', 'messages', id]
    const isLoaded = () => (qc.getQueryData<Message[]>(key) ?? []).some((m) => m.id === messageId)
    if (!isLoaded()) {
      const loadingToast = toast.loading(t('chatOptions.loadingOlder'))
      try {
        for (let page = 0; page < 20 && !isLoaded(); page++) {
          const current = qc.getQueryData<Message[]>(key) ?? []
          const oldest = current[current.length - 1]
          if (!oldest) break
          const older = await chatApi.getMessages(id, 50, oldest.createdAt)
          if (older.length === 0) break
          qc.setQueryData<Message[]>(key, (old = []) => {
            const known = new Set(old.map((m) => m.id))
            const added = older
              .filter((m) => !known.has(m.id))
              .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
            return [...old, ...added] // plus récent → plus ancien
          })
        }
      } catch {
        /* le toast « introuvable » de jumpToMessage prend le relais */
      } finally {
        toast.dismiss(loadingToast)
      }
    }
    // Laisser React afficher les messages chargés avant d'y aller
    requestAnimationFrame(() => setTimeout(() => jumpToMessage(messageId), 60))
  }, [id, qc, t, jumpToMessage])

  // ── Nouveaux messages pendant qu'on relit l'historique (style WhatsApp) ─────────────────────
  // Remonté dans la discussion : pas de retour forcé en bas ; un bouton ⌄ avec compteur indique
  // les nouveaux messages reçus des autres. En bas : les messages s'affichent directement.
  const NEAR_BOTTOM_PX = 150
  const isNearBottomRef = useRef(true)
  const [showScrollDown, setShowScrollDown] = useState(false)
  const [unseenCount, setUnseenCount] = useState(0)
  const handleMessagesScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    // flex-col-reverse : scrollTop = 0 tout en bas, négatif en remontant
    const near = Math.abs(e.currentTarget.scrollTop) < NEAR_BOTTOM_PX
    isNearBottomRef.current = near
    setShowScrollDown(!near)
    if (near) setUnseenCount(0)
  }, [])
  const newestSeenIdRef = useRef<string | null>(null)
  useEffect(() => {
    const newest = messages[0]
    const prevId = newestSeenIdRef.current
    newestSeenIdRef.current = newest?.id ?? null
    if (!newest || !prevId || newest.id === prevId) return
    const prevIndex = messages.findIndex((m) => m.id === prevId)
    if (prevIndex <= 0) return // liste rechargée / remplacée : rien à compter
    const fromOthers = messages
      .slice(0, prevIndex)
      .filter((m) => m.senderId !== user?.id && !m.id.startsWith('optimistic') && !m.id.startsWith('uploading'))
    if (fromOthers.length > 0 && !isNearBottomRef.current) setUnseenCount((c) => c + fromOthers.length)
  }, [messages, user?.id])
  const inputAreaRef = useRef<HTMLDivElement>(null)
  const [inputAreaHeight, setInputAreaHeight] = useState(72)
  useEffect(() => {
    const el = inputAreaRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setInputAreaHeight(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /** Après un envoi : retour immédiat tout en bas (avant et après l'ajout du message optimiste). */
  const scrollToBottomAfterSend = useCallback(() => {
    scrollToBottom(false)
    requestAnimationFrame(() => scrollToBottom(false))
  }, [scrollToBottom])

  // Scroll immediately on initial load; on new messages only scroll if already near bottom
  const prevMsgCountRef = useRef(0)
  useEffect(() => {
    const count = messages?.length ?? 0
    if (count === 0) return
    const isInitialLoad = prevMsgCountRef.current === 0
    if (isInitialLoad) {
      scrollToBottom(false)
    }
    prevMsgCountRef.current = count
  }, [messages?.length, scrollToBottom])

  // Mark as read on open + send WS read event
  useEffect(() => {
    if (!id || !messages || messages.length === 0) return
    chatApi.markAsRead(id).then(() => {
      qc.invalidateQueries({ queryKey: ['chat', 'conversations'] })
    }).catch(() => {})

    const lastMsg = messages?.[0]
    if (lastMsg) sendRead(id, lastMsg.id)
  }, [id, messages?.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // Listen for typing events from WebSocket (via a custom event on the queryClient)
  useEffect(() => {
    const handler = (e: CustomEvent) => {
      if (e.detail?.conversationId !== id) return
      setTypingUser(e.detail.displayName ?? t('chatDetails.quelquUn'))
      clearTimeout(typingTimeoutRef.current)
      typingTimeoutRef.current = setTimeout(() => setTypingUser(null), 3000)
    }
    window.addEventListener('ws:typing' as any, handler)
    return () => window.removeEventListener('ws:typing' as any, handler)
  }, [id])

  // Send typing event (throttled)
  const handleTyping = (value: string) => {
    setInputText(value)
    if (id) sendTyping(id)
  }

  const handleSendText = () => {
    if (!inputText.trim() || !id) return
    const text = inputText
    setInputText('')
    const currentReply = replyToMsg
    const payload: any = { content: text, type: 'TEXT' }
    if (currentReply) {
      payload.replyToId = currentReply.id
      // Pass full replyTo object so optimistic message shows the quote immediately
      payload._replyTo = {
        id: currentReply.id,
        content: currentReply.content,
        type: currentReply.type,
        sender: { profile: { displayName: currentReply.senderName } }
      }
      setReplyToMsg(null)
    }
    sendMsg(payload)
    scrollToBottomAfterSend()
  }

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = '' // même fichier re-sélectionnable
    if (!file || !id) return
    const kind = mediaKindOf(file)
    if (!kind) { toast.error(t('chatDetails.upload.unsupported')); return }
    const invalid = validateMediaFile(file, kind)
    if (invalid) { toast.error(t(invalid)); return }
    // Aperçu avant envoi (photo avec légende, vidéo lisible)
    setPendingFile({ file, localUrl: URL.createObjectURL(file), kind })
  }

  const closePendingFile = () => {
    if (pendingFile) URL.revokeObjectURL(pendingFile.localUrl)
    setPendingFile(null)
  }

  // ── Envoi des médias (photo, vidéo, vocal) ─────────────────────────────────
  // Un média dont l'envoi échoue n'est JAMAIS retiré en silence : sa bulle reste dans la discussion
  // avec la cause de l'échec, « Réessayer » et « Annuler ».
  const failedMediaRef = useRef(new Map<string, MediaSendJob>())

  const patchTempMessage = (tempId: string, patch: Partial<Message>) => {
    qc.setQueryData<Message[]>(['chat', 'messages', id], (old) =>
      old?.map((m) => (m.id === tempId ? { ...m, ...patch } : m)))
  }
  const removeTempMessage = (tempId: string) => {
    qc.setQueryData<Message[]>(['chat', 'messages', id], (old) => old?.filter((m) => m.id !== tempId))
  }
  /** Bulle temporaire mise à jour si elle est encore affichée, sinon remise en bas de la discussion */
  const upsertTempMessage = (msg: Message) => {
    qc.setQueryData<Message[]>(['chat', 'messages', id], (old = []) =>
      old.some((m) => m.id === msg.id) ? old.map((m) => (m.id === msg.id ? msg : m)) : [msg, ...old])
  }

  const runMediaSend = async (job: MediaSendJob): Promise<void> => {
    failedMediaRef.current.delete(job.tempId)
    upsertTempMessage({ ...job.placeholder, _uploadError: undefined, _uploadProgress: job.uploadedUrl ? undefined : job.showProgress ? 0 : undefined })
    try {
      if (!job.uploadedUrl) {
        const toSend = job.kind === 'IMAGE' ? await prepareImageForUpload(job.file) : job.file
        job.uploadedUrl = await chatApi.uploadMedia(
          toSend,
          job.showProgress ? (percent) => patchTempMessage(job.tempId, { _uploadProgress: percent }) : undefined,
        )
      }
      // Le message optimiste du hook d'envoi prend le relais de l'aperçu local
      removeTempMessage(job.tempId)
      await sendMsgAsync(job.buildPayload(job.uploadedUrl))
      scrollToBottomAfterSend()
      URL.revokeObjectURL(job.localUrl)
      // Copie locale (galerie de l'app) : après l'envoi et sans le bloquer
      void saveFileLocally(job.file, job.file.name)
    } catch (err) {
      const step = job.uploadedUrl ? 'message' : 'upload'
      console.error('[chat] Échec de l\'envoi du média', {
        kind: job.kind,
        step,
        sizeBytes: job.file.size,
        status: axios.isAxiosError(err) ? err.response?.status : undefined,
        code: axios.isAxiosError(err) ? (err.response?.data as { code?: string } | undefined)?.code ?? err.code : undefined,
        error: err,
      })
      const errorKey = step === 'message' ? 'chatDetails.upload.sendFailed' : uploadErrorKey(err, job.kind)
      failedMediaRef.current.set(job.tempId, job)
      upsertTempMessage({ ...job.placeholder, _uploadError: errorKey, _uploadProgress: undefined })
      toast.error(t(errorKey))
    }
  }

  const retryFailedMedia = (tempId: string) => {
    const job = failedMediaRef.current.get(tempId)
    if (job) void runMediaSend(job)
  }

  const cancelFailedMedia = (tempId: string) => {
    const job = failedMediaRef.current.get(tempId)
    failedMediaRef.current.delete(tempId)
    removeTempMessage(tempId)
    if (job) URL.revokeObjectURL(job.localUrl)
  }

  // Sortie de la discussion : les médias en échec (non renvoyables hors de cet écran) sont retirés
  useEffect(() => {
    const failed = failedMediaRef.current
    return () => {
      failed.forEach((job) => {
        URL.revokeObjectURL(job.localUrl)
        qc.setQueryData<Message[]>(['chat', 'messages', job.placeholder.conversationId], (old) => old?.filter((m) => m.id !== job.tempId))
      })
      failed.clear()
    }
  }, [qc])

  // Envoi de la photo / vidéo en attente : bulle immédiate avec progression, puis message réel
  const handleSendPendingFile = async (caption?: string) => {
    if (!pendingFile || !id) return
    const { file, localUrl, kind } = pendingFile
    const currentReply = replyToMsgRef.current
    const captionText = kind === 'IMAGE' ? caption?.trim() || undefined : undefined
    const tempId = `uploading-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const replyTo = currentReply
      ? { id: currentReply.id, content: currentReply.content, type: currentReply.type, sender: { profile: { displayName: currentReply.senderName, avatarUrl: null } } }
      : null

    setPendingFile(null)
    setReplyToMsg(null)

    const placeholder: UploadingMessage = {
      id: tempId,
      type: kind,
      content: captionText ?? localUrl,
      mediaUrl: localUrl,
      senderId: user?.id ?? '',
      conversationId: id,
      createdAt: new Date().toISOString(),
      isDeleted: false,
      reactions: [],
      replyToId: currentReply?.id ?? null,
      replyTo,
      _optimistic: true,
      _uploadProgress: 0,
    }
    scrollToBottomAfterSend()
    await runMediaSend({
      tempId,
      file,
      kind,
      localUrl,
      placeholder,
      showProgress: true,
      buildPayload: (url) => ({
        // Même format qu'avant : image = légende + mediaUrl ; vidéo = URL en contenu
        content: kind === 'IMAGE' ? (captionText ?? url) : url,
        ...(kind === 'IMAGE' ? { mediaUrl: url } : {}),
        type: kind,
        ...(captionText ? { caption: captionText } : {}),
        ...(currentReply ? { replyToId: currentReply.id, _replyTo: replyTo as unknown as Message } : {}),
      }),
    })
  }

  // Voice Notes
  const clearRecordingTimer = () => {
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current)
      recordingIntervalRef.current = null
    }
  }

  // Sortie de la discussion pendant un enregistrement : micro coupé, rien n'est envoyé
  useEffect(() => () => {
    if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current)
    const session = recordingSessionRef.current
    recordingSessionRef.current = null
    if (!session) return
    session.cancelled = true
    void stopVoiceRecorder(session.recorder).then(() => session.stream.getTracks().forEach((track) => track.stop()))
  }, [])

  /** Envoi d'un vocal finalisé : aperçu immédiat, upload, puis message (échec → bulle « Réessayer / Annuler »). */
  const sendVoiceNote = async (file: File, replyFields: VoiceReplyFields) => {
    const tempId = `optimistic-voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const localUrl = URL.createObjectURL(file)
    const placeholder = {
      id: tempId,
      content: localUrl,
      type: 'AUDIO',
      senderId: user?.id || '',
      conversationId: id,
      createdAt: new Date().toISOString(),
      isDeleted: false,
      reactions: [],
      sender: { id: user?.id, profile: user?.profile },
      ...(replyFields._replyTo ? { replyToId: replyFields.replyToId, replyTo: replyFields._replyTo } : {}),
      _optimistic: true,
    } as unknown as Message
    scrollToBottomAfterSend()
    await runMediaSend({
      tempId,
      file,
      kind: 'AUDIO',
      localUrl,
      placeholder,
      showProgress: false,
      buildPayload: (url) => ({ content: url, type: 'AUDIO', ...replyFields }),
    })
  }

  const startRecording = async () => {
    // Un seul enregistrement à la fois (double appui sur le micro ignoré)
    if (recordingSessionRef.current || isStartingRecordingRef.current) return
    isStartingRecordingRef.current = true
    let stream: MediaStream | null = null
    try {
      // Aucun vocal / média ne doit être capté par le micro pendant l'enregistrement
      pauseAllMedia()
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const recorder = new MediaRecorder(stream)
      const session: VoiceRecordingSession = { recorder, stream, chunks: [], startedAt: Date.now(), cancelled: false }
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) session.chunks.push(e.data)
      }
      recorder.start()
      recordingSessionRef.current = session

      setRecordingTime(0)
      setIsRecording(true)
      clearRecordingTimer()
      // Durée calculée depuis le début réel (pas de dérive sur les longs vocaux)
      recordingIntervalRef.current = setInterval(() => {
        setRecordingTime(Math.floor((Date.now() - session.startedAt) / 1000))
      }, 500)
    } catch (e: unknown) {
      stream?.getTracks().forEach((track) => track.stop())
      const errorName = e instanceof Error ? e.name : ''
      if (errorName === 'NotAllowedError' || errorName === 'PermissionDeniedError') {
        toast.error(t('chatDetails.accesAuMicrophoneRefuseOuverture'))
        setTimeout(() => {
          import('capacitor-native-settings').then(({ NativeSettings, AndroidSettings, IOSSettings }) => {
            NativeSettings.open({
              optionAndroid: AndroidSettings.ApplicationDetails,
              optionIOS: IOSSettings.App
            }).catch(err => console.error(err))
          }).catch(err => console.error(err))
        }, 1500)
      } else {
        toast.error(t('chatDetails.impossibleDAccederAuMicrophone'))
      }
    } finally {
      isStartingRecordingRef.current = false
    }
  }

  /** Bouton Envoyer : attend la fin réelle de l'enregistrement (dernier morceau reçu) avant d'assembler le vocal. */
  const stopRecording = async () => {
    const session = recordingSessionRef.current
    if (!session) return
    // Libéré tout de suite : un nouveau vocal peut démarrer pendant que celui-ci part
    recordingSessionRef.current = null
    clearRecordingTimer()
    setIsRecording(false)
    setRecordingTime(0)

    // Citation éventuelle (vocal envoyé en réponse à un message), figée au moment de l'envoi
    const currentReply = replyToMsgRef.current
    const replyFields: VoiceReplyFields = currentReply ? {
      replyToId: currentReply.id,
      _replyTo: { id: currentReply.id, content: currentReply.content, type: currentReply.type, sender: { profile: { displayName: currentReply.senderName } } } as unknown as Message,
    } : {}
    setReplyToMsg(null)

    await stopVoiceRecorder(session.recorder)
    session.stream.getTracks().forEach((track) => track.stop())
    if (session.cancelled) return

    const mimeType = (session.recorder.mimeType || session.chunks[0]?.type || 'audio/webm').split(';')[0]
    const audioBlob = new Blob(session.chunks, { type: mimeType })
    if (audioBlob.size === 0) {
      toast.error(t('chatDetails.voiceNoteEmpty'))
      return
    }
    const ext = mimeType.includes('mp4') ? 'mp4' : mimeType.includes('aac') ? 'aac' : 'webm'
    const file = new File([audioBlob], `voice-note-${Date.now()}.${ext}`, { type: mimeType })
    await sendVoiceNote(file, replyFields)
  }

  const cancelRecording = () => {
    const session = recordingSessionRef.current
    if (!session) return
    session.cancelled = true
    recordingSessionRef.current = null
    clearRecordingTimer()
    setIsRecording(false)
    setRecordingTime(0)
    void stopVoiceRecorder(session.recorder).then(() => session.stream.getTracks().forEach((track) => track.stop()))
  }

  const formatRecordingTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  const openProfile = (userId: string, displayName?: string, avatarUrl?: string | null) => {
    if (userId === user?.id) return
    openUserProfile(userId, { displayName, avatarUrl })
  }

  // React to a message
  // Feuille « qui a réagi » ouverte pour ce message
  const [reactionsMsgId, setReactionsMsgId] = useState<string | null>(null)

  const handleReact = useCallback(async (messageId: string, emoji: string) => {
    setPickerMsgId(null)
    try {
      await apiClient.post(`/chat/messages/${messageId}/react`, { emoji })
      qc.invalidateQueries({ queryKey: ['chat', 'messages', id] })
    } catch { /* ignore */ }
  }, [id, qc])

  // Native context menu handler (triggered by long press on mobile)
  const openContextMenu = useCallback((msgId: string) => {
    if (Capacitor.isNativePlatform()) {
      Haptics.impact({ style: ImpactStyle.Heavy }).catch(() => {})
    } else {
      // Web vibration fallback
      try { navigator.vibrate?.(40) } catch {}
    }
    setSelectedMsgId(msgId)
    setPickerMsgId(msgId)
  }, [])

  const closeContextMenu = useCallback(() => {
    setPickerMsgId(null)
    // Keep selectedMsgId a brief moment so the scale animation reverses smoothly
    setTimeout(() => setSelectedMsgId(null), 250)
  }, [])

  // Message actions
  const handleCopy = useCallback(async (text: string) => {
    if (!text) return
    closeContextMenu()
    try {
      await navigator.clipboard.writeText(text)
      toast.success(t('chatDetails.messageCopie'))
    } catch {
      toast.error(t('chatDetails.erreurLorsDeLaCopie'))
    }
  }, [closeContextMenu])

  const handleDeleteLocal = useCallback((msgId: string) => {
    setLocalDeletedMessages(prev => [...prev, msgId])
    closeContextMenu()
  }, [closeContextMenu])

  const handleDeleteGlobal = useCallback(async (msgId: string) => {
    closeContextMenu()
    qc.setQueryData<any[]>(['chat', 'messages', id], (old = []) => 
      old.map(m => m.id === msgId ? { ...m, isDeleted: true } : m)
    )
    chatApi.deleteMessage(msgId).catch(() => {
      qc.invalidateQueries({ queryKey: ['chat', 'messages', id] })
      toast.error(t('chatDetails.erreurLorsDeLaSuppression'))
    })
  }, [closeContextMenu, qc, id])

  const openForwardModal = useCallback((msg: any) => {
    setForwardMsg({ content: msg.content, type: msg.type })
    closeContextMenu()
  }, [closeContextMenu])

  return (
    <div className="w-full h-full bg-[var(--color-background-primary)] flex flex-col" style={{ fontFamily: "'Poppins', sans-serif" }}>
      
      {forwardMsg && (
        <ForwardMessageModal 
          onClose={() => setForwardMsg(null)}
          messageContent={forwardMsg.content}
          messageType={forwardMsg.type}
        />
      )}
      {/* Header */}
      <div className="sticky top-0 z-10 bg-[var(--color-background-primary)] border-b border-gray-100 dark:border-white/10 pt-safe-6 pb-2">
        <div className="flex items-center px-4">
          <button
            onClick={() => {
              if (onBack) {
                onBack()
              } else if (window.history.state && window.history.state.idx > 0) {
                navigate(-1)
              } else {
                navigate('/messages')
              }
            }}
            className="p-2 -ml-2 hover:bg-gray-50 dark:bg-[#222222] rounded-full transition-colors active:scale-95"
          >
            <ChevronLeft className="w-6 h-6 text-gray-900 dark:text-white" />
          </button>

          <button
            className="flex items-center gap-3 ml-1 flex-1 min-w-0 text-left active:scale-[0.98] transition-transform"
            onClick={() => {
              if (!isGroup && otherMember) {
                openProfile(otherMember.userId, otherMember.user?.profile?.displayName, otherMember.user?.profile?.avatarUrl)
              } else if (isGroup && event) {
                setShowEventInfo(true)
              }
            }}
          >
            <div className="relative flex-shrink-0">
              <div className="w-11 h-11 rounded-full bg-gray-100 dark:bg-[#2a2a2a] overflow-hidden shadow-sm relative">
                <SafeImage
                  src={conversationAvatar}
                  alt={conversationTitle}
                  className="w-full h-full object-cover"
                  fallback={
                    <div className="w-full h-full flex items-center justify-center text-sm font-bold text-gray-400">
                      {conversationTitle.charAt(0).toUpperCase()}
                    </div>
                  }
                />
              </div>
              {presence?.isOtherOnline && (
                <div className="absolute bottom-0 right-0 w-[14px] h-[14px] bg-[#4ADE80] border-[2px] border-white dark:border-[#2A2A2A] rounded-full z-10" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <h2 className="font-bold text-gray-900 dark:text-white text-[16px] truncate leading-tight tracking-tight">{conversationTitle}</h2>
                {(isRadarMode || (conversation as any)?.isRadar) && (
                  <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-[#FF7A00]/15 text-[#FF7A00]">
                    OUT RADAR
                  </span>
                )}
              </div>
              {typingUser ? (
                <p className="text-[13px] text-action-primary font-medium animate-pulse mt-0.5"><span>{t('chatDetails.ecrit', { v0: typingUser })}</span></p>
              ) : isGroup ? (
                <p className="text-[13px] font-medium text-gray-500 dark:text-gray-400 mt-0.5">
                  {memberCount} OUTSTER{memberCount !== 1 ? 'S' : ''}
                  {presence?.onlineCount ? `, ${presence.onlineCount} en ligne` : ''}
                </p>
              ) : presence?.isOtherOnline ? (
                <p className="text-[13px] font-medium text-gray-500 dark:text-gray-400 mt-0.5">En ligne</p>
              ) : (
                <p className="text-[13px] font-medium text-gray-400 mt-0.5">Hors ligne</p>
              )}
            </div>
          </button>

          <div className="flex items-center gap-0.5">
            <button
              aria-label={t('chatOptions.menu')}
              onClick={() => {
                // Discussion privée : options (sourdine / blocage). Le profil s'ouvre via le nom / la photo.
                if (!isGroup && otherMember) {
                  setShowChatOptions(true)
                } else if (isGroup && event) {
                  setShowEventInfo(true)
                }
              }}
              className="w-10 h-10 flex items-center justify-center hover:bg-gray-50 dark:bg-[#222222] rounded-full transition-colors active:scale-95"
            >
              <MoreVertical className="w-[20px] h-[20px] text-gray-400" />
            </button>
          </div>
        </div>

        {event && hasActivePool(event) && (
          <div className="flex items-center justify-between px-4 pb-4">
            <div className="flex-1 mr-4">
              <p className="text-[13px] font-bold text-gray-900 dark:text-[#FFFFFF] mb-1.5"><span>{t('chatDetails.cagnotteEnCours')}</span></p>
              <div className="flex items-center gap-2">
                <div className="flex-1 h-2.5 bg-gray-200 dark:bg-[#444] rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#FF9500]"
                    style={{ width: `${computePoolStats(event).progress}%` }}
                  />
                </div>
                <span className="text-[12px] font-bold text-[#FF9500]">{computePoolStats(event).progress}%</span>
              </div>
            </div>
            {event.startAt && new Date(event.startAt).getTime() > Date.now() && (
              <button
                onClick={() => {
                  if (event) navigate(`/events/${event.id}/pay?type=contribution`)
                }}
                className="rounded-full border-[1.5px] border-action-primary text-action-primary px-4 py-1.5 text-[12px] font-bold active:scale-95 transition-transform touch-sm"
              >
                Contribuer
              </button>
            )}
          </div>
        )}

        {(event as any)?.validatorVoteStatus === 'OPEN' && (() => {
          const pollMsg = messages?.find(m => m.type === 'POLL' && !m.isDeleted);
          let pollData: any = null;
          try { pollData = JSON.parse(pollMsg?.content || "{}"); } catch(e) {}
          if (pollData?.deadline && new Date(pollData.deadline) < new Date()) return null; // Deadline passed
          
          return (
            <div className="px-4 pb-2 relative z-20">
              <div className="bg-[#FFF2D3] dark:bg-[#332200] border border-[#FFD073] dark:border-[#CC6600] rounded-lg p-3 flex items-center justify-between shadow-sm cursor-pointer hover:opacity-90 transition-opacity"
                   onClick={() => event && navigate(`/events/${event.id}/validators-vote`)}>
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full bg-[#FF7A00]/20 flex items-center justify-center shrink-0">
                    <span className="text-lg">📊</span>
                  </div>
                  <div>
                    <p className="text-[13px] font-bold text-[#CC6600] dark:text-[#FFB366]"><span>{t('chatDetails.voteDesValidateursEnCours')}</span></p>
                    <p className="text-[11px] text-[#CC6600]/80 dark:text-[#FFB366]/80"><span>{t('chatDetails.votreAvisEstRequisPour')}</span></p>
                  </div>
                </div>
                <button className="text-[12px] font-bold text-white bg-[#FF7A00] hover:bg-[#E66E00] px-3 py-1.5 rounded-full shadow-sm active:scale-95 transition-transform">
                  Voter
                </button>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Messages Area */}
      <div
        ref={messagesContainerRef}
        onScroll={handleMessagesScroll}
        className="flex-1 flex flex-col-reverse overflow-y-auto p-4 space-y-1.5 space-y-reverse bg-[var(--color-background-primary)]"
        style={{ paddingBottom: 'calc(80px + env(safe-area-inset-bottom, 0px))' }}
      >
        {isLoading ? (
          <div className="flex flex-col gap-4 py-4">
            {[1, 2, 3, 4, 5].map(i => {
              const isMe = i % 2 === 0
              return (
              <div key={i} className={`flex gap-2 ${isMe ? 'flex-row-reverse' : ''}`}>
                {!isMe && isGroup && <div className="w-8 h-8 rounded-full bg-gray-200 dark:bg-[#202C33] animate-pulse flex-shrink-0 self-end" />}
                <div className={`h-[42px] rounded-2xl bg-gray-200/80 dark:bg-[#202C33] animate-pulse ${isMe ? 'w-[180px] rounded-br-sm' : 'w-[220px] rounded-bl-sm'}`} />
              </div>
            )})}
          </div>
        ) : !messages || messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 gap-2">
            <div className="w-14 h-14 rounded-full bg-orange-50 dark:bg-orange-50/20 flex items-center justify-center text-2xl">💬</div>
            <p className="text-sm text-gray-400 dark:text-gray-400"><span>{t('chatDetails.aucunMessagePourLeMoment')}</span></p>
            <p className="text-xs text-gray-300 dark:text-gray-400"><span>{t('chatDetails.soyezLePremierAEcrire')}</span></p>
          </div>
        ) : (
          (() => {
            const filteredMessages = [...messages].filter(msg => !localDeletedMessages.includes(msg.id));
            return filteredMessages.map((msg, index) => {
              const isSystem = msg.type === 'SYSTEM'
              const isMe = !isSystem && msg.senderId === user?.id
              const senderName = msg.sender?.profile?.displayName ?? 'Inconnu'
              const senderAvatar = msg.sender?.profile?.avatarUrl ?? null
              const showSenderInfo = isGroup && !isMe

              const nextMsg = index < filteredMessages.length - 1 ? filteredMessages[index + 1] : null
              const showDateSep = !nextMsg ||
                new Date(msg.createdAt).toDateString() !== new Date(nextMsg.createdAt).toDateString()

              // Group consecutive messages from same sender, breaking on system messages or date boundaries
              const isFirstInGroup = !nextMsg || nextMsg.type === 'SYSTEM' || nextMsg.senderId !== msg.senderId || showDateSep

            const isImage = msg.type === 'IMAGE' || (msg.type === 'TEXT' && isCloudinaryImageUrl(msg.content))
            // Légende d'une photo : jamais l'URL du fichier (envoyée comme contenu quand il n'y a pas de légende)
            const imageCaption = isImage && msg.content && msg.content !== msg.mediaUrl && !isBareUrl(msg.content)
              ? msg.content
              : undefined
            const isVideo = msg.type === 'VIDEO'
            const isAudio = msg.type === 'AUDIO'
            const isMedia = isImage || isVideo || isAudio

            const grouped = groupReactions(msg.reactions ?? [], user?.id, t('chatDetails.quelquUn'))

            if (isSystem) {
              // Detect EVENT_SHARE payloads — render a rich event card
              let eventShare: any = null
              try {
                const parsed = msg.content ? JSON.parse(msg.content) : null
                if (parsed?._type === 'EVENT_SHARE') eventShare = parsed
              } catch {}

              if (eventShare) {
                const eventSenderName = msg.sender?.profile?.displayName ?? null
                const eventSenderAvatar = msg.sender?.profile?.avatarUrl ?? null

                return (
                  <div key={msg.id}>
                    {showDateSep && (
                      <div className="flex items-center gap-3 my-4">
                        <div className="flex-1 h-px bg-gray-200 dark:bg-[#333333]" />
                        <span className="text-xs text-gray-400 font-medium capitalize px-2">
                          {format(new Date(msg.createdAt), 'EEEE d MMMM', { locale: dateLocale() })}
                        </span>
                        <div className="flex-1 h-px bg-gray-200 dark:bg-[#333333]" />
                      </div>
                    )}
                    {/* Sender row — mirrors regular message bubble layout */}
                    <div className="flex items-end gap-2 pl-3 pr-3 mb-3">
                      {/* Avatar */}
                      {eventSenderAvatar ? (
                        <img
                          src={optimizeImageUrl(eventSenderAvatar, 28)}
                          alt={eventSenderName ?? ''}
                          loading="lazy"
                          decoding="async"
                          className="w-7 h-7 rounded-full object-cover flex-shrink-0 self-end"
                          onClick={() => eventSenderName && openProfile(msg.senderId, eventSenderName, eventSenderAvatar)}
                        />
                      ) : (
                        <div
                          className="w-7 h-7 rounded-full bg-gray-200 dark:bg-[#333] flex-shrink-0 self-end flex items-center justify-center text-[11px] font-bold text-gray-500 dark:text-gray-300"
                          onClick={() => eventSenderName && openProfile(msg.senderId, eventSenderName, null)}
                        >
                          {eventSenderName?.charAt(0) ?? '?'}
                        </div>
                      )}

                      <div className="flex flex-col gap-1 max-w-[300px]">
                        {/* Sender name above card */}
                        {eventSenderName && (
                          <button
                            className="text-[11px] font-semibold text-[#FF7A00] text-left self-start ml-1"
                            onClick={() => openProfile(msg.senderId, eventSenderName, eventSenderAvatar)}
                          >
                            {eventSenderName}
                          </button>
                        )}
                        {/* Event card */}
                        <button
                          onClick={() => navigate(`/events/${eventShare.eventId}`)}
                          className="w-[270px] rounded-2xl overflow-hidden border border-gray-200 dark:border-white/10 bg-white dark:bg-[#1E1E1E] shadow-sm active:scale-[0.98] transition-transform text-left"
                        >
                          {eventShare.coverUrl ? (
                            <div className="relative w-full h-32">
                              <img src={optimizeImageUrl(eventShare.coverUrl, 270)} alt={eventShare.title} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                              <div className="absolute inset-0 bg-gradient-to-t from-black/70 to-transparent" />
                              <div className="absolute bottom-2 left-3 right-3">
                                <p className="text-white font-bold text-[14px] drop-shadow truncate">{eventShare.title}</p>
                              </div>
                            </div>
                          ) : (
                            <div className="w-full h-20 bg-gradient-to-br from-orange-400 to-pink-500 flex items-center justify-center">
                              <p className="text-white font-bold text-[15px] px-4 text-center">{eventShare.title}</p>
                            </div>
                          )}
                          <div className="p-3 flex flex-col gap-1">
                            {eventShare.coverUrl && (
                              <p className="text-[13px] font-bold text-gray-900 dark:text-white truncate">{eventShare.title}</p>
                            )}
                            <p className="text-[11px] text-gray-500 dark:text-gray-400">
                              📅 {format(new Date(eventShare.startAt), "EEE d MMM · HH'h'mm", { locale: dateLocale() })}
                            </p>
                            {eventShare.city && (
                              <p className="text-[11px] text-gray-500 dark:text-gray-400">📍 {eventShare.city}</p>
                            )}
                            <div className="mt-2 py-1.5 rounded-lg bg-[#FF7A00]/10 text-[#FF7A00] text-[12px] font-semibold text-center">
                              <span><span>{t('chatDetails.voirLEvenement')}</span></span>
                            </div>
                          </div>
                        </button>
                        {/* Timestamp */}
                        <span className="text-[10px] text-gray-400 dark:text-gray-500 ml-1">
                          {format(new Date(msg.createdAt), 'HH:mm')}
                        </span>
                      </div>
                    </div>
                  </div>
                )
              }

              return (
                <div key={msg.id}>
                  {showDateSep && (
                    <div className="flex items-center gap-3 my-4">
                      <div className="flex-1 h-px bg-gray-200 dark:bg-[#333333]" />
                      <span className="text-xs text-gray-400 dark:text-gray-400 font-medium capitalize px-2">
                        {format(new Date(msg.createdAt), 'EEEE d MMMM', { locale: dateLocale() })}
                      </span>
                      <div className="flex-1 h-px bg-gray-200 dark:bg-[#333333]" />
                    </div>
                  )}
                  <div className="flex justify-center my-2 px-4">
                    <p className="text-[13px] text-center text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-[#2a2a2a]/90 px-4 py-2 rounded-full max-w-[90%] leading-snug">
                      {msg.content}
                    </p>
                  </div>
                </div>
              )
            }

            return (
              <div
                key={msg.id}
                data-message-id={msg.id}
                className={`rounded-xl transition-colors duration-500 ${highlightedMsgId === msg.id ? 'bg-[#FF7A00]/15' : 'bg-transparent'}`}
              >
                {showDateSep && (
                  <div className="flex justify-center my-4">
                    <span className="text-[12px] bg-[#F2F2F2] dark:bg-[#2A2A2A] text-[#8D8D8D] dark:text-[#A3A3A3] font-medium px-3 py-1 rounded-full">
                      {format(new Date(msg.createdAt), 'EEEE d MMMM', { locale: dateLocale() })}
                    </span>
                  </div>
                )}

                <SwipeReplyRow
                  msgId={msg.id}
                  msgType={msg.type}
                  msgContent={msg.content ?? ''}
                  senderName={isMe ? undefined : senderName}
                  onSwipeReply={(id, content, name, type) => {
                    setReplyToMsg({ id, content, senderName: name, type })
                  }}
                >
                <div
                  className={`relative transition-all duration-200 ${selectedMsgId === msg.id ? 'z-40' : ''}`}
                  onContextMenu={(e) => { 
                    e.preventDefault(); 
                    openContextMenu(msg.id);
                  }}
                >
                  {showSenderInfo && isFirstInGroup && (
                    <div className={`flex ${isMe ? 'justify-end' : 'justify-start'} mb-1 pl-10 pr-10`}>
                      <button
                        className="text-[11px] font-semibold text-action-primary active:opacity-70"
                        onClick={() => openProfile(msg.senderId, senderName, senderAvatar)}
                      >
                        {senderName}
                      </button>
                    </div>
                  )}

                  <div className={`transition-all duration-300 ease-out ${selectedMsgId === msg.id ? 'scale-[1.03] origin-bottom' : 'scale-100'}`}>
                    <MessageBubble
                      isSender={isMe}
                    time={format(new Date(msg.createdAt), 'HH:mm', { locale: dateLocale() })}
                    status={getMessageStatus(msg)}
                    showAvatar={showSenderInfo && isFirstInGroup}
                    senderName={senderName}
                    avatarUrl={senderAvatar || undefined}
                    showSpacer={showSenderInfo && !isFirstInGroup}
                    onAvatarClick={() => openProfile(msg.senderId, senderName, senderAvatar)}
                    imageUrl={isImage && (msg.mediaUrl || msg.content) ? (msg.mediaUrl || msg.content || undefined) : undefined}
                    onImageClick={() => setFullscreenImage((msg.mediaUrl || msg.content) ?? null)}
                    content={isImage ? imageCaption : (!isMedia && !msg.isDeleted && msg.type !== 'POLL' ? (msg.content ?? undefined) : (msg.mediaUrl ? (msg.content ?? undefined) : undefined))}
                    bubbleClassName={msg.type === 'POLL' && msg.poll ? 'p-0 bg-transparent border-0 shadow-none' : undefined}
                    uploadProgress={msg._uploadProgress}
                    reactions={grouped.length > 0 ? <ReactionPill groups={grouped} onOpen={() => setReactionsMsgId(msg.id)} /> : undefined}
                    onReplyClick={msg.replyTo?.id ? () => { void goToMessage(msg.replyTo!.id) } : undefined}
                    replyTo={msg.replyTo ? {
                      senderName: msg.replyTo.sender?.profile?.displayName ?? t('chatDetails.quelquUn'),
                      content: msg.replyTo.content ?? '',
                      type: msg.replyTo.type,
                    } : undefined}
                  >
                    {msg.isDeleted ? (
                      <div className="flex items-center gap-2 italic text-[#FF7A00]">
                        <Trash2 className="w-4 h-4 opacity-70" />
                        <span className="text-[14px]"><span>{t('chatDetails.ceMessageAEteSupprime')}</span></span>
                        <span className="text-[10px] text-[var(--color-text-secondary)] opacity-70 align-bottom leading-none ml-2">
                          {format(new Date(msg.createdAt), 'HH:mm', { locale: dateLocale() })}
                        </span>
                      </div>
                    ) : msg.type === 'POLL' ? (
                      msg.poll ? (
                        <PollCard
                          message={msg}
                          onPollUpdated={(updatedPoll) => {
                            qc.setQueryData<any[]>(['chat', 'messages', id], (old = []) =>
                              old.map((m) => (m.id === msg.id ? { ...m, poll: updatedPoll } : m))
                            )
                          }}
                        />
                      ) : (
                        <div className="w-[240px] flex flex-col gap-3 p-1">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-full flex items-center justify-center shrink-0" style={{ backgroundColor: 'color-mix(in srgb, currentColor 15%, transparent)' }}>
                              <span className="text-lg">📊</span>
                            </div>
                            <div>
                              <p className="text-[13px] font-bold" style={{ color: 'currentColor' }}><span>{t('chatDetails.voteDesValidateurs')}</span></p>
                              <p className="text-[11px]" style={{ color: 'color-mix(in srgb, currentColor 80%, transparent)' }}><span>{t('chatDetails.votreAvisEstRequisPour')}</span></p>
                            </div>
                          </div>
                          <button 
                            onClick={() => navigate(`/events/${conversation?.eventId}/validators-vote`)}
                            className="w-full py-2 rounded-lg font-bold text-sm transition-transform active:scale-95"
                            style={{ backgroundColor: 'color-mix(in srgb, currentColor 10%, transparent)', color: 'currentColor' }}
                          >
                            {(event as any)?.validatorVoteStatus === 'CLOSED' ? t('chatDetails.voirLesResultats') : 'Voter'}
                          </button>
                        </div>
                      )
                    ) : isVideo && (msg.mediaUrl || msg.content) ? (
                      <div className="relative">
                        <VideoMessage src={(msg.mediaUrl || msg.content) as string} uploadProgress={msg._uploadProgress} />
                        {/* Heure + coches sous la vidéo (ne masquent plus les contrôles du lecteur) */}
                        <div className="flex items-center gap-1 justify-end mt-1 pr-0.5">
                          <span className="text-[10px] font-medium text-[var(--color-text-secondary)]">
                            {format(new Date(msg.createdAt), 'HH:mm', { locale: dateLocale() })}
                          </span>
                          {isMe && <MessageStatusIcon status={getMessageStatus(msg)} />}
                        </div>
                      </div>
                    ) : isAudio && (msg.mediaUrl || msg.content) ? (
                      <div className="w-[200px] flex flex-col py-1">
                        <AudioMessage src={(msg.mediaUrl || msg.content) as string} />
                        <div className="flex items-center justify-end gap-1 mt-1 -mb-1 pr-2">
                          <span className="text-[10px] font-medium opacity-70" style={{ color: isMe ? '#1B1818' : 'var(--color-text-secondary)' }}>
                            {format(new Date(msg.createdAt), 'HH:mm', { locale: dateLocale() })}
                          </span>
                          {isMe && <MessageStatusIcon status={getMessageStatus(msg)} color={isMe ? '#1B1818' : 'var(--color-text-secondary)'} />}
                        </div>
                      </div>
                    ) : null}
                    </MessageBubble>
                  </div>

                  {/* Média non parti : jamais retiré en silence — cause + Réessayer / Annuler */}
                  {msg._uploadError && (
                    <div className={`flex ${isMe ? 'justify-end' : 'justify-start'} px-3 mt-1`}>
                      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 max-w-[85%]">
                        <span className="flex items-center gap-1 text-[12px] text-red-500">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          {t(msg._uploadError)}
                        </span>
                        <button onClick={() => retryFailedMedia(msg.id)} className="text-[12px] font-semibold text-[#FF7A00] active:opacity-70">
                          {t('chatDetails.voiceNoteRetry')}
                        </button>
                        <button onClick={() => cancelFailedMedia(msg.id)} className="text-[12px] font-semibold text-[var(--color-text-secondary)] active:opacity-70">
                          {t('chatDetails.upload.cancel')}
                        </button>
                      </div>
                    </div>
                  )}

                  </div>
                </SwipeReplyRow>
              </div>
            )
          })
          })()
        )}
      </div>

      {/* Qui a réagi (toucher la pastille) — recalculé à chaque mise à jour des réactions */}
      {reactionsMsgId && (() => {
        const target = messages.find((m) => m.id === reactionsMsgId)
        const groups = groupReactions(target?.reactions ?? [], user?.id, t('chatDetails.quelquUn'))
        if (groups.length === 0) return null
        return (
          <ReactionsSheet
            groups={groups}
            myId={user?.id}
            onClose={() => setReactionsMsgId(null)}
            onRemoveMine={(emoji) => { void handleReact(reactionsMsgId, emoji) }}
          />
        )
      })()}

      {/* Bouton « aller en bas » + compteur des nouveaux messages (visible quand on a remonté) */}
      {showScrollDown && (
        <button
          type="button"
          onClick={() => { scrollToBottom(true); setUnseenCount(0) }}
          aria-label={unseenCount > 0 ? t('chatDetails.newMessagesAria', { count: unseenCount }) : t('chatDetails.scrollToBottom')}
          className="fixed right-4 z-30 w-11 h-11 rounded-full bg-white dark:bg-[#2A2A2A] border border-gray-200 dark:border-[#333] shadow-lg flex items-center justify-center active:scale-95 transition-transform animate-in fade-in zoom-in-90 duration-150"
          style={{ bottom: `calc(env(safe-area-inset-bottom, 0px) + ${inputAreaHeight + 12}px)` }}
        >
          <ChevronDown className="w-6 h-6 text-gray-700 dark:text-gray-200" />
          {unseenCount > 0 && (
            <span className="absolute -top-1.5 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-[#FF7A00] text-white text-[11px] font-bold flex items-center justify-center tabular-nums">
              {unseenCount > 99 ? '99+' : unseenCount}
            </span>
          )}
        </button>
      )}

      {/* Input Area — fixed at the bottom (nav is hidden for /chat/ routes) */}
      <div ref={inputAreaRef} className="fixed left-0 right-0 z-20 bg-[var(--color-background-primary)] border-t border-[#F2F2F2] dark:border-[#222] flex flex-col" style={{ bottom: 'env(safe-area-inset-bottom, 0px)' }}>
        {/* Reply preview banner */}
        {replyToMsg && (
          <div className="flex items-center gap-3 px-4 pt-3 pb-1">
            <div className="flex-1 flex items-center gap-2 bg-gray-100 dark:bg-[#2A2A2A] rounded-2xl px-3 py-2 min-w-0">
              <div className="w-[3px] h-full min-h-[28px] bg-[#FF7A00] rounded-full flex-shrink-0" />
              <div className="flex flex-col min-w-0">
                <span className="text-[11px] font-semibold text-[#FF7A00] truncate">{replyToMsg.senderName}</span>
                <span className="text-[12px] text-gray-500 dark:text-gray-400 truncate">
                  {replyToMsg.type === 'IMAGE' ? t('chatDetails.photo') : replyToMsg.type === 'VIDEO' ? t('chatDetails.video2') : replyToMsg.type === 'AUDIO' ? t('chatDetails.voiceNote') : replyToMsg.content}
                </span>
              </div>
            </div>
            <button
              onClick={() => setReplyToMsg(null)}
              className="w-7 h-7 rounded-full bg-gray-200 dark:bg-[#333] flex items-center justify-center flex-shrink-0 active:scale-90 transition-transform"
            >
              <X className="w-3.5 h-3.5 text-gray-500 dark:text-gray-300" />
            </button>
          </div>
        )}
        <div className="flex items-center gap-3 px-4 py-3">
        <input type="file" ref={fileInputRef} className="hidden" accept="image/*,video/*" onChange={handleFileUpload} />
        <input type="file" ref={cameraInputRef} className="hidden" accept="image/*" capture="environment" onChange={handleFileUpload} />
        {isBlocked ? (
          <div className="flex-1 flex items-center justify-center h-[48px] bg-[#F9F9F9] dark:bg-[#2A2A2A] border border-[#DFDFDF] dark:border-[#333] rounded-full px-[16px] gap-[8px]">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4 text-gray-400">
              <circle cx="12" cy="12" r="10"/>
              <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>
            </svg>
            <span className="text-[13px] text-gray-400 dark:text-gray-500">
              {blockStatus === 'i_blocked' ? t('chatDetails.vousAvezBloqueCetUtilisateur') : t('chatDetails.vousNePouvezPasRepondre')}
            </span>
          </div>
        ) : isRecording ? (
          <div className="flex-1 flex items-center justify-between h-[48px] bg-[#FCFCFC] border border-[#DFDFDF] rounded-full px-[16px] gap-[12px] overflow-hidden relative">
            <div className="flex items-center gap-2">
              <div className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" />
              <span className="text-red-500 font-medium text-[15px]">{formatRecordingTime(recordingTime)}</span>
            </div>
            <button onClick={cancelRecording} className="text-gray-400 hover:text-red-500 transition-colors">
              <Trash2 className="w-5 h-5" />
            </button>
          </div>
        ) : (
          <ChatInput
            value={inputText}
            onChange={handleTyping}
            onSend={handleSendText}
            onAttach={() => setShowAttachSheet(true)}
            onCamera={() => cameraInputRef.current?.click()}
            onMic={startRecording}
            className="p-0 flex-1"
          />
        )}

        {!isBlocked && isRecording && (
          <button
            onClick={stopRecording}
            className="w-[48px] h-[48px] rounded-full flex items-center justify-center bg-[#FF7A00] text-white shadow-sm flex-shrink-0 animate-in zoom-in duration-200"
          >
            <Send className="w-[22px] h-[22px] ml-1" />
          </button>
        )}
        </div>
      </div>

      {showContributeModal && event && hasActivePool(event) && (
        <ContributeModal
          event={event}
          onClose={() => setShowContributeModal(false)}
          onConfirm={(amount) => {
            const resolved = resolveContributionAmount(event, amount)
            if ('error' in resolved) {
              toast.error(resolved.error)
              return
            }
            setShowContributeModal(false)
            navigate(`/events/${event.id}/pay?amount=${resolved.amount}&type=contribution`)
          }}
        />
      )}

      {/* Event Info / Group Chat Info Modal */}
      {showEventInfo && event && conversation && (
        conversation.isGroup ? (
          <GroupChatInfoSheet 
            conversation={conversation} 
            event={event} 
            onClose={() => setShowEventInfo(false)}
            onInvite={() => {
              setShowEventInfo(false)
              setShowShareModal(true)
            }}
            onContribute={() => {
              setShowEventInfo(false)
              navigate(`/events/${event.id}/pay?type=contribution`)
            }}
          />
        ) : (
          <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-end justify-center">
            <div className="w-full bg-white dark:bg-[#1A1A1A] rounded-t-[32px] p-6 pb-10 shadow-2xl relative animate-in slide-in-from-bottom-full duration-300">
              <div className="w-12 h-1.5 bg-gray-300 dark:bg-[#333333] rounded-full mx-auto mb-6" />
              <div className="flex items-center justify-between mb-6">
                <h2 className="text-[17px] font-bold text-gray-900 dark:text-[#FFFFFF]"><span>{t('chatDetails.aPropos')}</span></h2>
                <button onClick={() => setShowEventInfo(false)} className="w-8 h-8 rounded-full bg-gray-100 dark:bg-[#2A2A2A] flex items-center justify-center">
                  <X className="w-4 h-4 text-gray-500 dark:text-gray-400" />
                </button>
              </div>
              
              <div className="mb-6">
                <h3 className="font-bold text-[17px] text-gray-900 dark:text-[#FFFFFF] mb-4">{event.title}</h3>
                <div className="space-y-3">
                  <div className="flex items-center gap-3">
                    <Calendar className="w-4 h-4 text-red-500 flex-shrink-0" />
                    <span className="text-[14px] text-gray-600 dark:text-gray-300">
                      {format(new Date(event.startAt), 'EEE, dd MMM yyyy • HH:mm', { locale: dateLocale() })} GMT
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <MapPin className="w-4 h-4 text-red-500 flex-shrink-0" />
                    <span className="text-[14px] text-gray-600 dark:text-gray-300">{event.address || event.city || t('chatDetails.lieuNonPrecise')}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <Users className="w-4 h-4 text-orange-500 flex-shrink-0" />
                    <span className="text-[14px] text-gray-600 dark:text-gray-300">
                      {event.currentAttendees ?? 0} OUTSTER{(event.currentAttendees ?? 0) > 1 ? 'S' : ''}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex gap-3 mt-2">
                <button
                  onClick={() => navigate(`/events/${event.id}`)}
                  className="flex-1 flex items-center justify-center gap-2 py-3.5 rounded-full border border-gray-200 dark:border-[#333333] bg-white dark:bg-[#2A2A2A] text-gray-800 dark:text-gray-200 font-bold text-[14px] active:scale-95 transition-transform shadow-sm"
                >
                  <Calendar className="w-4 h-4 text-gray-700 dark:text-gray-300" />
                  <span>{t('chatDetails.voirLEvenement2')}</span>
                </button>
                <button
                  onClick={() => {
                    setShowEventInfo(false)
                    setShowShareModal(true)
                  }}
                  className="flex-1 flex items-center justify-center gap-2 py-3.5 rounded-full border border-gray-200 dark:border-[#333333] bg-white dark:bg-[#2A2A2A] text-gray-800 dark:text-gray-200 font-bold text-[14px] active:scale-95 transition-transform shadow-sm"
                >
                  <Share2 className="w-4 h-4 text-gray-700 dark:text-gray-300" />
                  <span>{t('chatDetails.inviterDesAmis')}</span>
                </button>
              </div>
            </div>
          </div>
        )
      )}

      {showShareModal && event && (
        <ShareModal
          eventId={event.id}
          eventTitle={event.title}
          onClose={() => setShowShareModal(false)}
        />
      )}

      {/* Fullscreen Image Viewer */}
      {fullscreenImage && createPortal(
        <PhotoViewer src={fullscreenImage} onClose={() => setFullscreenImage(null)} />,
        document.body,
      )}

      {!isGroup && otherMember && id && (
        <ChatOptionsSheet
          open={showChatOptions}
          onClose={() => setShowChatOptions(false)}
          conversationId={id}
          otherUserId={otherMember.userId}
          otherUserName={otherMember.user?.profile?.displayName ?? t('chatDetails.quelquUn')}
          isMuted={isConversationMuted}
          blockStatus={blockStatus}
          onSearch={() => setShowSearch(true)}
        />
      )}

      {showSearch && id && (
        <ChatSearchPanel
          conversationId={id}
          onClose={() => setShowSearch(false)}
          onSelect={(r) => { setShowSearch(false); void goToMessage(r.id) }}
        />
      )}

      {/* Message Context Menu — Messenger-style Bottom Sheet */}
      <BottomSheet open={!!pickerMsgId} onClose={closeContextMenu} noPadding>
        {pickerMsgId && (() => {
          const msg = messages?.find(m => m.id === pickerMsgId)
          if (!msg) return null
          const isMe = msg.senderId === user?.id
          const msgPreview = msg.isDeleted
            ? t('chatDetails.ceMessageAEteSupprime')
            : msg.type === 'IMAGE' ? t('chatDetails.photo')
            : msg.type === 'VIDEO' ? t('chatDetails.video2')
            : msg.type === 'AUDIO' ? t('chatDetails.voiceNote')
            : msg.content ?? ''

          return (
            <div className="flex flex-col" onClick={e => e.stopPropagation()}>
              {/* Drag handle */}
              <div className="w-10 h-1 rounded-full bg-gray-300 dark:bg-[#444] mx-auto mt-3 mb-1 flex-none" />

              {/* Message preview */}
              <div className={`mx-4 mt-3 mb-1 px-4 py-3 rounded-2xl text-[13px] leading-snug text-gray-600 dark:text-gray-300 max-h-[80px] overflow-hidden line-clamp-3 ${
                isMe
                  ? 'bg-[var(--brand-orange-100)] dark:bg-[var(--brand-orange-500)]/20 text-right self-end'
                  : 'bg-gray-100 dark:bg-[#2A2A2A] text-left'
              }`}>
                {msgPreview}
              </div>

              {/* Emoji reactions row */}
              <div className="flex items-center gap-1 px-4 py-4 border-b border-gray-100 dark:border-white/8 overflow-x-auto no-scrollbar">
                {REACTION_EMOJIS.map(emoji => (
                  <button
                    key={emoji}
                    onClick={() => handleReact(msg.id, emoji)}
                    className="flex-none w-12 h-12 flex items-center justify-center text-[26px] rounded-full hover:bg-gray-100 dark:hover:bg-white/8 active:scale-125 transition-all duration-150"
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              {/* Actions list */}
              <div className="flex flex-col py-2 px-3 pb-safe-6 pb-6">

                {!msg.isDeleted && (
                  <button
                    onClick={() => {
                      const senderName = msg.sender?.profile?.displayName?.split(' ')[0] ?? 'Utilisateur'
                      setReplyToMsg({ id: msg.id, content: msg.content ?? '', senderName, type: msg.type ?? 'TEXT' })
                      closeContextMenu()
                    }}
                    className="flex items-center gap-4 px-4 py-[14px] rounded-2xl text-[15px] font-medium text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-white/5 active:bg-gray-100 dark:active:bg-white/10 transition-colors text-left"
                  >
                    <div className="w-9 h-9 rounded-full bg-gray-100 dark:bg-[#2A2A2A] flex items-center justify-center flex-shrink-0">
                      <svg className="w-[18px] h-[18px] text-gray-600 dark:text-gray-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>
                    </div>
                    <span>{t('chatDetails.repondre')}</span>
                  </button>
                )}

                {!msg.isDeleted && msg.content && msg.type !== 'POLL' && msg.type !== 'IMAGE' && msg.type !== 'VIDEO' && msg.type !== 'AUDIO' && (
                  <button
                    onClick={() => handleCopy(msg.content!)}
                    className="flex items-center gap-4 px-4 py-[14px] rounded-2xl text-[15px] font-medium text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-white/5 active:bg-gray-100 dark:active:bg-white/10 transition-colors text-left"
                  >
                    <div className="w-9 h-9 rounded-full bg-gray-100 dark:bg-[#2A2A2A] flex items-center justify-center flex-shrink-0">
                      <svg className="w-[18px] h-[18px] text-gray-600 dark:text-gray-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                    </div>
                    <span>{t('chatDetails.copier')}</span>
                  </button>
                )}

                {!msg.isDeleted && msg.type !== 'POLL' && (
                  <button
                    onClick={() => openForwardModal(msg)}
                    className="flex items-center gap-4 px-4 py-[14px] rounded-2xl text-[15px] font-medium text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-white/5 active:bg-gray-100 dark:active:bg-white/10 transition-colors text-left"
                  >
                    <div className="w-9 h-9 rounded-full bg-gray-100 dark:bg-[#2A2A2A] flex items-center justify-center flex-shrink-0">
                      <svg className="w-[18px] h-[18px] text-gray-600 dark:text-gray-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 14 20 9 15 4"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/></svg>
                    </div>
                    <span>{t('chatDetails.transferer')}</span>
                  </button>
                )}

                <div className="h-px bg-gray-100 dark:bg-white/8 mx-4 my-1" />

                <button
                  onClick={() => handleDeleteLocal(msg.id)}
                  className="flex items-center gap-4 px-4 py-[14px] rounded-2xl text-[15px] font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 active:bg-red-100 dark:active:bg-red-500/20 transition-colors text-left"
                >
                  <div className="w-9 h-9 rounded-full bg-red-50 dark:bg-red-500/10 flex items-center justify-center flex-shrink-0">
                    <Trash2 className="w-[18px] h-[18px] text-red-500" />
                  </div>
                  <span>{t('chatDetails.supprimerPourMoi')}</span>
                </button>

                {isMe && !msg.isDeleted && (
                  <button
                    onClick={() => handleDeleteGlobal(msg.id)}
                    className="flex items-center gap-4 px-4 py-[14px] rounded-2xl text-[15px] font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 active:bg-red-100 dark:active:bg-red-500/20 transition-colors text-left"
                  >
                    <div className="w-9 h-9 rounded-full bg-red-50 dark:bg-red-500/10 flex items-center justify-center flex-shrink-0">
                      <Trash2 className="w-[18px] h-[18px] text-red-500" />
                    </div>
                    <span>{t('chatDetails.supprimerPourTous')}</span>
                  </button>
                )}
              </div>
            </div>
          )
        })()}
      </BottomSheet>

      {/* Image Preview + Caption Modal */}
      {pendingFile && (
        <div className="fixed inset-0 z-[200] bg-black/95 flex flex-col animate-in fade-in duration-200">
          {/* Header */}
          <div className="flex items-center justify-between px-4 pt-safe-4 pt-4 pb-3">
            <button
              onClick={closePendingFile}
              aria-label={t('chatDetails.closeVideo')}
              className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center active:scale-95 transition-transform"
            >
              <X className="w-5 h-5 text-white" />
            </button>
            <span className="text-white font-semibold text-[15px]">
              <span>{pendingFile.kind === 'VIDEO' ? t('chatDetails.upload.sendVideo') : t('chatDetails.envoyerUneImage')}</span>
            </span>
            <div className="w-10" />
          </div>

          {/* Preview */}
          <div className="flex-1 flex items-center justify-center px-4 overflow-hidden">
            {pendingFile.kind === 'VIDEO' ? (
              <PendingVideoPreview src={pendingFile.localUrl} />
            ) : (
              <img
                src={pendingFile.localUrl}
                alt={t('chatDetails.apercu')}
                className="max-w-full max-h-full rounded-2xl object-contain shadow-xl"
              />
            )}
          </div>

          {/* Caption input + send */}
          <div className="px-4 pb-safe-4 pb-4 pt-3 flex items-end gap-3">
            <div className={`flex-1 flex items-center gap-2 min-h-[48px] bg-white/10 backdrop-blur-md rounded-3xl px-4 border border-white/20 focus-within:border-[#FF7A00]/60 ${pendingFile.kind === 'VIDEO' ? 'invisible' : ''}`}>
              <textarea
                rows={1}
                autoFocus
                placeholder={t('chatDetails.ajouterUneLegende')}
                id="caption-input"
                className="flex-1 bg-transparent py-3 text-[16px] text-white placeholder:text-white/50 focus:outline-none resize-none no-scrollbar"
                style={{ maxHeight: '96px' }}
                onChange={(e) => {
                  e.target.style.height = 'auto';
                  e.target.style.height = Math.min(e.target.scrollHeight, 96) + 'px';
                }}
              />
            </div>
            <button
              onClick={() => {
                const el = document.getElementById('caption-input') as HTMLTextAreaElement | null;
                handleSendPendingFile(el?.value || undefined);
              }}
              className="w-12 h-12 rounded-full bg-[#FF7A00] flex items-center justify-center shadow-lg active:scale-95 transition-transform flex-shrink-0"
            >
              <Send className="w-5 h-5 text-white ml-0.5" />
            </button>
          </div>
        </div>
      )}

      {/* Attachment Options Sheet */}
      <BottomSheet open={showAttachSheet} onClose={() => setShowAttachSheet(false)}>
        <div className="p-4 space-y-3 pb-8">
          <div className="w-10 h-1 rounded-full bg-gray-300 dark:bg-[#444] mx-auto mb-2" />
          <h4 className="text-sm font-bold text-gray-900 dark:text-white px-2"><span>{t('chatDetails.partagerDansLaDiscussion')}</span></h4>
          <div className="grid grid-cols-2 gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setShowAttachSheet(false)
                fileInputRef.current?.click()
              }}
              className="flex flex-col items-center justify-center gap-2.5 p-4 rounded-2xl bg-gray-50 dark:bg-[#2A2A2A] border border-gray-100 dark:border-gray-800 hover:bg-gray-100 dark:hover:bg-[#333] transition-all active:scale-95 text-gray-800 dark:text-gray-200"
            >
              <div className="w-12 h-12 rounded-full bg-blue-500/15 text-blue-500 flex items-center justify-center text-xl">
                🖼️
              </div>
              <span className="text-xs font-bold"><span>{t('chatDetails.photoVideo')}</span></span>
            </button>

            <button
              type="button"
              onClick={() => {
                setShowAttachSheet(false)
                setShowCreatePoll(true)
              }}
              className="flex flex-col items-center justify-center gap-2.5 p-4 rounded-2xl bg-gray-50 dark:bg-[#2A2A2A] border border-gray-100 dark:border-gray-800 hover:bg-gray-100 dark:hover:bg-[#333] transition-all active:scale-95 text-gray-800 dark:text-gray-200"
            >
              <div className="w-12 h-12 rounded-full bg-[#FF7A00]/15 text-[#FF7A00] flex items-center justify-center text-xl">
                📊
              </div>
              <span className="text-xs font-bold"><span>{t('chatDetails.sondage')}</span></span>
            </button>
          </div>
        </div>
      </BottomSheet>

      {/* Create Poll Modal */}
      {showCreatePoll && id && (
        <CreatePollModal
          conversationId={id}
          isOpen={showCreatePoll}
          onClose={() => setShowCreatePoll(false)}
          onCreated={(newMsg) => {
            qc.setQueryData<any[]>(['chat', 'messages', id], (old = []) => [newMsg, ...old])
            qc.invalidateQueries({ queryKey: ['chat', 'conversations'] })
          }}
        />
      )}
    </div>
  )
}
