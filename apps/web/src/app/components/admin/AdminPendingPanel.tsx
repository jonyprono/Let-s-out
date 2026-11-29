import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { ShieldCheck, HeartHandshake, BadgeCheck, Flag, Wallet, CheckCircle2 } from 'lucide-react'
import { usePendingCounts, type PendingCounts } from '@/features/admin/usePendingCounts'

const ITEMS: { key: keyof PendingCounts; to: string; icon: typeof ShieldCheck; urgent?: boolean }[] = [
  { key: 'reports', to: '/admin', icon: Flag, urgent: true },
  { key: 'payouts', to: '/admin/payouts', icon: Wallet, urgent: true },
  { key: 'kyc', to: '/admin/kyc', icon: ShieldCheck },
  { key: 'charities', to: '/admin/charities', icon: HeartHandshake },
  { key: 'pageVerifications', to: '/admin/page-verifications', icon: BadgeCheck },
]

/** Bloc « À traiter maintenant » en haut du tableau de bord admin. */
export function AdminPendingPanel() {
  const { t } = useTranslation()
  const { data } = usePendingCounts()
  if (!data) return null
  const pending = ITEMS.filter((i) => data[i.key] > 0)

  return (
    <section className="mx-4 lg:mx-8 mt-4 lg:mt-8 rounded-3xl border border-white/10 bg-[#111113] p-5">
      <h2 className="text-lg font-bold text-white mb-3"><span>{t('adminVerif.pending.title')}</span></h2>
      {pending.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-emerald-400">
          <CheckCircle2 className="w-4 h-4" /><span>{t('adminVerif.pending.none')}</span>
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {pending.map(({ key, to, icon: Icon, urgent }) => (
            <Link
              key={key}
              to={to}
              className={`flex items-center gap-3 p-4 rounded-2xl border transition-colors ${urgent ? 'border-red-500/30 bg-red-500/10 hover:border-red-500/60' : 'border-white/10 bg-black/20 hover:border-action-primary/40'}`}
            >
              <Icon className={`w-5 h-5 shrink-0 ${urgent ? 'text-red-400' : 'text-action-primary'}`} />
              <span className="flex-1 min-w-0 text-sm font-semibold text-white truncate"><span>{t(`adminVerif.pending.${key}`)}</span></span>
              <span className="min-w-[28px] h-7 px-2 rounded-full bg-red-500 text-white text-sm font-bold flex items-center justify-center tabular-nums">{data[key]}</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}
