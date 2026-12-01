import { useState, useRef, useEffect } from 'react';
import i18n from '@/lib/i18n'
import { X, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { apiClient } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import { useSendOtp, useCheckOtp } from '@/features/auth/hooks/useAuth';
import { RecaptchaVerifier, signInWithPhoneNumber, ConfirmationResult } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import { Capacitor } from '@capacitor/core';
import { COUNTRIES, Country } from '@/lib/countries';
import { PhoneInputField } from '@/components/shared/PhoneInputField';
import { usePhoneFormatter } from '@/lib/usePhoneFormatter';
import { requestNativeSmsCode, phoneSmsErrorKey, confirmNativeSmsCode, phoneSmsVerifyErrorKey, setFirebaseSmsLanguage } from '@/lib/phone-sms'
import { useNativeAutoVerification } from '@/lib/use-native-auto-verification'

declare global {
  interface Window { recaptchaVerifier: any; }
}

interface Props {
  onClose: () => void;
}

export function EditPhoneModal({ onClose }: Props) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const refreshUser = useAuthStore((s) => s.refreshUser);

  const [step, setStep] = useState(1);
  const [country, setCountry] = useState<Country>(COUNTRIES[0]);
  const { displayValue: phoneDisplay, rawValue: phone, handleChange: handlePhoneChange, reset: resetPhone } = usePhoneFormatter();
  const [otp, setOtp] = useState(['', '', '', '', '', '']);
  const [countdown, setCountdown] = useState(0);
  const otpRefs = useRef<(HTMLInputElement | null)[]>([]);

  const { mutate: sendOtp, isPending: sendingOtp } = useSendOtp();
  const { mutate: checkOtp, isPending: checkingOtp } = useCheckOtp();
  const [isPatching, setIsPatching] = useState(false);
  const [confirmationResult, setConfirmationResult] = useState<ConfirmationResult | null>(null);
  const [nativeVerificationId, setNativeVerificationId] = useState<string>('');
  const [isFirebaseSending, setIsFirebaseSending] = useState(false);
  const [isFirebaseVerifying, setIsFirebaseVerifying] = useState(false);
  const [currentChannel, setCurrentChannel] = useState<'sms' | 'whatsapp'>('whatsapp');
  // Tracks exactly which channel sent the LAST code to prevent fallback hijacking
  const [lastCodeVia, setLastCodeVia] = useState<'firebase' | 'backend' | null>(null);

  // Build full phone exactly like Signup.tsx
  const fullPhone = `${country.code}${phone.replace(/\s+/g, '')}`;

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown(c => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const handleSendCode = async () => {
    if (!phone || phone.replace(/\s+/g, '').length < 6) {
      toast.error(t('editPhoneModal.veuillezEntrerUnNumeroDe'));
      return;
    }

    if (fullPhone === user?.phone) {
      toast.success(t('editPhoneModal.success') || t('editPhoneModal.numeroAJour'));
      onClose();
      return;
    }

    if (currentChannel === 'whatsapp') {
      setIsFirebaseSending(true); setPreVerifiedToken('');
      setLastCodeVia('backend');
      sendOtp({ target: fullPhone, type: 'phone', channel: 'whatsapp' }, {
        onSuccess: () => {
          setStep(2);
          setCountdown(59);
          setTimeout(() => otpRefs.current[0]?.focus(), 100);
          setIsFirebaseSending(false);
        },
        onError: (e: any) => {
          setIsFirebaseSending(false);
          toast.error(e?.response?.data?.message || t('editPhoneModal.erreurLorsDeLEnvoi'));
        }
      });
      return;
    }

    try {
      setIsFirebaseSending(true); setPreVerifiedToken('');
      if (window.recaptchaVerifier) {
        try { window.recaptchaVerifier.clear(); } catch {}
        window.recaptchaVerifier = undefined;
      }

      if (Capacitor.isNativePlatform()) {
        // Attend la vraie issue de l'envoi : un échec lève une erreur (→ secours ci-dessous)
        const res = await requestNativeSmsCode(fullPhone);
        if (res.kind === 'autoVerified') {
          setLastCodeVia('firebase');
          if (res.smsCode) {
            // SMS lu par Android : écran du code pré-rempli ; enregistrement au clic sur le bouton
            setPreVerifiedToken(res.idToken); setOtp(res.smsCode.split('')); setStep(2); setCountdown(59);
            toast.success(t('phoneAuth.autoVerified'));
          } else {
            // Validation instantanée sans SMS : aucun code à afficher, enregistrement direct
            void savePhoneAfterVerification({ idToken: res.idToken });
          }
          return;
        }
        setNativeVerificationId(res.verificationId);
        setLastCodeVia('firebase');
        setStep(2);
        setCountdown(59);
        setTimeout(() => otpRefs.current[0]?.focus(), 100);
      } else {
        window.recaptchaVerifier = new RecaptchaVerifier(auth, 'recaptcha-container-phone-edit', { size: 'invisible' });
        await setFirebaseSmsLanguage(); // SMS dans la langue de l'app
        const confirmation = await signInWithPhoneNumber(auth, fullPhone, window.recaptchaVerifier);
        setConfirmationResult(confirmation);
        setLastCodeVia('firebase');
        setStep(2);
        setCountdown(59);
        setTimeout(() => otpRefs.current[0]?.focus(), 100);
      }
    } catch (err: unknown) {
      console.error('Firebase phone send error:', err);
      const reason = t(phoneSmsErrorKey(err));
      if (window.recaptchaVerifier) {
        try { window.recaptchaVerifier.clear(); } catch {}
        window.recaptchaVerifier = undefined;
      }
      setConfirmationResult(null);
      setNativeVerificationId('');
      setLastCodeVia('backend');
      // Secours : le serveur n'envoie pas de SMS lui-même → code envoyé par WhatsApp
      sendOtp({ target: fullPhone, type: 'phone', channel: 'whatsapp' }, {
        onSuccess: () => {
          toast.info(t('phoneAuth.fallbackWhatsapp', { reason }));
          setStep(2);
          setCountdown(59);
          setTimeout(() => otpRefs.current[0]?.focus(), 100);
        },
        onError: (e: any) => {
          if (e?.response?.status === 429) toast.error(t('editPhoneModal.tropDeTentativesAttendezAvant'));
          else toast.error(t('phoneAuth.fallbackFailed', { reason }));
        }
      });
    } finally {
      setIsFirebaseSending(false);
    }
  };

  // Verrous : une seule vérification et un seul enregistrement du numéro à la fois
  const verifyingRef = useRef(false);
  const savingRef = useRef(false);
  // Option B : jeton d'une validation automatique Android, utilisé seulement quand l'utilisateur
  // appuie sur « Suivant » (aucun changement d'étape automatique)
  const [preVerifiedToken, setPreVerifiedToken] = useState('');

  /**
   * Enregistre le numéro avec sa PREUVE, vérifiée par le serveur : jeton Firebase (SMS, saisie ou
   * validation automatique Android) ou code reçu (secours WhatsApp).
   */
  const savePhoneAfterVerification = async (proof: { idToken: string } | { code: string }) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setIsPatching(true);
    try {
      await apiClient.patch('/users/me/phone', { phone: fullPhone, ...proof });
      await refreshUser();
      toast.success(t('editPhoneModal.success'));
      onClose();
    } catch (err: unknown) {
      const apiError = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      toast.error(apiError || t('editPhoneModal.erreurLorsDeLaMise'));
    } finally {
      savingRef.current = false;
      setIsPatching(false);
    }
  };

  // Android : validation automatique du SMS pendant l'écran de saisie du code → cases remplies,
  // jeton gardé ; le numéro n'est enregistré qu'au clic sur le bouton de confirmation
  useNativeAutoVerification(step === 2 && lastCodeVia === 'firebase', {
    isBusy: () => verifyingRef.current || savingRef.current,
    onAutoVerified: ({ idToken, smsCode }) => {
      setPreVerifiedToken(idToken);
      if (smsCode) setOtp(smsCode.split(''));
      toast.success(t('phoneAuth.autoVerified'));
    },
  });

  const handleVerifyOtp = async () => {
    const codeStr = otp.join('');
    if (codeStr.length < 6) return;

    // Numéro déjà validé automatiquement par Android : enregistrement au clic, sans reconfirmer le code
    // (savePhoneAfterVerification est verrouillé : un double clic n'enregistre qu'une fois)
    if (lastCodeVia === 'firebase' && preVerifiedToken) {
      await savePhoneAfterVerification({ idToken: preVerifiedToken });
      return;
    }
    const useFirebasePath = lastCodeVia === 'firebase' && (confirmationResult || nativeVerificationId);
    if (useFirebasePath) {
      if (verifyingRef.current) return;
      verifyingRef.current = true;
      setIsFirebaseVerifying(true);
      let idToken = '';
      try {
        if (Capacitor.isNativePlatform() && nativeVerificationId) {
          // Accepte aussi le cas où Android a déjà validé (et consommé) ce code automatiquement
          idToken = await confirmNativeSmsCode(nativeVerificationId, codeStr, fullPhone);
        } else if (confirmationResult) {
          const credential = await confirmationResult.confirm(codeStr);
          idToken = await credential.user.getIdToken();
        }
      } catch (err: unknown) {
        console.warn('[SMS] Confirmation du code refusée :', err);
        toast.error(t(phoneSmsVerifyErrorKey(err)));
        return;
      } finally {
        verifyingRef.current = false;
        setIsFirebaseVerifying(false);
      }
      // Firebase verified — patch backend avec le jeton (vérifié côté serveur)
      if (idToken) await savePhoneAfterVerification({ idToken });
    } else {
      // Fallback OTP flow (backend)
      checkOtp({ target: fullPhone, code: codeStr }, {
        onSuccess: async () => {
          setIsPatching(true);
          try {
            // Le serveur vérifie et consomme ce code (preuve de possession du numéro)
            await apiClient.patch('/users/me/phone', { phone: fullPhone, code: codeStr });
            await refreshUser();
            toast.success(t('editPhoneModal.success') || t('editPhoneModal.success'));
            onClose();
          } catch (err: any) {
            toast.error(err.response?.data?.error || t('editPhoneModal.erreurLorsDeLaMise'));
          } finally {
            setIsPatching(false);
          }
        },
        onError: () => toast.error(t('editPhoneModal.codeInvalideOuExpire2')),
      });
    }
  };

  const handleResend = async () => {
    if (countdown > 0) return;
    setOtp(['', '', '', '', '', '']);
    try {
      setIsFirebaseSending(true); setPreVerifiedToken('');
      if (window.recaptchaVerifier) {
        try { window.recaptchaVerifier.clear(); } catch {}
        window.recaptchaVerifier = undefined;
      }
      if (Capacitor.isNativePlatform()) {
        const res = await requestNativeSmsCode(fullPhone);
        if (res.kind === 'autoVerified') {
          setLastCodeVia('firebase');
          if (res.smsCode) {
            setPreVerifiedToken(res.idToken); setOtp(res.smsCode.split('')); setCountdown(59);
            toast.success(t('phoneAuth.autoVerified'));
          } else {
            void savePhoneAfterVerification({ idToken: res.idToken });
          }
          return;
        }
        setNativeVerificationId(res.verificationId);
        setLastCodeVia('firebase');
        setCountdown(59);
        toast.success(t('editPhoneModal.codeRenvoyeParSms'));
        setTimeout(() => otpRefs.current[0]?.focus(), 100);
      } else {
        window.recaptchaVerifier = new RecaptchaVerifier(auth, 'recaptcha-container-phone-edit', { size: 'invisible' });
        await setFirebaseSmsLanguage(); // SMS dans la langue de l'app
        const confirmation = await signInWithPhoneNumber(auth, fullPhone, window.recaptchaVerifier);
        setConfirmationResult(confirmation);
        setLastCodeVia('firebase');
        setCountdown(59);
        toast.success(t('editPhoneModal.codeRenvoyeParSms'));
        setTimeout(() => otpRefs.current[0]?.focus(), 100);
      }
    } catch (err: unknown) {
      const reason = t(phoneSmsErrorKey(err));
      if (window.recaptchaVerifier) { try { window.recaptchaVerifier.clear(); } catch {} window.recaptchaVerifier = undefined; }
      setConfirmationResult(null);
      setNativeVerificationId('');
      setLastCodeVia('backend');
      sendOtp({ target: fullPhone, type: 'phone', channel: 'whatsapp' }, {
        onSuccess: () => { setCountdown(59); toast.info(t('phoneAuth.fallbackWhatsapp', { reason })); setTimeout(() => otpRefs.current[0]?.focus(), 100); },
        onError: () => toast.error(t('phoneAuth.fallbackFailed', { reason })),
      });
    } finally {
      setIsFirebaseSending(false);
    }
  };

  const handleOtpChange = (i: number, v: string) => {
    if (!/^\d*$/.test(v)) return;
    const next = [...otp];
    next[i] = v.slice(-1);
    setOtp(next);
    if (v && i < 5) otpRefs.current[i + 1]?.focus();
  };

  const handleOtpKey = (i: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otp[i] && i > 0) otpRefs.current[i - 1]?.focus();
  };

  const isLoading = sendingOtp || checkingOtp || isPatching || isFirebaseSending || isFirebaseVerifying;

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 backdrop-blur-sm sm:items-center">
      <div id="recaptcha-container-phone-edit" />
      <div className="w-full max-w-md bg-white dark:bg-[#1A1A1A] rounded-t-3xl sm:rounded-3xl p-5 shadow-xl animate-in slide-in-from-bottom-4 sm:slide-in-from-bottom-0 sm:zoom-in-95">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">
            {step === 1 ? (user?.phone ? t('editPhoneModal.modifierLeNumero') : t('editPhoneModal.ajouterUnNumero')) : t('editPhoneModal.verification')}
          </h2>
          <button onClick={onClose} className="p-2 text-gray-400 dark:text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-[#2A2A2A] rounded-full hover:bg-gray-200 dark:hover:bg-[#333333]">
            <X size={20} />
          </button>
        </div>

        {step === 1 ? (
          <>
            <div className="space-y-5 mb-8">
              <div>
                <label className="font-poppins text-[13px] font-medium text-gray-500 dark:text-gray-400 mb-2 block">
                  {t('editPhoneModal.number') || t('editPhoneModal.nouveauNumero')}
                </label>
                <PhoneInputField
                  country={country}
                  onCountryChange={(c) => { setCountry(c); resetPhone(); }}
                  phoneDisplay={phoneDisplay}
                  onPhoneChange={handlePhoneChange}
                  onEnter={handleSendCode}
                />
              </div>

              <div>
                <label className="font-poppins text-[13px] font-medium text-gray-500 dark:text-gray-400 mb-3 block">
                  <span>{t('editPhoneModal.moyenDeReception')}</span>
                </label>
                <div className="flex gap-3">
                  {/* TODO: réactiver le bouton WhatsApp quand prêt */}
                  {(['SMS'] as const).map((ch) => {
                    const val = ch.toLowerCase() as 'sms' | 'whatsapp';
                    const isActive = currentChannel === val;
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
                    );
                  })}
                </div>
              </div>
            </div>

            <button
              onClick={handleSendCode}
              disabled={isLoading || !phone || phone.replace(/\s+/g, '').length < 6}
              className="w-full py-4 flex items-center justify-center text-white font-bold rounded-2xl shadow-lg shadow-orange-400/20 active:scale-[0.98] transition-transform disabled:opacity-50"
              style={{ background: 'linear-gradient(135deg, #FF7A00 0%, #FF7A00 100%)' }}
            >
              {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : t('editPhoneModal.envoyerLeCode')}
            </button>
          </>
        ) : (
          <>
            <div className="mb-8">
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">
                <span>{i18n.t('editPhoneModal.codeSentBySms')}</span> <strong className="text-gray-900 dark:text-white">{fullPhone}</strong>
              </p>

              <div
                className="grid gap-3 mb-6"
                style={{ gridTemplateColumns: 'repeat(6, 1fr)' }}
              >
                {otp.map((d, i) => (
                  <input
                    key={i}
                    ref={el => { otpRefs.current[i] = el; }}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={1}
                    value={d}
                    onChange={e => handleOtpChange(i, e.target.value)}
                    onKeyDown={e => handleOtpKey(i, e)}
                    className={`aspect-square w-full text-center font-poppins text-[24px] font-semibold rounded-[12px] border-2 outline-none transition-colors bg-white dark:bg-[#1A1A1A] text-gray-900 dark:text-white ${
                      d
                        ? 'border-[var(--brand-orange-500)]'
                        : 'border-gray-200 dark:border-white/10'
                    } focus:border-[var(--brand-orange-500)]`}
                  />
                ))}
              </div>

              <button
                onClick={handleResend}
                disabled={countdown > 0 || isLoading}
                className="flex items-center gap-1.5 font-poppins text-[13px] text-gray-500 dark:text-gray-400 disabled:opacity-50 transition-opacity mb-2"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                <span>{t('editPhoneModal.renvoyerLeCode')}</span>
                {countdown > 0 && (
                  <span className="font-poppins text-[13px] text-gray-500 dark:text-gray-400">
                    {String(Math.floor(countdown / 60)).padStart(2, '0')}:{String(countdown % 60).padStart(2, '0')}
                  </span>
                )}
              </button>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => setStep(1)}
                className="py-4 px-6 text-gray-500 dark:text-gray-400 font-bold rounded-2xl bg-gray-100 dark:bg-[#2a2a2a] hover:bg-gray-200 active:scale-[0.98] transition-transform"
              >
                <span>{t('editPhoneModal.retour')}</span>
              </button>
              <button
                onClick={handleVerifyOtp}
                disabled={isLoading || otp.join('').length < 6}
                className="flex-1 py-4 flex items-center justify-center text-white font-bold rounded-2xl shadow-lg shadow-orange-400/20 active:scale-[0.98] transition-transform disabled:opacity-50"
                style={{ background: 'linear-gradient(135deg, #FF7A00 0%, #FF7A00 100%)' }}
              >
                {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : t('editPhoneModal.verifier')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
