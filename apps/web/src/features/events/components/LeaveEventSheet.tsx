import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import { BottomSheet } from '@/components/ui/bottom-sheet'

/**
 * « Quitter l'événement » : raison facultative.
 * Participation payée : pas de départ direct — une demande de remboursement est envoyée à
 * l'organisateur (la place est conservée tant qu'elle n'est pas traitée).
 */
export function LeaveEventSheet({ open, paid, isPending, onClose, onConfirm }: {
  open: boolean
  paid: boolean
  isPending: boolean
  onClose: () => void
  onConfirm: (args: { reason?: string; requestRefund: boolean }) => void
}) {
  const { t } = useTranslation()
  const [reason, setReason] = useState('')

  useEffect(() => { if (open) setReason('') }, [open])

  const submit = () => onConfirm({ reason: reason.trim() || undefined, requestRefund: paid })

  return (
    <BottomSheet open={open} onClose={() => { if (!isPending) onClose() }} title={t(paid ? 'manageEvent.leave.refundTitle' : 'manageEvent.leave.confirmTitle')}>
      <div className="flex flex-col gap-4 pb-4">
        <p className="text-[14px] text-gray-600 dark:text-gray-300">
          {t(paid ? 'manageEvent.leave.refundText' : 'manageEvent.leave.confirmText')}
        </p>
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium text-gray-700 dark:text-gray-200">{t('manageEvent.leave.reasonLabel')}</span>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value.slice(0, 300))}
            rows={3}
            placeholder={t('manageEvent.leave.reasonPlaceholder')}
            className="w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A1A1A] px-3 py-2 text-[14px] text-gray-900 dark:text-white outline-none focus:border-[#FF7A00] resize-none"
          />
        </label>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={isPending}
            className="flex-1 h-12 rounded-full border border-gray-200 dark:border-gray-700 text-[14px] font-semibold text-gray-700 dark:text-gray-200 active:scale-[0.98] disabled:opacity-50"
          >
            {t('manageEvent.leave.cancel')}
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={isPending}
            className="flex-1 h-12 rounded-full bg-red-600 text-white text-[14px] font-semibold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-60"
          >
            {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            {t(paid ? 'manageEvent.leave.requestRefund' : 'manageEvent.leave.confirm')}
          </button>
        </div>
      </div>
    </BottomSheet>
  )
}
