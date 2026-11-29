import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Share2, Link as LinkIcon, BellOff, Bell, AlertTriangle, Ban, Loader2 } from 'lucide-react'
import { ReportModal } from '@/components/shared/ReportModal'
import { useConfirm } from '@/components/shared/ConfirmContext'
import { chatApi } from '@/features/chat/api'
import { usersApi } from '@/features/users/api'
import { shareContent, shareUrl, copyLink } from '@/lib/share-links'

/** Sourdine « toujours » : même durée que dans la discussion et l'ancienne fiche profil. */
const MUTE_FOREVER_MS = 100 * 365 * 24 * 60 * 60 * 1000
/** Glissement vers le bas au-delà duquel la feuille se ferme. */
const DRAG_CLOSE_PX = 90

interface UserOptionsSheetProps {
  open: boolean
  onClose: () => void
  userId: string
  username: string
  displayName: string
  isMuted: boolean
  isBlocked: boolean
  /** Après blocage / déblocage réussi (rafraîchissement, redirection…) */
  onBlockChange: (nowBlocked: boolean) => void
}

function OptionRow({ icon, iconBg, label, labelClass, description, onClick, disabled }: {
  icon: ReactNode
  iconBg: string
  label: string
  labelClass?: string
  description?: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex items-center gap-4 w-full px-3 py-3.5 rounded-2xl hover:bg-gray-50 dark:hover:bg-white/5 active:bg-gray-100 dark:active:bg-white/10 transition-colors text-left disabled:opacity-60"
    >
      <span className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${iconBg}`}>{icon}</span>
      <span className="flex-1 min-w-0">
        <span className={`block text-[15px] font-semibold ${labelClass ?? 'text-gray-900 dark:text-white'}`}><span>{label}</span></span>
        {description && <span className="block text-[12px] text-gray-400"><span>{description}</span></span>}
      </span>
    </button>
  )
}

/**
 * Menu « ⋮ » du profil d'un autre utilisateur : partager, copier le lien, sourdine, signaler, bloquer.
 * Rendu dans document.body (au-dessus de la barre de navigation), fermeture au toucher du fond,
 * en glissant vers le bas, avec Échap ou le bouton retour du téléphone.
 */
export function UserOptionsSheet({ open, onClose, userId, username, displayName, isMuted, isBlocked, onBlockChange }: UserOptionsSheetProps) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [reportOpen, setReportOpen] = useState(false)
  const [dragY, setDragY] = useState(0)
  const dragStart = useRef<number | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // Échap + bouton retour du téléphone (comme BottomSheet)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', onKey)
    window.history.pushState({ bottomSheet: true }, '')
    const onPop = () => onCloseRef.current()
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('popstate', onPop)
      if (window.history.state?.bottomSheet) window.history.back()
    }
  }, [open])

  useEffect(() => { if (!open) setDragY(0) }, [open])

  const muteMut = useMutation({
    mutationFn: async () => {
      const dm = await chatApi.createDM(userId)
      await chatApi.muteConversation(dm.id, isMuted ? null : new Date(Date.now() + MUTE_FOREVER_MS).toISOString())
      return !isMuted
    },
    onSuccess: (nowMuted) => {
      qc.invalidateQueries({ queryKey: ['chat', 'conversations'] })
      toast.success(nowMuted ? t('userOptions.muted') : t('profileV2.notificationsReactivees'))
      onClose()
    },
    onError: () => toast.error(t('userOptions.error')),
  })

  const blockMut = useMutation({
    mutationFn: () => (isBlocked ? usersApi.unblockUser(userId) : usersApi.blockUser(userId)),
    onSuccess: () => {
      toast.success(isBlocked ? t('profileV2.utilisateurDebloque') : t('profileV2.utilisateurBloque2'))
      qc.invalidateQueries({ queryKey: ['chat', 'conversations'] })
      onBlockChange(!isBlocked)
    },
    onError: () => toast.error(t('profileV2.erreurLorsDeL')),
  })

  const reportMut = useMutation({
    mutationFn: (reason: string) => usersApi.reportUser(userId, reason, 'Signalé depuis le profil'),
    onSuccess: () => {
      toast.success(t('profileV2.utilisateurSignale'))
      setReportOpen(false)
    },
    onError: () => toast.error(t('profileV2.erreurLorsDuSignalement')),
  })

  const handleShare = () => {
    onClose()
    void shareContent({ kind: 'profile', id: username }, { title: displayName, text: t('userOptions.shareText', { name: displayName }) })
  }

  const handleCopy = () => {
    onClose()
    void copyLink(shareUrl({ kind: 'profile', id: username }), t('userOptions.linkCopied'))
  }

  const handleReport = () => {
    onClose()
    setReportOpen(true)
  }

  const handleBlock = async () => {
    onClose()
    const ok = await confirm({
      title: isBlocked ? t('userOptions.confirmUnblockTitle', { name: displayName }) : t('userOptions.confirmBlockTitle', { name: displayName }),
      description: isBlocked ? t('profileV2.lUtilisateurPourraDeNouveau') : t('profileV2.lUtilisateurNePourraPlus'),
      confirmText: isBlocked ? t('profileV2.debloquer') : t('userOptions.blockCta'),
      cancelText: t('profileV2.annuler'),
      variant: isBlocked ? 'primary' : 'danger',
    })
    if (ok) blockMut.mutate()
  }

  if (typeof document === 'undefined') return null

  return createPortal(
    <>
      {open && (
        <div className="fixed inset-0 z-[200] flex items-end justify-center" role="dialog" aria-modal="true" aria-label={displayName}>
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200"
            style={{ opacity: Math.max(0.3, 1 - dragY / 300) }}
            onClick={onClose}
          />
          <div
            className="relative w-full max-w-lg bg-white dark:bg-[#1A1A1A] rounded-t-3xl shadow-2xl flex flex-col max-h-[90vh] animate-in slide-in-from-bottom duration-300"
            style={{
              transform: dragY ? `translateY(${dragY}px)` : undefined,
              transition: dragY ? 'none' : 'transform 0.2s ease-out',
              paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 1.5rem)',
            }}
            onTouchStart={(e) => { dragStart.current = e.touches[0].clientY }}
            onTouchMove={(e) => {
              if (dragStart.current !== null) setDragY(Math.max(0, e.touches[0].clientY - dragStart.current))
            }}
            onTouchEnd={() => {
              if (dragY > DRAG_CLOSE_PX) onClose()
              dragStart.current = null
              setDragY(0)
            }}
          >
            <div className="flex justify-center pt-3 pb-1">
              <div className="w-10 h-1 rounded-full bg-gray-300 dark:bg-gray-600" />
            </div>
            <div className="px-5 pt-2 pb-3 border-b border-gray-100 dark:border-white/10">
              <p className="text-[16px] font-bold text-gray-900 dark:text-white text-center truncate"><span>{displayName}</span></p>
            </div>
            <div className="px-4 pt-2 flex flex-col overflow-y-auto hide-scrollbar">
              <OptionRow
                icon={<Share2 className="w-5 h-5 text-gray-600 dark:text-gray-300" strokeWidth={1.5} />}
                iconBg="bg-gray-100 dark:bg-white/10"
                label={t('userOptions.share')}
                onClick={handleShare}
              />
              <OptionRow
                icon={<LinkIcon className="w-5 h-5 text-gray-600 dark:text-gray-300" strokeWidth={1.5} />}
                iconBg="bg-gray-100 dark:bg-white/10"
                label={t('userOptions.copyLink')}
                onClick={handleCopy}
              />
              <OptionRow
                icon={muteMut.isPending
                  ? <Loader2 className="w-5 h-5 animate-spin text-gray-500" />
                  : isMuted
                    ? <Bell className="w-5 h-5 text-gray-600 dark:text-gray-300" strokeWidth={1.5} />
                    : <BellOff className="w-5 h-5 text-gray-600 dark:text-gray-300" strokeWidth={1.5} />}
                iconBg="bg-gray-100 dark:bg-white/10"
                label={isMuted ? t('profileV2.reactiverLesNotifications') : t('userOptions.mute')}
                description={isMuted ? t('profileV2.recevoirANouveauSesNotifications') : t('userOptions.muteDesc')}
                onClick={() => muteMut.mutate()}
                disabled={muteMut.isPending}
              />
              <OptionRow
                icon={<AlertTriangle className="w-5 h-5 text-amber-500" strokeWidth={1.5} />}
                iconBg="bg-amber-50 dark:bg-amber-500/10"
                label={t('userOptions.report')}
                labelClass="text-amber-600 dark:text-amber-400"
                description={t('userOptions.reportDesc')}
                onClick={handleReport}
              />
              <OptionRow
                icon={blockMut.isPending ? <Loader2 className="w-5 h-5 animate-spin text-red-500" /> : <Ban className="w-5 h-5 text-red-500" strokeWidth={1.5} />}
                iconBg="bg-red-50 dark:bg-red-500/10"
                label={isBlocked ? t('profileV2.debloquerCetUtilisateur') : t('profileV2.bloquerCetUtilisateur')}
                labelClass="text-red-500"
                description={isBlocked ? t('profileV2.retablirLeContact') : t('profileV2.empecherTouteInteraction')}
                onClick={handleBlock}
                disabled={blockMut.isPending}
              />
            </div>
          </div>
        </div>
      )}
      <ReportModal
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        onConfirm={(reason) => reportMut.mutate(reason)}
        isPending={reportMut.isPending}
        type="USER"
      />
    </>,
    document.body,
  )
}
