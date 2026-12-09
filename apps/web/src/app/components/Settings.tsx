import { useState, useEffect } from 'react';
import i18n from '@/lib/i18n'

import {
  ChevronLeft, ChevronRight, Globe, Lock, Bell, Shield, HelpCircle,
  LogOut, User, Loader2, Phone, Mail,
  Trash2, AlertTriangle, Wallet as WalletIcon,
  Star, MessageCircle, AlertCircle, Share2, Heart, Award,
  Calendar, Bot, FileText, Info, LayoutDashboard, Radio,
} from 'lucide-react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import { SafeImage } from '@/components/shared/SafeImage';
import { EditProfileModal } from '@/features/users/components/EditProfileModal';
import { PreferencesModal } from '@/features/users/components/PreferencesModal';
import { SecurityModal } from '@/features/users/components/SecurityModal';
import { PrivacyModal } from '@/features/users/components/PrivacyModal';
import { EditPhoneModal } from '@/features/users/components/EditPhoneModal';
import { EditEmailModal } from '@/features/users/components/EditEmailModal';
import { useTranslation, Trans } from 'react-i18next';
import { useLogout, useDeleteAccount } from '@/features/auth/hooks/useAuth';
import { useSettingsStore } from '@/stores/settings.store';
import { toast } from 'sonner';
import { useFeatureFlags, FLAG_KEYS } from '@/features/admin/useFeatureFlags';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { openDebugPanel } from '@/app/components/DebugPanel';
import { IOS_STORE_BUILD, canUseInternalTools, isIosApp } from '@/lib/platform-compliance';
import { PLAY_STORE_URL, APP_STORE_URL, rateTargets, openStoreUrl } from '@/lib/app-store-links';

interface SettingsProps {
  onBack?: () => void;
}

// ─── Circular progress indicator ─────────────────────────────────────────────
function CircularProgress({ value, size = 40 }: { value: number; size?: number }) {
  const r = (size - 6) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (value / 100) * circ;
  return (
    <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#E5E7EB" strokeWidth={3} />
      <circle
        cx={size / 2} cy={size / 2} r={r} fill="none"
        stroke="#FF7A00" strokeWidth={3}
        strokeDasharray={circ}
        strokeDashoffset={offset}
        strokeLinecap="round"
      />
    </svg>
  );
}

// ─── Settings row item ────────────────────────────────────────────────────────
function SettingsRow({
  icon,
  iconBg = 'bg-gray-100',
  iconColor = 'text-gray-500',
  title,
  subtitle,
  onClick,
  rightEl,
  isLast = false,
}: {
  icon: React.ReactNode;
  iconBg?: string;
  iconColor?: string;
  title: string;
  subtitle?: string;
  onClick?: () => void;
  rightEl?: React.ReactNode;
  isLast?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50 dark:active:bg-[#252525] transition-colors text-left${!isLast ? ' border-b border-gray-100 dark:border-[#252525]' : ''}`}
    >
      <div className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 ${iconBg} ${iconColor}`}>
        {icon}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[14px] font-medium text-gray-900 dark:text-white">{title}</p>
        {subtitle && <p className="text-[12px] text-gray-400 dark:text-gray-500 truncate">{subtitle}</p>}
      </div>
      {rightEl !== undefined ? rightEl : <ChevronRight className="w-4 h-4 text-gray-300 flex-shrink-0" />}
    </button>
  );
}

// ─── Section label ────────────────────────────────────────────────────────────
function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[11px] font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-widest mb-2 px-1">
      {children}
    </p>
  );
}

// ─── Compute security score ───────────────────────────────────────────────────
function computeSecurityScore(user: any, kycStatus: string | null, notifEnabled: boolean): number {
  let score = 0;
  if (user?.email) score += 25;
  if (user?.phone) score += 20;
  if (kycStatus === 'verified') score += 35;
  else if (kycStatus === 'pending') score += 10;
  if (notifEnabled) score += 10;
  if (user?.profile?.avatarUrl) score += 10;
  return Math.min(100, score);
}

// ─── Main component ───────────────────────────────────────────────────────────
export function Settings({ onBack }: SettingsProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const profile = user?.profile;

  // Modal states — all preserved
  const [showEditModal, setShowEditModal] = useState(false);
  const [showPreferencesModal, setShowPreferencesModal] = useState(false);
  const [showSecurityModal, setShowSecurityModal] = useState(false);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [showPhoneModal, setShowPhoneModal] = useState(false);
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [kycStatus, setKycStatus] = useState<'pending' | 'verified' | 'rejected' | null>(null);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showRatingModal, setShowRatingModal] = useState(false);
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [versionTapCount, setVersionTapCount] = useState(0);
  const [deleteStep, setDeleteStep] = useState<1 | 2>(1);
  const [deleteReason, setDeleteReason] = useState('');

  const { notifEnabled } = useSettingsStore();
  const { mutate: doLogout, isPending: loggingOut } = useLogout();
  const { mutate: doDeleteAccount, isPending: deletingAccount } = useDeleteAccount();
  const { isEnabled } = useFeatureFlags();

  // Hidden debug panel: 5 taps on "Version de l'app" within 2s opens it.
  // Remote kill-switch: an admin can disable it instantly (no app update needed)
  // by activating the 'debug_panel_disabled' feature flag.
  useEffect(() => {
    if (versionTapCount === 0) return
    if (versionTapCount >= 5) {
      setVersionTapCount(0);
      // Jamais sur iOS (App Store 2.5.19), quel que soit le feature flag
      if (!IOS_STORE_BUILD && canUseInternalTools() && !isEnabled(FLAG_KEYS.DEBUG_PANEL_DISABLED)) {
        openDebugPanel();
      }
      return
    }
    const timer = setTimeout(() => setVersionTapCount(0), 2000)
    return () => clearTimeout(timer)
  }, [versionTapCount, isEnabled]);

  // Fetch KYC status
  useEffect(() => {
    apiClient.get('/users/me/kyc-status')
      .then(r => setKycStatus(r.data.kycStatus ?? null))
      .catch(() => setKycStatus((profile as any)?.kycStatus ?? null));
  }, [profile]);

  // Real profile data with rating (same pattern as AccountMenu & ProfileV2)
  const { data: myProfile } = useQuery({
    queryKey: ['public-profile', profile?.username],
    queryFn: async () => {
      const { data } = await apiClient.get(`/users/${profile?.username}`);
      return data;
    },
    enabled: !!profile?.username,
  });

  // Profile data — exact same as AccountMenu
  const displayName = profile?.displayName || user?.email?.split('@')[0] || 'Utilisateur';
  const username = profile?.username ? `@${profile.username}` : user?.phone || '';
  const avatarUrl = profile?.avatarUrl ?? null;
  const rating = myProfile?.detailedStats?.rating?.toFixed(1) ?? null;
  const securityScore = computeSecurityScore(user, kycStatus, notifEnabled);

  // Check Early Adopter badge
  const userBadges: any[] = (user as any)?.badges ?? myProfile?.badges ?? [];
  const hasEarlyAdopter = userBadges.some((b: any) => b.badge === 'Early adopter');

  const handleLogout = () => setShowLogoutModal(true);

  const handleShare = async () => {
    try {
      await navigator.share({
        title: "Let's Out",
        text: i18n.t('settings.shareText'),
        url: 'https://letsout.app',
      });
    } catch {
      try {
        await navigator.clipboard.writeText('https://letsout.app');
        toast.success(t('settings.lienCopie'));
      } catch {
        toast.info('https://letsout.app');
      }
    }
  };

  const handleBack = () => {
    if (onBack) return onBack();
    if (window.history.state && window.history.state.idx > 0) navigate(-1);
    else navigate('/profile');
  };

  return (
    <div className="w-full h-full flex flex-col bg-[#F5F5F5] dark:bg-[#111111]">

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="bg-white dark:bg-[#1A1A1A] px-5 pt-safe-4 pt-4 pb-4 flex-shrink-0">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={handleBack}
              className="w-9 h-9 bg-[#F5F5F5] dark:bg-[#2A2A2A] rounded-full flex items-center justify-center active:scale-95 transition-transform flex-shrink-0"
            >
              <ChevronLeft className="w-5 h-5 text-gray-800 dark:text-gray-200" strokeWidth={2.5} />
            </button>
            <div>
              <h1 className="text-[28px] font-black text-gray-900 dark:text-white leading-tight">
                {t('settings.title')}
              </h1>
              <p className="text-[11px] text-gray-400 leading-snug">
                <span>{i18n.t('settings.headerLine1')}</span><br /><span>{i18n.t('settings.headerLine2')}</span>
              </p>
            </div>
          </div>

        </div>
      </div>

      {/* ── Scrollable content ─────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto px-4 pt-3 pb-10 space-y-3" style={{ scrollbarWidth: 'none' }}>

        {/* ── User profile card ────────────────────────────────────────────── */}
        <div className="bg-white dark:bg-[#1A1A1A] rounded-2xl p-4 shadow-sm">
          <div className="flex items-center gap-3">
            {/* Avatar */}
            <div className="relative flex-shrink-0">
              <div className="w-[60px] h-[60px] rounded-full overflow-hidden bg-gray-100 dark:bg-[#2A2A2A] border-2 border-white shadow-sm">
                <SafeImage
                  src={avatarUrl}
                  alt={displayName}
                  className="w-full h-full object-cover"
                  fallback={
                    <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-orange-100 to-orange-200 dark:from-orange-900/30 dark:to-orange-800/20">
                      <User className="w-7 h-7 text-[#FF7A00]" />
                    </div>
                  }
                />
              </div>
              {/* Camera icon overlay */}
              <div className="absolute -bottom-0.5 -right-0.5 w-[20px] h-[20px] rounded-full bg-[#FF7A00] flex items-center justify-center shadow-sm">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="white">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
                  <circle cx="12" cy="13" r="4" fill="none" stroke="white" strokeWidth="2"/>
                </svg>
              </div>
            </div>

            {/* Name + username */}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <p className="text-[16px] font-bold text-gray-900 dark:text-white truncate">{displayName}</p>
                {kycStatus === 'verified' && (
                  <VerifiedBadge size={18} />
                )}
              </div>
              <p className="text-[13px] text-gray-400 dark:text-gray-500">{username}</p>
            </div>

            {/* Modifier button */}
            <button
              onClick={() => setShowEditModal(true)}
              className="flex items-center gap-0.5 px-3 py-1.5 bg-[#F5F5F5] dark:bg-[#2A2A2A] rounded-full text-[12px] font-semibold text-gray-700 dark:text-gray-300 active:scale-95 transition-transform flex-shrink-0"
            >
              <span>{t('settings.modifier')}</span>
              <ChevronRight className="w-3 h-3" />
            </button>
          </div>

          {/* Badges row — Note réelle + Early Adopter */}
          <div className="flex items-center gap-2 mt-3 flex-wrap">
            {rating !== null && (
              <div className="flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold"
                style={{ background: 'linear-gradient(90deg, #FFD700, #FF9500)', color: 'white' }}>
                <Star className="w-3 h-3 fill-white" />
                <span>{i18n.t('settings.rating', { rating })}</span>
              </div>
            )}
            {hasEarlyAdopter && (
              <div className="flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-green-500 text-white">
                <span>🚀</span>
                <span>Early Adopter</span>
              </div>
            )}
          </div>
        </div>

        {/* ── Pro banner ───────────────────────────────────────────────────── */}
        {!isIosApp() && isEnabled(FLAG_KEYS.SETTINGS_PRO_BANNER) && (
          <div
            className="rounded-2xl p-4 flex items-center gap-3 shadow-sm"
            style={{ background: 'linear-gradient(135deg, #FF9500 0%, #FF7A00 100%)' }}
          >
            <div className="w-10 h-10 rounded-full bg-white/20 flex items-center justify-center flex-shrink-0">
              <span className="text-[18px]">👑</span>
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 mb-0.5">
                <span className="text-white font-bold text-[15px]">Let's Out</span>
                <span className="px-1.5 py-0.5 bg-white/30 rounded-md text-[10px] font-bold text-white tracking-wide">PRO</span>
              </div>
              <p className="text-white/80 text-[12px]">Profitez d'avantages exclusifs</p>
            </div>
            <button
              onClick={() => toast.info(t('settings.bientotDisponible'))}
              className="flex items-center gap-0.5 px-3 py-1.5 bg-white rounded-full text-[12px] font-semibold text-[#FF7A00] active:scale-95 transition-transform flex-shrink-0 whitespace-nowrap"
            >
              <span>{i18n.t('settings.discover')}</span> <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        )}

        {/* ── 3 stat cards ─────────────────────────────────────────────────── */}
        <div className="grid grid-cols-3 gap-2.5">

          {/* Sécurité */}
          <button
            onClick={() => setShowSecurityModal(true)}
            className="bg-white dark:bg-[#1A1A1A] rounded-2xl p-3 shadow-sm flex flex-col gap-1 active:scale-[0.97] transition-transform text-left"
          >
            <div className="flex items-start justify-between mb-0.5">
              <div className="w-8 h-8 rounded-full bg-green-50 dark:bg-green-500/10 flex items-center justify-center">
                <Shield className="w-4 h-4 text-green-500" />
              </div>
            </div>
            <p className="text-[10px] font-bold text-gray-800 dark:text-white leading-tight">{t('settings.cards.securityTitle')}</p>
            <p className="text-[9px] text-gray-400 leading-tight">{t('settings.cards.securityDesc')}</p>
            <div className="flex items-center gap-1.5 mt-1.5">
              <div className="relative flex-shrink-0">
                <CircularProgress value={securityScore} size={36} />
                <span className="absolute inset-0 flex items-center justify-center text-[8px] font-bold text-gray-800 dark:text-white">
                  {securityScore}
                </span>
              </div>
              <p className="text-[9px] text-green-500 font-semibold leading-tight">{t('settings.cards.securityScore', { score: securityScore })}</p>
            </div>
          </button>

          {/* Portefeuille — pas de solde pour la sécurité */}
          <button
            onClick={() => navigate('/wallet')}
            className="bg-white dark:bg-[#1A1A1A] rounded-2xl p-3 shadow-sm flex flex-col gap-1 active:scale-[0.97] transition-transform text-left"
          >
            <div className="w-8 h-8 rounded-full bg-orange-50 dark:bg-orange-500/10 flex items-center justify-center mb-0.5">
              <WalletIcon className="w-4 h-4 text-[#FF7A00]" />
            </div>
            <p className="text-[10px] font-bold text-gray-800 dark:text-white leading-tight">{t('settings.cards.walletTitle')}</p>
            <p className="text-[9px] text-gray-400 leading-tight">{t(isIosApp() ? 'settings.cards.walletDescIos' : 'settings.cards.walletDesc')}</p>
            <div className="mt-auto pt-2">
              <span className="text-[9px] font-semibold text-[#FF7A00] flex items-center gap-0.5">
                {t('settings.cards.walletManage')} <ChevronRight className="w-2.5 h-2.5" />
              </span>
            </div>
          </button>

          {/* Notifications */}
          <div className="bg-white dark:bg-[#1A1A1A] rounded-2xl p-3 shadow-sm flex flex-col gap-1 text-left">
            <div className="w-8 h-8 rounded-full bg-violet-50 dark:bg-violet-500/10 flex items-center justify-center mb-0.5">
              <Bell className="w-4 h-4 text-violet-500" />
            </div>
            <p className="text-[10px] font-bold text-gray-800 dark:text-white leading-tight">{t('settings.cards.notifTitle')}</p>
            <p className="text-[9px] text-gray-400 leading-tight">{t('settings.cards.notifDesc')}</p>
            <div className="mt-auto pt-2">
              <span className={`inline-flex px-2 py-0.5 rounded-full text-[9px] font-bold ${
                notifEnabled
                  ? 'bg-green-100 dark:bg-green-500/10 text-green-600 dark:text-green-400'
                  : 'bg-gray-100 dark:bg-[#2A2A2A] text-gray-400'
              }`}>
                {notifEnabled ? t('settings.cards.notifActive') : t('settings.cards.notifInactive')}
              </span>
            </div>
          </div>
        </div>

        {/* ── OUT RADAR VEDETTE ──────────────────────────────────────────────── */}
        <button
          onClick={() => navigate('/radar')}
          className="w-full bg-gradient-to-r from-[#FF7A00] to-[#FFA34D] rounded-2xl p-3.5 text-white shadow-md active:scale-[0.99] transition-all flex items-center justify-between gap-3 text-left relative overflow-hidden"
        >
          <div className="absolute -right-4 -bottom-4 w-24 h-24 rounded-full bg-white/10 pointer-events-none" />
          <div className="absolute -right-10 -bottom-10 w-36 h-36 rounded-full bg-white/5 pointer-events-none" />

          <div className="flex items-center gap-3 relative z-10 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/20 backdrop-blur-xs flex items-center justify-center shrink-0">
              <Radio className="w-5 h-5 text-white animate-pulse" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-sm tracking-wide">OUT RADAR</span>
                <span className="bg-white/25 text-[9.5px] font-extrabold uppercase px-2 py-0.5 rounded-full tracking-wider">
                  <span>{t('settings.nouveau')}</span>
                </span>
              </div>
              <p className="text-[11.5px] text-white/90 truncate mt-0.5">
                <span>{t('settings.decouvreLesOutstersDisponiblesAutour')}</span>
              </p>
            </div>
          </div>

          <div className="w-7 h-7 rounded-full bg-white/20 flex items-center justify-center shrink-0 relative z-10">
            <ChevronRight className="w-4 h-4 text-white" />
          </div>
        </button>

        {/* ── COORDONNÉES ───────────────────────────────────────────────────── */}
        <div>
          <SectionLabel><span>{t('settings.coordonnees')}</span></SectionLabel>
          <div className="bg-white dark:bg-[#1A1A1A] rounded-2xl overflow-hidden shadow-sm">
            <SettingsRow
              icon={<Phone className="w-4 h-4" />}
              iconBg="bg-green-50 dark:bg-green-500/10"
              iconColor="text-green-500"
              title={t('settings.rows.phone') || t('settings.rows.phone')}
              subtitle={user?.phone ?? (t('settings.rows.phoneDesc') || t('settings.aucunNumero'))}
              onClick={() => setShowPhoneModal(true)}
            />
            <SettingsRow
              icon={<Mail className="w-4 h-4" />}
              iconBg="bg-blue-50 dark:bg-blue-500/10"
              iconColor="text-blue-500"
              title={t('settings.rows.email') || 'Adresse e-mail'}
              subtitle={user?.email ?? (t('settings.rows.emailDesc') || t('settings.aucunEMail'))}
              onClick={() => setShowEmailModal(true)}
              isLast
            />
          </div>
        </div>

        {/* ── COMPTE ────────────────────────────────────────────────────────── */}
        <div>
          <SectionLabel>{t('settings.sections.account')}</SectionLabel>
          <div className="bg-white dark:bg-[#1A1A1A] rounded-2xl overflow-hidden shadow-sm">
            <SettingsRow
              icon={<User className="w-4 h-4" />}
              iconBg="bg-orange-50 dark:bg-orange-500/10"
              iconColor="text-[#FF7A00]"
              title={t('settings.rows.profile')}
              subtitle={t('settings.rows.profileDesc')}
              onClick={() => setShowEditModal(true)}
            />
            <SettingsRow
              icon={<Shield className="w-4 h-4" />}
              iconBg="bg-green-50 dark:bg-green-500/10"
              iconColor="text-green-500"
              title={t('settings.rows.security')}
              subtitle={t('settings.rows.securityDesc')}
              onClick={() => setShowSecurityModal(true)}
            />
            <SettingsRow
              icon={<Globe className="w-4 h-4" />}
              iconBg="bg-blue-50 dark:bg-blue-500/10"
              iconColor="text-blue-500"
              title={t('settings.rows.preferences')}
              subtitle={t('settings.rows.preferencesDesc')}
              onClick={() => setShowPreferencesModal(true)}
            />
            <SettingsRow
              icon={<WalletIcon className="w-4 h-4" />}
              iconBg="bg-orange-50 dark:bg-orange-500/10"
              iconColor="text-[#FF7A00]"
              title={t('settings.rows.payments')}
              subtitle={t(isIosApp() ? 'settings.rows.paymentsDescIos' : 'settings.rows.paymentsDesc')}
              onClick={() => navigate('/wallet')}
            />
            <SettingsRow
              icon={<LayoutDashboard className="w-4 h-4" />}
              iconBg="bg-violet-50 dark:bg-violet-500/10"
              iconColor="text-violet-500"
              title={t('settings.rows.myPages')}
              subtitle={t('settings.rows.myPagesDesc')}
              onClick={() => navigate('/pages/mine')}
            />
            <SettingsRow
              icon={<Radio className="w-4 h-4" />}
              iconBg="bg-orange-50 dark:bg-orange-500/10"
              iconColor="text-[#FF7A00]"
              title="OUT RADAR"
              subtitle={t('settings.decouvreLesOutstersDisponiblesAutour')}
              onClick={() => navigate('/radar')}
              isLast
            />
          </div>
        </div>

        {/* ── ÉVÉNEMENTS ────────────────────────────────────────────────────── */}
        <div>
          <SectionLabel>{t('settings.sections.events')}</SectionLabel>
          <div className="bg-white dark:bg-[#1A1A1A] rounded-2xl overflow-hidden shadow-sm">
            <SettingsRow
              icon={<Calendar className="w-4 h-4" />}
              iconBg="bg-orange-50 dark:bg-orange-500/10"
              iconColor="text-[#FF7A00]"
              title={t('settings.rows.myEvents')}
              subtitle={t('settings.rows.myEventsDesc')}
              onClick={() => navigate('/my-events')}
            />
            <SettingsRow
              icon={<Heart className="w-4 h-4" />}
              iconBg="bg-red-50 dark:bg-red-500/10"
              iconColor="text-red-500"
              title={t('settings.rows.myFavorites')}
              subtitle={t('settings.rows.myFavoritesDesc')}
              onClick={() => navigate('/my-events', { state: { tab: 'favorites' } })}
            />
            <SettingsRow
              icon={<Award className="w-4 h-4" />}
              iconBg="bg-yellow-50 dark:bg-yellow-500/10"
              iconColor="text-yellow-500"
              title={t('settings.rows.myBadges')}
              subtitle={t('settings.rows.myBadgesDesc')}
              onClick={() => navigate('/badges')}
              isLast
            />
          </div>
        </div>

        {/* ── ASSISTANCE ────────────────────────────────────────────────────── */}
        <div>
          <SectionLabel>{t('settings.sections.support')}</SectionLabel>
          <div className="bg-white dark:bg-[#1A1A1A] rounded-2xl overflow-hidden shadow-sm">
            <SettingsRow
              icon={<Bot className="w-4 h-4" />}
              iconBg="bg-violet-50 dark:bg-violet-500/10"
              iconColor="text-violet-500"
              title={t('settings.rows.aiSupport')}
              subtitle={t('settings.rows.aiSupportDesc')}
              onClick={() => navigate('/support')}
            />
            <SettingsRow
              icon={<MessageCircle className="w-4 h-4" />}
              iconBg="bg-blue-50 dark:bg-blue-500/10"
              iconColor="text-blue-500"
              title={t('settings.rows.contactAgent')}
              subtitle={t('settings.rows.contactAgentDesc')}
              onClick={() => window.open('mailto:support@letsout.app', '_blank')}
            />
            <SettingsRow
              icon={<HelpCircle className="w-4 h-4" />}
              iconBg="bg-cyan-50 dark:bg-cyan-500/10"
              iconColor="text-cyan-500"
              title={t('settings.rows.helpCenter')}
              subtitle={t('settings.rows.helpCenterDesc')}
              onClick={() => navigate('/support')}
            />
            <SettingsRow
              icon={<AlertCircle className="w-4 h-4" />}
              iconBg="bg-amber-50 dark:bg-amber-500/10"
              iconColor="text-amber-500"
              title={t('settings.rows.reportBug')}
              subtitle={t('settings.rows.reportBugDesc')}
              onClick={() => window.open('mailto:bugs@letsout.app?subject=Signalement%20d%27un%20probl%C3%A8me', '_blank')}
              isLast
            />
          </div>
        </div>

        {/* ── À PROPOS ──────────────────────────────────────────────────────── */}
        <div>
          <SectionLabel>{t('settings.sections.about')}</SectionLabel>
          <div className="bg-white dark:bg-[#1A1A1A] rounded-2xl overflow-hidden shadow-sm">
            <SettingsRow
              icon={<Info className="w-4 h-4" />}
              iconBg="bg-gray-100 dark:bg-[#2A2A2A]"
              iconColor="text-gray-500"
              title={t('settings.rows.appVersion')}
              rightEl={<span className="text-[13px] text-gray-400 font-medium">1.0.0</span>}
              onClick={() => setVersionTapCount((c) => c + 1)}
            />
            <SettingsRow
              icon={<FileText className="w-4 h-4" />}
              iconBg="bg-gray-100 dark:bg-[#2A2A2A]"
              iconColor="text-gray-500"
              title={t('settings.rows.terms')}
              onClick={() => navigate('/terms')}
            />
            <SettingsRow
              icon={<Lock className="w-4 h-4" />}
              iconBg="bg-gray-100 dark:bg-[#2A2A2A]"
              iconColor="text-gray-500"
              title={t('settings.rows.privacy')}
              onClick={() => navigate('/privacy')}
            />
            {/* Masqué s'il n'y a aucune fiche store à proposer (ex. iOS tant que l'ID App Store n'est pas configuré) */}
            {(rateTargets().playStore || rateTargets().appStore) && (
            <SettingsRow
              icon={<Star className="w-4 h-4" />}
              iconBg="bg-yellow-50 dark:bg-yellow-500/10"
              iconColor="text-yellow-500"
              title={t('settings.rows.rateApp')}
              subtitle={t('settings.rows.rateAppDesc')}
              onClick={() => setShowRatingModal(true)}
            />
            )}
            <SettingsRow
              icon={<Share2 className="w-4 h-4" />}
              iconBg="bg-green-50 dark:bg-green-500/10"
              iconColor="text-green-500"
              title={t('settings.rows.shareApp')}
              subtitle={t('settings.rows.shareAppDesc')}
              onClick={handleShare}
              isLast
            />
          </div>
        </div>

        {/* ── Admin (si applicable) ─────────────────────────────────────────── */}
        {!IOS_STORE_BUILD && canUseInternalTools() && user?.role === 'ADMIN' && (
          <div>
            <SectionLabel>{t('settings.sections.admin')}</SectionLabel>
            <div className="bg-white dark:bg-[#1A1A1A] rounded-2xl overflow-hidden shadow-sm">
              <SettingsRow
                icon={<Shield className="w-4 h-4" />}
                iconBg="bg-red-50 dark:bg-red-500/10"
                iconColor="text-red-500"
                title={t('settings.rows.adminDashboard')}
                subtitle={t('settings.rows.adminDashboardDesc')}
                onClick={() => navigate('/admin')}
                isLast
              />
            </div>
          </div>
        )}

        {/* ── Se déconnecter ─────────────────────────────────────────────────── */}
        <button
          onClick={handleLogout}
          disabled={loggingOut}
          className="w-full flex items-center justify-center gap-2 py-4 rounded-2xl border-2 border-[#FF7A00] text-[#FF7A00] font-semibold text-[15px] bg-white dark:bg-[#1A1A1A] active:scale-[0.98] transition-all disabled:opacity-50 shadow-sm"
        >
          {loggingOut
            ? <Loader2 className="w-5 h-5 animate-spin" />
            : <LogOut className="w-5 h-5" />
          }
          {t('settings.buttons.logout')}
        </button>

        {/* ── Supprimer mon compte ──────────────────────────────────────────── */}
        <button
          onClick={() => { setDeleteStep(1); setDeleteReason(''); setShowDeleteModal(true); }}
          className="w-full flex items-center justify-center gap-2 py-3 text-red-500 font-semibold text-[15px] active:scale-[0.98] transition-all"
        >
          <Trash2 className="w-5 h-5" />
          {t('settings.buttons.deleteAccount')}
        </button>

      </div>

      {/* ── Modales (toutes préservées) ─────────────────────────────────────── */}
      {showEditModal && <EditProfileModal onClose={() => setShowEditModal(false)} />}
      {showPreferencesModal && <PreferencesModal onClose={() => setShowPreferencesModal(false)} />}
      {showSecurityModal && <SecurityModal onClose={() => setShowSecurityModal(false)} kycStatus={kycStatus} />}
      {showPrivacyModal && <PrivacyModal onClose={() => setShowPrivacyModal(false)} />}
      {showPhoneModal && <EditPhoneModal onClose={() => setShowPhoneModal(false)} />}
      {showEmailModal && <EditEmailModal onClose={() => setShowEmailModal(false)} />}

      {/* ── Modale de note (Rating) ────────────────────────────────────────── */}
      {showRatingModal && (
        <div 
          className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 backdrop-blur-sm sm:items-center px-4 pb-6 sm:p-4"
          onClick={() => setShowRatingModal(false)}
        >
          <div 
            className="bg-white dark:bg-[#1A1A1A] w-full max-w-sm rounded-[32px] p-6 shadow-2xl animate-in slide-in-from-bottom-10 sm:zoom-in-95"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex flex-col items-center text-center gap-3 mb-6">
              <div className="w-16 h-16 rounded-full bg-yellow-50 dark:bg-yellow-500/10 flex items-center justify-center">
                <Star className="w-8 h-8 text-yellow-500 fill-yellow-500" />
              </div>
              <h2 className="text-[20px] font-bold text-gray-900 dark:text-white"><span>{t('settings.modals.rateTitle')}</span></h2>
              <p className="text-[13px] text-gray-500 dark:text-gray-400">
                <span>{t('settings.modals.rateSubtitle')}</span>
              </p>
            </div>
            <div className="space-y-3">
              {rateTargets().playStore && (
              <button
                onClick={() => {
                  void openStoreUrl(PLAY_STORE_URL);
                  setShowRatingModal(false);
                }}
                className="w-full py-4 bg-gray-50 dark:bg-[#222] hover:bg-gray-100 dark:hover:bg-[#2A2A2A] rounded-2xl flex items-center justify-center gap-3 font-semibold text-gray-900 dark:text-white transition-colors border border-gray-100 dark:border-[#333]"
              >
                Google Play Store
              </button>
              )}
              {rateTargets().appStore && APP_STORE_URL && (
              <button
                onClick={() => {
                  if (APP_STORE_URL) void openStoreUrl(APP_STORE_URL);
                  setShowRatingModal(false);
                }}
                className="w-full py-4 bg-gray-50 dark:bg-[#222] hover:bg-gray-100 dark:hover:bg-[#2A2A2A] rounded-2xl flex items-center justify-center gap-3 font-semibold text-gray-900 dark:text-white transition-colors border border-gray-100 dark:border-[#333]"
              >
                Apple App Store
              </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Modale suppression de compte ─────────────────────────────────────── */}
      {showDeleteModal && (
        <div
          className="fixed inset-0 z-[100] flex flex-col items-center justify-end sm:justify-center px-4 pb-6 sm:p-4 bg-black/40 backdrop-blur-sm"
          onClick={() => setShowDeleteModal(false)}
        >
          <div
            className="bg-white dark:bg-[#1A1A1A] w-full max-w-sm rounded-[32px] p-6 shadow-2xl animate-in slide-in-from-bottom-10 sm:zoom-in-95 duration-200 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {deleteStep === 1 ? (
              <>
                <div className="flex flex-col items-center text-center gap-3 mb-6">
                  <div className="w-16 h-16 rounded-full bg-red-100 dark:bg-red-500/10 flex items-center justify-center">
                    <AlertTriangle className="w-8 h-8 text-red-500" />
                  </div>
                  <h2 className="text-xl font-bold text-gray-900 dark:text-white"><span>{t('settings.modals.deleteTitle1')}</span></h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
                    <Trans i18nKey="settings.modals.deleteDesc1" components={{ strong: <strong /> }} />
                  </p>
                </div>
                <div className="space-y-3">
                  <div className="bg-red-50 dark:bg-red-500/10 rounded-2xl p-4 space-y-2">
                    <p className="text-xs font-semibold text-red-600 dark:text-red-400 uppercase tracking-wide"><span>{t('settings.modals.deleteDeletedLabel')}</span></p>
                    <ul className="text-sm text-red-700 dark:text-red-300 space-y-1">
                      <li><span>• {t('settings.modals.deleteDeleted1')}</span></li>
                      <li><span>• {t('settings.modals.deleteDeleted2')}</span></li>
                      <li><span>• {t('settings.modals.deleteDeleted3')}</span></li>
                    </ul>
                  </div>
                  <div className="bg-gray-50 dark:bg-[#222] rounded-2xl p-4 space-y-2">
                    <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide"><span>{t('settings.modals.deleteKeptLabel')}</span></p>
                    <ul className="text-sm text-gray-500 dark:text-gray-400 space-y-1">
                      <li><span>• {t('settings.modals.deleteKept1')}</span></li>
                      <li><span>• {t('settings.modals.deleteKept2')}</span></li>
                    </ul>
                  </div>
                </div>
                <div className="flex gap-3 mt-6">
                  <button
                    onClick={() => setShowDeleteModal(false)}
                    className="flex-1 py-3 rounded-2xl font-semibold text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-[#2A2A2A] active:scale-[0.98] transition-all"
                  >
                    <span>{t('settings.modals.deleteCancel')}</span>
                  </button>
                  <button
                    onClick={() => setDeleteStep(2)}
                    className="flex-1 py-3 rounded-2xl font-semibold text-white bg-red-500 active:scale-[0.98] transition-all"
                  >
                    <span>{t('settings.modals.deleteContinue')}</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-col items-center text-center gap-2 mb-5">
                  <div className="w-14 h-14 rounded-full bg-red-100 dark:bg-red-500/10 flex items-center justify-center">
                    <Trash2 className="w-7 h-7 text-red-500" />
                  </div>
                  <h2 className="text-lg font-bold text-gray-900 dark:text-white"><span>{t('settings.modals.deleteTitle2')}</span></h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    <span>{t('settings.modals.deleteDesc2')}</span>
                  </p>
                </div>
                <div className="mb-5">
                  <label className="text-xs font-semibold text-gray-400 uppercase tracking-wide block mb-2">
                    <span>{t('settings.modals.deleteReasonLabel')}</span>
                  </label>
                  <div className="grid grid-cols-1 gap-2 mb-3">
                    {[
                      t('settings.modals.deleteReason1'),
                      t('settings.modals.deleteReason2'),
                      t('settings.modals.deleteReason3'),
                      t('settings.modals.deleteReason4'),
                    ].map((r) => (
                      <button
                        key={r}
                        onClick={() => setDeleteReason(r)}
                        className={`text-left px-4 py-3 rounded-xl text-sm font-medium transition-all border ${
                          deleteReason === r
                            ? 'border-red-400 bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400'
                            : 'border-gray-200 dark:border-[#2A2A2A] text-gray-600 dark:text-gray-400'
                        }`}
                      >
                        <span>{r}</span>
                      </button>
                    ))}
                  </div>
                  <textarea
                    value={
                      ![
                        t('settings.modals.deleteReason1'),
                        t('settings.modals.deleteReason2'),
                        t('settings.modals.deleteReason3'),
                        t('settings.modals.deleteReason4')
                      ].includes(deleteReason)
                        ? deleteReason : ''
                    }
                    onChange={(e) => setDeleteReason(e.target.value)}
                    placeholder={t('settings.modals.deleteReasonOther')}
                    rows={2}
                    className="w-full px-4 py-3 rounded-xl text-[16px] border border-gray-200 dark:border-[#2A2A2A] bg-transparent text-gray-700 dark:text-gray-300 placeholder-gray-300 focus:outline-none focus:border-red-400 resize-none"
                  />
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={() => setDeleteStep(1)}
                    disabled={deletingAccount}
                    className="flex-1 py-3 rounded-2xl font-semibold text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-[#2A2A2A] active:scale-[0.98] transition-all disabled:opacity-50"
                  >
                    <span>{t('settings.modals.deleteBack')}</span>
                  </button>
                  <button
                    onClick={() => {
                      setShowDeleteModal(false);
                      doDeleteAccount(deleteReason || undefined);
                    }}
                    disabled={deletingAccount}
                    className="flex-1 py-3 rounded-2xl font-semibold text-white bg-red-500 active:scale-[0.98] transition-all disabled:opacity-60 flex items-center justify-center gap-2"
                  >
                    {deletingAccount
                      ? <><Loader2 className="w-4 h-4 animate-spin" /><span>{t('settings.modals.deleteConfirming')}</span></>
                      : <><Trash2 className="w-4 h-4" /><span>{t('settings.modals.deleteConfirm')}</span></>
                    }
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ── Modale de confirmation de déconnexion ─────────────────────────── */}
      {showLogoutModal && (
        <div
          className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm px-4 pb-6 sm:p-4"
          onClick={() => !loggingOut && setShowLogoutModal(false)}
        >
          <div
            className="bg-white dark:bg-[#1A1A1A] w-full max-w-sm rounded-[32px] p-6 shadow-2xl animate-in slide-in-from-bottom-10 sm:zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-col items-center text-center gap-3 mb-6">
              <div className="w-16 h-16 rounded-full bg-orange-50 dark:bg-orange-500/10 flex items-center justify-center text-[#FF7A00]">
                <LogOut className="w-8 h-8" />
              </div>
              <h2 className="text-[20px] font-bold text-gray-900 dark:text-white">
                <span>{t('settings.voulezVousVousDeconnecter')}</span>
              </h2>
              <p className="text-[13px] text-gray-500 dark:text-gray-400">
                <span>{t('settings.vousDevrezVousReconnecterPour')}</span>
              </p>
            </div>

            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => {
                  setShowLogoutModal(false);
                  doLogout();
                }}
                className="w-full py-3.5 rounded-2xl font-semibold text-sm bg-[#FF7A00] text-white hover:bg-[#E06C00] active:scale-[0.98] transition-all flex items-center justify-center gap-2 shadow-md shadow-[#FF7A00]/20 disabled:opacity-50"
              >
                {loggingOut ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                <span>{t('settings.ouiMeDeconnecter')}</span>
              </button>

              <button
                type="button"
                disabled={loggingOut}
                onClick={() => setShowLogoutModal(false)}
                className="w-full py-3.5 rounded-2xl font-semibold text-sm bg-gray-100 dark:bg-[#252525] text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-[#303030] active:scale-[0.98] transition-all"
              >
                <span>{t('settings.nonAnnuler')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
