import { useState, useRef, useEffect } from 'react'
import { useNavigate, useLocation } from 'react-router'
import {
  Cancel01Icon,
  Location01Icon as HugeMapPin,
  Calendar01Icon as HugeCalendar,
  Clock01Icon as HugeClock,
  UserIcon,
  PencilEdit01Icon,
  Delete01Icon,
  Search01Icon,
  Image01Icon,
  AlertDiamondIcon
} from 'hugeicons-react'
import { BackButton } from '@/components/ui/BackButton';

import { SettingsToggle } from '@/components/shared/SettingsToggle'

import { apiClient } from '@/lib/api-client'
import { eventsApi } from '@/features/events/api'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuthStore } from '@/stores/auth.store'
import { SafeImage } from '@/components/shared/SafeImage'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { PrimaryButton } from '@/components/shared/PrimaryButton'
import { SquareUnlock01Icon, SquareLock01Icon, EarthIcon, Coins01Icon } from 'hugeicons-react'
import { toast } from 'sonner'
import { CheckCircle2, Ticket } from 'lucide-react'
import { ticketingApi, ticketingKeys, payoutInfoError, apiErrorMessage, type PayoutInfo, type PayoutNetwork } from '@/features/ticketing/api'
import { AddTierButton, CommissionNotice, PayoutAccountFields, TierCard, TierFormSheet } from '@/features/ticketing/components/TicketingFields'
import { searchPlaces, reverseGeocode } from '@/lib/geo'
import { isFieldValid } from '@/lib/validation'
import { MapContainer, TileLayer, Marker, useMapEvents } from 'react-leaflet'
import L from 'leaflet'

// Helper for custom orange marker
const customOrangeMarker = L.divIcon({
  className: '',
  html: `
    <div style="transform-origin: bottom center; display: inline-flex; flex-direction: column; items-align: center; position: relative;">
      <svg width="32" height="40" viewBox="0 0 36 44" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M18 0C8.059 0 0 8.059 0 18C0 27.405 16.2 43.2 17.1 44.1C17.55 44.55 18.45 44.55 18.9 44.1C19.8 43.2 36 27.405 36 18C36 8.059 27.941 0 18 0Z" fill="#FF7A00"/>
        <circle cx="18" cy="18" r="7" fill="white"/>
      </svg>
    </div>
  `,
  iconSize: [32, 40],
  iconAnchor: [16, 40],
});

import { format } from 'date-fns'

import { dateLocale, currentLang } from '@/lib/locale';
import { useTranslation } from 'react-i18next'
import { getEventCategory, eventCategoryLabel } from '@/lib/event-categories'
import { EventCategorySheet } from '@/features/events/components/EventCategorySheet'
import { CharityPoolFields } from '@/features/charities/components/CharityPoolFields'
import { shareUrl } from '@/lib/share-links'
interface CreateEventProps { onBack: () => void }

let sessionDraft: any = null;

/** Catégorie de billets en cours d'édition (id présent = déjà enregistrée côté serveur) */
interface DraftTier {
  key: string
  id?: string
  name: string
  description: string | null
  price: number
  totalQuantity: number
  soldQuantity: number
}

export function clearCreateEventDraft() {
  sessionDraft = null;
}

// Catégories : source unique (lib/event-categories.ts), identifiants uniques.
// Modes de participation : libellés traduits via createEvent.participation.<value>
const PARTICIPATION_MODES = ['free', 'ticket', 'cagnotte'] as const

// ── Main Component ──────────────────────────────────────────────────────────
const CustomClockIcon = ({ className }: { className?: string }) => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" className={className}>
    {/* Bells */}
    <path d="M4.5 6C4.5 3.5 6.5 2.5 8 2.5" stroke="#4F4F4F" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M15.5 6C15.5 3.5 13.5 2.5 12 2.5" stroke="#4F4F4F" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    {/* Legs */}
    <path d="M6 15.5L4.5 17.5" stroke="#4F4F4F" strokeWidth="2" strokeLinecap="round" />
    <path d="M14 15.5L15.5 17.5" stroke="#4F4F4F" strokeWidth="2" strokeLinecap="round" />
    {/* Face */}
    <circle cx="10" cy="10" r="7.5" fill="#F2F2F2" stroke="#BDBDBD" strokeWidth="1.5" />
    {/* Center Dot */}
    <circle cx="10" cy="10" r="1.5" fill="#4F4F4F" />
    {/* Ticks (12 dots) */}
    <circle cx="10" cy="4.5" r="0.6" fill="#4F4F4F" />
    <circle cx="10" cy="15.5" r="0.6" fill="#4F4F4F" />
    <circle cx="4.5" cy="10" r="0.6" fill="#4F4F4F" />
    <circle cx="15.5" cy="10" r="0.6" fill="#4F4F4F" />
    <circle cx="12.75" cy="5.24" r="0.6" fill="#4F4F4F" />
    <circle cx="14.76" cy="7.25" r="0.6" fill="#4F4F4F" />
    <circle cx="14.76" cy="12.75" r="0.6" fill="#4F4F4F" />
    <circle cx="12.75" cy="14.76" r="0.6" fill="#4F4F4F" />
    <circle cx="7.25" cy="14.76" r="0.6" fill="#4F4F4F" />
    <circle cx="5.24" cy="12.75" r="0.6" fill="#4F4F4F" />
    <circle cx="5.24" cy="7.25" r="0.6" fill="#4F4F4F" />
    <circle cx="7.25" cy="5.24" r="0.6" fill="#4F4F4F" />
    {/* Hands */}
    <path d="M10 10L7.5 8" stroke="#EB5757" strokeWidth="1.5" strokeLinecap="round" />
    <path d="M10 10L13 8.5" stroke="#EB5757" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

const CustomUserIcon = ({ className }: { className?: string }) => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" className={className}>
    <circle cx="10" cy="6.5" r="4.5" fill="#F2994A" />
    <path d="M4 17C4 13.6863 6.68629 11 10 11C13.3137 11 16 13.6863 16 17V18H4V17Z" fill="#F2C94C" />
  </svg>
);

// ── Helpers ──────────────────────────────────────────────────────────────────
function formatDateFr(iso: string) {
  try { return format(new Date(iso + 'T00:00:00'), 'dd MMMM yyyy', { locale: dateLocale() }) }
  catch { return iso }
}

function formatDateTime(date: string, time: string) {
  if (!date || !time) return ''
  try {
    return format(new Date(`${date}T${time}`), "EEEE d MMMM yyyy HH:mm", { locale: dateLocale() })
      .replace(/^\w/, c => c.toUpperCase())
  } catch { return `${date} ${time}` }
}

function InputField({
  label, value, placeholder, onClick, onChange, readOnly, rightIcons
}: {
  label: string
  value?: string
  placeholder?: string
  onClick?: () => void
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void
  readOnly?: boolean
  rightIcons?: React.ReactNode
}) {
  return (
    <div className="mb-3">
      <p className="text-[length:var(--font-size-body-small)] font-semibold text-[var(--color-text-primary)] mb-1"><span>{label}</span></p>
      <div className="relative" onClick={onClick}>
        <input
          value={value || ''}
          placeholder={placeholder}
          readOnly={readOnly}
          onChange={onChange}
          className={`w-full pl-4 ${rightIcons ? 'pr-[80px]' : 'pr-4'} py-3 border border-[var(--border-default)] rounded-[12px] text-[16px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-placeholder)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)] bg-[var(--color-background-primary)] ${readOnly ? 'cursor-pointer' : ''}`}
        />
        {rightIcons && (
          <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2">
            {rightIcons}
          </div>
        )}
      </div>
    </div>
  )
}



export function CreateEvent({ onBack }: CreateEventProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  // Heure affichée : « 20h00 » en français, format local (« 8:00 PM »…) sinon
  const fmtTime = (hhmm: string) => {
    if (!hhmm) return ''
    if (currentLang() === 'fr') return hhmm.replace(':', 'h')
    try { return format(new Date(`2000-01-01T${hhmm}`), 'p', { locale: dateLocale() }) } catch { return hhmm }
  }
  const location = useLocation()
  // « Programmer une nouvelle édition » : on part d'un formulaire vierge (jamais du brouillon d'une
  // autre création), avant que les champs ci-dessous ne lisent le brouillon. Une fois par montage.
  const draftResetDoneRef = useRef(false)
  if (!draftResetDoneRef.current) {
    draftResetDoneRef.current = true
    if (location.state?.duplicateFrom && !location.state?.editEventId) sessionDraft = null
  }
  const me = useAuthStore((state: any) => state.user)
  // isVerified on User model = phone/email OTP verified (always true after signup)
  // For financial features (cagnotte/paid), we need KYC verification: profile.kycStatus === 'verified'
  const isKycVerified = me?.profile?.kycStatus === 'verified'

  // ── Form state ──────────────────────────────────────────────────────────
  const [title, setTitle] = useState(sessionDraft?.title ?? '')
  const [category, setCategory] = useState<string | null>(sessionDraft?.category ?? null)
  // Cagnotte solidaire (catégorie CHARITY) : ONG partenaire agréée + justificatif médical facultatif
  const [charityOrgId, setCharityOrgId] = useState<string | null>(null)
  const [medicalProofRef, setMedicalProofRef] = useState<string | null>(null)
  const isCharity = category === 'CHARITY'
  const [startDate, setStartDate] = useState(sessionDraft?.startDate ?? '')
  const [startTime, setStartTime] = useState(sessionDraft?.startTime ?? '')
  const [hasEndDate, setHasEndDate] = useState(sessionDraft?.hasEndDate ?? false)
  const [endDate, setEndDate] = useState(sessionDraft?.endDate ?? '')
  const [endTime, setEndTime] = useState(sessionDraft?.endTime ?? '')
  const [address, setAddress] = useState(sessionDraft?.address ?? '')
  const [city, setCity] = useState(sessionDraft?.city ?? '')
  const [lat, setLat] = useState<number | null>(sessionDraft?.lat ?? null)
  const [lon, setLon] = useState<number | null>(sessionDraft?.lon ?? null)
  const [privacy, setPrivacy] = useState<'PUBLIC' | 'PRIVATE' | null>(sessionDraft?.privacy ?? null)
  const [requiresApproval, setRequiresApproval] = useState<boolean>(sessionDraft?.requiresApproval ?? false)
  const [allowGuestInvites, setAllowGuestInvites] = useState(sessionDraft?.allowGuestInvites ?? false)
  const [description, setDescription] = useState(sessionDraft?.description ?? '')
  const [genderRestriction, setGenderRestriction] = useState<'ANY' | 'MALE' | 'FEMALE'>(sessionDraft?.genderRestriction ?? 'ANY')
  const [participationMode, setParticipationMode] = useState<string | null>(sessionDraft?.participationMode ?? null)
  const [coverFiles, setCoverFiles] = useState<File[]>(sessionDraft?.coverFiles ?? [])
  const [coverPreviews, setCoverPreviews] = useState<string[]>(sessionDraft?.coverPreviews ?? [])
  // Track when user explicitly clears all cover images in edit mode (to send coverUrl: null)
  const [coverExplicitlyCleared, setCoverExplicitlyCleared] = useState(false)
  const [selectedCoOrgs, setSelectedCoOrgs] = useState<any[]>(sessionDraft?.selectedCoOrgs ?? [])
  const [maxPlaces, setMaxPlaces] = useState(sessionDraft?.maxPlaces ?? '')
  const [amount, setAmount] = useState(sessionDraft?.amount ?? '')
  // Private event visibility options
  const [showInFeed, setShowInFeed] = useState<boolean>(sessionDraft?.showInFeed ?? false)
  const [showParticipants, setShowParticipants] = useState<boolean>(sessionDraft?.showParticipants ?? true)

  // ── UI state ────────────────────────────────────────────────────────────
  const [showCategorySheet, setShowCategorySheet] = useState(false)
  const [showStartDateSheet, setShowStartDateSheet] = useState(false)
  const [showEndDateSheet, setShowEndDateSheet] = useState(false)
  const [showRegEndDateSheet, setShowRegEndDateSheet] = useState(false)
  const [showPrivacySheet, setShowPrivacySheet] = useState(false)
  const [showGenderSheet, setShowGenderSheet] = useState(false)
  const [showJoinModeSheet, setShowJoinModeSheet] = useState(false)
  const [showParticipationSheet, setShowParticipationSheet] = useState(false)
  const [showOrganizerSearch, setShowOrganizerSearch] = useState(false)
  const [showLocationSearch, setShowLocationSearch] = useState(false)

  // ── Temp state for date sheets ──────────────────────────────────────────
  const [tempStartDate, setTempStartDate] = useState('')
  const [tempStartTime, setTempStartTime] = useState('10:00')
  const [tempEndDate, setTempEndDate] = useState('')
  const [tempEndTime, setTempEndTime] = useState('12:00')
  const [regEndDate, setRegEndDate] = useState(sessionDraft?.regEndDate ?? '')
  const [regEndTime, setRegEndTime] = useState(sessionDraft?.regEndTime ?? '')
  const [tempRegEndDate, setTempRegEndDate] = useState('')
  const [tempRegEndTime, setTempRegEndTime] = useState('12:00')

  // ── Location search ─────────────────────────────────────────────────────
  const [locationTab, setLocationTab] = useState<'liste' | 'carte'>('liste')
  const [locationQuery, setLocationQuery] = useState('')
  const [locationSuggestions, setLocationSuggestions] = useState<{ label: string; lat: number; lon: number }[]>([])
  const [tempLat, setTempLat] = useState<number>(6.36536)
  const [tempLon, setTempLon] = useState<number>(2.41833)
  const [isReverseGeocoding, setIsReverseGeocoding] = useState(false)

  // ── Organizer search ────────────────────────────────────────────────────
  const [coOrgSearch, setCoOrgSearch] = useState('')

  // ── Submission ──────────────────────────────────────────────────────────
  const [loading, setLoading] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [createdEventId, setCreatedEventId] = useState<string | null>(null)
  const [eventCreator, setEventCreator] = useState<any>(null)
  const [eventStatus, setEventStatus] = useState<string>('DRAFT')
  const [step, setStep] = useState<'form' | 'preview' | 'done' | 'published'>('form')
  const qc = useQueryClient()
  const [formStep, setFormStep] = useState<1 | 2>(1)
  const isEdit = Boolean(location.state?.editEventId || createdEventId)

  const displayOrganizerName = isEdit && eventCreator
    ? (eventCreator.profile?.displayName || eventCreator.profile?.username || (eventCreator.firstName ? `${eventCreator.firstName} ${eventCreator.lastName || ''}`.trim() : t('createEvent.organizer.fallbackName')))
    : (me?.profile?.displayName || (me?.firstName ? `${me.firstName} ${me.lastName || ''}`.trim() : t('createEvent.organizer.fallbackName')))
  const displayOrganizerAvatar = isEdit && eventCreator
    ? eventCreator.profile?.avatarUrl
    : me?.profile?.avatarUrl

  // ── Billetterie multi-tarifs ─────────────────────────────────────────────
  const [ticketTiers, setTicketTiers] = useState<DraftTier[]>(sessionDraft?.ticketTiers ?? [])
  const [removedTierIds, setRemovedTierIds] = useState<string[]>(sessionDraft?.removedTierIds ?? [])
  const [savedTiers, setSavedTiers] = useState<Record<string, DraftTier>>({})
  const [payoutInfo, setPayoutInfo] = useState<PayoutInfo>(sessionDraft?.payoutInfo ?? { phone: '', network: '', name: '' })
  const [payoutErrField, setPayoutErrField] = useState<'phone' | 'network' | 'name' | null>(null)
  const [editingTierKey, setEditingTierKey] = useState<string | 'new' | null>(null)
  const isTicketing = participationMode === 'ticket'
  const { data: ticketCfg } = useQuery({
    queryKey: ticketingKeys.config,
    queryFn: ticketingApi.config,
    staleTime: 10 * 60_000,
  })

  const [enablePool, setEnablePool] = useState(sessionDraft?.enablePool ?? false)
  const [poolDescription, setPoolDescription] = useState(sessionDraft?.poolDescription ?? '')
  const [poolTarget, setPoolTarget] = useState(sessionDraft?.poolTarget ?? '')
  const [poolMinAmount, setPoolMinAmount] = useState(sessionDraft?.poolMinAmount ?? '')

  useEffect(() => {
    sessionDraft = {
      title, category, startDate, startTime, hasEndDate, endDate, endTime,
      regEndDate, regEndTime,
      address, city, lat, lon, privacy, requiresApproval, allowGuestInvites, description,
      participationMode, coverFiles, coverPreviews, selectedCoOrgs, maxPlaces, amount,
      enablePool, poolDescription, poolTarget, poolMinAmount, showInFeed, showParticipants,
      ticketTiers, removedTierIds, payoutInfo
    }
  }, [
    title, category, startDate, startTime, hasEndDate, endDate, endTime,
    regEndDate, regEndTime,
    address, city, lat, lon, privacy, requiresApproval, allowGuestInvites, description,
    participationMode, coverFiles, coverPreviews, selectedCoOrgs, maxPlaces, amount,
    enablePool, poolDescription, poolTarget, poolMinAmount, showInFeed, showParticipants,
    ticketTiers, removedTierIds, payoutInfo
  ])

  const fileRef = useRef<HTMLInputElement>(null)

  // ── Friends for organizer search ────────────────────────────────────────
  const { data: friendsData } = useQuery({
    queryKey: ['users-search', coOrgSearch],
    queryFn: async () => {
      const res = await apiClient.get('/users/search', { params: { q: coOrgSearch || undefined, limit: 20 } })
      return res.data
    },
    enabled: showOrganizerSearch,
    staleTime: 30000,
  })
  const friends: any[] = Array.isArray(friendsData) ? friendsData : (friendsData?.data ?? [])

  // ── Location search handler ──────────────────────────────────────────────
  const locationTimeoutRef = useRef<number | null>(null)
  const handleLocationSearch = (q: string) => {
    setLocationQuery(q)
    if (q.length < 2) { setLocationSuggestions([]); return }
    if (locationTimeoutRef.current) window.clearTimeout(locationTimeoutRef.current)
    locationTimeoutRef.current = window.setTimeout(async () => {
      try {
        const res = await searchPlaces(q, {
          cityContext: city,
          lat: lat ?? tempLat ?? 6.36536,
          lon: lon ?? tempLon ?? 2.41833,
        })
        setLocationSuggestions(res)
      } catch { setLocationSuggestions([]) }
    }, 350)
  }

  const selectLocation = (s: { label: string; lat: number; lon: number }) => {
    const parts = s.label.split(',')
    setCity(parts[0].trim())
    setAddress(s.label)
    setLat(s.lat)
    setLon(s.lon)
    setTempLat(s.lat)
    setTempLon(s.lon)
    setShowLocationSearch(false)
    setLocationQuery('')
    setLocationSuggestions([])
  }

  const confirmMapLocation = async () => {
    setIsReverseGeocoding(true)
    const result = await reverseGeocode(tempLat, tempLon)
    setCity(result.city)
    setAddress(result.address)
    setLat(result.lat)
    setLon(result.lon)
    setShowLocationSearch(false)
    setIsReverseGeocoding(false)
    toast.success(t('createEvent.location.validated'))
  }

  // ── Cover image (up to 4) ────────────────────────────────────────────────
  const handleCover = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    if (!files.length) return
    const remaining = 4 - coverFiles.length
    const toAdd = files.slice(0, remaining)
    const newFiles = [...coverFiles, ...toAdd]
    const newPreviews = [...coverPreviews, ...toAdd.map(f => URL.createObjectURL(f))]
    setCoverFiles(newFiles)
    setCoverPreviews(newPreviews)
    // reset input so same file can be re-selected
    e.target.value = ''
  }

  const removeCoverImage = (idx: number) => {
    const newFiles = coverFiles.filter((_, i) => i !== idx)
    const newPreviews = coverPreviews.filter((_, i) => i !== idx)
    setCoverFiles(newFiles)
    setCoverPreviews(newPreviews)
    // If all images removed in edit mode, mark as explicitly cleared
    if (newPreviews.length === 0) {
      setCoverExplicitlyCleared(true)
    }
  }

  // ── Pre-fill from editing ─────────────────────────────────────────────
  useEffect(() => {
    const editEventId = location.state?.editEventId
    const eventData = location.state?.eventData
    // Report d'un événement terminé : anciennes dates non reprises, l'organisateur en choisit de nouvelles
    const isReschedule = !!location.state?.reschedule
    const duplicateFrom = location.state?.duplicateFrom

    // Nouvelle édition d'un événement passé : contenu repris (titre, description, catégorie, lieu,
    // adresse, visuels, visibilité), date et heure laissées vides. Aucun paiement, billetterie,
    // cagnotte ni co-organisateur n'est recopié. L'événement d'origine n'est pas modifié.
    if (duplicateFrom && !editEventId) {
      const d = duplicateFrom
      if (d.title) setTitle(d.title)
      if (d.category) setCategory(d.category)
      if (d.description) setDescription(d.description)
      if (d.city) setCity(d.city)
      if (d.address) setAddress(d.address)
      if (d.latitude != null) { setLat(d.latitude); setTempLat(d.latitude) }
      if (d.longitude != null) { setLon(d.longitude); setTempLon(d.longitude) }
      if (d.isPrivate !== undefined) setPrivacy(d.isPrivate ? 'PRIVATE' : 'PUBLIC')
      if (d.requiresApproval !== undefined) setRequiresApproval(Boolean(d.requiresApproval))
      if (d.isPrivate) {
        if (d.showInFeed !== undefined) setShowInFeed(Boolean(d.showInFeed))
        if (d.showParticipants !== undefined) setShowParticipants(Boolean(d.showParticipants))
        if (d.allowGuestShare !== undefined) setAllowGuestInvites(Boolean(d.allowGuestShare))
      }
      const urls: string[] = (d.mediaUrls?.length ? d.mediaUrls : [d.coverUrl]).filter(Boolean)
      if (urls.length) { setCoverPreviews(urls.slice(0, 4)); setCoverFiles([]) }
      setStartDate(''); setStartTime(''); setHasEndDate(false); setEndDate(''); setEndTime('')
      setRegEndDate(''); setRegEndTime('')
      // Consommé : un retour sur cet écran reprend le brouillon (avec la nouvelle date saisie), sans re-remplir
      navigate(location.pathname, { replace: true, state: null })
      toast.info(t('createEvent.toasts.duplicatePrefilled'))
      return
    }

    const applyEventData = (d: any) => {
      if (d.creator) setEventCreator(d.creator)
      if (d.status) setEventStatus(d.status)
      if (d.title) setTitle(d.title)
      if (d.category) setCategory(d.category)
      if (d.startAt && !isReschedule) {
        const dt = new Date(d.startAt)
        setStartDate(dt.toISOString().split('T')[0])
        setStartTime(dt.toISOString().split('T')[1].slice(0, 5))
      }
      if (d.endAt && !isReschedule) {
        const dt = new Date(d.endAt)
        setEndDate(dt.toISOString().split('T')[0])
        setEndTime(dt.toISOString().split('T')[1].slice(0, 5))
        setHasEndDate(true)
      }
      if (d.city) setCity(d.city)
      if (d.address) setAddress(d.address)
      if (d.latitude) setLat(d.latitude)
      if (d.longitude) setLon(d.longitude)
      if (d.maxAttendees) setMaxPlaces(String(d.maxAttendees))
      if (d.price !== undefined) setAmount(String(d.price))
      if (d.isPrivate !== undefined) setPrivacy(d.isPrivate ? 'PRIVATE' : 'PUBLIC')
      if (d.showInFeed !== undefined) setShowInFeed(Boolean(d.showInFeed))
      if (d.showParticipants !== undefined) setShowParticipants(Boolean(d.showParticipants))
      if (d.allowGuestShare !== undefined) setAllowGuestInvites(Boolean(d.allowGuestShare))
      if (d.description) setDescription(d.description)
      if (d.coverUrl || d.mediaUrls?.length) {
        const urls: string[] = d.mediaUrls?.length ? d.mediaUrls : [d.coverUrl]
        setCoverPreviews(urls.filter(Boolean))
        setCoverFiles([]) // clear file objects — URLs are already hosted
      }
      if (d.poolTarget !== undefined && d.poolTarget !== null) {
        setEnablePool(true)
        setParticipationMode('cagnotte')
        setPoolTarget(String(d.poolTarget))
      }
      if (d.poolMinAmount !== undefined && d.poolMinAmount !== null) {
        setPoolMinAmount(String(d.poolMinAmount))
      }
      if (d.poolDescription) setPoolDescription(d.poolDescription)
      if (d.registrationDeadline && !isReschedule) {
        const rd = new Date(d.registrationDeadline)
        setRegEndDate(rd.toISOString().split('T')[0])
        setRegEndTime(rd.toISOString().split('T')[1].slice(0, 5))
      }
      if (d.coHosts && Array.isArray(d.coHosts)) {
        setSelectedCoOrgs(d.coHosts.map((c: any) => ({
          id: c.id,
          name: c.profile?.displayName || c.profile?.username || (c.firstName ? `${c.firstName} ${c.lastName || ''}`.trim() : t('createEvent.organizer.coOrganizer')),
          avatarUrl: c.profile?.avatarUrl
        })))
      }
    }

    // Billetterie existante : catégories (avec ventes) + compte de versement
    if (editEventId) {
      ticketingApi.sales(editEventId).then((sales) => {
        if (!sales?.tiers?.length) return
        const drafts: DraftTier[] = sales.tiers.map((tr) => ({
          key: tr.id, id: tr.id, name: tr.name, description: tr.description,
          price: tr.price, totalQuantity: tr.totalQuantity, soldQuantity: tr.soldQuantity,
        }))
        setParticipationMode('ticket')
        setEnablePool(false)
        setTicketTiers(drafts)
        setRemovedTierIds([])
        setSavedTiers(Object.fromEntries(drafts.map((d) => [d.id as string, d])))
        if (sales.payoutInfo?.canEdit) {
          setPayoutInfo({
            phone: sales.payoutInfo.phone ?? '',
            network: (sales.payoutInfo.network as PayoutNetwork) ?? '',
            name: sales.payoutInfo.name ?? '',
          })
        }
      }).catch(() => { })
    }

    if (eventData && editEventId) {
      // Data already passed via navigation state
      applyEventData(eventData)
      // Fetch fresh data from API to ensure coHosts and creator are fully populated
      apiClient.get(`/events/${editEventId}`).then((res: any) => {
        const d = res.data
        if (d) applyEventData(d)
      }).catch(() => { })
    } else if (editEventId) {
      // Only ID passed — fetch from API
      apiClient.get(`/events/${editEventId}`).then((res: any) => {
        const d = res.data
        if (d) applyEventData(d)
      }).catch(() => { })
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Enable/disable 'Next' button
  const isDescriptionValid = description.trim().length >= 3
  const isStartDateValid = startDate ? new Date(startDate) >= new Date(new Date().setHours(0, 0, 0, 0)) : false;
  // Cagnotte solidaire : à la création, KYC vérifié + ONG partenaire choisie (fixés ensuite, non modifiables)
  const isCharityValid = !isCharity || isEdit || (isKycVerified && !!charityOrgId)
  const canGoToStep2 = isFieldValid(title) && isStartDateValid && !!startTime && !!(address || city) && !!privacy && isDescriptionValid && !!category && isCharityValid
  const isCagnotteValid = participationMode === 'cagnotte' ? (Number(poolTarget) > 0) : true
  // Seul le créateur définit le compte de versement (un co-organisateur qui modifie l'événement n'y touche pas)
  const canEditPayout = !isEdit || !eventCreator || eventCreator.id === me?.id
  const isTicketingValid = isTicketing
    ? ticketTiers.length > 0 && (!canEditPayout || payoutInfoError(payoutInfo) === null)
    : true
  const canSubmit = canGoToStep2 && !!participationMode && isCagnotteValid && isTicketingValid

  /** Enregistre catégories + compte de versement après la création / modification de l'événement */
  const syncTicketing = async (eventId: string): Promise<boolean> => {
    let ok = true
    // Compte de versement d'abord : la billetterie n'est en vente qu'une fois le compte configuré
    if (canEditPayout && payoutInfoError(payoutInfo) === null) {
      try { await ticketingApi.savePayoutInfo(eventId, payoutInfo) } catch (e) { ok = false; toast.error(apiErrorMessage(e, t('ticketing.toasts.saveError'))) }
    }
    for (const id of removedTierIds) {
      try { await ticketingApi.deleteTier(eventId, id) } catch (e) { ok = false; toast.error(apiErrorMessage(e, t('ticketing.toasts.saveError'))) }
    }
    const synced: DraftTier[] = []
    for (const d of ticketTiers) {
      const input = { name: d.name, description: d.description, price: d.price, totalQuantity: d.totalQuantity }
      try {
        if (d.id) {
          const before = savedTiers[d.id]
          const changed = !before || before.name !== d.name || before.description !== d.description || before.price !== d.price || before.totalQuantity !== d.totalQuantity
          const r = changed ? await ticketingApi.updateTier(eventId, d.id, input) : null
          synced.push(r ? { ...d, soldQuantity: r.soldQuantity } : d)
        } else {
          const r = await ticketingApi.createTier(eventId, input)
          synced.push({ ...d, id: r.id, key: r.id })
        }
      } catch (e) {
        ok = false
        synced.push(d)
        toast.error(apiErrorMessage(e, t('ticketing.toasts.saveError')))
      }
    }
    setTicketTiers(synced)
    setRemovedTierIds([])
    setSavedTiers(Object.fromEntries(synced.filter((d) => d.id).map((d) => [d.id as string, d])))
    return ok
  }

  const removeDraftTier = (key: string) => {
    const tier = ticketTiers.find((d) => d.key === key)
    if (!tier) return
    if (tier.soldQuantity > 0) { toast.error(t('ticketing.errors.hasSales')); return }
    if (tier.id) setRemovedTierIds((p) => [...p, tier.id as string])
    setTicketTiers((p) => p.filter((d) => d.key !== key))
  }

  const handleSubmit = async () => {
    if (formStep === 1) {
      if (!canGoToStep2) {
        if (!isCharityValid) {
          toast.error(isKycVerified ? t('charity.errors.orgRequired') : t('charity.kycRequiredTitle'))
          return
        }
        const onlyCategoryMissing = !category && isFieldValid(title) && isStartDateValid && !!startTime && !!(address || city) && !!privacy && isDescriptionValid
        toast.error(onlyCategoryMissing ? t('createEvent.toasts.categoryRequired') : t('createEvent.toasts.fillRequired'))
        return
      }
      setFormStep(2)
      return
    }
    if (!canSubmit) { toast.error(t('createEvent.toasts.fillParticipation')); return }
    setLoading(true)
    const editEventId = location.state?.editEventId || createdEventId
    let imageUploadedBeforePatch = false
    try {
      let coverUrl: string | undefined
      let mediaUrls: string[] = []

      // Upload all cover images (max 4); first one becomes coverUrl, all go into mediaUrls
      if (coverFiles.length > 0) {
        try {
          const uploads = await Promise.all(
            coverFiles.map(f => eventsApi.uploadCover(f).then(r => r.data.url))
          )
          coverUrl = uploads[0]
          mediaUrls = uploads
          imageUploadedBeforePatch = true
        } catch (uploadErr) {
          console.warn('Cover upload failed, proceeding without cover:', uploadErr)
          toast.warning(t('createEvent.toasts.imagesFailed'))
        }
      } else if (!coverExplicitlyCleared && coverPreviews.length > 0 && !coverPreviews[0].startsWith('blob:')) {
        // Hosted URLs from edit mode (not cleared by user)
        coverUrl = coverPreviews[0]
        mediaUrls = coverPreviews.filter(u => !u.startsWith('blob:'))
      } else if (coverExplicitlyCleared) {
        // User explicitly removed all cover images — send null to clear in DB
        coverUrl = undefined  // will be sent as null in payload below
      }

      const startAt = new Date(`${startDate}T${startTime}`).toISOString()
      const endAt = hasEndDate && endDate && endTime
        ? new Date(`${endDate}T${endTime}`).toISOString()
        : new Date(`${startDate}T${startTime}`).toISOString()

      const isEdit = !!(location.state?.editEventId || createdEventId)

      // Bug-2 guard: cagnotte or paid events require verified KYC
      const isPaidOrCagnotte = (enablePool && poolTarget && parseFloat(poolTarget) > 0) || (amount && parseFloat(amount) > 0) || isTicketing
      if (isPaidOrCagnotte && !isKycVerified) {
        toast.error(t('createEvent.toasts.kycRequired'))
        setLoading(false)
        return
      }

      // Bug-1 guard: poolMinAmount must be < poolTarget
      if (enablePool && poolTarget && poolMinAmount) {
        const target = parseFloat(poolTarget)
        const minAmt = parseFloat(poolMinAmount)
        if (!isNaN(target) && !isNaN(minAmt) && minAmt >= target) {
          toast.error(t('createEvent.toasts.poolMinTooHigh'))
          setLoading(false)
          return
        }
      }

      const payload = {
        title: title.trim(),
        description: description.trim() || undefined,
        category: category || null,
        currency: 'XOF',
        startAt,
        endAt,
        city: city.trim() || undefined,
        address: address.trim() || undefined,
        country: 'Bénin',
        latitude: lat ?? undefined,
        longitude: lon ?? undefined,
        // Billetterie : les places et les prix sont portés par les catégories
        maxAttendees: !isTicketing && maxPlaces ? parseInt(maxPlaces) : undefined,
        price: !isTicketing && amount ? parseFloat(amount) : undefined,
        isPrivate: privacy === 'PRIVATE',
        requiresApproval,
        genderRestriction,
        showInFeed: privacy === 'PRIVATE' ? showInFeed : false,
        showParticipants: privacy === 'PRIVATE' ? showParticipants : true,
        allowGuestShare: privacy === 'PRIVATE' ? allowGuestInvites : false,
        coverUrl: coverExplicitlyCleared && coverFiles.length === 0 ? null : coverUrl,
        mediaUrls: coverExplicitlyCleared && coverFiles.length === 0 ? [] : (mediaUrls.length > 0 ? mediaUrls : undefined),
        // Cagnotte fields: send explicit null on edit to erase from DB when switching to free
        poolTarget: enablePool && poolTarget
          ? parseFloat(poolTarget)
          : isEdit ? null : undefined,
        poolMode: enablePool && poolTarget
          ? (poolMinAmount ? 'minimum' : 'libre')
          : isEdit ? null : undefined,
        poolMinAmount: enablePool && poolMinAmount
          ? parseFloat(poolMinAmount)
          : isEdit ? null : undefined,
        poolDescription: enablePool && poolDescription
          ? poolDescription.trim()
          : isEdit ? null : undefined,
        // Report : l'ancienne date limite (passée) est effacée si aucune nouvelle n'est saisie
        registrationDeadline: regEndDate && regEndTime
          ? new Date(`${regEndDate}T${regEndTime}`).toISOString()
          : (location.state?.reschedule ? null : undefined),
        status: isEdit ? (eventStatus || undefined) : 'PUBLISHED',
        coHostIds: selectedCoOrgs.map(o => o.id),
        // Cagnotte solidaire : rattachement ONG + justificatif (création uniquement, contrôlés par l'API)
        ...(isCharity && !isEdit && {
          charityOrgId: charityOrgId ?? undefined,
          medicalProofUrl: medicalProofRef ?? undefined,
        }),
      }

      // Optimistic Update
      const optimisticEvent = {
        id: editEventId || `temp-${Date.now()}`,
        ...payload,
        status: isEdit ? eventStatus : payload.status,
        creator: eventCreator || { id: me?.id, profile: me?.profile },
        bookings: []
      }

      qc.setQueryData(['my-events'], (old: any) => {
        if (!old) return old
        const created = old.data?.createdEvents || []
        // Update if exists, else prepend
        const existingIdx = created.findIndex((e: any) => e.id === optimisticEvent.id)
        if (existingIdx >= 0) created[existingIdx] = { ...created[existingIdx], ...optimisticEvent }
        else created.unshift(optimisticEvent)

        return { ...old, data: { ...old.data, createdEvents: created } }
      })

      // Also update home page events if it's published (though here it's draft)
      qc.setQueryData(['events'], (old: any) => {
        if (!old || !old.pages) return old
        const pages = old.pages.map((page: any) => {
          const events = page.data || []
          const existingIdx = events.findIndex((e: any) => e.id === optimisticEvent.id)
          if (existingIdx >= 0) events[existingIdx] = { ...events[existingIdx], ...optimisticEvent }
          else if (payload.status === 'PUBLISHED' && !payload.isPrivate) events.unshift(optimisticEvent)
          return { ...page, data: events }
        })
        return { ...old, pages }
      })

      let res
      if (editEventId) {
        res = await apiClient.patch(`/events/${editEventId}`, payload)
      } else {
        res = await apiClient.post('/events', payload)
      }

      // Update cache with real ID if it was a creation
      if (!editEventId && res.data?.id) {
        qc.setQueryData(['my-events'], (old: any) => {
          if (!old) return old
          const created = (old.data?.createdEvents || []).map((e: any) => e.id === optimisticEvent.id ? { ...e, id: res.data.id } : e)
          return { ...old, data: { ...old.data, createdEvents: created } }
        })
      }

      const eventId = editEventId || res.data?.id
      setCreatedEventId(eventId)
      if (isTicketing && eventId) {
        const ok = await syncTicketing(eventId)
        if (!ok) toast.warning(t('ticketing.toasts.partialSync'))
        qc.invalidateQueries({ queryKey: ticketingKeys.sales(eventId) })
      }
      if (isEdit) {
        toast.success(t('createEvent.toasts.updated'))
        qc.invalidateQueries({ queryKey: ['events', eventId] })
        qc.invalidateQueries({ queryKey: ['events'] })
        qc.invalidateQueries({ queryKey: ['my-events'] })
        if (eventStatus === 'PUBLISHED') {
          navigate(-1)
          return
        }
        setStep('done')
      } else {
        toast.success(t('createEvent.toasts.createdPublished'))
        setStep('published')
      }
    } catch (err: any) {
      console.error('CreateEvent Error:', err)
      // Guard: raw ProgressEvent or non-Error object (XHR onerror on Capacitor)
      const isRawEvent = err && !(err instanceof Error) && !err.response
      const apiMsg = err?.response?.data?.message || err?.response?.data?.error
      const msg = Array.isArray(apiMsg) ? apiMsg[0] : apiMsg
      let errorStr: string
      if (isRawEvent || String(err).includes('ProgressEvent') || String(err?.message).includes('ProgressEvent')) {
        errorStr = imageUploadedBeforePatch
          ? t('createEvent.toasts.imageSavedOthersFailed')
          : t('createEvent.toasts.connectionError')
      } else {
        errorStr = typeof msg === 'string' ? msg : (err?.message || t('createEvent.toasts.createError'))
        if (String(errorStr).includes('ProgressEvent')) errorStr = t('createEvent.toasts.serverError')
      }
      toast.error(errorStr)
    } finally { setLoading(false) }
  }

  const savePoolToEvent = async () => {
    const eventId = createdEventId || location.state?.editEventId
    if (!eventId || !enablePool || !poolTarget) return
    await apiClient.patch(`/events/${eventId}`, {
      poolTarget: parseFloat(poolTarget),
      poolMode: poolMinAmount ? 'minimum' : 'libre',
      poolMinAmount: poolMinAmount ? parseFloat(poolMinAmount) : undefined,
    })
  }

  const handlePublish = async () => {
    const eventId = createdEventId || location.state?.editEventId
    if (!eventId) return
    setPublishing(true)
    try {
      if (enablePool && poolTarget) await savePoolToEvent()

      // Build the optimistic event object from form data so ManageEvent has instant data
      const startAt = startDate && startTime ? new Date(`${startDate}T${startTime}`).toISOString() : undefined
      const endAt = hasEndDate && endDate && endTime ? new Date(`${endDate}T${endTime}`).toISOString() : startAt
      const optimisticPublishedEvent = {
        id: eventId,
        title: title.trim(),
        description: description.trim() || undefined,
        category: category || null,
        startAt,
        endAt,
        city: city.trim() || undefined,
        address: address.trim() || undefined,
        coverUrl: coverPreviews[0] || undefined,
        status: 'PUBLISHED',
        isPrivate: privacy === 'PRIVATE',
        showInFeed: privacy === 'PRIVATE' ? showInFeed : false,
        showParticipants: privacy === 'PRIVATE' ? showParticipants : true,
        allowGuestShare: privacy === 'PRIVATE' ? allowGuestInvites : false,
        requiresApproval,
        maxAttendees: maxPlaces ? parseInt(maxPlaces) : undefined,
        price: amount ? parseFloat(amount) : undefined,
        poolTarget: enablePool && poolTarget ? parseFloat(poolTarget) : undefined,
        poolMode: enablePool && poolTarget ? (poolMinAmount ? 'minimum' : 'libre') : undefined,
        poolMinAmount: enablePool && poolMinAmount ? parseFloat(poolMinAmount) : undefined,
        registrationDeadline: regEndDate && regEndTime ? new Date(`${regEndDate}T${regEndTime}`).toISOString() : undefined,
        creatorId: eventCreator?.id || me?.id,
        coHostIds: selectedCoOrgs.map(o => o.id),
        creator: eventCreator || { id: me?.id, profile: me?.profile },
        _count: { bookings: 0 },
        bookings: [],
        coHosts: selectedCoOrgs,
      }

      // Inject into the ['events', id] cache so ManageEvent finds it instantly (no loader, no crash)
      qc.setQueryData(['events', eventId], optimisticPublishedEvent)

      // Optimistic update in my-events list
      qc.setQueryData(['my-events'], (old: any) => {
        if (!old) return old
        const created = (old.data?.createdEvents || []).map((e: any) => e.id === eventId ? { ...e, status: 'PUBLISHED' } : e)
        return { ...old, data: { ...old.data, createdEvents: created } }
      })

      await apiClient.put(`/events/${eventId}/publish`)
      clearCreateEventDraft()
      toast.success(t('createEvent.toasts.published'))
      qc.invalidateQueries({ queryKey: ['users', 'activity'] })
      // Invalidate after a short delay so ManageEvent first renders with optimistic data
      setTimeout(() => {
        qc.invalidateQueries({ queryKey: ['events', eventId] })
        qc.invalidateQueries({ queryKey: ['events'] })
        qc.invalidateQueries({ queryKey: ['my-events'] })
      }, 1500)
      navigate(`/events/${eventId}/manage`, { replace: true })
    } catch (err: any) {
      console.error('Publish Error:', err)
      const apiMsg = err?.response?.data?.error || err?.response?.data?.message
      let errorStr = typeof apiMsg === 'string' ? apiMsg : (err?.message || t('createEvent.toasts.publishError'))
      if (String(errorStr).includes('ProgressEvent') || String(err).includes('ProgressEvent')) errorStr = t('createEvent.toasts.serverError')
      toast.error(String(errorStr))
    } finally { setPublishing(false) }
  }

  // ── Derived labels ───────────────────────────────────────────────────────
  const catLabel = getEventCategory(category) ? eventCategoryLabel(t, category) : null
  const privacyLabel = privacy ? t(`createEvent.privacy.${privacy}`) : null
  const participationLabel = participationMode && (PARTICIPATION_MODES as readonly string[]).includes(participationMode)
    ? t(`createEvent.participation.${participationMode}`) : null
  const startDateLabel = startDate && startTime ? formatDateTime(startDate, startTime) : null
  const endDateLabel = endDate && endTime ? formatDateTime(endDate, endTime) : null

  const isPaid = amount && parseFloat(amount) > 0;
  const hasCagnotte = participationMode === 'cagnotte' || (enablePool && poolTarget && parseFloat(poolTarget) > 0);
  const requiresVerification = isPaid || hasCagnotte || isTicketing;
  // Use KYC status for financial features
  const isVerified = isKycVerified;

  // ── No auto-transition, the user must click "Publier l'événement" manually ──────────────────

  // ──────────────────────────────────────────────────────────────────────────
  // RENDER — DONE or PUBLISHED screen
  // ──────────────────────────────────────────────────────────────────────────
  if (step === 'done' || step === 'published') {
    const isPublished = step === 'published'
    return (
      <div
        className={`w-full h-full flex flex-col relative overflow-hidden ${isPublished ? 'bg-[var(--color-background-primary)]' : ''}`}
        style={!isPublished ? { background: 'var(--color-bg-warm)' } : {}}
      >
        <div className={`px-4 pt-safe-6 pb-2 shrink-0 ${isPublished ? 'bg-[var(--color-background-primary)]' : ''}`} />

        {/* Scrollable content */}
        <div className="flex-1 overflow-y-auto px-4 pb-40">
          <div className="flex flex-col items-center pt-3 gap-5">
            {/* Top Section */}
            <div className="flex flex-col items-center gap-3 w-full">
              {/* Icon */}
              <div
                className={`flex items-center justify-center mb-1 ${isPublished ? 'w-[72px] h-[72px] rounded-full bg-gradient-to-tr from-[var(--brand-yellow-500)] to-[var(--functional-green-500)]' : 'w-[80px] h-[80px] rounded-[40px]'}`}
                style={!isPublished ? { background: 'var(--gradient-success-orange)' } : {}}
              >
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
              </div>

              {/* Title */}
              <h1
                className={`text-center font-semibold ${isPublished ? 'text-[var(--functional-green-500)] text-[24px]' : 'text-[20px] leading-[24px]'}`}
                style={
                  isPublished
                    ? { fontFamily: 'Poppins, sans-serif' }
                    : {
                      fontFamily: 'Poppins, sans-serif',
                      background: 'var(--gradient-success-orange)',
                      WebkitBackgroundClip: 'text',
                      WebkitTextFillColor: 'transparent',
                      backgroundClip: 'text'
                    }
                }
              >
                <span>{isPublished ? t('createEvent.done.published') : t('createEvent.done.finished')}</span>
              </h1>
              <p className="text-[14px] text-[var(--color-text-secondary)] text-center max-w-[300px] leading-[1.6]" style={{ fontFamily: 'Poppins, sans-serif' }}>
                <span>{isPublished ? t('createEvent.done.publishedDesc') : t('createEvent.done.createdDesc')}</span>
              </p>
            </div>

            {/* Summary Card */}
            <div className="w-full bg-[var(--color-background-primary)] rounded-[8px] p-4 shadow-sm border border-[var(--border-tertiary)]">
              <h3 className="font-bold text-[15px] text-[var(--color-text-primary)] mb-4 truncate"><span>{title || t('createEvent.done.fallbackTitle')}</span></h3>
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] text-[var(--color-text-secondary)]">{t('createEvent.done.date')}</span>
                  <span className="text-[13px] font-medium text-[var(--color-text-primary)] text-right truncate max-w-[200px]">
                    <span>{startDate
                      ? (endTime
                        ? t('createEvent.done.dateRange', { date: formatDateFr(startDate), start: fmtTime(startTime), end: fmtTime(endTime) })
                        : t('createEvent.done.dateValue', { date: formatDateFr(startDate), start: fmtTime(startTime) }))
                      : '-'}</span>
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[13px] text-[var(--color-text-secondary)]">{t('createEvent.done.place')}</span>
                  <span className="text-[13px] font-medium text-[var(--color-text-primary)] text-right truncate max-w-[200px]">{address || city || '-'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[13px] text-[var(--color-text-secondary)]">{t('createEvent.done.participation')}</span>
                  {participationMode === 'free' ? (
                    <div className="px-2.5 py-1 rounded-[6px] text-[12px] font-bold bg-[var(--functional-green-500)] text-[var(--color-text-inverse)]">
                      <span>{t('createEvent.done.free')}</span>
                    </div>
                  ) : isTicketing ? (
                    <div className="px-2.5 py-1 rounded-[6px] text-[12px] font-bold bg-[#FF7A00] text-white">
                      <span>{t('ticketing.mode.badge', { count: ticketTiers.length })}</span>
                    </div>
                  ) : (
                    <div className="px-[3px] py-[1px] rounded-[4px] w-[64px] flex items-center justify-center bg-[var(--color-cagnotte)]">
                      <span className="text-[14px] font-medium text-white" style={{ fontFamily: 'Inter Display, sans-serif', lineHeight: '20px' }}>
                        {t('createEvent.done.cagnotte')}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Alert Box for Verification */}
            {!isPublished && requiresVerification && !isVerified && (
              <div className="w-full max-w-[358px] bg-[var(--color-alert-info-bg)] rounded-[8px] p-4 flex gap-3 items-start box-border">
                <AlertDiamondIcon className="w-[20px] h-[20px] shrink-0 text-[var(--color-cagnotte)] mt-[1px]" strokeWidth={1.25} />
                <p className="text-[12px] font-medium text-[#404040] leading-[1.33]" style={{ fontFamily: 'Inter Display, sans-serif' }}>
                  <span>{t('createEvent.done.kycAlert')}</span>
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Bottom CTA */}
        <div className={`absolute bottom-0 left-0 right-0 px-5 py-6 space-y-3 bg-gradient-to-t ${isPublished ? 'from-[var(--color-background-primary)] via-[var(--color-background-primary)]' : 'from-[var(--color-background-alt)] via-[var(--color-background-alt)]'} to-transparent`}>
          {isPublished && (
            <button
              onClick={async () => {
                if (navigator.share) {
                  try {
                    await navigator.share({
                      title: title || t('createEvent.done.shareTitleFallback'),
                      text: t('createEvent.done.shareText'),
                      // Domaine public : dans l'app mobile, window.location.origin vaut https://localhost
                      // (lien inutilisable et sans aperçu WhatsApp)
                      url: shareUrl({ kind: 'event', id: createdEventId ?? '' })
                    })
                  } catch (err) { console.log('Partage annulé ou échoué', err) }
                } else {
                  navigator.clipboard.writeText(shareUrl({ kind: 'event', id: createdEventId ?? '' }))
                  toast.success(t('createEvent.done.linkCopied'))
                }
              }}
              className="w-full py-[15px] rounded-[100px] bg-[var(--color-action-primary)] font-semibold text-[15px] text-[var(--color-text-inverse)] active:scale-[0.98] transition-transform"
            >
              <span>{t('createEvent.done.share')}</span>
            </button>
          )}

          {!isPublished && requiresVerification && !isVerified && (
            <div className="flex flex-col gap-[10px] items-center w-full max-w-[358px] mx-auto">
              <button
                onClick={() => navigate('/verify-profile')}
                className="w-full h-[36px] rounded-[9999px] bg-[#FF991C] font-medium text-[14px] text-white flex items-center justify-center active:scale-[0.98] transition-transform"
                style={{ fontFamily: 'Poppins, sans-serif' }}
              >
                <span>{t('createEvent.done.verify')}</span>
              </button>
              <button
                onClick={() => navigate(createdEventId ? `/events/${createdEventId}/manage` : '/profile')}
                className="w-full h-[36px] rounded-[9999px] border border-[#D4D4D4] bg-white dark:bg-[#1A1A1A] text-[#404040] font-medium text-[14px] flex items-center justify-center active:scale-[0.98] transition-transform box-border"
                style={{ fontFamily: 'Poppins, sans-serif' }}
              >
                <span>{t('createEvent.done.view')}</span>
              </button>
            </div>
          )}

          {!isPublished && (!requiresVerification || isVerified) && (
            <button
              onClick={handlePublish}
              disabled={publishing}
              className={`w-full py-[15px] rounded-[100px] font-semibold text-[15px] flex items-center justify-center gap-2 active:scale-[0.98] transition-all ${publishing ? 'bg-[var(--brand-orange-100)] text-[var(--brand-orange-400)]' : 'bg-[var(--color-action-primary)] text-[var(--color-text-inverse)]'}`}
            >
              {publishing ? <div className="w-5 h-5 border-2 border-[var(--brand-orange-400)] border-t-transparent rounded-full animate-spin" /> : null}
              <span>{publishing ? t('createEvent.done.publishing') : t('createEvent.done.publish')}</span>
            </button>
          )}

          {(!requiresVerification || isVerified) && (
            <button
              onClick={() => navigate(createdEventId ? `/events/${createdEventId}/manage` : '/profile')}
              className="w-full py-[15px] rounded-[100px] border border-[var(--border-default)] bg-[var(--color-background-primary)] text-[var(--color-text-primary)] font-semibold text-[15px] active:scale-[0.98] transition-transform"
            >
              <span>{t('createEvent.done.view')}</span>
            </button>
          )}
        </div>
      </div>
    )
  }

  // ──────────────────────────────────────────────────────────────────────────
  // RENDER — ORGANIZER SEARCH screen
  // ──────────────────────────────────────────────────────────────────────────
  if (showOrganizerSearch) {
    return (
      <div className="w-full h-full bg-[var(--color-background-primary)] flex flex-col">
        <div className="px-5 pt-safe-6 pb-3 border-b border-[var(--border-tertiary)] shrink-0">
          <div className="flex items-center gap-3">
            <BackButton
              onClick={() => setShowOrganizerSearch(false)}
              className="rounded-full bg-[var(--color-background-secondary)]"
            />
            <div className="flex-1 relative">
              <Search01Icon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-icon-muted)]" />
              <input
                autoFocus
                value={coOrgSearch}
                onChange={e => setCoOrgSearch(e.target.value)}
                placeholder={t('createEvent.organizer.searchPlaceholder')}
                className="w-full pl-10 pr-4 py-2.5 border border-[var(--border-default)] rounded-full text-[16px] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)]"
              />
            </div>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-5 pt-3" style={{ paddingBottom: 'max(2rem, calc(env(safe-area-inset-bottom, 0px) + 1.5rem))' }}>
          {friends.filter(f => !selectedCoOrgs.find(o => o.id === (f.userId || f.id))).map((f: any) => {
            const name = f.displayName || f.username || t('createEvent.organizer.unknownUser')
            const uid = f.userId || f.id
            const colors = ['var(--brand-orange-500)', 'var(--functional-green-500)', 'var(--brand-blue-500)', 'var(--brand-pink-500)', 'var(--functional-red-500)']
            const color = colors[name.charCodeAt(0) % colors.length]
            return (
              <div key={uid} className="flex items-center justify-between py-3 border-b border-[var(--border-tertiary)] last:border-0">
                <div className="flex items-center gap-3">
                  {f.avatarUrl ? (
                    <div className="w-10 h-10 rounded-full overflow-hidden shrink-0">
                      <SafeImage src={f.avatarUrl} alt={name} className="w-full h-full object-cover" />
                    </div>
                  ) : (
                    <div className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 text-[var(--color-text-inverse)] font-bold text-[15px]"
                      style={{ backgroundColor: color }}>
                      {name.charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div>
                    <p className="text-[14px] font-semibold text-[var(--color-text-primary)]">{name}</p>
                    {f.username && <p className="text-[12px] text-[var(--color-text-secondary)]">@{f.username}</p>}
                  </div>
                </div>
                <button
                  onClick={() => {
                    setSelectedCoOrgs(p => [...p, { id: uid, name, avatarUrl: f.avatarUrl }])
                    setShowOrganizerSearch(false)
                  }}
                  className="text-[13px] font-semibold text-[var(--color-action-primary)] active:scale-95 transition-transform px-3 py-1 rounded-full border border-[var(--color-action-primary)]">
                  <span>{t('createEvent.organizer.addButton')}</span>
                </button>
              </div>
            )
          })}
          {friends.length === 0 && (
            <div className="flex flex-col items-center justify-center pt-16 text-center">
              <UserIcon className="w-12 h-12 text-[var(--color-icon-muted)] mb-3" strokeWidth={1.5} />
              <p className="text-[14px] text-[var(--color-text-secondary)]"><span>{t('createEvent.organizer.noResults')}</span></p>
              <p className="text-[12px] text-[var(--color-text-muted)] mt-1"><span>{t('createEvent.organizer.tryAnother')}</span></p>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Location Search is now a BottomSheet
  // ──────────────────────────────────────────────────────────────────────────

  // ──────────────────────────────────────────────────────────────────────────
  // RENDER — MAIN FORM
  // ──────────────────────────────────────────────────────────────────────────
  return (
    <div className="w-full h-full bg-[var(--color-background-primary)] flex flex-col">

      {/* ── Header ──────────────────────────────────────────────────────── */}
      <div className="px-5 pt-safe-6 pb-4 bg-[var(--color-background-primary)] shrink-0">
        <div className="flex items-center justify-center relative">
          <button
            onClick={() => formStep === 2 ? setFormStep(1) : onBack()}
            className="absolute left-0 w-8 h-8 rounded-full bg-[var(--color-background-secondary)] flex items-center justify-center active:scale-95 transition-transform"
          >
            <Cancel01Icon className="w-4 h-4 text-[var(--color-icon-primary)]" />
          </button>
          <span className="text-[length:var(--font-size-title-xsmall)] font-semibold text-[var(--color-text-primary)]">
            <span>{isEdit ? t('createEvent.header.edit') : t('createEvent.header.create')}</span>
          </span>
        </div>
      </div>

      {/* ── Progress bar ─────────────────────────────────────────────────── */}
      <div className="mx-5 h-[2px] bg-[var(--brand-orange-100)] rounded-full overflow-hidden shrink-0 mt-1">
        <div className="h-full bg-[var(--brand-orange-500)] rounded-full transition-all duration-300"
          style={{ width: formStep === 1 ? '33%' : '100%' }} />
      </div>

      {/* ── Scrollable content ───────────────────────────────────────────── */}
      <div
        className="flex-1 overflow-y-auto"
        style={{ paddingBottom: 'max(9rem, calc(env(safe-area-inset-bottom, 0px) + 8rem))' }}
      >

        {/* ── Cover photos (carousel, max 4) ──────────────────────────── */}
        <div className="px-5 pt-4 pb-4">
          {/* Carousel of selected images */}
          {coverPreviews.length > 0 && (
            <div className="flex gap-3 overflow-x-auto no-scrollbar pb-2 mb-3">
              {coverPreviews.map((src, idx) => (
                <div key={idx} className="relative shrink-0 w-[160px] h-[110px] rounded-[10px] overflow-hidden border border-[var(--border-primary)] bg-black/20">
                  <SafeImage src={src} alt={t('createEvent.photos.alt', { n: idx + 1 })} className="w-full h-full object-cover" />
                  <button
                    onClick={e => { e.stopPropagation(); removeCoverImage(idx) }}
                    className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/60 backdrop-blur-sm flex items-center justify-center"
                  >
                    <Cancel01Icon className="w-3.5 h-3.5 text-white" />
                  </button>
                  {idx === 0 && (
                    <span className="absolute bottom-1.5 left-1.5 text-[10px] font-semibold bg-[var(--brand-orange-500)] text-white px-1.5 py-0.5 rounded-full">
                      {t('createEvent.photos.banner')}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Add image buttons — hidden when 4 images selected */}
          {coverPreviews.length < 4 && (
            <div className="flex gap-2">
              <button
                onClick={() => fileRef.current?.click()}
                className="flex-1 flex flex-row justify-center items-center px-3 py-2.5 gap-1.5 h-[42px] bg-[var(--color-background-secondary)] hover:bg-[var(--color-background-tertiary)] border border-dashed border-[var(--border-primary)] rounded-[10px] active:scale-95 transition-all"
              >
                <Image01Icon className="w-4 h-4 text-[var(--color-text-muted)]" strokeWidth={1.5} />
                <span className="font-[Poppins] font-medium text-[13px] text-[var(--color-text-muted)]">
                  {coverPreviews.length === 0 ? t('createEvent.photos.add') : t('createEvent.photos.addCount', { count: coverPreviews.length })}
                </span>
              </button>
              <input
                type="file"
                ref={fileRef}
                className="hidden"
                accept="image/*"
                multiple
                onChange={handleCover}
              />
            </div>
          )}

          {/* Count indicator */}
          {coverPreviews.length > 0 && (
            <p className="text-[12px] text-[var(--color-text-muted)] mt-1.5">
              <span>{t('createEvent.photos.counter', { count: coverPreviews.length })}</span>
            </p>
          )}
        </div>

        {/* ── Organizer ─────────────────────────────────────────────────── */}
        <div className="px-5 mb-4 flex flex-col gap-2">
          {/* Main Organizer */}
          <div className="flex items-center gap-3">
            {displayOrganizerAvatar ? (
              <div className="w-10 h-10 rounded-full overflow-hidden shrink-0">
                <SafeImage src={displayOrganizerAvatar} alt={displayOrganizerName} className="w-full h-full object-cover" />
              </div>
            ) : (
              <div className="w-10 h-10 rounded-full bg-[var(--brand-orange-500)] text-white flex items-center justify-center font-bold text-[length:var(--font-size-title-small)] shrink-0">
                {displayOrganizerName?.[0]?.toUpperCase() || 'A'}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-[length:var(--font-size-body-medium)] text-[var(--color-text-primary)] truncate">
                {displayOrganizerName}
              </p>
              <p className="text-[length:var(--font-size-body-small)] text-[var(--color-text-muted)] truncate"><span>{t('createEvent.organizer.role')}</span></p>
            </div>
          </div>
          {/* Co-organizers */}
          {selectedCoOrgs.map((org, i) => (
            <div key={i} className="flex items-center gap-3 animate-in fade-in zoom-in-95 duration-200">
              {org.avatarUrl ? (
                <div className="w-10 h-10 rounded-full overflow-hidden shrink-0">
                  <SafeImage src={org.avatarUrl} alt={org.name} className="w-full h-full object-cover" />
                </div>
              ) : (
                <div className="w-10 h-10 rounded-full bg-[var(--color-background-secondary)] flex items-center justify-center font-bold text-[length:var(--font-size-title-small)] shrink-0">
                  {org.name?.[0]?.toUpperCase() || 'U'}
                </div>
              )}
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-[length:var(--font-size-body-medium)] text-[var(--color-text-primary)] truncate">
                  <span>{org.id === me?.id ? `${org.name} ${t('createEvent.organizer.you')}` : org.name}</span>
                </p>
                <p className="text-[length:var(--font-size-body-small)] text-[var(--color-text-muted)] truncate"><span>{t('createEvent.organizer.coOrganizer')}</span></p>
              </div>
              <button onClick={() => setSelectedCoOrgs(p => p.filter(o => o.id !== org.id))}
                className="w-7 h-7 rounded-full bg-[var(--functional-red-50)] flex items-center justify-center active:scale-95">
                <Cancel01Icon className="w-4 h-4 text-[var(--color-icon-danger)]" strokeWidth={1.5} />
              </button>
            </div>
          ))}
          {/* Add organizer button */}
          <button
            onClick={() => setShowOrganizerSearch(true)}
            className="flex items-center gap-2 px-3 py-1.5 bg-[var(--color-background-secondary)] border border-[var(--border-default)] rounded-full text-[length:var(--font-size-body-small)] font-medium text-[var(--color-text-secondary)] active:opacity-70 transition-opacity self-start mt-1">
            <CustomUserIcon />
            <span>{t('createEvent.organizer.add')}</span>
          </button>
        </div>

        {/* ── Form fields ──────────────────────────────────────────────── */}
        <div className="px-5">

          {formStep === 1 && (
            <div className="animate-in slide-in-from-right-2">
              {/* Nom */}
              <InputField
                label={t('createEvent.fields.title')}
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder={t('createEvent.fields.titlePlaceholder')}
              />

              {/* Date et heure de début */}
              <InputField
                label={t('createEvent.fields.start')}
                value={startDateLabel ?? undefined}
                placeholder={t('createEvent.fields.selectDateTime')}
                readOnly
                onClick={() => { setTempStartDate(startDate); setTempStartTime(startTime || '10:00'); setShowStartDateSheet(true) }}
              />

              {/* Ajouter une heure de fin */}
              <div className="mb-3">
                {!hasEndDate ? (
                  <button
                    onClick={() => { setHasEndDate(true); setTempEndDate(endDate || startDate); setTempEndTime(endTime || '12:00'); setShowEndDateSheet(true) }}
                    className="flex items-center gap-2 px-3 py-1.5 bg-[var(--color-background-secondary)] border border-[var(--border-default)] rounded-full text-[length:var(--font-size-body-small)] font-medium text-[var(--color-text-secondary)] active:opacity-70 transition-opacity self-start"
                  >
                    <CustomClockIcon />
                    <span>{t('createEvent.fields.addEndTime')}</span>
                  </button>
                ) : (
                  <div>
                    <InputField
                      label={t('createEvent.fields.end')}
                      value={endDateLabel ?? undefined}
                      placeholder={t('createEvent.fields.selectDateTime')}
                      readOnly
                      onClick={() => { setTempEndDate(endDate || startDate); setTempEndTime(endTime || '12:00'); setShowEndDateSheet(true) }}
                      rightIcons={endDate ? (
                        <>
                          <button onClick={(e) => { e.stopPropagation(); setTempEndDate(endDate || startDate); setTempEndTime(endTime || '12:00'); setShowEndDateSheet(true) }} className="p-1 active:scale-90"><PencilEdit01Icon className="w-5 h-5 text-[var(--color-text-secondary)]" strokeWidth={1.5} /></button>
                          <button onClick={(e) => { e.stopPropagation(); setEndDate(''); setEndTime(''); setHasEndDate(false) }} className="p-1 active:scale-90"><Delete01Icon className="w-5 h-5 text-[var(--color-text-secondary)]" strokeWidth={1.5} /></button>
                        </>
                      ) : null}
                    />
                    {endDate && endTime && (
                      <div className="flex items-center gap-1.5 mt-[-6px] mb-4">
                        <CustomClockIcon className="w-[14px] h-[14px]" />
                        <span className="text-[12px] text-[var(--color-text-muted)]">{t('createEvent.fields.endTimeAdded')}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Lieu de l'événement */}
              <InputField
                label={t('createEvent.fields.location')}
                value={address || city || undefined}
                placeholder={t('createEvent.fields.locationPlaceholder')}
                readOnly
                onClick={() => setShowLocationSearch(true)}
              />

              {/* Confidentialité */}
              <InputField
                label={t('createEvent.fields.privacy')}
                value={privacyLabel ?? undefined}
                placeholder={t('createEvent.fields.privacyPlaceholder')}
                readOnly
                onClick={() => setShowPrivacySheet(true)}
              />

              {/* Options visibles pour les événements PRIVÉS */}
              {privacy === 'PRIVATE' && (
                <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--color-background-secondary,#FAFAFA)] dark:bg-[#1A1A1A] px-4 py-3 space-y-3 animate-in slide-in-from-top-1">
                  <p className="text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider"><span>{t('createEvent.privateOptions.title')}</span></p>

                  {/* Visible dans le fil d'actualité */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1">
                      <p className="text-[13px] font-medium text-[var(--color-text-primary)]"><span>{t('createEvent.privateOptions.inFeed')}</span></p>
                      <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5 leading-tight">
                        <span>{t('createEvent.privateOptions.inFeedDesc')}</span>
                      </p>
                    </div>
                    <SettingsToggle checked={showInFeed} onChange={setShowInFeed} />
                  </div>

                  {/* Autoriser les invitations entre OUTSTERS */}
                  <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--border-tertiary)]">
                    <div className="flex-1">
                      <p className="text-[13px] font-medium text-[var(--color-text-primary)]"><span>{t('createEvent.privateOptions.invites')}</span></p>
                      <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5 leading-tight">
                        <span>{t('createEvent.privateOptions.invitesDesc')}</span>
                      </p>
                    </div>
                    <SettingsToggle checked={allowGuestInvites} onChange={setAllowGuestInvites} />
                  </div>

                  {/* Profils des participants visibles */}
                  <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--border-tertiary)]">
                    <div className="flex-1">
                      <p className="text-[13px] font-medium text-[var(--color-text-primary)]"><span>{t('createEvent.privateOptions.participants')}</span></p>
                      <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5 leading-tight">
                        <span>{t('createEvent.privateOptions.participantsDesc')}</span>
                      </p>
                    </div>
                    <SettingsToggle checked={showParticipants} onChange={setShowParticipants} />
                  </div>
                </div>
              )}

              {/* Restriction de genre */}
              <InputField
                label={t('createEvent.fields.gender')}
                value={t(`createEvent.gender.${genderRestriction}`)}
                placeholder={t('createEvent.fields.genderPlaceholder')}
                readOnly
                onClick={() => setShowGenderSheet(true)}
              />

              {/* Mode d'adhésion */}
              <InputField
                label={t('createEvent.fields.joinMode')}
                value={requiresApproval ? t('createEvent.joinMode.approval') : t('createEvent.joinMode.direct')}
                placeholder={t('createEvent.fields.joinModePlaceholder')}
                readOnly
                onClick={() => setShowJoinModeSheet(true)}
              />

              {/* Dynamic fields */}
              {privacy && (
                <div className="animate-in slide-in-from-top-2">
                  <div className="mb-3">
                    <p className="text-[length:var(--font-size-body-small)] font-semibold text-[var(--color-text-primary)] mb-1"><span>{t('createEvent.fields.details')}</span></p>
                    <textarea
                      value={description}
                      onChange={e => setDescription(e.target.value)}
                      placeholder={t('createEvent.fields.detailsPlaceholder')}
                      rows={4}
                      className="w-full px-4 py-3 border border-[var(--border-default)] rounded-[12px] text-[16px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-placeholder)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)] bg-[var(--color-background-primary)] resize-none"
                    />
                  </div>

                  <div className="mb-3">
                    <InputField
                      label={t('createEvent.fields.category')}
                      value={catLabel ?? undefined}
                      placeholder={t('categories.choose')}
                      readOnly
                      onClick={() => setShowCategorySheet(true)}
                    />
                    {/* Catégorie obligatoire : plus de valeur par défaut (l'API classait un événement sans catégorie dans « Religion ») */}
                    {!category && (
                      <p className="text-[11px] text-[var(--color-text-muted)] mt-1.5 ml-1"><span>{t('createEvent.fields.categoryRequired')}</span></p>
                    )}
                    {isCharity && !isEdit && (
                      <CharityPoolFields
                        isKycVerified={isKycVerified}
                        orgId={charityOrgId}
                        onOrgChange={setCharityOrgId}
                        proofRef={medicalProofRef}
                        onProofChange={setMedicalProofRef}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {formStep === 2 && (
            <div className="animate-in slide-in-from-right-2">
              <div className={`mb-4 ${isTicketing ? 'hidden' : ''}`}>
                <p className="text-[13px] font-semibold text-[var(--color-text-primary)] mb-1.5"><span>{t('createEvent.fields.maxAttendees')}</span></p>
                <input
                  value={maxPlaces}
                  onChange={e => setMaxPlaces(e.target.value)}
                  type="number"
                  min={1}
                  placeholder="0"
                  className="w-full px-4 py-3.5 border border-[var(--border-default)] rounded-[12px] text-[16px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-placeholder)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)] bg-[var(--color-background-primary)]"
                />
                <p className="text-[11px] text-[var(--color-text-muted)] mt-1.5 ml-1"><span>{t('createEvent.fields.optional')}</span></p>
              </div>

              <InputField
                label={t('createEvent.fields.participation')}
                value={participationLabel ?? undefined}
                placeholder={t('createEvent.fields.participationPlaceholder')}
                readOnly
                onClick={() => setShowParticipationSheet(true)}
              />

              {/* Cagnotte inline fields — matches Figma maquette */}
              {participationMode === 'cagnotte' && (
                <div className="animate-in slide-in-from-top-2 space-y-0">

                  {/* Montant cible */}
                  <div className="mb-4">
                    <p className="text-[13px] font-semibold text-[var(--color-text-primary)] mb-1.5"><span>{t('createEvent.fields.poolTarget')}</span></p>
                    <div className="relative flex items-center">
                      <input
                        type="number" min={1} value={poolTarget}
                        onChange={e => setPoolTarget(e.target.value)}
                        placeholder="0"
                        className="w-full pl-4 pr-16 py-3.5 border border-[var(--border-default)] rounded-[12px] text-[16px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-placeholder)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)] bg-[var(--color-background-primary)]"
                      />
                      <span className="absolute right-4 text-[length:var(--font-size-body-medium)] font-semibold text-[var(--color-text-secondary)] pointer-events-none">F CFA</span>
                    </div>
                    <p className="text-[11px] text-[var(--color-text-muted)] mt-1.5 ml-1"><span>{t('createEvent.fields.poolTargetHint')}</span></p>
                  </div>

                  {/* Détails */}
                  <div className="mb-4">
                    <p className="text-[13px] font-semibold text-[var(--color-text-primary)] mb-1.5"><span>{t('createEvent.fields.details')}</span></p>
                    <textarea
                      value={poolDescription}
                      onChange={e => setPoolDescription(e.target.value)}
                      placeholder={t('createEvent.fields.poolDetailsPlaceholder')}
                      rows={4}
                      className="w-full px-4 py-3.5 border border-[var(--border-default)] rounded-[12px] text-[16px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-placeholder)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)] bg-[var(--color-background-primary)] resize-none"
                    />
                  </div>


                  {/* Participation minimale */}
                  <div className="mb-2">
                    <p className="text-[13px] font-semibold text-[var(--color-text-primary)] mb-1.5"><span>{t('createEvent.fields.poolMin')}</span></p>
                    <div className="relative flex items-center">
                      <input
                        type="number" min={1} value={poolMinAmount}
                        onChange={e => setPoolMinAmount(e.target.value)}
                        placeholder="0"
                        className="w-full pl-4 pr-16 py-3.5 border border-[var(--border-default)] rounded-[12px] text-[16px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-placeholder)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)] bg-[var(--color-background-primary)]"
                      />
                      <span className="absolute right-4 text-[length:var(--font-size-body-medium)] font-semibold text-[var(--color-text-secondary)] pointer-events-none">F CFA</span>
                    </div>
                    <p className="text-[11px] text-[var(--color-text-muted)] mt-1.5 ml-1"><span>{t('createEvent.fields.optional')}</span></p>
                  </div>

                </div>
              )}

              {/* Billetterie multi-tarifs : catégories + compte Mobile Money + commission */}
              {isTicketing && (
                <div className="animate-in slide-in-from-top-2 space-y-4">
                  <div>
                    <p className="text-[13px] font-semibold text-[var(--color-text-primary)] mb-1.5"><span>{t('ticketing.manage.categories')}</span></p>
                    <div className="space-y-2.5">
                      {ticketTiers.map((tier) => (
                        <TierCard
                          key={tier.key}
                          tier={tier}
                          percent={ticketCfg?.commissionPercent ?? 0}
                          onEdit={() => setEditingTierKey(tier.key)}
                          onDelete={tier.soldQuantity === 0 ? () => removeDraftTier(tier.key) : undefined}
                        />
                      ))}
                      <AddTierButton onClick={() => setEditingTierKey('new')} />
                    </div>
                    {ticketTiers.length === 0 && (
                      <p className="text-[11px] text-[var(--color-text-muted)] mt-1.5 ml-1"><span>{t('ticketing.create.atLeastOne')}</span></p>
                    )}
                  </div>

                  {canEditPayout ? (
                    <div>
                      <p className="text-[13px] font-semibold text-[var(--color-text-primary)] mb-0.5"><span>{t('ticketing.payout.title')}</span></p>
                      <p className="text-[11px] text-[var(--color-text-muted)] mb-2.5"><span>{t('ticketing.payout.intro')}</span></p>
                      <PayoutAccountFields
                        value={payoutInfo}
                        onChange={(v) => { setPayoutInfo(v); setPayoutErrField(null) }}
                        errorField={payoutErrField}
                      />
                    </div>
                  ) : (
                    <p className="text-[12px] text-[var(--color-text-muted)]"><span>{t('ticketing.payout.creatorOnly')}</span></p>
                  )}

                  {ticketCfg && <CommissionNotice percent={ticketCfg.commissionPercent} delayHours={ticketCfg.payoutDelayHours} />}
                </div>
              )}

              <div className="mt-4 mb-4">
                {!regEndDate ? (
                  <div>
                    <button
                      onClick={() => { setTempRegEndDate(regEndDate || startDate); setTempRegEndTime(regEndTime || '12:00'); setShowRegEndDateSheet(true) }}
                      className="flex items-center gap-2 px-4 py-[10px] bg-[var(--color-background-secondary)] rounded-full text-[13px] font-medium text-[var(--color-text-secondary)] active:opacity-70 transition-opacity"
                    >
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <rect x="2" y="4" width="12" height="10" rx="2" fill="var(--border-tertiary)" />
                        <path d="M2 6C2 4.89543 2.89543 4 4 4H12C13.1046 4 14 4.89543 14 6V6.5H2V6Z" fill="var(--functional-red-500)" />
                        <path d="M4.5 3V5M11.5 3V5" stroke="var(--color-text-secondary)" strokeLinecap="round" />
                      </svg>
                      <span>{t('createEvent.fields.addRegDeadline')}</span>
                    </button>
                    <p className="text-[11px] text-[var(--color-text-muted)] mt-1.5 ml-1"><span>{t('createEvent.fields.optional')}</span></p>
                  </div>
                ) : (
                  <InputField
                    label={t('createEvent.fields.regDeadline')}
                    value={t('createEvent.fields.regDeadlineValue', { date: formatDateFr(regEndDate), time: fmtTime(regEndTime) })}
                    placeholder={t('createEvent.fields.optional')}
                    readOnly
                    onClick={() => { setTempRegEndDate(regEndDate || startDate); setTempRegEndTime(regEndTime || '12:00'); setShowRegEndDateSheet(true) }}
                  />
                )}
              </div>
            </div>
          )}

        </div>
      </div>

      {/* ── Footer CTA ───────────────────────────────────────────────────── */}
      <div
        className="absolute bottom-0 left-0 right-0 bg-[var(--color-background-primary)] border-t border-[var(--border-tertiary)] px-5 pt-4 z-20"
        style={{ paddingBottom: 'max(1rem, calc(env(safe-area-inset-bottom, 0px) + 1rem))' }}
      >
        {formStep === 1 ? (
          <PrimaryButton
            onClick={() => setFormStep(2)}
            disabled={!canGoToStep2}
          >
            <span>{t('createEvent.actions.next')}</span>
          </PrimaryButton>
        ) : (
          <PrimaryButton
            onClick={handleSubmit}
            disabled={!canSubmit}
            loading={loading}
          >
            <span>{isEdit ? t('createEvent.actions.save') : t('createEvent.actions.create')}</span>
          </PrimaryButton>
        )}
      </div>

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* BOTTOM SHEETS                                                     */}
      {/* ══════════════════════════════════════════════════════════════════ */}

      {/* ── Start Date Sheet ─────────────────────────────────────────────── */}
      <BottomSheet title={t('createEvent.sheets.startTitle')} open={showStartDateSheet} onClose={() => setShowStartDateSheet(false)}>
        <div className="space-y-4">
          <div>
            <label className="text-[12px] font-semibold text-[var(--color-text-secondary)] mb-1.5 block"><span>{t('createEvent.sheets.startDate')}</span></label>
            <div className="relative">
              <HugeCalendar className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--color-icon-muted)]" strokeWidth={1.5} />
              <input
                type="date"
                value={tempStartDate}
                min={new Date().toISOString().split('T')[0]}
                onChange={e => setTempStartDate(e.target.value)}
                className="w-full pl-12 pr-4 py-4 border border-[var(--border-default)] rounded-2xl text-[16px] text-[var(--color-text-primary)] bg-[var(--color-background-primary)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)]"
              />
            </div>
            {tempStartDate && (
              <p className="text-[13px] text-[var(--color-text-secondary)] mt-1.5 pl-1">{formatDateFr(tempStartDate)}</p>
            )}
          </div>
          <div>
            <label className="text-[12px] font-semibold text-[var(--color-text-secondary)] mb-1.5 block"><span>{t('createEvent.sheets.startTime')}</span></label>
            <div className="relative">
              <HugeClock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--color-icon-muted)]" strokeWidth={1.5} />
              <input
                type="time"
                value={tempStartTime}
                onChange={e => setTempStartTime(e.target.value)}
                className="w-full pl-12 pr-4 py-4 border border-[var(--border-default)] rounded-2xl text-[16px] text-[var(--color-text-primary)] bg-[var(--color-background-primary)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)]"
              />
            </div>
          </div>
          <button
            onClick={() => { setStartDate(tempStartDate); setStartTime(tempStartTime); setShowStartDateSheet(false) }}
            disabled={!tempStartDate || !tempStartTime}
            className="w-full py-4 rounded-full bg-[var(--color-action-primary)] font-bold text-[length:var(--font-size-body-medium)] text-[var(--color-text-inverse)] active:scale-[0.98] disabled:opacity-50 transition-all mt-2">
            <span>{t('createEvent.sheets.done')}</span>
          </button>
        </div>
      </BottomSheet>

      {/* ── End Date Sheet ───────────────────────────────────────────────── */}
      <BottomSheet title={t('createEvent.sheets.endTitle')} open={showEndDateSheet} onClose={() => setShowEndDateSheet(false)}>
        <div className="space-y-4">
          <div>
            <label className="text-[12px] font-semibold text-[var(--color-text-secondary)] mb-1.5 block"><span>{t('createEvent.sheets.endDate')}</span></label>
            <div className="relative">
              <HugeCalendar className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--color-icon-muted)]" strokeWidth={1.5} />
              <input
                type="date"
                value={tempEndDate}
                min={startDate}
                onChange={e => setTempEndDate(e.target.value)}
                className="w-full pl-12 pr-4 py-4 border border-[var(--border-default)] rounded-2xl text-[16px] text-[var(--color-text-primary)] bg-[var(--color-background-primary)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)]"
              />
            </div>
            {tempEndDate && (
              <p className="text-[13px] text-[var(--color-text-secondary)] mt-1.5 pl-1">{formatDateFr(tempEndDate)}</p>
            )}
          </div>
          <div>
            <label className="text-[12px] font-semibold text-[var(--color-text-secondary)] mb-1.5 block"><span>{t('createEvent.sheets.endTime')}</span></label>
            <div className="relative">
              <HugeClock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--color-icon-muted)]" strokeWidth={1.5} />
              <input
                type="time"
                value={tempEndTime}
                onChange={e => setTempEndTime(e.target.value)}
                className="w-full pl-12 pr-4 py-4 border border-[var(--border-default)] rounded-2xl text-[16px] text-[var(--color-text-primary)] bg-[var(--color-background-primary)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)]"
              />
            </div>
          </div>
          <button
            onClick={() => { setEndDate(tempEndDate); setEndTime(tempEndTime); setShowEndDateSheet(false) }}
            disabled={!tempEndDate || !tempEndTime}
            className="w-full py-4 rounded-full bg-[var(--color-action-primary)] font-bold text-[length:var(--font-size-body-medium)] text-[var(--color-text-inverse)] active:scale-[0.98] disabled:opacity-50 transition-all mt-2">
            <span>{t('createEvent.sheets.done')}</span>
          </button>
        </div>
      </BottomSheet>

      {/* ── Gender Restriction Sheet ─────────────────────────────────────── */}
      <BottomSheet title={t('createEvent.fields.gender')} open={showGenderSheet} onClose={() => setShowGenderSheet(false)}>
        <div className="space-y-2 pb-4">
          {(['ANY', 'FEMALE', 'MALE'] as const).map(id => ({ id, label: t(`createEvent.gender.${id}`) })).map(opt => (
            <button
              key={opt.id}
              onClick={() => { setGenderRestriction(opt.id as any); setShowGenderSheet(false) }}
              className="w-full flex items-center justify-between p-4 bg-[var(--color-background-secondary)] rounded-[12px] active:scale-[0.98] transition-all"
            >
              <span className="font-semibold text-[length:var(--font-size-body-medium)] text-[var(--color-text-primary)]"><span>{opt.label}</span></span>
              {genderRestriction === opt.id && <CheckCircle2 className="w-5 h-5 text-[var(--color-action-primary)]" />}
            </button>
          ))}
        </div>
      </BottomSheet>

      {/* ── Registration End Date Sheet ───────────────────────────────────── */}
      <BottomSheet title={t('createEvent.sheets.regTitle')} open={showRegEndDateSheet} onClose={() => setShowRegEndDateSheet(false)}>
        <div className="space-y-4">
          <div>
            <label className="text-[12px] font-semibold text-[var(--color-text-secondary)] mb-1.5 block"><span>{t('createEvent.sheets.regDate')}</span></label>
            <div className="relative">
              <HugeCalendar className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--color-icon-muted)]" strokeWidth={1.5} />
              <input
                type="date"
                value={tempRegEndDate}
                onChange={e => setTempRegEndDate(e.target.value)}
                className="w-full pl-12 pr-4 py-4 border border-[var(--border-default)] rounded-2xl text-[16px] text-[var(--color-text-primary)] bg-[var(--color-background-primary)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)]"
              />
            </div>
            {tempRegEndDate && (
              <p className="text-[13px] text-[var(--color-text-secondary)] mt-1.5 pl-1">{formatDateFr(tempRegEndDate)}</p>
            )}
          </div>
          <div>
            <label className="text-[12px] font-semibold text-[var(--color-text-secondary)] mb-1.5 block"><span>{t('createEvent.sheets.regTime')}</span></label>
            <div className="relative">
              <HugeClock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--color-icon-muted)]" strokeWidth={1.5} />
              <input
                type="time"
                value={tempRegEndTime}
                onChange={e => setTempRegEndTime(e.target.value)}
                className="w-full pl-12 pr-4 py-4 border border-[var(--border-default)] rounded-2xl text-[16px] text-[var(--color-text-primary)] bg-[var(--color-background-primary)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)]"
              />
            </div>
          </div>
        </div>
        <button
          onClick={() => { setRegEndDate(tempRegEndDate); setRegEndTime(tempRegEndTime); setShowRegEndDateSheet(false) }}
          disabled={!tempRegEndDate || !tempRegEndTime}
          className="w-full py-4 rounded-full bg-[var(--color-action-primary)] font-bold text-[length:var(--font-size-body-medium)] text-[var(--color-text-inverse)] active:scale-[0.98] disabled:opacity-50 transition-all mt-4"
        >
          <span>{t('createEvent.sheets.confirm')}</span>
        </button>
      </BottomSheet>
      <BottomSheet open={showLocationSearch} onClose={() => setShowLocationSearch(false)}>
        <div className="flex flex-col h-[70vh] -mx-5 -mb-6">
          {/* Tabs */}
          <div className="flex border-b border-[var(--border-tertiary)] shrink-0 mb-4 px-5">
            {(['liste', 'carte'] as const).map(tab => (
              <button key={tab} onClick={() => setLocationTab(tab)}
                className={`flex-1 py-2.5 text-[14px] font-semibold border-b-2 transition-colors ${locationTab === tab ? 'border-[var(--brand-orange-500)] text-[var(--brand-orange-500)]' : 'border-transparent text-[var(--color-text-secondary)]'}`}>
                <span>{tab === 'liste' ? t('createEvent.location.tabList') : t('createEvent.location.tabMap')}</span>
              </button>
            ))}
          </div>

          {locationTab === 'liste' ? (
            <div className="flex flex-col flex-1 overflow-y-auto px-5">
              <div className="relative mb-4">
                <Search01Icon className="absolute left-4 top-1/2 -translate-y-1/2 w-[20px] h-[20px] text-[var(--color-icon-secondary)]" />
                <input
                  autoFocus
                  value={locationQuery}
                  onChange={e => handleLocationSearch(e.target.value)}
                  placeholder={t('createEvent.location.searchPlaceholder')}
                  className="w-full pl-11 pr-4 py-3 border border-[var(--border-default)] rounded-full text-[16px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-placeholder)] focus:outline-none focus:border-2 focus:border-[var(--border-brand-primary)]"
                />
              </div>
              <div className="flex-1 bg-white dark:bg-[#1A1A1A]">
                {/* Option to use custom typed venue/place name */}
                {locationQuery.trim().length >= 2 && (
                  <button
                    onClick={() => selectLocation({
                      label: locationQuery.trim() + (city ? `, ${city}` : ''),
                      lat: tempLat || 6.36536,
                      lon: tempLon || 2.41833
                    })}
                    className="w-full flex items-center gap-3 py-3 px-3 mb-2 rounded-xl bg-orange-50/70 dark:bg-orange-950/20 border border-orange-200/80 dark:border-orange-900/40 text-left active:scale-[0.99] transition-all"
                  >
                    <div className="w-8 h-8 rounded-full bg-[#FF7A00] flex items-center justify-center shrink-0 text-white">
                      <HugeMapPin className="w-4 h-4" strokeWidth={2} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] font-bold text-[#FF7A00] truncate">
                        <span>{t('createEvent.location.useCustom', { place: locationQuery.trim() })}</span>
                      </p>
                      <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
                        <span>{t('createEvent.location.useCustomDesc')}</span>
                      </p>
                    </div>
                  </button>
                )}

                {locationSuggestions.map((s, i) => (
                  <button key={i} onClick={() => selectLocation(s)}
                    className="w-full flex items-center gap-3 py-4 border-b border-[var(--border-tertiary)] last:border-0 hover:bg-gray-50 dark:bg-[#222222] text-left active:bg-orange-50 transition-colors">
                    <div className="w-9 h-9 rounded-full bg-[var(--color-background-secondary)] flex items-center justify-center shrink-0">
                      <HugeMapPin className="w-5 h-5 text-[var(--color-icon-secondary)]" strokeWidth={1.5} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[length:var(--font-size-body-medium)] font-semibold text-[var(--color-text-primary)] truncate">{s.label.split(',')[0]}</p>
                      <p className="text-[12px] text-[var(--color-text-secondary)] truncate">{s.label.split(',').slice(1).join(',').trim()}</p>
                    </div>
                  </button>
                ))}
                {locationSuggestions.length === 0 && locationQuery.length >= 2 && (
                  <div className="flex flex-col items-center justify-center pt-8 pb-4">
                    <HugeMapPin className="w-8 h-8 text-[var(--color-icon-muted)] mb-2" strokeWidth={1.5} />
                    <p className="text-[13px] text-[var(--color-text-secondary)]"><span>{t('createEvent.location.noResults')}</span></p>
                    <p className="text-[11px] text-gray-400 mt-1"><span>{t('createEvent.location.noResultsHint')}</span></p>
                  </div>
                )}
              </div>
            </div>
          ) : (
            // MAP tab
            <div className="flex-1 flex flex-col relative">
              <div className="flex-1 relative bg-gray-100 dark:bg-[#2a2a2a]">
                <MapContainer
                  center={[6.36536, 2.41833]} zoom={14}
                  scrollWheelZoom={true}
                  style={{ width: '100%', height: '100%', position: 'absolute', inset: 0 }}
                  zoomControl={false}
                >
                  <TileLayer
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                  />
                  <MapInteractionHandler onMapClick={coords => { setTempLat(coords.lat); setTempLon(coords.lng) }} />
                  <Marker position={[tempLat, tempLon]} draggable={true} icon={customOrangeMarker}
                    eventHandlers={{ dragend: e => { const p = e.target.getLatLng(); setTempLat(p.lat); setTempLon(p.lng) } }} />
                </MapContainer>
              </div>
              <div className="bg-white dark:bg-[#1A1A1A] border-t border-[var(--border-tertiary)] px-5 py-4 pb-6 z-[110]">
                <div className="text-[14px] font-bold text-[var(--color-text-primary)] mb-3"><span>{t('createEvent.location.selectAddress')}</span></div>
                <div className="flex items-center gap-3 p-3 mb-4 bg-[var(--color-background-secondary)] rounded-[12px]">
                  <div className="w-8 h-8 bg-white dark:bg-[#1A1A1A] rounded-full flex items-center justify-center shrink-0 shadow-sm">
                    <HugeMapPin className="w-4 h-4 text-[var(--color-icon-secondary)]" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[length:var(--font-size-body-medium)] font-semibold text-[var(--color-text-primary)] truncate"><span>{address?.split(',')[0] || t('createEvent.location.selectedPlace')}</span></p>
                    <p className="text-[12px] text-[var(--color-text-secondary)] truncate">{city || '...'}</p>
                  </div>
                </div>
                <button onClick={confirmMapLocation} disabled={isReverseGeocoding}
                  className="w-full py-[15px] rounded-full bg-[var(--color-action-primary)] font-bold text-[length:var(--font-size-body-medium)] text-[var(--color-text-inverse)] flex items-center justify-center gap-2 active:scale-95 transition-all">
                  {isReverseGeocoding ? <div className="w-5 h-5 border-2 border-white/20 border-t-white rounded-full animate-spin" /> : null}
                  <span>{isReverseGeocoding ? t('createEvent.location.resolving') : t('createEvent.location.confirm')}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </BottomSheet>
      <BottomSheet title={t('createEvent.privacy.sheetTitle')} open={showPrivacySheet} onClose={() => setShowPrivacySheet(false)}>
        <p className="text-[14px] text-[var(--color-text-secondary)] mb-6 leading-[1.6]">
          <span>{t('createEvent.privacy.intro1')}</span><br /><span>{t('createEvent.privacy.intro2')}</span>
        </p>
        <div className="flex flex-col">
          {[
            { value: 'PUBLIC' as const, label: t('createEvent.privacy.PUBLIC'), desc: t('createEvent.privacy.publicDesc'), Icon: EarthIcon },
            { value: 'PRIVATE' as const, label: t('createEvent.privacy.PRIVATE'), desc: t('createEvent.privacy.privateDesc'), Icon: SquareLock01Icon },
          ].map(opt => (
            <div key={opt.value} className="flex flex-col w-full py-4 border-b border-[var(--border-tertiary)] last:border-0">
              <button
                onClick={() => {
                  setPrivacy(opt.value)
                  if (opt.value === 'PUBLIC') {
                    setAllowGuestInvites(false)
                    setShowInFeed(false)
                    setShowParticipants(true)
                  }
                  setShowPrivacySheet(false)
                }}
                className="w-full flex items-center gap-4 text-left"
              >
                {/* Frame icon */}
                <div className="w-[32px] h-[32px] rounded-[16px] bg-[#F5F5F5] flex items-center justify-center shrink-0">
                  <opt.Icon className="w-[20px] h-[20px] text-[#737373]" strokeWidth={1.25} />
                </div>
                {/* Text */}
                <div className="flex-1">
                  <p className="text-[length:var(--font-size-body-medium)] font-bold text-[var(--color-text-primary)]"><span>{opt.label}</span></p>
                  <p className="text-[12px] text-[var(--color-text-secondary)] mt-0.5"><span>{opt.desc}</span></p>
                </div>
                {/* Radio */}
                <div className={`w-[20px] h-[20px] rounded-full border-[2px] flex items-center justify-center shrink-0 transition-colors ${privacy === opt.value ? 'border-[var(--brand-orange-500)]' : 'border-[var(--border-default)]'}`}>
                  {privacy === opt.value && <div className="w-[10px] h-[10px] rounded-full bg-[var(--brand-orange-500)]" />}
                </div>
              </button>

              {/* Options supplémentaires pour PRIVATE */}
              {opt.value === 'PRIVATE' && privacy === 'PRIVATE' && (
                <div className="ml-[48px] mt-3 space-y-0">
                  {/* Autoriser les invitations entre OUTSTERS */}
                  <div className="flex items-center justify-between py-2.5">
                    <span className="text-[12px] text-[var(--color-text-secondary)] mr-4 leading-tight"><span>{t('createEvent.privacy.allowInvites')}</span></span>
                    <SettingsToggle checked={allowGuestInvites} onChange={setAllowGuestInvites} />
                  </div>
                  {/* Visible dans le fil d'actualité */}
                  <div className="flex items-start justify-between py-2.5 border-t border-[var(--border-tertiary)]">
                    <div className="flex-1 mr-4">
                      <span className="text-[12px] font-medium text-[var(--color-text-secondary)] leading-tight block"><span>{t('createEvent.privateOptions.inFeed')}</span></span>
                      <span className="text-[11px] text-[var(--color-text-muted)] leading-tight block mt-0.5"><span>{t('createEvent.privacy.inFeedDescShort')}</span></span>
                    </div>
                    <SettingsToggle checked={showInFeed} onChange={setShowInFeed} />
                  </div>
                  {/* Profils des participants visibles */}
                  <div className="flex items-start justify-between py-2.5 border-t border-[var(--border-tertiary)]">
                    <div className="flex-1 mr-4">
                      <span className="text-[12px] font-medium text-[var(--color-text-secondary)] leading-tight block"><span>{t('createEvent.privateOptions.participants')}</span></span>
                      <span className="text-[11px] text-[var(--color-text-muted)] leading-tight block mt-0.5"><span>{t('createEvent.privacy.participantsDescLong')}</span></span>
                    </div>
                    <SettingsToggle checked={showParticipants} onChange={setShowParticipants} />
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </BottomSheet>


      {/* ── Join Mode Sheet ──────────────────────────────────────────────── */}
      <BottomSheet title={t('createEvent.fields.joinMode')} open={showJoinModeSheet} onClose={() => setShowJoinModeSheet(false)}>
        <p className="text-[14px] text-[var(--color-text-secondary)] mb-6 leading-[1.6]">
          <span>{t('createEvent.joinMode.intro')}</span>
        </p>
        <div className="flex flex-col">
          {[
            { value: false, label: t('createEvent.joinMode.direct'), desc: t('createEvent.joinMode.directDesc'), Icon: SquareUnlock01Icon },
            { value: true, label: t('createEvent.joinMode.approval'), desc: t('createEvent.joinMode.approvalDesc'), Icon: SquareLock01Icon },
          ].map(opt => (
            <div key={opt.value ? 'true' : 'false'} className="flex flex-col w-full py-4 border-b border-[var(--border-tertiary)] last:border-0">
              <button
                onClick={() => { setRequiresApproval(opt.value); setShowJoinModeSheet(false) }}
                className="w-full flex items-center gap-4 text-left"
              >
                {/* Frame icon */}
                <div className="w-[32px] h-[32px] rounded-[16px] bg-[#F5F5F5] flex items-center justify-center shrink-0">
                  <opt.Icon className="w-[20px] h-[20px] text-[#737373]" strokeWidth={1.25} />
                </div>
                {/* Text */}
                <div className="flex-1">
                  <p className="text-[length:var(--font-size-body-medium)] font-bold text-[var(--color-text-primary)]"><span>{opt.label}</span></p>
                  <p className="text-[12px] text-[var(--color-text-secondary)] mt-0.5"><span>{opt.desc}</span></p>
                </div>
                {/* Radio */}
                <div className={`w-[20px] h-[20px] rounded-full border-[2px] flex items-center justify-center shrink-0 transition-colors ${requiresApproval === opt.value ? 'border-[var(--brand-orange-500)]' : 'border-[var(--border-default)]'}`}>
                  {requiresApproval === opt.value && <div className="w-[10px] h-[10px] rounded-full bg-[var(--brand-orange-500)]" />}
                </div>
              </button>
            </div>
          ))}
        </div>
      </BottomSheet>

      {/* ── Category Sheet ───────────────────────────────────────────────── */}
      <EventCategorySheet
        title={t('createEvent.sheets.categoryTitle')}
        open={showCategorySheet}
        onClose={() => setShowCategorySheet(false)}
        value={category}
        onSelect={(next) => {
          // Une cagnotte solidaire est fixée à la création : pas de bascule vers / depuis « Solidaire » ensuite
          if (isEdit && (category === 'CHARITY') !== (next === 'CHARITY')) {
            toast.error(t('charity.errors.categoryLocked'))
            return
          }
          setCategory(next)
          // Solidaire = cagnotte obligatoire (sauf billetterie déjà enregistrée, refusée par l'API)
          if (next === 'CHARITY' && Object.keys(savedTiers).length === 0) {
            setParticipationMode('cagnotte')
            setEnablePool(true)
          }
        }}
      />

      {/* ── Catégorie de billets (ajout / modification) ─────────────────── */}
      <TierFormSheet
        open={editingTierKey !== null}
        onClose={() => setEditingTierKey(null)}
        initial={(() => {
          const d = editingTierKey && editingTierKey !== 'new' ? ticketTiers.find((x) => x.key === editingTierKey) : null
          return d ? { name: d.name, description: d.description ?? '', price: String(d.price), totalQuantity: String(d.totalQuantity) } : null
        })()}
        minQuantity={editingTierKey && editingTierKey !== 'new' ? (ticketTiers.find((x) => x.key === editingTierKey)?.soldQuantity ?? 0) : 0}
        percent={ticketCfg?.commissionPercent ?? 0}
        onSubmit={(v) => {
          if (editingTierKey === 'new') {
            setTicketTiers((p) => [...p, { key: `new-${Date.now()}-${p.length}`, soldQuantity: 0, ...v }])
          } else {
            setTicketTiers((p) => p.map((x) => (x.key === editingTierKey ? { ...x, ...v } : x)))
          }
          setEditingTierKey(null)
        }}
      />

      <BottomSheet title={t('createEvent.participation.sheetTitle')} open={showParticipationSheet} onClose={() => setShowParticipationSheet(false)}>
        <p className="text-[13px] text-[var(--color-text-secondary)] mb-5"><span>{t('createEvent.participation.intro')}</span></p>
        <div className="flex flex-col">
          {[
            { value: 'free', label: t('createEvent.participation.freeOption'), desc: t('createEvent.participation.freeDesc'), Icon: SquareUnlock01Icon, requiresKyc: false },
            { value: 'cagnotte', label: t('createEvent.participation.cagnotte'), desc: t('createEvent.participation.cagnotteDesc'), Icon: Coins01Icon, requiresKyc: true },
            { value: 'ticket', label: t('ticketing.mode.label'), desc: t('ticketing.mode.desc'), Icon: Ticket, requiresKyc: true },
          ].map(mode => {
            const isSelected = participationMode === mode.value
            const isLocked = mode.requiresKyc && !isKycVerified
            // Événement solidaire : seule la cagnotte est possible
            const isCharityLocked = isCharity && mode.value !== 'cagnotte'
            return (
              <button
                key={mode.value}
                onClick={() => {
                  if (isCharityLocked) {
                    toast.error(t('charity.errors.poolOnly'))
                    return
                  }
                  if (isLocked) {
                    toast.error(mode.value === 'ticket' ? t('ticketing.toasts.kycRequired') : t('createEvent.toasts.kycPool'))
                    return
                  }
                  // Billetterie déjà enregistrée : on ne la quitte pas d'ici (catégories gérées dans « Gérer > Billetterie »)
                  if (mode.value !== 'ticket' && Object.keys(savedTiers).length > 0) {
                    toast.error(t('ticketing.errors.cannotSwitch'))
                    return
                  }
                  setParticipationMode(mode.value);
                  setShowParticipationSheet(false);
                  setEnablePool(mode.value === 'cagnotte');
                }}
                className={`w-full flex items-center gap-4 py-4 text-left ${isLocked || isCharityLocked ? 'opacity-60' : ''}`}
              >
                <div className="w-[32px] h-[32px] rounded-[16px] bg-[#F5F5F5] flex items-center justify-center shrink-0">
                  <mode.Icon className="w-[20px] h-[20px] text-[#737373]" strokeWidth={1.25} />
                </div>
                <div className="flex-1">
                  <p className="text-[length:var(--font-size-body-medium)] font-semibold text-[var(--color-text-primary)]"><span>{mode.label}</span></p>
                  <p className="text-[12px] text-[var(--color-text-secondary)]">
                    <span>{isLocked ? t('createEvent.participation.kycRequired') : mode.desc}</span>
                  </p>
                </div>
                <div
                  className="w-[20px] h-[20px] rounded-full border-[2px] flex items-center justify-center shrink-0 transition-colors"
                  style={{ borderColor: isSelected ? 'var(--brand-orange-500)' : 'var(--border-default)' }}
                >
                  {isSelected && <div className="w-[10px] h-[10px] rounded-full bg-[var(--brand-orange-500)]" />}
                </div>
              </button>
            )
          })}
        </div>
      </BottomSheet>

    </div>
  )
}

// -- Map helper ----------------------------------------------------------------
function MapInteractionHandler({ onMapClick }: { onMapClick: (coords: { lat: number, lng: number }) => void }) {
  useMapEvents({ click(e) { onMapClick(e.latlng) } })
  return null
}


