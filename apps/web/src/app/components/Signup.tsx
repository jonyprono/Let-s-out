import { useState, useRef, useEffect } from 'react'
import { postAuthPath } from '@/lib/return-to'
import { interestLabel } from '@/lib/interests'
import { useNavigate, useLocation } from 'react-router'
import {
  ViewIcon,
  ViewOffSlashIcon,
  Tick01Icon,
  Location01Icon,
  Cancel01Icon,
  RefreshIcon,
  Camera01Icon,
  UserIcon,
} from 'hugeicons-react'
import { BackButton } from '@/components/ui/BackButton';
import {
  useSendOtp,
  useRegister,
  useCheckTarget,
  useCheckOtp,
  useGoogleSignIn,
} from '@/features/auth/hooks/useAuth'
import { toast } from 'sonner'
import {
  RecaptchaVerifier,
  signInWithPhoneNumber,
  ConfirmationResult,
  GoogleAuthProvider,
  signInWithPopup,
} from 'firebase/auth'
import { auth } from '@/lib/firebase'
import { apiClient } from '@/lib/api-client'
import { Capacitor } from '@capacitor/core'
import { FirebaseAuthentication } from '@capacitor-firebase/authentication'
import { useAuthStore } from '@/stores/auth.store'

declare global {
  interface Window {
    recaptchaVerifier: any
  }
}

interface SignupProps {
  onBack: () => void
}

import { COUNTRIES, Country } from '@/lib/countries'
import { usePhoneFormatter } from '@/lib/usePhoneFormatter'
import { PhoneInputField } from '@/components/shared/PhoneInputField'
import { CategoryChip } from '@/components/shared/CategoryChip'
import { PrimaryButton } from '@/components/shared/PrimaryButton'
import { Input } from '@/components/ui/input'
import { AuthMethodTabs, AuthMethod, isValidEmail } from '@/components/shared/AuthMethodTabs'
import { SocialButton } from '@/components/ui/social-button'
import { Divider } from '@/components/ui/divider'
import { useSignupIntroStore, hasCompletedSignupIntro } from '@/stores/signup-intro.store'
import { ProgressBar } from '@/components/ui/progress-bar'
import { otpLogger, googleAuthLogger } from '@/lib/auth-logger'
import { useTranslation } from 'react-i18next'
import { requestNativeSmsCode, phoneSmsErrorKey, confirmNativeSmsCode, phoneSmsVerifyErrorKey, setFirebaseSmsLanguage } from '@/lib/phone-sms'
import { useNativeAutoVerification } from '@/lib/use-native-auto-verification'

const INTERESTS_LIST = [
  'Social',
  'Art & Culture',
  'Bien-être & Santé',
  'Technologie',
  'Science & Education',
  'Voyages',
  'Lifestyle',
  'Tourisme',
  'Jeux vidéos & jeux de société',
  'Concerts & festivals',
  'Sport',
  'Musique',
  'Gastronomie',
  'Nightlife & Fêtes',
  'Shopping',
  'Cinéma & Séries',
  'Réseautage professionnel',
]

/** 1re étape de profil après l'OTP (les étapes 3 et 4 sont dans le parcours d'accueil) */
const FIRST_PROFILE_STEP = 5

function formatPhone(code: string, local: string) {
  const digits = local.replace(/\s+/g, '')
  const grouped = digits.match(/.{1,2}/g)?.join(' ') || digits
  return `${code} ${grouped}`
}

function validatePhone(code: string, phone: string) {
  const cleanPhone = phone.replace(/\s+/g, '')
  if (code === '+229') return /^01\d{8}$/.test(cleanPhone)
  if (code === '+225' || code === '+234') return /^\d{10,11}$/.test(cleanPhone)
  if (code === '+228' || code === '+221') return /^\d{8,9}$/.test(cleanPhone)
  return /^\d{8,15}$/.test(cleanPhone)
}


export function Signup({ onBack }: SignupProps) {
  const { t } = useTranslation()
  const nav = useNavigate()
  const location = useLocation()
  const queryParams = new URLSearchParams(location.search)
  const isGoogleMode = queryParams.get('mode') === 'google'

  // Steps: 1=phone, 2=otp, 5=city, 6=interests, 7=photo+cgu (google) or 7=password (normal)
  // Les anciennes étapes 3 (nom) et 4 (date de naissance) sont désormais saisies dans le
  // parcours d'accueil (features/auth/signup-intro) : elles ne sont plus redemandées ici.
  const [step, setStep] = useState(isGoogleMode ? FIRST_PROFILE_STEP : 1)

  // Réponses du parcours d'accueil (prénom, nom, date de naissance, genre)
  const intro = useSignupIntroStore()

  // Avoid blank screen if mode=google is set after initial mount
  useEffect(() => {
    if (isGoogleMode && step < FIRST_PROFILE_STEP) {
      setStep(FIRST_PROFILE_STEP)
    }
  }, [isGoogleMode, step])

  // Sécurité : sans parcours d'accueil complet, retour au parcours (normalement déjà géré par la route)
  useEffect(() => {
    if (!isGoogleMode && !hasCompletedSignupIntro(intro)) nav('/signup?step=1', { replace: true })
  }, [isGoogleMode, intro, nav])

  // Step 1 – Méthode : E-mail (1re position, par défaut) ou Téléphone (2e)
  const [method, setMethod] = useState<AuthMethod>('email')
  const [email, setEmail] = useState('')

  // Step 1 – Phone
  const [country, setCountry] = useState<Country>(COUNTRIES[0])
  const {
    displayValue: phoneDisplay,
    rawValue: phone,
    handleChange: handlePhoneChange,
    reset: resetPhone,
  } = usePhoneFormatter()
  const [currentChannel, setCurrentChannel] = useState<'sms' | 'whatsapp' | ''>('')

  // Step 2 – OTP (6 digits — Firebase requires 6)
  const OTP_LENGTH = 6
  const [otp, setOtp] = useState(Array(OTP_LENGTH).fill(''))
  const [countdown, setCountdown] = useState(0)
  const otpRefs = useRef<(HTMLInputElement | null)[]>([])

  // Step 5 – City
  const [city, setCity] = useState('')
  const [citySuggestions, setCitySuggestions] = useState<{ label: string }[]>([])
  const [showCitySuggestions, setShowCitySuggestions] = useState(false)
  const [citySearching, setCitySearching] = useState(false)

  // Step 6 – Interests
  const [interests, setInterests] = useState<string[]>([])

  // Step 7 (Google mode) – Profile photo + terms
  const [profilePhoto, setProfilePhoto] = useState('')
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false)
  const profilePhotoInputRef = useRef<HTMLInputElement>(null)

  // Step 7 – Password (non-Google)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [acceptedTerms, setAcceptedTerms] = useState(false)

  // Firebase
  const [confirmationResult, setConfirmationResult] = useState<ConfirmationResult | null>(null)
  const [nativeVerificationId, setNativeVerificationId] = useState<string>('')
  const [idToken, setIdToken] = useState<string>('')
  const [isFirebaseSending, setIsFirebaseSending] = useState(false)
  const [isFirebaseVerifying, setIsFirebaseVerifying] = useState(false)
  // Tracks exactly which channel sent the LAST code — prevents stale Firebase session from
  // intercepting a verification that should go through the backend (the root cause of OTP bugs)
  const [lastCodeVia, setLastCodeVia] = useState<'firebase' | 'backend' | null>(null)

  const { mutate: checkTarget, isPending: checkingTarget } = useCheckTarget()
  const { mutate: sendOtp, isPending: sendingOtp } = useSendOtp()
  const { mutate: register, isPending: registering } = useRegister()
  const { mutate: checkOtp, isPending: checkingOtp } = useCheckOtp()
  const { mutate: googleSignIn } = useGoogleSignIn()
  const [googleLoading, setGoogleLoading] = useState(false)

  const handlePhotoUpload = async (file: File) => {
    if (!file) return
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp']
    if (!allowedTypes.includes(file.type)) {
      toast.error('Format non supporté. Utilisez JPG, PNG ou WebP.')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error('Image trop grande (max 5 Mo).')
      return
    }
    setIsUploadingPhoto(true)
    try {
      // Utiliser apiClient (Axios) qui résout l'URL correcte sur tous les environnements
      // (web, Capacitor Android/iOS, production) via son intercepteur interne
      const formData = new FormData()
      formData.append('file', file)
      const { data } = await apiClient.post('/chat/upload', formData)
      setProfilePhoto(data.url)
      toast.success('Photo ajoutée !')
    } catch (e: any) {
      toast.error(e?.response?.data?.error || e.message || "Erreur lors de l'upload")
    } finally {
      setIsUploadingPhoto(false)
    }
  }


  const handleGoogleSignup = async () => {
    try {
      setGoogleLoading(true)
      let idToken = ''
      let email = ''

      const platform = Capacitor.isNativePlatform() ? 'native' : 'web'
      googleAuthLogger.start(platform)

      if (Capacitor.isNativePlatform()) {
        googleAuthLogger.nativeSignInAttempt()
        const result = await FirebaseAuthentication.signInWithGoogle()
        googleAuthLogger.nativeSignInResult(result.user?.email ?? undefined)
        if (!result.user?.email) {
          toast.error(t('login.errorGoogle'))
          return
        }
        googleAuthLogger.nativeGetIdToken()
        const tokenResult = await FirebaseAuthentication.getIdToken()
        googleAuthLogger.nativeIdTokenResult(!!tokenResult.token)
        if (!tokenResult.token) {
          toast.error(t('login.errorToken'))
          return
        }
        idToken = tokenResult.token
        email = result.user.email
      } else {
        googleAuthLogger.webSignInAttempt()
        const provider = new GoogleAuthProvider()
        provider.setCustomParameters({
          prompt: 'select_account consent'
        })
        const result = await signInWithPopup(auth, provider)
        idToken = await result.user.getIdToken()
        email = result.user.email || ''
        googleAuthLogger.webSignInResult(email)
      }

      if (idToken && email) {
        googleAuthLogger.backendCallStart(email)
        // Navigation gérée par useGoogleSignIn : compte existant → /home ;
        // nouvel e-mail → /auth/google/complete avec les réponses du parcours d'accueil.
        googleSignIn({ idToken, email, intent: 'signup' }, {
          onSuccess: (res: any) => {
            googleAuthLogger.backendCallSuccess(res?.data?.user?.id)
          },
          onError: (err: unknown) => googleAuthLogger.backendCallError(err),
        })
      }
    } catch (err: any) {
      googleAuthLogger.error('handleGoogleSignup', err)
      if (err?.code !== 'auth/popup-closed-by-user' && err?.message?.indexOf('canceled') === -1) {
        toast.error(t('login.errorGoogle'))
      }
    } finally {
      setGoogleLoading(false)
    }
  }

  const fullPhone = `${country.code}${phone.replace(/\s+/g, '')}`
  const normalizedEmail = email.trim().toLowerCase()
  /** Identifiant envoyé au serveur (OTP, vérification, inscription) selon la méthode choisie. */
  const target = method === 'email' ? normalizedEmail : fullPhone

  useEffect(() => {
    if (countdown <= 0) return
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000)
    return () => clearTimeout(timer)
  }, [countdown])

  /* ── City autocomplete — Nominatim ── */
  useEffect(() => {
    if (!city || city.length < 1) {
      setCitySuggestions([])
      setShowCitySuggestions(false)
      return
    }
    const timer = setTimeout(async () => {
      setCitySearching(true)
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(city)}&format=json&limit=7&addressdetails=1&featuretype=city`,
          { headers: { 'Accept-Language': 'fr', 'User-Agent': 'LetsOutApp/1.0' } }
        )
        const data = await res.json()
        const seen = new Set<string>()
        const results = (data as any[])
          .map((item: any) => {
            const name =
              item.address?.city ||
              item.address?.town ||
              item.address?.village ||
              item.address?.municipality ||
              item.name
            const cc = (item.address?.country_code ?? '').toUpperCase()
            return name ? `${name}, ${cc}` : null
          })
          .filter((v): v is string => !!v && !seen.has(v) && !!seen.add(v))
          .slice(0, 5)
          .map((label) => ({ label }))
        setCitySuggestions(results)
        setShowCitySuggestions(results.length > 0)
      } catch {
        setCitySuggestions([])
      } finally {
        setCitySearching(false)
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [city])

  // ── Navigation ─────────────────────────────────────────────────
  /** Envoie (ou renvoie) le code de vérification par e-mail — toujours via le backend (Resend). */
  const sendEmailCode = (onSent: () => void) => {
    // Aucun état Firebase ne doit intercepter la vérification d'un code reçu par e-mail
    setConfirmationResult(null)
    setNativeVerificationId('')
    setIdToken('')
    setLastCodeVia('backend')
    sendOtp({ target: normalizedEmail, type: 'email' }, {
      onSuccess: onSent,
      onError: (e: any) => {
        if (e?.response?.status === 429) toast.error(t('signup.errorTooManyAttempts'))
        else toast.error(t('signup.errorSendEmail'))
      },
    })
  }

  // Verrou anti double-soumission (bouton + touche Entrée) de la vérification Firebase
  const verifyingRef = useRef(false)
  // Option B : jeton d'une validation automatique Android, utilisé seulement quand l'utilisateur
  // appuie sur « Suivant » (aucun changement d'étape automatique)
  const [preVerifiedToken, setPreVerifiedToken] = useState('')

  // Android : le SMS peut être lu et validé automatiquement PENDANT l'écran de saisie du code (le
  // code est alors consommé côté natif) → cases remplies, jeton gardé ; l'utilisateur confirme.
  useNativeAutoVerification(step === 2 && method !== 'email' && lastCodeVia === 'firebase', {
    isBusy: () => verifyingRef.current,
    onAutoVerified: ({ idToken: token, smsCode }) => {
      setPreVerifiedToken(token)
      if (smsCode) setOtp(smsCode.split(''))
      toast.success(t('phoneAuth.autoVerified'))
    },
  })

  const handleNext = async () => {
    if (step === 1 && method === 'email') {
      if (!normalizedEmail) return
      if (!isValidEmail(normalizedEmail)) return toast.error(t('signup.errorInvalidEmail'))
      const goToOtp = () => { setStep(2); setCountdown(59); setTimeout(() => otpRefs.current[0]?.focus(), 100) }
      checkTarget({ target: normalizedEmail }, {
        onSuccess: ({ data }) => {
          if (data.exists) toast.error(t('signup.errorEmailExists'))
          else sendEmailCode(goToOtp)
        },
        // Même comportement que le parcours téléphone : si la vérification échoue, on tente l'envoi
        onError: () => sendEmailCode(goToOtp),
      })
      return
    }
    if (step === 1) {
      if (!phone.trim()) return
      if (!currentChannel) {
        toast.error(t('signup.errorSelectChannel'))
        return
      }
      const phoneValid = validatePhone(country.code, phone)
      otpLogger.phoneValidation(phoneValid, country.code)
      if (!phoneValid) {
        return toast.error(
          country.code === '+229'
            ? t('signup.errorBenin')
            : t('signup.errorPhone')
        )
      }
      const triggerOtpSend = async () => {
        if (currentChannel === 'sms') {
          try {
            setIsFirebaseSending(true); setPreVerifiedToken('')
            otpLogger.sendStart(fullPhone, 'sms')
            if (Capacitor.isNativePlatform()) {
              otpLogger.sendRequest('sms')
              // Attend la vraie issue de l'envoi (code envoyé / validé / échec) : un échec lève une erreur
              const res = await requestNativeSmsCode(fullPhone)
              if (res.kind === 'autoVerified') {
                otpLogger.sendSuccess('sms', 'Numéro validé automatiquement')
                setLastCodeVia('firebase')
                if (res.smsCode) {
                  // SMS lu par Android : écran du code pré-rempli, l'utilisateur confirme avec « Suivant »
                  setPreVerifiedToken(res.idToken); setOtp(res.smsCode.split('')); setStep(2); setCountdown(59)
                  toast.success(t('phoneAuth.autoVerified'))
                } else {
                  // Validation instantanée sans SMS : aucun code à afficher
                  setIdToken(res.idToken); setStep(FIRST_PROFILE_STEP)
                }
                return
              }
              otpLogger.sendSuccess('sms', `verificationId reçu: ${res.verificationId.slice(0, 20)}...`)
              setNativeVerificationId(res.verificationId)
              setLastCodeVia('firebase')
              setStep(2); setCountdown(59)
              setTimeout(() => otpRefs.current[0]?.focus(), 100)
            } else {
              if (!window.recaptchaVerifier) {
                window.recaptchaVerifier = new RecaptchaVerifier(auth, 'recaptcha-container', { size: 'invisible' })
              }
              otpLogger.sendRequest('sms')
              await setFirebaseSmsLanguage() // SMS dans la langue de l'app
              const confirmation = await signInWithPhoneNumber(auth, fullPhone, window.recaptchaVerifier)
              otpLogger.sendSuccess('sms', 'Confirmation Firebase Web reçue')
              setConfirmationResult(confirmation)
              setLastCodeVia('firebase')
              setStep(2); setCountdown(59)
              setTimeout(() => otpRefs.current[0]?.focus(), 100)
            }
          } catch (err: unknown) {
            otpLogger.sendError(err)
            // Message clair (traduit) à la place du texte technique de Firebase
            const reason = t(phoneSmsErrorKey(err))
            if (!Capacitor.isNativePlatform() && window.recaptchaVerifier) { try { window.recaptchaVerifier.clear() } catch {} window.recaptchaVerifier = undefined }
            // CRITICAL: Clear ALL Firebase state before falling back to backend
            // Leaving stale nativeVerificationId or confirmationResult would cause
            // the verification step to use Firebase even though code came from backend
            setConfirmationResult(null)
            setNativeVerificationId('')
            setLastCodeVia('backend')
            // Secours : le serveur n'envoie pas de SMS lui-même → code envoyé par WhatsApp
            otpLogger.sendRequest('whatsapp')
            sendOtp({ target: fullPhone, type: 'phone', channel: 'whatsapp' }, {
              onSuccess: () => {
                otpLogger.sendSuccess('whatsapp', 'Secours : code envoyé par WhatsApp')
                toast.info(t('phoneAuth.fallbackWhatsapp', { reason }))
                setStep(2); setCountdown(59); setTimeout(() => otpRefs.current[0]?.focus(), 100)
              },
              onError: (e: any) => {
                otpLogger.sendError(e)
                if (e?.response?.status === 429) toast.error(t('phoneAuth.reasonTooMany'))
                else toast.error(t('phoneAuth.fallbackFailed', { reason }))
              },
            })
          } finally { setIsFirebaseSending(false) }
        } else {
          // WhatsApp OTP — always backend
          otpLogger.sendStart(fullPhone, 'whatsapp')
          otpLogger.sendRequest('whatsapp')
          setLastCodeVia('backend')
          sendOtp({ target: fullPhone, type: 'phone', channel: 'whatsapp' }, {
            onSuccess: () => {
              otpLogger.sendSuccess('whatsapp', 'OTP WhatsApp envoyé avec succès')
              setStep(2); setCountdown(59); setTimeout(() => otpRefs.current[0]?.focus(), 100)
            },
            onError: (e: any) => {
              otpLogger.sendError(e)
              if (e?.response?.status === 429) toast.error('Trop de tentatives.')
              else toast.error(e?.response?.data?.message || "Erreur d'envoi")
            },
          })
        }
      }

      checkTarget({ target: fullPhone }, {
        onSuccess: async ({ data }) => {
          if (data.exists) {
            toast.error('Numéro ou mot de passe incorrect. Veuillez vous connecter.')
          } else {
            triggerOtpSend()
          }
        },
        onError: () => {
          // If checkTarget fails (e.g. 404 Not Found), it means the user doesn't exist, which is good for signup!
          triggerOtpSend()
        },
      })
    } else if (step === 2) {
      const codeStr = otp.join('')
      if (codeStr.length < OTP_LENGTH) return
      otpLogger.verifyStart(target)
      // Use lastCodeVia to determine the EXACT path — prevents stale Firebase session
      // from hijacking a verification that should go to backend (the OTP bug root cause)
      // Numéro déjà validé automatiquement par Android : « Suivant » avance sans reconfirmer le code
      if (lastCodeVia === 'firebase' && preVerifiedToken) {
        otpLogger.verifySuccess()
        setIdToken(preVerifiedToken)
        setStep(FIRST_PROFILE_STEP)
        return
      }
      const useFirebasePath = lastCodeVia === 'firebase' && (confirmationResult || nativeVerificationId)
      if (useFirebasePath) {
        if (verifyingRef.current) return
        verifyingRef.current = true
        setIsFirebaseVerifying(true)
        try {
          otpLogger.verifyRequest()
          if (Capacitor.isNativePlatform() && nativeVerificationId) {
            // Accepte aussi le cas où Android a déjà validé (et consommé) ce code automatiquement
            const token = await confirmNativeSmsCode(nativeVerificationId, codeStr, fullPhone)
            setIdToken(token)
            otpLogger.verifySuccess()
            setStep(FIRST_PROFILE_STEP)
          } else if (confirmationResult) {
            const result = await confirmationResult.confirm(codeStr)
            const token = await result.user.getIdToken()
            otpLogger.verifySuccess()
            setIdToken(token); setStep(FIRST_PROFILE_STEP)
          }
        } catch (err: unknown) {
          // Vrai code/message Firebase journalisé ; message distinct code faux / code expiré
          otpLogger.verifyError(err)
          toast.error(t(phoneSmsVerifyErrorKey(err)))
        }
        finally { verifyingRef.current = false; setIsFirebaseVerifying(false) }
      } else {
        // Vérification via backend (WhatsApp, fallback SMS, ou lastCodeVia=backend)
        otpLogger.verifyRequest()
        checkOtp({ target, code: codeStr }, {
          onSuccess: () => { otpLogger.verifySuccess(); setStep(FIRST_PROFILE_STEP) },
          onError: (err: unknown) => { otpLogger.verifyError(err); toast.error(t('signup.errorOtp')) },
        })
      }
    } else if (step === 6) {
      // Step 6 is always Interests — move to next step regardless of mode
      setStep((s) => s + 1)
    } else if (step === 7) {
      if (isGoogleMode) {
        // Google mode step 7: photo + CGU → finalize account
        if (!acceptedTerms) {
          toast.error(t('signup.step7TermsRequired') || "Veuillez accepter les conditions d'utilisation")
          return
        }
        setIsFirebaseVerifying(true)
        try {
          // Prénom, nom, date de naissance et genre sont déjà enregistrés par /auth/google/complete
          const profileData: any = { interests }
          if (city) profileData.city = city
          if (profilePhoto) profileData.avatarUrl = profilePhoto
          await apiClient.patch('/users/me/profile', profileData)
          // Recharger le profil depuis l'API pour mettre à jour le store (avatarUrl, etc.)
          await useAuthStore.getState().refreshUser()
          localStorage.setItem('letsout_onboarding_done', 'true')
          localStorage.removeItem('pending_google_signup')
          nav(postAuthPath())
        } catch (e: any) {
          toast.error(e?.response?.data?.error || t('signup.errorSaving'))
        } finally {
          setIsFirebaseVerifying(false)
        }
      } else {
        // Normal mode step 7: password → register
        const isFirebaseFlow = currentChannel === 'sms' && (!!idToken || !!nativeVerificationId)
        if (!intro.birthDate || !intro.gender) { nav('/signup?step=1', { replace: true }); return }
        const usernameBase = intro.firstName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'outster'
        register({
          target,
          code: isFirebaseFlow ? undefined : otp.join(''),
          idToken: isFirebaseFlow ? idToken : undefined,
          username: `${usernameBase.padEnd(3, '0').slice(0, 24)}_${Math.floor(Math.random() * 9999)}`,
          // R\u00e9ponses du parcours d'accueil \u2014 le serveur rev\u00e9rifie tout (\u00e2ge MIN_SIGNUP_AGE compris)
          firstName: intro.firstName,
          lastName: intro.lastName,
          birthDate: intro.birthDate,
          gender: intro.gender,
          password,
        }, {
          onSuccess: async () => {
            // Inscription r\u00e9ussie : les r\u00e9ponses du parcours d'accueil ne sont plus utiles
            useSignupIntroStore.getState().reset()
            try {
              const profileData: any = { interests }
              if (city) profileData.city = city
              await apiClient.patch('/users/me/profile', profileData)
            } catch (e) { console.error('Background updates error:', e) }
            finally { localStorage.setItem('letsout_onboarding_done', 'true'); nav(postAuthPath()) }
          },
          onError: (e: any) => {
            const msg = e.response?.data?.error || ''
            const code = e.response?.data?.code
            if (e.response?.status === 403 && code === 'UNDERAGE') {
              useSignupIntroStore.getState().markUnderage()
              nav('/signup?step=2&underage=1', { replace: true })
            }
            else if (['INVALID_DATE', 'FUTURE_DATE', 'TOO_OLD'].includes(code)) { toast.error(msg); nav('/signup?step=2') }
            else if (msg.includes('exists') || msg.includes('USER_ALREADY_EXISTS')) toast.error(t('signup.errorExists'))
            else if (msg.includes('OTP') || msg.includes('code') || msg.includes('expiré')) { toast.error(t('signup.errorCodeExpired')); setStep(1) }
            else if (e.message === 'Network Error') toast.error(t('signup.errorNetwork'))
            else toast.error(t('signup.errorRegistration'))
          },
        })
      }
    } else {
      setStep((s) => s + 1)
    }
  }

  const handlePrev = () => {
    if (step === 1) onBack()
    // Après l'OTP (étape 2), la 1re étape de profil est la 5 (3 et 4 sont dans le parcours d'accueil)
    else if (step === FIRST_PROFILE_STEP) setStep(2)
    else setStep((s) => s - 1)
  }

  // Mode Google : le compte existe déjà à l'étape 5 → pas de retour possible avant
  const canGoBack = !(isGoogleMode && step === FIRST_PROFILE_STEP)

  // Progression affichée sans trou (les étapes 3 et 4 n'existent plus ici)
  const visibleSteps = isGoogleMode ? [5, 6, 7] : [1, 2, 5, 6, 7]
  const progressIndex = Math.max(visibleSteps.indexOf(step), 0) + 1

  const handleOtpChange = (i: number, v: string) => {
    if (!/^\d*$/.test(v)) return
    const next = [...otp]; next[i] = v.slice(-1); setOtp(next)
    if (v && i < OTP_LENGTH - 1) otpRefs.current[i + 1]?.focus()
  }
  const handleOtpKey = (i: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otp[i] && i > 0) otpRefs.current[i - 1]?.focus()
  }
  const handleOtpPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, OTP_LENGTH)
    if (!pasted) return
    e.preventDefault()
    const next = [...otp]
    pasted.split('').forEach((ch, idx) => { next[idx] = ch })
    setOtp(next)
    const focusIdx = Math.min(pasted.length, OTP_LENGTH - 1)
    otpRefs.current[focusIdx]?.focus()
  }

  const handleResend = async () => {
    if (countdown > 0) return
    setOtp(Array(OTP_LENGTH).fill(''))
    if (method === 'email') {
      sendEmailCode(() => {
        setCountdown(59)
        toast.success(t('signup.successResendAlt'))
        setTimeout(() => otpRefs.current[0]?.focus(), 100)
      })
      return
    }
    try {
      setIsFirebaseSending(true); setPreVerifiedToken('')

      if (currentChannel === 'whatsapp') {
        otpLogger.sendStart(fullPhone, 'whatsapp')
        otpLogger.sendRequest('whatsapp')
        setLastCodeVia('backend')
        sendOtp({ target: fullPhone, type: 'phone', channel: 'whatsapp' }, {
          onSuccess: () => {
            otpLogger.sendSuccess('whatsapp', 'OTP WhatsApp renvoyé avec succès')
            setCountdown(59)
            toast.success(t('signup.successResendAlt') || 'Code renvoyé')
            setTimeout(() => otpRefs.current[0]?.focus(), 100)
          },
          onError: (e: any) => {
            otpLogger.sendError(e)
            if (e?.response?.status === 429) toast.error('Trop de tentatives.')
            else toast.error(e?.response?.data?.message || t('signup.errorResend'))
          },
        })
        return
      }

      otpLogger.sendStart(fullPhone, 'sms')
      if (Capacitor.isNativePlatform()) {
        otpLogger.sendRequest('sms')
        const res = await requestNativeSmsCode(fullPhone)
        if (res.kind === 'autoVerified') {
          setLastCodeVia('firebase')
          if (res.smsCode) {
            setPreVerifiedToken(res.idToken); setOtp(res.smsCode.split('')); setCountdown(59)
            toast.success(t('phoneAuth.autoVerified'))
          } else {
            setIdToken(res.idToken); setStep(FIRST_PROFILE_STEP)
          }
          return
        }
        otpLogger.sendSuccess('sms', `[Resend] verificationId: ${res.verificationId.slice(0, 20)}...`)
        setNativeVerificationId(res.verificationId)
        setLastCodeVia('firebase')
        setCountdown(59)
        toast.success(t('signup.successResend'))
        setTimeout(() => otpRefs.current[0]?.focus(), 100)
      } else {
        if (!window.recaptchaVerifier) {
          window.recaptchaVerifier = new RecaptchaVerifier(auth, 'recaptcha-container', { size: 'invisible' })
        }
        otpLogger.sendRequest('sms')
        await setFirebaseSmsLanguage() // SMS dans la langue de l'app
        const confirmation = await signInWithPhoneNumber(auth, fullPhone, window.recaptchaVerifier)
        otpLogger.sendSuccess('sms', '[Resend] Confirmation Firebase Web')
        setConfirmationResult(confirmation)
        setLastCodeVia('firebase')
        setCountdown(59)
        toast.success(t('signup.successResend'))
        setTimeout(() => otpRefs.current[0]?.focus(), 100)
      }
    } catch (err: unknown) {
      otpLogger.sendError(err)
      const reason = t(phoneSmsErrorKey(err))
      if (!Capacitor.isNativePlatform() && window.recaptchaVerifier) {
        try { window.recaptchaVerifier.clear() } catch {}
        window.recaptchaVerifier = undefined
      }
      // CRITICAL: Clear ALL Firebase state — same fix as triggerOtpSend fallback
      setConfirmationResult(null)
      setNativeVerificationId('')
      setLastCodeVia('backend')
      otpLogger.sendRequest('whatsapp')
      sendOtp({ target: fullPhone, type: 'phone', channel: 'whatsapp' }, {
        onSuccess: () => {
          otpLogger.sendSuccess('whatsapp', '[Resend fallback] WhatsApp')
          setCountdown(59)
          toast.info(t('phoneAuth.fallbackWhatsapp', { reason }))
          setTimeout(() => otpRefs.current[0]?.focus(), 100)
        },
        onError: (e: unknown) => {
          otpLogger.sendError(e)
          toast.error(t('phoneAuth.fallbackFailed', { reason }))
        },
      })
    } finally {
      setIsFirebaseSending(false)
    }
  }

  const toggleInterest = (interest: string) => {
    setInterests((prev) =>
      prev.includes(interest) ? prev.filter((i) => i !== interest) : [...prev, interest]
    )
  }

  const pwdLength = password.length >= 6
  const hasLower = /[a-zà-ÿ]/.test(password)
  const hasUpper = /[A-ZÀ-Ÿ]/.test(password)
  const pwdNumber = /[0-9]/.test(password)
  const pwdMatch = password === confirmPassword && password.length > 0
  const isPwdValid = pwdLength && hasLower && hasUpper && pwdNumber && pwdMatch

  const isNextDisabled = () => {
    if (!isGoogleMode && step === 1 && method === 'email') return !normalizedEmail || sendingOtp || checkingTarget
    if (!isGoogleMode && step === 1) return !phone.trim() || !currentChannel || sendingOtp || checkingTarget || isFirebaseSending
    if (!isGoogleMode && step === 2) return otp.join('').length < OTP_LENGTH || isFirebaseVerifying || checkingOtp
    if (step === 5) return false
    if (step === 6) return interests.length === 0
    if (isGoogleMode && step === 7) return !acceptedTerms || isUploadingPhoto || isFirebaseVerifying
    if (!isGoogleMode && step === 7) return !isPwdValid || !acceptedTerms || registering
    return false
  }

  const isLoading = sendingOtp || registering || checkingTarget || isFirebaseSending || checkingOtp || isFirebaseVerifying || isUploadingPhoto

  const buttonLabel = (isGoogleMode && step === 7) || (!isGoogleMode && step === 7) ? t('signup.buttonJoin') : t('signup.buttonNext')

  return (
    <div className="w-full h-full flex flex-col flex-1 bg-white dark:bg-black text-gray-900 dark:text-white overflow-hidden relative">
      <div id="recaptcha-container" />

      {/* ── Header ─────────────────────────────────────── */}
      <div className="px-4 pt-5 pb-0 shrink-0">
        {/* Titre "Inscription" centré avec flèche retour */}
        <div className="flex items-center justify-center relative mb-3">
          {canGoBack && (
            <BackButton
              onClick={handlePrev}
              aria-label="Retour"
              className="absolute left-0 shrink-0"
            />
          )}
          <span className="font-poppins text-[15px] font-semibold text-gray-900 dark:text-white">
            {t('signup.title')}
          </span>
        </div>

        {/* Barre de progression orange fine — sous le header */}
        <ProgressBar value={progressIndex} max={visibleSteps.length} className="h-[3px] rounded-none" />
      </div>

      {/* ── Content ────────────────────────────────────── */}
      <div
        className="flex-1 px-5 pt-7 overflow-y-auto pb-4"
        style={{ scrollbarWidth: 'none' }}
      >

        {/* ── STEP 1: PHONE ── */}
        {!isGoogleMode && step === 1 && (
          <div>
            {/* Méthode d'inscription : E-mail (1re position) ou Téléphone (2e) */}
            <AuthMethodTabs
              value={method}
              onChange={setMethod}
              labels={{ email: t('signup.tabs.email'), phone: t('signup.tabs.phone') }}
              className="mb-6"
            />

            <h1 className="font-poppins font-semibold text-[22px] leading-[28px] text-gray-900 dark:text-white mb-2">
              {method === 'email' ? t('signup.step1EmailTitle') : t('signup.step1Title')}
            </h1>
            <p className="font-poppins text-[13px] leading-relaxed text-gray-500 dark:text-gray-400 mb-8">
              {method === 'email' ? t('signup.step1EmailSubtitle') : t('signup.step1Subtitle')}
            </p>

            {method === 'email' && (
              <>
                <label htmlFor="signup-email" className="font-poppins text-[13px] font-medium text-gray-500 dark:text-gray-400 mb-2 block">
                  {t('signup.emailLabel')}
                </label>
                <div className="mb-2">
                  <Input
                    id="signup-email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !isNextDisabled()) handleNext() }}
                    placeholder={t('signup.emailPlaceholder')}
                  />
                </div>
              </>
            )}

            {method === 'phone' && (<>
            <label className="font-poppins text-[13px] font-medium text-gray-500 dark:text-gray-400 mb-2 block">
              {t('signup.step1PhoneLabel')}
            </label>
            <div className="mb-8">
              <PhoneInputField
                country={country}
                onCountryChange={(c) => { setCountry(c); resetPhone() }}
                phoneDisplay={phoneDisplay}
                onPhoneChange={handlePhoneChange}
              />
            </div>

            <label className="font-poppins text-[13px] font-medium text-gray-500 dark:text-gray-400 mb-3 block">
              {t('signup.step1ChannelLabel')}
            </label>
            <div className="flex gap-3">
              {/* TODO: réactiver le bouton WhatsApp quand prêt 
                 (['SMS', 'Whatsapp'] as const)
              */}
              {(['SMS'] as const).map((ch) => {
                const val = ch.toLowerCase() as 'sms' | 'whatsapp'
                const isActive = currentChannel === val
                return (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => setCurrentChannel(val)}
                    className="flex-1 flex items-center justify-between px-4 h-[52px] rounded-[12px] border border-gray-200 dark:border-white/10 transition-colors gap-2 bg-white dark:bg-[#1A1A1A]"
                  >
                    <span className="flex-1 text-left font-poppins text-[15px] font-medium text-gray-900 dark:text-white">
                      {ch}
                    </span>
                    {/* Radio indicator */}
                    <div
                      className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                        isActive
                          ? 'border-[var(--brand-orange-500)]'
                          : 'border-gray-200 dark:border-white/10'
                      }`}
                    >
                      {isActive && (
                        <div className="w-2.5 h-2.5 rounded-full bg-[var(--brand-orange-500)]" />
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
            </>)}

            {/* Séparateur Ou */}
            <div className="my-6 w-full">
              <Divider label={t('login.or')} className="text-[#404040] dark:text-gray-400 font-inter text-[12px] font-normal leading-[16px]" />
            </div>

            {/* Bouton S'inscrire avec Google */}
            <div className="w-full">
              <SocialButton
                provider="google"
                onClick={handleGoogleSignup}
                disabled={googleLoading}
                className="w-full h-[46px] rounded-full font-inter text-[14px]"
              >
                {googleLoading ? t('login.googleLoading') : t('signup.google')}
              </SocialButton>
            </div>
          </div>
        )}

        {/* ── STEP 2: OTP ── */}
        {!isGoogleMode && step === 2 && (
          <div>
            <h1 className="font-poppins font-semibold text-[22px] leading-[28px] text-gray-900 dark:text-white mb-2">
              {t('signup.step2Title')}
            </h1>
            <p className="font-poppins text-[13px] leading-relaxed text-gray-500 dark:text-gray-400 mb-8">
              {method === 'email' ? (
                <>
                  <span>{t('signup.otpSentToEmail', { length: OTP_LENGTH })}</span>{' '}
                  <strong className="text-gray-900 dark:text-white break-all">
                    <span>{normalizedEmail}</span>
                  </strong>
                </>
              ) : (
                <>
                  {t('signup.step2Subtitle', { length: OTP_LENGTH, channel: currentChannel === 'whatsapp' ? 'WhatsApp' : 'SMS' })}{' '}
                  <strong className="text-gray-900 dark:text-white">
                    {formatPhone(country.code, phone)}
                  </strong>
                </>
              )}
            </p>

            {/* OTP boxes — same width for all */}
            <div
              className="grid gap-3 mb-6"
              style={{ gridTemplateColumns: `repeat(${OTP_LENGTH}, 1fr)` }}
            >
              {otp.map((d, i) => (
                <input
                  key={i}
                  ref={(el) => { otpRefs.current[i] = el }}
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={1}
                  value={d}
                  onChange={(e) => handleOtpChange(i, e.target.value)}
                  onKeyDown={(e) => handleOtpKey(i, e)}
                  onPaste={i === 0 ? handleOtpPaste : undefined}
                  className={`aspect-square w-full text-center font-poppins text-[24px] font-semibold rounded-[12px] border-2 outline-none transition-colors bg-white dark:bg-[#1A1A1A] text-gray-900 dark:text-white ${
                    d
                      ? 'border-[var(--brand-orange-500)]'
                      : 'border-gray-200 dark:border-white/10'
                  } focus:border-[var(--brand-orange-500)]`}
                />
              ))}
            </div>

            {/* Resend — design identique à ForgotPassword */}
            <div className="flex items-center gap-2 mb-6">
              <button
                onClick={handleResend}
                disabled={countdown > 0}
                className="flex items-center gap-1.5 font-poppins text-[13px] text-gray-500 dark:text-gray-400 disabled:opacity-50 transition-opacity"
              >
                <RefreshIcon className="w-4 h-4" strokeWidth={2} />
                {t('signup.resend')}
              </button>
              {countdown > 0 && (
                <span className="font-poppins text-[13px] text-gray-500 dark:text-gray-400">
                  {t('signup.resendIn')}{' '}
                  {String(Math.floor(countdown / 60)).padStart(2, '0')}:
                  {String(countdown % 60).padStart(2, '0')}
                </span>
              )}
            </div>

            {/* Option de secours Google si le code tarde */}
            <div className="pt-4 border-t border-gray-100 dark:border-white/10">
              <p className="font-poppins text-[12px] text-gray-500 dark:text-gray-400 mb-3 text-center">
                {t('signup.otpAlternative')}
              </p>
              <SocialButton
                provider="google"
                onClick={handleGoogleSignup}
                disabled={googleLoading}
                className="w-full h-[44px] rounded-full font-inter text-[13px]"
              >
                {googleLoading ? t('login.googleLoading') : t('signup.google')}
              </SocialButton>
            </div>
          </div>
        )}

        {/* Étapes 3 (nom) et 4 (date de naissance) : déplacées dans le parcours d'accueil
            features/auth/signup-intro — plus redemandées ici. */}

        {/* ── STEP 5: CITY ── */}
        {step === 5 && (
          <div>
            <h1 className="font-poppins font-semibold text-[22px] leading-[28px] text-gray-900 dark:text-white mb-2">
              {t('signup.step5Title')}
            </h1>
            <p className="font-poppins text-[13px] leading-relaxed text-gray-500 dark:text-gray-400 mb-8">
              {t('signup.step5Subtitle')}
            </p>

            <div className="relative">
              <Input
                type="text"
                value={city}
                onChange={(e) => {
                  setCity(e.target.value)
                  if (!e.target.value) {
                    setCitySuggestions([])
                    setShowCitySuggestions(false)
                  }
                }}
                onFocus={() => citySuggestions.length > 0 && setShowCitySuggestions(true)}
                placeholder={t('signup.step5CityPlaceholder')}
                leftIcon={
                  <Location01Icon size={18} strokeWidth={1.5} className="text-[var(--color-icon-secondary)]" />
                }
                icon={
                  city ? (
                    <button
                      type="button"
                      onClick={() => { setCity(''); setCitySuggestions([]); setShowCitySuggestions(false) }}
                      className="focus:outline-none text-[var(--color-icon-secondary)]"
                    >
                      <Cancel01Icon size={18} strokeWidth={1.5} />
                    </button>
                  ) : null
                }
              />

              {/* Dropdown suggestions */}
              {showCitySuggestions && citySuggestions.length > 0 && (
                <div className="absolute top-full left-0 right-0 mt-1 rounded-[16px] border border-gray-200 dark:border-white/10 shadow-lg z-50 overflow-hidden bg-white dark:bg-[#1A1A1A]">
                  {citySearching && (
                    <div className="px-4 py-3 font-poppins text-[13px] text-gray-500 dark:text-gray-400">
                      {t('signup.step5Searching')}
                    </div>
                  )}
                  {citySuggestions.map((s, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onMouseDown={() => {
                        setCity(s.label)
                        setCitySuggestions([])
                        setShowCitySuggestions(false)
                      }}
                      className="w-full flex items-center justify-start gap-3 px-4 py-3 text-left transition-colors hover:bg-[#FAFAFA] dark:hover:bg-[#222] active:bg-[#F2F2F2] dark:active:bg-[#2A2A2A]"
                      style={{
                        borderBottom: idx < citySuggestions.length - 1 ? '1px solid var(--border-default)' : 'none',
                      }}
                    >
                      <Location01Icon
                        width={16}
                        height={16}
                        strokeWidth={1.2}
                        className="text-[var(--color-icon-secondary)] shrink-0"
                      />
                      <span className="font-poppins text-[14px] text-gray-900 dark:text-white">
                        {s.label}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── STEP 6: INTERESTS ── */}
        {step === 6 && (
          <div>
            <h1 className="font-poppins font-semibold text-[22px] leading-[28px] text-gray-900 dark:text-white mb-2">
              {t('signup.step6Title')}
            </h1>
            <p className="font-poppins text-[13px] leading-relaxed text-gray-500 dark:text-gray-400 mb-8">
              {t('signup.step6Subtitle')}
            </p>
            <div className="flex flex-wrap gap-2.5">
              {INTERESTS_LIST.map((interest) => (
                <CategoryChip
                  key={interest}
                  label={interestLabel(t, interest)}
                  showIcon={false}
                  selected={interests.includes(interest)}
                  onClick={() => toggleInterest(interest)}
                />
              ))}
            </div>
          </div>
        )}

        {/* ── STEP 7 (GOOGLE MODE): PHOTO DE PROFIL + CGU ── */}
        {isGoogleMode && step === 7 && (
          <div>
            <h1 className="font-poppins font-semibold text-[22px] leading-[28px] text-gray-900 dark:text-white mb-2">
              Votre photo de profil
            </h1>
            <p className="font-poppins text-[13px] leading-relaxed text-gray-500 dark:text-gray-400 mb-8">
              Ajoutez une photo pour que la communauté vous reconnaisse. Vous pourrez la modifier plus tard.
            </p>

            {/* Avatar preview + upload */}
            <div className="flex flex-col items-center mb-8">
              <div
                className="w-[120px] h-[120px] rounded-full bg-gray-100 dark:bg-[#1A1A1A] border-2 border-dashed border-gray-200 dark:border-white/10 flex items-center justify-center mb-4 overflow-hidden relative cursor-pointer active:scale-95 transition-transform"
                onClick={() => !isUploadingPhoto && profilePhotoInputRef.current?.click()}
              >
                {isUploadingPhoto ? (
                  <div className="w-8 h-8 border-2 border-[var(--brand-orange-500)] border-t-transparent rounded-full animate-spin" />
                ) : profilePhoto ? (
                  <img src={profilePhoto} alt="Photo de profil" className="w-full h-full object-cover" />
                ) : (
                  <div className="flex flex-col items-center gap-1">
                    <UserIcon size={36} strokeWidth={1.2} className="text-gray-300 dark:text-gray-600" />
                    <Camera01Icon size={18} strokeWidth={1.5} className="text-gray-300 dark:text-gray-600" />
                  </div>
                )}
                {/* Camera overlay on hover quand photo déjà choisie */}
                {profilePhoto && !isUploadingPhoto && (
                  <div className="absolute inset-0 bg-black/30 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity">
                    <Camera01Icon size={28} strokeWidth={1.5} className="text-white" />
                  </div>
                )}
              </div>

              <input
                ref={profilePhotoInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) handlePhotoUpload(file)
                }}
              />

              <button
                type="button"
                onClick={() => !isUploadingPhoto && profilePhotoInputRef.current?.click()}
                disabled={isUploadingPhoto}
                className="font-poppins text-[13px] font-medium text-[var(--brand-orange-500)] bg-orange-50 dark:bg-orange-500/10 px-4 py-2 rounded-full transition-opacity active:scale-95 disabled:opacity-50"
              >
                {isUploadingPhoto ? 'Chargement...' : profilePhoto ? 'Changer la photo' : 'Choisir une photo'}
              </button>
              <p className="font-poppins text-[11px] text-gray-400 mt-2">
                {profilePhoto ? 'Appuyez pour modifier' : 'Vous pourrez la modifier plus tard'}
              </p>
            </div>
          </div>
        )}

        {/* ── STEP 7: PASSWORD (mode non-Google) ── */}
        {!isGoogleMode && step === 7 && (
          <div>
            <h1 className="font-poppins font-semibold text-[22px] leading-[28px] text-gray-900 dark:text-white mb-2">
              {t('signup.step7Title')}
            </h1>
            <p className="font-poppins text-[13px] leading-relaxed text-gray-500 dark:text-gray-400 mb-7">
              {t('signup.step7Subtitle')}
            </p>

            <div className="flex flex-col gap-5 mb-5">
              {/* Mot de passe */}
              <div>
                <label className="font-poppins text-[13px] font-medium text-gray-500 dark:text-gray-400 mb-2 block">
                  {t('signup.step7PasswordLabel')}
                </label>
                <Input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder=""
                  icon={
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="focus:outline-none text-[var(--color-icon-secondary)] hover:text-[var(--color-icon-primary)] transition-colors"
                    >
                      {showPassword
                        ? <ViewIcon size={20} strokeWidth={1.5} />
                        : <ViewOffSlashIcon size={20} strokeWidth={1.5} />}
                    </button>
                  }
                />
              </div>

              {/* Confirmer mot de passe */}
              <div>
                <label className="font-poppins text-[13px] font-medium text-gray-500 dark:text-gray-400 mb-2 block">
                  {t('signup.step7ConfirmLabel')}
                </label>
                <Input
                  type={showConfirmPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder=""
                  icon={
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      className="focus:outline-none text-[var(--color-icon-secondary)] hover:text-[var(--color-icon-primary)] transition-colors"
                    >
                      {showConfirmPassword
                        ? <ViewIcon size={20} strokeWidth={1.5} />
                        : <ViewOffSlashIcon size={20} strokeWidth={1.5} />}
                    </button>
                  }
                />
              </div>
            </div>

            {/* Critères de validation */}
            <div className="space-y-2 mb-2">
              {[
                { ok: pwdLength, label: t('signup.step7Rule1') },
                { ok: hasLower && hasUpper, label: t('signup.step7Rule2') },
                { ok: pwdNumber, label: t('signup.step7Rule3') },
              ].map(({ ok, label }) => (
                <div key={label} className="flex items-center gap-2">
                  <div
                    className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                      ok ? 'bg-[#34C759]' : 'bg-[#E0E0E0]'
                    }`}
                  >
                    {ok && <Tick01Icon width={10} height={10} strokeWidth={2.5} className="text-white" />}
                  </div>
                  <span
                    className={`font-poppins text-[12px] leading-[18px] ${
                      ok ? 'text-[#34C759]' : 'text-gray-500 dark:text-gray-400'
                    }`}
                  >
                    {label}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ── Bottom Area ─────────────────────────────────── */}
      <div 
        className="px-5 pt-3 mt-auto shrink-0 bg-white dark:bg-black"
        style={{ paddingBottom: 'max(2rem, calc(env(safe-area-inset-bottom, 0px) + 1.5rem))' }}
      >
        {/* CGU — à l'étape 7 quelle que soit le mode */}
        {step === 7 && (
          <div
            className="flex items-start gap-3 cursor-pointer mb-5"
            onClick={() => setAcceptedTerms(!acceptedTerms)}
          >
            <div
              className={`mt-0.5 w-5 h-5 rounded flex items-center justify-center shrink-0 border transition-colors ${
                acceptedTerms
                  ? 'bg-[var(--brand-orange-500)] border-[var(--brand-orange-500)]'
                  : 'border-gray-200 dark:border-white/10 bg-white dark:bg-[#1A1A1A]'
              }`}
            >
              {acceptedTerms && (
                <Tick01Icon width={16} height={16} strokeWidth={3.5} className="text-white" />
              )}
            </div>
            <span className="font-poppins text-[12px] leading-relaxed text-gray-500 dark:text-gray-400">
              {t('signup.step7TermsCheck')}{' '}
              <span className="text-[var(--brand-orange-500)] font-semibold">
                {t('signup.step7TermsLink')}
              </span>{' '}
              {t('signup.step7TermsOf')}
            </span>
          </div>
        )}

        <PrimaryButton
          onClick={handleNext}
          disabled={isNextDisabled()}
          loading={isLoading}
        >
          {buttonLabel}
        </PrimaryButton>
      </div>
    </div>
  )
}
