import { WalletIosNotice } from '@/app/components/WalletIosNotice'
import { lazy, Suspense, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useAuthStore } from '@/stores/auth.store'
import { apiClient } from '@/lib/api-client'
import { useCompleteGoogleSignup } from '@/features/auth/hooks/useAuth'
import {
  useSignupIntroStore,
  hasCompletedSignupIntro,
} from '@/stores/signup-intro.store'

// ── Page loader (shown between route transitions while lazy chunks download) ──
export function PageLoader() {
  return (
    <div
      className="w-full h-full flex flex-col items-center justify-center gap-3"
      style={{ background: 'var(--color-background-primary, #f5f5f5)', minHeight: '100dvh' }}
    >
      <div
        style={{
          width: 36,
          height: 36,
          borderRadius: '50%',
          border: '3px solid #f0f0f0',
          borderTopColor: '#FF7A00',
          animation: 'spin 0.85s linear infinite',
        }}
      />
      <style>{`@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`}</style>
    </div>
  )
}

// ── Tiny pages kept as direct imports (< 5KB each, no benefit to lazy-load) ──
import { Splashscreen as SplashscreenBase } from '@/app/components/Splashscreen'

// ── Heavy pages: lazy-loaded — each gets its own JS chunk in the build ─────────
// Parcours d'accueil de l'inscription (nom, date de naissance) : seulement sur /signup
const SignupIntro       = lazy(() => import('@/features/auth/signup-intro').then(m => ({ default: m.SignupIntro })))
const LoginBase         = lazy(() => import('@/app/components/Login').then(m => ({ default: m.Login })))
const ForgotPasswordBase= lazy(() => import('@/app/components/ForgotPassword').then(m => ({ default: m.ForgotPassword })))
const SignupBase         = lazy(() => import('@/app/components/Signup').then(m => ({ default: m.Signup })))
const OnboardingBase    = lazy(() => import('@/app/components/Onboarding').then(m => ({ default: m.Onboarding })))
const HomeBase          = lazy(() => import('@/app/components/Home').then(m => ({ default: m.Home })))
const ExplorerBase      = lazy(() => import('@/app/components/Explorer').then(m => ({ default: m.Explorer })))
const MyEventsBase      = lazy(() => import('@/app/components/MyEvents').then(m => ({ default: m.MyEvents })))
const MessagesBase      = lazy(() => import('@/app/components/Messages').then(m => ({ default: m.Messages })))
const ProfileBase       = lazy(() => import('@/app/components/ProfileV2').then(m => ({ default: m.ProfileV2 })))
const EventDetailsBase  = lazy(() => import('@/app/components/EventDetails').then(m => ({ default: (m as any)?.EventDetails as React.ComponentType<any> })))
const CreateEventBase   = lazy(() => import('@/app/components/CreateEvent').then(m => ({ default: m.CreateEvent })))
const NotificationsBase = lazy(() => import('@/app/components/Notifications').then(m => ({ default: m.Notifications })))
const SettingsBase      = lazy(() => import('@/app/components/Settings').then(m => ({ default: m?.Settings || (m as any)?.default?.Settings || (m as any)?.default })))
const ChatDetailsBase   = lazy(() => import('@/features/chat/components/ChatDetails').then(m => ({ default: m.ChatDetails })))
const PaymentPageBase   = lazy(() => import('@/app/components/PaymentPage').then(m => ({ default: m.PaymentPage })))
const FriendRequestsBase= lazy(() => import('@/app/components/FriendRequests').then(m => ({ default: m.FriendRequests })))
const VerifyProfileBase = lazy(() => import('@/app/components/VerifyProfile').then(m => ({ default: m.VerifyProfile })))
const PaymentReceiptBase= lazy(() => import('@/app/components/PaymentReceipt').then(m => ({ default: m.PaymentReceipt })))
// Build App Store iOS (VITE_TARGET_PLATFORM=ios) : l'écran de retrait n'est pas inclus dans le bundle (règle 2.5.19).
// La condition est écrite en ligne pour que Vite la remplace par une constante et supprime l'import.
const WalletBase = import.meta.env.VITE_TARGET_PLATFORM === 'ios'
  ? WalletIosNotice
  : lazy(() => import('@/app/components/Wallet').then(m => ({ default: m.Wallet })))
const FriendsListBase   = lazy(() => import('@/app/components/FriendsList').then(m => ({ default: m.FriendsList })))
const JoinPrivateBase   = lazy(() => import('@/app/components/JoinPrivateEvent').then(m => ({ default: m.JoinPrivateEvent })))
const EventSuccessBase  = lazy(() => import('@/app/components/EventSuccessScreen').then(m => ({ default: m.EventSuccessScreen })))

const CreatedEventsListBase = lazy(() => import('@/app/components/CreatedEventsList').then(m => ({ default: m.CreatedEventsList })))
const JoinedEventsListBase = lazy(() => import('@/app/components/JoinedEventsList').then(m => ({ default: m.JoinedEventsList })))
const ManageEventBase = lazy(() => import('@/app/components/ManageEvent').then(m => ({ default: m.ManageEvent })))
const AccountMenuBase = lazy(() => import('@/app/components/AccountMenu').then(m => ({ default: m.AccountMenu })))
const BadgesPageBase = lazy(() => import('@/app/components/BadgesPage').then(m => ({ default: m?.default || m?.BadgesPage || (m as any) })))

// ─── Splashscreen ─────────────────────────────────────────────────────────────
export function Splashscreen() {
  const nav = useNavigate()
  const token = useAuthStore((s) => s.accessToken)

  useEffect(() => {
    if (token) {
      nav('/home', { replace: true })
    }
  }, [token, nav])

  if (token) return null

  return <SplashscreenBase onComplete={() => {
    nav('/login', { replace: true })
  }} />
}


// ─── Login ────────────────────────────────────────────────────────────────────
export function Login() {
  const nav = useNavigate()
  return (
    <Suspense fallback={<PageLoader />}>
      <LoginBase onSignup={() => nav('/signup')} onForgotPassword={() => nav('/forgot-password')} />
    </Suspense>
  )
}

// ─── ForgotPassword ───────────────────────────────────────────────────────────
export function ForgotPassword() {
  const nav = useNavigate()
  return (
    <Suspense fallback={<PageLoader />}>
      <ForgotPasswordBase onBack={() => nav('/login')} onComplete={() => nav('/login')} />
    </Suspense>
  )
}

// ─── Signup ───────────────────────────────────────────────────────────────────
// /signup affiche d'abord le parcours d'accueil (nom, date de naissance, genre),
// puis l'inscription existante (téléphone, OTP, ville, intérêts, mot de passe).
// /signup?mode=google = suite d'une inscription Google dont le compte existe déjà.
export function Signup() {
  const nav = useNavigate()
  const [params] = useSearchParams()
  const firstName = useSignupIntroStore((s) => s.firstName)
  const lastName = useSignupIntroStore((s) => s.lastName)
  const birthDate = useSignupIntroStore((s) => s.birthDate)
  const gender = useSignupIntroStore((s) => s.gender)
  const { mutate: completeGoogle, isPending: completingGoogle } = useCompleteGoogleSignup()

  const isGoogleContinuation = params.get('mode') === 'google'
  const introDone = hasCompletedSignupIntro({ firstName, lastName, birthDate, gender })
  const showIntro =
    !isGoogleContinuation && (params.has('step') || !introDone)

  if (completingGoogle) return <PageLoader />

  // Quitter le parcours abandonne une inscription Google en attente (les réponses restent)
  const leaveToLogin = () => {
    useSignupIntroStore.getState().setGoogle(null)
    nav('/login')
  }

  if (showIntro) {
    return (
      <Suspense fallback={<PageLoader />}>
        <SignupIntro
          onExit={leaveToLogin}
          onLogin={leaveToLogin}
          onComplete={() => {
            // Inscription Google en attente → création du compte via /auth/google/complete
            if (useSignupIntroStore.getState().google) completeGoogle()
            else nav('/signup')
          }}
        />
      </Suspense>
    )
  }

  return (
    <Suspense fallback={<PageLoader />}>
      {/* Retour depuis l'écran téléphone → dernier écran du parcours d'accueil (genre) */}
      <SignupBase onBack={() => nav('/signup?step=3')} />
    </Suspense>
  )
}

// ─── Onboarding ───────────────────────────────────────────────────────────────
export function Onboarding() {
  const nav = useNavigate()
  const refreshUser = useAuthStore((s) => s.refreshUser)

  return (
    <Suspense fallback={<PageLoader />}>
      <OnboardingBase
        onComplete={async (data: any) => {
          try {
            const displayName = `${data.firstName || ''} ${data.lastName || ''}`.trim()
            await apiClient.patch('/users/me/profile', {
              displayName: displayName || undefined,
              city: data.city || undefined,
              country: data.country || undefined,
              gender: data.gender || undefined,
              interests: data.interests?.length ? data.interests : undefined,
              avatarUrl: data.profilePicture || undefined,
              birthDate: data.birthDate || undefined,
            })
            await refreshUser()
            nav('/home')
          } catch (e: any) {
            console.error('Failed to update profile during onboarding', e)
            import('sonner').then(({ toast }) => toast.error(e.response?.data?.message || 'Erreur lors de la mise à jour du profil. Veuillez réessayer.'))
          }
        }}
      />
    </Suspense>
  )
}

// ─── Home ─────────────────────────────────────────────────────────────────────
export function Home() {
  const nav = useNavigate()
  const user = useAuthStore((s) => s.user)
  return (
    <Suspense fallback={<PageLoader />}>
      <HomeBase
        userData={{ firstName: user?.profile?.displayName, avatarUrl: user?.profile?.avatarUrl }}
        onNavigate={(screen: string, id?: string) => {
          const map: Record<string, string> = {
            'explorer': '/explorer',
            'explorer-filter': '/explorer?screen=filter',
            'create-event': '/events/create',
            'messages': '/messages',
            'notifications': '/notifications',
            'profile': '/profile',
            'scan-qr': '/scan-qr'
          }
          if (screen === 'event-details' && id) nav(`/events/${id}`)
          else if (screen === 'page-view' && id) nav(`/pages/${id}`)
          else if (map[screen]) nav(map[screen])
        }}
      />
    </Suspense>
  )
}

// ─── Explorer ─────────────────────────────────────────────────────────────────
export function Explorer() {
  const nav = useNavigate()
  return (
    <Suspense fallback={<PageLoader />}>
      <ExplorerBase
        onNavigate={(screen: string, id?: string) => {
          const map: Record<string, string> = {
            'home': '/home', 'messages': '/messages',
            'profile': '/profile', 'create-event': '/events/create',
            'notifications': '/notifications',
            'scan-qr': '/scan-qr'
          }
          if (screen === 'event-details' && id) nav(`/events/${id}`)
          else if (map[screen]) nav(map[screen])
        }}
      />
    </Suspense>
  )
}

// ─── MyEvents ─────────────────────────────────────────────────────────────────
export function MyEvents() {
  return (
    <Suspense fallback={<PageLoader />}>
      <MyEventsBase />
    </Suspense>
  )
}

// ─── Messages ─────────────────────────────────────────────────────────────────
export function Messages() {
  return (
    <Suspense fallback={<PageLoader />}>
      <MessagesBase />
    </Suspense>
  )
}

// ─── Profile ──────────────────────────────────────────────────────────────────
export function Profile() {
  const nav = useNavigate()
  return (
    <Suspense fallback={<PageLoader />}>
      <ProfileBase
        onNavigate={(screen: string, params?: any) => {
          const map: Record<string, string> = {
            'home': '/home', 'explorer': '/explorer', 'messages': '/messages',
            'create-event': '/events/create', 'settings': '/settings',
            'welcome': '/welcome', 'friends': '/friends',
            'notifications': '/notifications'
          }
          if (screen === 'event-details' && params) nav(`/events/${typeof params === 'string' ? params : params.eventId || params}`)
          else if (screen === 'chat' && params) nav(`/chat/${typeof params === 'string' ? params : params.id || params.userId || params}`)
          else if (map[screen]) nav(map[screen])
        }}
      />
    </Suspense>
  )
}

// ─── EventDetails ─────────────────────────────────────────────────────────────
export function EventDetails() {
  const nav = useNavigate()
  return (
    <Suspense fallback={<PageLoader />}>
      {/* @ts-ignore */}
      <EventDetailsBase onBack={() => window.history.length > 2 ? nav(-1) : nav('/explorer', { replace: true })} />
    </Suspense>
  )
}

// ─── CreateEvent ──────────────────────────────────────────────────────────────
export function CreateEvent() {
  const nav = useNavigate()
  return (
    <Suspense fallback={<PageLoader />}>
      <CreateEventBase onBack={() => window.history.length > 2 ? nav(-1) : nav('/explorer', { replace: true })} />
    </Suspense>
  )
}

// ─── Notifications ────────────────────────────────────────────────────────────
export function Notifications() {
  const nav = useNavigate()
  return (
    <Suspense fallback={<PageLoader />}>
      <NotificationsBase onBack={() => nav(-1)} />
    </Suspense>
  )
}

// ─── Settings ─────────────────────────────────────────────────────────────────
export function Settings() {
  const nav = useNavigate()
  return (
    <Suspense fallback={<PageLoader />}>
      <SettingsBase onBack={() => nav(-1)} />
    </Suspense>
  )
}

// ─── ChatDetails ──────────────────────────────────────────────────────────────
export function ChatDetails() {
  return (
    <Suspense fallback={<PageLoader />}>
      <ChatDetailsBase />
    </Suspense>
  )
}

// ─── PaymentPage ──────────────────────────────────────────────────────────────
export function PaymentPage() {
  return (
    <Suspense fallback={<PageLoader />}>
      <PaymentPageBase />
    </Suspense>
  )
}

// ─── FriendRequests ───────────────────────────────────────────────────────────
export function FriendRequests() {
  return (
    <Suspense fallback={<PageLoader />}>
      <FriendRequestsBase />
    </Suspense>
  )
}

// ─── VerifyProfile ────────────────────────────────────────────────────────────
export function VerifyProfile() {
  return (
    <Suspense fallback={<PageLoader />}>
      <VerifyProfileBase />
    </Suspense>
  )
}

// ─── PaymentReceipt ───────────────────────────────────────────────────────────
export function PaymentReceipt() {
  return (
    <Suspense fallback={<PageLoader />}>
      <PaymentReceiptBase />
    </Suspense>
  )
}

// ─── Wallet ──────────────────────────────────────────────────────────────────
export function Wallet() {
  return (
    <Suspense fallback={<PageLoader />}>
      <WalletBase />
    </Suspense>
  )
}

// ─── FriendsList ──────────────────────────────────────────────────────────────
export function FriendsList() {
  return (
    <Suspense fallback={<PageLoader />}>
      <FriendsListBase />
    </Suspense>
  )
}

// ─── JoinPrivateEvent ─────────────────────────────────────────────────────────
export function JoinPrivateEvent() {
  return (
    <Suspense fallback={<PageLoader />}>
      <JoinPrivateBase />
    </Suspense>
  )
}

// ─── EventSuccessScreen ────────────────────────────────────────────────────────
export function EventSuccessScreen() {
  return (
    <Suspense fallback={<PageLoader />}>
      <EventSuccessBase />
    </Suspense>
  )
}

export function CreatedEventsList() {
  return (
    <Suspense fallback={<PageLoader />}>
      <CreatedEventsListBase />
    </Suspense>
  )
}

export function ManageEvent() {
  return (
    <Suspense fallback={<PageLoader />}>
      <ManageEventBase />
    </Suspense>
  )
}

export function AccountMenu() {
  return (
    <Suspense fallback={<PageLoader />}>
      <AccountMenuBase />
    </Suspense>
  )
}

export function BadgesPage() {
  return (
    <Suspense fallback={<PageLoader />}>
      <BadgesPageBase />
    </Suspense>
  )
}

export function JoinedEventsList() {
  return (
    <Suspense fallback={<PageLoader />}>
      <JoinedEventsListBase />
    </Suspense>
  )
}

