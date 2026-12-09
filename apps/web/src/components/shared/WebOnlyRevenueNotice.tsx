import { Globe } from 'lucide-react'
import { useTranslation } from 'react-i18next'

/**
 * iOS : information sur le retrait des revenus, qui s'effectue depuis l'espace web.
 * Texte simple, volontairement sans lien (aucun lien de paiement externe dans l'app iOS).
 */
export function WebOnlyRevenueNotice({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  return (
    <div className={`flex gap-3 rounded-2xl bg-[#FFF3E8] dark:bg-[#2A1A0A] p-4 ${className}`}>
      <Globe className="w-5 h-5 text-[#FF7A00] shrink-0 mt-0.5" aria-hidden="true" />
      <div className="flex flex-col gap-1">
        <span className="text-[14px] font-semibold text-gray-900 dark:text-white">{t('webOnlyRevenue.title')}</span>
        <span className="text-[13px] text-gray-600 dark:text-gray-300">{t('webOnlyRevenue.text')}</span>
      </div>
    </div>
  )
}
