import { useEffect, useState } from 'react'
import { ViewIcon, ViewOffSlashIcon } from 'hugeicons-react'
import { useDirectLogin, useGoogleSignIn } from '@/features/auth/hooks/useAuth'
import { toast } from 'sonner'
import { COUNTRIES, Country } from '@/lib/countries'
import { usePhoneFormatter } from '@/lib/usePhoneFormatter'
import { Capacitor } from '@capacitor/core'
import { FirebaseAuthentication } from '@capacitor-firebase/authentication'
import { useNavigate } from 'react-router'
import { PhoneInputField } from '@/components/shared/PhoneInputField'
import { Input } from '@/components/ui/input'
import { SocialButton } from '@/components/ui/social-button'
import { Divider } from '@/components/ui/divider'
import { PrimaryButton } from '@/components/shared/PrimaryButton'
import { useTranslation } from 'react-i18next'
import { googleAuthLogger } from '@/lib/auth-logger'
import { AuthMethodTabs, AuthMethod, isValidEmail } from '@/components/shared/AuthMethodTabs'

interface LoginProps {
  onSignup: () => void
  onForgotPassword: () => void
}

function validatePhone(code: string, phone: string) {
  const cleanPhone = phone.replace(/\s+/g, '')
  if (code === '+229') return /^01\d{8}$/.test(cleanPhone)
  if (code === '+225' || code === '+234') return /^\d{10,11}$/.test(cleanPhone)
  if (code === '+228' || code === '+221') return /^\d{8,9}$/.test(cleanPhone)
  return /^\d{8,15}$/.test(cleanPhone)
}

export function Login({ onSignup, onForgotPassword }: LoginProps) {
  const { t } = useTranslation()
  const nav = useNavigate()
  // E-mail en 1re position (par défaut), téléphone en 2e
  const [method, setMethod] = useState<AuthMethod>('email')
  const [email, setEmail] = useState('')
  const [country, setCountry] = useState<Country>(COUNTRIES.find(c => c.code === '+229') || COUNTRIES[0])
  const { displayValue, rawValue: phone, handleChange: handlePhoneChange, reset: resetPhone } = usePhoneFormatter()
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [googleLoading, setGoogleLoading] = useState(false)

  // Firebase (connexion Google web) n'est plus dans le chemin d'affichage de cet écran : il est
  // préchargé en arrière-plan après l'affichage, pour que la fenêtre Google s'ouvre sans délai au clic
  // (une fenêtre ouverte trop longtemps après le clic serait bloquée par le navigateur).
  useEffect(() => {
    if (Capacitor.isNativePlatform()) return // mobile : connexion Google via le plugin natif
    const timer = setTimeout(() => {
      import('@/lib/firebase').catch(() => {})
      import('firebase/auth').catch(() => {})
    }, 1500)
    return () => clearTimeout(timer)
  }, [])

  const { mutate: directLogin, isPending: logging } = useDirectLogin()
  const { mutate: googleSignIn } = useGoogleSignIn()

  const fullPhone = `${country.code}${phone.replace(/\s+/g, '')}`

  const identifierFilled = method === 'email' ? !!email.trim() : !!phone.trim()

  const handleLogin = () => {
    if (!identifierFilled || !password) return
    if (method === 'email') {
      if (!isValidEmail(email)) return toast.error(t('login.errorInvalidEmail'))
      directLogin({ target: email.trim().toLowerCase(), password })
      return
    }
    if (!validatePhone(country.code, phone)) {
      return toast.error(country.code === '+229'
        ? t('login.errorBenin')
        : t('login.errorPhone'))
    }
    directLogin({ target: fullPhone, password })
  }

  const handleGoogleLogin = async () => {
    try {
      setGoogleLoading(true)
      let idToken = ''
      let email = ''

      const platform = Capacitor.isNativePlatform() ? 'native' : 'web'
      googleAuthLogger.start(platform)

      if (Capacitor.isNativePlatform()) {
        // ── Étape 2 : Appel Firebase natif ─────────────────────────────
        googleAuthLogger.nativeSignInAttempt()
        const result = await FirebaseAuthentication.signInWithGoogle()

        // ── Étape 3 : Vérification résultat ────────────────────────────
        googleAuthLogger.nativeSignInResult(result.user?.email ?? undefined)
        if (!result.user?.email) {
          toast.error(t('login.errorGoogle'))
          return
        }

        // ── Étape 4 : Récupération ID Token ────────────────────────────
        googleAuthLogger.nativeGetIdToken()
        const tokenResult = await FirebaseAuthentication.getIdToken()

        // ── Étape 5 : Vérification token ───────────────────────────────
        googleAuthLogger.nativeIdTokenResult(!!tokenResult.token)
        if (!tokenResult.token) {
          toast.error(t('login.errorToken'))
          return
        }
        idToken = tokenResult.token
        email = result.user.email
      } else {
        // ── Web : Google Popup ────────────────────────────────────────
        googleAuthLogger.webSignInAttempt()
        const [{ GoogleAuthProvider, signInWithPopup }, { auth }] = await Promise.all([
          import('firebase/auth'),
          import('@/lib/firebase'),
        ])
        const provider = new GoogleAuthProvider()
        provider.setCustomParameters({
          prompt: 'select_account consent'
        })
        const result = await signInWithPopup(auth, provider)
        idToken = await result.user.getIdToken()
        email = result.user.email || ''
        googleAuthLogger.webSignInResult(email)
      }

      // ── Étape 6 & 7 : Appel backend ──────────────────────────────────
      if (idToken && email) {
        googleAuthLogger.backendCallStart(email)
        // intent 'login' : connexion stricte — jamais de création ni de bascule vers l'inscription
        googleSignIn({ idToken, email, intent: 'login' }, {
          onSuccess: (data: any) => googleAuthLogger.backendCallSuccess(data?.user?.id),
          onError: (err: unknown) => googleAuthLogger.backendCallError(err),
        })
      }
    } catch (err: any) {
      googleAuthLogger.error('handleGoogleLogin', err)
      if (err?.code !== 'auth/popup-closed-by-user' && err?.message?.indexOf('canceled') === -1) {
        toast.error(t('login.errorGoogle'))
      }
    } finally {
      setGoogleLoading(false)
    }
  }

  return (
    <div
      className="w-full h-full flex flex-col bg-white dark:bg-[#121212] overflow-x-hidden overflow-y-auto"
      style={{ WebkitOverflowScrolling: 'touch' }}
    >
      <div className="flex flex-col flex-1 px-4 sm:px-6 py-6 w-full max-w-[390px] mx-auto my-auto min-h-min">
        
        <div className="flex flex-col justify-center w-full pb-2">
          
          {/* Header (Logo + Titres) */}
          <div className="flex flex-col items-center w-full gap-1 mb-4">
          {/* Logo */}
          <img 
            src="/logoci.svg" 
            alt="Let's Out" 
            className="w-[80px] h-[80px] sm:w-[96px] sm:h-[96px] object-contain mx-auto dark:invert" 
          />

          {/* Titres */}
          <div className="flex flex-col items-center gap-[4px] w-full">
            <h1 className="text-center text-[#1B1818] dark:text-white font-poppins text-[22px] sm:text-[24px] font-medium leading-tight sm:leading-[32px]">
              {t('login.title')}
            </h1>
            <p className="text-center text-[#56514F] dark:text-gray-300 font-inter text-[16px] font-normal leading-[24px]">
              {t('login.subtitle')}
            </p>
          </div>
        </div>

        {/* Formulaire */}
        <div className="flex flex-col gap-3 w-full">
          {/* Choix de l'identifiant : E-mail (1er) ou Téléphone (2e) */}
          <AuthMethodTabs
            value={method}
            onChange={setMethod}
            labels={{ email: t('login.tabs.email'), phone: t('login.tabs.phone') }}
          />

          {method === 'email' ? (
            /* E-mail */
            <div className="flex flex-col gap-1">
              <label htmlFor="login-email" className="block font-poppins text-[14px] font-normal leading-[20px] text-[#1B1818] dark:text-gray-200">{t('login.email')}</label>
              <Input
                id="login-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={email}
                onChange={e => setEmail(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleLogin()}
                placeholder={t('login.emailPlaceholder')}
                className="border-[#E0E0E0] focus-visible:ring-[#FF991C]"
              />
            </div>
          ) : (
            /* Téléphone */
            <div className="flex flex-col gap-1">
              <label className="block font-poppins text-[14px] font-normal leading-[20px] text-[#1B1818] dark:text-gray-200">{t('login.phone')}</label>
              <PhoneInputField
                country={country}
                onCountryChange={c => { setCountry(c); resetPhone() }}
                phoneDisplay={displayValue}
                onPhoneChange={handlePhoneChange}
                onEnter={handleLogin}
              />
            </div>
          )}

          {/* Mot de passe */}
          <div className="flex flex-col gap-1">
            <label className="block font-poppins text-[14px] font-normal leading-[20px] text-[#1B1818] dark:text-gray-200">{t('login.password')}</label>
            <Input
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={e => setPassword(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleLogin()}
              placeholder=""
              className="pr-12 border-[#E0E0E0] focus-visible:ring-[#FF991C]"
              icon={
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="text-gray-400 hover:text-gray-600 transition-colors focus:outline-none"
                >
                  {showPassword
                    ? <ViewIcon size={20} strokeWidth={1.5} />
                    : <ViewOffSlashIcon size={20} strokeWidth={1.5} />}
                </button>
              }
            />
            
            {/* Mot de passe oublié */}
            <div className="text-right mt-1">
              <button
                type="button"
                onClick={onForgotPassword}
                className="text-[#FF991C] font-inter text-[14px] font-medium leading-[20px] underline hover:opacity-75 transition-opacity focus:outline-none"
              >
                {t('login.forgotPassword')}
              </button>
            </div>
          </div>
        </div>

        <div className="mt-4 w-full">
          {/* Bouton Se connecter */}
          <PrimaryButton
            onClick={handleLogin}
            disabled={!identifierFilled || !password}
            loading={logging}
          >
            {logging ? t('login.submitting') : t('login.submit')}
          </PrimaryButton>
        </div>

        {/* Séparateur Ou */}
        <div className="my-3 w-full">
          <Divider label={t('login.or')} className="text-[#404040] dark:text-gray-400 font-inter text-[12px] font-normal leading-[16px]" />
        </div>

        {/* Bouton Google */}
        <div className="w-full">
          <SocialButton
            provider="google"
            onClick={handleGoogleLogin}
            disabled={googleLoading}
            className="w-full h-[40px] rounded-full font-inter text-[14px]"
          >
            {googleLoading ? t('login.googleLoading') : t('login.google')}
          </SocialButton>
        </div>
        
        </div>

        {/* Bas de page */}
        <div className="flex flex-col justify-end w-full mt-6 pb-8 gap-2">

          <div className="w-full h-px bg-[#D4D4D4] mt-2 mb-2 hidden" />

          {/* "Vous êtes nouveau ?" */}
          <div className="flex items-center justify-center gap-[4px] sm:gap-[8px] w-full mt-2 text-center whitespace-nowrap overflow-hidden text-ellipsis">
            <span className="font-inter text-[13px] font-normal text-[#56514F] dark:text-gray-300 leading-[20px]">
              {t('login.newUser')}
            </span>
            <button
              onClick={onSignup}
              className="font-inter text-[13px] font-medium leading-[20px] text-[#FF991C] underline focus:outline-none hover:opacity-75"
            >
              {t('login.signUp')}
            </button>
          </div>

          <div className="w-full h-[1px] bg-[#D4D4D4] dark:bg-[#2A2A2A] mb-2" />

          {/* Mentions légales */}
          <div className="w-full text-center flex flex-wrap justify-center gap-x-[3px]">
            <span className="font-inter text-[11px] font-normal leading-[16px] text-[#766F6E] dark:text-gray-400">
              {t('login.terms')}
            </span>
            <span
              onClick={() => nav('/terms')}
              className="font-inter text-[11px] font-normal leading-[16px] text-[#FF991C] cursor-pointer hover:opacity-75"
            >
              {t('login.termsLink')}
            </span>
            <span className="font-inter text-[11px] font-normal leading-[16px] text-[#766F6E] dark:text-gray-400">
              {t('login.and')}
            </span>
            <span
              onClick={() => nav('/privacy')}
              className="font-inter text-[11px] font-normal leading-[16px] text-[#FF991C] cursor-pointer hover:opacity-75"
            >
              {t('login.privacyLink')}
            </span>
          </div>
        </div>

      </div>
    </div>
  )
}
