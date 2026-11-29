import { useEffect, useCallback } from 'react'
import { Outlet, NavLink, useNavigate } from 'react-router'
import { LayoutDashboard, ShieldCheck, LogOut, Shield, MessageSquare, Bot, ArrowLeft, FileText, Wallet, ToggleRight, Settings, Users, Calendar, HeartHandshake, BadgeCheck } from 'lucide-react'
import { Medal01Icon } from 'hugeicons-react'
import { useTranslation } from 'react-i18next'
import { useAuthStore } from '@/stores/auth.store'
import { updateAdminActivity } from '@/app/components/admin/AdminRoute'
import { usePendingCounts, type PendingCounts } from '@/features/admin/usePendingCounts'

// countKey : badge rouge = nombre de dossiers en attente pour cette rubrique
const navItems: { to: string; end: boolean; label: string; labelKey?: string; icon: React.ComponentType<{ className?: string }>; countKey?: keyof PendingCounts }[] = [
  { to: '/admin', end: true, label: 'Dashboard', icon: LayoutDashboard, countKey: 'reports' },
  { to: '/admin/users', end: false, label: 'Utilisateurs', icon: Users },
  { to: '/admin/events', end: false, label: 'Événements', icon: Calendar },
  { to: '/admin/badges', end: false, label: 'Badges & Récompenses', icon: Medal01Icon },
  { to: '/admin/kyc', end: false, label: 'Vérifications KYC', icon: ShieldCheck, countKey: 'kyc' },
  { to: '/admin/charities', end: false, label: 'ONG partenaires', labelKey: 'adminVerif.charities.nav', icon: HeartHandshake, countKey: 'charities' },
  { to: '/admin/page-verifications', end: false, label: 'Certification des pages', labelKey: 'adminVerif.pages.nav', icon: BadgeCheck, countKey: 'pageVerifications' },
  { to: '/admin/admins', end: false, label: 'Administrateurs', icon: Shield },
  { to: '/admin/support', end: false, label: 'Chats Support', icon: MessageSquare },
  { to: '/admin/bots', end: false, label: 'Agents IA', icon: Bot },
  { to: '/admin/audit', end: false, label: 'Audit FinTech', icon: FileText },
  { to: '/admin/payouts', end: false, label: 'Déblocages', icon: Wallet, countKey: 'payouts' },
  { to: '/admin/feature-flags', end: false, label: 'Feature Flags', icon: ToggleRight },
  { to: '/admin/settings', end: false, label: 'Paramètres Système', icon: Settings },
]

export function AdminLayout() {
  const { t } = useTranslation()
  const { data: pendingCounts } = usePendingCounts()
  const badge = (key?: keyof PendingCounts) => {
    const n = key && pendingCounts ? pendingCounts[key] : 0
    return n > 0 ? (
      <span className="ml-auto min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-bold flex items-center justify-center tabular-nums">
        {n > 99 ? '99+' : n}
      </span>
    ) : null
  }
  const navigate = useNavigate()
  const user = useAuthStore(s => s.user)
  const logout = useAuthStore(s => s.logout)

  const handleLogout = () => {
    logout()
    navigate('/admin/login', { replace: true })
  }

  // Reset inactivity timer on any user interaction within the admin area
  const handleActivity = useCallback(() => {
    updateAdminActivity()
  }, [])

  useEffect(() => {
    const events = ['mousedown', 'keydown', 'scroll', 'touchstart', 'click']
    events.forEach(evt => window.addEventListener(evt, handleActivity, { passive: true }))
    // Mark active immediately on mount
    updateAdminActivity()
    return () => {
      events.forEach(evt => window.removeEventListener(evt, handleActivity))
    }
  }, [handleActivity])

  return (
    <div className="h-screen w-screen bg-[#0a0a0b] text-[#f5f5f5] flex overflow-hidden">
      {/* ── Sidebar desktop ──────────────────────────────────────────────── */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-white/10 bg-[#111113] h-full">
        {/* Brand */}
        <div className="px-6 py-5 border-b border-white/10 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-action-primary/15 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-action-primary" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-widest text-action-primary">Let&apos;s Out</p>
            <p className="text-sm font-bold leading-tight truncate text-white">Administration</p>
          </div>
        </div>

        {/* Admin info */}
        <div className="px-4 py-3 mx-3 mt-4 rounded-xl bg-[#1A1A1A]/[0.04] border border-white/[0.08]">
          <p className="text-[11px] text-white/40 uppercase tracking-wide font-semibold">Connecté en tant que</p>
          <p className="text-sm font-semibold mt-0.5 truncate text-white">{user?.profile?.displayName || 'Admin'}</p>
          <p className="text-[11px] text-white/40 truncate">{user?.email || ''}</p>
        </div>

        {/* Nav */}
        <nav className="flex-1 p-3 space-y-1 mt-2 overflow-y-auto">
          {navItems.map(item => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-medium transition-all ${
                  isActive
                    ? 'bg-action-primary/15 text-action-primary'
                    : 'text-white/50 hover:bg-white/[0.06] hover:text-white'
                }`
              }
            >
              <item.icon className="w-4 h-4 shrink-0" />
              <span>{item.labelKey ? t(item.labelKey) : item.label}</span>
              {badge(item.countKey)}
            </NavLink>
          ))}
        </nav>

        {/* Footer actions */}
        <div className="p-3 border-t border-white/10 space-y-1">
          <button
            type="button"
            onClick={() => navigate('/home')}
            className="w-full flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm text-white/50 hover:bg-white/[0.06] hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Retour à l&apos;app
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm text-red-500/80 hover:bg-red-500/10 hover:text-red-500 transition-colors"
          >
            <LogOut className="w-4 h-4" />
            Déconnexion
          </button>
        </div>
      </aside>

      {/* ── Main content ─────────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">

        {/* Mobile header */}
        <header className="lg:hidden shrink-0 z-30 flex items-center justify-between px-4 py-3 border-b border-white/10 bg-[#111113]/90 backdrop-blur-md">
          <button type="button" onClick={() => navigate('/home')} className="text-white/60 hover:text-white transition-colors p-1">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <span className="font-bold text-sm text-white">Administration</span>
          <div className="w-7"></div> {/* Placeholder for balance */}
        </header>

        {/* Mobile nav pills */}
        <nav className="lg:hidden shrink-0 flex gap-2 px-4 py-2.5 border-b border-white/10 overflow-x-auto bg-[#111113]/60 backdrop-blur-sm" style={{ scrollbarWidth: 'none' }}>
          {navItems.map(item => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `shrink-0 flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold transition-all ${
                  isActive
                    ? 'bg-action-primary text-black'
                    : 'bg-white/5 text-white/60 hover:bg-white/10 hover:text-white'
                }`
              }
            >
              <item.icon className="w-3.5 h-3.5" />
              <span>{item.labelKey ? t(item.labelKey) : item.label}</span>
              {badge(item.countKey)}
            </NavLink>
          ))}
        </nav>

        {/* Page content */}
        <main className="flex-1 overflow-y-auto min-h-0 bg-[#0a0a0b]">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
