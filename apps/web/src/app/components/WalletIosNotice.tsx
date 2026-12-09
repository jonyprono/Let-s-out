import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { TopBar } from '@/components/ui/TopBar'
import { WebOnlyRevenueNotice } from '@/components/shared/WebOnlyRevenueNotice'

/** Rubrique « Portefeuille » sur iOS : aucune opération financière, seulement l'information. */
export function WalletIosNotice() {
  const navigate = useNavigate()
  const { t } = useTranslation()
  const goBack = () => (window.history.state && window.history.state.idx > 0 ? navigate(-1) : navigate('/settings'))
  return (
    <div className="w-full h-full flex flex-col bg-[var(--color-background-primary)]">
      <TopBar title={t('webOnlyRevenue.pageTitle')} onBack={goBack} containerClassName="pt-safe-4 pt-4" />
      <div className="p-4">
        <WebOnlyRevenueNotice />
      </div>
    </div>
  )
}
