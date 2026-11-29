import { useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Ban, BellOff, Bell, Loader2, Search, Flag, Eraser } from 'lucide-react'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { useConfirm } from '@/components/shared/ConfirmContext'
import { ReportModal } from '@/components/shared/ReportModal'
import { chatApi, type Message } from '@/features/chat/api'
import { usersApi } from '@/features/users/api'

/** « Toujours » : même durée que la sourdine depuis la fiche profil. */
const MUTE_FOREVER_MS = 100 * 365 * 24 * 60 * 60 * 1000

interface ChatOptionsSheetProps {
  open: boolean
  onClose: () => void
  conversationId: string
  otherUserId: string
  otherUserName: string
  isMuted: boolean
  blockStatus: 'none' | 'i_blocked' | 'they_blocked'
  /** Ouvre la recherche dans la discussion */
  onSearch: () => void
}

function OptionRow({ icon, label, description, onClick, disabled, danger }: {
  icon: ReactNode
  label: string
  description?: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="w-full flex items-center gap-4 py-3.5 text-left disabled:opacity-60 active:opacity-70"
    >
      <span className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${danger ? 'bg-red-50 dark:bg-red-500/10 text-red-500' : 'bg-[var(--color-background-secondary)] text-[var(--color-text-primary)]'}`}>
        {icon}
      </span>
      <span className="flex-1 min-w-0">
        <span className={`block text-[15px] font-semibold ${danger ? 'text-red-500' : 'text-[var(--color-text-primary)]'}`}><span>{label}</span></span>
        {description && <span className="block text-[12px] text-[var(--color-text-secondary)]"><span>{description}</span></span>}
      </span>
    </button>
  )
}

/**
 * Menu « ⋮ » d'une discussion privée : rechercher, sourdine, signaler, bloquer, effacer la discussion.
 * (Le profil s'ouvre en touchant le nom ou la photo dans l'en-tête.)
 */
export function ChatOptionsSheet({ open, onClose, conversationId, otherUserId, otherUserName, isMuted, blockStatus, onSearch }: ChatOptionsSheetProps) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [reportOpen, setReportOpen] = useState(false)

  const refreshConversation = () => {
    qc.invalidateQueries({ queryKey: ['chat', 'conversation', conversationId] })
    qc.invalidateQueries({ queryKey: ['chat', 'conversations'] })
    qc.invalidateQueries({ queryKey: ['user-profile'] })
  }

  const muteMut = useMutation({
    mutationFn: () => chatApi.muteConversation(conversationId, isMuted ? null : new Date(Date.now() + MUTE_FOREVER_MS).toISOString()),
    onSuccess: () => {
      refreshConversation()
      toast.success(isMuted ? t('chatOptions.unmuted') : t('chatOptions.muted'))
      onClose()
    },
    onError: () => toast.error(t('chatOptions.error')),
  })

  const blockMut = useMutation({
    mutationFn: () => (blockStatus === 'i_blocked' ? usersApi.unblockUser(otherUserId) : usersApi.blockUser(otherUserId)),
    onSuccess: () => {
      refreshConversation()
      toast.success(blockStatus === 'i_blocked' ? t('userProfileSheet.utilisateurDebloque') : t('userProfileSheet.utilisateurBloque'))
      onClose()
    },
    onError: () => toast.error(t('chatOptions.error')),
  })

  const reportMut = useMutation({
    // Contexte pour la modération : la discussion d'où vient le signalement
    mutationFn: (reason: string) => usersApi.reportUser(otherUserId, reason, `Signalé depuis la discussion ${conversationId}`),
    onSuccess: () => {
      toast.success(t('userProfileSheet.utilisateurSignale'))
      setReportOpen(false)
      onClose()
    },
    onError: () => toast.error(t('userProfileSheet.erreurLorsDuSignalement')),
  })

  const clearMut = useMutation({
    mutationFn: () => chatApi.clearConversation(conversationId),
    onSuccess: () => {
      // Historique vidé tout de suite à l'écran ; la liste des discussions perd l'aperçu
      qc.setQueryData<Message[]>(['chat', 'messages', conversationId], [])
      qc.invalidateQueries({ queryKey: ['chat', 'conversations'] })
      try { localStorage.removeItem(`deleted-messages-${conversationId}`) } catch { /* stockage indisponible */ }
      toast.success(t('chatOptions.cleared'))
      onClose()
    },
    onError: () => toast.error(t('chatOptions.error')),
  })

  const handleBlock = async () => {
    if (blockStatus !== 'i_blocked') {
      const ok = await confirm({
        title: t('chatOptions.confirmBlockTitle', { name: otherUserName }),
        description: t('chatOptions.confirmBlockDesc'),
        confirmText: t('chatOptions.confirmBlockCta'),
        cancelText: t('chatOptions.cancel'),
        variant: 'danger',
      })
      if (!ok) return
    }
    blockMut.mutate()
  }

  const handleClear = async () => {
    const ok = await confirm({
      title: t('chatOptions.confirmClearTitle'),
      description: t('chatOptions.confirmClearDesc', { name: otherUserName }),
      confirmText: t('chatOptions.confirmClearCta'),
      cancelText: t('chatOptions.cancel'),
      variant: 'danger',
    })
    if (ok) clearMut.mutate()
  }

  const busy = muteMut.isPending || blockMut.isPending || clearMut.isPending
  const spinner = <Loader2 className="w-5 h-5 animate-spin" />

  return (
    <>
      <BottomSheet open={open && !reportOpen} onClose={onClose} title={otherUserName}>
        <div className="flex flex-col">
          <OptionRow
            icon={<Search className="w-5 h-5" strokeWidth={1.75} />}
            label={t('chatOptions.search')}
            onClick={() => { onClose(); onSearch() }}
            disabled={busy}
          />
          <OptionRow
            icon={muteMut.isPending ? spinner : isMuted ? <Bell className="w-5 h-5" strokeWidth={1.75} /> : <BellOff className="w-5 h-5" strokeWidth={1.75} />}
            label={isMuted ? t('chatOptions.unmute') : t('chatOptions.mute')}
            description={isMuted ? t('chatOptions.unmuteDesc') : t('chatOptions.muteDesc')}
            onClick={() => muteMut.mutate()}
            disabled={busy}
          />
          <OptionRow
            icon={<Flag className="w-5 h-5" strokeWidth={1.75} />}
            label={t('chatOptions.report', { name: otherUserName })}
            description={t('chatOptions.reportDesc')}
            onClick={() => setReportOpen(true)}
            disabled={busy}
            danger
          />
          <OptionRow
            icon={blockMut.isPending ? spinner : <Ban className="w-5 h-5" strokeWidth={1.75} />}
            label={blockStatus === 'i_blocked' ? t('chatOptions.unblock', { name: otherUserName }) : t('chatOptions.block', { name: otherUserName })}
            description={blockStatus === 'i_blocked' ? t('chatOptions.unblockDesc') : t('chatOptions.blockDesc')}
            onClick={handleBlock}
            disabled={busy}
            danger={blockStatus !== 'i_blocked'}
          />
          <OptionRow
            icon={clearMut.isPending ? spinner : <Eraser className="w-5 h-5" strokeWidth={1.75} />}
            label={t('chatOptions.clear')}
            description={t('chatOptions.clearDesc')}
            onClick={handleClear}
            disabled={busy}
            danger
          />
        </div>
      </BottomSheet>

      <ReportModal
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        onConfirm={(reason) => reportMut.mutate(reason)}
        isPending={reportMut.isPending}
      />
    </>
  )
}
