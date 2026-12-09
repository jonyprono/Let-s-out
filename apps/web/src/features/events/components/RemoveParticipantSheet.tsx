import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { BottomSheet } from '@/components/ui/bottom-sheet'

/** Longueur minimale du motif d'un retrait payant (même règle que l'API) */
export const PAID_REMOVAL_REASON_MIN = 10

/**
 * Retrait d'un Outster par l'organisateur / un co-organisateur.
 * Participation gratuite : retrait direct, motif facultatif.
 * Participation payée : motif obligatoire, et une demande de remboursement est ouverte (traitée par l'admin).
 */
export function RemoveParticipantSheet({ target, isPending, onClose, onConfirm }: {
  target: { userId: string; name: string; paid: boolean; amount: number } | null
  isPending: boolean
  onClose: () => void
  onConfirm: (reason: string) => void
}) {
  const { t, i18n } = useTranslation()
  const [reason, setReason] = useState('')

  useEffect(() => { setReason('') }, [target?.userId])

  const trimmed = reason.trim()
  const canSubmit = !!target && (!target.paid || trimmed.length >= PAID_REMOVAL_REASON_MIN)

  return (
    <BottomSheet open={!!target} onClose={() => { if (!isPending) onClose() }} title={t('manageEvent.remove.title', { name: target?.name ?? '' })}>
      {target && (
        <div className="flex flex-col gap-4 pb-4">
          {target.paid ? (
            <div className="flex gap-2 rounded-xl bg-amber-50 dark:bg-amber-500/10 p-3">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <p className="text-[13px] text-amber-800 dark:text-amber-200">
                {t('manageEvent.remove.paidWarning', { amount: target.amount.toLocaleString(i18n.language || 'fr') })}
              </p>
            </div>
          ) : (
            <p className="text-[14px] text-gray-600 dark:text-gray-300">{t('manageEvent.remove.freeText')}</p>
          )}
          <label className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-gray-700 dark:text-gray-200">
              {t(target.paid ? 'manageEvent.remove.reasonRequired' : 'manageEvent.remove.reasonOptional')}
            </span>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value.slice(0, 500))}
              rows={3}
              placeholder={t('manageEvent.remove.reasonPlaceholder')}
              className="w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A1A1A] px-3 py-2 text-[14px] text-gray-900 dark:text-white outline-none focus:border-[#FF7A00] resize-none"
            />
            {target.paid && trimmed.length < PAID_REMOVAL_REASON_MIN && (
              <span className="text-[11px] text-gray-400">{t('manageEvent.remove.reasonMin', { count: PAID_REMOVAL_REASON_MIN })}</span>
            )}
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
              onClick={() => onConfirm(trimmed)}
              disabled={!canSubmit || isPending}
              className="flex-1 h-12 rounded-full bg-red-600 text-white text-[14px] font-semibold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50"
            >
              {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              {t('manageEvent.remove.confirm')}
            </button>
          </div>
        </div>
      )}
    </BottomSheet>
  )
}
