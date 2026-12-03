import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { badgeDescription } from '@/lib/badge-text'
import { intlLocale } from '@/lib/locale'

export type ProfileBadge = {
  id: string
  name: string
  description?: string | null
  icon?: string | null
  conditionsLogic?: unknown
}

/**
 * Détail d'un badge affiché sur le profil d'un autre membre : icône, nom, description et date
 * d'obtention. Fermeture : bouton, clic sur le voile ou retour arrière (BottomSheet).
 */
export function BadgeDetailSheet({
  badge,
  earnedAt,
  onClose,
}: {
  badge: ProfileBadge | null
  earnedAt?: string | null
  onClose: () => void
}) {
  const { t } = useTranslation()
  const earnedDate = earnedAt ? new Date(earnedAt) : null
  const description = badgeDescription(badge)

  return (
    <BottomSheet open={!!badge} onClose={onClose} overlayClassName="z-[200]">
      {badge && (
        <div className="relative flex flex-col items-center text-center pt-2">
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="absolute -top-2 right-0 w-8 h-8 flex items-center justify-center rounded-full bg-gray-100 dark:bg-white/10 text-gray-500 dark:text-gray-300 active:scale-95 transition-transform"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="w-20 h-20 rounded-2xl bg-[#FFF8F3] dark:bg-[#FF7A00]/10 border border-orange-100 dark:border-[#FF7A00]/20 flex items-center justify-center text-4xl mb-4">
            {badge.icon || '🏅'}
          </div>

          <h2 className="text-[20px] font-bold text-[var(--color-text-primary)] leading-tight mb-2">{badge.name}</h2>

          {description && (
            <p className="text-[14px] text-gray-500 dark:text-gray-400 leading-relaxed mb-5 px-2">{description}</p>
          )}

          {earnedDate && !Number.isNaN(earnedDate.getTime()) && (
            <div className="flex items-center gap-2 bg-[#FFF8F3] dark:bg-[#FF7A00]/10 border border-orange-100 dark:border-[#FF7A00]/20 rounded-xl px-4 py-2 mb-2">
              <span className="text-[13px] font-semibold text-[#FF7A00]">
                {t('badgesPage.obtenuLe', {
                  date: earnedDate.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'long', year: 'numeric' }),
                })}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            className="mt-4 w-full h-12 rounded-full bg-[#FF7A00] text-white font-bold text-[15px] active:scale-95 transition-transform"
          >
            {t('common.close')}
          </button>
        </div>
      )}
    </BottomSheet>
  )
}
